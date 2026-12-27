// Premium sticker reactions: a saved sticker goes where the emoji auto react used to go.
//   style 'reaction' = attached to the message like an emoji react (WhatsApp "sticker reaction")
//   style 'chat'     = a normal sticker reply, for phones that do not show sticker reactions yet
//   for 'normal' = ordinary messages (commands keep the emoji) | 'all' = both | 'commands' = only commands / menu replies
//   collect 'all' = premium (Lottie) stickers anyone sends are saved | 'mine' = only the owner's | 'off'
//   settings: order = random | order (one after another), count = 1-5 | random per message
//   .psticker add      (reply to a sticker)  -> save it, Lottie "premium" stickers too
//   .psticker list | del <n> | clear | test
// Two libraries:
//   shared : premium stickers collected by ANY linked bot, on any server, usable by every bot
//   own    : up to 20 favourites each linked number adds for itself with .psticker add
// premiumStickerFrom picks which one is used: both | mine | shared
import { isStickerBlocked } from './sticker-block.js';
import { randomBytes, createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { fbGet, fbSet, fbDelete } from './firebase.js';
import { proto, downloadContentFromMessage, prepareWAMessageMedia } from './baileys.js';
import { loadStore, readStore, writeStore } from './store.js';

export const MAX_STICKERS = 20;
const MAX_BYTES = 1024 * 1024;
const REFRESH_MS = 7 * 24 * 3600e3;   // WhatsApp deletes old uploads, so the file is uploaded again after a week

const storeName = (sid) => `pstickers_${sid}`;
export const loadStickers = async (sid) => { await Promise.all([loadStore(storeName(sid), { items: [] }), loadShared()]); };

// Shared library: one Firebase child per sticker (named by the file's hash), so two servers saving at once never overwrite each other.
export const MAX_SHARED = 100;
const SHARED_PATH = 'data/pstickers_shared';
const SHARED_FILE = './data/pstickers_shared.json';
const shared = new Map();
const unsaved = new Set();   // not in Firebase yet
let sharedStarted = null;
const writeShared = () => { try { mkdirSync('./data', { recursive: true }); writeFileSync(SHARED_FILE, JSON.stringify(Object.fromEntries(shared))); } catch {} };
async function pullShared() {
  let remote;
  try { remote = (await fbGet(SHARED_PATH)) || {}; } catch { return; }   // keep what is in memory
  for (const key of [...shared.keys()]) if (!remote[key] && !unsaved.has(key)) shared.delete(key);
  for (const [key, item] of Object.entries(remote)) if (item?.data && item?.sticker && !shared.has(key)) shared.set(key, item);
  writeShared();
}
function loadShared() {
  if (!sharedStarted) {
    try { if (existsSync(SHARED_FILE)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(SHARED_FILE, 'utf8')))) shared.set(k, v); } catch {}
    sharedStarted = pullShared();
    setInterval(() => pullShared().catch(() => {}), 5 * 60e3).unref?.();   // stickers found by bots on other servers
  }
  return sharedStarted;
}
function pushShared(key) {
  unsaved.add(key); writeShared();
  return fbSet(`${SHARED_PATH}/${key}`, shared.get(key)).then(() => unsaved.delete(key)).catch((e) => console.error('Shared sticker save failed:', e?.message || e));
}
export const sharedCount = () => shared.size;
export async function clearShared() {
  shared.clear(); unsaved.clear(); writeShared();
  try { await fbDelete(SHARED_PATH); } catch (e) { console.error('Shared sticker clear failed:', e?.message || e); }
}

// Firebase can give an array back as an object, so both forms are accepted.
const ownList = (sid) => Object.values(readStore(storeName(sid), { items: [] }).items || {}).filter((x) => x?.data && x?.sticker);
function listFor(sid, from = 'both') {
  const own = from === 'shared' ? [] : ownList(sid);
  if (from === 'mine') return own;
  const have = new Set(own.map((x) => x.data));
  return [...own, ...[...shared.values()].filter((x) => !have.has(x.data))];
}
const save = (sid, items) => writeStore(storeName(sid), { items });

export const stickerCount = (sid, from) => listFor(sid, from).length;
export const ownStickers = ownList;

// Is the sticker reaction on for THIS chat?  where: public (everywhere) | private (own chat) | inboxonly | grouponly
export function stickerAllowedHere(settings, jid, selfChat, ...others) {
  if (!settings.premiumSticker) return false;
  if (isStickerBlocked(settings, jid, ...others)) return false;
  const group = String(jid).endsWith('@g.us');
  switch (settings.premiumStickerWhere) {
    case 'private': return Boolean(selfChat);
    case 'inboxonly': return !group;
    case 'grouponly': return group;
    default: return true;
  }
}

// Finds the sticker inside a (quoted) message. Lottie stickers arrive wrapped in lottieStickerMessage.
export function findSticker(node, lottie = false, depth = 0) {
  if (!node || typeof node !== 'object' || node instanceof Uint8Array || depth > 6) return null;
  if (node.stickerMessage) {
    const s = node.stickerMessage;
    return { sticker: s, lottie: lottie || Boolean(s.isLottie) || s.mimetype === 'application/was' };
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'contextInfo') continue;
    const hit = findSticker(v, lottie || k === 'lottieStickerMessage', depth + 1);
    if (hit) return hit;
  }
  return null;
}

async function download(sticker) {
  const stream = await downloadContentFromMessage(sticker, 'sticker');
  const parts = []; let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('That sticker is too big (max 1 MB).');
    parts.push(chunk);
  }
  if (!size) throw new Error('Could not download that sticker.');
  return Buffer.concat(parts);
}

const plain = (sticker) => {
  const o = proto.Message.StickerMessage.toObject(proto.Message.StickerMessage.fromObject(sticker), { longs: String, bytes: String });
  delete o.contextInfo; delete o.stickerSentTs;
  return o;
};

let adding = Promise.resolve();
export function addSticker(sid, found) {
  const run = adding.then(() => addNow(sid, found));
  adding = run.catch(() => {});
  return run;
}
async function addNow(sid, found) {
  const items = ownList(sid);
  if (items.length >= MAX_STICKERS) throw new Error(`The list is full (${MAX_STICKERS}). Delete one with *.psticker del <number>*.`);
  const data = (await download(found.sticker)).toString('base64');
  if (items.some((x) => x.data === data)) throw new Error('That sticker is already saved.');
  const sticker = plain(found.sticker);
  if (found.lottie) sticker.isLottie = true;
  save(sid, [...items, { sticker, data, uploadedAt: Date.now() }]);
  return { total: items.length + 1, lottie: found.lottie };
}

// Should this ordinary message get a sticker? Protocol notices, reactions and other sticker reactions never do
// (two bots would otherwise answer each other for ever).
const CONTENT = ['conversation', 'extendedTextMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage', 'lottieStickerMessage', 'contactMessage', 'locationMessage', 'ptvMessage', 'pollCreationMessage', 'pollCreationMessageV3'];
export function isOrdinaryMessage(content) {
  const assoc = (c) => c?.messageContextInfo?.messageAssociation?.associationType;
  const m = content?.ephemeralMessage?.message || content;
  const isSticker = proto.MessageAssociation.AssociationType.STICKER_ANNOTATION;
  if (!m || assoc(content) === isSticker || assoc(m) === isSticker) return false;
  return CONTENT.some((k) => m[k]);
}

// Reacting to everything is what gets a number banned, so ordinary messages are rate limited.
const CHAT_GAP_MS = 5000;
const PER_MINUTE = 20;
const lastInChat = new Map();
const recent = new Map();
export function mayReact(sid, jid, now = Date.now()) {
  const key = `${sid}|${jid}`;
  const times = (recent.get(sid) || []).filter((t) => now - t < 60000);
  if (now - (lastInChat.get(key) || 0) < CHAT_GAP_MS || times.length >= PER_MINUTE) return false;
  if (lastInChat.size > 2000) lastInChat.clear();
  lastInChat.set(key, now);
  recent.set(sid, [...times, now]);
  return true;
}

// Saves a premium sticker seen in a chat, so nobody has to add stickers by hand.
export async function autoCapture(message) {
  const found = findSticker(message);
  if (!found?.lottie) return false;
  try {
    await loadShared();
    const bytes = await download(found.sticker);
    const key = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    if (shared.has(key)) return false;
    while (shared.size >= MAX_SHARED) {   // full: the oldest one makes room
      const [old] = [...shared].sort((a, b) => (a[1].added || 0) - (b[1].added || 0))[0];
      shared.delete(old); unsaved.delete(old);
      fbDelete(`${SHARED_PATH}/${old}`).catch(() => {});
    }
    shared.set(key, { sticker: { ...plain(found.sticker), isLottie: true }, data: bytes.toString('base64'), uploadedAt: Date.now(), added: Date.now() });
    pushShared(key);
    return true;
  } catch (e) { console.error('Premium sticker capture failed:', e?.message || e); return false; }
}

export function removeSticker(sid, n) {
  const items = ownList(sid);
  if (!Number.isInteger(n) || n < 1 || n > items.length) return false;
  items.splice(n - 1, 1);
  save(sid, items);
  return true;
}
export const clearStickers = (sid) => save(sid, []);

// Uploads the saved file again when the stored link is old.
async function refresh(sock, jid, item) {
  if (Date.now() - (item.uploadedAt || 0) < REFRESH_MS) return item.sticker;
  const upload = sock.waUploadToServer?.bind(sock);
  if (!upload) return item.sticker;
  const made = (await prepareWAMessageMedia({ sticker: Buffer.from(item.data, 'base64') }, { upload, jid })).stickerMessage;
  const fresh = plain(made);
  for (const k of ['url', 'directPath', 'mediaKey', 'fileSha256', 'fileEncSha256', 'fileLength', 'mediaKeyTimestamp']) if (fresh[k] !== undefined) item.sticker[k] = fresh[k];
  item.uploadedAt = Date.now();
  return item.sticker;
}

export const MAX_PER_MESSAGE = 5;   // more than this looks like spam and can get the number banned
const GAP_MS = 700;
const cursors = new Map();   // "session|chat" -> next position (order mode)
const queues = new Map();    // "session|chat" -> running send, so two bursts never mix

// Chooses the stickers for one message. Nothing repeats until the whole list has been used once.
function choose(items, key, count, order) {
  const n = count === 'random' ? 1 + Math.floor(Math.random() * MAX_PER_MESSAGE) : Math.min(MAX_PER_MESSAGE, Math.max(1, Number(count) || 1));
  const picked = [];
  if (order === 'order') {
    let at = cursors.get(key) || 0;
    for (let i = 0; i < n; i++) picked.push(items[at++ % items.length]);
    cursors.set(key, at % items.length);
    return picked;
  }
  let pool = [];
  for (let i = 0; i < n; i++) {
    if (!pool.length) pool = [...items];
    picked.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  return picked;
}

// Sends the stickers one after another (style 'chat': only the first one is a reply to `quoted`).
// Returns false when nothing was sent (the caller can fall back to the emoji).
export function sendPremiumSticker(sock, jid, { quoted, selfJid, sessionId, onSent, count = 1, order = 'random', style = 'reaction', from = 'both' } = {}) {
  const items = listFor(sessionId, from);
  if (!items.length) return Promise.resolve(false);
  const key = `${sessionId}|${jid}`;
  const run = (queues.get(key) || Promise.resolve()).then(async () => {
    let sent = 0;
    for (const item of choose(items, key, count, order)) {
      if (sent) await new Promise((r) => setTimeout(r, GAP_MS));
      if (await sendOne(sock, jid, item, { quoted: style === 'chat' && sent ? null : quoted, style, selfJid, sessionId, onSent })) sent++;
    }
    return sent > 0;
  });
  queues.set(key, run);
  run.finally(() => { if (queues.get(key) === run) queues.delete(key); });
  return run;
}

async function sendOne(sock, jid, item, { quoted, style, selfJid, sessionId, onSent }) {
  try {
    const before = item.uploadedAt;
    const sticker = proto.Message.StickerMessage.fromObject(await refresh(sock, jid, item));
    if (item.uploadedAt !== before) {   // keep the new link for next time
      const mine = ownList(sessionId);
      if (mine.includes(item)) save(sessionId, mine);
      else for (const [key, v] of shared) if (v === item) pushShared(key);
    }
    sticker.stickerSentTs = Date.now();
    const k = quoted?.key;
    const participant = k?.fromMe ? selfJid : (k?.participant || jid);
    const asReaction = style !== 'chat' && Boolean(k?.id);
    if (!asReaction && k?.id && participant) {
      const m = quoted.message || {};
      const text = m.conversation || m.extendedTextMessage?.text || m.ephemeralMessage?.message?.extendedTextMessage?.text || '';
      sticker.contextInfo = { stanzaId: k.id, participant, quotedMessage: { conversation: text || '…' } };
    }
    const message = item.sticker.isLottie
      ? { lottieStickerMessage: { message: { stickerMessage: sticker } } }
      : { stickerMessage: sticker };
    if (asReaction) {   // what turns a sticker into a reaction on `quoted`
      message.messageContextInfo = { messageAssociation: {
        associationType: proto.MessageAssociation.AssociationType.STICKER_ANNOTATION,
        parentMessageKey: { remoteJid: jid, fromMe: Boolean(k.fromMe), id: k.id, ...(k.participant ? { participant: k.participant } : {}) }
      } };
    }
    const messageId = '3EB0' + randomBytes(9).toString('hex').toUpperCase();
    onSent?.(messageId);   // before sending: the bot must never treat its own echo as a command
    await sock.relayMessage(jid, proto.Message.fromObject(message), { messageId });
    return true;
  } catch (e) {
    console.error('Premium sticker failed:', e?.message || e);
    return false;
  }
}
