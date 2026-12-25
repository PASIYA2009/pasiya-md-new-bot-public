// YouTube MP3 / MP4 downloads through the PASIYA API (https://pasiyaofc.vercel.app).
// Used by .song / .play / .video (and the channel song post). Searching still happens in lib/youtube.js (ytInfo) - only the DOWNLOAD is done here.
//
//   MP3 : GET {base}/api/yt/mp3-dl?url=<youtube url>&apikey=<key>
//   MP4 : GET {base}/api/yt/mp4-dl?url=<youtube url>&quality=720&apikey=<key>
//   Both answer { success, result: { download: { title, filename, ext, quality, size, url, hasAudio }, thumbnail } };
//   result.download.url is a direct file link that is streamed to a temp file.
//
// Env: PASIYA_API_KEY (the same key as the AI / tools; a built-in fallback is used when empty), PASIYA_API_BASE (optional, default https://pasiyaofc.vercel.app)
import { existsSync, rmSync, statSync, createWriteStream } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { execFile } from 'child_process';
import { tmpSubdir } from './tmp-dir.js';
import { ffmpegPath } from './ffmpeg.js';

const WORK_DIR = tmpSubdir('pasiyayt');
const base = () => String(process.env.PASIYA_API_BASE || 'https://pasiyaofc.vercel.app').replace(/\/+$/, '');
const apiKey = () => String(process.env.PASIYA_API_KEY || 'pasiya_62a864daf01fb05c39ace00570767a30a279e2f628db04d1').trim();
const MAX_BYTES = 400 * 1024 * 1024;               // safety limit for one file
const VIDEO_STEPS = [1080, 720, 480, 360, 240, 144];

const rm = (f) => { try { if (f && existsSync(f)) rmSync(f, { force: true }); } catch {} };
export const cleanupPasiyaYt = rm;

// fetch with retries. "fetch failed" hides the real reason in error.cause, so it is added to the message.
async function netFetch(stage, url, opts, ms, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
      if (res.status >= 500 && i < tries) { await res.body?.cancel(); throw new Error(`HTTP ${res.status}`); }
      return res;
    } catch (e) {
      const reason = e?.cause?.code || e?.cause?.message || e?.message || String(e);
      console.warn(`[pasiya-yt] ${stage}: attempt ${i}/${tries} failed: ${reason}`);
      if (i >= tries) throw new Error(`${stage} connection failed (${reason})`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

// kind: 'mp3' | 'mp4'.  -> { url, title, ext, quality }
async function callApi(kind, ytUrl, quality) {
  const key = apiKey();
  if (!key) throw new Error('PASIYA_API_KEY is not set. Add it to your environment variables.');
  let api = `${base()}/api/yt/${kind}-dl?url=${encodeURIComponent(ytUrl)}`;
  if (kind === 'mp4') api += `&quality=${encodeURIComponent(quality)}`;
  api += `&apikey=${encodeURIComponent(key)}`;
  const res = await netFetch('PASIYA API', api, { headers: { Accept: 'application/json' } }, 120000);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`PASIYA API returned a non-JSON answer (HTTP ${res.status}).`); }
  if (!res.ok || data?.success === false) {
    throw new Error(`PASIYA API: ${data?.error || data?.message || data?.result?.message || `HTTP ${res.status}`}`);
  }
  const d = data?.result?.download;
  const url = d?.url;
  if (!url || !/^https?:\/\//i.test(url)) throw new Error('PASIYA API did not return a download link.');
  return {
    url,
    title: d.title,
    ext: String(d.ext || (kind === 'mp3' ? 'mp3' : 'mp4')).replace(/^\./, ''),
    quality: parseInt(String(d.quality || ''), 10) || 0,
    hasAudio: d.hasAudio !== false
  };
}

async function fetchToFile(url, ext) {
  const file = join(WORK_DIR, `${randomUUID()}.${ext}`);
  const res = await netFetch('Download link', url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: '*/*' } }, 10 * 60 * 1000, 2);
  if (!res.ok || !res.body) { await res.body?.cancel(); throw new Error(`Download link failed (HTTP ${res.status}).`); }
  const len = Number(res.headers.get('content-length')) || 0;
  if (len > MAX_BYTES) { await res.body.cancel(); throw new Error('That file is too big to send.'); }
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
    const size = existsSync(file) ? statSync(file).size : 0;
    if (size < 8 * 1024) throw new Error('The downloaded file is empty.');
    if (size > MAX_BYTES) throw new Error('That file is too big to send.');
    return { file, size };
  } catch (e) { rm(file); throw e; }
}

const run = (args) => new Promise((resolve, reject) => {
  execFile(ffmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout: 5 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err, _o, se) => {
    if (err) return reject(new Error(err.code === 'ENOENT' ? 'ffmpeg is not installed on the server.' : `ffmpeg failed: ${String(se || err.message).slice(-300)}`));
    resolve();
  });
});

// -> { file, ext: 'mp3', title }
export async function downloadSongFile(ytUrl) {
  const link = await callApi('mp3', ytUrl);
  const got = await fetchToFile(link.url, link.ext);
  return { file: got.file, ext: link.ext, title: link.title };
}

// -> { file, ext: 'mp4', height, title }  (wanted height, or the next lower one when the API refuses it)
export async function downloadVideoFile(ytUrl, height = 360) {
  const wanted = VIDEO_STEPS.includes(Number(height)) ? Number(height) : 360;
  const order = [wanted, ...VIDEO_STEPS.filter((q) => q < wanted)];
  let firstError, link, got;
  for (const q of order) {
    try {
      link = await callApi('mp4', ytUrl, q);
      got = await fetchToFile(link.url, link.ext);
      link.quality ||= q;
      break;
    } catch (e) {
      firstError ||= e;
      const msg = String(e?.message || e);
      console.warn(`[pasiya-yt] mp4 ${q}p failed: ${msg}`);
      if (/invalid.*key|api ?key|unauthori[sz]ed|HTTP 40[13]|connection failed/i.test(msg)) break;   // other qualities will not help
    }
  }
  if (!got) throw firstError || new Error('PASIYA API download failed.');
  let file = got.file;
  if (link.hasAudio === false) {                  // video-only file -> add the sound from the mp3 endpoint
    let song;
    try {
      song = await downloadSongFile(ytUrl);
      const out = join(WORK_DIR, `${randomUUID()}.mp4`);
      await run(['-i', file, '-i', song.file, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', out]);
      rm(file); file = out;
    } catch (e) { console.warn(`[pasiya-yt] could not add sound to the video: ${e?.message || e}`); }
    finally { if (song) rm(song.file); }
  }
  return { file, ext: 'mp4', height: link.quality, title: link.title };
}
