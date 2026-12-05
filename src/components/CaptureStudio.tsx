import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Camera,
  Check,
  Film,
  ImagePlus,
  Loader2,
  RotateCcw,
  Square,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import type {
  AngleFrame,
  BoundingBoxAspect,
  CapturedObject,
  ShapeProfile,
} from '../types';
import { previewSilhouetteMask } from '../three/visualHullBuilder';

interface CaptureStudioProps {
  onObjectCreated: (obj: CapturedObject) => void;
  onCancel: () => void;
}

const BOX_RATIOS: Record<BoundingBoxAspect, { label: string; w: number; h: number }> = {
  cube: { label: 'Cube 1:1', w: 0.62, h: 0.68 },
  tall: { label: 'Tall 3:4', w: 0.48, h: 0.76 },
  wide: { label: 'Wide 4:3', w: 0.74, h: 0.56 },
  flat: { label: 'Low 16:9', w: 0.78, h: 0.44 },
};

const TOTAL_SECTORS = 24;

export const CaptureStudio: React.FC<CaptureStudioProps> = ({
  onObjectCreated,
  onCancel,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const sweepTimerRef = useRef<number | null>(null);
  const startHeadingRef = useRef<number | null>(null);
  const currentHeadingRef = useRef<number | null>(null);
  const capturedSectorsRef = useRef<Map<number, AngleFrame>>(new Map());

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [boxAspect, setBoxAspect] = useState<BoundingBoxAspect>('cube');
  const [boxWidth, setBoxWidth] = useState(0.58);
  const [boxHeight, setBoxHeight] = useState(0.62);
  const [boxTiltDeg, setBoxTiltDeg] = useState(26);
  const [dragHandle, setDragHandle] = useState<'corner' | 'top' | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [frames, setFrames] = useState<AngleFrame[]>([]);
  const [activeAngleIdx, setActiveAngleIdx] = useState<number>(0);
  const [isExtractingVideo, setIsExtractingVideo] = useState(false);
  const [extractProgress, setExtractProgress] = useState(0);

  const [title, setTitle] = useState('');
  const [senderNote, setSenderNote] = useState('');
  const [maskSensitivity, setMaskSensitivity] = useState(0.48);
  const [bgFrameUrl, setBgFrameUrl] = useState<string | undefined>(undefined);
  const [showMaskPreview, setShowMaskPreview] = useState(false);
  const [maskPreviewUrl, setMaskPreviewUrl] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [manualShape, setManualShape] = useState<ShapeProfile>('rounded_product');
  const [manualWidth, setManualWidth] = useState('18');
  const [manualHeight, setManualHeight] = useState('20');
  const [manualDepth, setManualDepth] = useState('18');

  const stopCamera = useCallback(() => {
    if (sweepTimerRef.current !== null) {
      window.clearInterval(sweepTimerRef.current);
      sweepTimerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setIsRecording(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access is not available in this browser context. Upload a 360° video or multi-angle photos instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Camera permission was declined.';
      setCameraError(
        `Could not start live camera (${msg}). You can upload a 360° video or photos below.`
      );
    }
  }, []);

  useEffect(() => {
    startCamera();
    return () => stopCamera();
  }, [startCamera, stopCamera]);

  // Track device pitch subtly so 3D capture box tilts with camera angle
  useEffect(() => {
    const onOrient = (e: DeviceOrientationEvent) => {
      if (typeof e.alpha === 'number') {
        currentHeadingRef.current = e.alpha;
      }
      if (!dragHandle && typeof e.beta === 'number') {
        const mapped = Math.max(12, Math.min(58, e.beta * 0.55));
        setBoxTiltDeg(mapped);
      }
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, [dragHandle]);

  const applyBoxPreset = (key: BoundingBoxAspect) => {
    setBoxAspect(key);
    setBoxWidth(BOX_RATIOS[key].w);
    setBoxHeight(BOX_RATIOS[key].h);
  };

  useEffect(() => {
    if (!dragHandle) return;
    const onMove = (e: PointerEvent) => {
      const el = viewportBoxRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      if (dragHandle === 'corner') {
        const w = Math.max(0.28, Math.min(0.86, Math.abs(nx - 0.5) * 2));
        const h = Math.max(0.28, Math.min(0.86, Math.abs(ny - 0.52) * 2));
        setBoxWidth(Number(w.toFixed(3)));
        setBoxHeight(Number(h.toFixed(3)));
      } else if (dragHandle === 'top') {
        const tilt = Math.max(10, Math.min(62, (0.55 - ny) * 110));
        setBoxTiltDeg(Math.round(tilt));
      }
    };
    const onUp = () => setDragHandle(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [dragHandle]);

  const cropFrameFromElement = useCallback(
    (source: HTMLVideoElement | HTMLImageElement, srcW: number, srcH: number): string | null => {
      if (!srcW || !srcH) return null;
      const cropW = srcW * boxWidth;
      const cropH = srcH * boxHeight;
      const sx = (srcW - cropW) / 2;
      const sy = (srcH - cropH) / 2;

      const outSize = 360;
      const canvas = document.createElement('canvas');
      canvas.width = outSize;
      canvas.height = outSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = '#141619';
      ctx.fillRect(0, 0, outSize, outSize);
      const scale = Math.min(outSize / cropW, outSize / cropH);
      const dw = cropW * scale;
      const dh = cropH * scale;
      const dx = (outSize - dw) / 2;
      const dy = (outSize - dh) / 2;

      ctx.drawImage(source, sx, sy, cropW, cropH, dx, dy, dw, dh);
      return canvas.toDataURL('image/jpeg', 0.78);
    },
    [boxWidth, boxHeight]
  );

  const syncFramesFromMap = useCallback(() => {
    const ordered = Array.from(capturedSectorsRef.current.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, frame]) => frame);
    setFrames(ordered);
  }, []);

  const snapSingleFrame = useCallback(
    (explicitSector?: number) => {
      const video = videoRef.current;
      if (!video || !video.videoWidth) return;
      const dataUrl = cropFrameFromElement(video, video.videoWidth, video.videoHeight);
      if (!dataUrl) return;

      let sector = explicitSector;
      if (sector === undefined) {
        // Find next empty sector
        for (let i = 0; i < TOTAL_SECTORS; i++) {
          if (!capturedSectorsRef.current.has(i)) {
            sector = i;
            break;
          }
        }
        if (sector === undefined) {
          sector = activeAngleIdx % TOTAL_SECTORS;
        }
      }

      const angleDeg = Math.round((sector / TOTAL_SECTORS) * 360);
      capturedSectorsRef.current.set(sector, { angleDeg, dataUrl });
      setActiveAngleIdx((sector + 1) % TOTAL_SECTORS);
      syncFramesFromMap();
    },
    [activeAngleIdx, cropFrameFromElement, syncFramesFromMap]
  );

  const stopRecordingSweep = useCallback(() => {
    if (sweepTimerRef.current !== null) {
      window.clearInterval(sweepTimerRef.current);
      sweepTimerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setIsRecording(false);
  }, []);

  const startRecordingSweep = useCallback(async () => {
    if (!cameraActive || !streamRef.current) return;

    // Request iOS motion permission on gesture if available
    const DevOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DevOrient?.requestPermission === 'function') {
      try {
        await DevOrient.requestPermission();
      } catch {
        // Continue with timed orbital cadence
      }
    }

    setSubmitError(null);
    setIsRecording(true);
    startHeadingRef.current = currentHeadingRef.current;
    let stepCursor = capturedSectorsRef.current.size;

    try {
      const recorder = new MediaRecorder(streamRef.current);
      recorderRef.current = recorder;
      recorder.start();
    } catch {
      // MediaRecorder optional; frame capture continues via canvas sampling
    }

    // Immediate first frame at 0°
    snapSingleFrame(stepCursor % TOTAL_SECTORS);
    stepCursor++;

    sweepTimerRef.current = window.setInterval(() => {
      if (capturedSectorsRef.current.size >= TOTAL_SECTORS) {
        stopRecordingSweep();
        return;
      }

      let targetSector = stepCursor % TOTAL_SECTORS;
      if (
        startHeadingRef.current !== null &&
        currentHeadingRef.current !== null
      ) {
        const delta =
          ((currentHeadingRef.current - startHeadingRef.current) % 360 + 360) % 360;
        const headingSector = Math.floor((delta / 360) * TOTAL_SECTORS) % TOTAL_SECTORS;
        if (delta > 8 && !capturedSectorsRef.current.has(headingSector)) {
          targetSector = headingSector;
        }
      }

      snapSingleFrame(targetSector);
      stepCursor++;
    }, 380);
  }, [cameraActive, snapSingleFrame, stopRecordingSweep]);

  const handleVideoFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsExtractingVideo(true);
    setExtractProgress(0);
    setSubmitError(null);

    const url = URL.createObjectURL(file);
    const tempVideo = document.createElement('video');
    tempVideo.muted = true;
    tempVideo.playsInline = true;
    tempVideo.src = url;

    try {
      await new Promise<void>((resolve, reject) => {
        tempVideo.onloadedmetadata = () => resolve();
        tempVideo.onerror = () => reject(new Error('Could not decode uploaded video file.'));
      });

      const duration = Math.max(0.5, tempVideo.duration || 4);
      const count = TOTAL_SECTORS;
      capturedSectorsRef.current.clear();

      for (let i = 0; i < count; i++) {
        const t = (i / count) * duration;
        tempVideo.currentTime = Math.min(duration - 0.05, t);
        await new Promise<void>((resolve) => {
          tempVideo.onseeked = () => resolve();
        });
        const dataUrl = cropFrameFromElement(
          tempVideo,
          tempVideo.videoWidth,
          tempVideo.videoHeight
        );
        if (dataUrl) {
          const angleDeg = Math.round((i / count) * 360);
          capturedSectorsRef.current.set(i, { angleDeg, dataUrl });
        }
        setExtractProgress(Math.round(((i + 1) / count) * 100));
      }
      syncFramesFromMap();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Failed to extract 360° frames from video.'
      );
    } finally {
      URL.revokeObjectURL(url);
      setIsExtractingVideo(false);
      e.target.value = '';
    }
  };

  const handlePhotoBatchUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, TOTAL_SECTORS);
    if (files.length === 0) return;
    setSubmitError(null);

    const loaded = await Promise.all(
      files.map(
        (file) =>
          new Promise<HTMLImageElement | null>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              const img = new Image();
              img.onload = () => resolve(img);
              img.onerror = () => resolve(null);
              img.src = String(reader.result);
            };
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(file);
          })
      )
    );

    const valid = loaded.filter((img): img is HTMLImageElement => Boolean(img));
    if (valid.length === 0) return;

    capturedSectorsRef.current.clear();
    valid.forEach((img, idx) => {
      const dataUrl = cropFrameFromElement(img, img.width, img.height);
      if (dataUrl) {
        const sector = Math.round((idx / valid.length) * TOTAL_SECTORS) % TOTAL_SECTORS;
        capturedSectorsRef.current.set(sector, {
          angleDeg: Math.round((idx / valid.length) * 360),
          dataUrl,
        });
      }
    });
    syncFramesFromMap();
    e.target.value = '';
  };

  const clearAllFrames = () => {
    stopRecordingSweep();
    capturedSectorsRef.current.clear();
    setFrames([]);
    setActiveAngleIdx(0);
  };

  const removeFrame = (angleDeg: number) => {
    for (const [sector, frame] of capturedSectorsRef.current.entries()) {
      if (frame.angleDeg === angleDeg) {
        capturedSectorsRef.current.delete(sector);
        break;
      }
    }
    syncFramesFromMap();
  };

  useEffect(() => {
    if (!showMaskPreview || frames.length === 0) {
      setMaskPreviewUrl(null);
      return;
    }
    let active = true;
    previewSilhouetteMask(frames[0].dataUrl, maskSensitivity, bgFrameUrl).then(
      (url) => {
        if (active) setMaskPreviewUrl(url);
      }
    );
    return () => {
      active = false;
    };
  }, [showMaskPreview, frames, maskSensitivity, bgFrameUrl]);

  const captureEmptyBackground = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const dataUrl = cropFrameFromElement(video, video.videoWidth, video.videoHeight);
    if (dataUrl) setBgFrameUrl(dataUrl);
  };

  const submitCapture = async (useAiAnalysis: boolean) => {
    if (frames.length === 0) {
      setSubmitError('Capture or upload at least one angle before reconstructing.');
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const res = await fetch('/api/objects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || undefined,
          senderNote: senderNote.trim() || undefined,
          boxAspect,
          frames,
          maskSensitivity,
          bgFrameUrl,
          useAiAnalysis,
          manualSpec: !useAiAnalysis
            ? {
                shapeProfile: manualShape,
                widthCm: Number(manualWidth) || 18,
                heightCm: Number(manualHeight) || 20,
                depthCm: Number(manualDepth) || 18,
              }
            : undefined,
        }),
      });

      const payload = await res.json();
      if (!res.ok) {
        setSubmitError(payload.error || 'Failed to reconstruct 3D object.');
        if (payload.code === 'AI_ANALYSIS_ERROR') {
          setShowManualFallback(true);
        }
        return;
      }

      stopCamera();
      onObjectCreated(payload.object);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Network error saving capture.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const coveragePct = Math.round((frames.length / TOTAL_SECTORS) * 100);

  // Project 3D bounding box corners into 800x600 SVG coordinates
  const project3DBox = () => {
    const W = 800;
    const H = 600;
    const bw = W * boxWidth;
    const bh = H * boxHeight;
    const tiltRad = (boxTiltDeg * Math.PI) / 180;
    const cosT = Math.cos(tiltRad);
    const sinT = Math.sin(tiltRad);
    const halfW = bw * 0.44;
    const halfH = bh * 0.44;
    const halfD = halfW * 0.85;
    const focal = 920;

    const projectPt = (x: number, y: number, z: number): [number, number] => {
      // Rotate around X by tiltRad
      const yr = y * cosT - z * sinT;
      const zr = y * sinT + z * cosT;
      const denom = Math.max(260, focal - zr);
      const s = focal / denom;
      return [W / 2 + x * s, H * 0.52 - yr * s];
    };

    // 8 cube vertices: bottom 0..3, top 4..7
    const pts: [number, number][] = [
      projectPt(-halfW, -halfH, -halfD), // 0: back-left-bottom
      projectPt(halfW, -halfH, -halfD),  // 1: back-right-bottom
      projectPt(halfW, -halfH, halfD),   // 2: front-right-bottom
      projectPt(-halfW, -halfH, halfD),  // 3: front-left-bottom
      projectPt(-halfW, halfH, -halfD),  // 4: back-left-top
      projectPt(halfW, halfH, -halfD),   // 5: back-right-top
      projectPt(halfW, halfH, halfD),    // 6: front-right-top
      projectPt(-halfW, halfH, halfD),   // 7: front-left-top
    ];

    // Project 24-sector orbital base ring on bottom plane y = -halfH
    const ringSegments = Array.from({ length: TOTAL_SECTORS }).map((_, i) => {
      const a0 = (i / TOTAL_SECTORS) * Math.PI * 2;
      const a1 = ((i + 0.68) / TOTAL_SECTORS) * Math.PI * 2;
      const rx = halfW * 1.18;
      const rz = halfD * 1.18;
      const p0 = projectPt(Math.cos(a0) * rx, -halfH, Math.sin(a0) * rz);
      const p1 = projectPt(Math.cos(a1) * rx, -halfH, Math.sin(a1) * rz);
      return { p0, p1, captured: capturedSectorsRef.current.has(i) };
    });

    const topTiltHandle = projectPt(0, halfH, 0);
    return { pts, ringSegments, topTiltHandle };
  };

  const box3d = project3DBox();

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#111315]">
            360° Object Capture Studio
          </h1>
          <p className="text-sm text-[#575C63] mt-1">
            Enclose the whole object inside the 3D box, drag the glowing handles to fit, and sweep 360° around it.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onCancel();
          }}
          className="px-4 py-2 text-sm font-medium text-[#3A3E44] bg-white border border-black/10 rounded-lg hover:bg-black/[0.03] transition-colors whitespace-nowrap shrink-0"
        >
          Back to Showcase
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left/Center Camera & Interactive 3D Box Enclosure Viewport */}
        <div className="lg:col-span-7 bg-[#121417] rounded-2xl overflow-hidden border border-black/10">
          {/* Box Aspect Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-white/10 bg-[#181B20]">
            <div className="flex items-center gap-1 bg-black/30 p-1 rounded-lg">
              {(Object.keys(BOX_RATIOS) as BoundingBoxAspect[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyBoxPreset(key)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    boxAspect === key
                      ? 'bg-white text-[#111315]'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  {BOX_RATIOS[key].label}
                </button>
              ))}
            </div>

            <div className="font-mono text-xs text-white/80 tabular-nums">
              {frames.length}/{TOTAL_SECTORS} angles · {coveragePct}%
            </div>
          </div>

          {/* Live Viewfinder + Draggable 3D Wireframe Box */}
          <div
            ref={viewportBoxRef}
            className="relative aspect-[4/3] w-full bg-[#0C0E11] overflow-hidden flex items-center justify-center touch-none select-none"
          >
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
            />

            {!cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center z-20">
                <Camera className="w-10 h-10 text-white/35 mb-3" />
                <p className="text-sm text-white/80 max-w-md mb-4">
                  {cameraError || 'Initializing camera feed...'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={startCamera}
                    className="px-4 py-2 text-xs font-medium bg-white text-[#111315] rounded-lg hover:bg-white/90 transition-colors whitespace-nowrap shrink-0"
                  >
                    Retry Camera
                  </button>
                  <label className="px-4 py-2 text-xs font-medium bg-[#E04F26] text-white rounded-lg hover:bg-[#c8431e] transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-2">
                    <Film className="w-3.5 h-3.5" />
                    Import 360° Video
                    <input
                      type="file"
                      accept="video/*"
                      onChange={handleVideoFileUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            )}

            {/* Top Viewfinder Guidance Banner (Matching Reference UI) */}
            {cameraActive && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 w-[min(92%,460px)] pointer-events-none text-center">
                <div className="bg-black/55 rounded-xl px-4 py-2 text-white">
                  <div className="text-xs font-semibold">Object Capture</div>
                  <div className="text-[11px] text-white/85 mt-0.5">
                    Move around so the whole object stays inside the box. Drag handles to resize.
                  </div>
                </div>
              </div>
            )}

            {/* 3D Perspective Bounding Box + Glowing Handles + Base Orbital Ring */}
            <svg
              viewBox="0 0 800 600"
              className="absolute inset-0 w-full h-full z-10"
            >
              <defs>
                <radialGradient id="boxVignette" cx="50%" cy="50%" r="58%">
                  <stop offset="58%" stopColor="rgba(0,0,0,0)" />
                  <stop offset="100%" stopColor="rgba(0,0,0,0.5)" />
                </radialGradient>
              </defs>
              <rect width="800" height="600" fill="url(#boxVignette)" className="pointer-events-none" />

              {/* 24-Sector 360° Orbital Ring on the table plane */}
              <g className="pointer-events-none">
                {box3d.ringSegments.map((seg, i) => (
                  <line
                    key={i}
                    x1={seg.p0[0]}
                    y1={seg.p0[1]}
                    x2={seg.p1[0]}
                    y2={seg.p1[1]}
                    stroke={seg.captured ? '#E04F26' : 'rgba(255,255,255,0.34)'}
                    strokeWidth={seg.captured ? 6 : 3.5}
                    strokeLinecap="round"
                  />
                ))}
              </g>

              {/* 12 Edges of 3D Perspective Bounding Box */}
              <g className="pointer-events-none">
                {[
                  [0, 1], [1, 2], [2, 3], [3, 0], // bottom base
                  [4, 5], [5, 6], [6, 7], [7, 4], // top cap
                  [0, 4], [1, 5], [2, 6], [3, 7], // vertical pillars
                ].map(([a, b], idx) => {
                  const isFront = a >= 2 && b >= 2;
                  return (
                    <line
                      key={idx}
                      x1={box3d.pts[a][0]}
                      y1={box3d.pts[a][1]}
                      x2={box3d.pts[b][0]}
                      y2={box3d.pts[b][1]}
                      stroke={isRecording ? '#E04F26' : isFront ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.55)'}
                      strokeWidth={isFront ? 2.6 : 1.6}
                    />
                  );
                })}
              </g>

              {/* Draggable Glowing Corner Resize Handles */}
              {[2, 3, 6, 7].map((ptIdx) => {
                const [hx, hy] = box3d.pts[ptIdx];
                return (
                  <g
                    key={ptIdx}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setDragHandle('corner');
                    }}
                    className="cursor-nwse-resize"
                  >
                    <circle cx={hx} cy={hy} r={20} fill="transparent" />
                    <circle
                      cx={hx}
                      cy={hy}
                      r={7}
                      fill="#FFFFFF"
                      stroke={isRecording ? '#E04F26' : 'rgba(255,255,255,0.75)'}
                      strokeWidth={3}
                    />
                  </g>
                );
              })}

              {/* Top Depth/Tilt Handle */}
              <g
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDragHandle('top');
                }}
                className="cursor-ns-resize"
              >
                <circle cx={box3d.topTiltHandle[0]} cy={box3d.topTiltHandle[1]} r={20} fill="transparent" />
                <circle
                  cx={box3d.topTiltHandle[0]}
                  cy={box3d.topTiltHandle[1]}
                  r={7}
                  fill="#E04F26"
                  stroke="#FFFFFF"
                  strokeWidth={2.5}
                />
              </g>
            </svg>

            {/* Quick Start Capture CTA anchored inside bottom center of viewfinder */}
            {cameraActive && (
              <div className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20">
                {!isRecording ? (
                  <button
                    type="button"
                    disabled={isExtractingVideo}
                    onClick={startRecordingSweep}
                    className="px-6 py-2.5 text-sm font-medium bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-full shadow-lg inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Video className="w-4 h-4" />
                    Start Capture
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecordingSweep}
                    className="px-6 py-2.5 text-sm font-medium bg-[#E04F26] hover:bg-[#c8431e] text-white rounded-full shadow-lg inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Square className="w-4 h-4 fill-current" />
                    Stop ({frames.length}/24)
                  </button>
                )}
              </div>
            )}

            {/* Video Extraction Progress Overlay */}
            {isExtractingVideo && (
              <div className="absolute inset-0 z-30 bg-black/75 flex flex-col items-center justify-center p-6 text-white">
                <Loader2 className="w-8 h-8 animate-spin text-[#E04F26] mb-3" />
                <p className="text-sm font-medium">
                  Extracting 360° bounding-box frames ({extractProgress}%)
                </p>
              </div>
            )}
          </div>

          {/* Secondary Capture Controls Bar */}
          <div className="p-4 bg-[#181B20] border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">

              <button
                type="button"
                disabled={!cameraActive || isRecording || isExtractingVideo}
                onClick={() => snapSingleFrame()}
                className="px-3.5 py-2.5 text-sm font-medium bg-white/10 text-white rounded-xl hover:bg-white/15 disabled:opacity-40 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                <Camera className="w-4 h-4" />
                Snap Angle
              </button>

              <button
                type="button"
                disabled={!cameraActive || isRecording || isExtractingVideo}
                onClick={captureEmptyBackground}
                title="Optional: snap the empty table/surface before placing the object for sharper 3D carving"
                className={`px-3 py-2.5 text-xs font-medium rounded-xl transition-colors whitespace-nowrap shrink-0 ${
                  bgFrameUrl
                    ? 'bg-emerald-600/90 text-white'
                    : 'bg-white/10 text-white/80 hover:bg-white/15'
                }`}
              >
                {bgFrameUrl ? 'Surface Calibrated' : 'Snap Empty Surface'}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label className="px-3 py-2 text-xs font-medium text-white/85 bg-white/8 hover:bg-white/15 rounded-lg cursor-pointer inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0">
                <Upload className="w-3.5 h-3.5" />
                Video File
                <input
                  type="file"
                  accept="video/*"
                  onChange={handleVideoFileUpload}
                  className="hidden"
                />
              </label>

              <label className="px-3 py-2 text-xs font-medium text-white/85 bg-white/8 hover:bg-white/15 rounded-lg cursor-pointer inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0">
                <ImagePlus className="w-3.5 h-3.5" />
                Photos
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handlePhotoBatchUpload}
                  className="hidden"
                />
              </label>

              {frames.length > 0 && (
                <button
                  type="button"
                  onClick={clearAllFrames}
                  title="Clear captured frames"
                  className="p-2 text-white/70 hover:text-white bg-white/8 hover:bg-white/15 rounded-lg transition-colors"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Object Details, Angle Filmstrip & 3D Reconstruction */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-black/8 p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-[#111315]">
              Object Details & 3D Build
            </h2>
            <p className="text-xs text-[#6B7078] mt-0.5">
              Keep the item centered inside the box while walking 360° around it or rotating it on a table.
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#3A3E44] mb-1.5">
                Object Name (optional — AI detects automatically)
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Ceramic Vase, Espresso Machine, Sneaker"
                className="w-full px-3.5 py-2.5 text-sm bg-[#F6F6F4] border border-black/10 rounded-xl focus:outline-none focus:border-[#E04F26]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#3A3E44] mb-1.5">
                Message for Recipient
              </label>
              <textarea
                rows={2}
                value={senderNote}
                onChange={(e) => setSenderNote(e.target.value)}
                placeholder="Tell them what to check in AR (color, size, fit on their table)..."
                className="w-full px-3.5 py-2.5 text-sm bg-[#F6F6F4] border border-black/10 rounded-xl focus:outline-none focus:border-[#E04F26] resize-none"
              />
            </div>
          </div>

          {/* Captured Angles Filmstrip */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-[#3A3E44]">
                Captured Angles ({frames.length}/{TOTAL_SECTORS})
              </span>
              {frames.length > 0 && (
                <span className="font-mono text-xs text-[#6B7078]">
                  {frames[0].angleDeg}° – {frames[frames.length - 1].angleDeg}°
                </span>
              )}
            </div>

            {frames.length === 0 ? (
              <div className="border border-dashed border-black/15 rounded-xl p-6 text-center bg-[#FAFAF8]">
                <Box className="w-6 h-6 text-[#9CA3AF] mx-auto mb-2" />
                <p className="text-xs text-[#6B7078]">
                  No angles captured yet. Press <strong>Start 360° Video Sweep</strong>, snap individual angles, or upload a 360° video.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-6 gap-2 max-h-48 overflow-y-auto pr-1">
                {frames.map((frame) => (
                  <div
                    key={frame.angleDeg}
                    className="group relative aspect-square rounded-lg overflow-hidden bg-[#141619] border border-black/10"
                  >
                    <img
                      src={frame.dataUrl}
                      alt={`Angle ${frame.angleDeg}°`}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute bottom-0.5 left-1 font-mono text-[10px] text-white bg-black/65 px-1 rounded">
                      {frame.angleDeg}°
                    </span>
                    <button
                      type="button"
                      onClick={() => removeFrame(frame.angleDeg)}
                      aria-label={`Remove ${frame.angleDeg} degree frame`}
                      className="absolute top-0.5 right-0.5 p-1 rounded bg-black/70 text-white opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {frames.length > 0 && (
              <div className="mt-3 p-3 rounded-xl bg-[#F6F6F4] border border-black/8 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#111315]">
                    3D Silhouette Carving Sensitivity
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMaskPreview((v) => !v)}
                    className="text-xs font-medium text-[#E04F26] hover:underline"
                  >
                    {showMaskPreview ? 'Hide Cutout' : 'Preview Cutout'}
                  </button>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[11px] text-[#6B7078]">Tight</span>
                  <input
                    type="range"
                    min={0.15}
                    max={0.85}
                    step={0.05}
                    value={maskSensitivity}
                    onChange={(e) => setMaskSensitivity(Number(e.target.value))}
                    className="flex-1 accent-[#E04F26]"
                  />
                  <span className="font-mono text-[11px] text-[#6B7078]">Wide</span>
                </div>
                {showMaskPreview && maskPreviewUrl && (
                  <div className="flex items-center gap-3 pt-1">
                    <img
                      src={maskPreviewUrl}
                      alt="3D silhouette cutout preview"
                      className="w-20 h-20 rounded-lg object-cover border border-black/15"
                    />
                    <p className="text-[11px] text-[#575C63] leading-relaxed">
                      Highlighted region is carved across all {frames.length} angles into the real 3D mesh. Adjust slider so the background stays dark.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {submitError && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 space-y-2">
              <p className="font-medium">{submitError}</p>
              {showManualFallback && (
                <p className="text-red-700">
                  You can configure <code className="font-mono">GEMINI_API_KEY</code> in Secrets, or enter physical dimensions manually below to build your 3D object now.
                </p>
              )}
            </div>
          )}

          {showManualFallback && (
            <div className="p-4 rounded-xl bg-[#F6F6F4] border border-black/10 space-y-3">
              <div className="text-xs font-medium text-[#111315]">
                Manual 3D Shape & Dimensions (cm)
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={manualShape}
                  onChange={(e) => setManualShape(e.target.value as ShapeProfile)}
                  className="col-span-2 px-3 py-2 text-xs bg-white border border-black/10 rounded-lg"
                >
                  <option value="rounded_product">Rounded Product / Package</option>
                  <option value="box">Rectangular Box</option>
                  <option value="lathe_vase">Vase / Pitcher</option>
                  <option value="bottle">Bottle / Flask</option>
                  <option value="mug">Mug / Cup</option>
                  <option value="lamp">Table Lamp</option>
                  <option value="shoe">Sneaker / Footwear</option>
                  <option value="cylinder">Cylinder / Jar</option>
                </select>
                <input
                  type="number"
                  value={manualWidth}
                  onChange={(e) => setManualWidth(e.target.value)}
                  placeholder="Width cm"
                  className="px-3 py-2 text-xs bg-white border border-black/10 rounded-lg font-mono"
                />
                <input
                  type="number"
                  value={manualHeight}
                  onChange={(e) => setManualHeight(e.target.value)}
                  placeholder="Height cm"
                  className="px-3 py-2 text-xs bg-white border border-black/10 rounded-lg font-mono"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={manualDepth}
                  onChange={(e) => setManualDepth(e.target.value)}
                  placeholder="Depth cm"
                  className="w-1/2 px-3 py-2 text-xs bg-white border border-black/10 rounded-lg font-mono"
                />
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => submitCapture(false)}
                  className="w-1/2 px-3 py-2 text-xs font-medium bg-[#111315] text-white rounded-lg hover:bg-black/85 disabled:opacity-50"
                >
                  Build Without AI
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={frames.length === 0 || isSubmitting || isRecording}
            onClick={() => submitCapture(true)}
            className="w-full py-3.5 px-5 bg-[#111315] hover:bg-[#23262B] disabled:opacity-40 text-white text-sm font-medium rounded-xl transition-colors inline-flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Reconstructing 360° 3D Structure...
              </>
            ) : (
              <>
                <Check className="w-4 h-4 text-[#E04F26]" />
                Reconstruct 3D Object & Generate QR
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
