import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { AngleFrame, CapturedObject, CapturedObjectSummary } from '../types';
import { createContactShadowTexture } from './rendererUtils';
import { buildExactVisualHullGeometry } from './visualHullBuilder';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

async function buildPanoramicTexture(
  frames: AngleFrame[],
  maxAnisotropy: number
): Promise<THREE.CanvasTexture | null> {
  if (!frames || frames.length === 0) return null;

  const sorted = [...frames].sort((a, b) => a.angleDeg - b.angleDeg);
  const count = Math.min(sorted.length, 24);
  const tileW = 160;
  const tileH = 384;
  const canvas = document.createElement('canvas');
  canvas.width = count * tileW;
  canvas.height = tileH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const images = await Promise.all(
    sorted.slice(0, count).map((f) => loadImage(f.dataUrl).catch(() => null))
  );

  for (let i = 0; i < count; i++) {
    const img = images[i];
    if (!img) continue;
    const sx = img.width * 0.22;
    const sw = img.width * 0.56;
    const sy = img.height * 0.1;
    const sh = img.height * 0.8;
    ctx.drawImage(img, sx, sy, sw, sh, i * tileW, 0, tileW, tileH);

    if (i > 0) {
      const prevImg = images[i - 1];
      if (prevImg) {
        ctx.save();
        ctx.globalAlpha = 0.28;
        ctx.drawImage(
          prevImg,
          prevImg.width * 0.44,
          prevImg.height * 0.1,
          prevImg.width * 0.14,
          prevImg.height * 0.8,
          i * tileW - 8,
          0,
          16,
          tileH
        );
        ctx.restore();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  return texture;
}

function createSpeckledCeramicTexture(
  topHex: string,
  bottomHex: string,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = topHex;
  ctx.fillRect(0, 0, w, h * 0.56);
  ctx.fillStyle = bottomHex;
  ctx.fillRect(0, h * 0.56, w, h * 0.44);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 2400; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const r = 0.5 + rand() * 1.4;
    ctx.fillStyle = y < h * 0.56 ? 'rgba(65, 50, 38, 0.35)' : 'rgba(92, 46, 24, 0.28)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

function createBrushedMetalTexture(baseHex: string, maxAnisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  let seed = 409;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 0; y < h; y += 2) {
    const alpha = 0.04 + rand() * 0.07;
    ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`;
    ctx.fillRect(0, y, w, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

function createSuedeTexture(baseHex: string, maxAnisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  let seed = 821;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 3200; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)';
    ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

export interface BuiltObjectHandles {
  root: THREE.Group;
  modelGroup: THREE.Group;
  wireframeGroup: THREE.Group;
  dimensionsGroup: THREE.Group;
  shadowMesh: THREE.Mesh;
  localSize: THREE.Vector3;
  reconstructionKind: 'visual_hull' | 'parametric';
}

export interface BuildObjectOptions {
  overrideSensitivity?: number;
  forceParametric?: boolean;
}

/**
 * Constructs a 3D object anchored bottom-center at y=0.
 * When >= 4 multi-angle frames are present, performs real 3D Visual Hull Space Carving
 * and Surface Nets mesh extraction with multi-view projected RGB colors.
 */
export async function buildCapturedObject3D(
  obj: CapturedObject | CapturedObjectSummary,
  maxAnisotropy = 4,
  options: BuildObjectOptions = {}
): Promise<BuiltObjectHandles> {
  const root = new THREE.Group();
  const modelGroup = new THREE.Group();
  const wireframeGroup = new THREE.Group();
  const dimensionsGroup = new THREE.Group();
  root.add(modelGroup);
  root.add(wireframeGroup);
  root.add(dimensionsGroup);

  const dims = obj.dimensionsCm || { width: 18, height: 22, depth: 18 };
  const maxCm = Math.max(dims.width, dims.height, dims.depth, 1);
  const normScale = 1.4 / maxCm;
  const W = dims.width * normScale;
  const H = dims.height * normScale;
  const D = dims.depth * normScale;

  const frames = 'frames' in obj ? obj.frames : [];
  const matSpec = obj.material || {
    dominantHex: '#D8D4CC',
    secondaryHex: '#63686F',
    roughness: 0.5,
    metalness: 0.05,
    hasGlossCoat: false,
  };

  let reconstructionKind: 'visual_hull' | 'parametric' = 'parametric';

  const addMeshPart = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    pos?: [number, number, number],
    rot?: [number, number, number],
    wireAngle = 18
  ) => {
    const mesh = new THREE.Mesh(geometry, material);
    if (pos) mesh.position.set(...pos);
    if (rot) mesh.rotation.set(...rot);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    modelGroup.add(mesh);

    const edges = new THREE.EdgesGeometry(geometry, wireAngle);
    const wire = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0xe04f26, transparent: true, opacity: 0.82 })
    );
    if (pos) wire.position.set(...pos);
    if (rot) wire.rotation.set(...rot);
    wireframeGroup.add(wire);
    return mesh;
  };

  // Attempt exact 3D Visual Hull reconstruction from captured multi-angle frames
  if (frames.length >= 4 && !options.forceParametric) {
    const hull = await buildExactVisualHullGeometry(frames, {
      sensitivity: options.overrideSensitivity ?? obj.maskSensitivity ?? 0.45,
      bgFrameUrl: obj.bgFrameUrl,
      bgHex: obj.bgHex,
      tightBounds: obj.tightBounds,
      gridRes: 44,
      targetMaxSpan: 1.4,
    });

    if (hull) {
      reconstructionKind = 'visual_hull';
      const hullMat = new THREE.MeshPhysicalMaterial({
        vertexColors: true,
        roughness: matSpec.roughness,
        metalness: matSpec.metalness * 0.4,
        clearcoat: matSpec.hasGlossCoat ? 0.55 : 0.05,
        clearcoatRoughness: 0.2,
      });
      addMeshPart(hull.geometry, hullMat, undefined, undefined, 8);
    }
  }

  // Fallback / Showcase Parametric Multi-Part Geometry
  if (reconstructionKind === 'parametric') {
    const panoTex = await buildPanoramicTexture(frames, maxAnisotropy);

    const primaryMat = new THREE.MeshPhysicalMaterial({
      color: panoTex ? 0xffffff : new THREE.Color(matSpec.dominantHex),
      map: panoTex || undefined,
      roughness: matSpec.roughness,
      metalness: matSpec.metalness,
      clearcoat: matSpec.hasGlossCoat ? 0.85 : 0.0,
      clearcoatRoughness: 0.14,
    });

    const secondaryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(matSpec.secondaryHex),
      roughness: Math.min(0.95, matSpec.roughness + 0.25),
      metalness: Math.max(0, matSpec.metalness - 0.15),
    });

    if (obj.shapeProfile === 'lamp') {
      const brassTex = !panoTex
        ? createBrushedMetalTexture(matSpec.secondaryHex, maxAnisotropy)
        : null;
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: brassTex || undefined,
        roughness: 0.24,
        metalness: 0.88,
      });
      if (!brassTex) brassMat.color.set(matSpec.secondaryHex);

      const shadeMat = new THREE.MeshPhysicalMaterial({
        color: panoTex ? 0xffffff : new THREE.Color(matSpec.dominantHex),
        map: panoTex || undefined,
        roughness: 0.42,
        metalness: 0.18,
        clearcoat: 0.25,
        side: THREE.DoubleSide,
      });

      const baseH = H * 0.08;
      const baseR = Math.min(W, D) * 0.34;
      addMeshPart(new THREE.CylinderGeometry(baseR * 0.96, baseR, baseH, 40), brassMat, [0, baseH / 2, 0]);
      addMeshPart(new THREE.CylinderGeometry(baseR * 0.28, baseR * 0.36, H * 0.04, 32), brassMat, [0, baseH + H * 0.02, 0]);

      const switchMat = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.65, metalness: 0.1 });
      addMeshPart(new THREE.BoxGeometry(baseR * 0.18, baseH * 0.4, baseR * 0.12), switchMat, [0, baseH + baseH * 0.15, baseR * 0.62]);

      const stemH = H * 0.48;
      addMeshPart(new THREE.CylinderGeometry(baseR * 0.22, baseR * 0.22, stemH, 32), brassMat, [0, baseH + stemH / 2, 0]);

      const bulbMat = new THREE.MeshStandardMaterial({
        color: 0xfff1d6,
        emissive: 0xffc778,
        emissiveIntensity: 0.85,
        roughness: 0.2,
      });
      addMeshPart(new THREE.SphereGeometry(baseR * 0.45, 24, 16), bulbMat, [0, H * 0.6, 0]);

      const domeR = Math.min(W, D) * 0.48;
      const domeGeo = new THREE.SphereGeometry(domeR, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.52);
      addMeshPart(domeGeo, shadeMat, [0, H * 0.56, 0]);
      addMeshPart(new THREE.CylinderGeometry(domeR * 0.09, domeR * 0.11, H * 0.025, 24), brassMat, [0, H * 0.56 + domeR, 0]);
    } else if (obj.shapeProfile === 'shoe') {
      const suedeTex = !panoTex
        ? createSuedeTexture(matSpec.dominantHex, maxAnisotropy)
        : null;
      const upperMat = new THREE.MeshStandardMaterial({
        color: panoTex ? 0xffffff : new THREE.Color(matSpec.dominantHex),
        map: panoTex || suedeTex || undefined,
        roughness: 0.86,
        metalness: 0.0,
      });
      const soleMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(matSpec.secondaryHex),
        roughness: 0.58,
        metalness: 0.02,
      });
      const treadMat = new THREE.MeshStandardMaterial({
        color: 0x35383c,
        roughness: 0.9,
        metalness: 0.0,
      });

      const soleShape = new THREE.Shape();
      const L = Math.max(D, 1.1);
      const sw = Math.max(W, 0.45);
      soleShape.moveTo(-sw * 0.4, -L * 0.45);
      soleShape.bezierCurveTo(-sw * 0.52, -L * 0.1, -sw * 0.5, L * 0.25, -sw * 0.36, L * 0.48);
      soleShape.bezierCurveTo(-sw * 0.15, L * 0.54, sw * 0.15, L * 0.54, sw * 0.36, L * 0.48);
      soleShape.bezierCurveTo(sw * 0.5, L * 0.25, sw * 0.52, -L * 0.1, sw * 0.4, -L * 0.45);
      soleShape.bezierCurveTo(sw * 0.2, -L * 0.5, -sw * 0.2, -L * 0.5, -sw * 0.4, -L * 0.45);

      const treadGeo = new THREE.ExtrudeGeometry(soleShape, {
        depth: H * 0.1,
        bevelEnabled: true,
        bevelThickness: 0.015,
        bevelSize: 0.015,
        bevelSegments: 2,
      });
      treadGeo.rotateX(-Math.PI / 2);
      addMeshPart(treadGeo, treadMat, [0, 0.015, 0]);

      const midsoleGeo = new THREE.ExtrudeGeometry(soleShape, {
        depth: H * 0.22,
        bevelEnabled: true,
        bevelThickness: 0.025,
        bevelSize: 0.025,
        bevelSegments: 3,
      });
      midsoleGeo.rotateX(-Math.PI / 2);
      addMeshPart(midsoleGeo, soleMat, [0, H * 0.11, 0]);

      const upperGeo = new THREE.CapsuleGeometry(sw * 0.38, L * 0.48, 12, 24);
      upperGeo.rotateX(Math.PI / 2);
      upperGeo.scale(1, 0.72, 1);
      addMeshPart(upperGeo, upperMat, [0, H * 0.42, L * 0.03]);

      const heelGeo = new THREE.CylinderGeometry(sw * 0.35, sw * 0.42, H * 0.52, 24, 1, false);
      addMeshPart(heelGeo, upperMat, [0, H * 0.54, -L * 0.24]);

      const tongueGeo = new THREE.BoxGeometry(sw * 0.5, H * 0.42, L * 0.24);
      addMeshPart(tongueGeo, soleMat, [0, H * 0.66, L * 0.06], [-0.42, 0, 0]);

      for (let i = 0; i < 4; i++) {
        addMeshPart(
          new THREE.CylinderGeometry(0.014, 0.014, sw * 0.46, 10),
          soleMat,
          [0, H * (0.58 - i * 0.045), L * (0.08 + i * 0.075)],
          [0, 0, Math.PI / 2]
        );
      }
    } else if (
      obj.shapeProfile === 'lathe_vase' ||
      obj.shapeProfile === 'bottle' ||
      obj.shapeProfile === 'mug' ||
      obj.shapeProfile === 'cylinder'
    ) {
      const ceramicTex = !panoTex
        ? createSpeckledCeramicTexture(matSpec.dominantHex, matSpec.secondaryHex, maxAnisotropy)
        : null;

      const bodyMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: panoTex || ceramicTex || undefined,
        roughness: matSpec.roughness,
        metalness: matSpec.metalness,
        clearcoat: matSpec.hasGlossCoat ? 0.75 : 0.12,
        clearcoatRoughness: 0.18,
      });
      if (!panoTex && !ceramicTex) bodyMat.color.set(matSpec.dominantHex);

      const radii =
        obj.latheRadii && obj.latheRadii.length >= 4
          ? obj.latheRadii
          : [0.34, 0.46, 0.52, 0.48, 0.35, 0.28, 0.29, 0.33];

      const lathePts: THREE.Vector2[] = [new THREE.Vector2(0, 0)];
      const rScale = Math.min(W, D) * 0.95;
      radii.forEach((r, idx) => {
        const y = (idx / (radii.length - 1)) * H;
        lathePts.push(new THREE.Vector2(Math.max(0.04, r * rScale), y));
      });
      const topR = radii[radii.length - 1] * rScale;
      lathePts.push(new THREE.Vector2(Math.max(0.03, topR * 0.86), H * 0.99));
      lathePts.push(new THREE.Vector2(Math.max(0.02, topR * 0.78), H * 0.86));
      lathePts.push(new THREE.Vector2(0, H * 0.84));

      const latheGeo = new THREE.LatheGeometry(lathePts, 48);
      addMeshPart(latheGeo, bodyMat, [0, 0, 0]);

      const footR = radii[0] * rScale * 1.02;
      addMeshPart(
        new THREE.CylinderGeometry(footR, footR * 0.96, H * 0.045, 40),
        secondaryMat,
        [0, H * 0.022, 0]
      );

      if (obj.hasHandle || obj.shapeProfile === 'mug' || obj.shapeProfile === 'lathe_vase') {
        const midR = Math.max(...radii) * rScale;
        const handleCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(topR * 0.92, H * 0.84, 0),
          new THREE.Vector3(midR * 1.38, H * 0.88, 0),
          new THREE.Vector3(midR * 1.45, H * 0.56, 0),
          new THREE.Vector3(midR * 0.95, H * 0.36, 0),
        ]);
        const handleGeo = new THREE.TubeGeometry(
          handleCurve,
          28,
          Math.max(0.025, rScale * 0.065),
          14,
          false
        );
        addMeshPart(handleGeo, primaryMat);
      }
    } else {
      const rx = W * 0.5;
      const rz = D * 0.5;
      const corner = Math.min(rx, rz) * 0.16;

      const baseShape = new THREE.Shape();
      baseShape.moveTo(-rx + corner, -rz);
      baseShape.lineTo(rx - corner, -rz);
      baseShape.quadraticCurveTo(rx, -rz, rx, -rz + corner);
      baseShape.lineTo(rx, rz - corner);
      baseShape.quadraticCurveTo(rx, rz, rx - corner, rz);
      baseShape.lineTo(-rx + corner, rz);
      baseShape.quadraticCurveTo(-rx, rz, -rx, rz - corner);
      baseShape.lineTo(-rx, -rz + corner);
      baseShape.quadraticCurveTo(-rx, -rz, -rx + corner, -rz);

      const bodyGeo = new THREE.ExtrudeGeometry(baseShape, {
        depth: Math.max(0.1, H - 0.06),
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.03,
        bevelSegments: 3,
      });
      bodyGeo.rotateX(-Math.PI / 2);
      addMeshPart(bodyGeo, primaryMat, [0, 0.03, 0]);

      const trimGeo = new THREE.BoxGeometry(W * 0.96, Math.max(0.03, H * 0.06), D * 0.96);
      addMeshPart(trimGeo, secondaryMat, [0, Math.max(0.015, H * 0.03), 0]);

      const crownGeo = new THREE.BoxGeometry(W * 0.82, Math.max(0.02, H * 0.04), D * 0.82);
      addMeshPart(crownGeo, secondaryMat, [0, H - Math.max(0.01, H * 0.02), 0]);
    }
  }

  const box = new THREE.Box3().setFromObject(modelGroup);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const shiftX = -center.x;
  const shiftY = -box.min.y;
  const shiftZ = -center.z;
  modelGroup.position.set(shiftX, shiftY, shiftZ);
  wireframeGroup.position.set(shiftX, shiftY, shiftZ);
  wireframeGroup.visible = false;

  const dimBoxGeo = new THREE.BoxGeometry(size.x * 1.06, size.y * 1.04, size.z * 1.06);
  const dimEdges = new THREE.EdgesGeometry(dimBoxGeo);
  const dimLines = new THREE.LineSegments(
    dimEdges,
    new THREE.LineBasicMaterial({ color: 0xe04f26, transparent: true, opacity: 0.65 })
  );
  dimLines.position.set(0, size.y / 2, 0);
  dimensionsGroup.add(dimLines);
  dimensionsGroup.visible = false;

  const shadowSize = Math.max(size.x, size.z) * 1.85;
  const shadowGeo = new THREE.PlaneGeometry(shadowSize, shadowSize);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: createContactShadowTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.82,
  });
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.y = 0.002;
  root.add(shadowMesh);

  return {
    root,
    modelGroup,
    wireframeGroup,
    dimensionsGroup,
    shadowMesh,
    localSize: size,
    reconstructionKind,
  };
}

export function applyStudioEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  pmremGenerator.dispose();
  return envTex;
}
