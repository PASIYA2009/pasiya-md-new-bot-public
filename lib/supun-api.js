// YouTube MP3 / MP4 downloads through the Supun API (https://supunofc.site).
// Used by .song / .play / .video. Searching still happens in lib/youtube.js (ytInfo) - only the DOWNLOAD is done here.
//
//   MP3 : GET {base}/api/download/ytmp3/dl?url=<youtube url>&quality=128&apikey=<key>
//   MP4 : GET {base}/api/download/ytmp4/dl?url=<youtube url>&quality=720p&apikey=<key>
//   Both answer { success, result: { video: { title, ... }, downloads: [{ quality, ext, size, downloadUrl }] } };
//   result.downloads[].downloadUrl (a direct googlevideo link) is streamed to a temp file.
//   NOTE: the "mp3" endpoint really returns a .weba (webm/opus) file and the 720p "mp4" can be VIDEO-ONLY (itag 298),
//   so this file converts weba -> mp3 with ffmpeg and, when an mp4 has no sound, adds the sound from the ytmp3 link.
//
// Env: SUPUN_API_KEY (required), SUPUN_API_BASE (optional, default https://supunofc.site)
import { existsSync, rmSync, statSync, createWriteStream } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { execFile } from 'child_process';
import { tmpSubdir } from './tmp-dir.js';
import { ffmpegPath } from './ffmpeg.js';

const WORK_DIR = tmpSubdir('supun');
const base = () => String(process.env.SUPUN_API_BASE || 'https://supunofc.site').replace(/\/+$/, '');
const apiKey = () => String(process.env.SUPUN_API_KEY || '').trim();
const MAX_BYTES = 400 * 1024 * 1024;               // safety limit for one file
const VIDEO_STEPS = [1080, 720, 480, 360, 240, 144];
const AUDIO_STEPS = [128, 256, 320];

const rm = (f) => { try { if (f && existsSync(f)) rmSync(f, { force: true }); } catch {} };
export const cleanupSupun = rm;

async function callApi(kind, ytUrl, quality) {
  const key = apiKey();
  if (!key) throw new Error('SUPUN_API_KEY is not set. Add it to your environment variables.');
  const api = `${base()}/api/download/${kind}/dl?url=${encodeURIComponent(ytUrl)}&quality=${encodeURIComponent(quality)}&apikey=${encodeURIComponent(key)}`;
  const res = await fetch(api, { signal: AbortSignal.timeout(120000), headers: { Accept: 'application/json' } });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Supun API returned a non-JSON answer (HTTP ${res.status}).`); }
  if (!res.ok || data?.success === false) {
    throw new Error(`Supun API: ${data?.message || data?.error || data?.result?.message || `HTTP ${res.status}`}`);
  }
  const r = data?.result || data;
  // Real response shape: result.downloads[] = [{ quality, ext, size, tooLarge, success, downloadUrl }], result.video = { title, ... }.
  // Older / flat shape (result.downloadUrl) is still accepted.
  const list = Array.isArray(r?.downloads) ? r.downloads : [];
  const usable = list.filter((d) => d?.success !== false && !d?.tooLarge && d?.downloadUrl);
  // audio: prefer a file WhatsApp plays as it is (m4a / mp3), otherwise the first one (weba -> converted later)
  const pick = (kind === 'ytmp3' && usable.find((d) => /^(m4a|mp3|aac)$/i.test(String(d.ext || '')))) || usable[0] || null;
  if (!pick && list.length && list.every((d) => d?.tooLarge)) throw new Error('That file is too big to send.');
  const src = pick || r;
  const url = src?.downloadUrl || src?.download_url || src?.url_download || src?.dl || src?.link;
  if (!url || !/^https?:\/\//i.test(url)) throw new Error('Supun API did not return a download link.');
  return { url, title: r?.video?.title || r?.title, ext: src?.ext || r?.ext, expiresAt: src?.expiresAt };
}

async function fetchToFile(url, ext) {
  const file = join(WORK_DIR, `${randomUUID()}.${ext}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!res.ok || !res.body) throw new Error(`Download link failed (HTTP ${res.status}).`);
  const len = Number(res.headers.get('content-length')) || 0;
  if (len > MAX_BYTES) throw new Error('That file is too big to send.');
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
    const size = existsSync(file) ? statSync(file).size : 0;
    if (size < 8 * 1024) throw new Error('The downloaded file is empty.');
    if (size > MAX_BYTES) throw new Error('That file is too big to send.');
    return { file, size };
  } catch (e) { rm(file); throw e; }
}

// Same try-order for both: the wanted quality first, then the ones below it (a quality that does not exist is skipped).
async function fetchWithFallback(kind, ytUrl, label, wanted, steps, ext) {
  const order = [wanted, ...steps.filter((q) => (kind === 'ytmp4' ? q < wanted : q !== wanted))];
  let lastError;
  for (const q of order) {
    try {
      const link = await callApi(kind, ytUrl, label(q));
      const got = await fetchToFile(link.url, link.ext || ext);
      return { ...got, quality: q, title: link.title, ext: String(link.ext || ext).replace(/^\./, '') };
    } catch (e) {
      lastError = e;
      console.warn(`[supun] ${kind} ${label(q)} failed: ${e?.message || e}`);
      if (/SUPUN_API_KEY|invalid.*key|api ?key|unauthori[sz]ed|HTTP 40[13]/i.test(String(e?.message))) break;   // retrying other qualities will not help
    }
  }
  throw lastError || new Error('Supun API download failed.');
}

const run = (args) => new Promise((resolve, reject) => {
  execFile(ffmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout: 5 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err, _o, se) => {
    if (err) return reject(new Error(err.code === 'ENOENT' ? 'ffmpeg is not installed on the server.' : `ffmpeg failed: ${String(se || err.message).slice(-300)}`));
    resolve();
  });
});
// true when the media file has an audio track (ffmpeg -i prints the streams and exits with 1, that is normal)
const hasAudio = (file) => new Promise((resolve) => {
  execFile(ffmpegPath(), ['-hide_banner', '-i', file], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 }, (_e, _o, se) => resolve(/Stream #\d+:\d+.*: Audio:/i.test(String(se || ''))));
});

// -> { file, ext: 'mp3' | 'm4a', title }
export async function downloadSongFile(ytUrl, kbps = 128) {
  const r = await fetchWithFallback('ytmp3', ytUrl, (q) => String(q), kbps, AUDIO_STEPS, 'mp3');
  let { file, ext } = r;
  if (!/^(mp3|m4a|aac)$/i.test(ext)) {            // weba / webm / opus -> mp3 (WhatsApp cannot play webm audio)
    const out = join(WORK_DIR, `${randomUUID()}.mp3`);
    try {
      await run(['-i', file, '-vn', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`, out]);
      if (!existsSync(out) || statSync(out).size < 4 * 1024) throw new Error('empty mp3');
      rm(file); file = out; ext = 'mp3';
    } catch (e) {
      rm(out);                                    // libmp3lame missing -> aac in an m4a container
      const m4a = join(WORK_DIR, `${randomUUID()}.m4a`);
      try { await run(['-i', file, '-vn', '-c:a', 'aac', '-b:a', `${kbps}k`, '-movflags', '+faststart', m4a]); rm(file); file = m4a; ext = 'm4a'; }
      catch (e2) { rm(m4a); rm(file); throw e2; }
    }
  }
  return { file, ext, title: r.title };
}

// -> { file, ext: 'mp4', height }  (wanted height, or the next lower one that the API has)
export async function downloadVideoFile(ytUrl, height = 360) {
  const wanted = VIDEO_STEPS.includes(Number(height)) ? Number(height) : 360;
  const r = await fetchWithFallback('ytmp4', ytUrl, (q) => `${q}p`, wanted, VIDEO_STEPS, 'mp4');
  let file = r.file;
  if (!(await hasAudio(file))) {                  // video-only file (HD itags) -> add the sound from the mp3 endpoint
    let song;
    try {
      song = await downloadSongFile(ytUrl, 128);
      const out = join(WORK_DIR, `${randomUUID()}.mp4`);
      await run(['-i', file, '-i', song.file, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', out]);
      rm(file); file = out;
    } catch (e) { console.warn(`[supun] could not add sound to the video: ${e?.message || e}`); }
    finally { if (song) rm(song.file); }
  }
  return { file, ext: 'mp4', height: r.quality, title: r.title };
}
