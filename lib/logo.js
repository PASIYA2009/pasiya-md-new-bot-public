// AI logo maker through the Supun API (https://supunofc.site).
//
//   GET {base}/api/ai/logo-gen?text=<brand text>&keywords=<style/theme>&prompt=<description>&apikey=<key>
//   -> { result: { assets: [{ designName, imageUrl, imageRetinaUrl, isFree, ... }] } }
//
// Env: SUPUN_API_KEY (same key as the other Supun commands), SUPUN_API_BASE (optional)
const base = () => String(process.env.SUPUN_API_BASE || 'https://supunofc.site').replace(/\/+$/, '');
const apiKey = () => String(process.env.SUPUN_API_KEY || '').trim();

// input: "Supun ofc"   or   "Supun ofc | anime"   or   "Supun ofc | anime | soft colors, bright"
export function parseLogoInput(input) {
  const [text, keywords, prompt] = String(input || '').split('|').map((s) => s.trim());
  return { text: text || '', keywords: keywords || 'logo', prompt: prompt || '' };
}

// -> [{ name, image }]
export async function makeLogos({ text, keywords = 'logo', prompt = '' }, limit = 3) {
  const key = apiKey();
  if (!key) throw new Error('SUPUN_API_KEY is not set. Add it to your environment variables.');
  const qs = new URLSearchParams({ text, keywords, prompt: prompt || `${keywords} logo for ${text}`, apikey: key });
  const res = await fetch(`${base()}/api/ai/logo-gen?${qs}`, { signal: AbortSignal.timeout(90000), headers: { Accept: 'application/json' } });
  const body = await res.text();
  let data;
  try { data = JSON.parse(body); } catch { throw new Error(`Supun API returned a non-JSON answer (HTTP ${res.status}).`); }
  if (!res.ok || data?.success === false) throw new Error(`Supun API: ${data?.message || data?.error || `HTTP ${res.status}`}`);
  const assets = (data?.result?.assets || []).filter((a) => /^https?:\/\//i.test(a?.imageRetinaUrl || a?.imageUrl || ''));
  if (!assets.length) throw new Error('No logos were generated. Try different text or keywords.');
  return assets.slice(0, limit).map((a) => ({ name: a.designName || 'Logo', image: a.imageRetinaUrl || a.imageUrl }));
}
