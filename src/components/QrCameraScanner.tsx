import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, CheckCircle2, Lock, QrCode, RefreshCw, Settings, Upload, X } from 'lucide-react';
import { useAppLanguage } from '../utils/i18n';

const TRANSPARENT_POSTER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export async function decodeQrFromImageSource(source: HTMLImageElement | ImageBitmap): Promise<string | null> {
  // 1. Try native BarcodeDetector first if supported
  const DetectorCtor = typeof window !== 'undefined' ? (window as any).BarcodeDetector : null;
  if (DetectorCtor) {
    try {
      const detector = new DetectorCtor({ formats: ['qr_code'] });
      const results = await detector.detect(source);
      const raw = results?.[0]?.rawValue ? String(results[0].rawValue).trim() : '';
      if (raw) return raw;
    } catch {
      // fall through to jsQR
    }
  }

  // 2. Pure-JS jsQR multi-scale decode pass (handles high-res phone camera photos reliably)
  const srcW = 'naturalWidth' in source ? source.naturalWidth || source.width : source.width;
  const srcH = 'naturalHeight' in source ? source.naturalHeight || source.height : source.height;
  if (!srcW || !srcH) return null;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  for (const maxDim of [960, 600, 1400]) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const w = Math.max(64, Math.round(srcW * scale));
    const h = Math.max(64, Math.round(srcH * scale));
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const hit = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
    if (hit?.data && hit.data.trim()) {
      return hit.data.trim();
    }
  }
  return null;
}

interface QrCameraScannerProps {
  id?: string;
  title: string;
  manualPlaceholder: string;
  submitLabel: string;
  manualValue: string;
  onManualChange: (value: string) => void;
  onDetected: (code: string) => Promise<void> | void;
  onClose: () => void;
  busy?: boolean;
  externalError?: string;
  inputId?: string;
  submitId?: string;
  allowGalleryUpload?: boolean;
  galleryUploadLockedReason?: string;
  onGalleryUploadDetected?: (code: string) => Promise<void> | void;
}

export const QrCameraScanner: React.FC<QrCameraScannerProps> = ({
  id,
  title,
  manualPlaceholder,
  submitLabel,
  manualValue,
  onManualChange,
  onDetected,
  onClose,
  busy = false,
  externalError = '',
  inputId,
  submitId,
  allowGalleryUpload = false,
  galleryUploadLockedReason = '',
  onGalleryUploadDetected,
}) => {
  const { t } = useAppLanguage();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;
  const onManualChangeRef = useRef(onManualChange);
  onManualChangeRef.current = onManualChange;
  const tRef = useRef(t);
  tRef.current = t;

  const [streamReady, setStreamReady] = useState<boolean>(false);
  const [permissionDenied, setPermissionDenied] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string>('');
  const [decodingPhoto, setDecodingPhoto] = useState<boolean>(false);
  const [retryTick, setRetryTick] = useState<number>(0);

  const hasNativeAppSettings =
    typeof window !== 'undefined' && Boolean((window as any).GalaxyFleetNative?.openAppSettings);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let scanTimer: number | null = null;
    const workCanvas = document.createElement('canvas');
    const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

    setStreamReady(false);
    setPermissionDenied(false);
    setCameraError('');

    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setCameraError(tRef.current('Live camera unavailable on this browser. Tap "Scan via Camera Photo" or type the QR code below.'));
          return;
        }

        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          });
        } catch (firstErr: any) {
          const errName = String(firstErr?.name || '');
          if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || /permission denied/i.test(String(firstErr?.message || ''))) {
            throw firstErr;
          }
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        }

        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
          if (!cancelled) setStreamReady(true);
        }

        const DetectorCtor = (window as any).BarcodeDetector;
        const detector = DetectorCtor ? new DetectorCtor({ formats: ['qr_code'] }) : null;
        let handled = false;

        scanTimer = window.setInterval(async () => {
          const vid = videoRef.current;
          if (cancelled || handled || !vid || vid.readyState < 2) return;

          // 1. Native BarcodeDetector pass
          if (detector) {
            try {
              const codes = await detector.detect(vid);
              const raw = codes?.[0]?.rawValue ? String(codes[0].rawValue).trim() : '';
              if (raw && !handled) {
                handled = true;
                onManualChangeRef.current(raw);
                await onDetectedRef.current(raw);
                return;
              }
            } catch {
              // fall through to jsQR
            }
          }

          // 2. Pure-JS jsQR fallback pass (works on iOS Safari, Firefox, and all Android WebViews)
          if (workCtx && vid.videoWidth > 0 && vid.videoHeight > 0) {
            try {
              const scale = Math.min(1, 640 / Math.max(vid.videoWidth, vid.videoHeight));
              const w = Math.max(64, Math.round(vid.videoWidth * scale));
              const h = Math.max(64, Math.round(vid.videoHeight * scale));
              workCanvas.width = w;
              workCanvas.height = h;
              workCtx.drawImage(vid, 0, 0, w, h);
              const imgData = workCtx.getImageData(0, 0, w, h);
              const hit = jsQR(imgData.data, w, h, { inversionAttempts: 'dontInvert' });
              if (hit?.data && hit.data.trim() && !handled) {
                handled = true;
                const raw = hit.data.trim();
                onManualChangeRef.current(raw);
                await onDetectedRef.current(raw);
              }
            } catch {
              // ignore transient frame read errors
            }
          }
        }, 260);
      } catch (err: any) {
        if (cancelled) return;
        const msg = String(err?.message || '');
        const name = String(err?.name || '');
        const isDenied =
          name === 'NotAllowedError' ||
          name === 'PermissionDeniedError' ||
          /permission denied|not allowed/i.test(msg);
        if (isDenied) {
          setPermissionDenied(true);
          setCameraError(
            tRef.current('Camera permission was blocked. Allow Camera access or tap "Scan via Camera Photo" below to scan immediately.')
          );
        } else {
          setCameraError(
            tRef.current('Unable to start live camera. Tap "Scan via Camera Photo" below or enter the QR code manually.')
          );
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      if (scanTimer !== null) window.clearInterval(scanTimer);
      if (stream) stream.getTracks().forEach((tr) => tr.stop());
    };
  }, [retryTick]);

  const handlePhotoCapture = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;

      setDecodingPhoto(true);
      setCameraError('');
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load error'));
          el.src = objectUrl;
        });
        const decoded = await decodeQrFromImageSource(img);
        if (!decoded) {
          setCameraError(t('No QR code detected in the photo. Move closer to the QR code and try again.'));
          return;
        }
        onManualChange(decoded);
        await onDetectedRef.current(decoded);
      } catch {
        setCameraError(t('Could not read QR photo. Please try again or type the QR code manually.'));
      } finally {
        URL.revokeObjectURL(objectUrl);
        setDecodingPhoto(false);
      }
    },
    [onManualChange, t]
  );

  const handleGalleryUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !onGalleryUploadDetected) return;

      setDecodingPhoto(true);
      setCameraError('');
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load error'));
          el.src = objectUrl;
        });
        const decoded = await decodeQrFromImageSource(img);
        if (!decoded) {
          setCameraError(t('No valid system QR code detected in the uploaded image.'));
          return;
        }
        onManualChange(decoded);
        await onGalleryUploadDetected(decoded);
      } catch {
        setCameraError(t('Could not read uploaded QR image. Please try again.'));
      } finally {
        URL.revokeObjectURL(objectUrl);
        setDecodingPhoto(false);
      }
    },
    [onGalleryUploadDetected, onManualChange, t]
  );

  const shownError = externalError || cameraError;

  return (
    <div
      id={id}
      style={{
        padding: '12px',
        borderRadius: '12px',
        background: '#0f172a',
        color: '#ffffff',
        display: 'flex',
        flexDirection: 'column',
        gap: '9px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <div style={{ fontSize: '12.5px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
          <QrCode size={14} color="#93c5fd" />
          <span>{title}</span>
        </div>
        <button
          type="button"
          className="gf-btn gf-btn-secondary gf-btn-sm pressable"
          style={{ minHeight: '26px', padding: '0 8px' }}
          onClick={onClose}
        >
          <X size={13} /> {t('Close')}
        </button>
      </div>

      {/* Live Video Stream (hidden until frames arrive so Android WebView never displays grey play poster) */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          minHeight: streamReady ? '200px' : '92px',
          maxHeight: '230px',
          borderRadius: '10px',
          background: '#020617',
          border: '1.5px solid rgba(147, 197, 253, 0.35)',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <video
          ref={videoRef}
          poster={TRANSPARENT_POSTER}
          muted
          playsInline
          onLoadedData={() => setStreamReady(true)}
          style={{
            width: '100%',
            maxHeight: '230px',
            objectFit: 'cover',
            display: streamReady ? 'block' : 'none',
          }}
        />
        {!streamReady && (
          <div style={{ padding: '14px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
            <Camera size={22} color="#60a5fa" />
            <span style={{ fontSize: '12px', color: '#cbd5e1', fontWeight: 600 }}>
              {shownError ? t('Use Camera Photo Scan or Retry Camera below') : t('Starting camera QR scanner...')}
            </span>
          </div>
        )}
      </div>

      {shownError && (
        <div style={{ fontSize: '11.5px', color: '#fcd34d', fontWeight: 700, lineHeight: 1.4 }}>{shownError}</div>
      )}

      {/* Reliable Camera Photo QR Fallback + GPS-Gated QR Gallery Upload + Retry / App Settings */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={handlePhotoCapture}
        />
        <button
          type="button"
          className="gf-btn gf-btn-primary gf-btn-sm pressable"
          disabled={busy || decodingPhoto}
          onClick={() => fileInputRef.current?.click()}
        >
          <Camera size={13} /> {decodingPhoto ? t('Reading QR Photo...') : t('Scan via Camera Photo')}
        </button>

        {onGalleryUploadDetected && (
          <>
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={handleGalleryUpload}
            />
            {allowGalleryUpload ? (
              <button
                id="shuttle-scanner-gallery-upload-btn"
                type="button"
                className="gf-btn gf-btn-secondary gf-btn-sm pressable"
                disabled={busy || decodingPhoto}
                onClick={() => galleryInputRef.current?.click()}
              >
                <Upload size={13} /> {t('Upload Bus QR Image')}
              </button>
            ) : (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '11px',
                  color: '#94a3b8',
                  padding: '4px 8px',
                  borderRadius: '7px',
                  border: '1px solid rgba(148,163,184,0.28)',
                }}
              >
                <Lock size={11} /> {galleryUploadLockedReason || t('QR Upload unlocks within 150m of your assigned bus')}
              </span>
            )}
          </>
        )}

        {!streamReady && (
          <button
            type="button"
            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
            disabled={busy || decodingPhoto}
            onClick={() => setRetryTick((n) => n + 1)}
          >
            <RefreshCw size={12} /> {t('Retry Camera')}
          </button>
        )}

        {permissionDenied && hasNativeAppSettings && (
          <button
            type="button"
            className="gf-btn gf-btn-secondary gf-btn-sm pressable"
            onClick={() => {
              try {
                (window as any).GalaxyFleetNative?.openAppSettings?.();
              } catch {}
            }}
          >
            <Settings size={12} /> {t('Camera Settings')}
          </button>
        )}
      </div>

      {/* Manual QR Code Entry Fallback */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          id={inputId}
          type="text"
          className="gf-input"
          style={{ flex: '1 1 160px', height: '32px', fontSize: '12px' }}
          placeholder={manualPlaceholder}
          value={manualValue}
          onChange={(e) => onManualChange(e.target.value)}
        />
        <button
          id={submitId}
          type="button"
          className="gf-btn gf-btn-primary gf-btn-sm pressable"
          disabled={busy || decodingPhoto || !manualValue.trim()}
          onClick={() => onDetected(manualValue.trim())}
        >
          <CheckCircle2 size={13} /> {submitLabel}
        </button>
      </div>
    </div>
  );
};
