import * as THREE from 'three';
import type { AngleFrame } from '../types';

interface FrameSample {
  angleRad: number;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  mask: Uint8Array; // 1 = foreground object, 0 = background
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function rgbToYCbCr(r: number, g: number, b: number): [number, number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return [y, cb, cr];
}

function hexToYCbCr(hex: string): [number, number, number] | null {
  const m = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})$/.exec(hex);
  if (!m) return null;
  return rgbToYCbCr(parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16));
}

function buildPrototypes(samples: [number, number, number][], maxCount: number): [number, number, number][] {
  if (samples.length === 0) return [];
  const protos: [number, number, number][] = [samples[0]];
  while (protos.length < maxCount && protos.length < samples.length) {
    let best = samples[0];
    let bestDist = -1;
    for (let i = 0; i < samples.length; i += 2) {
      const cand = samples[i];
      let minD = Infinity;
      for (let p = 0; p < protos.length; p++) {
        const pr = protos[p];
        const d = Math.hypot((cand[0] - pr[0]) * 0.55, (cand[1] - pr[1]) * 1.35, (cand[2] - pr[2]) * 1.35);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        best = cand;
      }
    }
    protos.push(best);
  }
  return protos;
}

/**
 * Center-vs-Border Likelihood Ratio Foreground Segmentation.
 * Prevents textured tables or bedsheets from turning the 3D hull into a solid cube.
 */
function segmentFrameForeground(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  sensitivity: number,
  bgRgba: Uint8ClampedArray | null,
  bgHex?: string,
  tightBounds?: [number, number, number, number]
): Uint8Array {
  const total = w * h;
  const mask = new Uint8Array(total);

  if (bgRgba && bgRgba.length === rgba.length) {
    const thresh = THREE.MathUtils.lerp(56, 18, sensitivity);
    for (let i = 0; i < total; i++) {
      const idx = i * 4;
      const [y1, cb1, cr1] = rgbToYCbCr(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      const [y2, cb2, cr2] = rgbToYCbCr(bgRgba[idx], bgRgba[idx + 1], bgRgba[idx + 2]);
      const dist = Math.hypot((y1 - y2) * 0.45, (cb1 - cb2) * 1.4, (cr1 - cr2) * 1.4);
      mask[i] = dist > thresh ? 1 : 0;
    }
  } else {
    const borderSamples: [number, number, number][] = [];
    const centerSamples: [number, number, number][] = [];

    const bMinX = tightBounds ? Math.max(0.04, tightBounds[0] * 0.7) : 0.1;
    const bMinY = tightBounds ? Math.max(0.04, tightBounds[1] * 0.7) : 0.1;
    const bMaxX = tightBounds ? Math.min(0.96, 1 - (1 - tightBounds[2]) * 0.7) : 0.9;
    const bMaxY = tightBounds ? Math.min(0.96, 1 - (1 - tightBounds[3]) * 0.7) : 0.9;

    const cMinX = tightBounds ? (tightBounds[0] + tightBounds[2]) * 0.5 - (tightBounds[2] - tightBounds[0]) * 0.25 : 0.34;
    const cMaxX = tightBounds ? (tightBounds[0] + tightBounds[2]) * 0.5 + (tightBounds[2] - tightBounds[0]) * 0.25 : 0.66;
    const cMinY = tightBounds ? (tightBounds[1] + tightBounds[3]) * 0.5 - (tightBounds[3] - tightBounds[1]) * 0.25 : 0.32;
    const cMaxY = tightBounds ? (tightBounds[1] + tightBounds[3]) * 0.5 + (tightBounds[3] - tightBounds[1]) * 0.25 : 0.68;

    for (let y = 0; y < h; y += 2) {
      const ny = y / h;
      for (let x = 0; x < w; x += 2) {
        const nx = x / w;
        const idx = (y * w + x) * 4;
        const ycc = rgbToYCbCr(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
        if (nx < bMinX || nx > bMaxX || ny < bMinY || ny > bMaxY) {
          borderSamples.push(ycc);
        } else if (nx >= cMinX && nx <= cMaxX && ny >= cMinY && ny <= cMaxY) {
          centerSamples.push(ycc);
        }
      }
    }

    const bgProtos = buildPrototypes(borderSamples, 6);
    const bgHint = bgHex ? hexToYCbCr(bgHex) : null;
    if (bgHint) bgProtos.unshift(bgHint);

    const fgProtos = buildPrototypes(centerSamples, 5);
    // Filter out foreground prototypes that are practically identical to background
    const distinctFgProtos = fgProtos.filter((fg) => {
      let minBg = Infinity;
      for (const bg of bgProtos) {
        const d = Math.hypot((fg[0] - bg[0]) * 0.5, (fg[1] - bg[1]) * 1.4, (fg[2] - bg[2]) * 1.4);
        if (d < minBg) minBg = d;
      }
      return minBg > 10;
    });

    // Higher sensitivity => more permissive foreground inclusion
    const baseMarginBias = THREE.MathUtils.lerp(-18, 10, sensitivity);
    const baseMinBgDist = THREE.MathUtils.lerp(46, 20, sensitivity);

    const runThresholdPass = (extraTighten: number): number => {
      const marginBias = baseMarginBias - extraTighten;
      const minBgDistRequired = baseMinBgDist + extraTighten;
      let fgCount = 0;

      for (let y = 0; y < h; y++) {
        const ny = y / h;
        for (let x = 0; x < w; x++) {
          const nx = x / w;

          // Hard outer frame guard + Gemini tightBounds clamp
          if (x < 5 || x >= w - 5 || y < 5 || y >= h - 5) {
            mask[y * w + x] = 0;
            continue;
          }
          if (
            tightBounds &&
            (nx < tightBounds[0] - 0.05 ||
              nx > tightBounds[2] + 0.05 ||
              ny < tightBounds[1] - 0.05 ||
              ny > tightBounds[3] + 0.05)
          ) {
            mask[y * w + x] = 0;
            continue;
          }

          const idx = (y * w + x) * 4;
          const [py, pcb, pcr] = rgbToYCbCr(rgba[idx], rgba[idx + 1], rgba[idx + 2]);

          let minBg = Infinity;
          for (let p = 0; p < bgProtos.length; p++) {
            const b = bgProtos[p];
            const d = Math.hypot((py - b[0]) * 0.45, (pcb - b[1]) * 1.45, (pcr - b[2]) * 1.45);
            if (d < minBg) minBg = d;
          }

          let minFg = Infinity;
          for (let p = 0; p < distinctFgProtos.length; p++) {
            const f = distinctFgProtos[p];
            const d = Math.hypot((py - f[0]) * 0.48, (pcb - f[1]) * 1.35, (pcr - f[2]) * 1.35);
            if (d < minFg) minFg = d;
          }

          const radial = Math.hypot((nx - 0.5) * 2, (ny - 0.5) * 2);
          const radialPenalty = Math.max(0, radial - 0.64) * 34;

          // Likelihood ratio: pixel must be clearly distinct from background AND closer to object
          const isFg =
            distinctFgProtos.length > 0
              ? minBg - radialPenalty > minFg * 1.12 - marginBias && minBg > 16 + extraTighten * 0.4
              : minBg - radialPenalty > minBgDistRequired;

          mask[y * w + x] = isFg ? 1 : 0;
          if (isFg) fgCount++;
        }
      }
      return fgCount / total;
    };

    // If a single frame's foreground mask covers > 58% of the crop, background leaked in — tighten automatically
    let tightenStep = 0;
    let cov = runThresholdPass(0);
    while (cov > 0.58 && tightenStep < 32) {
      tightenStep += 8;
      cov = runThresholdPass(tightenStep);
    }
  }

  // Morphological close (3x3) + Keep connected components touching inner center zone
  const closed = new Uint8Array(total);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          sum += mask[(y + dy) * w + (x + dx)];
        }
      }
      closed[y * w + x] = sum >= 4 ? 1 : 0;
    }
  }

  // Flood-fill background from corner (0,0) to fill interior specular holes cleanly
  const visitedBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  visitedBg[0] = 1;

  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    const neighbors = [
      cx > 0 ? cur - 1 : -1,
      cx < w - 1 ? cur + 1 : -1,
      cy > 0 ? cur - w : -1,
      cy < h - 1 ? cur + w : -1,
    ];
    for (let k = 0; k < 4; k++) {
      const nb = neighbors[k];
      if (nb >= 0 && !visitedBg[nb] && closed[nb] === 0) {
        visitedBg[nb] = 1;
        queue[tail++] = nb;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    mask[i] = visitedBg[i] ? 0 : 1;
  }

  return mask;
}

export async function previewSilhouetteMask(
  frameDataUrl: string,
  sensitivity: number,
  bgFrameUrl?: string
): Promise<string> {
  const img = await loadImage(frameDataUrl);
  const size = 180;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, size, size);
  const imgData = ctx.getImageData(0, 0, size, size);

  let bgRgba: Uint8ClampedArray | null = null;
  if (bgFrameUrl) {
    try {
      const bgImg = await loadImage(bgFrameUrl);
      const bgCanvas = document.createElement('canvas');
      bgCanvas.width = size;
      bgCanvas.height = size;
      const bgCtx = bgCanvas.getContext('2d')!;
      bgCtx.drawImage(bgImg, 0, 0, size, size);
      bgRgba = bgCtx.getImageData(0, 0, size, size).data;
    } catch {
      bgRgba = null;
    }
  }

  const mask = segmentFrameForeground(imgData.data, size, size, sensitivity, bgRgba);
  for (let i = 0; i < size * size; i++) {
    if (mask[i] === 0) {
      const idx = i * 4;
      imgData.data[idx] = Math.round(imgData.data[idx] * 0.22);
      imgData.data[idx + 1] = Math.round(imgData.data[idx + 1] * 0.22);
      imgData.data[idx + 2] = Math.round(imgData.data[idx + 2] * 0.22);
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.8);
}

/**
 * Builds an exact 3D mesh from captured 360-degree frames using:
 * 1. Center-vs-Border Likelihood Foreground Segmentation
 * 2. Iterative Occupancy-Safe 3D Visual Hull Space Carving (never outputs a full cube!)
 * 3. Smooth Surface Nets isosurface extraction + Laplacian fairing
 * 4. Multi-view angle-weighted RGB projection from the real captured frames
 */
export async function buildExactVisualHullGeometry(
  frames: AngleFrame[],
  options: {
    sensitivity?: number;
    bgFrameUrl?: string;
    bgHex?: string;
    tightBounds?: [number, number, number, number];
    gridRes?: number;
    targetMaxSpan?: number;
  } = {}
): Promise<{ geometry: THREE.BufferGeometry; size: THREE.Vector3 } | null> {
  if (!frames || frames.length < 4) return null;

  const baseSensitivity = options.sensitivity ?? 0.45;
  const N = options.gridRes ?? 44;
  const imgSize = 160;
  const targetMaxSpan = options.targetMaxSpan ?? 1.4;

  let bgRgba: Uint8ClampedArray | null = null;
  if (options.bgFrameUrl) {
    try {
      const bgImg = await loadImage(options.bgFrameUrl);
      const c = document.createElement('canvas');
      c.width = imgSize;
      c.height = imgSize;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bgImg, 0, 0, imgSize, imgSize);
      bgRgba = ctx.getImageData(0, 0, imgSize, imgSize).data;
    } catch {
      bgRgba = null;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = imgSize;
  canvas.height = imgSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const loadedImages = await Promise.all(
    frames.map((f) => loadImage(f.dataUrl).catch(() => null))
  );

  const rawSamples: { angleRad: number; rgba: Uint8ClampedArray }[] = [];
  for (let i = 0; i < frames.length; i++) {
    const img = loadedImages[i];
    if (!img) continue;
    ctx.clearRect(0, 0, imgSize, imgSize);
    ctx.drawImage(img, 0, 0, imgSize, imgSize);
    const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, imgSize, imgSize).data);
    rawSamples.push({
      angleRad: (frames[i].angleDeg * Math.PI) / 180,
      rgba,
    });
  }

  if (rawSamples.length < 4) return null;

  const totalVoxels = N * N * N;
  const occupancy = new Uint8Array(totalVoxels);
  const camDist = 2.6;
  const focal = 2.15;

  let samples: FrameSample[] = [];
  let solidCount = 0;

  // Try carving with user sensitivity; if background clutter leaves > 62% of cube filled,
  // automatically tighten segmentation so we NEVER return a giant uncarved cube!
  const candidateSensitivities = [baseSensitivity, Math.max(0.16, baseSensitivity - 0.16), 0.14];

  for (const sens of candidateSensitivities) {
    samples = rawSamples.map((rs) => ({
      angleRad: rs.angleRad,
      width: imgSize,
      height: imgSize,
      rgba: rs.rgba,
      mask: segmentFrameForeground(
        rs.rgba,
        imgSize,
        imgSize,
        sens,
        bgRgba,
        options.bgHex,
        options.tightBounds
      ),
    }));

    occupancy.fill(1);
    for (let sIdx = 0; sIdx < samples.length; sIdx++) {
      const s = samples[sIdx];
      const cosA = Math.cos(s.angleRad);
      const sinA = Math.sin(s.angleRad);

      for (let iz = 0; iz < N; iz++) {
        const wz = (iz + 0.5) / N - 0.5;
        for (let iy = 0; iy < N; iy++) {
          const wy = (iy + 0.5) / N - 0.5;
          const rowOffset = (iz * N + iy) * N;
          for (let ix = 0; ix < N; ix++) {
            const vIdx = rowOffset + ix;
            if (occupancy[vIdx] === 0) continue;

            const wx = (ix + 0.5) / N - 0.5;
            const cx = wx * cosA - wz * sinA;
            const cz = wx * sinA + wz * cosA;
            const depth = camDist - cz;
            if (depth <= 0.2) {
              occupancy[vIdx] = 0;
              continue;
            }

            const u = 0.5 + (cx / depth) * focal;
            const v = 0.5 - (wy / depth) * focal;
            const px = Math.floor(u * s.width);
            const py = Math.floor(v * s.height);
            if (px < 0 || px >= s.width || py < 0 || py >= s.height) {
              occupancy[vIdx] = 0;
              continue;
            }
            if (s.mask[py * s.width + px] === 0) {
              occupancy[vIdx] = 0;
            }
          }
        }
      }
    }

    solidCount = 0;
    for (let i = 0; i < totalVoxels; i++) {
      if (occupancy[i] === 1) solidCount++;
    }

    const fillRatio = solidCount / totalVoxels;
    if (fillRatio >= 0.015 && fillRatio <= 0.62) {
      break;
    }
  }

  const finalFill = solidCount / totalVoxels;
  // Reject degenerate empty OR uncarved-cube hulls so objectBuilder cleanly uses sculpted textured mesh
  if (solidCount < 32 || finalFill > 0.68) {
    return null;
  }

  // Smooth occupancy field for Surface Nets
  const field = new Float32Array(totalVoxels);
  const idx3 = (x: number, y: number, z: number) => (z * N + y) * N + x;

  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        if (x === 0 || x === N - 1 || y === 0 || y === N - 1 || z === 0 || z === N - 1) {
          field[idx3(x, y, z)] = 0;
          continue;
        }
        let sum = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              sum += occupancy[idx3(x + dx, y + dy, z + dz)];
            }
          }
        }
        field[idx3(x, y, z)] = sum / 27;
      }
    }
  }

  const iso = 0.42;
  const cellVertIndex = new Int32Array((N - 1) * (N - 1) * (N - 1));
  cellVertIndex.fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];

  const cornerOffsets = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
  ];
  const cubeEdges = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const cellIdx = (x: number, y: number, z: number) => (z * (N - 1) + y) * (N - 1) + x;

  for (let z = 0; z < N - 1; z++) {
    for (let y = 0; y < N - 1; y++) {
      for (let x = 0; x < N - 1; x++) {
        let maskBits = 0;
        const vals = new Float32Array(8);
        for (let c = 0; c < 8; c++) {
          const v = field[idx3(x + cornerOffsets[c][0], y + cornerOffsets[c][1], z + cornerOffsets[c][2])];
          vals[c] = v;
          if (v >= iso) maskBits |= 1 << c;
        }
        if (maskBits === 0 || maskBits === 255) continue;

        let sx = 0;
        let sy = 0;
        let sz = 0;
        let edgeCrossings = 0;
        for (let e = 0; e < 12; e++) {
          const [a, b] = cubeEdges[e];
          const va = vals[a];
          const vb = vals[b];
          if ((va >= iso) !== (vb >= iso)) {
            const t = (iso - va) / (vb - va || 1e-5);
            sx += cornerOffsets[a][0] + t * (cornerOffsets[b][0] - cornerOffsets[a][0]);
            sy += cornerOffsets[a][1] + t * (cornerOffsets[b][1] - cornerOffsets[a][1]);
            sz += cornerOffsets[a][2] + t * (cornerOffsets[b][2] - cornerOffsets[a][2]);
            edgeCrossings++;
          }
        }
        if (edgeCrossings === 0) continue;

        const vx = (x + sx / edgeCrossings) / N - 0.5;
        const vy = (y + sy / edgeCrossings) / N - 0.5;
        const vz = (z + sz / edgeCrossings) / N - 0.5;

        const vId = positions.length / 3;
        positions.push(vx, vy, vz);
        cellVertIndex[cellIdx(x, y, z)] = vId;
      }
    }
  }

  const addQuad = (v0: number, v1: number, v2: number, v3: number, flip: boolean) => {
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return;
    if (flip) {
      indices.push(v0, v1, v2, v0, v2, v3);
    } else {
      indices.push(v0, v2, v1, v0, v3, v2);
    }
  };

  for (let z = 1; z < N - 1; z++) {
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const f0 = field[idx3(x, y, z)] >= iso;
        if (x < N - 2) {
          const fx = field[idx3(x + 1, y, z)] >= iso;
          if (f0 !== fx) {
            addQuad(
              cellVertIndex[cellIdx(x, y - 1, z - 1)],
              cellVertIndex[cellIdx(x, y, z - 1)],
              cellVertIndex[cellIdx(x, y, z)],
              cellVertIndex[cellIdx(x, y - 1, z)],
              f0
            );
          }
        }
        if (y < N - 2) {
          const fy = field[idx3(x, y + 1, z)] >= iso;
          if (f0 !== fy) {
            addQuad(
              cellVertIndex[cellIdx(x - 1, y, z - 1)],
              cellVertIndex[cellIdx(x - 1, y, z)],
              cellVertIndex[cellIdx(x, y, z)],
              cellVertIndex[cellIdx(x, y, z - 1)],
              f0
            );
          }
        }
        if (z < N - 2) {
          const fz = field[idx3(x, y, z + 1)] >= iso;
          if (f0 !== fz) {
            addQuad(
              cellVertIndex[cellIdx(x - 1, y - 1, z)],
              cellVertIndex[cellIdx(x, y - 1, z)],
              cellVertIndex[cellIdx(x, y, z)],
              cellVertIndex[cellIdx(x - 1, y, z)],
              f0
            );
          }
        }
      }
    }
  }

  if (positions.length === 0 || indices.length === 0) return null;

  const vertCount = positions.length / 3;
  const neighbors: number[][] = Array.from({ length: vertCount }, () => []);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    neighbors[a].push(b, c);
    neighbors[b].push(a, c);
    neighbors[c].push(a, b);
  }

  const smoothed = new Float32Array(positions);
  for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? positions : new Float32Array(smoothed);
    for (let v = 0; v < vertCount; v++) {
      const nbs = neighbors[v];
      if (nbs.length === 0) continue;
      let ax = 0;
      let ay = 0;
      let az = 0;
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        ax += src[nb * 3];
        ay += src[nb * 3 + 1];
        az += src[nb * 3 + 2];
      }
      const inv = 1 / nbs.length;
      smoothed[v * 3] = src[v * 3] * 0.55 + ax * inv * 0.45;
      smoothed[v * 3 + 1] = src[v * 3 + 1] * 0.55 + ay * inv * 0.45;
      smoothed[v * 3 + 2] = src[v * 3 + 2] * 0.55 + az * inv * 0.45;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(smoothed, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  // Multi-view RGB projection
  const normalAttr = geometry.attributes.normal;
  const colors = new Float32Array(vertCount * 3);

  for (let v = 0; v < vertCount; v++) {
    const wx = smoothed[v * 3];
    const wy = smoothed[v * 3 + 1];
    const wz = smoothed[v * 3 + 2];

    const nx = normalAttr.getX(v);
    const nz = normalAttr.getZ(v);

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let wSum = 0;

    for (let sIdx = 0; sIdx < samples.length; sIdx++) {
      const s = samples[sIdx];
      const cosA = Math.cos(s.angleRad);
      const sinA = Math.sin(s.angleRad);

      const facing = nx * sinA + nz * cosA;
      if (facing <= 0.08) continue;

      const cx = wx * cosA - wz * sinA;
      const cz = wx * sinA + wz * cosA;
      const depth = camDist - cz;
      if (depth <= 0.2) continue;

      const u = 0.5 + (cx / depth) * focal;
      const pyNorm = 0.5 - (wy / depth) * focal;
      const px = Math.min(s.width - 1, Math.max(0, Math.round(u * s.width)));
      const py = Math.min(s.height - 1, Math.max(0, Math.round(pyNorm * s.height)));

      const pIdx = py * s.width + px;
      if (s.mask[pIdx] === 0) continue;

      const weight = facing * facing * facing;
      const rgbaIdx = pIdx * 4;
      rSum += (s.rgba[rgbaIdx] / 255) * weight;
      gSum += (s.rgba[rgbaIdx + 1] / 255) * weight;
      bSum += (s.rgba[rgbaIdx + 2] / 255) * weight;
      wSum += weight;
    }

    if (wSum > 0.0001) {
      const c = new THREE.Color(rSum / wSum, gSum / wSum, bSum / wSum).convertSRGBToLinear();
      colors[v * 3] = c.r;
      colors[v * 3 + 1] = c.g;
      colors[v * 3 + 2] = c.b;
    } else {
      // Sample nearest aligned angle for top/bottom grazing faces
      let bestSample = samples[0];
      let bestDot = -Infinity;
      for (const s of samples) {
        const d = nx * Math.sin(s.angleRad) + nz * Math.cos(s.angleRad);
        if (d > bestDot) {
          bestDot = d;
          bestSample = s;
        }
      }
      const cosA = Math.cos(bestSample.angleRad);
      const sinA = Math.sin(bestSample.angleRad);
      const cx = wx * cosA - wz * sinA;
      const cz = wx * sinA + wz * cosA;
      const depth = Math.max(0.5, camDist - cz);
      const px = Math.min(
        bestSample.width - 1,
        Math.max(0, Math.round((0.5 + (cx / depth) * focal) * bestSample.width))
      );
      const py = Math.min(
        bestSample.height - 1,
        Math.max(0, Math.round((0.5 - (wy / depth) * focal) * bestSample.height))
      );
      const rgbaIdx = (py * bestSample.width + px) * 4;
      const c = new THREE.Color(
        bestSample.rgba[rgbaIdx] / 255,
        bestSample.rgba[rgbaIdx + 1] / 255,
        bestSample.rgba[rgbaIdx + 2] / 255
      ).convertSRGBToLinear();
      colors[v * 3] = c.r;
      colors[v * 3 + 1] = c.g;
      colors[v * 3 + 2] = c.b;
    }
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  geometry.computeBoundingBox();
  const rawSize = new THREE.Vector3();
  geometry.boundingBox!.getSize(rawSize);
  const maxRaw = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.01);
  const scaleFactor = targetMaxSpan / maxRaw;
  geometry.scale(scaleFactor, scaleFactor, scaleFactor);
  geometry.computeBoundingBox();
  geometry.boundingBox!.getSize(rawSize);

  return { geometry, size: rawSize };
}
