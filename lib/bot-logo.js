// The bot logo of EVERY linked number (each one has its own). '' or a local path = the default picture.
// A new logo is uploaded to Pone.rs and only the link is saved in that number's settings.
import { readFileSync } from 'fs';
import { getSettings, updateSettings } from './settings.js';
import { currentSessionId } from './session-context.js';
import { fetchToFile, cleanupMedia } from './media.js';
import { uploadToPone } from './pone.js';

export const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const RETRY_MS = 5 * 60e3;

let fallback = null;
try { fallback = readFileSync(new URL('../media/pasiya-md.jpg', import.meta.url)); } catch {}

const cache = new Map();   // session id -> { url, image, failedAt }
const savedUrl = () => { const u = getSettings().botLogo; return /^https?:\/\//i.test(u || '') ? u : ''; };

export const defaultBotImage = () => fallback;
export function getBotImage() {
  const hit = cache.get(currentSessionId());
  return hit?.image && hit.url === savedUrl() ? hit.image : fallback;
}

// Downloads this number's logo if it is not in memory yet (cheap when it is).
export async function loadBotImage() {
  const sid = currentSessionId();
  const url = savedUrl();
  const hit = cache.get(sid);
  if (!url) { cache.delete(sid); return; }
  if (hit?.url === url && (hit.image || Date.now() - hit.failedAt < RETRY_MS)) return;
  try {
    const got = await fetchToFile(url, { extension: '.jpg', maxBytes: MAX_LOGO_BYTES, timeoutMs: 20000 });
    try { cache.set(sid, { url, image: readFileSync(got.file) }); } finally { cleanupMedia(got.file); }
  } catch (e) {
    cache.set(sid, { url, image: null, failedAt: Date.now() });
    console.log(`⚠️ [${sid}] saved bot logo could not be loaded, using default: ${e?.message || e}`);
  }
}

// Any picture -> small JPEG -> Pone.rs (saves nothing).
export async function uploadBotLogo(input, sid) {
  const sharp = (await import('sharp')).default;
  sharp.cache(false); sharp.concurrency(1);
  let jpeg;
  try {
    jpeg = await sharp(input, { failOn: 'none' }).rotate().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
  } catch { throw new Error('That is not a picture the bot can read. Send a jpg or png.'); }
  return { jpeg, url: await uploadToPone(jpeg, `logo-${sid}.jpg`, 'image/jpeg') };
}
export async function setBotLogo(input) {
  const { jpeg, url } = await uploadBotLogo(input, currentSessionId());
  updateSettings({ botLogo: url });
  cache.set(currentSessionId(), { url, image: jpeg });
  return url;
}

export function resetBotLogo() {
  updateSettings({ botLogo: '' });
  cache.delete(currentSessionId());
}
