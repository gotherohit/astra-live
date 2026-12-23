import { hasVisibleChange } from '../../capture/diff';
import type { AstraEyeAPI } from '../../preload/eye';
import {
  SIGNATURE_WIDTH,
  type EyeRequest,
  type GrabOptions,
  type GrabResult,
  type SettleOptions,
  type SettleResult
} from '../../shared/eye-protocol';

declare global {
  interface Window {
    astraEye: AstraEyeAPI;
  }
  /** Chromium only; not in TypeScript's DOM library yet. */
  class MediaStreamTrackProcessor {
    constructor(init: { track: MediaStreamTrack; maxBufferSize?: number });
    readonly readable: ReadableStream<VideoFrame>;
  }
}

const MOTION_WIDTH = SIGNATURE_WIDTH;

/**
 * Holds the newest picture of the shared display. Frames are read from the
 * track itself: a <video> element in a hidden window may stop updating.
 */
let latest: VideoFrame | null = null;
let track: MediaStreamTrack | null = null;
let firstFrame: (() => void) | null = null;

let tracking = false;
let markedAt = 0;
let lastMotionAt = 0;
let previous: Uint8ClampedArray | null = null;
let baseline: Uint8ClampedArray | null = null;

const motionCanvas = new OffscreenCanvas(MOTION_WIDTH, 1);
const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true })!;

function sampleMotion(): void {
  if (!latest) return;
  const height = Math.max(1, Math.round((MOTION_WIDTH * latest.displayHeight) / latest.displayWidth));
  if (motionCanvas.height !== height) motionCanvas.height = height;
  // Thin text disappears in the default scaling. Resizing the canvas resets this.
  motionCtx.imageSmoothingQuality = 'high';
  motionCtx.drawImage(latest, 0, 0, MOTION_WIDTH, height);
  const now = motionCtx.getImageData(0, 0, MOTION_WIDTH, height).data;
  if (previous && hasVisibleChange(previous, now, MOTION_WIDTH)) lastMotionAt = performance.now();
  previous = now;
}

async function readFrames(source: MediaStreamTrack): Promise<void> {
  const reader = new MediaStreamTrackProcessor({ track: source, maxBufferSize: 1 }).readable.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done || !value) return;
    if (track !== source) {
      value.close();
      return;
    }
    latest?.close();
    latest = value;
    firstFrame?.();
    firstFrame = null;
    if (tracking) sampleMotion();
  }
}

async function open(): Promise<void> {
  close();
  const stream = await navigator.mediaDevices.getDisplayMedia({
    // The pointer would cover the very control it is on.
    video: { cursor: 'never', frameRate: { max: 30 } } as MediaTrackConstraints,
    audio: false
  });
  track = stream.getVideoTracks()[0];
  const ready = new Promise<void>((resolve, reject) => {
    firstFrame = resolve;
    setTimeout(() => reject(new Error('No picture from the display')), 3000);
  });
  const source = track;
  source.addEventListener('ended', () => {
    if (track === source) close();
  });
  void readFrames(source).catch(() => {});
  await ready;
}

function close(): void {
  track?.stop();
  track = null;
  latest?.close();
  latest = null;
  previous = null;
  baseline = null;
  tracking = false;
}

async function grab(options: GrabOptions): Promise<GrabResult> {
  if (!latest) throw new Error('No picture yet');
  const frame = latest.clone();
  try {
    const { displayWidth: fullW, displayHeight: fullH } = frame;
    const crop = options.crop ?? { x: 0, y: 0, width: 1000, height: 1000 };
    const sx = Math.round((crop.x / 1000) * fullW);
    const sy = Math.round((crop.y / 1000) * fullH);
    const sw = Math.max(1, Math.min(fullW - sx, Math.round((crop.width / 1000) * fullW)));
    const sh = Math.max(1, Math.min(fullH - sy, Math.round((crop.height / 1000) * fullH)));
    const width = Math.min(options.maxWidth, Math.max(sw, options.minWidth ?? 0));
    const height = Math.max(1, Math.round((width * sh) / sw));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(frame, sx, sy, sw, sh, 0, 0, width, height);

    const sigHeight = Math.max(1, Math.round((SIGNATURE_WIDTH * fullH) / fullW));
    const sig = new OffscreenCanvas(SIGNATURE_WIDTH, sigHeight).getContext('2d', {
      willReadFrequently: true
    })!;
    sig.imageSmoothingQuality = 'high';
    sig.drawImage(frame, 0, 0, SIGNATURE_WIDTH, sigHeight);
    const pixels = sig.getImageData(0, 0, SIGNATURE_WIDTH, sigHeight).data;
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: options.quality });
    return {
      jpeg: new Uint8Array(await blob.arrayBuffer()),
      width,
      height,
      signature: new Uint8Array(pixels.buffer)
    };
  } finally {
    frame.close();
  }
}

/** Call right before an action, so its effect can be told from the state before. */
function mark(): void {
  previous = null;
  lastMotionAt = 0;
  markedAt = performance.now();
  sampleMotion();
  baseline = previous;
  tracking = true;
}

function settle(options: SettleOptions): Promise<SettleResult> {
  const startedAt = performance.now();
  const from = markedAt || startedAt;
  return new Promise((resolve) => {
    const check = () => {
      const now = performance.now();
      const moved = lastMotionAt > from;
      const done = moved ? now - lastMotionAt >= options.quietMs : now - startedAt >= options.graceMs;
      if (done || now - startedAt >= options.maxMs || !track) {
        tracking = false;
        markedAt = 0;
        // Typed text grows letter by letter: too little per frame, plain in total.
        const changed =
          moved ||
          (baseline !== null && previous !== null && hasVisibleChange(baseline, previous, MOTION_WIDTH));
        resolve({ changed, waitedMs: Math.round(now - startedAt) });
      } else setTimeout(check, 10);
    };
    check();
  });
}

async function handle(req: EyeRequest): Promise<unknown> {
  switch (req.op) {
    case 'open':
      return open();
    case 'close':
      return close();
    case 'grab':
      return grab(req.options);
    case 'mark':
      return mark();
    case 'settle':
      return settle(req.options);
  }
}

window.astraEye.onRequest((req) => {
  handle(req).then(
    (result) => window.astraEye.reply({ id: req.id, result }),
    (err) => window.astraEye.reply({ id: req.id, error: err instanceof Error ? err.message : String(err) })
  );
});
