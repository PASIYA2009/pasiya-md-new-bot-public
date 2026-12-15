// CineSubz movies (Sinhala subtitles) through the Supun API (https://supunofc.site). Same flow as SinhalaSub:
// search -> details (quality list) -> direct file.
//
//   Search  : GET {base}/api/movie/cinesubzlk/search?q=<text>&page=1&apikey=<key>      -> { result: { items: [{ title, url, type, poster, imdb, quality }] } }
//   Details : GET {base}/api/movie/cinesubz/details?url=<movie page>&apikey=<key>      -> { result: { title, poster, synopsisSinhala, downloads: [{ href, meta: "BluRay 720p • 3 GB • English" }] } }
//   Direct  : GET {base}/api/movie/cinesubzlk/zt-to-direct?url=<zt-links url>&apikey=<key> -> { result: { directUrl, directLinks[], pixeldrainUrl, telegramUrl, fileName } }
//
// Env: SUPUN_API_KEY (same key as .song / .ph), SUPUN_API_BASE (optional)
const base = () => String(process.env.SUPUN_API_BASE || 'https://supunofc.site').replace(/\/+$/, '');
const apiKey = () => String(process.env.SUPUN_API_KEY || '').trim();
export const CS_REFERER = 'https://cinesubz.net/';

async function callApi(path, params) {
  const key = apiKey();
  if (!key) throw new Error('SUPUN_API_KEY is not set. Add it to your environment variables.');
  const qs = Object.entries({ ...params, apikey: key }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const res = await fetch(`${base()}/api/movie/${path}?${qs}`, { signal: AbortSignal.timeout(90000), headers: { Accept: 'application/json' } });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Supun API returned a non-JSON answer (HTTP ${res.status}).`); }
  if (!res.ok || data?.success === false || data?.result?.success === false) {
    throw new Error(`Supun API: ${data?.message || data?.error || data?.result?.message || data?.result?.error || `HTTP ${res.status}`}`);
  }
  return data.result || data;
}

const QRE = /(2160p|1440p|1080p|720p|480p|360p|240p|4k)/i;
const QUALITY_ORDER = ['240p', '360p', '480p', '720p', '1080p', '1440p', '2160p'];
export const csTitle = (v) => String(v || 'Unknown movie').replace(/\s*\|\s*සිංහල.*$/u, '').replace(/\s*Sinhala Subtitles.*$/i, '').replace(/[*_~]/g, '').trim();
const sizeToMb = (v) => { const m = String(v || '').replace(',', '.').match(/([\d.]+)\s*(TB|GB|MB|KB)/i); if (!m) return 0; const n = parseFloat(m[1]); const u = m[2].toUpperCase(); return u === 'TB' ? n * 1048576 : u === 'GB' ? n * 1024 : u === 'MB' ? n : n / 1024; };

// -> [{ title, url, image, imdb, quality }]   (movies only - TV series have episodes and are not supported here)
export async function csSearch(q, page = 1) {
  const r = await callApi('cinesubzlk/search', { q, page });
  return (Array.isArray(r.items) ? r.items : []).filter((x) => x?.url && x?.title && (x.type || 'movies') === 'movies')
    .map((x) => ({ title: x.title, url: x.url, image: x.poster || '', imdb: x.imdb || '', quality: x.quality || '' }));
}

// -> { title, poster, synopsis, byQuality: [{ quality, size, tooBig, links: [{ url, quality, size, lang, label }] }] }
export async function csDetails(url) {
  const r = await callApi('cinesubz/details', { url });
  const maxMb = Number(process.env.MAX_MOVIE_MB || 1900);
  const links = (Array.isArray(r.downloads) ? r.downloads : []).filter((d) => d?.href).map((d) => {
    const meta = String(d.meta || '');
    const q = (meta.match(QRE) || [])[1];
    const parts = meta.split('•').map((x) => x.trim());
    return { url: d.href, quality: q ? q.toLowerCase().replace('4k', '2160p') : 'Auto', size: parts.find((x) => /\b(GB|MB|TB)\b/i.test(x)) || '', lang: parts[parts.length - 1] || '', label: meta };
  });
  const groups = {};
  for (const l of links) (groups[l.quality] ||= []).push(l);
  const qualities = Object.keys(groups).sort((a, b) => (QUALITY_ORDER.indexOf(a) + 1 || 99) - (QUALITY_ORDER.indexOf(b) + 1 || 99));
  const byQuality = qualities.map((q) => ({ quality: q, size: groups[q][0].size, tooBig: groups[q].every((l) => sizeToMb(l.size) > maxMb), links: groups[q] }));
  const synopsis = String(r.synopsisSinhala || r.synopsis || '').replace(/^Subtitle By:[^\n]*\n+/i, '').replace(/\s+/g, ' ').trim();
  return { title: r.title, poster: r.poster, synopsis, byQuality, links };
}

// zt-links page -> { urls: [direct links, best first], telegram, fileName }
export async function csDirect(ztUrl) {
  const r = await callApi('cinesubzlk/zt-to-direct', { url: ztUrl });
  const urls = [...new Set([r.directUrl, ...(Array.isArray(r.directLinks) ? r.directLinks : []), r.pixeldrainUrl, r.r2Url].filter((u) => /^https?:\/\//i.test(u || '')))];
  if (!urls.length) throw new Error('This download link did not resolve.');
  return { urls, telegram: r.telegramUrl || '', fileName: r.fileName || '', title: r.title || '' };
}
