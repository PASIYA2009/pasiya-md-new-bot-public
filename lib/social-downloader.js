// Facebook / TikTok downloader (yt-dlp, generic extractors).
// Kept separate from lib/downloader.js, which is the YouTube-only backend for .song / .play / .video.
import youtubeDlExec from './ytbin.js';
import { mkdirSync, readdirSync, statSync, unlinkSync, existsSync, createWriteStream } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { cookiesPath } from './cookies.js';
import { isTikTokUrl } from '../scrapers/tiktok.js';
import { isFacebookUrl } from '../scrapers/facebook.js';
import { ffmpegPath } from './ffmpeg.js';

const WORK_DIR = join(tmpdir(), 'pasiya-md-social');
const INFO_TIMEOUT = 60000;
const DOWNLOAD_TIMEOUT = 180000;
mkdirSync(WORK_DIR, { recursive: true });

function clean(error) {
  const raw = [error?.stderr, error?.shortMessage, error?.message, error?.stdout].find(Boolean);
  return String(raw || 'Download failed.').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '').trim().slice(-600);
}

function baseOptions(extra = {}) {
  const options = {
    ignoreConfig: true,
    noWarnings: true,
    noCheckCertificates: true,
    noPlaylist: true,
    retries: 3,
    fragmentRetries: 3,
    extractorRetries: 3,
    socketTimeout: 30000,
    ...extra
  };
  // Only a real path may be passed: yt-dlp reads "ffmpeg" as a file name, says it does not exist and does NOT merge
  // video + sound (the biggest file, the silent video, was then sent). A system ffmpeg is found on PATH by itself.
  const ff = ffmpegPath();
  if (/[\\/]/.test(ff)) options.ffmpegLocation = ff;
  const cookies = cookiesPath();          // cookiesPath() is a function in lib/cookies.js
  if (cookies) options.cookies = cookies;
  return options;
}


/* ───────── TikTok fallback (used only when yt-dlp fails on a TikTok link) ───────── */

async function tikwm(url) {
  const api = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`;
  const res = await fetch(api, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`TikTok service returned HTTP ${res.status}.`);
  const json = await res.json();
  if (json?.code !== 0 || !json?.data) throw new Error(json?.msg || 'TikTok video not found.');
  const d = json.data;
  const abs = (u) => (u ? (u.startsWith('http') ? u : `https://www.tikwm.com${u}`) : null);
  return {
    id: d.id || null,
    title: d.title || 'TikTok video',
    uploader: d.author?.nickname || d.author?.unique_id || 'Unknown',
    views: Number(d.play_count || 0),
    duration: Number(d.duration || 0),
    thumbnail: abs(d.cover || d.origin_cover),
    sd: abs(d.play),
    hd: abs(d.hdplay),
    wm: abs(d.wmplay),
    music: abs(d.music)
  };
}

async function fetchTo(url, ext, referer = 'https://www.tiktok.com/') {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', referer }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) });
  if (!res.ok || !res.body) throw new Error(`TikTok download failed (HTTP ${res.status}).`);
  const file = join(WORK_DIR, `${randomUUID()}.${ext}`);
  try { await pipeline(Readable.fromWeb(res.body), createWriteStream(file)); }
  catch (e) { try { unlinkSync(file); } catch {} throw e; }
  return file;
}

function ffmpegAudio(input, fmt) {
  const codec = { mp3: ['libmp3lame', '-q:a', '2'], m4a: ['aac', '-b:a', '192k'], opus: ['libopus', '-b:a', '96k'], ogg: ['libvorbis', '-q:a', '5'], wav: ['pcm_s16le'] }[fmt];
  const out = join(WORK_DIR, `${randomUUID()}.${fmt}`);
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), ['-y', '-i', input, '-vn', '-c:a', ...codec, out], { timeout: 120000 }, (err, _so, se) => {
      if (err) { console.error('[PASIYA-SOCIAL] ffmpeg audio failed:', String(se || err.message).slice(-300)); try { unlinkSync(out); } catch {} return reject(new Error(err.code === 'ENOENT' ? 'ffmpeg is not installed on the server (run npm install to add the bundled one).' : 'Audio conversion failed.')); }
      resolve(out);
    });
  });
}

async function tiktokVideoFallback(url, height) {
  const t = await tikwm(url);
  const src = (height >= 720 && t.hd) || t.sd || t.hd;
  if (!src) throw new Error('No downloadable TikTok video was found.');
  return { file: await fetchTo(src, 'mp4') };
}

// ffmpeg: shrink a video to <= height p (used for the SD watermark version)
function ffmpegScale(input, height = 360) {
  const out = join(WORK_DIR, `${randomUUID()}.mp4`);
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), ['-y', '-i', input, '-vf', `scale=-2:'min(${height},ih)'`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out], { timeout: 180000 }, (err, _so, se) => {
      if (err) { console.error('[PASIYA-SOCIAL] ffmpeg scale failed:', String(se || err.message).slice(-300)); try { unlinkSync(out); } catch {} return reject(new Error('Could not make the SD version.')); }
      resolve(out);
    });
  });
}

// The REAL watermarked TikTok file: yt-dlp's "download" format (TikTok's own download_addr, burned-in watermark).
async function tiktokWatermarked(url, t) {
  try { return (await run(url, ['download'], { mergeOutputFormat: 'mp4', remuxVideo: 'mp4' })).file; }
  catch (e) { console.warn(`[PASIYA-SOCIAL] yt-dlp "download" (watermarked) format failed: ${clean(e).slice(-200)}`); }
  // tikwm's wmplay is only a real watermarked file when it differs from the clean one
  const info = t || await tikwm(url);
  if (info.wm && info.wm !== info.sd && info.wm !== info.hd) return fetchTo(info.wm, 'mp4');
  return null;
}

// TikTok variants. mode: 'nowm-hd' | 'nowm-sd' | 'wm-hd' | 'wm-sd'   (nowm = no watermark, wm = with the TikTok watermark)
// Returns { file, quality } - quality is what was really sent ('HD', 'SD'), so the bot can be honest if HD was not available.
export async function downloadTikTokVideo(url, mode = 'nowm-hd') {
  if (mode.startsWith('wm')) {
    let t = null;
    try { t = await tikwm(url); } catch {}
    const file = await tiktokWatermarked(url, t);
    if (!file) throw new Error('The watermarked version could not be fetched for this video. Try one of the No Watermark options.');
    if (mode === 'wm-sd') {
      try { return { file: await ffmpegScale(file, 360), quality: 'SD' }; }
      finally { cleanupSocial(file); }
    }
    return { file, quality: 'HD' };
  }
  let t;
  try { t = await tikwm(url); }
  catch (e) {
    console.warn(`[PASIYA-SOCIAL] tikwm failed, trying yt-dlp for the no-watermark video: ${clean(e).slice(-200)}`);
    return { ...(await downloadSocialVideo(url, mode === 'nowm-hd' ? 1080 : 360)), quality: mode === 'nowm-hd' ? 'HD' : 'SD' };
  }
  let src, quality;
  if (mode === 'nowm-hd') { src = t.hd || t.sd; quality = t.hd ? 'HD' : 'SD'; }
  else { src = t.sd || t.hd; quality = t.sd ? 'SD' : 'HD'; }
  if (!src) throw new Error('No downloadable TikTok video was found.');
  return { file: await fetchTo(src, 'mp4'), quality };
}

async function tiktokAudioFallback(url, fmt) {
  const t = await tikwm(url);
  let raw;
  if (t.music) { try { raw = await fetchTo(t.music, 'mp3'); } catch {} }
  if (!raw) raw = await fetchTo(t.sd || t.hd, 'mp4');
  try { return { file: fmt === 'mp3' && raw.endsWith('.mp3') ? raw : await ffmpegAudio(raw, fmt) }; }
  finally { if (!(fmt === 'mp3' && raw.endsWith('.mp3'))) cleanupSocial(raw); }
}

/* ───────── Facebook fallback (used only when yt-dlp fails on a public Facebook / fb.watch video) ───────── */

const unescapeJs = (v) => { try { return JSON.parse(`"${v}"`); } catch { return String(v).replace(/\\\//g, '/').replace(/&amp;/g, '&'); } };

async function facebookScrape(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36', 'accept-language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`Facebook returned HTTP ${res.status}.`);
  const html = await res.text();
  const pick = (...res_) => { for (const re of res_) { const m = html.match(re); if (m?.[1]) return unescapeJs(m[1]); } return null; };
  const hd = pick(/"browser_native_hd_url":"([^"]+)"/, /"hd_src(?:_no_ratelimit)?":"([^"]+)"/, /"playable_url_quality_hd":"([^"]+)"/);
  const sd = pick(/"browser_native_sd_url":"([^"]+)"/, /"sd_src(?:_no_ratelimit)?":"([^"]+)"/, /"playable_url":"([^"]+)"/, /<meta property="og:video(?::url)?" content="([^"]+)"/);
  if (!hd && !sd) throw new Error('Could not read this Facebook video (it may be private). The owner can add cookies with .cookies.');
  return {
    title: pick(/<meta property="og:title" content="([^"]*)"/) || 'Facebook video',
    thumbnail: pick(/<meta property="og:image" content="([^"]+)"/),
    uploader: 'Facebook', hd, sd
  };
}

async function facebookVideoFallback(url, height) {
  const f = await facebookScrape(url);
  const src = (height >= 720 && f.hd) || f.sd || f.hd;
  return { file: await fetchTo(src, 'mp4', 'https://www.facebook.com/') };
}

async function facebookAudioFallback(url, fmt) {
  const f = await facebookScrape(url);
  const raw = await fetchTo(f.sd || f.hd, 'mp4', 'https://www.facebook.com/');
  try { return { file: await ffmpegAudio(raw, fmt) }; }
  finally { cleanupSocial(raw); }
}

export async function getSocialInfo(url) {
  let data;
  try {
    data = await youtubeDlExec(url, baseOptions({ dumpSingleJson: true, skipDownload: true }), { timeout: INFO_TIMEOUT, killSignal: 'SIGKILL' });
  } catch (error) {
    if (isTikTokUrl(url)) {
      console.warn(`[PASIYA-SOCIAL] yt-dlp failed for TikTok, using fallback: ${clean(error).slice(-200)}`);
      try {
        const t = await tikwm(url);
        return { id: t.id, title: t.title, uploader: t.uploader, views: t.views, duration: t.duration, webpageUrl: url, thumbnail: t.thumbnail };
      } catch (e2) { throw new Error(e2?.message || clean(error)); }
    }
    if (isFacebookUrl(url)) {
      console.warn(`[PASIYA-SOCIAL] yt-dlp failed for Facebook, using fallback: ${clean(error).slice(-200)}`);
      try { const f = await facebookScrape(url); return { id: null, title: f.title, uploader: f.uploader, views: 0, duration: 0, webpageUrl: url, thumbnail: f.thumbnail }; }
      catch (e2) { throw new Error(`${e2?.message || ''} (${clean(error).slice(-160)})`); }
    }
    throw new Error(clean(error));
  }
  const e = Array.isArray(data?.entries) ? data.entries.find(Boolean) : data;
  if (!e) throw new Error('No video information was returned for that link.');
  return {
    id: e.id || null,
    title: e.title || e.description?.slice(0, 80) || 'Untitled video',
    uploader: e.uploader || e.channel || e.creator || 'Unknown',
    views: Number(e.view_count || 0),
    duration: Number(e.duration || 0),
    webpageUrl: e.webpage_url || e.original_url || url,
    thumbnail: e.thumbnail || null
  };
}

function cleanOld(maxAge = 30 * 60 * 1000) {
  try {
    for (const name of readdirSync(WORK_DIR)) {
      const full = join(WORK_DIR, name);
      try { if (Date.now() - statSync(full).mtimeMs > maxAge) unlinkSync(full); } catch {}
    }
  } catch {}
}

async function run(url, formats, extra) {
  cleanOld();
  let last = null;
  for (const format of formats) {
    const id = randomUUID();
    try {
      await youtubeDlExec(url, baseOptions({ format, output: join(WORK_DIR, `${id}.%(ext)s`), ...extra }), { timeout: DOWNLOAD_TIMEOUT, killSignal: 'SIGKILL' });
      const files = readdirSync(WORK_DIR).filter(n => n.startsWith(id) && !/\.(part|ytdl|temp)$/i.test(n)).map(n => join(WORK_DIR, n));
      if (files.length) return { file: files.sort((a, b) => statSync(b).size - statSync(a).size)[0] };
      throw new Error('yt-dlp finished but no file was created.');
    } catch (error) {
      last = error;
      console.warn(`[PASIYA-SOCIAL] format "${format}" failed: ${clean(error).slice(-300)}`);
    }
  }
  throw new Error(clean(last));
}

/* ───────── sound guarantee (Facebook) ───────── */

// Reads the codecs from "ffmpeg -i" (no ffprobe needed). null = could not check.
function probe(file) {
  return new Promise((resolve) => {
    execFile(ffmpegPath(), ['-hide_banner', '-i', file], { timeout: 30000 }, (_e, _o, se) => {
      const text = String(se || '');
      if (!/Stream #/.test(text)) return resolve(null);
      resolve({ video: text.match(/Video: (\w+)/)?.[1] || null, audio: text.match(/Audio: (\w+)/)?.[1] || null });
    });
  });
}

// Takes the picture from videoFile and the sound from audioFile. WhatsApp wants H.264 + AAC.
function mux(videoFile, audioFile, videoCodec) {
  const out = join(WORK_DIR, `${randomUUID()}.mp4`);
  const video = videoCodec === 'h264' ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), ['-y', '-i', videoFile, '-i', audioFile, '-map', '0:v:0', '-map', '1:a:0', ...video, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-shortest', out], { timeout: 180000 }, (err, _o, se) => {
      if (err) { cleanupSocial(out); return reject(new Error(`Could not add the sound: ${String(se || err.message).slice(-200)}`)); }
      resolve(out);
    });
  });
}

async function withSound(url, got, height) {
  const info = await probe(got.file);
  if (!info || !info.video) return got;
  if (info.audio === 'aac' && info.video === 'h264') return got;
  let source = null;   // where the sound comes from
  try {
    if (info.audio) source = got.file;
    else {
      try {
        const a = (await run(url, ['bestaudio', 'b'])).file;
        if ((await probe(a))?.audio) source = a; else cleanupSocial(a);
      } catch (e) { console.warn(`[PASIYA-SOCIAL] separate audio failed: ${clean(e).slice(-200)}`); }
      if (!source) {
        // the page's own sd / hd files already have sound inside
        const f = (await facebookVideoFallback(url, height)).file;
        if ((await probe(f))?.audio) { cleanupSocial(got.file); return withSound(url, { file: f }, height); }
        cleanupSocial(f);
        return got;   // the post really has no sound
      }
    }
    const out = await mux(got.file, source, info.video);
    cleanupSocial(got.file);
    if (source !== got.file) cleanupSocial(source);
    return { file: out };
  } catch (e) {
    console.warn(`[PASIYA-SOCIAL] sound fix failed: ${clean(e).slice(-200)}`);
    if (source && source !== got.file) cleanupSocial(source);
    return got;
  }
}

// height: 144 | 240 | 360 | 480 | 720 | 1080. If the site has no stream that small/large, the closest one is used.
export function downloadSocialVideo(url, height = 360) {
  const h = Math.min(Math.max(Math.round(Number(height) || 360), 144), 2160);
  const h264 = "[vcodec~='^(avc|h264)']";   // h264 plays everywhere in WhatsApp (TikTok often offers h265 too)
  const p = run(url, [
    `b[height<=${h}]${h264}/bv*[height<=${h}]${h264}+ba`,
    `bv*[height<=${h}]+ba/b[height<=${h}]`,
    `w/b`,
    `best`
  ], { mergeOutputFormat: 'mp4', remuxVideo: 'mp4' });
  return isTikTokUrl(url) ? p.catch(() => tiktokVideoFallback(url, h)) : isFacebookUrl(url) ? p.catch(() => facebookVideoFallback(url, h)).then((got) => withSound(url, got, h)) : p;
}

export function downloadSocialAudio(url, format = 'mp3') {
  const fmt = ['mp3', 'm4a', 'opus', 'ogg', 'wav'].includes(format) ? format : 'mp3';
  // Facebook / TikTok usually have no separate audio stream: if the direct audio download fails, take the video and strip the audio with ffmpeg.
  const viaVideo = async () => { const v = await downloadSocialVideo(url, 360); try { return { file: await ffmpegAudio(v.file, fmt) }; } finally { cleanupSocial(v.file); } };
  const p = run(url, ['bestaudio/best', 'best'], { extractAudio: true, audioFormat: fmt, audioQuality: '0' }).catch(viaVideo);
  const chain = isTikTokUrl(url) ? p.catch(() => tiktokAudioFallback(url, fmt)) : isFacebookUrl(url) ? p.catch(() => facebookAudioFallback(url, fmt)) : p;
  // Last resort when ffmpeg really is not available on this host: hand back the small video itself (WhatsApp can still play its sound).
  return chain.catch(async (e) => {
    if (!/ffmpeg/i.test(String(e?.message))) throw e;
    console.warn('[PASIYA-SOCIAL] no ffmpeg: sending the video file as audio instead.');
    const v = await downloadSocialVideo(url, 360);
    return { file: v.file, raw: true };
  });
}

export function cleanupSocial(file) { try { if (file && existsSync(file)) unlinkSync(file); } catch {} }

