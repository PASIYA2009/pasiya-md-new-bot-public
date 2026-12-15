// 18+ category: .ph  (search -> pick -> quality -> video), through the Supun API (https://supunofc.site).
//
//   Search  : GET {base}/api/18/pornhub/search?q=<text>&apikey=<key>
//   Details : GET {base}/api/18/pornhub/details?url=<video url>&apikey=<key>
//   Download: GET {base}/api/18/pornhub/dl?url=<video url>&apikey=<key>   -> { result: { streams: [{ quality, direct_url (HLS .m3u8), referer }], recommended } }
//
// The stream links are HLS playlists, so ffmpeg turns the chosen quality into one mp4 file before it is sent.
//
// Env: SUPUN_API_KEY (same key as .song / .video), SUPUN_API_BASE (optional)
//      NSFW_ENABLED=0     -> the whole 18+ menu / .ph command is switched off
//      NSFW_IN_GROUPS=0   -> .ph works in private chats only
import { existsSync, rmSync, statSync, createWriteStream } from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { spawn } from 'child_process';
import { tmpSubdir } from './tmp-dir.js';
import { ffmpegPath } from './ffmpeg.js';

const WORK_DIR = tmpSubdir('adult');
const base = () => String(process.env.SUPUN_API_BASE || 'https://supunofc.site').replace(/\/+$/, '');
const apiKey = () => String(process.env.SUPUN_API_KEY || '').trim();
const MAX_BYTES = Number(process.env.NSFW_MAX_MB || 400) * 1024 * 1024;
const FFMPEG_TIMEOUT = Number(process.env.NSFW_FFMPEG_SECONDS || 420) * 1000;

export const nsfwEnabled = () => String(process.env.NSFW_ENABLED ?? '1') !== '0';
export const nsfwInGroups = () => String(process.env.NSFW_IN_GROUPS ?? '1') !== '0';

const rm = (f) => { try { if (f && existsSync(f)) rmSync(f, { force: true }); } catch {} };
export const cleanupAdult = rm;

async function callApi(path, params, site = 'pornhub') {
  const key = apiKey();
  if (!key) throw new Error('SUPUN_API_KEY is not set. Add it to your environment variables.');
  const qs = Object.entries({ ...params, apikey: key }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const res = await fetch(`${base()}/api/18/${site}/${path}?${qs}`, { signal: AbortSignal.timeout(90000), headers: { Accept: 'application/json' } });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Supun API returned a non-JSON answer (HTTP ${res.status}).`); }
  if (!res.ok || data?.success === false || data?.result?.success === false) {
    throw new Error(`Supun API: ${data?.message || data?.error || data?.result?.message || data?.result?.error || `HTTP ${res.status}`}`);
  }
  return data.result || data;
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// -> [{ title, url, duration, views, added, uploader, thumbnail }]
export async function phSearch(query, limit = 10) {
  const r = await callApi('search', { q: query });
  const list = Array.isArray(r.results) ? r.results : [];
  return list.filter((v) => v?.url && v?.title).slice(0, limit).map((v) => ({
    title: clean(v.title),
    url: v.url,
    duration: v.duration || 'N/A',
    views: v.views || 'N/A',
    added: v.added || '',
    uploader: v.uploader?.name || '',
    thumbnail: v.thumbnail?.cover || ''
  }));
}

// -> { title, duration, views, likes, rating, uploader, thumbnail, qualities: ['240p', ...] }
export async function phDetails(url) {
  const r = await callApi('details', { url });
  const streams = Array.isArray(r.streams) ? r.streams : [];
  return {
    title: clean(r.title),
    duration: r.duration || 'N/A',
    views: r.views || 'N/A',
    rating: r.rating || '',
    uploader: r.uploader?.name || '',
    thumbnail: r.thumbnails?.cover || '',
    qualities: streams.map((s) => s.quality).filter(Boolean)
  };
}

const height = (q) => Number(String(q || '').replace(/\D/g, '')) || 0;

// ffmpeg: HLS playlist -> one mp4 (stream copy, no re-encoding, so it is fast and light on the server)
function hlsToMp4(url, referer, out) {
  return new Promise((resolve, reject) => {
    const args = ['-y', '-loglevel', 'error', '-user_agent', 'Mozilla/5.0',
      ...(referer ? ['-headers', `Referer: ${referer}\r\n`] : []),
      '-i', url, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', '-fs', String(MAX_BYTES), out];
    const p = spawn(ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} reject(new Error('The video took too long to prepare.')); }, FFMPEG_TIMEOUT);
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${code}). ${clean(err).slice(0, 160)}`));
    });
  });
}

// -> { file, quality, title }   (the wanted quality, or the next lower one that exists)
export async function phDownload(url, wantedQuality) {
  const r = await callApi('dl', { url });
  const streams = (Array.isArray(r.streams) ? r.streams : []).filter((s) => s.direct_url || s.url).sort((a, b) => height(b.quality) - height(a.quality));
  if (!streams.length) throw new Error('No download link was returned for this video.');
  const wanted = height(wantedQuality);
  const order = wanted
    ? [...streams.filter((s) => height(s.quality) === wanted), ...streams.filter((s) => height(s.quality) < wanted), ...streams.filter((s) => height(s.quality) > wanted).reverse()]
    : (r.recommended ? [r.recommended, ...streams] : streams);
  let lastError;
  for (const s of order.slice(0, 3)) {
    const file = join(WORK_DIR, `${randomUUID()}.mp4`);
    try {
      await hlsToMp4(s.direct_url || s.url, s.referer || url, file);
      const size = existsSync(file) ? statSync(file).size : 0;
      if (size < 16 * 1024) throw new Error('The prepared video is empty.');
      if (size >= MAX_BYTES) throw new Error('That video is too big to send.');
      return { file, quality: s.quality, title: clean(r.title), size };
    } catch (e) {
      rm(file);
      lastError = e;
      console.warn(`[adult] ${s.quality} failed: ${e?.message || e}`);
    }
  }
  throw lastError || new Error('Could not prepare the video.');
}


/* ───────────────────────── .xnxx : same flow, Supun API /api/18/xnxx/{search,details,dl} ───────────────────────── */

// Safety filter: anything that hints at under-age people is never searched and never listed.
const BLOCKED = /\b(teen|teens|teenager|young|youngster|school ?girl|school ?boy|schoolgirl|student|loli|lolita|minor|under ?age|child|kid|kids|baby|babysitter|barely|jailbait|preteen|pre-teen|petite ?teen|1[0-7] ?(yo|y\/o|years?))\b/i;
export const xnxxBlockedQuery = (q) => BLOCKED.test(String(q || ''));

// -> [{ title, url, duration, views, rating, resolution, uploader, thumbnail }]
export async function xnxxSearch(query, limit = 10) {
  const r = await callApi('search', { q: query }, 'xnxx');
  const list = Array.isArray(r.results) ? r.results : [];
  return list.filter((v) => v?.url && v?.title && !BLOCKED.test(v.title)).slice(0, limit).map((v) => ({
    title: clean(v.title),
    url: v.url,
    duration: v.duration || 'N/A',
    views: v.views || 'N/A',
    rating: v.rating || '',
    resolution: v.resolution || '',
    uploader: v.channel?.name || '',
    thumbnail: v.thumbnail?.cover || ''
  }));
}

const streamQualities = (streams) => [...new Set(streams.filter((s) => !s.is_master && height(s.quality)).map((s) => height(s.quality)))].sort((a, b) => a - b).map((h) => `${h}p`);

// -> { title, duration, views, rating, uploader, tags, thumbnail, qualities: ['240p', ...] }
export async function xnxxDetails(url) {
  const r = await callApi('details', { url }, 'xnxx');
  const streams = Array.isArray(r.streams) ? r.streams : [];
  if (BLOCKED.test(`${r.title || ''} ${(r.tags || []).join(' ')}`)) throw new Error('This video is not available.');
  return {
    title: clean(r.title), duration: r.duration || 'N/A', views: r.views || 'N/A', rating: r.rating || '',
    uploader: r.uploader?.name || '', tags: Array.isArray(r.tags) ? r.tags.slice(0, 6) : [], thumbnail: r.thumbnails?.cover || '',
    qualities: streamQualities(streams)
  };
}

async function mp4ToFile(url, referer, out) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', ...(referer ? { referer } : {}) }, signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!res.ok || !res.body) throw new Error(`Download link failed (HTTP ${res.status}).`);
  if ((Number(res.headers.get('content-length')) || 0) > MAX_BYTES) throw new Error('That video is too big to send.');
  await pipeline(Readable.fromWeb(res.body), createWriteStream(out));
}

// -> { file, quality, title, size }   (wanted quality first, then lower ones, then higher ones; HLS via ffmpeg, mp4 downloaded directly)
export async function xnxxDownload(url, wantedQuality) {
  const r = await callApi('dl', { url }, 'xnxx');
  const streams = (Array.isArray(r.streams) ? r.streams : []).filter((s) => !s.is_master && height(s.quality) && (s.direct_url || s.url));
  if (!streams.length) throw new Error('No download link was returned for this video.');
  const wanted = height(wantedQuality);
  const sorted = [...streams].sort((a, b) => height(b.quality) - height(a.quality) || (a.type === 'hls' ? -1 : 1));
  const order = wanted
    ? [...sorted.filter((s) => height(s.quality) === wanted), ...sorted.filter((s) => height(s.quality) < wanted), ...sorted.filter((s) => height(s.quality) > wanted).reverse()]
    : sorted;
  let lastError;
  for (const s of order.slice(0, 4)) {
    const file = join(WORK_DIR, `${randomUUID()}.mp4`);
    const link = s.direct_url || s.url;
    try {
      if (s.type === 'mp4') await mp4ToFile(link, s.referer || url, file);
      else await hlsToMp4(link, s.referer || url, file);
      const size = existsSync(file) ? statSync(file).size : 0;
      if (size < 16 * 1024) throw new Error('The prepared video is empty.');
      if (size >= MAX_BYTES) throw new Error('That video is too big to send.');
      return { file, quality: s.quality, title: clean(r.title), size };
    } catch (e) {
      rm(file);
      lastError = e;
      console.warn(`[xnxx] ${s.quality} ${s.type} failed: ${e?.message || e}`);
    }
  }
  throw lastError || new Error('Could not prepare the video.');
}


/* ───────────────────────── .youx : Supun API /api/18/youx/{search,details,download} (no cookies, no channel follow) ───────────────────────── */
// Only videos hosted on youx.xxx itself are listed: the details / download endpoints work for those pages.
// The same under-age safety filter (BLOCKED) as .xnxx is applied to the query, titles, tags and categories.

const isYouxUrl = (u) => { try { return /(^|\.)youx\.xxx$/i.test(new URL(u).hostname); } catch { return false; } };

// -> [{ title, url, duration, posted, thumbnail }]
export async function youxSearch(query, limit = 10) {
  const r = await callApi('search', { q: query, page: 1 }, 'youx');
  const list = Array.isArray(r.results) ? r.results : [];
  const titleCase = (s) => clean(s).replace(/^./, (c) => c.toUpperCase());
  return list
    .filter((v) => v?.url && v?.title && isYouxUrl(v.url) && !BLOCKED.test(v.title))
    .slice(0, limit)
    .map((v) => ({ title: titleCase(v.title), url: v.url, duration: v.duration || 'N/A', posted: v.posted || '', thumbnail: v.thumbnail || '' }));
}

// -> { title, duration, tags, thumbnail }   (throws when the tags / categories hint at under-age people)
export async function youxDetails(url) {
  const r = await callApi('details', { url }, 'youx');
  const text = `${r.title || ''} ${(r.categories || []).join(' ')} ${(r.tags || []).join(' ')}`;
  if (BLOCKED.test(text)) throw new Error('This video is not available.');
  return { title: clean(r.title), duration: r.duration || 'N/A', tags: Array.isArray(r.categories) ? r.categories.slice(0, 6) : [], thumbnail: r.thumbnail || '' };
}

// -> { file, quality, title, size }   (the download endpoint gives one direct mp4 link)
export async function youxDownload(url) {
  const r = await callApi('download', { url, quality: '720p' }, 'youx');
  const c = r.chosen || {};
  const links = [c.directUrl, c.url].filter(Boolean);
  if (!links.length) throw new Error('No download link was returned for this video.');
  let lastError;
  for (const link of links) {
    const file = join(WORK_DIR, `${randomUUID()}.mp4`);
    try {
      await mp4ToFile(link, c.referer || r.pageUrl || url, file);
      const size = existsSync(file) ? statSync(file).size : 0;
      if (size < 16 * 1024) throw new Error('The prepared video is empty.');
      if (size >= MAX_BYTES) throw new Error('That video is too big to send.');
      return { file, quality: c.quality || 'MP4', title: clean(r.title), size };
    } catch (e) { rm(file); lastError = e; console.warn(`[youx] download failed: ${e?.message || e}`); }
  }
  throw lastError || new Error('Could not prepare the video.');
}
