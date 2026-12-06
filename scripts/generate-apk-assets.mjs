#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const ANDROID_MAIN = path.join(ROOT, 'android', 'app', 'src', 'main');
const RES_DIR = path.join(ANDROID_MAIN, 'res');
const KEYSTORE_DIR = path.join(ROOT, 'android', 'keystore');
const KEYSTORE_PATH = path.join(KEYSTORE_DIR, 'galaxyfleet-release.jks');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

// 1. Write monochrome white vector notification status bar icon (24dp x 24dp)
function writeStatusIcon() {
  const drawableDir = path.join(RES_DIR, 'drawable');
  ensureDir(drawableDir);
  const svgXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M18.92,6.01C18.72,5.42 18.16,5 17.5,5h-11c-0.66,0 -1.21,0.42 -1.42,1.01L3,12v8c0,0.55 0.45,1 1,1h1c0.55,0 1,-0.45 1,-1v-1h12v1c0,0.55 0.45,1 1,1h1c0.55,0 1,-0.45 1,-1v-8l-2.08,-5.99zM6.5,16c-0.83,0 -1.5,-0.67 -1.5,-1.5S5.67,13 6.5,13s1.5,0.67 1.5,1.5S7.33,16 6.5,16zM17.5,16c-0.83,0 -1.5,-0.67 -1.5,-1.5s0.67,-1.5 1.5,-1.5 1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5zM5,11l1.5,-4.5h11L19,11H5z" />
</vector>
`;
  fs.writeFileSync(path.join(drawableDir, 'ic_stat_fleet.xml'), svgXml, 'utf8');
}

// 2. Copy launcher icons across mipmap buckets (resizing cleanly if Python PIL is present, otherwise copying high-res PNGs)
function copyLauncherIcons() {
  const icon192 = path.join(ROOT, 'public', 'icons', 'icon-192.png');
  const icon512 = path.join(ROOT, 'public', 'icons', 'icon-512.png');
  const fallbackSrc = fs.existsSync(icon512) ? icon512 : icon192;
  if (!fs.existsSync(fallbackSrc)) {
    throw new Error(`Missing source app icon at ${fallbackSrc}`);
  }

  const buckets = [
    ['mipmap-mdpi', 48],
    ['mipmap-hdpi', 72],
    ['mipmap-xhdpi', 96],
    ['mipmap-xxhdpi', 144],
    ['mipmap-xxxhdpi', 192],
  ];

  let hasPil = false;
  try {
    execSync('python3 -c "import PIL.Image"', { stdio: 'ignore' });
    hasPil = true;
  } catch {
    hasPil = false;
  }

  for (const [folder, size] of buckets) {
    const dir = path.join(RES_DIR, folder);
    ensureDir(dir);
    const destSquare = path.join(dir, 'ic_launcher.png');
    const destRound = path.join(dir, 'ic_launcher_round.png');
    if (hasPil) {
      execSync(
        `python3 -c "from PIL import Image; im = Image.open('${fallbackSrc.replace(/'/g, "\\'")}').convert('RGBA').resize((${size}, ${size}), Image.Resampling.LANCZOS); im.save('${destSquare.replace(/'/g, "\\'")}'); im.save('${destRound.replace(/'/g, "\\'")}')"`,
        { stdio: 'inherit' }
      );
    } else {
      const src = size <= 192 && fs.existsSync(icon192) ? icon192 : fallbackSrc;
      fs.copyFileSync(src, destSquare);
      fs.copyFileSync(src, destRound);
    }
  }
}

// 3. Synthesize loud, crisp 16-bit 44.1kHz mono PCM WAV audio files
function createWavBuffer(sampleRate, durationSec, sampleFn) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const rawSamples = new Float64Array(numSamples);
  let maxAbs = 1e-6;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const v = sampleFn(t, durationSec);
    rawSamples[i] = v;
    if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
  }

  // Normalize to -0.5 dBFS (approx 0.94 peak amplitude) for maximum clarity on phone speakers without clipping
  const scale = 0.94 / Math.max(1e-6, maxAbs);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buf.writeUInt16LE(2, 32); // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, rawSamples[i] * scale));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}

function richTone(freq, t) {
  // Fundamental + bright 2nd & 3rd harmonics that cut cleanly through road/cabin noise
  return (
    Math.sin(2 * Math.PI * freq * t) +
    0.45 * Math.sin(2 * Math.PI * freq * 2 * t) +
    0.22 * Math.sin(2 * Math.PI * freq * 3 * t)
  );
}

function generateAudioAssets() {
  const rawDir = path.join(RES_DIR, 'raw');
  ensureDir(rawDir);

  const sampleRate = 44100;

  // Urgent Dispatch / Order / SOS Alarm (3.2s repeating multi-tone pattern: 880 Hz -> 1174.66 Hz -> 1567.98 Hz)
  const urgentSegments = [
    [0.0, 0.24, 880.0],
    [0.26, 0.50, 1174.66],
    [0.52, 0.88, 1567.98],
    [1.05, 1.29, 880.0],
    [1.31, 1.55, 1174.66],
    [1.57, 1.93, 1567.98],
    [2.10, 2.34, 880.0],
    [2.36, 2.60, 1174.66],
    [2.62, 3.05, 1567.98],
  ];

  const urgentWav = createWavBuffer(sampleRate, 3.2, (t) => {
    for (const [s, e, freq] of urgentSegments) {
      if (t >= s && t <= e) {
        const localT = t - s;
        const len = e - s;
        const attack = Math.min(1, localT / 0.015);
        const release = Math.min(1, (len - localT) / 0.035);
        return richTone(freq, localT) * attack * release;
      }
    }
    return 0;
  });
  fs.writeFileSync(path.join(rawDir, 'fleet_urgent_alarm.wav'), urgentWav);

  // Crisp General Alert Chime (1.4s loud bright double-chime: 1046.5 Hz -> 1567.98 Hz)
  const notifySegments = [
    [0.0, 0.28, 1046.5],
    [0.32, 0.72, 1567.98],
    [0.82, 1.25, 1567.98],
  ];
  const notifyWav = createWavBuffer(sampleRate, 1.4, (t) => {
    for (const [s, e, freq] of notifySegments) {
      if (t >= s && t <= e) {
        const localT = t - s;
        const len = e - s;
        const attack = Math.min(1, localT / 0.012);
        const decay = Math.exp(-2.2 * localT);
        const release = Math.min(1, (len - localT) / 0.04);
        return richTone(freq, localT) * attack * decay * release;
      }
    }
    return 0;
  });
  fs.writeFileSync(path.join(rawDir, 'fleet_notify_loud.wav'), notifyWav);
}

// 4. Generate deterministic release keystore if missing
function ensureKeystore() {
  ensureDir(KEYSTORE_DIR);
  if (fs.existsSync(KEYSTORE_PATH)) {
    console.log(`[apk-assets] Release keystore already exists at ${KEYSTORE_PATH}`);
    return;
  }
  console.log(`[apk-assets] Generating RSA-2048 release keystore at ${KEYSTORE_PATH}`);
  execSync(
    `keytool -genkeypair -v -keystore "${KEYSTORE_PATH}" -alias galaxyfleet -keyalg RSA -keysize 2048 -validity 10000 -storepass galaxyfleet2026 -keypass galaxyfleet2026 -dname "CN=GalaxyFleet, OU=Fleet Operations, O=Samsung SEIN-P Fleet, L=Cikarang, ST=West Java, C=ID"`,
    { stdio: 'inherit' }
  );
}

writeStatusIcon();
copyLauncherIcons();
generateAudioAssets();
ensureKeystore();
console.log('[apk-assets] All Android APK icons, loud WAV audio assets, and release keystore are ready.');
