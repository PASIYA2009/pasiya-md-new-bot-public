function stripHtml(s) {
  return String(s || '').replace(/<[^>]*>/g, '').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#x27;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').trim();
}

function realUrl(href) {
  let h = href.replace(/&amp;/g, '&');
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h);
    const target = u.searchParams.get('uddg');
    if (target) return decodeURIComponent(target);
    return /^https?:$/.test(u.protocol) && !/duckduckgo\.com$/.test(u.hostname) ? h : null;
  } catch { return null; }
}

async function duckSearch(q) {
  const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36', 'accept-language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Search HTTP ${res.status}`);
  return parseResults(await res.text());
}

// DuckDuckGo often blocks datacenter IPs (Railway) and returns an empty page. Wikipedia never does.
async function wikiSearch(q) {
  const res = await fetch(`https://en.wikipedia.org/w/api.php?action=opensearch&limit=6&format=json&search=${encodeURIComponent(q)}`, {
    headers: { 'user-agent': 'PASIYA-MD/1.2 (WhatsApp bot)' },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Search HTTP ${res.status}`);
  const [, titles = [], , urls = []] = await res.json();
  return titles.map((title, i) => ({ title, url: urls[i] })).filter(r => r.title && r.url);
}

export async function webSearch(query) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Use *.search <query>*');
  try { const r = await duckSearch(q); if (r.length) return r; } catch (e) { console.log('⚠️ DuckDuckGo search failed:', e?.message || e); }
  return wikiSearch(q);
}

export function parseResults(html) {
  const results = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) && results.length < 6) {
    const tag = m[0];
    const href = tag.match(/href="([^"]+)"/i)?.[1];
    if (!href) continue;
    const url = realUrl(href);
    const title = stripHtml(m[1]);
    if (url && title) results.push({ title, url });
  }
  return results;
}
