// YouTube for .song / .play / .video / .csong - SCRAPERS ONLY (no paid / third-party API, no API keys).
//
//   search      : 1) YouTube web search (Innertube JSON)  2) YouTube results page scrape  3) yt-dlp ytsearch
//   link info   : YouTube oEmbed (never bot-checked)
//   download    : 1) FAST path - YouTube's own player endpoint (Android VR client) -> direct googlevideo link -> ffmpeg merge when needed
//                 2) yt-dlp (+ optional cookies)   3) yt-dlp with one extra player client
//   safeguards  : cache, rate-limit / bot-check cooldown (only for yt-dlp), no request spam
//   Nothing is ever reported as "done" unless a real media file exists on disk.
import { existsSync, rmSync, statSync, openSync, readSync, closeSync, readdirSync, createWriteStream, readFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { execFileSync, execFile } from 'child_process';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import ytdlp, { ytdlpVersion } from './ytbin.js';
import { cookiesPath, cookiesInfo } from './cookies.js';
import { ffmpegPath } from './ffmpeg.js';
import { tmpSubdir } from './tmp-dir.js';

const WORK_DIR = tmpSubdir('downloads');
const MIN_REQUEST_GAP_MS = Math.max(1000, Math.min(30000, Number(process.env.YT_MIN_REQUEST_GAP_MS) || 2000));
const BOT_COOLDOWN_MS = Math.max(5, Math.min(240, Number(process.env.YT_BOT_COOLDOWN_MINUTES) || 30)) * 60 * 1000;
const RATE_COOLDOWN_MS = Math.max(1, Math.min(120, Number(process.env.YT_RATE_COOLDOWN_MINUTES) || 15)) * 60 * 1000;
const MAX_QUEUED_REQUESTS = Math.max(1, Math.min(20, Number(process.env.YT_MAX_QUEUED_REQUESTS) || 6));
const searchCache = new Map();
const infoCache = new Map();
let requestQueue = Promise.resolve();
let queuedRequests = 0;
let nextRequestAt = 0;
let cooldownUntil = 0;
let cooldownReason = '';
const cleanFile = (f) => { try { if (f && existsSync(f)) rmSync(f, { force: true }); } catch {} };

/* ───────────────────────── helpers ───────────────────────── */

export function videoIdOf(input) {
  try {
    const u = new URL(String(input).trim());
    if (u.hostname === 'youtu.be') return u.pathname.split('/')[1] || null;
    const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/);
    return m?.[1] || u.searchParams.get('v') || null;
  } catch { return null; }
}
export const isYouTubeLink = (input) => {
  try { return /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(new URL(String(input).trim()).hostname) && Boolean(videoIdOf(input)); } catch { return false; }
};
// Finds a YouTube link anywhere in the text: "Title https://youtu.be/x", "<link>", "youtu.be/x" (no https) ...
export function findYouTubeLink(text) {
  const found = String(text || '').match(/(?:https?:\/\/)?(?<![\w.-])(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\/[^\s<>"'*`|]+/gi) || [];
  for (const raw of found) {
    const url = (/^https?:/i.test(raw) ? raw : `https://${raw}`).replace(/[)\].,!?;:_~]+(?=$)/, (tail) => (/[?&]v=[\w-]{11}|\/[\w-]{11}$/.test(raw) ? '' : tail));
    const id = isYouTubeLink(url) ? videoIdOf(url)?.match(/^[\w-]{11}/)?.[0] : null;
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }
  return null;
}
const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
export const safeName = (s) => String(s || 'PASIYA MD').replace(/[\\/:*?"<>|\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'PASIYA MD';

const errText = (e) => String([e?.stderr, e?.shortMessage, e?.message].filter(Boolean).join('\n') || e || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '').trim();

// Machine-readable reason of a failure (also used for the chat messages in handler.js).
export function classifyYtError(text) {
  const t = String(text || '');
  if (/sign in to confirm|not a bot|confirm you.?re not a bot|anti.?bot|bot.check/i.test(t)) return 'bot';
  if (/http error 429|http 429|too many requests|rate.?limit|temporarily blocked/i.test(t)) return 'rate-limit';
  if (/cookies (are )?no longer valid|cookies.*(rotated|expired)/i.test(t)) return 'cookies';
  if (/private video|this video is private/i.test(t)) return 'private';
  if (/confirm your age|age.restricted|inappropriate for some users/i.test(t)) return 'age';
  if (/video unavailable|has been removed|no longer available|copyright|terminated|not available in your country|blocked it in your country|premieres in|live event will begin/i.test(t)) return 'unavailable';
  if (/no such option|unrecognized arguments|unknown option/i.test(t)) return 'old-ytdlp';
  if (/ffmpeg|ffprobe/i.test(t) && /not found|no such file|not installed/i.test(t)) return 'ffmpeg';
  return 'other';
}
// A real media file starts with known magic bytes (mp4/m4a "ftyp", webm "EBML", ogg, mp3, aac, riff, flac).
export function looksLikeMedia(file, minBytes = 8 * 1024) {
  try {
    if (!file || !existsSync(file) || statSync(file).size < minBytes) return false;
    const fd = openSync(file, 'r'); const b = Buffer.alloc(16);
    try { readSync(fd, b, 0, 16, 0); } finally { closeSync(fd); }
    const head = b.toString('latin1');
    return head.slice(4, 8) === 'ftyp' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) || head.startsWith('OggS') ||
      head.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || head.startsWith('RIFF') || head.startsWith('fLaC');
  } catch { return false; }
}

/* ───────────────────────── yt-dlp calls ───────────────────────── */

// Use ONE normal yt-dlp request path. Rotating YouTube player clients after a bot-check
// creates more traffic from the same datacenter IP and can make a temporary block worse.
// Saved cookies are used unless YT_USE_COOKIES=0. When a proxy (YT_PROXY) is set and YT_USE_COOKIES is not set, cookies are NOT used:
// cookies exported on one IP and replayed through a proxy IP are what makes YouTube invalidate them / show the bot check.
const proxyUrl = () => String(process.env.YT_PROXY || '').trim();
const useCookies = () => (process.env.YT_USE_COOKIES === '1' ? true : process.env.YT_USE_COOKIES === '0' ? false : !proxyUrl());
function baseFlags() {
  const cookies = useCookies() ? cookiesPath() : '';
  return {
    ignoreConfig: true, noPlaylist: true, noWarnings: true, noProgress: true,
    retries: 0, fragmentRetries: 0, extractorRetries: 0, socketTimeout: 25, concurrentFragments: 1,
    // no ffmpegLocation: yt-dlp finds ffmpeg AND ffprobe on PATH (lib/media-tools.js adds both)
    ...(String(process.env.YT_PROXY || '').trim() ? { proxy: String(process.env.YT_PROXY).trim() } : {}),   // e.g. http://user:pass@host:port (a residential / home proxy)
    jsRuntimes: `node:${process.execPath}`,
    ...(String(process.env.YTDLP_REMOTE_COMPONENTS) === '0' ? {} : { remoteComponents: 'ejs:github' }),
    ...(cookies ? { cookies } : {})
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cooldownRemaining = () => Math.max(0, cooldownUntil - Date.now());

function assertYoutubeAvailable() {
  const remaining = cooldownRemaining();
  if (remaining > 0) {
    const minutes = Math.max(1, Math.ceil(remaining / 60000));
    const reason = cooldownReason === 'bot' ? 'YouTube anti-bot check' : 'YouTube rate limit';
    throw new Error(`[youtube] ${reason} detected. Requests are paused for about ${minutes} more minute(s) to avoid extending the block.`);
  }
}

function applyCooldown(reason) {
  if (reason !== 'bot' && reason !== 'rate-limit') return;
  const duration = reason === 'bot' ? BOT_COOLDOWN_MS : RATE_COOLDOWN_MS;
  // Never shorten a cooldown already in progress.
  cooldownUntil = Math.max(cooldownUntil, Date.now() + duration);
  cooldownReason = reason;
  console.warn(`[youtube] ${reason} detected; pausing further YouTube requests for ${Math.ceil(cooldownRemaining() / 60000)} minute(s).`);
}

async function invokeYtDlp(url, flags, timeout) {
  const opts = { timeout, maxBuffer: 24 * 1024 * 1024, killSignal: 'SIGKILL' };
  try { return await ytdlp(url, flags, opts); }
  catch (e) {
    if (classifyYtError(errText(e)) !== 'old-ytdlp') throw e;
    // Compatibility retry only removes unsupported options; it does not change client identity.
    const { jsRuntimes, remoteComponents, ...rest } = flags;
    return ytdlp(url, rest, opts);
  }
}

// For lib/yt-direct.js: one yt-dlp JSON call with the same queue, cooldown, cookie and proxy rules as every other yt-dlp call.
export const ytdlpJson = async (url, extra = {}, timeout = 60000) => {
  const out = await run(url, { ...baseFlags(), ...extra }, timeout);
  return typeof out === 'string' ? JSON.parse(out) : out;
};

async function scheduleRequest(taskFn) {
  assertYoutubeAvailable();
  if (queuedRequests >= MAX_QUEUED_REQUESTS) throw new Error('YouTube request queue is full. Please try again later.');
  queuedRequests++;
  const task = requestQueue.then(async () => {
    assertYoutubeAvailable();
    const delay = Math.max(0, nextRequestAt - Date.now());
    if (delay) await wait(delay);
    assertYoutubeAvailable();
    try {
      return await taskFn();
    } catch (e) {
      applyCooldown(classifyYtError(errText(e)));
      throw e;
    } finally {
      // The gap is measured from completion, not request start.
      nextRequestAt = Date.now() + MIN_REQUEST_GAP_MS;
    }
  });
  requestQueue = task.catch(() => {});
  try { return await task; }
  finally { queuedRequests = Math.max(0, queuedRequests - 1); }
}

async function run(url, flags, timeout) {
  return scheduleRequest(() => invokeYtDlp(url, flags, timeout));
}

function cacheGet(cache, key) {
  const item = cache.get(key);
  if (!item) return null;
  if (item.expiresAt <= Date.now()) { cache.delete(key); return null; }
  return item.value;
}
function cacheSet(cache, key, value, ttlMs) {
  if (cache.size >= 100) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

/* ───────────────────────── search + info ───────────────────────── */

const num = (v) => Number(v) || 0;
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const mapEntry = (e, n = 0) => {
  const id = e.id || videoIdOf(e.url || e.webpage_url);
  return {
    number: n + 1, id, title: e.title || 'YouTube video', url: id ? watchUrl(id) : (e.url || ''), webpageUrl: id ? watchUrl(id) : (e.url || ''),
    duration: num(e.duration), uploader: e.channel || e.uploader || 'Unknown', views: num(e.view_count),
    thumbnail: (id && `https://i.ytimg.com/vi/${id}/hqdefault.jpg`) || e.thumbnails?.[0]?.url || '', description: ''
  };
};

// "3:45" / "1:02:03" / 225 -> seconds
const toSeconds = (v) => {
  if (typeof v === 'number') return v;
  const parts = String(v || '').split(':').map((x) => Number(x));
  if (!parts.length || parts.some((x) => Number.isNaN(x))) return 0;
  return parts.reduce((a, x) => a * 60 + x, 0);
};
// "1,234,567 views" / "1.2M views" / 1234 -> number
const toViews = (v) => {
  if (typeof v === 'number') return v;
  const t = String(v || '').replace(/,/g, '');
  const m = t.match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return 0;
  return Math.round(Number(m[1]) * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1)) || 0;
};

// Walks the JSON YouTube sends back and collects every normal video (ads, channels, playlists, shorts shelves are skipped).
function collectVideos(root, count) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || out.length >= count) return;
    if (Array.isArray(node)) { for (const x of node) walk(x); return; }
    if (typeof node !== 'object') return;
    const v = node.videoRenderer;
    if (v?.videoId && !seen.has(v.videoId)) {
      seen.add(v.videoId);
      const lengthText = v.lengthText?.simpleText || v.lengthText?.runs?.map((r) => r.text).join('') || '';
      if (lengthText) {   // no length = live stream / premiere placeholder: not downloadable
        out.push({
          number: out.length + 1, id: v.videoId, title: v.title?.runs?.map((r) => r.text).join('') || v.title?.simpleText || 'YouTube video',
          url: watchUrl(v.videoId), webpageUrl: watchUrl(v.videoId), duration: toSeconds(lengthText),
          uploader: v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'Unknown',
          views: toViews(v.viewCountText?.simpleText || v.viewCountText?.runs?.map((r) => r.text).join('')),
          thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`, description: ''
        });
      }
      return;
    }
    for (const x of Object.values(node)) walk(x);
  };
  walk(root);
  return out;
}

// res.json() with a readable error: a blocked server gets binary / HTML instead of JSON ("Unexpected token ... is not valid JSON").
async function jsonOf(res, what) {
  const buf = Buffer.from(await res.arrayBuffer());
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new Error(`${what} did not return JSON (${buf.length} bytes, starts with "${buf.toString('utf8', 0, 30).replace(/[^\x20-\x7e]/g, '?')}"). YouTube is probably blocking this server.`); }
}

// 1) YouTube's own web search endpoint (JSON). Fast, no yt-dlp process, no key.
async function searchViaInnertube(q, count) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': WEB_UA, 'accept-language': 'en-US,en;q=0.9', origin: 'https://www.youtube.com', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: 'en', gl: 'US' } }, query: q, params: 'EgIQAQ%3D%3D' }),
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`YouTube web search HTTP ${res.status}`);
  return collectVideos((await res.json())?.contents, count);
}

// 2) The normal results page (HTML) - the data is inside the ytInitialData script. Used when the JSON endpoint refuses.
async function searchViaHtml(q, count) {
  const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D&hl=en&gl=US`, {
    headers: { 'user-agent': WEB_UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`YouTube results page HTTP ${res.status}`);
  const html = await res.text();
  const m = html.match(/ytInitialData\s*=\s*(\{[\s\S]+?\})\s*;\s*<\/script>/);
  if (!m) throw new Error('YouTube results page had no data (consent / bot page?)');
  return collectVideos(JSON.parse(m[1])?.contents, count);
}

// 3) yt-dlp (last resort: slow, and the most likely one to get HTTP 403 / bot checks)
async function searchViaYtDlp(q, count) {
  const out = await run(`ytsearch${count}:${q}`, { ...baseFlags(), dumpSingleJson: true, flatPlaylist: true, skipDownload: true }, 60000);
  const data = typeof out === 'string' ? JSON.parse(out) : out;
  return (data?.entries || []).filter(Boolean).map(mapEntry).filter((x) => x.id);
}

export async function ytSearch(query, limit = 5) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Send a song / video name or a YouTube link.');
  const count = Math.min(10, Math.max(1, Number(limit) || 5));
  const key = `${count}:${q.toLocaleLowerCase()}`;
  const cached = cacheGet(searchCache, key);
  if (cached) return cached;
  const errors = [];
  for (const [name, fn] of [['YouTube web', searchViaInnertube], ['YouTube page', searchViaHtml]]) {
    try {
      const list = await fn(q, count);
      if (list.length) { list.forEach((x, i) => { x.number = i + 1; }); return cacheSet(searchCache, key, list, 5 * 60 * 1000); }
      errors.push(`${name}: no results`);
    } catch (e) {
      const msg = errText(e).slice(-200);
      console.error(`[youtube] search via ${name} failed: ${msg}`);
      errors.push(`${name}: ${msg}`);
    }
  }
  const everyoneEmpty = errors.every((x) => /no results/.test(x));
  throw new Error(everyoneEmpty ? 'No YouTube search results found.' : `[youtube] Search failed. ${errors.join(' | ').slice(-500)}`);
}

async function oembed(url) {
  const id = videoIdOf(url);
  const key = `info:${id}`;
  const cached = cacheGet(infoCache, key);
  if (cached) return cached;
  const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl(id))}&format=json`, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`YouTube oEmbed HTTP ${r.status}`);
  const d = await jsonOf(r, 'YouTube oEmbed');
  return cacheSet(infoCache, key, { title: d.title || 'YouTube video', uploader: d.author_name || 'Unknown', views: 0, duration: 0, webpageUrl: watchUrl(id), thumbnail: d.thumbnail_url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, description: '' }, 30 * 60 * 1000);
}

// text -> first search result | link -> oEmbed (no bot check), the download itself only needs the link
export async function ytInfo(input) {
  const value = String(input || '').trim();
  if (!value) throw new Error('Send a song / video name or a YouTube link.');
  const link = findYouTubeLink(value);
  if (link) {
    try { return await oembed(link); }
    catch (e) { console.error('[youtube] oEmbed failed:', e?.message || e); return { title: 'YouTube video', uploader: 'Unknown', views: 0, duration: 0, webpageUrl: link, thumbnail: `https://i.ytimg.com/vi/${videoIdOf(link)}/hqdefault.jpg`, description: '' }; }
  }
  if (/^https?:\/\//i.test(value)) throw new Error('That is not a YouTube link.');
  const [first] = await ytSearch(value, 1);
  if (!first) throw new Error('No YouTube search results found.');
  return first;
}

// The best thumbnail that really exists (maxres is missing for some videos). No API.
export async function ytThumbnail(input) {
  const id = isYouTubeLink(input) ? videoIdOf(input) : (/^[\w-]{11}$/.test(String(input).trim()) ? String(input).trim() : null);
  if (!id) throw new Error('Send a YouTube link.');
  for (const name of ['maxresdefault', 'sddefault', 'hqdefault']) {
    const url = `https://i.ytimg.com/vi/${id}/${name}.jpg`;
    try { const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) }); if (r.ok) return { url, name, id }; } catch {}
  }
  return { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, name: 'hqdefault', id };
}

/* ───────────────────────── download helpers ───────────────────────── */

const ANDROID_VR = {
  name: 'ANDROID_VR', id: '28', version: '1.60.19',
  ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  client: { clientName: 'ANDROID_VR', clientVersion: '1.60.19', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L', hl: 'en', gl: 'US' }
};

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout: 5 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err, _o, se) => {
      if (err) return reject(new Error(err.code === 'ENOENT' ? 'ffmpeg is not installed on the server (run npm install to add the bundled one).' : `ffmpeg failed: ${String(se || err.message).slice(-300)}`));
      resolve();
    });
  });
}

// Googlevideo links of the app clients are fetched in 8 MB pieces (a single huge request gets throttled / cut).
const CHUNK = 8 * 1024 * 1024;
// `ua` is a User-Agent string, or the whole http_headers object yt-dlp reported for the format.
async function fetchRanged(url, file, totalBytes, ua) {
  const given = typeof ua === 'object' && ua ? Object.fromEntries(Object.entries(ua).map(([k, v]) => [k.toLowerCase(), v])) : { 'user-agent': ua || WEB_UA };
  const headers = { accept: '*/*', origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/', ...given };
  const out = createWriteStream(file);
  const closed = new Promise((res, rej) => { out.on('close', res); out.on('error', rej); });
  closed.catch(() => {});
  try {
    if (!totalBytes) {   // size unknown: plain download
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(8 * 60 * 1000) });
      if (!r.ok || !r.body) throw new Error(`Media download failed (HTTP ${r.status}).`);
      await pipeline(Readable.fromWeb(r.body), out, { end: false });
    } else {
      for (let from = 0; from < totalBytes; from += CHUNK) {
        const to = Math.min(from + CHUNK, totalBytes) - 1;
        const u = new URL(url); u.searchParams.set('range', `${from}-${to}`);
        const r = await fetch(u, { headers, signal: AbortSignal.timeout(3 * 60 * 1000) });
        if (!r.ok || !r.body) throw new Error(`Media download failed (HTTP ${r.status}).`);
        await pipeline(Readable.fromWeb(r.body), out, { end: false });
      }
    }
  } finally { out.end(); await closed.catch(() => {}); }
  return file;
}

// YouTube's own player endpoint, asked like the Android VR app does. The answer carries direct stream links (no signature to solve).
async function playerStreams(id) {
  const c = ANDROID_VR;
  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': c.ua, 'x-youtube-client-name': c.id, 'x-youtube-client-version': c.version, origin: 'https://www.youtube.com' },
    body: JSON.stringify({ context: { client: c.client }, videoId: id, contentCheckOk: true, racyCheckOk: true, playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } } }),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`YouTube player HTTP ${res.status}`);
  const d = await jsonOf(res, 'YouTube player');
  const st = d?.playabilityStatus;
  if (st?.status !== 'OK') throw new Error(`YouTube player: ${st?.status || 'no status'} ${st?.reason || ''}`.trim());
  const all = [...(d.streamingData?.formats || []), ...(d.streamingData?.adaptiveFormats || [])].filter((f) => f?.url);
  if (!all.length) throw new Error('YouTube player returned no direct links (signature / PO token required).');
  return { title: d.videoDetails?.title || '', formats: all };
}
const fmtHeight = (f) => Number(f.height) || Number(String(f.qualityLabel || '').match(/(\d{3,4})p/)?.[1]) || 0;
const isAudioOnly = (f) => /^audio\//.test(f.mimeType || '');
const isVideoOnly = (f) => /^video\//.test(f.mimeType || '') && !f.audioQuality;

// FAST PATH. Returns { file, ext, height, title } or throws (the caller then falls back to yt-dlp).
async function downloadFast(url, kind, height) {
  const vid = videoIdOf(url);
  const { title, formats } = await playerStreams(vid);
  const work = randomUUID();
  const tmp = (suffix) => join(WORK_DIR, `${work}.${suffix}`);
  const created = [];
  const track = (f) => { created.push(f); return f; };
  const sweep = (keep) => created.forEach((f) => { if (f !== keep) cleanFile(f); });
  const get = async (f, file) => fetchRanged(f.url, file, Number(f.contentLength) || 0, ANDROID_VR.ua);
  try {
    // the best sound track: m4a (itag 140 / 141) first, webm / opus is converted
    const audios = formats.filter(isAudioOnly).sort((a, b) => (/mp4/.test(b.mimeType) - /mp4/.test(a.mimeType)) || ((a.itag === 140 ? 0 : 1) - (b.itag === 140 ? 0 : 1)) || (b.bitrate - a.bitrate));
    if (kind === 'audio') {
      const a = audios[0];
      if (!a) throw new Error('No audio stream in the player response.');
      const out = track(tmp('m4a'));
      if (/mp4/.test(a.mimeType)) await get(a, out);
      else { const src = track(tmp('src.webm')); await get(a, src); await runFfmpeg(['-i', src, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]); }
      if (!looksLikeMedia(out, 8 * 1024)) throw new Error('The downloaded audio is empty or broken.');
      sweep(out);
      return { file: out, ext: 'm4a', title };
    }

    const h = Math.max(144, Math.min(1080, Number(height) || 360));
    const progressive = formats.filter((f) => /^video\/mp4/.test(f.mimeType || '') && f.audioQuality).sort((a, b) => fmtHeight(b) - fmtHeight(a));   // normally only 360p (itag 18)
    const prog = progressive.find((f) => fmtHeight(f) <= h) || progressive[progressive.length - 1];
    const hd = formats.filter((f) => isVideoOnly(f) && /^video\/mp4/.test(f.mimeType || '') && /avc1/.test(f.mimeType || '')).sort((a, b) => fmtHeight(a) - fmtHeight(b));
    const wantHd = h > 360 || !prog;
    const pick = wantHd ? ([...hd].reverse().find((f) => fmtHeight(f) <= h) || hd[0] || null) : null;

    if (!pick) {   // video that already has sound
      if (!prog) throw new Error('No playable mp4 stream in the player response.');
      const out = track(tmp('mp4'));
      await get(prog, out);
      if (!looksLikeMedia(out, 32 * 1024)) throw new Error('The downloaded video is empty or broken.');
      sweep(out);
      return { file: out, ext: 'mp4', height: fmtHeight(prog) || 360, title };
    }
    const a = audios.find((x) => /mp4/.test(x.mimeType));
    if (!a) {   // no m4a to merge: use the 360p one with sound
      if (!prog) throw new Error('No audio track to merge with the HD video.');
      const out = track(tmp('mp4'));
      await get(prog, out);
      if (!looksLikeMedia(out, 32 * 1024)) throw new Error('The downloaded video is empty or broken.');
      sweep(out);
      return { file: out, ext: 'mp4', height: fmtHeight(prog) || 360, title };
    }
    const vFile = track(tmp('video.mp4')), aFile = track(tmp('audio.m4a')), out = track(tmp('mp4'));
    await Promise.all([get(pick, vFile), get(a, aFile)]);   // both pieces at the same time
    await runFfmpeg(['-i', vFile, '-i', aFile, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', out]);
    if (!looksLikeMedia(out, 32 * 1024)) throw new Error('The final video is empty or broken.');
    sweep(out);
    return { file: out, ext: 'mp4', height: fmtHeight(pick) || h, title };
  } catch (e) { sweep(null); throw e; }
}

// yt-dlp download (a scraper too). `extraClients` adds one more player client for the second try.
async function downloadYtDlp(url, kind, height, extraClients = '') {
  assertYoutubeAvailable();
  const h = Math.max(144, Math.min(1080, Number(height) || 360));
  const work = randomUUID();
  const base = join(WORK_DIR, work);
  const format = kind === 'audio'
    ? 'bestaudio[ext=m4a]/bestaudio/best'
    : h <= 360
      ? `18/best[height<=${h}][ext=mp4]/bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${h}]/best`
      : `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${h}][ext=mp4]/best[height<=${h}]/best`;
  const flags = {
    ...baseFlags(), format, output: `${base}.%(ext)s`, noPart: true,
    retries: 3, fragmentRetries: 3, concurrentFragments: 4, ...(kind === 'audio' ? {} : { mergeOutputFormat: 'mp4' }),
    ...(extraClients ? { extractorArgs: `youtube:player_client=${extraClients}` } : {})
  };
  const sweepAll = (keep) => { try { for (const f of readdirSync(WORK_DIR)) if (f.startsWith(work) && join(WORK_DIR, f) !== keep) cleanFile(join(WORK_DIR, f)); } catch {} };
  try {
    try { await invokeYtDlp(url, flags, 8 * 60 * 1000); }
    catch (e) { applyCooldown(classifyYtError(errText(e))); throw e; }
    const files = readdirSync(WORK_DIR).filter((f) => f.startsWith(work)).map((f) => join(WORK_DIR, f)).filter((f) => looksLikeMedia(f, 8 * 1024)).sort((a, b) => statSync(b).size - statSync(a).size);
    if (!files.length) throw new Error('yt-dlp finished but no media file was created.');
    let file = files[0];
    let ext = file.split('.').pop().toLowerCase();
    if (kind === 'audio' && ext !== 'm4a' && ext !== 'mp4') {   // webm / opus -> m4a so WhatsApp plays it everywhere
      const out = `${base}.conv.m4a`;
      await runFfmpeg(['-i', file, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
      file = out; ext = 'm4a';
    }
    if (kind !== 'audio' && ext !== 'mp4') {   // mkv / webm video -> mp4
      const out = `${base}.conv.mp4`;
      await runFfmpeg(['-i', file, '-threads', '1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-movflags', '+faststart', out]);
      file = out; ext = 'mp4';
    }
    sweepAll(file);
    return { file, ext: kind === 'audio' && ext === 'mp4' ? 'm4a' : ext, height: kind === 'audio' ? undefined : h, title: '' };
  } catch (e) { sweepAll(null); throw e; }
}

// DIRECT-URL download (lib/yt-direct.js): yt-dlp only finds the googlevideo links, the bot downloads them itself (ranged) and merges with ffmpeg when needed.
// Skipped when YT_PROXY is set: node's fetch would not go through the proxy and the links are tied to the IP that asked for them.
async function downloadDirect(url, kind, height) {
  const { getAudioUrl, getVideoUrl } = await import('./yt-direct.js');
  const work = randomUUID();
  const tmp = (suffix) => join(WORK_DIR, `${work}.${suffix}`);
  const created = [];
  const track = (f) => { created.push(f); return f; };
  const sweep = (keep) => created.forEach((f) => { if (f !== keep) cleanFile(f); });
  const get = (s, file) => fetchRanged(s.url, track(file), Number(s.filesize) || 0, s.headers);   // exact size only: an approximate one would cut the file
  try {
    if (kind === 'audio') {
      const r = await getAudioUrl(url);
      const out = track(tmp('m4a'));
      if (/^(m4a|mp4)$/i.test(r.audio.ext)) await get(r.audio, out);
      else { const src = await get(r.audio, tmp(`src.${r.audio.ext || 'webm'}`)); await runFfmpeg(['-i', src, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]); }
      if (!looksLikeMedia(out, 8 * 1024)) throw new Error('The downloaded audio is empty or broken.');
      sweep(out);
      return { file: out, ext: 'm4a', title: r.title };
    }
    const r = await getVideoUrl(url, height);
    const out = track(tmp('mp4'));
    if (r.type === 'combined') await get(r.video, out);
    else {
      const [vFile, aFile] = await Promise.all([get(r.video, tmp('video.mp4')), get(r.audio, tmp(`audio.${r.audio.ext || 'm4a'}`))]);
      await runFfmpeg(['-i', vFile, '-i', aFile, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', /^(m4a|mp4)$/i.test(r.audio.ext) ? 'copy' : 'aac', '-movflags', '+faststart', out]);
    }
    if (!looksLikeMedia(out, 32 * 1024)) throw new Error('The downloaded video is empty or broken.');
    sweep(out);
    return { file: out, ext: 'mp4', height: r.height || Number(height) || 360, title: r.title };
  } catch (e) { sweep(null); throw e; }
}

// ytdl-core download (the same library as the small express downloader). Loaded lazily: if the package is missing the bot still starts.
let ytdlCore = null;
async function loadYtdl() {
  if (ytdlCore) return ytdlCore;
  try { const m = await import('@distube/ytdl-core'); ytdlCore = m.default || m; }
  catch (e) { throw new Error(`@distube/ytdl-core is not installed (run npm install): ${e?.message || e}`); }
  return ytdlCore;
}
// ytdl-core agent: uses the proxy (YT_PROXY) and/or the YouTube cookies saved with .cookies. This is what lets ytdl-core work from a blocked datacenter IP.
function ytdlCookieObjects() {
  try {
    const f = useCookies() ? cookiesPath() : ''; if (!f) return [];
    return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim() && (!l.startsWith('#') || l.startsWith('#HttpOnly_'))).map((l) => {
      const httpOnly = l.startsWith('#HttpOnly_'); const p = l.replace(/^#HttpOnly_/, '').split('\t');
      if (p.length < 7 || !/youtube\.com|google\.com/i.test(p[0])) return null;
      return { domain: p[0], path: p[2], secure: p[3] === 'TRUE', expirationDate: Number(p[4]) || undefined, name: p[5], value: p.slice(6).join('\t').trim(), httpOnly };
    }).filter(Boolean);
  } catch { return []; }
}
let agentCache = { key: '', agent: undefined };
function ytdlAgent(ytdl) {
  const proxy = String(process.env.YT_PROXY || '').trim();
  const cookies = ytdlCookieObjects();
  const key = `${proxy}|${cookies.length}`;
  if (agentCache.key === key) return agentCache.agent;
  let agent;
  try {
    if (proxy && typeof ytdl.createProxyAgent === 'function') agent = ytdl.createProxyAgent({ uri: proxy }, cookies);
    else if (cookies.length && typeof ytdl.createAgent === 'function') agent = ytdl.createAgent(cookies);
  } catch (e) { console.warn('[youtube] could not build the ytdl-core agent:', e?.message || e); }
  agentCache = { key, agent };
  return agent;
}
async function streamToFile(readable, file) {
  await pipeline(readable, createWriteStream(file));
  return file;
}
async function downloadYtdl(url, kind, height) {
  const ytdl = await loadYtdl();
  if (!ytdl.validateURL(url)) throw new Error('ytdl-core: invalid YouTube URL.');
  const agent = ytdlAgent(ytdl);
  const info = await ytdl.getInfo(url, agent ? { agent } : {});
  const title = info.videoDetails?.title || '';
  const work = randomUUID();
  const tmp = (suffix) => join(WORK_DIR, `${work}.${suffix}`);
  const created = [];
  const track = (f) => { created.push(f); return f; };
  const sweep = (keep) => created.forEach((f) => { if (f !== keep) cleanFile(f); });
  const grab = (format, file) => streamToFile(ytdl.downloadFromInfo(info, { format, highWaterMark: 1 << 25, ...(agent ? { agent } : {}) }), track(file));
  try {
    if (kind === 'audio') {
      const fmt = ytdl.chooseFormat(info.formats, { filter: 'audioonly', quality: 'highestaudio' });
      const isMp4 = /mp4/.test(fmt.mimeType || fmt.container || '');
      const out = track(tmp('m4a'));
      if (isMp4) await grab(fmt, out);
      else { const src = await grab(fmt, tmp('src.webm')); await runFfmpeg(['-i', src, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]); }
      if (!looksLikeMedia(out, 8 * 1024)) throw new Error('ytdl-core: the audio file is empty or broken.');
      sweep(out);
      return { file: out, ext: 'm4a', title };
    }
    const h = Math.max(144, Math.min(1080, Number(height) || 360));
    const prog = info.formats.filter((f) => f.hasVideo && f.hasAudio && f.container === 'mp4').sort((a, b) => (b.height || 0) - (a.height || 0));
    const progPick = prog.find((f) => (f.height || 0) <= h) || prog[prog.length - 1];
    const hd = info.formats.filter((f) => f.hasVideo && !f.hasAudio && f.container === 'mp4' && /avc1/.test(f.codecs || '') && (f.height || 0) <= h).sort((a, b) => (b.height || 0) - (a.height || 0));
    const aud = info.formats.filter((f) => f.hasAudio && !f.hasVideo && f.container === 'mp4').sort((a, b) => (b.audioBitrate || 0) - (a.audioBitrate || 0))[0];
    if (h > 360 && hd[0] && aud) {   // HD = separate video + audio, merged by ffmpeg
      const vFile = await grab(hd[0], tmp('video.mp4')), aFile = await grab(aud, tmp('audio.m4a'));
      const out = track(tmp('mp4'));
      await runFfmpeg(['-i', vFile, '-i', aFile, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', out]);
      if (!looksLikeMedia(out, 32 * 1024)) throw new Error('ytdl-core: the merged video is empty or broken.');
      sweep(out);
      return { file: out, ext: 'mp4', height: hd[0].height || h, title };
    }
    if (!progPick) throw new Error('ytdl-core: no playable mp4 format found.');
    const out = await grab(progPick, tmp('mp4'));
    if (!looksLikeMedia(out, 32 * 1024)) throw new Error('ytdl-core: the video file is empty or broken.');
    sweep(out);
    return { file: out, ext: 'mp4', height: progPick.height || 360, title };
  } catch (e) { sweep(null); throw e; }
}

// The EXACT calls of the small express downloader: ytdl(url, { filter: 'audioonly', quality: 'highestaudio' }) / ('videoandaudio', 'highest') straight to a file.
// opts.agent=true  -> also use the saved YouTube cookies / YT_PROXY (the plain express code has neither, and bad cookies can make ytdl-core find no formats)
// opts.client      -> the YouTube player client ytdl-core asks (IOS / ANDROID / TV / WEB_EMBEDDED); a different client often still has formats when WEB has none
async function downloadYtdlSimple(url, kind, opts = {}) {
  const ytdl = await loadYtdl();
  if (!ytdl.validateURL(url)) throw new Error('ytdl-core: invalid YouTube URL.');
  const work = randomUUID();
  const raw = join(WORK_DIR, `${work}.${kind === 'audio' ? 'src' : 'mp4'}`);
  const out = join(WORK_DIR, `${work}.${kind === 'audio' ? 'm4a' : 'mp4'}`);
  try {
    const agent = opts.agent ? ytdlAgent(ytdl) : undefined;
    const o = { ...(kind === 'audio' ? { filter: 'audioonly', quality: 'highestaudio' } : { filter: 'videoandaudio', quality: 'highest' }),
      ...(agent ? { agent } : {}), ...(opts.client ? { playerClients: [opts.client] } : {}) };   // nothing else: identical to the express code
    if (!opts.agent && !opts.client) await ytdl.getInfo(url);   // the express code calls getInfo first too
    await streamToFile(ytdl(url, o), raw);
    if (kind === 'audio') {
      await runFfmpeg(['-i', raw, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);   // webm/opus or mp4 -> m4a WhatsApp can play
      cleanFile(raw);
      if (!looksLikeMedia(out, 8 * 1024)) throw new Error('ytdl-simple: the audio file is empty or broken.');
      return { file: out, ext: 'm4a', title: '' };
    }
    if (!looksLikeMedia(raw, 32 * 1024)) throw new Error('ytdl-simple: the video file is empty or broken.');
    return { file: raw, ext: 'mp4', height: 360, title: '' };
  } catch (e) { cleanFile(raw); cleanFile(out); throw e; }
}

// v18d: 1) the express ytdl-core code  2) yt-dlp  3) yt-dlp with another player client.
// ytdl-core breaks whenever YouTube changes watch.html ("Error when parsing watch.html"): then it is skipped for 30 minutes so downloads go straight to yt-dlp.
let ytdlBrokenUntil = 0;
// Downloads go through ONE queue, a gap after every download (the "queue + wait" trick of the express code, it keeps YouTube from blocking the server IP).
// YT_DOWNLOAD_GAP_MS (default 30000 = 30 s, 0 = no gap), YT_DOWNLOAD_QUEUE (default 8 waiting).
const DL_GAP = Math.max(0, Number(process.env.YT_DOWNLOAD_GAP_MS ?? 30000));
const DL_QUEUE_MAX = Math.max(1, Number(process.env.YT_DOWNLOAD_QUEUE) || 8);
let dlChain = Promise.resolve(), dlNextAt = 0, dlWaiting = 0;
function dlEnqueue(fn) {
  if (dlWaiting >= DL_QUEUE_MAX) throw new Error('YouTube download queue is full. Please try again in a few minutes.');
  dlWaiting++;
  const run = dlChain.then(async () => {
    const d = dlNextAt - Date.now();
    if (d > 0) await wait(d);
    try { return await fn(); }
    finally { dlNextAt = Date.now() + DL_GAP; }
  });
  dlChain = run.catch(() => {});
  return run.finally(() => { dlWaiting = Math.max(0, dlWaiting - 1); });
}
const download = (url, kind, height) => dlEnqueue(() => downloadNow(url, kind, height));
async function downloadNow(url, kind, height) {
  if (!isYouTubeLink(url)) throw new Error('A valid YouTube video URL is required.');
  const watch = watchUrl(videoIdOf(url));
  const errors = [];
  const attempts = [];
  if (!proxyUrl()) attempts.push(['yt-dlp direct', () => downloadDirect(watch, kind, height)]);   // 0) scraped direct links (lib/yt-direct.js)
  if (Date.now() > ytdlBrokenUntil) attempts.push([proxyUrl() ? 'ytdl (express code + proxy)' : 'ytdl (express code)', () => downloadYtdlSimple(watch, kind, proxyUrl() ? { agent: true } : {})]);
  attempts.push(['yt-dlp', () => downloadYtDlp(watch, kind, height)], ['yt-dlp+client', () => downloadYtDlp(watch, kind, height, 'default,android_vr')], ['yt-dlp+tv', () => downloadYtDlp(watch, kind, height, 'tv,mweb')]);
  for (const [name, fn] of attempts) {
    try {
      const r = await fn();
      if (r?.file && existsSync(r.file)) return r;
      errors.push(`${name}: no file`);
    } catch (e) {
      const msg = errText(e).slice(-300);
      console.warn(`[youtube] ${kind} via ${name} failed: ${msg}`);
      errors.push(`${name}: ${msg}`);
      if (name.startsWith('ytdl') && /parsing watch\.html|watch\.html|Could not extract|No playable formats|Sign in to confirm/i.test(msg)) ytdlBrokenUntil = Date.now() + 30 * 60 * 1000;
      const why = classifyYtError(msg);
      if (['private', 'age', 'unavailable'].includes(why)) break;
      if (name.startsWith('yt-dlp') && (why === 'bot' || why === 'rate-limit')) break;
    }
  }
  console.error(`[youtube] ${kind} download failed: ${errors.join(' | ').slice(-500)}`);
  throw new Error(`YouTube ${kind} download failed: ${errors[errors.length - 1] || errors.join(' | ')}`.slice(0, 600));
}

export const downloadSongFile = (url) => download(url, 'audio');
export const downloadVideoFile = (url, height = 360) => download(url, 'video', height);
export const cleanupYt = cleanFile;

/* ───────────────────────── .ytcheck (owner) ───────────────────────── */

export async function ytDiagnose() {
  const lines = [];
  const c = cookiesInfo();
  lines.push('YouTube engine: search = YouTube web scrape; download = yt-dlp direct links (lib/yt-direct.js) -> ytdl-core -> yt-dlp. No API.');
  lines.push(`yt-dlp: ${ytdlpVersion()} (standalone binary is refreshed automatically when used)`);
  lines.push(`node: ${process.version}`);
  try { lines.push(`ffmpeg: ${String(execFileSync(ffmpegPath(), ['-version'], { timeout: 8000, encoding: 'utf8' })).split('\n')[0].slice(0, 80)}`); } catch { lines.push('ffmpeg: ❌ not found'); }
  lines.push(`cookies: ${c.count ? `present (${c.count}; ${c.domains.slice(0, 4).join(', ')})` : 'not configured'}`);
  lines.push(`proxy: ${proxyUrl() ? 'YT_PROXY set (' + proxyUrl().replace(/\/\/.*@/, '//***@') + ')' : 'none (datacenter IP - YouTube may show the bot check)'} | cookies used: ${useCookies() ? 'yes' : 'no'}`);
  lines.push(`request spacing: ${Math.round(MIN_REQUEST_GAP_MS / 1000)}s minimum`);
  lines.push(`queued requests: ${queuedRequests}/${MAX_QUEUED_REQUESTS}`);
  const remaining = cooldownRemaining();
  lines.push(remaining > 0
    ? `YouTube circuit breaker: ACTIVE (${Math.ceil(remaining / 60000)} min remaining; ${cooldownReason || 'temporary restriction'})`
    : 'YouTube circuit breaker: ready');
  lines.push('Live YouTube probes: skipped (diagnostics do not send extra requests, to avoid worsening an IP restriction).');
  return lines.join('\n');
}
