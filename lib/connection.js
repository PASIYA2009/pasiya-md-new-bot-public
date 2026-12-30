import { readFileSync } from 'fs';
import { randomUUID, randomBytes } from 'crypto';
import pino from 'pino';
import {
  makeWASocket, Browsers, DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion, makeCacheableSignalKeyStore, LIB_NAME, forceAndroidPlatform
} from './baileys.js';
import { config } from '../config.js';
import { greyFooter } from './grey-footer.js';
import { botStats } from './stats.js';
import { handleMessage, handleGroupParticipantsUpdate, handleMessageUpdates, wrapSock } from './handler.js';
import { startNewYearScheduler } from './newyear.js';
import { startNewYear3Scheduler } from './newyear3.js';
import { startStatusScheduler } from './status-scheduler.js';
import { useFirebaseAuthState } from './auth-firebase.js';
import { runInSession } from './session-context.js';

// Newer Baileys (7.1.1+) already rotates the pairing secret on companion_reg_refresh by itself; 7.1.0 does not.
const LIB_HANDLES_REG_REFRESH = (() => {
  try { return readFileSync(`${process.cwd()}/node_modules/${process.env.WA_LIB || 'baileys'}/lib/Socket/socket.js`, 'utf8').includes('companion_reg_refresh'); }
  catch { return false; }
})();
import { loadSettings, getSettings } from './settings.js';
import { loadBotImage, getBotImage } from './bot-logo.js';
import { registerCallSocket } from './auto-call.js';
import { loadStickers } from './premium-sticker.js';
import { readStore } from './store.js';
import { fbGet, fbSet, fbDelete, fbAcquireLease, fbRenewLease, fbReleaseLease, encKey, decKey } from './firebase.js';
import { removeWebPassword } from './user-auth.js';
import { cacheMessage, getCachedMessage } from './msg-cache.js';
import { initChannelTools } from './channel-tools.js';
import { watchContacts } from './status-post.js';
import { followChannel } from './channels.js';
import { learnFromMessage, learnFromSock, learnPair } from './jid.js';
import { revokedId } from './antidelete.js';
import { isViewOnceMessage } from './whatsapp-media.js';

// What arrived in the last 5 minutes (per number). Printed as one line so "nothing happens" can be told apart from "nothing arrives".
const evCount = new Map();
const bump = (id, k) => { const c = evCount.get(id) || { upsert: 0, status: 0, revoke: 0, viewonce: 0, noContent: 0, rawStatus: 0 }; c[k]++; evCount.set(id, c); };
setInterval(() => { for (const [id, c] of evCount) { if (c.status || c.rawStatus || c.revoke || c.noContent) console.log(`📊 [${id}] last 5 min: messages=${c.upsert} status=${c.status} deleted=${c.revoke} view-once=${c.viewonce} undecryptable=${c.noContent} | raw status packets from WhatsApp=${c.rawStatus}`); evCount.set(id, { upsert: 0, status: 0, revoke: 0, viewonce: 0, noContent: 0, rawStatus: 0 }); } }, 5 * 60 * 1000).unref?.();

// How this bot appears in WhatsApp > Linked devices.
// The pair code carries the text "<browser[1]> (<browser[0]>)" and the phone shows exactly that, with the Android icon when it says "Android".
//   v42: DEFAULT = real Android (BROWSER_PROFILE=android_real). macOS / Chrome etc. are still available via BROWSER_PROFILE.
//   BROWSER_PROFILE=android | android_real | android_lib ->  Android (opt-in)
//   BROWSER_PROFILE=chrome | windows | ubuntu | mac | macos  ->  the normal desktop names
//   BROWSER_PROFILE=android_phone | ios  ->  EXPERIMENTAL real platform ids, some phones refuse the code ("Couldn't link device")
// NOTE: the name is sent when the number is LINKED. To change it later, unlink the bot and pair again.
// v31: sessions whose Android link was refused (new login accepted, then 516/401) are linked as Chrome from then on (until the process restarts).
// v43: the device profile is FIXED in code = real Android. No env variable is needed (BROWSER_PROFILE / QR_BROWSER_PROFILE are ignored).
const FIXED_PROFILE = 'android_lib';   // v44: the library's OWN Browsers.android() (Baileys PR #2201: userAgent ANDROID, no webInfo, ANDROID_PHONE)
const isAndroidBrowser = (b) => Array.isArray(b) && b.some((x) => /android/i.test(String(x)));
const chromeFallback = new Set();
function linkedDeviceProfile(forQr = false, sessionId = '') {
  if (sessionId && chromeFallback.has(sessionId)) { console.log(`🌐 [${sessionId}] Android link was refused by WhatsApp - linking as Chrome instead (set AUTO_CHROME_FALLBACK=0 to disable).`); return Browsers.windows('Chrome'); }
  // v29: QR logins can use their own profile (QR_BROWSER_PROFILE=android_real) - the pair CODE request is refused by phones with a real Android id, the QR is not.
  let want = FIXED_PROFILE;
  // v31: a QR scan with the display-only 'Android' name got "accepted" and then WhatsApp closed the stream with 516 -> 401 (logged out).
  // The QR works with the REAL Android registration (the pair CODE is the one that needs the safe id), so QR logins use android_real
  // unless QR_BROWSER_PROFILE says otherwise.
  const name = String(config.botName || 'PASIYA MD').trim();
  // v30: Baileys 7.0.0-rc14+ ships Browsers.android() (PR #2201, "can receive view-once"). Used as-is when the installed build has it.
  if (want === 'android_lib') {
    // v44: use what the library returns AS-IS (do not rebuild the tuple): the library itself maps it to the ANDROID_PHONE / userAgent ANDROID registration.
    try {
      if (typeof Browsers?.android === 'function') {
        const b = Browsers.android(String(process.env.ANDROID_VERSION || '14'));
        if (isAndroidBrowser(b)) { console.log(`📱 Browsers.android() -> ${JSON.stringify(b)}`); return b; }
        console.log(`📱 Browsers.android() returned ${JSON.stringify(b)} (not Android) - falling back to the manual Android profile.`);
      } else console.log(`📱 ${LIB_NAME} has NO Browsers.android(). Update the library (npm i baileys@latest) - using the manual Android profile for now.`);
    } catch (e) { console.log(`📱 Browsers.android() failed (${e?.message || e}) - using the manual Android profile.`); }
    return [name, 'Android_Phone', '14'];
  }
  if (want === 'android_real') return [name, 'Android_Phone', '14'];   // REAL platform id (see androidPairingGuard below)
  if (want === 'android') return [name, 'Android', '14'];
  // v32: shows in Linked devices as "Android Go (<name>)" - same safe display trick as 'android' (unknown platform id -> link accepted), Android Go edition label.
  // v32 (second try): android_go = the REAL Android registration (same as android_real). The 'Android'/'Android Go' display-only names made
  // the pair code get 400 bad-request and, even when linked, WhatsApp treated the bot as a desktop/web device.
  if (want === 'android_go') return [name, 'Android_Phone', '14'];
  if (want === 'android_phone') return ['Android', 'Android_Phone', '14'];
  if (want === 'android_tablet') return [name, 'Android_Tablet', '14'];
  if (want === 'android_ambiguous') return [name, 'Android_Ambiguous', '14'];
  if (want === 'android_named') return [name, 'Android_Phone', '14'];
  if (want === 'ios') return ['iOS', 'Ios_Phone', '17.5'];
  if (want === 'ubuntu') return Browsers.ubuntu('Chrome');
  if (want === 'mac' || want === 'macos') return Browsers.macOS('Safari');
  return Browsers.windows('Chrome');   // chrome | windows
}

// The registration of the link (done by the library when the socket connects) carries browser[1] as the REAL device platform.
// 'Android_Phone' there = WhatsApp treats the bot as an Android device (this is what makes view-once media arrive with its data).
// The pair CODE request, however, is refused by phones when it carries that id (\"Couldn't link device\"). So for that single request
// browser[1] is switched to 'Android' (unknown id -> accepted, still displayed as \"Android (<name>)\") and switched back right after.
function androidPairingGuard(browser, sock) {
  if (!Array.isArray(browser) || !/^android/i.test(String(browser[1])) || typeof sock?.requestPairingCode !== 'function') return;
  const real = browser[1];
  const name = browser[0];
  // v33: what the pair-code REQUEST carries (the socket registration always stays Android):
  //   chrome (default) = Chrome/Ubuntu   |   same = no change, request carries the same Android_Phone id as the registration   |   android = old 'Android' display trick
  const mode = String(process.env.PAIR_REQUEST_PLATFORM || 'same').trim().toLowerCase();
  if (mode === 'same') { console.log('🔑 pair code request carries the same platform as the registration (PAIR_REQUEST_PLATFORM=same)'); return; }
  const label = mode === 'android' ? `Android (${name})` : 'Chrome (Ubuntu)';   // v32: the pair-code REQUEST goes out as a normal Chrome companion (what WhatsApp accepts); the REGISTRATION of the socket stays Android
  // Some forks (e.g. @ryuhan/baileys) build the pair request their own way and show "Chrome (Ubuntu)". Whatever they do, the text the
  // phone displays ("companion_platform_display") is rewritten here to "Android (<name>)" right before the request leaves.
  if (typeof sock.query === 'function' && !sock.__androidQuery) {
    sock.__androidQuery = true;
    const q = sock.query.bind(sock);
    sock.query = (node, ...rest) => {
      try {
        const kids = Array.isArray(node?.content) ? node.content : [];
        for (const k of kids) {
          if (k?.tag !== 'link_code_companion_reg' || !Array.isArray(k.content)) continue;
          for (const c of k.content) if (c?.tag === 'companion_platform_display') c.content = label;
        }
      } catch {}
      return q(node, ...rest);
    };
  }
  const orig = sock.requestPairingCode.bind(sock);
  // For the pair-code request only: the plain 'Android' id (phones refuse the real Android_Phone id there) and the original enum values.
  sock.requestPairingCode = async (...a) => { if (mode === 'android') browser[1] = 'Android'; else { browser[0] = 'Ubuntu'; browser[1] = 'Chrome'; } forceAndroidPlatform(false); try { return await orig(...a); } finally { browser[0] = name; browser[1] = real; if (isAndroidProfile()) forceAndroidPlatform(true); } };
}

const isAndroidProfile = () => true;
const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'error' });

/*
 * Many WhatsApp numbers, one server.
 *  - MAIN session (SESSION_ID, default "main") = the bot owner's own number. It behaves exactly as before.
 *  - Every other number paired from the web page becomes its own session "u<number>" with its own
 *    saved login (Firebase sessions/u<number>) and its own settings. They are listed in Firebase "registry/"
 *    and started again automatically after every restart / redeploy.
 */
const MAIN = config.sessionId;
const SERVER_ID = String(process.env.SERVER_ID || process.env.RAILWAY_SERVICE_NAME || process.env.HOSTNAME || 'server-1').replace(/[^\w.-]/g, '_');
const SERVER_PRIORITY = Number(process.env.SERVER_PRIORITY || 100);
const DEFAULT_RUN_MAIN_SESSION = !process.env.SERVER_PRIORITY || SERVER_PRIORITY <= 1;
const RUN_MAIN_SESSION = !['false', '0', 'no', 'off'].includes(String(process.env.RUN_MAIN_SESSION ?? DEFAULT_RUN_MAIN_SESSION).toLowerCase());
const PRIMARY_SERVER_ID = String(process.env.PRIMARY_SERVER_ID || 'instabox-01');
const LEASE_TTL_MS = 60000;
const leaseOwner = `${SERVER_ID}:${process.pid}:${randomUUID()}`;
const leasePath = (id) => `sessionLeases/${encKey(id)}`;
const deletedPath = (phone) => `deletedBots/${encKey(phone)}`;
async function isBotDeleted(phone) {
  if (!phone) return false;
  return Boolean(await fbGet(deletedPath(phone)));
}
async function writeRegistry(phone, value) {
  if (!phone || await isBotDeleted(phone)) return false;
  await fbSet(`registry/${encKey(phone)}`, value);
  return true;
}

const maxSessions = () => Math.max(1, Number(getSettings().serverLimits?.[SERVER_ID] || getSettings().maxSessions || process.env.MAX_SESSIONS || 6));
const MAX_PENDING = 3;                                                       // numbers waiting for the pair code to be typed in
const PAIR_WINDOW_MS = 5 * 60 * 1000;

const sessions = new Map();   // id -> S

// Tiny cache WhatsApp retry logic needs (same interface as node-cache).
const retryCounter = (() => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => { m.set(k, v); if (m.size > 1000) m.delete(m.keys().next().value); }, del: (k) => m.delete(k), flushAll: () => m.clear() }; })();

// "Linked" must not rely on creds.registered alone (Baileys does not always set it after a normal pair/QR login).
// creds.account is written by WhatsApp's pair-success message, so it only exists after a REAL link.
const credsLinked = (c) => Boolean(c && (c.registered || c.account));
const isLinked = (S) => Boolean(S.open || credsLinked(S.sock?.authState?.creds));
const note = (S, msg) => { S.events = [...(S.events || []), `${new Date().toISOString().slice(11, 19)} ${msg}`].slice(-14); console.log(`[${S.id}] ${msg}`); };

// Self-heal for a corrupted/stale WhatsApp session of the MAIN bot: when many messages fail to decrypt, wipe the saved sessions once and reconnect.
// (libsignal prints these lines with console.error, not through the logger.)
const DECRYPT_RE = /Failed to decrypt message with any known session|Bad MAC|Over 2000 messages into the future|No matching sessions found/i;
const HEAL_COOLDOWN_MS = 30 * 60 * 1000;
let decryptFails = [];
let healing = false;
const origConsoleError = console.error.bind(console);
console.error = (...args) => {
  origConsoleError(...args);
  try { if (typeof args[0] === 'string' && DECRYPT_RE.test(args[0])) noteDecryptFail(); } catch {}
};
function noteDecryptFail() {
  const now = Date.now();
  decryptFails = decryptFails.filter((t) => now - t < 10 * 60 * 1000);
  decryptFails.push(now);
  const main = sessions.get(MAIN);
  if (decryptFails.length >= 6 && !healing && main?.sock && main.auth) healSessions(main).catch((e) => { healing = false; console.error('❌ Self-heal failed:', e?.message || e); });
}
async function healSessions(S) {
  healing = true;
  const last = Number(await S.auth.meta.get().catch(() => 0)) || 0;
  if (Date.now() - last < HEAL_COOLDOWN_MS) { console.log('ℹ️ Decrypt errors again, but sessions were already reset recently. Not repeating.'); healing = false; return; }
  console.log('🩹 Many messages cannot be decrypted. Resetting saved WhatsApp sessions (login is kept) and reconnecting...');
  await S.auth.meta.set(Date.now());
  await S.auth.clearSessions();
  await flushAuth();
  const old = S.sock;
  try { old?.ev.removeAllListeners(); old?.end?.(undefined); } catch {}
  S.sock = null;
  S.open = false; recount();
  decryptFails = [];
  healing = false;
  scheduleRestart(S, 1000);
}

function newSession(id, phone = '') {
  return {
    id, main: id === MAIN, phone,
    sock: null, auth: null, starting: false, timer: null, expire: null,
    retry: 0, pairReady: false, announced: false, replaced: false, open: false, ownerJid: ''
  };
}

// Count of numbers that are connected to WhatsApp right now (shown on the web page).
function recount() {
  let n = 0;
  for (const S of sessions.values()) if (S.open) n++;
  botStats.online = n;
  botStats.linked = [...sessions.values()].filter((S) => isLinked(S)).length;
  botStats.ownerJid = sessions.get(MAIN)?.ownerJid || '';
}

export const getOpenSockets = () => [...sessions.values()].filter((S) => S.open && S.sock).map((S) => ({ id: S.id, phone: S.phone, sock: S.sock }));
initChannelTools(getOpenSockets);
export function getSocket() { return sessions.get(MAIN)?.sock || null; }
export function getOwnerJid() { return botStats.ownerJid; }

// Apply the account's WhatsApp presence visibility immediately when its settings are saved.
export async function applyPresenceMode(sessionId, mode) {
  const S = sessions.get(String(sessionId));
  if (!S?.sock || !S.open) return false;
  const value = ['hidden', 'everyone', 'owner'].includes(mode) ? mode : 'hidden';
  try { await S.sock.sendPresenceUpdate(value === 'everyone' ? 'available' : 'unavailable'); return true; }
  catch (e) { console.warn(`⚠️ [${S.id}] Could not update online visibility:`, e?.message || e); return false; }
}
// Never flush when we were replaced: our creds/keys are stale and would overwrite the new deploy's session (-> commands stop working).
export async function flushAuth() {
  await Promise.all([...sessions.values()].map(async (S) => { if (S.replaced) return; try { await S.auth?.flush(); } catch {} }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toJid = (num) => (num ? `${num}@s.whatsapp.net` : '');
const idFor = (phone) => `u${phone}`;

// Only ONE restart can be pending per session at any time. (Two sockets with the same session make WhatsApp
// kick one of them with "connection replaced" in an endless loop.)
function scheduleRestart(S, delayMs) {
  if (S.timer || !sessions.has(S.id)) return;
  S.retry++;
  const delay = delayMs ?? Math.min(30000, 2000 * S.retry);
  console.log(`🔁 [${S.id}] Restarting in ${Math.round(delay / 1000)}s (attempt ${S.retry})`);
  S.timer = setTimeout(async () => {
    S.timer = null;
    if (!sessions.has(S.id)) return;
    try { await startSession(S); }
    catch (e) { console.error(`❌ [${S.id}] Restart failed:`, e?.message || e); scheduleRestart(S); }
  }, delay);
}

// Stop and forget a linked number completely (logged out, pair code never used, ...).
async function dropSession(S, { clear = true, releaseLease = true } = {}) {
  sessions.delete(S.id);
  const hadLease = Boolean(S.leaseOwned);
  clearInterval(S.leaseTimer); S.leaseTimer = null;
  if (releaseLease && S.leaseOwned) { try { await fbReleaseLease(leasePath(S.id), leaseOwner); } catch {} S.leaseOwned = false; }
  clearTimeout(S.timer); S.timer = null;
  clearTimeout(S.expire); S.expire = null;
  try { S.sock?.ev.removeAllListeners(); S.sock?.end?.(undefined); } catch {}
  S.sock = null; S.open = false;
  if (clear && hadLease) {
    try { await S.auth?.clear(); } catch {}
    if (!S.main) {
      try { await fbDelete(`data/${encKey(`settings_${S.id}`)}`); } catch {}
      if (S.phone) { try { await fbDelete(`registry/${encKey(S.phone)}`); } catch {} await removeWebPassword(S.phone); }
    }
  }
  recount();
}

const AUTO_CHANNEL = process.env.AUTO_FOLLOW_CHANNEL || 'https://whatsapp.com/channel/0029Vb7lzeIC1FuHLUgc5h3D';
// Follows the official channel once per start for every linked account (retries a few times: right after 'open' the keys may not be ready).
async function autoFollowChannel(S) {
  if (!AUTO_CHANNEL || process.env.AUTO_FOLLOW_CHANNEL === '0' || S.channelFollowed) return;
  const sock = S.sock;
  await sleep(6000);
  for (let i = 0; i < 4; i++) {
    if (sock !== S.sock || !S.open) return;   // dropped: the next 'open' tries again
    try { const c = await followChannel(sock, AUTO_CHANNEL); S.channelFollowed = true; console.log(`📡 [${S.id}] auto-followed channel: ${c.name}`); return; }
    catch (e) { console.log(`⚠️ [${S.id}] channel auto-follow attempt ${i + 1} failed: ${e?.message || e}`); await sleep(5000 * (i + 1)); }
  }
}

async function announce(S) {
  if (!S.ownerJid || S.announced) return;
  S.announced = true; // only once per start, not on every reconnect (reset below when it could not be sent)
  const sock = S.sock;
  // this number's own name and logo
  const { name, img } = await runInSession({ id: S.id, ownerJid: () => S.ownerJid }, async () => {
    await loadBotImage();
    return { name: getSettings().botName, img: getBotImage() };
  });
  const caption = `╭━━━〔 🌟 ${name} 〕━━━╮\n┃ 🟢 ${name} WhatsApp Bot\n┃ connected ✅\n┃ Send *.menu* to start\n╰━━━━━━━━━━━━━━━━━━━━╯`;
  const targets = [...new Set([S.ownerJid, sock?.user?.lid ? `${String(sock.user.lid).split(':')[0].split('@')[0]}@lid` : ''].filter(Boolean))];
  await sleep(3500);   // right after 'open' the encryption keys are not always ready yet, an immediate send is silently lost
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (sock !== S.sock || !S.open) break;   // connection dropped meanwhile: the next 'open' announces again
    for (const to of targets) {
      try {
        await sock.sendMessage(to, img ? { image: img, caption } : { text: caption });
        console.log(`📣 [${S.id}] Connected message sent.`);
        return;
      } catch (e) { last = e; }
    }
    await sleep(3000 * (attempt + 1));
  }
  S.announced = false;
  console.log(`⚠️ [${S.id}] Connected message failed: ${last?.message || last || 'connection closed'}`);
}

// The WhatsApp Web version sent when connecting / linking. WhatsApp refuses or degrades clients with an old version
// (pair code "incorrect", no status packets), and Baileys' own version file can be months old.
//   1) WA_VERSION=2.3000.1044015310 (env) wins  2) the live version from web.whatsapp.com  3) the Baileys repo file (old behaviour)
// Cached for 30 minutes; printed once when it changes.
let waVer = { at: 0, ttl: 0, v: null };
// Last known good web.whatsapp.com version. Used only when BOTH live lookups fail (still far better than Baileys' bundled
// 2.3000.1035194821, which WhatsApp rejects: pair code / QR then end with "Couldn't link device").
const FALLBACK_WA_VERSION = [2, 3000, 1044015310];
const cmpVer = (x, y) => { for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
async function currentWaVersion() {
  if (waVer.v && Date.now() - waVer.at < waVer.ttl) return waVer.v;
  let v = null, src = '', ttl = 10 * 60 * 1000;
  const env = String(process.env.WA_VERSION || '').match(/\d+/g);
  if (env && env.length === 3) { v = env.map(Number); src = 'WA_VERSION env'; }
  // v30: the live web.whatsapp.com version is ON again (WA_LIVE=0 turns it off). Baileys' own version file / bundled default is stale
  // (Baileys issue #2679) and WhatsApp's servers reject it.
  // Own lookup first (does not depend on the Baileys build exporting fetchLatestWaWebVersion): web.whatsapp.com/sw.js carries "client_revision".
  if (!v && process.env.WA_LIVE !== '0') {
    for (let i = 0; i < 3 && !v; i++) {
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
        const txt = await (await fetch('https://web.whatsapp.com/sw.js', { signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'sec-fetch-mode': 'navigate' } })).text();
        clearTimeout(t);
        const m = txt.match(/"client_revision"\s*:\s*(\d+)/) || txt.match(/client_revision\\?"?\s*[:=]\s*(\d+)/);
        if (m) { v = [2, 3000, Number(m[1])]; src = 'web.whatsapp.com sw.js'; }
      } catch {}
      if (!v) await sleep(800);
    }
  }
  if (!v && process.env.WA_LIVE !== '0' && typeof fetchLatestWaWebVersion === 'function') {
    for (let i = 0; i < 3 && !v; i++) {
      try { const r = await fetchLatestWaWebVersion(); if (r?.isLatest && Array.isArray(r.version) && r.version.length === 3) { v = r.version.map(Number); src = 'web.whatsapp.com'; } }
      catch {}
      if (!v) await sleep(800);
    }
  }
  if (!v) {
    let repo = null;
    try { const r = await fetchLatestBaileysVersion(); if (Array.isArray(r?.version)) repo = r.version.map(Number); } catch {}
    v = repo && cmpVer(repo, FALLBACK_WA_VERSION) > 0 ? repo : FALLBACK_WA_VERSION.slice();
    src = repo && cmpVer(repo, FALLBACK_WA_VERSION) > 0 ? 'Baileys repo file (live lookup failed)' : 'built-in fallback (live lookup failed)';
    ttl = 60 * 1000;   // retry the live lookup soon
  }
  if (v?.join('.') !== waVer.v?.join('.')) console.log(`🌐 WhatsApp Web version ${v.join('.')} (${src})`);
  waVer = { at: Date.now(), ttl, v };
  return v;
}

export async function startSession(S) {
  if (S.starting || S.sock) return S.sock;
  if (S.replaced || !sessions.has(S.id)) return null;
  if (!S.main && S.phone && await isBotDeleted(S.phone)) {
    await dropSession(S, { clear: true, releaseLease: true });
    return null;
  }
  S.starting = true;
  try {
    if (!S.leaseOwned) {
      const acquired = await fbAcquireLease(leasePath(S.id), leaseOwner, LEASE_TTL_MS);
      if (!acquired) { S.leaseHeld = true; sessions.delete(S.id); recount(); note(S, 'session is owned by another live server; waiting for failover'); return null; }
      S.leaseOwned = true; S.leaseHeld = false;
      if (!S.main && S.phone && await isBotDeleted(S.phone)) {
        await dropSession(S, { clear: true, releaseLease: true });
        return null;
      }
      // Record the server that actually acquired the exclusive lease. This makes failover
      // assignments self-healing after an offline server is taken over.
      if (!S.main && S.phone) writeRegistry(S.phone, { id: S.id, serverId: SERVER_ID, main: false, at: Date.now() }).catch(() => {});
      S.leaseTimer = setInterval(async () => {
        try {
          if (!S.main && S.phone && await isBotDeleted(S.phone)) {
            await dropSession(S, { clear: true, releaseLease: true });
            return;
          }
          const ok = await fbRenewLease(leasePath(S.id), leaseOwner, LEASE_TTL_MS);
          if (ok) return;
          console.error(`🔒 [${S.id}] Session lease was taken by another server. Stopping this socket to prevent duplicate WhatsApp connections.`);
          S.replaced = true; clearTimeout(S.timer); S.timer = null;
          clearInterval(S.leaseTimer); S.leaseTimer = null;
          try { S.sock?.ev.removeAllListeners(); S.sock?.end?.(undefined); } catch {}
          S.sock = null; S.open = false; sessions.delete(S.id); S.leaseOwned = false; recount();
        } catch (e) { console.error(`⚠️ [${S.id}] Lease renewal failed; will retry:`, e?.message || e); }
      }, 15000);
      S.leaseTimer.unref?.();
    }
    S.auth = await useFirebaseAuthState(S.id);
    // RESET_SESSIONS=1 (env): forget the saved Signal sessions once per start (login is kept). Use it when the phone shows
    // "Waiting for this message" / the bot cannot decrypt messages, then REMOVE the variable again.
    if (String(process.env.RESET_SESSIONS) === '1' && !globalThis.__sessionsReset?.has(S.id)) {
      (globalThis.__sessionsReset ||= new Set()).add(S.id);
      try { await S.auth.clearSessions(); console.log(`🩹 [${S.id}] RESET_SESSIONS=1: saved WhatsApp sessions cleared (login kept).`); }
      catch (e) { console.error(`⚠️ [${S.id}] RESET_SESSIONS failed:`, e?.message || e); }
    }
    // The saved Signal sessions of one WhatsApp library are NOT readable by the other (the fork is LID based, vanilla 6.x is not).
    // Switching library (e.g. WA_LIB=fork <-> default) with the old sessions = replies that stay "Waiting for this message" on and off.
    // So when the library changed since the last start, the saved sessions are cleared once automatically (login is kept).
    try {
      const last = await S.auth.libMeta?.get?.();
      if (last && last !== LIB_NAME) {
        console.log(`🩹 [${S.id}] WhatsApp library changed (${last} -> ${LIB_NAME}): clearing saved Signal sessions once (login kept).`);
        await S.auth.clearSessions();
      }
      if (last !== LIB_NAME) await S.auth.libMeta?.set?.(LIB_NAME);
    } catch (e) { console.error(`⚠️ [${S.id}] library check failed:`, e?.message || e); }
    if (S.replaced || !sessions.has(S.id)) return null;
    if (!sessions.has(S.id)) return null;           // dropped while Firebase was loading
    if (!S.main && !S.settingsLoaded) { try { await loadSettings(S.id); await loadStickers(S.id); S.settingsLoaded = true; } catch {} }   // main settings are loaded once in index.js
    const { state, saveCreds } = S.auth;
    const savedSettings = S.main ? getSettings() : readStore(`settings_${S.id}`, {});
    const onlineVisibility = ['hidden', 'everyone', 'owner'].includes(savedSettings.onlineVisibility) ? savedSettings.onlineVisibility : 'hidden';
    // A previous pair-code request leaves creds.me/pairingCode behind. With them WhatsApp is asked to LOG IN (not register) and refuses, so no QR/code ever works again.
    { const c0 = state.creds; if (c0 && !credsLinked(c0) && (c0.me || c0.pairingCode)) { delete c0.me; delete c0.pairingCode; note(S, 'removed stale pairing data'); } }
    let version;
    try { version = await currentWaVersion(); S.waVersion = version?.join('.'); } catch (e) { console.log(`⚠️ [${S.id}] Could not fetch the latest WhatsApp version (${e?.message || e}). Using the library default.`); }

    S.pairReady = false;
    // v44: WhatsApp rejects the Android companion profile in the pair-CODE step (400 / 516 / 401), QR accepts it.
    // So: the first pair-CODE link uses a normal desktop profile (macOS Safari, the one that always paired), and as soon as the number is
    // linked every reconnect uses Browsers.android() (a session paired as web starts behaving as Android after reconnecting, no re-pair).
    // QR logins use Android straight away. PAIR_CODE_PROFILE=chrome | android can change the first step (optional).
    const pairCodeLogin = !S.wantQr && !S.qrMode && !credsLinked(state.creds);
    const pcp = String(process.env.PAIR_CODE_PROFILE || '').toLowerCase();
    const browser = !pairCodeLogin ? linkedDeviceProfile(!!S.wantQr, S.id)
      : pcp === 'android' ? linkedDeviceProfile(false, S.id)
      : pcp === 'chrome' ? Browsers.windows('Chrome')
      : Browsers.macOS('Safari');
    if (pairCodeLogin && !isAndroidBrowser(browser)) console.log(`🔑 [${S.id}] pair-code step uses ${JSON.stringify(browser)}; after the link is done the bot reconnects as Android automatically.`);
    if (isAndroidProfile() && process.env.ANDROID_FORCE === '1') note(S, `android platform forced: ${forceAndroidPlatform(true)}`);
    note(S, `linked-device profile ${JSON.stringify(browser)} (fixed: ${FIXED_PROFILE})`);
    const sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
      ...(version ? { version } : {}),
      logger,
      browser,
      markOnlineOnConnect: onlineVisibility === 'everyone', // hidden by default; owner-only presence is sent only in the owner's chat
      keepAliveIntervalMs: 25000,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      syncFullHistory: false,
      shouldIgnoreJid: () => false,   // never drop status@broadcast (some forks ignore it by default -> no status seen / react)
      msgRetryCounterCache: retryCounter,
      // WhatsApp asks for a message again when the phone could not decrypt it: we must be able to hand it back.
      getMessage: async (key) => getCachedMessage(key?.id)
    });
    // every message of this socket: the "powered by" line goes out grey
    const send = sock.sendMessage.bind(sock);
    sock.sendMessage = (jid, content, opts) => send(jid, greyFooter(content), opts);
    androidPairingGuard(browser, sock);
    S.sock = sock; S.sockAt = Date.now(); S.pairRequested = false; S.qrCount = 0;
    sock.ev.on('creds.update', saveCreds);
    learnFromSock(sock);         // LID <-> phone number mapping (owner / admin checks work with both)
    watchContacts(sock, S.id);   // learns who can see the bot's status posts
    const ctx = { id: S.id, ownerJid: () => S.ownerJid };

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr, isNewLogin }) => {
      if (sock !== S.sock) return; // event from an old socket
      if (connection) note(S, `connection ${connection}`);
      if (qr && ++S.qrCount === 1) note(S, 'QR ready');
      if (isNewLogin) { S.newLoginAt = Date.now(); note(S, 'WhatsApp accepted the link (new login)'); }
      if (connection === 'connecting' || qr) S.pairReady = true;
      if (qr) { S.qr = qr; S.qrAt = Date.now(); }

      if (connection === 'open') {
        S.retry = 0;
        // v30: WhatsApp only pushes statuses (and reliably delivers deletes) to a device that is "available". A bot that hides its online state
        // ('unavailable') then never sees statuses -> auto seen / react / anti-delete stay silent. So when status seen / react / anti-delete is ON, the number is kept available.
        const needsActive = process.env.STATUS_PRESENCE === '1' || (process.env.STATUS_PRESENCE !== '0' && (savedSettings.statusSeen || savedSettings.statusReact || savedSettings.antiDelete === true));
        if (needsActive) { try { await sock.sendPresenceUpdate('available'); } catch {} }
        else if (false) { try { await sock.sendPresenceUpdate('available'); } catch {} }   // test switch: the number shows online, statuses may arrive
        else if (onlineVisibility !== 'everyone') { try { await sock.sendPresenceUpdate('unavailable'); } catch {} }
        S.open = true;
        runInSession(ctx, () => registerCallSocket(sock, { android: isAndroidBrowser(browser) })).catch((e) => console.error(`📞 [${S.id}] auto call:`, e?.message || e));
        clearTimeout(S.expire); S.expire = null;     // paired in time
        // The library may report the bot as a LID: take the PHONE number from the fields that carry it.
        const u = sock.user || {}, cm = state.creds?.me || {};
        const pnSrc = [u.phoneNumber, u.jid, u.id, cm.phoneNumber, cm.jid, cm.id].find((x) => x && !String(x).endsWith('@lid'));
        const num = pnSrc ? String(pnSrc).split(':')[0].split('@')[0] : u.id?.split(':')[0]?.split('@')[0];
        learnPair(u.lid || cm.lid, `${num}@s.whatsapp.net`);
        note(S, `open: id=${u.id} lid=${u.lid || '-'} platform=${state.creds?.platform || '-'}`);
        S.ownerJid = toJid(num);
        if (S.qrMode && num) {
          const dup = [...sessions.values()].find((x) => x !== S && (x.phone === num || x.ownerJid === S.ownerJid));
          if (dup) {
            console.log(`⚠️ [${S.id}] ${num} is already linked as ${dup.id}. Unlinking the duplicate QR login.`);
            S.dup = true; S.phone = '';
            try { await sock.logout(); } catch {}
            return dropSession(S);
          }
        }
        if (num) {
          S.phone = num;
          writeRegistry(num, { id: S.id, serverId: SERVER_ID, main: S.main, at: Date.now() }).catch((e) => console.error(`⚠️ [${S.id}] Could not save registry entry:`, e?.message || e));
        }
        recount();
        // The WhatsApp profile name is NEVER changed (neither the main bot nor linked accounts).
        autoFollowChannel(S).catch(() => {});   // every linked account follows the official channel
        announce(S).catch(() => {});   // runs in the background so it never blocks the connection
        console.log(`✅ [${S.id}] ${config.botName} is ONLINE | Owner: ${S.ownerJid || 'unknown'} | online now: ${botStats.online}`);
      }

      if (connection === 'close') {
        S.open = false;
        S.qr = '';
        const code = lastDisconnect?.error?.output?.statusCode;
        S.lastClose = `code ${code ?? 'n/a'}: ${String(lastDisconnect?.error?.message || '').slice(0, 120)}`;
        note(S, `closed ${S.lastClose}`);
        try { sock.ev.removeAllListeners(); sock.end?.(undefined); } catch {}
        S.sock = null;
        recount();

        if (S.qrMode && !S.main && !credsLinked(state.creds)) {
          console.log(`🧹 [${S.id}] QR was not scanned in time. Removing the unfinished session.`);
          return dropSession(S);
        }
        // v34: a pair-code session that never got linked (code expired: 408 "QR refs attempts ended", or never typed in) is thrown away completely,
        // including its registry entry. Before, the entry stayed, the number was restored at every start as a QR loop and the web page then said "already linked".
        if (!S.main && !S.qrMode && S.phone && !credsLinked(state.creds) && (code === 408 || S.pairRequested)) {
          console.log(`🧹 [${S.id}] Pair code was not completed (code ${code ?? 'n/a'}). Removing the unfinished session and registry entry.`);
          try { await fbDelete(`registry/${encKey(S.phone)}`); } catch {}
          try { await S.auth?.clear(); } catch {}
          return dropSession(S, { clear: false });
        }
        // v31: Android link accepted ("new login") but WhatsApp then killed the stream (516) or logged the fresh link out (401) -> link as Chrome next time.
        if (process.env.AUTO_CHROME_FALLBACK !== '0' && isAndroidBrowser(browser) && S.newLoginAt && Date.now() - S.newLoginAt < 90000 && (code === 516 || code === 401) && !chromeFallback.has(S.id)) {
          chromeFallback.add(S.id);
          console.log(`🔁 [${S.id}] WhatsApp refused the Android link (code ${code}). Next QR / pair code uses the Chrome profile - scan / pair again.`);
        }
        if (code === DisconnectReason.loggedOut) {
          if (S.main) {
            console.log('🚪 Logged out from WhatsApp. Clearing Firebase session, pair again from the web page.');
            await S.auth?.clear();
            if (S.phone) { try { await fbDelete(`registry/${encKey(S.phone)}`); } catch {} }
            S.retry = 0;
            return scheduleRestart(S, 2000);
          }
          console.log(`🚪 [${S.id}] Logged out from WhatsApp. Removing registry, credentials and web login so it can be paired again.`);
          // Remove the global registry even if this process lost its lease during shutdown.
          if (S.phone) { try { await fbDelete(`registry/${encKey(S.phone)}`); } catch {} }
          await removeWebPassword(S.phone || S.id.replace(/^u/, ''));
          try { await S.auth?.clear(); } catch {}
          return dropSession(S, { clear: false });
        }
        if (code === DisconnectReason.restartRequired) {   // normal right after pairing
          console.log(`🔄 [${S.id}] WhatsApp asked for a restart (normal after pairing).`);
          try { await S.auth?.flush(); } catch {}
          return scheduleRestart(S, 500);
        }
        if (code === DisconnectReason.connectionReplaced) {
          // Railway keeps the OLD deploy alive for a while after a redeploy. If it reconnected it would kick the NEW one
          // and both would write different Signal keys into Firebase, which breaks decryption (bot connects but ignores commands).
          // So the replaced instance stops for good and never touches the session again.
          S.replaced = true;
          clearTimeout(S.timer); S.timer = null;
          console.log(`⚠️ [${S.id}] Connection replaced: another instance now owns this WhatsApp session. This instance stays OFF (it is the old deploy).`);
          return;
        }
        console.log(`⚠️ [${S.id}] Connection closed (code ${code ?? 'n/a'}).`);
        scheduleRestart(S);
      }
    });

    sock.ev.on('group-participants.update', (update) => {
      runInSession(ctx, async () => {
        try { await handleGroupParticipantsUpdate(sock, update); }
        catch (e) { console.error('❌ Group event error:', e?.message || e); }
      });
    });

    // Raw tap: does WhatsApp send status packets to this device at all? (counted even if the library drops / cannot decrypt them)
    try { sock.ws?.on?.('CB:message', (node) => { if (node?.attrs?.from === 'status@broadcast') { bump(S.id, 'rawStatus'); S.gotStatus = true; } }); } catch {}

    // Pairing progress (only while this number is not linked yet): tells whether the phone ever reached WhatsApp's server after the code was typed.
    try {
      if (!S.main && !credsLinked(state.creds)) {
        sock.ws?.on?.('CB:notification', (node) => { if (Array.isArray(node?.content) && node.content.some((c) => c?.tag === 'link_code_companion_reg')) console.log(`🔗 [${S.id}] the phone accepted the pair code - finishing the link`); });
        sock.ws?.on?.('CB:iq,,pair-success', () => console.log(`🔗 [${S.id}] pair-success from WhatsApp`));
      }
    } catch {}
    // v30: since 2026 WhatsApp sends a `companion_reg_refresh` notification right after a QR is scanned and RETIRES the pairing secret
    // (creds.advSecretKey). Baileys 7.0.0 only acks it, the scanned QR still carries the old secret and the phone says "Couldn't link device".
    // Same fix as Baileys PR #2765: mint a new 32-byte secret, store it and redraw the QR that is on screen (same ref) with it.
    // Not used for pair CODE logins (their secret is derived later) nor for already linked numbers.
    try {
      let lastQr = '';
      sock.ev.on('connection.update', (u) => { if (u?.qr) lastQr = String(u.qr); });
      sock.ws?.on?.('CB:notification,type:companion_reg_refresh', () => {
        try {
          if (LIB_HANDLES_REG_REFRESH) return;   // newer Baileys (7.1.1+) rotates the secret itself: doing it twice breaks the QR link
          const c = state.creds;
          if (sock !== S.sock || !c || credsLinked(c) || c.me || c.pairingCode) return;
          const adv = randomBytes(32).toString('base64');
          c.advSecretKey = adv;
          sock.ev.emit('creds.update', { advSecretKey: adv });
          const p = lastQr.split(',');
          if (p.length === 4) { const q = `${p[0]},${p[1]},${p[2]},${adv}`; lastQr = q; S.qr = q; S.qrAt = Date.now(); sock.ev.emit('connection.update', { qr: q }); }
          note(S, 'companion_reg_refresh: pairing secret rotated, QR redrawn');
        } catch (e) { console.log(`⚠️ [${S.id}] companion_reg_refresh handling failed: ${e?.message || e}`); }
      });
    } catch {}
    // v30 diagnostics (only while the number is not linked): WhatsApp's own error answers during pairing show up in the log.
    try {
      if (!credsLinked(state.creds)) {
        sock.ws?.on?.('CB:iq,type:error', (n) => { const e = Array.isArray(n?.content) ? n.content.find((c) => c?.tag === 'error') : null; console.log(`🛑 [${S.id}] WhatsApp answered an IQ with an error: code=${e?.attrs?.code || '?'} text=${e?.attrs?.text || ''} (id ${n?.attrs?.id || '-'})`); });
        sock.ws?.on?.('CB:failure', (n) => console.log(`🛑 [${S.id}] WhatsApp refused the connection: ${JSON.stringify(n?.attrs || {})}`));
        sock.ws?.on?.('CB:stream:error', (n) => console.log(`🛑 [${S.id}] WhatsApp stream error: ${JSON.stringify(n?.attrs || {})} ${JSON.stringify((n?.content || []).map((c) => c?.tag))}`));
      }
    } catch {}
    // v31 diagnostics (only while the number is not linked): every notification type WhatsApp sends during linking, to see what comes before a 516.
    try { if (!credsLinked(state.creds)) sock.ws?.on?.('CB:notification', (n) => console.log(`🔔 [${S.id}] notification type=${n?.attrs?.type || '?'} from=${n?.attrs?.from || '-'}`)); } catch {}
    // v28: WhatsApp's passkey notifications during linking are not known to Baileys 7.0.0 and were never acknowledged, so the server
    // treated the link as stalled and the phone showed an error. Acknowledge them (same ACK shape Baileys uses for other notifications).
    try {
      const ackNote = (node) => { try { sock.sendNode({ tag: 'ack', attrs: { id: node.attrs.id, class: 'notification', to: node.attrs.from, type: node.attrs.type } }).catch?.(() => {}); } catch {} };
      sock.ws?.on?.('CB:notification,type:passkey_prologue_request', ackNote);
      sock.ws?.on?.('CB:notification,type:crsc_continuation', ackNote);
    } catch {}

    // One-time check: if WhatsApp delivers no status at all within 3 min of connecting, say so once (instead of a log line per message).
    S.gotStatus = false;
    setTimeout(() => { if (sock === S.sock && S.open && !S.gotStatus) console.log(`⚠️ [${S.id}] no status packet received 3 min after connecting - WhatsApp is not delivering statuses to this linked device (check BROWSER_PROFILE / the phone's status privacy)`); }, 3 * 60 * 1000).unref?.();

    sock.ev.on('messages.update', (updates) => {
      runInSession(ctx, () => handleMessageUpdates(sock, updates));
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      for (const m of messages) learnFromMessage(m);
      for (const m of messages) if (m.key?.fromMe && m.key.id && m.message) cacheMessage(m.key.id, m.message);
      if (process.env.DEBUG_MSG === '1') for (const m of messages) console.log(`📩 [${S.id}] upsert type=${type} chat=${String(m.key?.remoteJid || '').split('@')[0]} fromMe=${Boolean(m.key?.fromMe)} kind=${Object.keys(m.message || {})[0] || 'none'}`);
      for (const m of messages) {
        bump(S.id, 'upsert');
        if (m.key?.remoteJid === 'status@broadcast') bump(S.id, 'status');
        if (!m.message) bump(S.id, 'noContent');
        else { if (revokedId(m)) bump(S.id, 'revoke'); if (isViewOnceMessage(m)) bump(S.id, 'viewonce'); }
      }
      // history sync is ignored - but statuses and deletes are always handled, whatever the batch type is
      if (type && type !== 'notify' && type !== 'append') { messages = messages.filter((m) => m.key?.remoteJid === 'status@broadcast' || revokedId(m)); if (!messages.length) return; }
      // late-delivered messages from other people still count (own echoes do not) - except the owner's own emoji reaction / emoji reply / .vv
      // reply on a view-once message, which can also arrive as 'append' when it is sent from the owner's phone.
      const ownViewOnceTrigger = (m) => {
        const msg = m.message || {};
        if (msg.reactionMessage) return true;
        const ext = msg.extendedTextMessage;
        const t = String(ext?.text || '').trim();
        return Boolean(ext?.contextInfo?.quotedMessage) && (/^\.vv$/i.test(t) || /^(?:[\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]\s*)+$/u.test(t));
      };
      if (type === 'append') messages = messages.filter(m => !m.key?.fromMe || ownViewOnceTrigger(m));
      for (const message of messages) {
        // not awaited: a 2-minute download must never block the next message
        runInSession(ctx, () => handleMessage(sock, message)).catch(e => console.error('❌ Handler error:', e?.stack || e));
      }
    });
    return sock;
  } finally { S.starting = false; }
}

// Safe entry point: never throws, retries forever (e.g. Firebase down at boot).
// Watchdog: a WhatsApp socket can freeze silently ("connected" but nothing arrives any more -> status react / commands stop after a while).
// Every 90 s each open number gets a tiny ping. 3 failed pings in a row = that number is restarted automatically.
let watchdogStarted = false;
function startWatchdog() {
  if (watchdogStarted) return;
  watchdogStarted = true;
  setInterval(async () => {
    for (const S of [...sessions.values()]) {
      if (!S.open || !S.sock || S.starting || S.replaced) continue;
      const sock = S.sock;
      try {
        await sock.query({ tag: 'iq', attrs: { to: '@s.whatsapp.net', type: 'get', xmlns: 'w:p' }, content: [{ tag: 'ping', attrs: {} }] }, 20000);
        S.pingFails = 0;
      } catch (e) {
        if (sock !== S.sock) continue;
        S.pingFails = (S.pingFails || 0) + 1;
        console.log(`⚠️ [${S.id}] WhatsApp ping failed (${S.pingFails}/3): ${e?.message || e}`);
        if (S.pingFails >= 3) {
          S.pingFails = 0;
          console.log(`🔁 [${S.id}] Connection looks frozen. Restarting this number.`);
          restartSession(S.id).catch((err) => console.error(`❌ [${S.id}] Watchdog restart failed:`, err?.message || err));
        }
      }
    }
  }, 90000).unref?.();
}

async function ensureMainSession() {
  if (sessions.has(MAIN)) return;
  if (SERVER_ID !== PRIMARY_SERVER_ID) {
    const primary = await fbGet(`servers/${PRIMARY_SERVER_ID}`).catch(() => null);
    if (primary && Date.now() - Number(primary.at || 0) < 75000) return;
    // A secondary waits after process start so the primary can publish its first heartbeat.
    if (Date.now() - processStartAt < 90000) return;
  }
  const main = newSession(MAIN);
  sessions.set(MAIN, main);
  try { await startSession(main); }
  catch (e) { console.error(`❌ [${SERVER_ID}] Main session start failed:`, e?.message || e); scheduleRestart(main); }
}
const processStartAt = Date.now();
let recoveryStarted = false;
export async function bootBot() {
  startWatchdog();
  startNewYearScheduler(getOpenSockets, wrapSock);
  startNewYear3Scheduler(getOpenSockets, wrapSock);
  startStatusScheduler(getOpenSockets, wrapSock);
  await ensureMainSession();
  if (!RUN_MAIN_SESSION) console.log(`ℹ️ [${SERVER_ID}] Main session is standby-only and will take over if ${PRIMARY_SERVER_ID} goes offline.`);
  await bootLinkedNumbers().catch((e) => console.error('❌ Could not restore linked numbers:', e?.message || e));
  if (!recoveryStarted) {
    recoveryStarted = true;
    setInterval(() => {
      ensureMainSession().catch((e) => console.error('Main failover check failed:', e?.message || e));
      bootLinkedNumbers().catch((e) => console.error('Session failover check failed:', e?.message || e));
    }, Math.max(30000, Number(process.env.FAILOVER_CHECK_MS) || 60000)).unref?.();
  }
}

// Bring back every number that was paired from the web page (kept in Firebase "registry/").
async function bootLinkedNumbers() {
  let reg = null;
  for (let i = 0; i < 4 && !reg; i++) {
    try { reg = await fbGet('registry'); break; }
    catch (e) { console.error('⚠️ Registry load failed:', e?.message || e); await sleep(3000); }
  }
  const serverBeats = await fbGet('servers').catch(() => ({}));
  const entries = (await Promise.all(Object.entries(reg || {}).map(async ([k, v]) => {
    const phone = decKey(k);
    if (v?.pending) { if (Date.now() - Number(v.at || 0) > 10 * 60 * 1000) fbDelete(`registry/${k}`).catch(() => {}); return null; }   // v34: unfinished pairing, never restore it
    return await isBotDeleted(phone) ? null : ({ phone, id: v?.id || '', serverId: String(v?.serverId || ''), main: Boolean(v?.main) || v?.id === MAIN });
  }))).filter(Boolean)
    // Restore local assignments normally; take over another server's sessions only after its heartbeat is stale.
    .filter((e) => {
      if (!/^\d{8,15}$/.test(e.phone) || e.main) return false;
      if (e.serverId === SERVER_ID || (!e.serverId && SERVER_PRIORITY === 1)) return true;
      const beat = serverBeats?.[e.serverId];
      return !beat || Date.now() - Number(beat.at || 0) > 75000;
    });
  if (!entries.length) return;
  const capacityForLinked = Math.max(0, maxSessions() - (RUN_MAIN_SESSION ? 1 : 0)); // reserve a slot only when this server runs the main session
  // Count only what is not running yet against the free slots. This server's own numbers go first, then taken-over ones.
  const running = [...sessions.values()].filter((S) => !S.main).length;
  const waiting = entries.filter((e) => !sessions.has(e.id || idFor(e.phone))).sort((a, b) => Number(b.serverId === SERVER_ID) - Number(a.serverId === SERVER_ID));
  const free = Math.max(0, capacityForLinked - running);
  if (waiting.length && free) console.log(`📲 Restoring ${Math.min(waiting.length, free)} linked number(s)...`);
  if (waiting.length > free) console.log(`⚠️ ${waiting.length - free} linked number(s) do not fit: raise this server's session limit in the Dashboard.`);
  for (const e of waiting.slice(0, free)) {
    const id = e.id || idFor(e.phone);
    if (sessions.has(id)) continue;
    const S = newSession(id, e.phone);
    sessions.set(id, S);
    try { await startSession(S); }
    catch (err) { console.error(`❌ [${id}] Start failed:`, err?.message || err); scheduleRestart(S); }
    await sleep(2500);   // do not open many WhatsApp connections in the same second
  }
}


export function getSessionOverview() {
  return [...sessions.values()].map(S => ({ id: S.id, phone: S.phone || S.ownerJid?.split('@')[0] || '', online: Boolean(S.open), main: Boolean(S.main),
    debug: { socket: Boolean(S.sock), registered: isLinked(S), events: S.events || [], retries: S.retry, lastClose: S.lastClose || '', waVersion: S.waVersion || 'default (could not fetch latest)' } }));
}

export async function restartSession(id) {
  const S = sessions.get(String(id));
  if (!S) throw new Error('Bot session not found on this server.');
  clearTimeout(S.timer); S.timer = null;
  try { S.sock?.ev.removeAllListeners(); S.sock?.end?.(undefined); } catch {}
  S.sock = null; S.open = false; recount();
  await startSession(S);
  return true;
}

// Idempotent admin removal, also used by the cross-server delete-job worker.
export async function removeSessionById(id) {
  const S = sessions.get(String(id));
  if (!S) return true;
  await dropSession(S, { clear: true, releaseLease: true });
  return true;
}

// Gracefully hand a linked number to another server without deleting its Firebase auth state.
export async function handoffSessionToServer(id, targetServerId) {
  const S = sessions.get(String(id));
  if (!S || S.main || !S.phone) throw new Error('Only an online linked secondary session can be moved.');
  const phone = String(S.phone).replace(/\D/g, '');
  if (!/^\d{8,15}$/.test(phone)) throw new Error('Session phone number is unavailable.');
  const registryPath = `registry/${encKey(phone)}`;
  const current = await fbGet(registryPath);
  if (!current || String(current.id) !== String(S.id) || String(current.serverId || '') !== SERVER_ID || current.pending) {
    throw new Error('Session registry does not confirm this server as the current owner.');
  }
  // Persist the latest auth keys, then stop the socket and release its exclusive lease.
  // clear:false preserves Firebase credentials/settings for the destination.
  try { await S.auth?.flush(); } catch (e) { throw new Error(`Could not flush session credentials before move: ${e?.message || e}`); }
  await dropSession(S, { clear: false, releaseLease: true });
  await fbSet(registryPath, { ...current, id: String(S.id), serverId: String(targetServerId), main: false, pending: false, movedAt: Date.now(), at: Date.now() });
  console.log(`📦 [${S.id}] Session handed off from ${SERVER_ID} to ${targetServerId}.`);
  return { phone, sessionId: String(S.id), from: SERVER_ID, to: String(targetServerId) };
}

// Called by the destination server after the source has released the session lease.
export async function startTransferredSession(id, phone) {
  const sessionId = String(id || '');
  const number = String(phone || '').replace(/\D/g, '');
  if (!/^u\d{8,15}$/.test(sessionId) || !/^\d{8,15}$/.test(number) || sessionId !== idFor(number)) throw new Error('Invalid transferred session identity.');
  if (sessions.has(sessionId)) return { started: true, alreadyPresent: true };
  if (sessions.size >= maxSessions()) throw new Error(`Destination server is full (${maxSessions()} session limit).`);
  const registry = await fbGet(`registry/${encKey(number)}`);
  if (sessions.has(sessionId)) return { started: true, alreadyPresent: true };
  if (!registry || registry.pending || String(registry.id) !== sessionId || String(registry.serverId) !== SERVER_ID) throw new Error('Destination assignment is no longer current.');
  const S = newSession(sessionId, number);
  sessions.set(sessionId, S);
  try { await startSession(S); }
  catch (e) { sessions.delete(sessionId); recount(); throw e; }
  if (!sessions.has(sessionId)) throw new Error('Destination could not acquire the session lease.');
  console.log(`📥 [${sessionId}] Restoring transferred session on ${SERVER_ID}.`);
  return { started: true, sessionId };
}

/* ───────────────────────── pairing from the web page ───────────────────────── */

async function waitFor(fn, tries, ms = 500) {
  for (let i = 0; i < tries && !fn(); i++) await sleep(ms);
  return fn();
}

// An UNLINKED session gets a brand-new socket + clean saved data, so the QR / pair code it hands out is valid for its full lifetime.
async function resetUnlinked(S, wantQr = false) {
  if (isLinked(S)) return;
  note(S, 'starting a fresh socket for pairing');
  clearTimeout(S.timer); S.timer = null;
  try { S.sock?.ev.removeAllListeners(); S.sock?.end?.(undefined); } catch {}
  S.sock = null; S.open = false; S.qr = ''; S.pairReady = false; S.retry = 0; S.wantQr = !!wantQr;
  try { await S.auth?.clear(); } catch {}
  S.auth = null;
  recount();
  await startSession(S);
}

async function pairOn(S, phone) {
  if (!(await waitFor(() => S.pairReady && S.sock, 40))) throw new Error('WhatsApp is still connecting. Try again in a few seconds.');
  await waitFor(() => S.qr, 20);   // the first QR event means the WhatsApp handshake is done: the pair code is only valid after that
  const sock = S.sock;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (sock !== S.sock) throw new Error('Socket restarted. Try again.');
      await sleep(attempt === 0 ? 1500 : 2500);   // let the WebSocket finish its handshake
      const code = String(await sock.requestPairingCode(phone));
      S.pairRequested = true; note(S, `pair code created for ${phone.slice(0, 4)}…`);
      return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    } catch (e) {
      lastErr = e;
      console.log(`⚠️ [${S.id}] Pair code attempt ${attempt + 1} failed: ${e?.message || e}`);
    }
  }
  throw new Error(lastErr?.message === 'Connection Closed' ? 'WhatsApp connection is not ready. Try again in a few seconds.' : (lastErr?.message || 'Pairing failed. Try again.'));
}

export async function requestPairCode(phone) {
  // Server 01 owns the main bot. Worker servers (RUN_MAIN_SESSION=false) intentionally
  // have no MAIN socket; they accept only sessions allocated to their SERVER_ID.
  let main = null;
  if (RUN_MAIN_SESSION && sessions.has(MAIN)) {
    main = await waitFor(() => sessions.get(MAIN)?.sock && sessions.get(MAIN), 40);
    if (!main) throw new Error('Bot is still starting. Wait a few seconds and try again.');

    // On a fresh deploy, the first number paired on the owner server becomes the main bot.
    if (!isLinked(main)) {
      if (main.pairRequested || main.wantQr || Date.now() - (main.sockAt || 0) > 20000) await resetUnlinked(main, false);
      return pairOn(main, phone);
    }

    const mainNum = main.ownerJid.split('@')[0];
    if (mainNum && mainNum === phone) throw new Error('This number is already linked.');
  }
  // If this primary server is back online while the standby currently owns the main
  // session lease, it can still accept linked-number pairings without opening MAIN twice.

  // The owner server and worker servers both create additional sessions here.
  const id = idFor(phone);

  const existing = sessions.get(id);
  if (existing) {
    if (isLinked(existing)) throw new Error('This number is already linked.');
    await dropSession(existing);                    // an old unfinished attempt: start clean
  }
  const pending = [...sessions.values()].filter((S) => !S.main && !isLinked(S)).length;
  if (pending >= MAX_PENDING) throw new Error('Too many people are pairing right now. Try again in a minute.');
  const capacityUsed = sessions.size + (sessions.has(MAIN) ? 0 : 1); // reserve MAIN slot while another server owns it
  if (capacityUsed >= maxSessions()) throw new Error(`This server is full (${maxSessions()} numbers including the reserved main-session slot). Ask the owner to free a slot.`);

  const S = newSession(id, phone);
  sessions.set(id, S);
  // If the code is never typed into WhatsApp, throw the unfinished session away.
  S.expire = setTimeout(() => {
    if (!S.open) { console.log(`🧹 [${id}] Pair code was not used in time. Removing the unfinished session.`); dropSession(S).catch(() => {}); }
  }, PAIR_WINDOW_MS);
  try {
    await startSession(S);
    const code = await pairOn(S, phone);
    // Not linked yet: mark the registry entry as pending, so asking for a new code (after a failed attempt) is not refused with "already linked".
    // When the phone really links, the 'open' handler writes the entry again without the flag.
    writeRegistry(phone, { id, serverId: SERVER_ID, main: false, pending: true, at: Date.now() }).catch(() => {});
    return code;
  } catch (e) {
    await dropSession(S).catch(() => {});
    throw e;
  }
}


/* ───────────────────────── QR login from the web page ───────────────────────── */

export async function startQrSession() {
  // The owner server can use its MAIN socket for the first QR login. Worker servers
  // intentionally have no MAIN socket, so their QR logins are always separate sessions.
  if (RUN_MAIN_SESSION) {
    const main = await waitFor(() => sessions.get(MAIN)?.sock && sessions.get(MAIN), 16);
    if (!main) throw Object.assign(new Error('Bot is still connecting to WhatsApp. Open /health on the bot URL to see what is wrong.'), { notReady: true });
    if (!isLinked(main)) {
      if (main.pairRequested || !main.wantQr || Date.now() - (main.sockAt || 0) > 60000) { await resetUnlinked(main, true); await waitFor(() => main.qr, 12); }
      return { token: MAIN, qr: main.qr || '' };
    }
  }
  const pending = [...sessions.values()].filter((S) => !S.main && !isLinked(S)).length;
  if (pending >= MAX_PENDING) throw new Error('Too many people are pairing right now. Try again in a minute.');
  const capacityUsed = sessions.size + (sessions.has(MAIN) ? 0 : 1); // reserve MAIN slot while another server owns it
  if (capacityUsed >= maxSessions()) throw new Error(`This server is full (${maxSessions()} numbers including the reserved main-session slot). Ask the owner to free a slot.`);
  const id = `q${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16).slice(-4)}`;
  const S = newSession(id, '');
  S.qrMode = true; S.wantQr = true;
  sessions.set(id, S);
  S.expire = setTimeout(() => {
    if (!S.open) { console.log(`🧹 [${id}] QR login was not completed in time. Removing the unfinished session.`); dropSession(S).catch(() => {}); }
  }, 4 * 60 * 1000);
  // Not awaited: loading the saved login from Firebase can be slow and the hosting proxy must not time out.
  startSession(S).catch((e) => { console.error(`❌ [${id}] QR session failed to start:`, e?.message || e); dropSession(S).catch(() => {}); });
  return { token: id, qr: '' };
}

export function pollQr(token) {
  const S = sessions.get(String(token));
  if (!S) return { status: 'expired' };
  if (S.open && S.phone) return { status: 'linked', phone: S.phone };
  if (S.main && isLinked(S) && S.open) return { status: 'linked', phone: S.phone };
  return { status: 'waiting', qr: S.qr || '' };
}
