import React from 'react';
import {
  Sparkles,
  Smartphone,
  Download,
  CalendarClock,
  MapPin,
  Navigation,
  QrCode,
  ShieldCheck,
  CheckCircle2,
  X,
} from 'lucide-react';
import { useAppLanguage } from '../utils/i18n';

export interface WhatsNewModalProps {
  isOpen: boolean;
  onClose: () => void;
  latestVersionName: string;
  latestVersionCode: number;
  downloadUrl: string;
  isNativeApk: boolean;
  installedApkVersion: string | null;
  isApkOutdated: boolean;
  autoUpdateTriggered: boolean;
  onTriggerNativeUpdate: () => void;
}

interface HighlightItem {
  id: string;
  icon: React.ReactNode;
  title: { en: string; id: string; ko: string };
  desc: { en: string; id: string; ko: string };
}

const HIGHLIGHTS: HighlightItem[] = [
  {
    id: 'auto-update-login',
    icon: <Smartphone size={18} style={{ color: '#0072de' }} />,
    title: {
      en: 'Automatic APK Update & Release Notes on Login',
      id: 'Update APK Otomatis & Info Fitur Baru Saat Login',
      ko: '로그인 시 APK 자동 업데이트 및 새 기능 안내',
    },
    desc: {
      en: 'Automatically checks and downloads the latest Android APK update as soon as you sign in without logging out your account, and highlights every new improvement.',
      id: 'Memeriksa dan mengunduh pembaruan APK Android terbaru secara otomatis begitu Anda login tanpa mengeluarkan sesi akun, disertai ringkasan pembaruan aplikasi.',
      ko: '로그인 즉시 세션을 유지한 채 최신 Android APK 업데이트를 자동으로 확인·다운로드하고 주요 개선 사항을 안내합니다.',
    },
  },
  {
    id: 'booking-cutoff',
    icon: <CalendarClock size={18} style={{ color: '#0072de' }} />,
    title: {
      en: '3-Tap Shuttle Booking, H-1 14:30 WIB Cut-Off & Emergency Override',
      id: 'Pemesanan Bus 3 Langkah, Batas H-1 14:30 WIB & Eksepsi Darurat',
      ko: '3단계 셔틀 예약, 전일(H-1) 14:30 마감 및 긴급 생산 예외 승인',
    },
    desc: {
      en: 'Book up to 5 days ahead. Closed departure waves lock automatically after H-1 14:30 WIB, cancellation is open up to 1 hour before departure, and Emergency Production late bookings/extra time are supported.',
      id: 'Pesan hingga 5 hari ke depan. Gelombang keberangkatan terkunci otomatis setelah H-1 pukul 14:30 WIB, pembatalan s/d 1 jam sebelum berangkat, serta dukungan Extra Time & izin darurat produksi.',
      ko: '최대 5일 전까지 간편 예약이 가능하며, 전일 14:30 마감 후 자동 잠금, 출발 1시간 전까지 무료 취소 및 긴급 생산 추가 인력 예외 승인을 지원합니다.',
    },
  },
  {
    id: 'individual-stops-ai',
    icon: <MapPin size={18} style={{ color: '#0072de' }} />,
    title: {
      en: 'Individual Pick-Up / Drop-Off Search & Proximity AI Route Merging',
      id: 'Pencarian Titik Jemput/Turun Individual & AI Penggabungan Rute Terdekat',
      ko: '개별 승하차 지점 검색 및 GPS 근접 기반 AI 노선 통합',
    },
    desc: {
      en: 'Search individual FM/Admin-approved main-road locations (To Work: Pick-Up -> SEIN-P; Go Home: SEIN-P -> Drop-Off) with GPS proximity AI suggestions to merge nearby buses efficiently.',
      id: 'Cari titik jalan utama individual yang disetujui FM/Admin (Berangkat: Titik Jemput -> SEIN-P; Pulang: SEIN-P -> Titik Tujuan) dengan AI kedekatan GPS untuk menggabungkan rute berdekatan.',
      ko: 'FM/관리자가 승인한 개별 주요 도로 거점을 검색하여 선택(출근: 픽업 -> SEIN-P, 퇴근: SEIN-P -> 하차)하고 GPS 근접 AI로 인접 노선을 효율적으로 병합합니다.',
    },
  },
  {
    id: 'driver-multistop-hud',
    icon: <Navigation size={18} style={{ color: '#0072de' }} />,
    title: {
      en: 'Multi-Stop Bus Driver Navigation HUD & Approaching Alerts',
      id: 'HUD Navigasi Multi-Titik Pengemudi Bus & Peringatan <= 300m',
      ko: '버스 기사 다중 정류장 내비게이션 HUD 및 300m 접근 알림',
    },
    desc: {
      en: 'Drivers see an ordered PICKUP / DROP-OFF / PASS-THROUGH stop checklist with passenger counts, 1-tap Google Maps multi-stop waypoints, and live GPS approaching alerts.',
      id: 'Pengemudi melihat urutan titik JEMPUT / TURUN / LEWAT beserta jumlah penumpang, navigasi Google Maps multi-pemberhentian 1 ketukan, dan peringatan jarak <= 300m.',
      ko: '승하차 인원수가 포함된 정류장 순서(승차/하차/경유), 원탭 Google 지도 다중 경유지 내비게이션 및 300m 이내 접근 알림을 제공합니다.',
    },
  },
  {
    id: 'qr-and-security',
    icon: <ShieldCheck size={18} style={{ color: '#0072de' }} />,
    title: {
      en: 'Fixed Printable Route QR, Camera Scanner & Security Hardening',
      id: 'QR Tetap per Rute Siap Cetak, Pemindai Kamera & Penguatan Keamanan',
      ko: '노선별 고정 인쇄용 QR, 카메라 스캐너 및 보안 강화',
    },
    desc: {
      en: 'Fixed route QR posters (e.g. Cakung, Blok M) with full-screen zoom, native WebView camera + photo QR scan fallback, and stricter cross-fleet manifest, GPS, and CSV export protection.',
      id: 'QR tetap per rute (mis. Cakung, Blok M) siap cetak & perbesar layar penuh, kamera langsung + foto QR cadangan, serta penguatan keamanan manifes penumpang, GPS, dan ekspor CSV.',
      ko: '노선별 고정 QR 포스터(전체 화면 확대 및 인쇄 지원), WebView 카메라 및 사진 스캔 폴백, 교차 배차 명단·GPS·CSV 내보내기 보안이 강화되었습니다.',
    },
  },
];

export const WhatsNewModal: React.FC<WhatsNewModalProps> = ({
  isOpen,
  onClose,
  latestVersionName,
  downloadUrl,
  isNativeApk,
  installedApkVersion,
  isApkOutdated,
  autoUpdateTriggered,
  onTriggerNativeUpdate,
}) => {
  const { lang } = useAppLanguage();
  if (!isOpen) return null;

  const L = (map: { en: string; id: string; ko: string }) => map[lang] || map.en;

  return (
    <div
      id="whats-new-modal"
      role="dialog"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10040,
        background: 'rgba(10, 18, 34, 0.68)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '520px',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '20px',
          background: 'var(--color-bg-elevated, #ffffff)',
          border: '1px solid var(--color-border, #e2e8f0)',
          boxShadow: '0 24px 60px rgba(0, 32, 82, 0.28)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 20px 16px',
            background: 'linear-gradient(135deg, #005bb5 0%, #0072de 55%, #258cfb 100%)',
            color: '#ffffff',
            position: 'relative',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              position: 'absolute',
              top: '14px',
              right: '14px',
              width: '32px',
              height: '32px',
              borderRadius: '999px',
              border: '1px solid rgba(255,255,255,0.28)',
              background: 'rgba(255,255,255,0.14)',
              color: '#ffffff',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={16} />
          </button>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '4px 10px',
              borderRadius: '999px',
              background: 'rgba(255,255,255,0.18)',
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              marginBottom: '8px',
            }}
          >
            <Sparkles size={13} />
            <span>
              {L({
                en: `Release v${latestVersionName}`,
                id: `Rilis Terbaru v${latestVersionName}`,
                ko: `최신 릴리스 v${latestVersionName}`,
              })}
            </span>
          </div>

          <div style={{ fontSize: '19px', fontWeight: 800, lineHeight: 1.25, paddingRight: '32px' }}>
            {L({
              en: "What's New in GalaxyFleet",
              id: 'Apa yang Baru di GalaxyFleet',
              ko: 'GalaxyFleet 주요 업데이트 안내',
            })}
          </div>
          <div style={{ fontSize: '12.5px', opacity: 0.92, marginTop: '4px', lineHeight: 1.4 }}>
            {L({
              en: 'Faster commuter booking, smarter AI route merging, multi-stop driver navigation, and enhanced security.',
              id: 'Pemesanan shuttle lebih cepat, penggabungan rute AI lebih cerdas, navigasi multi-titik pengemudi, dan keamanan diperkuat.',
              ko: '더 빨라진 통근 예약, 스마트 AI 노선 병합, 기사 다중 정류장 내비게이션 및 보안 강화.',
            })}
          </div>
        </div>

        {/* Body */}
        <div
          style={{
            padding: '16px 18px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {/* Automatic APK Update Status Banner when running on an older Android APK */}
          {isNativeApk && isApkOutdated && (
            <div
              id="apk-login-autoupdate-banner"
              style={{
                padding: '13px 14px',
                borderRadius: '14px',
                background: 'rgba(0, 114, 222, 0.09)',
                border: '1.5px solid rgba(0, 114, 222, 0.35)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '13px', color: '#005bb5' }}>
                  <Download size={16} style={{ color: '#0072de' }} />
                  <span>
                    {L({
                      en: `Updating Android App (${installedApkVersion ? `v${installedApkVersion} -> ` : ''}v${latestVersionName})`,
                      id: `Memperbarui Aplikasi Android (${installedApkVersion ? `v${installedApkVersion} -> ` : ''}v${latestVersionName})`,
                      ko: `Android 앱 자동 업데이트 (${installedApkVersion ? `v${installedApkVersion} -> ` : ''}v${latestVersionName})`,
                    })}
                  </span>
                </div>
                {autoUpdateTriggered && (
                  <span
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 800,
                      padding: '2px 8px',
                      borderRadius: '999px',
                      background: '#0072de',
                      color: '#ffffff',
                    }}
                  >
                    {L({ en: 'AUTO-STARTED', id: 'OTOMATIS AKTIF', ko: '자동 시작됨' })}
                  </span>
                )}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
                {L({
                  en: 'GalaxyFleet automatically started downloading the latest APK upon login. Approve the Android installer prompt when ready — your login session stays active.',
                  id: 'GalaxyFleet telah memulai unduhan APK terbaru secara otomatis saat Anda login. Setujui pemasangan Android saat muncul — sesi login Anda tetap tersimpan.',
                  ko: '로그인 시 최신 APK 자동 다운로드가 시작되었습니다. 설치 창이 표시되면 승인해 주세요(로그인 세션 유지).',
                })}
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={onTriggerNativeUpdate}
                  className="gf-btn gf-btn-primary pressable"
                  style={{ fontSize: '12px', minHeight: '34px', padding: '0 12px' }}
                >
                  <Smartphone size={14} />{' '}
                  {L({
                    en: `Install Update v${latestVersionName}`,
                    id: `Pasang Update v${latestVersionName}`,
                    ko: `v${latestVersionName} 지금 업데이트`,
                  })}
                </button>
                <a
                  href={downloadUrl}
                  download={`GalaxyFleet-v${latestVersionName}.apk`}
                  className="gf-btn gf-btn-secondary pressable"
                  style={{ textDecoration: 'none', fontSize: '12px', minHeight: '34px', padding: '0 12px' }}
                >
                  <Download size={14} />{' '}
                  {L({
                    en: 'Direct APK Download',
                    id: 'Unduh APK Langsung',
                    ko: 'APK 직접 다운로드',
                  })}
                </a>
              </div>
            </div>
          )}

          {/* Up-to-date badge for Android APK users already on latest version */}
          {isNativeApk && !isApkOutdated && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                background: 'rgba(0, 114, 222, 0.07)',
                border: '1px solid rgba(0, 114, 222, 0.22)',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '12px',
                fontWeight: 700,
                color: '#005bb5',
              }}
            >
              <CheckCircle2 size={16} style={{ color: '#0072de', flexShrink: 0 }} />
              <span>
                {L({
                  en: `Your GalaxyFleet Android app is up to date (v${installedApkVersion || latestVersionName}).`,
                  id: `Aplikasi Android GalaxyFleet Anda sudah versi terbaru (v${installedApkVersion || latestVersionName}).`,
                  ko: `GalaxyFleet Android 앱이 최신 버전(v${installedApkVersion || latestVersionName})입니다.`,
                })}
              </span>
            </div>
          )}

          {/* Feature Highlights */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {HIGHLIGHTS.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                  padding: '11px 13px',
                  borderRadius: '13px',
                  background: 'var(--color-bg-subtle, #f8fafc)',
                  border: '1px solid var(--color-border, #e2e8f0)',
                }}
              >
                <div
                  style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '10px',
                    background: 'rgba(0, 114, 222, 0.1)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    marginTop: '1px',
                  }}
                >
                  {item.icon}
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-text-primary)', lineHeight: 1.3 }}>
                    {L(item.title)}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', marginTop: '3px', lineHeight: 1.45 }}>
                    {L(item.desc)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '13px 18px',
            borderTop: '1px solid var(--color-border, #e2e8f0)',
            background: 'var(--color-bg-elevated, #ffffff)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          {!isNativeApk ? (
            <a
              href={downloadUrl}
              download={`GalaxyFleet-v${latestVersionName}.apk`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12px',
                fontWeight: 700,
                color: '#0072de',
                textDecoration: 'none',
              }}
            >
              <QrCode size={14} />
              <span>
                {L({
                  en: `Android APK v${latestVersionName}`,
                  id: `Unduh APK Android v${latestVersionName}`,
                  ko: `Android APK v${latestVersionName} 다운로드`,
                })}
              </span>
            </a>
          ) : (
            <span style={{ fontSize: '11.5px', color: 'var(--color-text-tertiary)' }}>
              GalaxyFleet Android v{installedApkVersion || latestVersionName}
            </span>
          )}

          <button
            id="whats-new-got-it-btn"
            type="button"
            onClick={onClose}
            className="gf-btn gf-btn-primary pressable"
            style={{ marginLeft: 'auto', minHeight: '38px', padding: '0 18px', fontWeight: 700, fontSize: '13px' }}
          >
            {L({
              en: 'Got It, Continue',
              id: 'Mengerti, Lanjutkan',
              ko: '확인 및 계속',
            })}
          </button>
        </div>
      </div>
    </div>
  );
};
