import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  Box,
  ChevronDown,
  ChevronUp,
  Eye,
  QrCode,
  RotateCcw,
  Ruler,
  Scan,
} from 'lucide-react';
import type { CapturedObject } from '../types';
import {
  applyStudioEnvironment,
  buildCapturedObject3D,
  type BuiltObjectHandles,
} from '../three/objectBuilder';
import { detectSoftwareWebGL, disposeObject3D } from '../three/rendererUtils';

interface StudioViewer3DProps {
  object: CapturedObject;
  onOpenQR: () => void;
  onOpenAR: () => void;
  onSensitivityCommitted?: (val: number) => void;
}

type InspectTab = 'model' | 'wireframe' | 'frames';

export const StudioViewer3D: React.FC<StudioViewer3DProps> = ({
  object,
  onOpenQR,
  onOpenAR,
  onSensitivityCommitted,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const handlesRef = useRef<BuiltObjectHandles | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const resetCameraRef = useRef<() => void>(() => {});
  const viewModeRef = useRef<InspectTab>('model');
  const showDimsRef = useRef<boolean>(false);
  const autoRotateRef = useRef<boolean>(true);

  const [inspectTab, setInspectTab] = useState<InspectTab>('model');
  const [showDims, setShowDims] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);
  const [hudCollapsed, setHudCollapsed] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [scrubIndex, setScrubIndex] = useState(0);
  const [sensitivity, setSensitivity] = useState<number>(object.maskSensitivity ?? 0.48);
  const [forceParametric, setForceParametric] = useState(false);
  const [reconKind, setReconKind] = useState<'visual_hull' | 'parametric'>('parametric');

  useEffect(() => {
    setSensitivity(object.maskSensitivity ?? 0.48);
    setForceParametric(false);
  }, [object.id, object.maskSensitivity]);

  useEffect(() => {
    viewModeRef.current = inspectTab;
    const h = handlesRef.current;
    if (h) {
      h.modelGroup.visible = inspectTab !== 'wireframe';
      h.wireframeGroup.visible = inspectTab === 'wireframe';
      requestRenderRef.current();
    }
  }, [inspectTab]);

  useEffect(() => {
    showDimsRef.current = showDims;
    const h = handlesRef.current;
    if (h) {
      h.dimensionsGroup.visible = showDims;
      requestRenderRef.current();
    }
  }, [showDims]);

  useEffect(() => {
    autoRotateRef.current = autoRotate;
    requestRenderRef.current();
  }, [autoRotate]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2)
    );
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x16181d);
    scene.fog = new THREE.FogExp2(0x16181d, 0.09);

    const envTex = applyStudioEnvironment(renderer, scene);

    const camera = new THREE.PerspectiveCamera(
      40,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.08,
      60
    );
    camera.position.set(2.1, 1.55, 2.55);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 1.1;
    controls.maxDistance = 6.0;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.target.set(0, 0.6, 0);
    controls.autoRotate = !isSoftwareGl && autoRotateRef.current;
    controls.autoRotateSpeed = 1.25;

    // 3-point studio lighting rig
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x26262a, 0.75);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e6, 1.85);
    keyLight.position.set(3.2, 4.8, 3.0);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 14;
    keyLight.shadow.camera.left = -2.2;
    keyLight.shadow.camera.right = 2.2;
    keyLight.shadow.camera.top = 2.2;
    keyLight.shadow.camera.bottom = -2.2;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x9ec5ff, 0.85);
    rimLight.position.set(-3.2, 2.4, -3.0);
    scene.add(rimLight);

    // Subtle studio floor turntable stage
    const floorGeo = new THREE.CylinderGeometry(1.65, 1.72, 0.04, 64);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x20232a,
      roughness: 0.72,
      metalness: 0.15,
    });
    const floorDisc = new THREE.Mesh(floorGeo, floorMat);
    floorDisc.position.y = -0.021;
    floorDisc.receiveShadow = true;
    scene.add(floorDisc);

    const ringGeo = new THREE.RingGeometry(1.48, 1.5, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xe04f26,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.001;
    scene.add(ring);

    const grid = new THREE.GridHelper(12, 24, 0x2c303a, 0x22252d);
    grid.position.y = -0.04;
    scene.add(grid);

    let disposed = false;
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let animatingLoop = !isSoftwareGl;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function requestRender() {
      if (disposed) return;
      controls.autoRotate = !isSoftwareGl && autoRotateRef.current;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        controls.update();
        renderer.render(scene, camera);
        const done = () => {
          renderBusy = false;
          if (renderDirty || (!isSoftwareGl && controls.autoRotate)) {
            requestRender();
          }
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    requestRenderRef.current = requestRender;
    resetCameraRef.current = () => {
      camera.position.set(2.1, 1.55, 2.55);
      controls.target.set(0, handlesRef.current ? handlesRef.current.localSize.y * 0.45 : 0.6, 0);
      controls.update();
      requestRender();
    };

    const onControlChange = () => {
      if (isSoftwareGl || !controls.autoRotate) {
        requestRender();
      }
    };
    controls.addEventListener('change', onControlChange);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglUnavailable(true);
    };
    const onContextRestored = () => {
      setWebglUnavailable(false);
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const onResize = () => {
      if (!container || disposed) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    // Build and add the 3D object
    buildCapturedObject3D(object, renderer.capabilities.getMaxAnisotropy(), {
      overrideSensitivity: sensitivity,
      forceParametric,
    }).then((handles) => {
      if (disposed) {
        disposeObject3D(handles.root);
        return;
      }
      handlesRef.current = handles;
      setReconKind(handles.reconstructionKind);
      handles.modelGroup.visible = viewModeRef.current !== 'wireframe';
      handles.wireframeGroup.visible = viewModeRef.current === 'wireframe';
      handles.dimensionsGroup.visible = showDimsRef.current;
      scene.add(handles.root);

      controls.target.set(0, handles.localSize.y * 0.48, 0);
      controls.update();

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }
      requestRender();
    });

    if (animatingLoop && !isSoftwareGl) {
      requestRender();
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      if (handlesRef.current) {
        disposeObject3D(handlesRef.current.root);
        handlesRef.current = null;
      }
      disposeObject3D(floorDisc);
      disposeObject3D(ring);
      envTex.dispose();
      renderer.dispose();
    };
  }, [object, sensitivity, forceParametric]);

  const hasFrames = object.frames && object.frames.length > 0;
  const activeFrame = hasFrames ? object.frames[scrubIndex % object.frames.length] : null;

  return (
    <div className="relative w-full h-[540px] sm:h-[600px] rounded-2xl overflow-hidden bg-[#16181D] border border-black/10">
      {/* Isolated WebGL Mount Container */}
      <div
        ref={mountRef}
        className={`w-full h-full ${inspectTab === 'frames' ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
      />

      {/* Fallback if WebGL unavailable */}
      {webglUnavailable && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#16181D] text-white p-6 text-center">
          <img
            src={object.thumbnailUrl}
            alt={object.title}
            className="w-56 h-56 object-cover rounded-xl mb-4"
            referrerPolicy="no-referrer"
          />
          <p className="text-sm text-white/80">
            Interactive 3D preview requires WebGL. You can still inspect captured angles or launch AR on your phone.
          </p>
        </div>
      )}

      {/* 360° Frame Filmstrip Scrubbing Mode */}
      {inspectTab === 'frames' && (
        <div className="absolute inset-0 bg-[#16181D] flex flex-col items-center justify-center p-6 pb-24">
          {hasFrames && activeFrame ? (
            <>
              <div className="relative w-72 h-72 sm:w-80 sm:h-80 rounded-2xl overflow-hidden border border-white/15 bg-black">
                <img
                  src={activeFrame.dataUrl}
                  alt={`${object.title} at ${activeFrame.angleDeg}°`}
                  className="w-full h-full object-cover"
                />
                <span className="absolute top-3 left-3 font-mono text-xs bg-black/75 text-white px-2 py-1 rounded-md">
                  {activeFrame.angleDeg}°
                </span>
              </div>
              <div className="w-full max-w-md mt-5 flex items-center gap-3">
                <span className="font-mono text-xs text-white/60">0°</span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, object.frames.length - 1)}
                  value={scrubIndex}
                  onChange={(e) => setScrubIndex(Number(e.target.value))}
                  className="w-full accent-[#E04F26]"
                />
                <span className="font-mono text-xs text-white/60">360°</span>
              </div>
            </>
          ) : (
            <div className="text-center max-w-sm">
              <img
                src={object.thumbnailUrl}
                alt={object.title}
                className="w-56 h-56 object-cover rounded-2xl mx-auto mb-4 border border-white/10"
                referrerPolicy="no-referrer"
              />
              <p className="text-xs text-white/70">
                Built-in showcase item uses procedural 3D studio geometry. Record your own object to scrub raw 360° video frames.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Minimal Top-Left Spec Overlay (No pills, clean typographic lines) */}
      <div className="absolute top-4 left-4 pointer-events-none select-none bg-[#111315]/85 border border-white/10 rounded-xl px-3.5 py-2.5 text-white">
        <div className="text-xs font-medium tracking-tight">{object.title}</div>
        <div className="font-mono text-[11px] text-white/65 mt-0.5 tabular-nums">
          {object.dimensionsCm.width} × {object.dimensionsCm.height} × {object.dimensionsCm.depth} cm · {reconKind === 'visual_hull' ? 'Exact 3D Hull' : 'Parametric 3D'}
        </div>
      </div>

      {/* Collapsible Bottom Control Dock (Zero Viewport Occlusion, no backdrop-filter over WebGL) */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 w-[min(92vw,780px)] flex flex-col items-center">
        <button
          type="button"
          onClick={() => setHudCollapsed((v) => !v)}
          className="mb-1.5 px-3 py-1 text-[11px] font-medium text-white/80 hover:text-white bg-[#111315]/90 border border-white/10 rounded-lg inline-flex items-center gap-1 transition-colors"
        >
          {hudCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              Show Controls
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              Hide Controls
            </>
          )}
        </button>

        {!hudCollapsed && object.frames.length >= 4 && inspectTab !== 'frames' && (
          <div className="w-full mb-1.5 bg-[#111315]/90 border border-white/10 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-3 text-white text-xs">
            <div className="flex items-center gap-2.5 flex-1 min-w-[200px]">
              <span className="text-white/75 whitespace-nowrap">Carve Mask</span>
              <input
                type="range"
                min={0.15}
                max={0.85}
                step={0.05}
                value={sensitivity}
                onChange={(e) => setSensitivity(Number(e.target.value))}
                onMouseUp={() => {
                  onSensitivityCommitted?.(sensitivity);
                  fetch(`/api/objects/${encodeURIComponent(object.id)}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ maskSensitivity: sensitivity }),
                  }).catch(() => {});
                }}
                onTouchEnd={() => {
                  onSensitivityCommitted?.(sensitivity);
                  fetch(`/api/objects/${encodeURIComponent(object.id)}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ maskSensitivity: sensitivity }),
                  }).catch(() => {});
                }}
                className="flex-1 accent-[#E04F26]"
              />
              <span className="font-mono text-[11px] text-white/70 tabular-nums">
                {Math.round(sensitivity * 100)}%
              </span>
            </div>
            <button
              type="button"
              onClick={() => setForceParametric((v) => !v)}
              className="px-2.5 py-1 text-[11px] font-medium bg-white/10 hover:bg-white/18 rounded-lg whitespace-nowrap"
            >
              {forceParametric ? 'Use Exact 3D Hull' : 'Switch to Smooth Shell'}
            </button>
          </div>
        )}

        {!hudCollapsed && (
          <div className="w-full bg-[#111315]/92 border border-white/12 rounded-2xl p-2 flex flex-wrap items-center justify-between gap-2 text-white">
            {/* View Mode Segmented Tabs */}
            <div className="flex items-center gap-1 bg-white/6 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setInspectTab('model')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  inspectTab === 'model'
                    ? 'bg-white text-[#111315]'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                <Box className="w-3.5 h-3.5" />
                3D Model
              </button>
              <button
                type="button"
                onClick={() => setInspectTab('wireframe')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  inspectTab === 'wireframe'
                    ? 'bg-white text-[#111315]'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                Structure
              </button>
              <button
                type="button"
                onClick={() => setInspectTab('frames')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  inspectTab === 'frames'
                    ? 'bg-white text-[#111315]'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                360° Frames
              </button>
            </div>

            {/* Utility Toggles */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowDims((d) => !d)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  showDims
                    ? 'border-[#E04F26] text-[#E04F26] bg-[#E04F26]/10'
                    : 'border-white/10 text-white/75 hover:text-white'
                }`}
              >
                <Ruler className="w-3.5 h-3.5" />
                Box
              </button>

              <button
                type="button"
                onClick={() => setAutoRotate((a) => !a)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  autoRotate
                    ? 'border-white/30 text-white bg-white/10'
                    : 'border-white/10 text-white/70 hover:text-white'
                }`}
              >
                Spin
              </button>

              <button
                type="button"
                onClick={() => resetCameraRef.current()}
                title="Reset camera angle"
                className="p-2 text-white/75 hover:text-white border border-white/10 rounded-lg transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Primary Actions: QR & AR */}
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onOpenQR}
                className="px-3.5 py-2 text-xs font-medium bg-white/12 hover:bg-white/20 text-white rounded-xl transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <QrCode className="w-3.5 h-3.5" />
                QR Code
              </button>
              <button
                type="button"
                onClick={onOpenAR}
                className="px-4 py-2 text-xs font-medium bg-[#E04F26] hover:bg-[#c8431e] text-white rounded-xl transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Scan className="w-3.5 h-3.5" />
                Place in AR
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
