// Baiscopes.lk movies (Sinhala subtitles) through the Supun API (https://supunofc.site).
// Flow: search -> details (poster, info, download servers) -> download link -> file.
//
//   Search  : GET {base}/api/movie/baiscopes/search?query=<text>&apikey=<key>   -> { result: [{ title, type: "Movie"|"TV", year, rating, url, image }] }
//   Details : GET {base}/api/movie/baiscopes/details?url=<movie page>&apikey=<key>
//             -> { result: { title, tagline, releaseDate, runtimeMin, genres[], ratings{imdb}, poster, synopsis, directors[], cast[], links: [{ kind: "download"|"telegram", url, host, size }] } }
//   Download: GET {base}/api/movie/baiscopes/dl?url=<links url>&apikey=<key>    -> { result: { downloadUrl, fileName, host, waitSeconds } }
//
// Env: SUPUN_API_KEY (same key as .song / .cinesubz), SUPUN_API_BASE (optional)
const base = () => String(process.env.SUPUN_API_BASE || 'https://supunofc.site').replace(/\/+$/, '');
const apiKey = () => String(process.env.SUPUN_API_KEY || '').trim();
export const BS_REFERER = 'https://baiscopes.lk/';

async function callApi(path, params) {
  const key = apiKey();
  if (!key) throw new Error('SUPUN_API_KEY is not set. Add it to your environment variables.');
  const qs = Object.entries({ ...params, apikey: key }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const res = await fetch(`${base()}/api/movie/baiscopes/${path}?${qs}`, { signal: AbortSignal.timeout(90000), headers: { Accept: 'application/json' } });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`Supun API returned a non-JSON answer (HTTP ${res.status}).`); }
  if (!res.ok || data?.success === false || data?.result?.success === false) {
    throw new Error(`Supun API: ${data?.message || data?.error || data?.result?.message || data?.result?.error || `HTTP ${res.status}`}`);
  }
  return data.result ?? data;
}

// "Spider-Man: Brand New Day (2026) | මකුළු මිනිසාගේ අළුත් දවස"  ->  "Spider-Man: Brand New Day (2026)"
export const bsTitle = (v) => String(v || 'Unknown movie')
  .replace(/\s*\|\s*.*$/u, '')
  .replace(/\s*(Watch Online Free|Sinhala Subtitles?).*$/i, '')
  .replace(/[*_~]/g, '').trim();

const sizeToMb = (v) => { const m = String(v || '').replace(',', '.').match(/([\d.]+)\s*(TB|GB|MB|KB)/i); if (!m) return 0; const n = parseFloat(m[1]); const u = m[2].toUpperCase(); return u === 'TB' ? n * 1048576 : u === 'GB' ? n * 1024 : u === 'MB' ? n : n / 1024; };

// -> [{ title, url, image, year, rating }]   (movies only - TV series have episodes and are not supported here)
export async function bsSearch(q) {
  const r = await callApi('search', { query: q });
  return (Array.isArray(r) ? r : r.items || r.results || [])
    .filter((x) => x?.url && x?.title && /movie/i.test(x.type || 'Movie') && /\/movies\//i.test(x.url))
    .map((x) => ({ title: x.title, url: x.url, image: x.image || '', year: x.year || '', rating: x.rating ? String(Math.round(Number(x.rating) * 10) / 10) : '' }));
}

// -> { title, tagline, poster, synopsis, year, runtime, rating, genres, director, cast, links: [{ url, kind, host, size, tooBig, label }] }
export async function bsDetails(url) {
  const r = await callApi('details', { url });
  const maxMb = Number(process.env.MAX_MOVIE_MB || 1900);
  let n = 0;
  const links = (Array.isArray(r.links) ? r.links : []).filter((l) => l?.url && /^(download|telegram)$/i.test(l.kind || 'download')).map((l) => {
    const kind = String(l.kind || 'download').toLowerCase();
    const label = kind === 'telegram' ? 'Telegram' : `Server ${++n}`;
    return { url: l.url, kind, host: l.host || '', size: l.size || '', tooBig: kind === 'download' && sizeToMb(l.size) > maxMb, label };
  });
  // synopsis in the API is a long SEO text - keep the first paragraph only
  const synopsis = String(r.synopsis || '').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
  return {
    title: r.title, originalTitle: r.originalTitle || '', tagline: r.tagline || '', poster: (r.gallery && r.gallery[0]) || r.poster || '',
    synopsis, year: String(r.releaseDate || '').match(/\d{4}/)?.[0] || '', runtime: r.runtimeMin ? `${r.runtimeMin} min` : '',
    rating: r.ratings?.imdb?.rating ? String(r.ratings.imdb.rating) : '', genres: (r.genres || []).map((g) => g.name).filter((g) => g && g.toLowerCase() !== 'english'),
    director: (r.directors || []).map((d) => d.name).join(', '), cast: (r.cast || []).slice(0, 5).map((c) => c.name), links
  };
}

// links page -> { url, fileName, host, waitSeconds }
export async function bsDirect(linkUrl) {
  const r = await callApi('dl', { url: linkUrl });
  const url = r.downloadUrl || r.download_url || r.url;
  if (!url || !/^https?:\/\//i.test(url)) throw new Error('This download link did not resolve.');
  return { url, fileName: r.fileName || '', host: r.host || '', waitSeconds: Number(r.waitSeconds) || 0, title: r.title || '' };
}
