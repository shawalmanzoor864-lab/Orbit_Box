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
  const [isRecording, setIsRecording] = useState(false);
  const [frames, setFrames] = useState<AngleFrame[]>([]);
  const [activeAngleIdx, setActiveAngleIdx] = useState<number>(0);
  const [hasSensor, setHasSensor] = useState(false);
  const [sweepHint, setSweepHint] = useState<string | null>(null);
  const lastHeadingSeenRef = useRef<number | null>(null);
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

  // Listen to device compass heading while sweeping around the object
  useEffect(() => {
    // Heading of the direction the rear camera points to. Unlike raw `alpha`,
    // this stays correct when the phone is held upright (portrait) while orbiting.
    const onOrient = (e: DeviceOrientationEvent) => {
      if (
        typeof e.alpha !== 'number' ||
        typeof e.beta !== 'number' ||
        typeof e.gamma !== 'number'
      ) {
        return;
      }
      const rad = Math.PI / 180;
      const cA = Math.cos(e.alpha * rad);
      const sA = Math.sin(e.alpha * rad);
      const sB = Math.sin(e.beta * rad);
      const cG = Math.cos(e.gamma * rad);
      const sG = Math.sin(e.gamma * rad);
      const vx = -cA * sG - sA * sB * cG;
      const vy = -sA * sG + cA * sB * cG;
      let heading = Math.atan2(vx, vy) / rad;
      if (heading < 0) heading += 360;
      currentHeadingRef.current = heading;
      setHasSensor(true);
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, []);

  const cropFrameFromElement = useCallback(
    (source: HTMLVideoElement | HTMLImageElement, srcW: number, srcH: number): string | null => {
      if (!srcW || !srcH) return null;
      const ratio = BOX_RATIOS[boxAspect];
      const cropW = srcW * ratio.w;
      const cropH = srcH * ratio.h;
      const sx = (srcW - cropW) / 2;
      const sy = (srcH - cropH) / 2;

      const outSize = 360;
      const canvas = document.createElement('canvas');
      canvas.width = outSize;
      canvas.height = outSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      // Fit cropped bounding box cleanly into square texture frame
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
    [boxAspect]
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
    setSweepHint(null);
    setIsRecording(true);
    startHeadingRef.current = currentHeadingRef.current;
    lastHeadingSeenRef.current = null;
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

    const hasSensorNow = startHeadingRef.current !== null;
    setSweepHint(
      hasSensorNow
        ? 'Object ke gird dheere dheere clockwise (ghari ki disha) chalein. Phone object par rakhein.'
        : 'Motion sensor nahi mila — har kuch der baad photo khud li jayegi, object ke gird chalte rahein.'
    );

    let timedTicks = 0;
    sweepTimerRef.current = window.setInterval(() => {
      if (capturedSectorsRef.current.size >= TOTAL_SECTORS) {
        stopRecordingSweep();
        setSweepHint('Poora 360° mukammal! Neeche "Reconstruct" dabayein.');
        return;
      }

      const start = startHeadingRef.current;
      const now = currentHeadingRef.current;

      // No motion sensor (desktop / permission denied): slow timed fallback
      if (start === null || now === null) {
        timedTicks++;
        if (timedTicks % 12 === 0) {
          snapSingleFrame(stepCursor % TOTAL_SECTORS);
          stepCursor++;
        }
        return;
      }

      // Angle travelled around the object, 0..360 (clockwise)
      const delta = (((now - start) % 360) + 360) % 360;

      // Walking the wrong way: delta jumps to ~350 right after start.
      if (capturedSectorsRef.current.size <= 1 && delta > 300) {
        setSweepHint('Ulta ghoom rahe hain — clockwise (ghari ki disha) chalein.');
        return;
      }
      setSweepHint(null);

      const sector = Math.floor((delta / 360) * TOTAL_SECTORS) % TOTAL_SECTORS;
      const moved =
        lastHeadingSeenRef.current === null ||
        Math.abs(now - lastHeadingSeenRef.current) > 0.6;
      lastHeadingSeenRef.current = now;

      // Only take a photo when a NEW sector is reached
      if (moved && !capturedSectorsRef.current.has(sector)) {
        snapSingleFrame(sector);
      }
    }, 120);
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

  const activeRatio = BOX_RATIOS[boxAspect];
  const coveragePct = Math.round((frames.length / TOTAL_SECTORS) * 100);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#111315]">
            360° Bounding-Box Capture Studio
          </h1>
          <p className="text-sm text-[#575C63] mt-1">
            Enclose your object inside the calibration box and sweep 360° around every face to build its AR 3D model.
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
        {/* Left/Center Camera & 3D Box Enclosure Viewport */}
        <div className="lg:col-span-7 bg-[#121417] rounded-2xl overflow-hidden border border-black/10">
          {/* Box Aspect Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-white/10 bg-[#181B20]">
            <div className="flex items-center gap-1 bg-black/30 p-1 rounded-lg">
              {(Object.keys(BOX_RATIOS) as BoundingBoxAspect[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setBoxAspect(key)}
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

          {/* Live Viewfinder + Bounding Box + 360 Orbital Ring */}
          <div className="relative aspect-[4/3] w-full bg-[#0C0E11] overflow-hidden flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
            />

            {!cameraActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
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

            {/* 3D Calibration Bounding Box & 24-Sector Orbital Ring */}
            <svg
              viewBox="0 0 800 600"
              className="absolute inset-0 w-full h-full pointer-events-none"
              aria-hidden="true"
            >
              {/* Subtle Vignette */}
              <defs>
                <radialGradient id="boxVignette" cx="50%" cy="50%" r="55%">
                  <stop offset="60%" stopColor="rgba(0,0,0,0)" />
                  <stop offset="100%" stopColor="rgba(0,0,0,0.52)" />
                </radialGradient>
              </defs>
              <rect width="800" height="600" fill="url(#boxVignette)" />

              {/* 24-Sector 360° Progress Ring at base */}
              <g transform="translate(400, 300)">
                {Array.from({ length: TOTAL_SECTORS }).map((_, i) => {
                  const a0 = ((i / TOTAL_SECTORS) * 360 - 90) * (Math.PI / 180);
                  const a1 = (((i + 0.72) / TOTAL_SECTORS) * 360 - 90) * (Math.PI / 180);
                  const r = 248;
                  const x1 = Math.cos(a0) * r;
                  const y1 = Math.sin(a0) * (r * 0.85);
                  const x2 = Math.cos(a1) * r;
                  const y2 = Math.sin(a1) * (r * 0.85);
                  const captured = capturedSectorsRef.current.has(i);
                  return (
                    <line
                      key={i}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={captured ? '#E04F26' : 'rgba(255,255,255,0.22)'}
                      strokeWidth={captured ? 5 : 3}
                      strokeLinecap="round"
                    />
                  );
                })}
              </g>

              {/* Perspective Enclosing Bounding Box */}
              {(() => {
                const bw = 800 * activeRatio.w;
                const bh = 600 * activeRatio.h;
                const x0 = (800 - bw) / 2;
                const y0 = (600 - bh) / 2;
                const x1 = x0 + bw;
                const y1 = y0 + bh;
                const inset = 28;
                const corner = 24;
                const boxStroke = isRecording ? '#E04F26' : '#FFFFFF';
                return (
                  <g>
                    {/* Back depth plane */}
                    <rect
                      x={x0 + inset}
                      y={y0 + inset * 0.7}
                      width={bw - inset * 2}
                      height={bh - inset * 1.4}
                      fill="none"
                      stroke="rgba(255,255,255,0.24)"
                      strokeWidth="1.2"
                      strokeDasharray="6 6"
                    />
                    {/* Depth struts */}
                    <line x1={x0} y1={y0} x2={x0 + inset} y2={y0 + inset * 0.7} stroke="rgba(255,255,255,0.3)" strokeWidth="1.2" />
                    <line x1={x1} y1={y0} x2={x1 - inset} y2={y0 + inset * 0.7} stroke="rgba(255,255,255,0.3)" strokeWidth="1.2" />
                    <line x1={x0} y1={y1} x2={x0 + inset} y2={y1 - inset * 0.7} stroke="rgba(255,255,255,0.3)" strokeWidth="1.2" />
                    <line x1={x1} y1={y1} x2={x1 - inset} y2={y1 - inset * 0.7} stroke="rgba(255,255,255,0.3)" strokeWidth="1.2" />

                    {/* Front bounding box frame */}
                    <rect
                      x={x0}
                      y={y0}
                      width={bw}
                      height={bh}
                      fill="none"
                      stroke="rgba(255,255,255,0.28)"
                      strokeWidth="1.5"
                    />

                    {/* Corner Registration Brackets */}
                    <path
                      d={`M ${x0} ${y0 + corner} L ${x0} ${y0} L ${x0 + corner} ${y0}`}
                      fill="none"
                      stroke={boxStroke}
                      strokeWidth="3.5"
                    />
                    <path
                      d={`M ${x1 - corner} ${y0} L ${x1} ${y0} L ${x1} ${y0 + corner}`}
                      fill="none"
                      stroke={boxStroke}
                      strokeWidth="3.5"
                    />
                    <path
                      d={`M ${x0} ${y1 - corner} L ${x0} ${y1} L ${x0 + corner} ${y1}`}
                      fill="none"
                      stroke={boxStroke}
                      strokeWidth="3.5"
                    />
                    <path
                      d={`M ${x1 - corner} ${y1} L ${x1} ${y1} L ${x1} ${y1 - corner}`}
                      fill="none"
                      stroke={boxStroke}
                      strokeWidth="3.5"
                    />

                    {/* Center Alignment Crosshair */}
                    <line x1="388" y1="300" x2="412" y2="300" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" />
                    <line x1="400" y1="288" x2="400" y2="312" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5" />
                  </g>
                );
              })()}
            </svg>

            {/* Live guidance while sweeping */}
            {isRecording && sweepHint && (
              <div className="absolute top-3 inset-x-3 flex justify-center pointer-events-none">
                <div className="max-w-md text-center text-xs sm:text-sm font-medium text-white bg-black/70 backdrop-blur px-3 py-2 rounded-xl">
                  {sweepHint}
                </div>
              </div>
            )}

            {/* Video Extraction Progress Overlay */}
            {isExtractingVideo && (
              <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center p-6 text-white">
                <Loader2 className="w-8 h-8 animate-spin text-[#E04F26] mb-3" />
                <p className="text-sm font-medium">
                  Extracting 360° bounding-box frames ({extractProgress}%)
                </p>
              </div>
            )}
          </div>

          {/* Primary Capture Controls Bar */}
          <div className="p-4 bg-[#181B20] border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {!isRecording ? (
                <button
                  type="button"
                  disabled={!cameraActive || isExtractingVideo}
                  onClick={startRecordingSweep}
                  className="px-4 py-2.5 text-sm font-medium bg-[#E04F26] text-white rounded-xl hover:bg-[#c8431e] disabled:opacity-40 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Video className="w-4 h-4" />
                  Start 360° Video Sweep
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopRecordingSweep}
                  className="px-4 py-2.5 text-sm font-medium bg-white text-[#111315] rounded-xl hover:bg-white/90 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Square className="w-4 h-4 fill-current text-[#E04F26]" />
                  Stop Sweep ({frames.length}/24)
                </button>
              )}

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
