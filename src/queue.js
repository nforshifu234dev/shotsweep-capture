// src/queue.js
import { runShotSweepCapture } from './server.js'

// How a WishDrop can be captured:
//   hero      the [data-og-hero] element at 1200x630 (the Open Graph image; the default)
//   viewport  the first screen at 1200x630
//   full      the whole page
export const WISHDROP_MODES = ['hero', 'viewport', 'full']
const DEFAULT_WISHDROP_MODE = 'hero'

const queue = new Map(); // key -> { slug, mode, heroHash, enqueuedAt } — Map dedupes: newest wins per slug and mode
let processing = false;

export function enqueue(slug, heroHash, mode = DEFAULT_WISHDROP_MODE) {
  // One pending job per slug and mode: a "hero" save doesn't replace a pending "full".
  queue.set(`${slug}::${mode}`, { slug, mode, heroHash, enqueuedAt: Date.now() });
  if (!processing) void drain();
}

export function queueSize() {
  return queue.size;
}

async function drain() {
  processing = true;
  while (queue.size > 0) {
    // FIFO: Map iteration order = insertion order, so .next().value is always the oldest entry
    const [key, job] = queue.entries().next().value;
    queue.delete(key);

    try {
      await captureAndReport(job.slug, job.heroHash, job.mode);
    } catch (err) {
      console.error(`Capture failed for ${job.slug} (${job.mode}):`, err);
      await reportResult(job.slug, { status: 'failed', mode: job.mode }).catch(() => {});
    }
  }
  processing = false;
}

function targetFor(slug, mode) {
  // ?ss_capture=1 is the gate CookieConsent.tsx checks (isCapture) to skip
  // rendering the privacy banner and skip firing GA/Meta Pixel for this hit.
  // Without it the banner renders into every hero screenshot.
  // encodeURIComponent keeps a slug from adding its own ?, & or / to the URL.
  const url = `https://www.wish-it.app/w/${encodeURIComponent(slug)}?ss_capture=1`
  switch (mode) {
    case 'viewport':
      return { url, label: slug, mode: 'viewport', viewport: '1200x630' }
    case 'full':
      return { url, label: slug, mode: 'full' }
    default:
      return { url, label: slug, selector: '[data-og-hero]', viewport: '1200x630' }
  }
}

async function captureAndReport(slug, heroHash, mode) {
  const dataUrl = await runShotSweepCapture(targetFor(slug, mode))
  await reportResult(slug, { status: 'done', dataUrl, heroHash, mode })
}

async function reportResult(slug, { status, dataUrl, heroHash, mode }) {
  const res = await fetch(`${process.env.WISHIT_INTERNAL_URL}/api/internal/og-hero`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.SHARED_SECRET}`,
    },
    // `mode` is only sent for the non-default modes, so the existing hero
    // contract with WishIT is unchanged.
    body: JSON.stringify({ slug, status, dataUrl, heroHash, ...(mode && mode !== DEFAULT_WISHDROP_MODE ? { mode } : {}) }),
  })
  if (!res.ok) {
    throw new Error(`og-hero report failed: ${res.status} ${await res.text().catch(() => '')}`)
  }
}
