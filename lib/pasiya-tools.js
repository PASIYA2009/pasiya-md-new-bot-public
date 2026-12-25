// PASIYA API: .cc (currency), .webcheck, .wallpaper / .wallpaper2
import sharp from 'sharp';
import { fetchToFile, cleanupMedia, fileBuffer } from './media.js';

const BASE = process.env.PASIYA_API_BASE || 'https://pasiyaofc.vercel.app';
const KEY = () => process.env.PASIYA_API_KEY || 'pasiya_62a864daf01fb05c39ace00570767a30a279e2f628db04d1';

async function call(path, params, ms = 60000) {
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('apikey', KEY());
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data?.success) throw new Error(data?.error || data?.message || `API error (HTTP ${res.status})`);
  return data.result || {};
}

// "usd" | "usd eur" | "100 usd" | "usd lkr 100" | "100 usd to lkr"  (missing target = LKR)
export function parseCurrency(text) {
  const t = String(text || '').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const amount = Number(t.match(/\d+(?:\.\d+)?/)?.[0] ?? 1);
  const codes = (t.toUpperCase().match(/\b[A-Z]{3}\b/g) || []);
  if (!codes.length || !(amount > 0)) return null;
  return { from: codes[0], to: codes[1] || 'LKR', amount };
}

export async function convertCurrency({ from, to, amount }) {
  const r = await call('/api/currency', { from, to, amount: String(amount) });
  if (!Number.isFinite(Number(r.converted))) throw new Error('No rate for that currency.');
  return r;
}

export async function webCheck(input) {
  let link = String(input || '').trim().split(/\s+/)[0];
  if (!/^https?:\/\//i.test(link)) link = `https://${link}`;
  if (!new URL(link).hostname.includes('.')) throw new Error('Send a website, example: facebook.com');
  const r = await call('/api/tools/webcheck', { url: link });
  if (r.status === undefined) throw new Error('Could not check that website.');
  return r;
}

// source: 'wallpaper' | 'wallpaper2'. page is only sent after the first request.
export async function searchWallpapers(source, q, page = 1) {
  const params = { q, limit: '50' };
  if (page > 1) params.page = String(page);
  const r = await call(`/api/search/${source}`, params);
  return (Array.isArray(r.results) ? r.results : []).filter((x) => /^https?:\/\//i.test(x?.image || ''));
}

// Segments of each digit, so the numbers need no fonts on the server.
const SEG = { a: [6, 0, 18, 6], b: [24, 4, 6, 18], c: [24, 26, 6, 18], d: [6, 42, 18, 6], e: [0, 26, 6, 18], f: [0, 4, 6, 18], g: [6, 21, 18, 6] };
const DIGITS = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abcdfg'];
function badge(n) {
  const ds = String(n).split('');
  const w = ds.length * 40 + 8;
  const rects = ds.map((d, i) => DIGITS[Number(d)].split('').map((s) => { const [x, y, rw, rh] = SEG[s]; return `<rect x="${x + 10 + i * 40}" y="${y + 8}" width="${rw}" height="${rh}" fill="#fff"/>`; }).join('')).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="64"><rect width="${w}" height="64" rx="10" fill="#000" fill-opacity="0.75"/>${rects}</svg>`);
}

// One numbered preview picture (5 per row) of up to 10 wallpapers.
export async function wallpaperGrid(items) {
  const portrait = items.filter((x) => { const [w, h] = String(x.resolution || '').split('x').map(Number); return h > w; }).length > items.length / 2;
  const W = 320, H = portrait ? 480 : 200;
  const tiles = await Promise.all(items.map(async (x, i) => {
    let file;
    try {
      ({ file } = await fetchToFile(x.thumbnail || x.image, { maxBytes: 8 * 1024 * 1024, timeoutMs: 20000 }));
      return await sharp(fileBuffer(file)).resize(W, H, { fit: 'cover' }).composite([{ input: badge(i + 1), left: 8, top: 8 }]).jpeg().toBuffer();
    } catch {
      return sharp({ create: { width: W, height: H, channels: 3, background: '#333' } }).composite([{ input: badge(i + 1), left: 8, top: 8 }]).jpeg().toBuffer();
    } finally { if (file) cleanupMedia(file); }
  }));
  const cols = Math.min(5, items.length);
  return sharp({ create: { width: cols * W, height: Math.ceil(items.length / cols) * H, channels: 3, background: '#000' } })
    .composite(tiles.map((input, i) => ({ input, left: (i % cols) * W, top: Math.floor(i / cols) * H })))
    .jpeg({ quality: 82 }).toBuffer();
}

// .nano / .aiimg / .coder
// The image endpoints may answer with the picture itself, or with JSON that holds a link in result.image. Both work.
export async function aiImage(kind, prompt) {
  const url = new URL(kind === 'nano' ? '/api/nanobanana' : '/api/ai/image/flux', BASE);
  for (const [k, v] of Object.entries({ prompt, width: '1024', height: '1024', apikey: KEY() })) url.searchParams.set(k, v);
  const res = await fetch(url, { signal: AbortSignal.timeout(150000) });
  const type = res.headers.get('content-type') || '';
  if (res.ok && type.startsWith('image/')) return Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data?.success) throw new Error(data?.error || data?.message || `API error (HTTP ${res.status})`);
  const link = typeof data.result === 'string' ? data.result : data.result?.image || data.result?.url;
  if (!/^https?:\/\//i.test(link || '')) throw new Error('The API did not return an image.');
  const got = await fetchToFile(link, { maxBytes: 15 * 1024 * 1024 });   // renders on first open, so it can take a while
  try {
    if (!String(got.mime).startsWith('image/')) throw new Error('The image is not ready. Try again.');
    return fileBuffer(got.file);
  } finally { cleanupMedia(got.file); }
}

export async function coderAnswer(prompt) {
  const r = await call('/api/gpt-5.3-codex', { prompt }, 150000);
  if (!r.answer) throw new Error('The AI sent an empty answer.');
  // WhatsApp format: no language name after ```, and *bold* instead of **bold** (code blocks are left as they are)
  return String(r.answer).trim().split(/(```[\s\S]*?```)/).map((part) => part.startsWith('```')
    ? part.replace(/^```[\w+#.-]*\n/, '```\n')
    : part.replace(/\*\*(.+?)\*\*/g, '*$1*')).join('');
}

// .ig / .streamable
const fixUrl = (u) => String(u || '').replace(/^(?:https?:)+(?=https?:\/\/)/i, '');   // the API can answer "https:https://..."

export function findMediaLink(source, text) {
  const host = source === 'ig' ? '(?:www\\.)?instagram\\.com\\/(?:[\\w.]+\\/)?(?:p|reel|reels|tv)' : '(?:www\\.)?streamable\\.com';
  const m = String(text || '').match(new RegExp(`(?:https?:\\/\\/)?${host}\\/[\\w-]+\\/?`, 'i'));
  return m ? (/^https?:/i.test(m[0]) ? m[0] : `https://${m[0]}`) : null;
}

export async function igDetails(url) {
  const r = await call('/api/scraper/instagram/details', { url });
  return r.info || {};
}

// Only called after the user confirmed they may download the post (the API asks for rightsConfirmed).
export async function mediaDownload(source, url) {
  const r = await call(source === 'ig' ? '/api/instagram/dl' : '/api/streamable/dl', { url, rightsConfirmed: 'true' });
  const d = source === 'ig' ? r.download || {} : r.best || r.qualities?.[0] || {};
  const link = fixUrl(d.url);
  if (!/^https?:\/\//i.test(link)) throw new Error('No download link. The post may be private or removed.');
  const isImage = d.type === 'image' || /^(jpe?g|png|webp)$/i.test(d.ext || '');
  return { url: link, isImage, title: d.title || r.title || '' };
}

// Public oEmbed data for the card (nothing is downloaded before the user confirms).
export async function streamableInfo(url) {
  try {
    const r = await fetch(`https://api.streamable.com/oembed.json?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(12000) });
    const d = r.ok ? await r.json() : {};
    return { title: d.title, thumbnail: fixUrl(d.thumbnail_url).replace(/^\/\//, 'https://') };
  } catch { return {}; }
}

// .wikipedia : "Sigiriya" | "si සීගිරිය" (language code first). Sinhala / Tamil text picks its own language.
export async function wikiSearch(input) {
  let q = String(input || '').trim();
  let lang = /[\u0D80-\u0DFF]/.test(q) ? 'si' : /[\u0B80-\u0BFF]/.test(q) ? 'ta' : 'en';
  const m = q.match(/^(en|si|ta)\s+([\s\S]+)$/i);
  if (m) { lang = m[1].toLowerCase(); q = m[2].trim(); }
  const r = await call('/api/search/wikipedia', { q, lang, limit: '5' });
  return { query: q, lang, results: Array.isArray(r.results) ? r.results.slice(0, 5) : [] };
}
