let model = null;
let latestDetections = [];
let running = false;

const sampleCanvas = document.createElement('canvas');
const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

export async function initVision(onStatus) {
  if (model) {
    onStatus('AI Ready');
    return;
  }
  onStatus('Loading AI...');
  if (!window.cocoSsd) {
    onStatus('AI Unavailable');
    return;
  }
  model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
  onStatus('AI Ready');
}

export function startDetectionLoop(videoEl, overlayCanvas, onLockChange) {
  running = true;
  const ctx = overlayCanvas.getContext('2d');

  async function tick() {
    if (!running) return;

    if (videoEl.readyState >= 2 && model) {
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (vw && vh) {
        if (overlayCanvas.width !== vw || overlayCanvas.height !== vh) {
          overlayCanvas.width = vw;
          overlayCanvas.height = vh;
        }

        try {
          const preds = await model.detect(videoEl, 6, 0.42);
          latestDetections = preds.filter((p) => p.class === 'person');
        } catch {
          // Ignore transient frame errors
        }

        ctx.clearRect(0, 0, vw, vh);
        const cx = vw * 0.5;
        const cy = vh * 0.5;
        let locked = false;

        for (const det of latestDetections) {
          const [x, y, w, h] = det.bbox;
          const pad = w * 0.04;
          const inCrosshair =
            cx >= x - pad && cx <= x + w + pad && cy >= y - pad && cy <= y + h + pad;
          if (inCrosshair) locked = true;

          ctx.strokeStyle = inCrosshair ? '#ff3b30' : 'rgba(0, 240, 255, 0.55)';
          ctx.lineWidth = inCrosshair ? 3 : 2;
          ctx.strokeRect(x, y, w, h);
        }

        onLockChange(locked);
      }
    }

    setTimeout(() => {
      if (running) requestAnimationFrame(tick);
    }, 65);
  }

  requestAnimationFrame(tick);
}

export function stopDetectionLoop() {
  running = false;
}

function classifyRgb(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const brightness = max;

  if (brightness < 55) return 'black';
  if (delta < 30 && brightness > 175) return 'white';
  if (delta < 25) return 'none';

  if (r > g * 1.4 && r > b * 1.4) return 'red';
  if (b > r * 1.3 && b > g * 1.2) return 'blue';
  if (g > r * 1.25 && g > b * 1.25) return 'green';
  if (r > 150 && g > 140 && b < 110) return 'yellow';
  return 'none';
}

function sampleChestColor(videoEl, bbox) {
  const [x, y, w, h] = bbox;
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (!vw || !vh) return 'none';

  const sx = Math.max(0, Math.floor(x + w * 0.3));
  const sy = Math.max(0, Math.floor(y + h * 0.35));
  const sw = Math.max(8, Math.floor(w * 0.4));
  const sh = Math.max(8, Math.floor(h * 0.25));

  sampleCanvas.width = 24;
  sampleCanvas.height = 24;
  sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 24, 24);
  const data = sampleCtx.getImageData(0, 0, 24, 24).data;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  const pixels = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    rSum += data[i];
    gSum += data[i + 1];
    bSum += data[i + 2];
  }

  return classifyRgb(rSum / pixels, gSum / pixels, bSum / pixels);
}

export function evaluateShot(videoEl) {
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (!vw || !vh) return { hit: false };

  const cx = vw * 0.5;
  const cy = vh * 0.5;

  for (const det of latestDetections) {
    const [x, y, w, h] = det.bbox;
    const pad = w * 0.05;
    if (cx >= x - pad && cx <= x + w + pad && cy >= y - pad && cy <= y + h + pad) {
      const isHeadshot = cy <= y + h * 0.28;
      const detectedColor = sampleChestColor(videoEl, det.bbox);
      return { hit: true, isHeadshot, detectedColor };
    }
  }

  return { hit: false };
}
