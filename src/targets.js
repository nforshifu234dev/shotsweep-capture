export const TARGETS = {
  'form-validation': {
    url: 'https://form-validation.nforshifu234dev.com',
    label: 'FormValidation',
  },

  'tour-guide': {
    url: 'https://tour-guide.nforshifu234dev.com',
    label: 'TourGuide',
  },

  wishit: {
    url: 'https://wish-it.app',
    label: 'WishIT',
  },

  iamnotshifu: {
    url: 'https://iamnotshifu.com',
    label: 'IAMNOTSHIFU',
  },

  healthhub: {
    url: 'https://healthhub.nforshifu234dev.com',
    label: 'HealthHub',
    wait: 6000,
  },

  nfsfu234dev: {
    url: 'https://nforshifu234dev.com',
    label: 'NFORSHIFU234 Dev',
  },
}

// Capture modes a caller may ask for. The caller only ever sends the KEY; the
// CLI flags live here, so the API never passes user input to the CLI.
//
//   viewport  the first screen only (what a visitor sees without scrolling)
//   full      the whole page in one tall image
//   sections  viewport-height slices, top to bottom
//   scroll    four frames down the page, each taken once it stops moving
//             (for scroll-driven animation; needs @nfsfu234/shotsweep >= 1.4)
//
// `maxFrames` caps how many images are sent back, to keep the JSON response
// small enough for the serverless function in front of this worker.
export const CAPTURE_MODES = {
  viewport: {
    label: 'Above the fold',
    args: ['--mode', 'scroll', '--scroll-stop', '0', '--settle-timeout', '1500'],
    maxFrames: 1,
    timeoutMs: 45000,
  },
  full: {
    label: 'Full page',
    args: ['--mode', 'full'],
    maxFrames: 1,
    timeoutMs: 45000,
  },
  sections: {
    label: 'Sections',
    args: ['--mode', 'sections'],
    maxFrames: 4,
    timeoutMs: 60000,
  },
  scroll: {
    label: 'Scroll frames',
    args: [
      '--mode', 'scroll',
      '--scroll-stop', '0', '--scroll-stop', '33%', '--scroll-stop', '66%', '--scroll-stop', '100%',
      '--frame-delay', '150', '--settle-timeout', '1200',
    ],
    maxFrames: 4,
    timeoutMs: 60000,
  },
}

// What a request gets when it doesn't name a mode (unchanged behaviour).
export const DEFAULT_MODE = 'full'
