// Sri Lanka news + weather from the PASIYA API (same PASIYA_API_URL / PASIYA_API_KEY as SinhalaSub and AI).
const BASE = String(process.env.PASIYA_API_URL || 'https://pasiyaofc.vercel.app/api').replace(/\/+$/, '');
const key = () => String(process.env.PASIYA_API_KEY || '').trim();

async function api(path, params = {}) {
  const apikey = key();
  if (!apikey) throw new Error('Set PASIYA_API_KEY in your hosting environment.');
  const url = new URL(`${BASE}${path}`);
  for (const [k, v] of Object.entries({ ...params, apikey })) url.searchParams.set(k, String(v));
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(45000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false || data.error) throw new Error(data.message || data.error || `PASIYA API error (${res.status})`);
  return data.result || {};
}

export const NEWS_SOURCES = {
  hiru: { path: '/news/hiru', title: 'HIRU NEWS', icon: '🔴' },
  derana: { path: '/news/adaderana', title: 'ADA DERANA NEWS', icon: '🟠' },
  itn: { path: '/news/itnnews', title: 'ITN NEWS', icon: '🔵' },
  siyatha: { path: '/news/siyatha', title: 'SIYATHA NEWS', icon: '🟢' }
};

const clean = (t) => String(t || '').replace(/\s+/g, ' ').replace(/\s*The post .*? appeared first.*$/i, '').replace(/\s*Most visited website in Sri Lanka\.?/i, '').replace(/[*_~]/g, '').trim();
const clip = (t, n) => (t.length > n ? `${t.slice(0, n).trim()}…` : t);
const when = (iso) => {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleString('en-GB', { timeZone: 'Asia/Colombo', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true });
};

export async function getNews(id, limit = 10) {
  const src = NEWS_SOURCES[id];
  const r = await api(src.path, { limit });
  const list = (r.articles || []).slice(0, limit);
  if (!list.length) throw new Error('No news found right now. Try again later.');
  const items = list.map((a, i) => {
    const title = clean(a.title);
    let sum = clean(a.summary);
    if (!sum || sum === title || sum.startsWith(title.replace(/…$|\.\.\.$/, '').slice(0, 40)) && sum.length < title.length + 5) sum = '';
    return [`*${i + 1}. ${title}*`, sum ? clip(sum, 170) : '', [when(a.publishedAt) && `🕒 ${when(a.publishedAt)}`, a.link && `🔗 ${a.link}`].filter(Boolean).join('\n')].filter(Boolean).join('\n');
  });
  return `${src.icon} *${src.title}*\n\n${items.join('\n\n')}`;
}

const wind = (d) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(Number(d || 0) / 45) % 8];
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' });
const hm = (iso) => String(iso || '').split('T')[1] || '';

export async function getWeather(city = 'Colombo', country = 'LK', days = 3) {
  const r = await api('/weather', { city, days, country });
  const l = r.location || {}, c = r.current || {};
  const head = `🌦️ *WEATHER - ${l.name || city}*\n📍 ${[l.region, l.country].filter(Boolean).join(', ')}`;
  const now = `\n\n*Now* ${c.condition?.icon || ''} ${c.condition?.text || ''}\n🌡️ ${c.temperatureC}°C (feels ${c.feelsLikeC}°C)\n💧 Humidity ${c.humidity}%\n💨 Wind ${c.windKmh} km/h ${wind(c.windDirection)}\n☁️ Cloud ${c.cloudCover}%   🌧️ Rain ${c.rainMm} mm\n🧭 Pressure ${c.pressureHpa} hPa`;
  const fc = (r.forecast || []).map((f) => `*${day(f.date)}* ${f.condition?.icon || ''} ${f.condition?.text || ''}\n🌡️ ${f.minC}° - ${f.maxC}°C   🌧️ ${f.rainMm} mm (${f.rainChance}%)\n🌅 ${hm(f.sunrise)}   🌇 ${hm(f.sunset)}`).join('\n\n');
  return `${head}${now}${fc ? `\n\n📅 *FORECAST*\n\n${fc}` : ''}`;
}

export async function getSlWeather() {
  const r = await api('/weather/sri-lanka');
  const rows = (r.cities || []).map((c) => `${c.condition?.icon || ''} *${c.city}* - ${c.temperatureC}°C, ${c.condition?.text || ''}, 💧${c.humidity}%${c.rainMm ? `, 🌧️${c.rainMm}mm` : ''}`);
  if (!rows.length) throw new Error('No weather data right now. Try again later.');
  return `🇱🇰 *SRI LANKA WEATHER*\n\n${rows.join('\n')}`;
}
