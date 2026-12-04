import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, Scan, X } from 'lucide-react';
import type { CapturedObjectSummary } from '../types';

interface QRShareModalProps {
  object: CapturedObjectSummary;
  appUrl: string;
  onClose: () => void;
  onLaunchAR: () => void;
}

export const QRShareModal: React.FC<QRShareModalProps> = ({
  object,
  appUrl,
  onClose,
  onLaunchAR,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const base = appUrl || window.location.origin;
  const shareUrl = `${base.replace(/\/$/, '')}/?view=${encodeURIComponent(object.id)}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(shareUrl, {
      width: 560,
      margin: 2,
      color: {
        dark: '#111315',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch((err) => {
        console.error('QR generation failed:', err);
      });
    return () => {
      active = false;
    };
  }, [shareUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  const handleDownloadCard = async () => {
    if (!qrDataUrl) return;
    const canvas = document.createElement('canvas');
    canvas.width = 760;
    canvas.height = 920;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#F6F6F4';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(48, 48, 664, 824);

    ctx.fillStyle = '#111315';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('OrbitBox AR Preview', 88, 118);

    ctx.fillStyle = '#575C63';
    ctx.font = '22px sans-serif';
    ctx.fillText(object.title.slice(0, 36), 88, 162);
    ctx.fillText(
      `${object.dimensionsCm.width} × ${object.dimensionsCm.height} × ${object.dimensionsCm.depth} cm · ${object.frameCount} angles`,
      88,
      198
    );

    const qrImg = new Image();
    qrImg.onload = () => {
      ctx.drawImage(qrImg, 120, 240, 520, 520);
      ctx.fillStyle = '#E04F26';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText('Scan with phone camera to place 3D model on any surface', 88, 820);

      const link = document.createElement('a');
      link.download = `orbitbox-qr-${object.id}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    qrImg.src = qrDataUrl;
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
    >
      <div className="bg-white rounded-2xl border border-black/10 w-full max-w-md p-6 relative">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close QR share modal"
          className="absolute top-4 right-4 p-2 text-[#6B7078] hover:text-[#111315] rounded-lg hover:bg-black/5 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <h2 id="qr-modal-title" className="text-xl font-semibold text-[#111315]">
          Share 3D AR QR Code
        </h2>
        <p className="text-sm text-[#575C63] mt-1">
          Send this QR code to your recipient. Scanning it opens their phone camera directly onto this 3D object on their table or floor.
        </p>

        <div className="mt-5 p-5 bg-[#F6F6F4] rounded-2xl border border-black/8 flex flex-col items-center">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code for ${object.title}`}
              className="w-56 h-56 rounded-xl bg-white p-2 border border-black/5"
            />
          ) : (
            <div className="w-56 h-56 rounded-xl bg-white animate-pulse" />
          )}

          <div className="mt-3 text-center">
            <div className="text-sm font-medium text-[#111315]">{object.title}</div>
            <div className="font-mono text-xs text-[#6B7078] mt-0.5 tabular-nums">
              {object.dimensionsCm.width} × {object.dimensionsCm.height} × {object.dimensionsCm.depth} cm
            </div>
          </div>
        </div>

        {/* Shareable Direct URL */}
        <div className="mt-4 flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={shareUrl}
            className="flex-1 px-3 py-2 text-xs font-mono bg-[#F6F6F4] border border-black/10 rounded-xl text-[#3A3E44] truncate"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="px-3 py-2 text-xs font-medium bg-[#111315] text-white rounded-xl hover:bg-black/85 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={handleDownloadCard}
            className="py-2.5 px-4 text-xs font-medium text-[#111315] bg-[#F6F6F4] hover:bg-black/8 border border-black/10 rounded-xl transition-colors inline-flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Save QR Card
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onLaunchAR();
            }}
            className="py-2.5 px-4 text-xs font-medium text-white bg-[#E04F26] hover:bg-[#c8431e] rounded-xl transition-colors inline-flex items-center justify-center gap-1.5"
          >
            <Scan className="w-3.5 h-3.5" />
            Test AR View
          </button>
        </div>
      </div>
    </div>
  );
};
