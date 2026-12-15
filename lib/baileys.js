// The ONLY file that imports the WhatsApp library: baileys 7.1.0 (npm package "baileys", LID + JID aware).
// v19: moved from the @itsliaaa/baileys fork to vanilla Baileys 7.0.0. Both id kinds work:
//   - JID  <number>@s.whatsapp.net      - LID  <id>@lid
//   - incoming keys carry the other form in remoteJidAlt / participantAlt (lib/jid.js learns the pairs),
//   - sock.signalRepository.lidMapping.getPNForLID / getLIDForPN and the 'lid-mapping.update' event are used too.
// Vanilla has no one-message "buttons" shortcut in sendMessage, so buttons go through the native-flow sender in lib/buttons.js (IS_FORK=false).
import { readFileSync } from 'fs';
import { join } from 'path';
import './media-tools.js';   // makes ffmpeg / ffprobe visible to the library BEFORE it loads
// v41: library = baileys 7.1.0 (npm package "baileys"). WA_LIB=<package> env can still override it if another baileys build is installed.
const LIB = String(process.env.WA_LIB || 'baileys').trim();
let ns;
try { ns = await import(LIB); }
catch (e) { throw new Error(`${LIB} failed to load (${e?.message || e}). Run: npm install`); }
console.log(`📚 WhatsApp library: ${LIB}`);

const d = ns.default;
const pick = (k) => ns[k] ?? (d && typeof d === 'object' ? d[k] : undefined);

export const makeWASocket = typeof d === 'function' ? d : (pick('makeWASocket') ?? d?.default);
export const Browsers = pick('Browsers');
export const DisconnectReason = pick('DisconnectReason');
export const fetchLatestBaileysVersion = pick('fetchLatestBaileysVersion');
export const fetchLatestWaWebVersion = pick('fetchLatestWaWebVersion');   // reads the CURRENT WhatsApp Web version from web.whatsapp.com (the Baileys repo file can be months old)
export const makeCacheableSignalKeyStore = pick('makeCacheableSignalKeyStore');
export const BufferJSON = pick('BufferJSON');
export const initAuthCreds = pick('initAuthCreds');
export const proto = pick('proto');
export const downloadContentFromMessage = pick('downloadContentFromMessage');
export const generateWAMessageFromContent = pick('generateWAMessageFromContent');
export const prepareWAMessageMedia = pick('prepareWAMessageMedia');
export const downloadMediaMessage = pick('downloadMediaMessage');
export const jidDecode = pick('jidDecode');
export const encodeNewsletterMessage = pick('encodeNewsletterMessage');
export const jidNormalizedUser = pick('jidNormalizedUser');
export const isPnUser = pick('isPnUser') ?? ((j) => String(j || '').endsWith('@s.whatsapp.net'));
export const isLidUser = pick('isLidUser') ?? ((j) => String(j || '').endsWith('@lid'));

if (typeof makeWASocket !== 'function') {
  throw new Error(`${LIB} did not load correctly (makeWASocket missing). Run: npm install`);
}

let ver = '';
try { ver = JSON.parse(readFileSync(join(process.cwd(), 'node_modules', LIB, 'package.json'), 'utf8')).version || ''; } catch {}
export const LIB_NAME = ver ? `${LIB}@${ver}` : LIB;   // library + version: a version change also clears the old saved sessions
console.log(`📚 version: ${LIB_NAME}`);
export const IS_FORK = false;   // vanilla Baileys: buttons are built by lib/buttons.js (native flow via relayMessage)
export const IS_RYUHAN = false;

// Warn (once) about helpers this library build does not export, so a problem is visible in the log instead of failing later.
for (const k of ['fetchLatestBaileysVersion', 'makeCacheableSignalKeyStore', 'BufferJSON', 'initAuthCreds', 'proto', 'downloadContentFromMessage', 'generateWAMessageFromContent', 'prepareWAMessageMedia', 'downloadMediaMessage', 'DisconnectReason', 'Browsers']) {
  if (!pick(k)) console.warn(`⚠️ ${LIB} does not export "${k}" (some features that need it may not work).`);
}

// ── Real Android platform ──
// WhatsApp decides the device type from DeviceProps.platformType in the link request. If the library ignores our browser setting and
// hard-codes CHROME / DESKTOP, the phone shows "Chrome (Ubuntu)". This makes those enum values point at ANDROID_PHONE, so the registration
// that is sent at the start of the connection says Android whatever the library does. (Pair-code requests switch it off for that one call.)
const PT = proto?.DeviceProps?.PlatformType;
const SAVED_PT = PT ? { CHROME: PT.CHROME, DESKTOP: PT.DESKTOP, UNKNOWN: PT.UNKNOWN } : null;
export function forceAndroidPlatform(on) {
  if (process.env.ANDROID_FORCE !== '1') return false;   // only needed when a library ignores the browser setting
  if (!PT || !SAVED_PT || PT.ANDROID_PHONE === undefined) return false;
  try {
    for (const k of Object.keys(SAVED_PT)) PT[k] = on ? PT.ANDROID_PHONE : SAVED_PT[k];
    return true;
  } catch { return false; }   // frozen enum
}

// One-time look at how the library uses the browser / platform (printed in the log, helps when "Android" is still not shown).
if (process.env.DEBUG_LIB === '1') try {
  const { readdirSync, statSync } = await import('fs');
  const root = join(process.cwd(), 'node_modules', LIB);
  const hits = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4 || hits.length >= 14) return;
    for (const n of readdirSync(dir)) {
      if (n === 'node_modules' || n.endsWith('.map') || n.endsWith('.d.ts')) continue;
      const f = join(dir, n); const st = statSync(f);
      if (st.isDirectory()) walk(f, depth + 1);
      else if (/\.(js|mjs|cjs)$/.test(n) && st.size < 400000) {
        readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (hits.length < 14 && /platformType|companion_platform|getPlatform/.test(l) && !/^\s*(\/\/|\*)/.test(l)) hits.push(`${f.slice(root.length + 1)}:${i + 1}: ${l.trim().slice(0, 140)}`); });
      }
    }
  };
  walk(root);
  if (hits.length) console.log(`🔎 ${LIB} platform code:\n  ${hits.join('\n  ')}`);
} catch {}
