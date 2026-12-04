import React, { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Loader2,
  MessageSquare,
  QrCode,
  Scan,
  Trash2,
} from 'lucide-react';
import type {
  CapturedObject,
  CapturedObjectSummary,
  RecipientReview,
} from './types';
import { CaptureStudio } from './components/CaptureStudio';
import { StudioViewer3D } from './components/StudioViewer3D';
import { QRShareModal } from './components/QRShareModal';
import { ARSurfaceViewer } from './components/ARSurfaceViewer';

type AppMode = 'studio' | 'capture';

export default function App() {
  const [mode, setMode] = useState<AppMode>('studio');
  const [objects, setObjects] = useState<CapturedObjectSummary[]>([]);
  const [activeObject, setActiveObject] = useState<CapturedObject | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingObject, setLoadingObject] = useState(false);
  const [appUrl, setAppUrl] = useState('');

  const [qrObject, setQrObject] = useState<CapturedObjectSummary | null>(null);
  const [arModeOpen, setArModeOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const selectObjectById = useCallback(async (id: string, openArImmediately = false) => {
    setLoadingObject(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/objects/${encodeURIComponent(id)}`);
      const payload = await res.json();
      if (!res.ok || !payload.object) {
        setLoadError(payload.error || 'Could not load 3D object.');
        return;
      }
      setActiveObject(payload.object);
      if (openArImmediately) {
        setArModeOpen(true);
      }
    } catch {
      setLoadError('Network error while loading 3D object.');
    } finally {
      setLoadingObject(false);
    }
  }, []);

  useEffect(() => {
    const init = async () => {
      try {
        const [cfgRes, listRes] = await Promise.all([
          fetch('/api/config'),
          fetch('/api/objects'),
        ]);
        if (cfgRes.ok) {
          const cfg = await cfgRes.json();
          if (cfg.appUrl) setAppUrl(cfg.appUrl);
        }
        if (listRes.ok) {
          const data = await listRes.json();
          const list: CapturedObjectSummary[] = data.objects || [];
          setObjects(list);

          const params = new URLSearchParams(window.location.search);
          const viewId = params.get('view');
          if (viewId) {
            await selectObjectById(viewId, true);
          } else if (list.length > 0) {
            await selectObjectById(list[0].id, false);
          }
        }
      } catch {
        setLoadError('Could not connect to OrbitBox server.');
      } finally {
        setLoadingList(false);
      }
    };
    init();
  }, [selectObjectById]);

  const handleObjectCreated = (newObj: CapturedObject) => {
    const summary: CapturedObjectSummary = { ...newObj };
    setObjects((prev) => [summary, ...prev]);
    setActiveObject(newObj);
    setMode('studio');
    setQrObject(summary);
  };

  const handleDeleteObject = async (id: string) => {
    const res = await fetch(`/api/objects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) return;
    setObjects((prev) => {
      const next = prev.filter((o) => o.id !== id);
      if (activeObject?.id === id && next.length > 0) {
        selectObjectById(next[0].id, false);
      }
      return next;
    });
  };

  const handleReviewSubmitted = (review: RecipientReview) => {
    if (!activeObject) return;
    const updatedReviews = [review, ...(activeObject.reviews || [])];
    setActiveObject({ ...activeObject, reviews: updatedReviews });
    setObjects((prev) =>
      prev.map((o) =>
        o.id === activeObject.id ? { ...o, reviews: updatedReviews } : o
      )
    );
  };

  const scrollToSection = (sectionId: string) => {
    if (mode !== 'studio') {
      setMode('studio');
      window.setTimeout(() => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F6F4] text-[#111315]">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-[#F6F6F4]/95 border-b border-black/8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => {
              setMode('studio');
              window.history.replaceState({}, '', '/');
            }}
            className="font-display text-lg font-bold tracking-tight text-[#111315] whitespace-nowrap shrink-0"
          >
            OrbitBox
          </button>

          {/* Zone 2: Clean single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#575C63]">
            <button
              type="button"
              onClick={() => scrollToSection('inspector')}
              className="hover:text-[#111315] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              3D Inspector
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('showcase')}
              className="hover:text-[#111315] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Objects
            </button>
            <button
              type="button"
              onClick={() => setMode('capture')}
              className="hover:text-[#111315] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Capture 360
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('how-it-works')}
              className="hover:text-[#111315] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </button>
          </nav>

          {/* Zone 3: 1 primary CTA action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setMode(mode === 'capture' ? 'studio' : 'capture')}
              className="px-4 py-2 text-xs sm:text-sm font-medium bg-[#111315] hover:bg-[#24272C] text-white rounded-xl transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2"
            >
              <Camera className="w-4 h-4 text-[#E04F26]" />
              {mode === 'capture' ? 'View Studio' : 'New 360 Scan'}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {mode === 'capture' ? (
          <CaptureStudio
            onObjectCreated={handleObjectCreated}
            onCancel={() => setMode('studio')}
          />
        ) : (
          <>
            {/* Hero & Active 3D Spatial Inspector */}
            <section
              id="inspector"
              className="max-w-7xl mx-auto px-4 sm:px-6 pt-8 pb-12 sm:pt-10 sm:pb-14"
            >
              <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 mb-7">
                <div className="max-w-2xl">
                  <h1 className="text-3xl sm:text-4xl lg:text-5xl font-semibold tracking-tight text-[#111315] [text-wrap:balance]">
                    Capture any product in 360° and let them place it in AR.
                  </h1>
                  <p className="text-sm sm:text-base text-[#575C63] mt-3 leading-relaxed max-w-xl">
                    Enclose an object inside the capture box, record a full 360° video sweep, and share a scannable QR code so family or clients can inspect its true 3D structure on their own table or floor.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => setMode('capture')}
                    className="px-5 py-3 text-sm font-medium bg-[#E04F26] hover:bg-[#c8431e] text-white rounded-xl transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Camera className="w-4 h-4" />
                    Capture 360° Object
                  </button>
                  {activeObject && (
                    <button
                      type="button"
                      onClick={() => setQrObject(activeObject)}
                      className="px-5 py-3 text-sm font-medium bg-white hover:bg-black/[0.03] text-[#111315] border border-black/12 rounded-xl transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
                    >
                      <QrCode className="w-4 h-4" />
                      Generate QR Code
                    </button>
                  )}
                </div>
              </div>

              {loadError && (
                <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">
                  {loadError}
                </div>
              )}

              {/* Split 3D Viewport + Spatial Details */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                <div className="lg:col-span-8">
                  {loadingObject || !activeObject ? (
                    <div className="h-[540px] sm:h-[600px] rounded-2xl bg-[#16181D] flex flex-col items-center justify-center text-white/70">
                      <Loader2 className="w-7 h-7 animate-spin text-[#E04F26] mb-2" />
                      <span className="text-xs">Loading 3D structure...</span>
                    </div>
                  ) : (
                    <StudioViewer3D
                      object={activeObject}
                      onOpenQR={() => setQrObject(activeObject)}
                      onOpenAR={() => setArModeOpen(true)}
                      onSensitivityCommitted={(val) =>
                        setActiveObject((prev) =>
                          prev ? { ...prev, maskSensitivity: val } : prev
                        )
                      }
                    />
                  )}
                </div>

                {/* Right Object Spec & Recipient Feedback Panel */}
                <div className="lg:col-span-4 bg-white rounded-2xl border border-black/8 p-6 flex flex-col justify-between">
                  {activeObject ? (
                    <>
                      <div className="space-y-5">
                        <div>
                          <div className="text-xs text-[#6B7078]">
                            {activeObject.category} · {activeObject.frameCount} angles
                          </div>
                          <h2 className="text-2xl font-semibold tracking-tight text-[#111315] mt-1">
                            {activeObject.title}
                          </h2>
                          <p className="text-sm text-[#575C63] mt-2 leading-relaxed">
                            {activeObject.summary}
                          </p>
                        </div>

                        <div className="pt-4 border-t border-black/8 grid grid-cols-3 gap-3">
                          <div>
                            <div className="text-[11px] text-[#6B7078]">Width</div>
                            <div className="font-mono text-base font-medium text-[#111315] tabular-nums">
                              {activeObject.dimensionsCm.width} cm
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-[#6B7078]">Height</div>
                            <div className="font-mono text-base font-medium text-[#111315] tabular-nums">
                              {activeObject.dimensionsCm.height} cm
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-[#6B7078]">Depth</div>
                            <div className="font-mono text-base font-medium text-[#111315] tabular-nums">
                              {activeObject.dimensionsCm.depth} cm
                            </div>
                          </div>
                        </div>

                        {activeObject.senderNote && (
                          <div className="pt-4 border-t border-black/8">
                            <div className="text-xs font-medium text-[#3A3E44] mb-1">
                              Buyer Note
                            </div>
                            <p className="text-sm text-[#575C63] italic">
                              “{activeObject.senderNote}”
                            </p>
                          </div>
                        )}

                        {/* Recipient Reactions */}
                        <div className="pt-4 border-t border-black/8">
                          <div className="flex items-center justify-between mb-2.5">
                            <span className="text-xs font-medium text-[#3A3E44]">
                              Recipient AR Reviews ({activeObject.reviews?.length || 0})
                            </span>
                          </div>
                          {activeObject.reviews && activeObject.reviews.length > 0 ? (
                            <div className="space-y-2.5 max-h-40 overflow-y-auto pr-1">
                              {activeObject.reviews.map((rev) => (
                                <div
                                  key={rev.id}
                                  className="p-3 rounded-xl bg-[#F6F6F4] text-xs space-y-1"
                                >
                                  <div className="flex items-center justify-between font-medium text-[#111315]">
                                    <span className="inline-flex items-center gap-1.5">
                                      {rev.status === 'approved' ? (
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                      ) : (
                                        <MessageSquare className="w-3.5 h-3.5 text-[#E04F26]" />
                                      )}
                                      {rev.authorName}
                                    </span>
                                    <span className="text-[11px] text-[#6B7078]">
                                      {rev.status === 'approved' ? 'Approved' : 'Note'}
                                    </span>
                                  </div>
                                  <p className="text-[#575C63] leading-relaxed">
                                    {rev.comment}
                                  </p>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-xs text-[#6B7078]">
                              No recipient feedback yet. Share the QR code so they can view this object on their surface in AR.
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="pt-5 mt-5 border-t border-black/8 grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => setQrObject(activeObject)}
                          className="py-2.5 px-3 text-xs font-medium bg-[#F6F6F4] hover:bg-black/8 text-[#111315] rounded-xl transition-colors inline-flex items-center justify-center gap-1.5"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          Share QR
                        </button>
                        <button
                          type="button"
                          onClick={() => setArModeOpen(true)}
                          className="py-2.5 px-3 text-xs font-medium bg-[#E04F26] hover:bg-[#c8431e] text-white rounded-xl transition-colors inline-flex items-center justify-center gap-1.5"
                        >
                          <Scan className="w-3.5 h-3.5" />
                          Open AR Camera
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="text-sm text-[#6B7078]">Select an object to inspect.</div>
                  )}
                </div>
              </div>
            </section>

            {/* Captured & Showcase Objects Library */}
            <section
              id="showcase"
              className="max-w-7xl mx-auto px-4 sm:px-6 py-10 border-t border-black/8"
            >
              <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
                <div>
                  <h2 className="text-2xl font-semibold tracking-tight text-[#111315]">
                    Captured 3D Library
                  </h2>
                  <p className="text-sm text-[#575C63] mt-1">
                    Select any item to inspect its 3D topology, generate its QR code, or launch AR surface placement.
                  </p>
                </div>
                <span className="font-mono text-xs text-[#6B7078] tabular-nums">
                  {objects.length} objects available
                </span>
              </div>

              {loadingList ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-72 rounded-2xl bg-white border border-black/8 animate-pulse"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {objects.map((item) => {
                    const isSelected = activeObject?.id === item.id;
                    return (
                      <article
                        key={item.id}
                        className={`group bg-white rounded-2xl border transition-colors overflow-hidden flex flex-col ${
                          isSelected ? 'border-[#E04F26]' : 'border-black/8 hover:border-black/20'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectObjectById(item.id, false)}
                          className="relative aspect-[4/3] w-full bg-[#EAEAE6] overflow-hidden text-left"
                        >
                          <img
                            src={item.thumbnailUrl}
                            alt={item.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                          />
                        </button>

                        <div className="p-5 flex-1 flex flex-col justify-between">
                          <div>
                            <div className="text-xs text-[#6B7078] font-mono tabular-nums">
                              {item.category} · {item.dimensionsCm.width}×{item.dimensionsCm.height}×{item.dimensionsCm.depth} cm
                            </div>
                            <button
                              type="button"
                              onClick={() => selectObjectById(item.id, false)}
                              className="text-left mt-1 text-lg font-semibold text-[#111315] hover:text-[#E04F26] transition-colors block"
                            >
                              {item.title}
                            </button>
                            <p className="text-xs text-[#575C63] mt-1.5 line-clamp-2">
                              {item.summary}
                            </p>
                          </div>

                          <div className="pt-4 mt-4 border-t border-black/8 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setQrObject(item)}
                                className="px-3 py-1.5 text-xs font-medium bg-[#F6F6F4] hover:bg-black/8 text-[#111315] rounded-lg inline-flex items-center gap-1.5 transition-colors"
                              >
                                <QrCode className="w-3.5 h-3.5" />
                                QR Code
                              </button>
                              <button
                                type="button"
                                onClick={() => selectObjectById(item.id, true)}
                                className="px-3 py-1.5 text-xs font-medium bg-[#111315] hover:bg-black/85 text-white rounded-lg inline-flex items-center gap-1.5 transition-colors"
                              >
                                <Scan className="w-3.5 h-3.5 text-[#E04F26]" />
                                AR View
                              </button>
                            </div>

                            {!item.isDemo && (
                              <button
                                type="button"
                                onClick={() => handleDeleteObject(item.id)}
                                aria-label={`Delete ${item.title}`}
                                className="p-1.5 text-[#6B7078] hover:text-red-600 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* 3-Step Workflow Section */}
            <section
              id="how-it-works"
              className="max-w-7xl mx-auto px-4 sm:px-6 py-12 border-t border-black/8"
            >
              <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                <div>
                  <h3 className="text-base font-semibold text-[#111315]">
                    01. Enclose in Box & Capture 360°
                  </h3>
                  <p className="text-sm text-[#575C63] mt-2 leading-relaxed">
                    Frame the physical item inside the adjustable calibration box and sweep 360° around it with your camera to record all 24 viewing angles.
                  </p>
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#111315]">
                    02. Generate Scannable QR Code
                  </h3>
                  <p className="text-sm text-[#575C63] mt-2 leading-relaxed">
                    OrbitBox reconstructs the 3D geometry, surface textures, and physical dimensions in centimeters, then generates a unique QR code link.
                  </p>
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#111315]">
                    03. Walk Around It in Real-Time AR
                  </h3>
                  <p className="text-sm text-[#575C63] mt-2 leading-relaxed">
                    Your recipient scans the QR code on their phone to open their rear camera, place the 3D object on any table or floor, and walk 360° around it before you buy.
                  </p>
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="border-t border-black/8 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#6B7078]">
          <span>OrbitBox Spatial Studio</span>
          <span>360° Object Capture & Real-Time Surface AR</span>
        </div>
      </footer>

      {qrObject && (
        <QRShareModal
          object={qrObject}
          appUrl={appUrl}
          onClose={() => setQrObject(null)}
          onLaunchAR={() => {
            if (activeObject?.id === qrObject.id) {
              setArModeOpen(true);
            } else {
              selectObjectById(qrObject.id, true);
            }
          }}
        />
      )}

      {arModeOpen && activeObject && (
        <ARSurfaceViewer
          object={activeObject}
          onExit={() => setArModeOpen(false)}
          onReviewSubmitted={handleReviewSubmitted}
        />
      )}
    </div>
  );
}
