/**
 * Topographic contour + plotted-paper stipple backdrop shared by the telescope
 * renderer and the unified stage renderer. Drawn once per resize/palette into
 * an offscreen canvas and blitted with a slow drift each frame.
 */

export const BG_PAD = 90;

export interface BackdropPalette {
  ink: string;
  muted: string;
  isDark: boolean;
}

export function buildContourBackdrop(
  width: number,
  height: number,
  dpr: number,
  palette: BackdropPalette,
): HTMLCanvasElement | null {
  if (width < 4 || height < 4) return null;
  const w = Math.ceil(width + BG_PAD * 2);
  const h = Math.ceil(height + BG_PAD * 2);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  // Deterministic topographic scalar field (electronic-collage layer).
  const field = (x: number, y: number): number => {
    const nx = x / w;
    const ny = y / h;
    const hillA = Math.exp(-((nx - 0.66) ** 2 / 0.045 + (ny - 0.34) ** 2 / 0.06));
    const hillB = Math.exp(-((nx - 0.46) ** 2 / 0.06 + (ny - 0.72) ** 2 / 0.04));
    const hillC = Math.exp(-((nx - 0.84) ** 2 / 0.03 + (ny - 0.74) ** 2 / 0.045));
    const ridge =
      Math.sin(nx * 11.5 + Math.cos(ny * 8.4) * 1.7) * 0.58 +
      Math.cos(ny * 13.2 - nx * 5.1) * 0.42 +
      Math.sin((nx + ny) * 18.5) * 0.22 +
      Math.sin(nx * 33.0 + ny * 21.0 + Math.cos(ny * 17.0) * 1.1) * 0.14 +
      Math.cos(nx * 41.0 - ny * 29.0) * 0.1;
    return ridge + hillA * 2.9 + hillB * 2.1 + hillC * 1.6;
  };

  const cell = 9;
  const cols = Math.ceil(w / cell) + 1;
  const rows = Math.ceil(h / cell) + 1;
  const values = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      values[r * cols + c] = field(c * cell, r * cell);
    }
  }

  const levels = 26;
  for (let levelIndex = 0; levelIndex < levels; levelIndex += 1) {
    const threshold = -2.4 + levelIndex * 0.29;
    const major = levelIndex % 5 === 0;
    ctx.beginPath();
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        const i = r * cols + c;
        const v00 = values[i]!;
        const v10 = values[i + 1]!;
        const v01 = values[i + cols]!;
        const v11 = values[i + cols + 1]!;
        const code =
          (v00 > threshold ? 8 : 0) |
          (v10 > threshold ? 4 : 0) |
          (v11 > threshold ? 2 : 0) |
          (v01 > threshold ? 1 : 0);
        if (code === 0 || code === 15) continue;

        const x0 = c * cell;
        const y0 = r * cell;
        const top = (): [number, number] => [x0 + cell * ((threshold - v00) / (v10 - v00)), y0];
        const right = (): [number, number] => [
          x0 + cell,
          y0 + cell * ((threshold - v10) / (v11 - v10)),
        ];
        const bottom = (): [number, number] => [
          x0 + cell * ((threshold - v01) / (v11 - v01)),
          y0 + cell,
        ];
        const left = (): [number, number] => [x0, y0 + cell * ((threshold - v00) / (v01 - v00))];
        const segment = (a: [number, number], b: [number, number]) => {
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
        };

        switch (code) {
          case 1:
          case 14:
            segment(left(), bottom());
            break;
          case 2:
          case 13:
            segment(bottom(), right());
            break;
          case 3:
          case 12:
            segment(left(), right());
            break;
          case 4:
          case 11:
            segment(top(), right());
            break;
          case 6:
          case 9:
            segment(top(), bottom());
            break;
          case 7:
          case 8:
            segment(left(), top());
            break;
          case 5:
            segment(left(), top());
            segment(bottom(), right());
            break;
          case 10:
            segment(top(), right());
            segment(left(), bottom());
            break;
        }
      }
    }
    ctx.strokeStyle = major ? palette.muted : palette.ink;
    ctx.globalAlpha = major
      ? palette.isDark
        ? 0.17
        : 0.125
      : palette.isDark
        ? 0.075
        : 0.058;
    ctx.lineWidth = major ? 0.85 : 0.55;
    ctx.stroke();
  }

  // Dense plotted-paper stipple + micro cross marks.
  ctx.fillStyle = palette.ink;
  ctx.globalAlpha = palette.isDark ? 0.16 : 0.13;
  ctx.beginPath();
  for (let y = 5; y < h; y += 11) {
    for (let x = 4; x < w; x += 11) {
      const hash = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      if (hash > 0.56) continue;
      const jx = x + (hash - 0.5) * 6;
      const jy = y + (((hash * 17) % 1) - 0.5) * 6;
      ctx.rect(jx, jy, 0.95, 0.95);
    }
  }
  ctx.fill();
  ctx.globalAlpha = palette.isDark ? 0.14 : 0.1;
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  for (let y = 37; y < h; y += 109) {
    for (let x = 53; x < w; x += 157) {
      ctx.moveTo(x - 3, y);
      ctx.lineTo(x + 3, y);
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x, y + 3);
    }
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
  return canvas;
}