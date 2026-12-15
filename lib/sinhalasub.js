// SinhalaSub integration using the PASIYA API.
const BASE = String(process.env.PASIYA_API_URL || 'https://pasiyaofc.vercel.app/api').replace(/\/+$/, '');
const key = () => String(process.env.PASIYA_API_KEY || process.env.SINHALASUB_API_KEY || '').trim();
const headers = { accept: 'application/json', 'user-agent': 'Mozilla/5.0' };
async function request(path, params = {}) {
  const apikey = key();
  if (!apikey) throw new Error('Set PASIYA_API_KEY in your hosting environment.');
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries({ ...params, apikey })) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(90000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false || data.error) throw new Error(data.message || data.error || `PASIYA API error (${res.status})`);
  return data;
}
export const SS_REFERER = 'https://sinhalasub.lk/';
export const ssTitle = (v) => String(v || 'Unknown movie').replace(/[\*_~]/g, '').trim();
export async function ssSearch(q) {
  const d = await request('/sinhalasub/search', { q });
  const isPage = (u) => /^https?:\/\/[^/]+\/(movies|tvshows|tv-series|series|episodes)\/[^/?#]+/i.test(String(u || ''));   // a real movie page, not the /movies/ list
  const isImg = (u) => /\.(jpe?g|png|webp)(\?|$)/i.test(String(u || ''));                                            // the API sometimes returns the site root as the poster
  return (d.result?.results || []).filter(x => isPage(x.url)).map(x => ({ title: x.title, url: x.url, image: isImg(x.poster) ? x.poster : '' }));
}
// The site lists every server 3 times (one per quality). The API may or may not say which quality a link is:
// 1) look for 480p / 720p / 1080p ... anywhere in the link's data, 2) otherwise the 1st / 2nd / 3rd link of the same
// server is 480p / 720p / 1080p (the order the site uses).
export const QRE = /(2160p|1440p|1080p|720p|480p|360p|240p|4k)/i;
const SERVER_ORDER = ['dlserver01', 'dlserver02', 'telegram', 'filespayout', 'pixeldrain'];   // try the servers in this order
const serverKey = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace('telagram', 'telegram');
const serverRank = (t) => { const i = SERVER_ORDER.indexOf(serverKey(t)); return i < 0 ? SERVER_ORDER.length : i; };
export const QUALITY_ORDER = ['240p', '360p', '480p', '720p', '1080p', '1440p', '2160p'];
const sizeToMb = (v) => { const m = String(v || '').replace(',', '.').match(/([\d.]+)\s*(TB|GB|MB|KB)/i); if (!m) return 0; const n = parseFloat(m[1]); const u = m[2].toUpperCase(); return u === 'TB' ? n * 1048576 : u === 'GB' ? n * 1024 : u === 'MB' ? n : n / 1024; };
export async function ssDetails(url) {
  const d = await request('/sinhalasub/details', { url });
  const r = d.result?.result || d.result || {};
  const all = r.downloadLinks || [];
  const raw = all.filter((x) => !/subtitle|\bsrt\b/i.test(String(x.text || x.server || x.name || '')));      // subtitle files are not movies
  const subtitles = all.filter((x) => /subtitle|\bsrt\b/i.test(String(x.text || x.server || x.name || ''))).map((x) => x.url);
  const seen = {};
  const links = raw.map((x, i) => {
    const server = String(x.text || x.server || x.name || `Server ${i + 1}`).trim();
    const k = serverKey(server);
    const nth = seen[k] = (seen[k] || 0) + 1;
    const found = (JSON.stringify(Object.fromEntries(Object.entries(x).filter(([key]) => key !== 'url'))).match(QRE) || [])[1];
    return { label: server, server, quality: found ? found.toLowerCase().replace('4k', '2160p') : '', nth, size: x.size || x.fileSize || '', url: x.url };
  });
  console.log('SinhalaSub links:', links.map((l) => `${l.server}/${l.quality || '#' + l.nth}`).join(', '));
  if (links.some((l) => !l.quality)) for (const l of links) if (!l.quality) l.quality = ['480p', '720p', '1080p'][l.nth - 1] || `Option ${l.nth}`;
  // quality -> links of that quality, best server first
  const groups = {};
  for (const l of links) (groups[l.quality] ||= []).push(l);
  const qualities = Object.keys(groups).sort((a, b) => (QUALITY_ORDER.indexOf(a) + 1 || 99) - (QUALITY_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const maxMbQ = Number(process.env.MAX_MOVIE_MB || 1900);
  const byQuality = qualities.map((q) => ({ quality: q, size: (groups[q].find((l) => l.size) || {}).size || '', tooBig: groups[q].every((l) => sizeToMb(l.size) > maxMbQ), links: groups[q].map((l, i) => [l, i]).sort((a, b) => serverRank(a[0].server) - serverRank(b[0].server) || a[1] - b[1]).map((x) => x[0]) }));
  // every video link, best server first (DLServer-01 -> DLServer-02 -> Telegram -> FilesPayout -> Pixeldrain), site order inside a server
  // Auto mode must NOT start with the 2.3 GB 1080p file (WhatsApp's limit is 2 GB and small hosts run out of RAM, which ends in
  // \"Waiting for this message\"). So: preferred quality first (SINHALASUB_QUALITY, default 720p), then smaller ones, then bigger ones;
  // inside one quality DLServer-01 -> DLServer-02 -> Telegram -> FilesPayout -> Pixeldrain. Files over MAX_MOVIE_MB are skipped.
  const wanted = String(process.env.SINHALASUB_QUALITY || '720p').toLowerCase();
  const wi = QUALITY_ORDER.indexOf(wanted) < 0 ? QUALITY_ORDER.indexOf('720p') : QUALITY_ORDER.indexOf(wanted);
  const qRank = (q) => { const i = QUALITY_ORDER.indexOf(q); if (i < 0) return 99; return i === wi ? 0 : i < wi ? 1 + (wi - i) : 10 + (i - wi); };
  const maxMb = Number(process.env.MAX_MOVIE_MB || 1900);
  const fits = (l) => { const mb = sizeToMb(l.size); return !mb || mb <= maxMb; };
  const byPref = (a, b) => qRank(a[0].quality) - qRank(b[0].quality) || serverRank(a[0].server) - serverRank(b[0].server) || a[1] - b[1];
  let ordered = links.map((l, i) => [l, i]).sort(byPref).map((x) => x[0]);
  if (ordered.some(fits)) ordered = ordered.filter(fits);
  return { title: r.title, synopsis: r.synopsis, posterImage: r.poster, page: r.page, links, ordered, subtitles, byQuality };
}
export async function ssDirect(url) {
  const d = await request('/sinhalasub/download', { url });
  const r = d.result?.result || d.result || {};
  if (!r.found || !r.downloadUrl) throw new Error('This download link did not resolve.');
  await probe(r.downloadUrl);
  return { url: r.downloadUrl, fileName: r.fileName || '' };
}

// Asks the file server for the first byte only. A dead link, an HTML error page or a login page is rejected here,
// so the bot moves on to the next server instead of sending a broken file.
async function probe(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', referer: SS_REFERER, range: 'bytes=0-0' }, signal: AbortSignal.timeout(20000) });
  try { await res.body?.cancel(); } catch {}
  if (res.status !== 200 && res.status !== 206) throw new Error(`File server answered HTTP ${res.status}.`);
  if (/text\/html/i.test(res.headers.get('content-type') || '')) throw new Error('File server returned a web page, not a video.');
}
