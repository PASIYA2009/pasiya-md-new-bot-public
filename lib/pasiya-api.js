// Pasiya OFC API (https://pasiyaofc.vercel.app): .gpt / .ttspech / .qr / .tinyurl
// The key is read from PASIYA_API_KEY (set it in .env / the hosting variables); the built-in value is only a fallback.
import { writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { tmpSubdir } from './tmp-dir.js';
import { fetchToFile, cleanupMedia } from './media.js';

const BASE = process.env.PASIYA_API_BASE || 'https://pasiyaofc.vercel.app';
const KEY = () => process.env.PASIYA_API_KEY || 'pasiya_6c4da1fa2a89c54f773404a8a93a7079fc88cea0a564f12f';
const TMP = tmpSubdir('pasiyaapi');

async function call(path, params, key = KEY()) {
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('apikey', key);
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data?.success) throw new Error(data?.error || data?.message || `API error (HTTP ${res.status})`);
  return data.result || {};
}

// .gdrive : a public Google Drive FILE link -> { name, size, downloadUrl }
export async function gdriveResolve(link) {
  const r = await call('/api/scraper/gdrive/resolve', { url: link }, process.env.PASIYA_API_KEY || 'pasiya_62a864daf01fb05c39ace00570767a30a279e2f628db04d1');
  const f = r.result || r;
  if (f.kind && f.kind !== 'file') throw new Error('Send a link to a single file (folders are not supported).');
  if (!f.downloadUrl) throw new Error('No download link. Is the file shared as "Anyone with the link"?');
  return { name: String(f.name || ''), size: Number(f.size) || 0, downloadUrl: f.downloadUrl };
}

export async function gptAnswer(prompt) {
  const r = await call('/api/ai/gpt', { prompt });
  if (!r.answer) throw new Error('The AI sent an empty answer.');
  return String(r.answer).trim();
}

export async function makeQr(text, size = 500) {
  const r = await call('/api/tools/qr', { text, size: String(size), format: 'png' });
  if (!r.image) throw new Error('QR code could not be created.');
  return r.image;
}

export async function shortenUrl(link) {
  const r = await call('/api/tools/tinyurl', { url: link });
  if (!r.short) throw new Error('Could not shorten that link.');
  return r.short;
}

// Speech: the API returns Google TTS MP3 links (one per ~200 characters). They are downloaded in order and joined into ONE mp3 file.
export async function ttsFile(text, lang = 'si') {
  const r = await call('/api/tools/tts', { text, lang });
  const parts = Array.isArray(r.audio) ? r.audio : [];
  if (!parts.length) throw new Error('No audio was returned.');
  const buffers = [];
  for (const link of parts) {
    const { file } = await fetchToFile(link, { extension: '.mp3' });
    try { buffers.push((await import('fs')).readFileSync(file)); } finally { cleanupMedia(file); }
  }
  const out = join(TMP, `${randomUUID()}.mp3`);
  writeFileSync(out, Buffer.concat(buffers));
  return out;
}

export const rmFile = (f) => { try { if (f) rmSync(f, { force: true }); } catch {} };
