import 'dotenv/config'
import express from 'express'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { TARGETS, CAPTURE_MODES, DEFAULT_MODE } from './targets.js'
import { enqueue, queueSize, WISHDROP_MODES } from './queue.js'

const execFileAsync = promisify(execFile)

const app = express()
const PORT = process.env.PORT || 3000
const API_KEY = process.env.CAPTURE_API_KEY
const MAX_CONCURRENT_CAPTURES = 2
// The serverless function in front of this worker has a ~6 MB response limit,
// and base64 adds a third. Stay well under it.
const MAX_RESPONSE_BYTES = Number(process.env.MAX_RESPONSE_BYTES) || 4.5 * 1024 * 1024

let inFlight = 0

app.use(express.json())

function isAuthorized(request) {
  if (!API_KEY) return false

  const provided =
    request.headers.get?.('authorization')?.replace(/^Bearer\s+/i, '') ||
    request.headers.authorization?.replace(/^Bearer\s+/i, '') ||
    ''

  return provided === API_KEY
}

function getTarget(key) {
  return TARGETS[key]
}

/**
 * Runs ShotSweep for one target and returns every frame it produced.
 *
 * Mode precedence: `target.selector` (element capture, used by WishDrop heroes)
 * wins, then `target.mode` (a key of CAPTURE_MODES), then DEFAULT_MODE.
 *
 * @returns {Promise<{ frames: { dataUrl: string, scrollY: number|null }[], truncated: boolean }>}
 */
export async function runShotSweepFrames(target) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shotsweep-capture-'))

  try {
    const args = ['capture', '--url', target.url, '--out', tempDir]
    let modeConfig = { maxFrames: 1, timeoutMs: 45000 }

    if (target.selector) {
      args.push('--mode', 'element', '--selector', target.selector)
    } else {
      const modeKey = target.mode ?? DEFAULT_MODE
      modeConfig = CAPTURE_MODES[modeKey]
      if (!modeConfig) throw new Error(`Unknown capture mode "${modeKey}".`)
      args.push(...modeConfig.args)
    }

    const viewport = /^\d+x\d+$/.test(target.viewport ?? '') ? target.viewport : '1280x800'
    args.push('--viewport', viewport)

    args.push('--wait-until', 'load', '--timeout', '15000', '--json', '--quiet')

    if (target.wait) args.push('--wait', String(target.wait))

    const shotsweepBin =
      process.platform === 'win32'
        ? path.join(process.cwd(), 'node_modules', '.bin', 'shotsweep.cmd')
        : path.join(process.cwd(), 'node_modules', '.bin', 'shotsweep')

    let stdout, stderr
    try {
      ;({ stdout, stderr } = await execFileAsync(shotsweepBin, args, {
        cwd: process.cwd(),
        timeout: modeConfig.timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        shell: process.platform === 'win32',
      }))
    } catch (execErr) {
      // Non-zero exit (e.g. selector never matched) still writes a valid manifest.
      // Read it before tempDir gets cleaned up, so the real per-URL error surfaces
      // instead of a bare "Command failed" with empty stderr.
      let detail = execErr.stderr || execErr.message
      try {
        const summary = JSON.parse(execErr.stdout)
        const manifest = JSON.parse(await fs.readFile(summary.manifestPath, 'utf8'))
        detail = manifest[0]?.error || detail
      } catch { /* fall back to detail above if manifest unreadable */ }
      throw new Error(`ShotSweep capture failed for ${target.url}: ${detail}`)
    }

    if (stderr) console.log('ShotSweep stderr:', stderr)
    console.log('ShotSweep output:', stdout)

    const files = await orderedFrames(tempDir)
    if (files.length === 0) {
      throw new Error('ShotSweep completed but produced no PNG screenshot.')
    }

    const frames = []
    let bytes = 0
    for (const frame of files.slice(0, modeConfig.maxFrames)) {
      const buffer = await fs.readFile(frame.file)
      const encoded = Math.ceil((buffer.length * 4) / 3)
      if (bytes + encoded > MAX_RESPONSE_BYTES) {
        if (frames.length === 0) {
          const err = new Error(
            'This capture is too large to return. Try the "viewport" or "scroll" mode instead of a full-page capture.',
          )
          err.code = 'TOO_LARGE'
          throw err
        }
        break
      }
      bytes += encoded
      frames.push({ dataUrl: `data:image/png;base64,${buffer.toString('base64')}`, scrollY: frame.scrollY })
    }

    return { frames, truncated: frames.length < files.length }
  } finally {
    if (!process.env.KEEP_CAPTURE_TEMP) {
      await fs.rm(tempDir, { recursive: true, force: true })
    } else {
      console.log(`[DEBUG] Kept temp dir: ${tempDir}`)
    }
  }
}

/**
 * The first frame of a capture, as a data URL. This is what the single-image
 * callers (the fixed TARGETS demo and the WishDrop hero queue) use.
 */
export async function runShotSweepCapture(target) {
  const { frames } = await runShotSweepFrames(target)
  return frames[0].dataUrl
}

// Frames in the order a person would read them. The run's manifest knows each
// frame's scroll position; fall back to a plain file listing if it can't be read.
async function orderedFrames(directory) {
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'))
    const frames = manifest
      .filter((entry) => entry.file && !entry.error)
      .map((entry) => ({
        file: path.isAbsolute(entry.file) ? entry.file : path.resolve(entry.file),
        scrollY: typeof entry.scrollY === 'number' ? entry.scrollY : null,
      }))
      .sort((a, b) => (a.scrollY ?? 0) - (b.scrollY ?? 0) || a.file.localeCompare(b.file))
    if (frames.length) return frames
  } catch { /* use the directory listing */ }

  return (await findPngFiles(directory)).sort().map((file) => ({ file, scrollY: null }))
}

async function findPngFiles(directory) {
  const entries = await fs.readdir(directory, {
    withFileTypes: true,
  })

  const files = []

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      files.push(...(await findPngFiles(fullPath)))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) {
      files.push(fullPath)
    }
  }

  return files
}

app.get('/', (_request, response) => {
  response.json({
    service: 'ShotSweep Capture Worker',
    description:
      'Browser capture worker for ShotSweep, powered by Playwright and Chromium.',
    status: 'operational',
    version: '1.1.0',
  })
})

app.get('/health', (_request, response) => {
  response.json({
    ok: true,
    service: 'shotsweep-capture',
  })
})

app.post('/capture', async (request, response) => {
  if (!isAuthorized(request)) {
    return response.status(401).json({
      error: 'Unauthorized.',
    })
  }

  const { target, mode } = request.body ?? {}
  const targetConfig = getTarget(target)

  if (!targetConfig) {
    return response.status(400).json({
      error: 'Unknown target.',
    })
  }

  if (mode !== undefined && !Object.hasOwn(CAPTURE_MODES, mode)) {
    return response.status(400).json({
      error: `Unknown mode. Use one of: ${Object.keys(CAPTURE_MODES).join(', ')}.`,
    })
  }

  if (inFlight >= MAX_CONCURRENT_CAPTURES) {
    return response.status(429).json({
      error: 'Capture worker is busy. Try again shortly.',
    })
  }

  inFlight += 1

  try {
    const usedMode = mode ?? DEFAULT_MODE
    console.log(`Capturing ${targetConfig.label}: ${targetConfig.url} (${usedMode})`)

    const { frames, truncated } = await runShotSweepFrames({ ...targetConfig, mode: usedMode })

    return response.json({
      // `dataUrl` is always the first frame, so single-image callers keep working.
      dataUrl: frames[0].dataUrl,
      label: targetConfig.label,
      mode: usedMode,
      ...(frames.length > 1 ? { frames, truncated } : {}),
    })
  } catch (error) {
    console.error('SHOTSWEEP CAPTURE ERROR:', error)

    if (error?.code === 'TOO_LARGE') {
      return response.status(413).json({ error: error.message })
    }

    return response.status(500).json({
      error: 'Capture failed.',
      debug: error instanceof Error ? error.message : String(error),
    })
  } finally {
    inFlight -= 1
  }
})

app.post('/wishit/capture', (request, response) => {
  if (!isAuthorized(request)) {
    return response.status(401).json({ error: 'Unauthorized.' })
  }

  const { slug, heroHash, mode } = request.body ?? {}

  if (!slug || typeof slug !== 'string') {
    return response.status(400).json({ error: 'slug is required.' })
  }

  if (mode !== undefined && !WISHDROP_MODES.includes(mode)) {
    return response.status(400).json({ error: `Unknown mode. Use one of: ${WISHDROP_MODES.join(', ')}.` })
  }

  enqueue(slug, heroHash, mode)

  return response.status(202).json({ queued: true, queueSize: queueSize() })
})

app.listen(PORT, () => {
  console.log(`ShotSweep Capture Worker listening on port ${PORT}`)
})