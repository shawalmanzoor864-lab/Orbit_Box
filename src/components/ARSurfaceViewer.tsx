import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  ArrowLeft,
  Camera,
  Check,
  Compass,
  MessageSquare,
  Move,
  Ruler,
  Send,
  Sparkles,
} from 'lucide-react';
import type { CapturedObject, RecipientReview } from '../types';
import {
  applyStudioEnvironment,
  buildCapturedObject3D,
  type BuiltObjectHandles,
} from '../three/objectBuilder';
import { detectSoftwareWebGL, disposeObject3D } from '../three/rendererUtils';

interface ARSurfaceViewerProps {
  object: CapturedObject;
  onExit: () => void;
  onReviewSubmitted: (review: RecipientReview) => void;
}

const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _hitPoint = new THREE.Vector3();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

export const ARSurfaceViewer: React.FC<ARSurfaceViewerProps> = ({
  object,
  onExit,
  onReviewSubmitted,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const overlayRootRef = useRef<HTMLDivElement | null>(null);
  const startStandardLoopRef = useRef<(() => void) | null>(null);

  const handlesRef = useRef<BuiltObjectHandles | null>(null);
  const reticleRef = useRef<THREE.Group | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);

  const placedRef = useRef(false);
  const anchorPosRef = useRef(new THREE.Vector3(0, 0, 0));
  const yawOffsetRef = useRef(0);
  const targetOrbitYawRef = useRef(0);
  const smoothOrbitYawRef = useRef(0);
  const targetOrbitPitchRef = useRef(0.38);
  const smoothOrbitPitchRef = useRef(0.38);
  const targetDistRef = useRef(2.2);
  const smoothDistRef = useRef(2.2);
  const scaleMultRef = useRef(1.0);
  const gyroBaseAlphaRef = useRef<number | null>(null);
  const gyroActiveRef = useRef(false);
  const showDimsRef = useRef(false);

  const [cameraReady, setCameraReady] = useState(false);
  const [studioSurfaceFallback, setStudioSurfaceFallback] = useState(false);
  const [cameraStatusMsg, setCameraStatusMsg] = useState<string | null>(null);
  const [placed, setPlaced] = useState(false);
  const [scaleMult, setScaleMult] = useState(1.0);
  const [showDims, setShowDims] = useState(false);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [needsIosMotionBtn, setNeedsIosMotionBtn] = useState(false);
  const [webXrSupported, setWebXrSupported] = useState(false);
  const [webXrActive, setWebXrActive] = useState(false);

  // Recipient feedback drawer
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewStatus, setReviewStatus] = useState<'approved' | 'question'>('approved');
  const [authorName, setAuthorName] = useState('');
  const [comment, setComment] = useState('');
  const [sendingReview, setSendingReview] = useState(false);
  const [reviewSentToast, setReviewSentToast] = useState<string | null>(null);

  // Detect WebXR & iOS Motion permission requirement
  useEffect(() => {
    const navXr = navigator as Navigator & {
      xr?: { isSessionSupported: (mode: string) => Promise<boolean> };
    };
    if (navXr.xr?.isSessionSupported) {
      navXr.xr
        .isSessionSupported('immersive-ar')
        .then((ok) => setWebXrSupported(ok))
        .catch(() => {});
    }
    const DevOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DevOrient?.requestPermission === 'function') {
      setNeedsIosMotionBtn(true);
    } else {
      gyroActiveRef.current = true;
    }
  }, []);

  // Start rear phone camera feed
  const startRearCamera = useCallback(async () => {
    setCameraStatusMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setStudioSurfaceFallback(true);
      setCameraStatusMsg('Live camera unavailable — using 3D Studio Surface view.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);
      setStudioSurfaceFallback(false);
    } catch {
      setStudioSurfaceFallback(true);
      setCameraStatusMsg('Camera access declined — placed on Studio Surface mode.');
    }
  }, []);

  useEffect(() => {
    startRearCamera();
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [startRearCamera]);

  // Listen to phone gyroscope/compass so moving around the object rotates the 3D perspective in real time
  useEffect(() => {
    const onOrient = (e: DeviceOrientationEvent) => {
      if (!gyroActiveRef.current || typeof e.alpha !== 'number') return;
      if (gyroBaseAlphaRef.current === null) {
        gyroBaseAlphaRef.current = e.alpha;
        setGyroEnabled(true);
      }
      const deltaAlpha = ((e.alpha - gyroBaseAlphaRef.current) * Math.PI) / 180;
      targetOrbitYawRef.current = yawOffsetRef.current - deltaAlpha;

      if (typeof e.beta === 'number') {
        const clampedBeta = THREE.MathUtils.clamp(e.beta, 15, 85);
        targetOrbitPitchRef.current = THREE.MathUtils.mapLinear(
          clampedBeta,
          15,
          85,
          0.14,
          0.85
        );
      }
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, []);

  const enableIosMotion = async () => {
    const DevOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DevOrient?.requestPermission === 'function') {
      try {
        const res = await DevOrient.requestPermission();
        if (res === 'granted') {
          gyroActiveRef.current = true;
          gyroBaseAlphaRef.current = null;
          setGyroEnabled(true);
          setNeedsIosMotionBtn(false);
        }
      } catch {
        // Ignore
      }
    }
  };

  useEffect(() => {
    scaleMultRef.current = scaleMult;
    if (handlesRef.current) {
      handlesRef.current.root.scale.setScalar(scaleMult);
    }
  }, [scaleMult]);

  useEffect(() => {
    showDimsRef.current = showDims;
    if (handlesRef.current) {
      handlesRef.current.dimensionsGroup.visible = showDims;
    }
  }, [showDims]);

  // Initialize transparent AR WebGL overlay
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x000000, 0);
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.xr.enabled = true;
    rendererRef.current = renderer;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    sceneRef.current = scene;
    const envTex = applyStudioEnvironment(renderer, scene);

    const camera = new THREE.PerspectiveCamera(
      52,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.05,
      50
    );
    cameraRef.current = camera;

    // 3-point AR lighting matching real daylight / indoor environments
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x334155, 0.95);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff7ed, 1.85);
    key.position.set(2.5, 4.5, 2.5);
    key.castShadow = !isSoftwareGl;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.bias = -0.0005;
    scene.add(key);

    const rim = new THREE.DirectionalLight(0xcbd5e1, 0.7);
    rim.position.set(-2.5, 2.0, -2.5);
    scene.add(rim);

    // Surface placement reticle & subtle horizontal plane guide
    const reticleGroup = new THREE.Group();
    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.36, 48),
      new THREE.MeshBasicMaterial({
        color: 0xe04f26,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
      })
    );
    outerRing.rotation.x = -Math.PI / 2;
    reticleGroup.add(outerRing);

    const innerDot = new THREE.Mesh(
      new THREE.CircleGeometry(0.055, 24),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
      })
    );
    innerDot.rotation.x = -Math.PI / 2;
    innerDot.position.y = 0.002;
    reticleGroup.add(innerDot);

    const surfaceGrid = new THREE.GridHelper(3.2, 16, 0xffffff, 0xffffff);
    const gridMats = Array.isArray(surfaceGrid.material)
      ? surfaceGrid.material
      : [surfaceGrid.material];
    gridMats.forEach((m) => {
      m.transparent = true;
      m.opacity = 0.16;
    });
    reticleGroup.add(surfaceGrid);
    scene.add(reticleGroup);
    reticleRef.current = reticleGroup;

    let disposed = false;
    let frameId = 0;

    buildCapturedObject3D(object, renderer.capabilities.getMaxAnisotropy()).then(
      (handles) => {
        if (disposed) {
          disposeObject3D(handles.root);
          return;
        }
        handlesRef.current = handles;
        handles.root.visible = false;
        handles.dimensionsGroup.visible = showDimsRef.current;
        handles.root.scale.setScalar(scaleMultRef.current);
        scene.add(handles.root);
      }
    );

    // Touch & pointer interaction: tap surface to place, drag to orbit 360°, pinch to scale
    let dragging = false;
    let pointerDownMoved = false;
    let lastX = 0;
    let lastY = 0;
    let pinchStartDist = 0;
    let pinchStartScale = 1;

    const canvas = renderer.domElement;

    const placeAtClientPoint = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_ndc, camera);
      if (_raycaster.ray.intersectPlane(_groundPlane, _hitPoint)) {
        _hitPoint.x = THREE.MathUtils.clamp(_hitPoint.x, -1.8, 1.8);
        _hitPoint.z = THREE.MathUtils.clamp(_hitPoint.z, -1.8, 1.8);
        anchorPosRef.current.copy(_hitPoint);
        if (handlesRef.current) {
          handlesRef.current.root.position.copy(_hitPoint);
          handlesRef.current.root.visible = true;
        }
        placedRef.current = true;
        setPlaced(true);
        if (reticleRef.current) {
          reticleRef.current.position.copy(_hitPoint);
          outerRing.visible = false;
          innerDot.visible = false;
        }
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dragging = true;
      pointerDownMoved = false;
      lastX = e.clientX;
      lastY = e.clientY;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        pointerDownMoved = true;
      }
      lastX = e.clientX;
      lastY = e.clientY;

      yawOffsetRef.current -= dx * 0.0085;
      targetOrbitYawRef.current -= dx * 0.0085;
      targetOrbitPitchRef.current = THREE.MathUtils.clamp(
        targetOrbitPitchRef.current + dy * 0.005,
        0.12,
        1.15
      );
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (!pointerDownMoved && !placedRef.current) {
        placeAtClientPoint(e.clientX, e.clientY);
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      targetDistRef.current = THREE.MathUtils.clamp(
        targetDistRef.current + e.deltaY * 0.0018,
        1.15,
        4.5
      );
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchStartDist = Math.hypot(dx, dy);
        pinchStartScale = scaleMultRef.current;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const nextScale = THREE.MathUtils.clamp(
          pinchStartScale * (dist / pinchStartDist),
          0.45,
          2.2
        );
        scaleMultRef.current = nextScale;
        setScaleMult(Number(nextScale.toFixed(2)));
        if (handlesRef.current) {
          handlesRef.current.root.scale.setScalar(nextScale);
        }
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchmove', onTouchMove, { passive: true });

    const onResize = () => {
      if (!container || disposed) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    const clock = new THREE.Clock();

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

    const animate = () => {
      if (disposed || renderer.xr.isPresenting) return;
      const delta = Math.min(0.05, clock.getDelta());

      smoothOrbitYawRef.current = THREE.MathUtils.damp(
        smoothOrbitYawRef.current,
        targetOrbitYawRef.current,
        8,
        delta
      );
      smoothOrbitPitchRef.current = THREE.MathUtils.damp(
        smoothOrbitPitchRef.current,
        targetOrbitPitchRef.current,
        8,
        delta
      );
      smoothDistRef.current = THREE.MathUtils.damp(
        smoothDistRef.current,
        targetDistRef.current,
        8,
        delta
      );

      const targetY = handlesRef.current ? handlesRef.current.localSize.y * 0.42 : 0.45;
      const r = smoothDistRef.current;
      const pitch = smoothOrbitPitchRef.current;
      const yaw = smoothOrbitYawRef.current;

      camera.position.set(
        anchorPosRef.current.x + Math.sin(yaw) * Math.cos(pitch) * r,
        Math.sin(pitch) * r + targetY * 0.35,
        anchorPosRef.current.z + Math.cos(yaw) * Math.cos(pitch) * r
      );
      camera.lookAt(
        anchorPosRef.current.x,
        targetY,
        anchorPosRef.current.z
      );

      if (!placedRef.current && reticleRef.current) {
        outerRing.rotation.z += delta * 0.6;
      }

      renderer.render(scene, camera);
      if (isSoftwareGl) {
        afterDraw(animate);
      } else {
        frameId = requestAnimationFrame(animate);
      }
    };

    const startStandardLoop = () => {
      if (disposed || renderer.xr.isPresenting) return;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      if (isSoftwareGl) {
        afterDraw(animate);
      } else {
        frameId = requestAnimationFrame(animate);
      }
    };
    startStandardLoopRef.current = startStandardLoop;
    startStandardLoop();

    return () => {
      disposed = true;
      startStandardLoopRef.current = null;
      renderer.setAnimationLoop(null);
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      if (handlesRef.current) {
        disposeObject3D(handlesRef.current.root);
        handlesRef.current = null;
      }
      disposeObject3D(reticleGroup);
      envTex.dispose();
      renderer.dispose();
    };
  }, [object]);

  const handlePlaceNow = () => {
    anchorPosRef.current.set(0, 0, 0);
    if (handlesRef.current) {
      handlesRef.current.root.position.set(0, 0, 0);
      handlesRef.current.root.visible = true;
    }
    if (reticleRef.current) {
      reticleRef.current.position.set(0, 0, 0);
      reticleRef.current.children.forEach((c, idx) => {
        if (idx < 2) c.visible = false;
      });
    }
    placedRef.current = true;
    setPlaced(true);
  };

  const handleReposition = () => {
    placedRef.current = false;
    setPlaced(false);
    if (handlesRef.current) {
      handlesRef.current.root.visible = false;
    }
    if (reticleRef.current) {
      reticleRef.current.children.forEach((c) => {
        c.visible = true;
      });
    }
  };

  const handleStartWebXR = async () => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const navXr = navigator as Navigator & {
      xr?: {
        requestSession: (mode: string, init?: unknown) => Promise<XRSession>;
      };
    };
    if (!renderer || !scene || !camera || !navXr.xr) return;

    const overlayEl = overlayRootRef.current;
    const configs: Record<string, unknown>[] = [];
    if (overlayEl) {
      configs.push({
        optionalFeatures: ['hit-test', 'local-floor', 'dom-overlay'],
        domOverlay: { root: overlayEl },
      });
    }
    configs.push({ optionalFeatures: ['hit-test', 'local'] });
    configs.push({});

    let session: XRSession | null = null;
    for (const cfg of configs) {
      try {
        session = await navXr.xr.requestSession('immersive-ar', cfg);
        break;
      } catch {
        // Try next looser WebXR configuration
      }
    }

    if (!session) {
      setWebXrSupported(false);
      setCameraStatusMsg('Using Live Camera 360° Surface AR on this device.');
      window.setTimeout(() => setCameraStatusMsg(null), 3200);
      return;
    }

    try {
      setWebXrActive(true);
      setCameraStatusMsg(null);
      renderer.xr.setReferenceSpaceType('local');
      await renderer.xr.setSession(session);

      let hitTestSource: XRHitTestSource | null = null;
      let hitTestReady = false;
      try {
        const viewerSpace = await session.requestReferenceSpace('viewer');
        if (session.requestHitTestSource) {
          hitTestSource = (await session.requestHitTestSource({ space: viewerSpace })) ?? null;
        }
      } catch {
        hitTestSource = null;
      }

      if (handlesRef.current) {
        handlesRef.current.root.position.set(0, -0.35, -0.9);
        handlesRef.current.root.visible = true;
        placedRef.current = true;
        setPlaced(true);
      }

      const onSelect = () => {
        if (!handlesRef.current) return;
        if (reticleRef.current && hitTestReady) {
          handlesRef.current.root.position.copy(reticleRef.current.position);
        }
        handlesRef.current.root.visible = true;
        placedRef.current = true;
        setPlaced(true);
      };
      session.addEventListener('select', onSelect);

      session.addEventListener('end', () => {
        if (hitTestSource) {
          try {
            hitTestSource.cancel();
          } catch {
            // Ignore
          }
          hitTestSource = null;
        }
        renderer.setAnimationLoop(null);
        setWebXrActive(false);
        startStandardLoopRef.current?.();
      });

      const xrMatrix = new THREE.Matrix4();
      renderer.setAnimationLoop((_time, xrFrame) => {
        if (xrFrame && hitTestSource) {
          const refSpace = renderer.xr.getReferenceSpace();
          if (refSpace) {
            const results = xrFrame.getHitTestResults(hitTestSource);
            if (results.length > 0) {
              const pose = results[0].getPose(refSpace);
              if (pose && reticleRef.current) {
                hitTestReady = true;
                xrMatrix.fromArray(pose.transform.matrix);
                reticleRef.current.position.setFromMatrixPosition(xrMatrix);
              }
            }
          }
        }
        renderer.render(scene, camera);
      });
    } catch {
      setWebXrActive(false);
      setWebXrSupported(false);
      renderer.setAnimationLoop(null);
      startStandardLoopRef.current?.();
      setCameraStatusMsg('Using Live Camera 360° Surface AR on this device.');
      window.setTimeout(() => setCameraStatusMsg(null), 3200);
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!comment.trim()) return;
    setSendingReview(true);
    try {
      const res = await fetch(`/api/objects/${encodeURIComponent(object.id)}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorName: authorName.trim() || 'Recipient',
          status: reviewStatus,
          comment: comment.trim(),
        }),
      });
      const payload = await res.json();
      if (res.ok && payload.review) {
        onReviewSubmitted(payload.review);
        setReviewOpen(false);
        setComment('');
        setReviewSentToast(
          reviewStatus === 'approved'
            ? 'Approval sent to the buyer!'
            : 'Feedback sent to the buyer!'
        );
        window.setTimeout(() => setReviewSentToast(null), 3200);
      }
    } finally {
      setSendingReview(false);
    }
  };

  return (
    <div
      ref={overlayRootRef}
      className="fixed inset-0 z-50 bg-[#0F1114] text-white overflow-hidden select-none"
    >
      {/* Live Camera Background Layer */}
      <video
        ref={videoRef}
        playsInline
        muted
        className={`absolute inset-0 w-full h-full object-cover ${
          cameraReady && !studioSurfaceFallback ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Clean Architectural Studio Surface Backdrop when Camera is off/unavailable */}
      {(studioSurfaceFallback || !cameraReady) && (
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 42%, #2B2F37 0%, #17191E 65%, #0F1114 100%)',
          }}
        />
      )}

      {/* Transparent WebGL Three.js AR Canvas */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Top Compact Bar (single-line, within 15% height cap) */}
      <div className="absolute top-0 left-0 right-0 z-20 p-2.5 sm:p-4 flex items-center justify-between gap-2 pointer-events-none">
        <button
          type="button"
          onClick={onExit}
          className="pointer-events-auto min-h-[44px] px-3 py-2 bg-[#111315]/88 border border-white/15 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 hover:bg-[#111315] whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          Exit
        </button>

        <div className="pointer-events-auto flex-1 min-w-0 max-w-[220px] sm:max-w-xs bg-[#111315]/88 border border-white/15 rounded-xl px-3 py-1.5 text-center">
          <div className="text-xs font-medium truncate">{object.title}</div>
          <div className="font-mono text-[10px] text-white/70 tabular-nums truncate">
            {object.dimensionsCm.width} × {object.dimensionsCm.height} × {object.dimensionsCm.depth} cm
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
          {needsIosMotionBtn && (
            <button
              type="button"
              onClick={enableIosMotion}
              className="min-h-[44px] px-2.5 py-2 bg-[#E04F26] text-white rounded-xl text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Compass className="w-4 h-4 shrink-0" />
              360°
            </button>
          )}
          <button
            type="button"
            onClick={() => setStudioSurfaceFallback((v) => !v)}
            title="Toggle Live Camera vs Studio Surface"
            className="min-h-[44px] min-w-[44px] px-2.5 py-2 bg-[#111315]/88 border border-white/15 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">
              {studioSurfaceFallback ? 'Live Cam' : 'Studio'}
            </span>
          </button>
        </div>
      </div>

      {/* Placement Guidance Prompt before Anchor */}
      {!placed && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-20 w-[min(90vw,360px)] pointer-events-none text-center">
          <div className="bg-[#111315]/90 border border-white/15 rounded-2xl px-4 py-3 text-xs text-white/90">
            Aim at a flat table or floor, then tap anywhere on the surface to place the 3D object.
          </div>
        </div>
      )}

      {/* Sender's Note Toast / Status */}
      {object.senderNote && placed && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-20 w-[min(92vw,420px)] pointer-events-none">
          <div className="bg-[#111315]/88 border border-white/12 rounded-xl px-4 py-2.5 text-xs text-white/90 text-center">
            “{object.senderNote}”
          </div>
        </div>
      )}

      {cameraStatusMsg && (
        <div className="absolute top-32 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 bg-[#111315]/90 border border-white/15 rounded-lg text-[11px] text-white/75">
          {cameraStatusMsg}
        </div>
      )}

      {reviewSentToast && (
        <div className="absolute top-24 left-1/2 -translate-x-1/2 z-30 px-4 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-medium shadow-lg">
          {reviewSentToast}
        </div>
      )}

      {/* Natural Thumb-Zone Bottom AR Control Dock */}
      <div className="absolute bottom-0 left-0 right-0 z-20 p-3 sm:p-4 flex flex-col items-center gap-2.5 pointer-events-none">
        {placed && (
          <div className="pointer-events-auto w-[min(94vw,560px)] bg-[#111315]/90 border border-white/12 rounded-2xl px-4 py-2.5 flex items-center gap-3">
            <span className="font-mono text-[11px] text-white/70 whitespace-nowrap">
              Scale {scaleMult.toFixed(1)}×
            </span>
            <input
              type="range"
              min={0.5}
              max={2.0}
              step={0.1}
              value={scaleMult}
              onChange={(e) => setScaleMult(Number(e.target.value))}
              className="flex-1 accent-[#E04F26]"
            />
            <button
              type="button"
              onClick={() => setScaleMult(1.0)}
              className="px-2.5 py-1 text-[11px] font-medium bg-white/10 hover:bg-white/20 rounded-lg whitespace-nowrap"
            >
              1:1 Size
            </button>
          </div>
        )}

        <div className="pointer-events-auto w-[min(94vw,560px)] bg-[#111315]/94 border border-white/15 rounded-2xl p-2 flex flex-wrap items-center justify-between gap-2">
          {!placed ? (
            <button
              type="button"
              onClick={handlePlaceNow}
              className="flex-1 min-h-[44px] px-4 py-2.5 bg-[#E04F26] hover:bg-[#c8431e] text-white text-sm font-medium rounded-xl inline-flex items-center justify-center gap-2"
            >
              <Sparkles className="w-4 h-4" />
              Place 3D Object on Surface
            </button>
          ) : (
            <>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleReposition}
                  className="min-h-[44px] px-3 py-2 text-xs font-medium bg-white/10 hover:bg-white/18 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Move className="w-3.5 h-3.5" />
                  Move
                </button>
                <button
                  type="button"
                  onClick={() => setShowDims((v) => !v)}
                  className={`min-h-[44px] px-3 py-2 text-xs font-medium rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap ${
                    showDims ? 'bg-[#E04F26] text-white' : 'bg-white/10 hover:bg-white/18'
                  }`}
                >
                  <Ruler className="w-3.5 h-3.5" />
                  Box
                </button>
                {gyroEnabled && (
                  <span className="hidden sm:inline-block font-mono text-[10px] text-white/60 px-2">
                    360° Motion On
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 ml-auto">
                {webXrSupported && !webXrActive && (
                  <button
                    type="button"
                    onClick={handleStartWebXR}
                    className="min-h-[44px] px-3 py-2 text-xs font-medium bg-white text-[#111315] rounded-xl whitespace-nowrap"
                  >
                    WebXR AR
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setReviewStatus('approved');
                    setReviewOpen(true);
                  }}
                  className="min-h-[44px] px-3.5 py-2 text-xs font-medium bg-[#E04F26] hover:bg-[#c8431e] text-white rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  Approve / Note
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Recipient Feedback Bottom Sheet */}
      {reviewOpen && (
        <div className="fixed inset-0 z-40 bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleReviewSubmit}
            className="w-full max-w-md bg-white text-[#111315] rounded-t-3xl sm:rounded-2xl p-6 space-y-4"
          >
            <div className="w-10 h-1.5 bg-black/15 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">Send Your Feedback</h3>
              <button
                type="button"
                onClick={() => setReviewOpen(false)}
                className="text-xs font-medium text-[#6B7078] hover:text-[#111315]"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 p-1 bg-[#F6F6F4] rounded-xl">
              <button
                type="button"
                onClick={() => setReviewStatus('approved')}
                className={`py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 ${
                  reviewStatus === 'approved'
                    ? 'bg-white text-[#111315] shadow-sm'
                    : 'text-[#6B7078]'
                }`}
              >
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Looks Great — Buy It
              </button>
              <button
                type="button"
                onClick={() => setReviewStatus('question')}
                className={`py-2 text-xs font-medium rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 ${
                  reviewStatus === 'question'
                    ? 'bg-white text-[#111315] shadow-sm'
                    : 'text-[#6B7078]'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#E04F26]" />
                Not Quite Right
              </button>
            </div>

            <input
              type="text"
              value={authorName}
              onChange={(e) => setAuthorName(e.target.value)}
              placeholder="Your name (e.g., Alex)"
              className="w-full px-3.5 py-2.5 text-sm bg-[#F6F6F4] border border-black/10 rounded-xl focus:outline-none focus:border-[#E04F26]"
            />

            <textarea
              rows={3}
              required
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={
                reviewStatus === 'approved'
                  ? 'Looks great on my table! Size and color are spot on.'
                  : 'Could you check a different color or smaller size?'
              }
              className="w-full px-3.5 py-2.5 text-sm bg-[#F6F6F4] border border-black/10 rounded-xl focus:outline-none focus:border-[#E04F26] resize-none"
            />

            <button
              type="submit"
              disabled={sendingReview || !comment.trim()}
              className="w-full py-3 bg-[#111315] hover:bg-black/85 disabled:opacity-40 text-white text-sm font-medium rounded-xl inline-flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4" />
              {sendingReview ? 'Sending...' : 'Send Reaction'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
