// Premium sticker reactions: a saved sticker goes where the emoji auto react used to go.
//   style 'reaction' = attached to the message like an emoji react (WhatsApp "sticker reaction")
//   style 'chat'     = a normal sticker reply, for phones that do not show sticker reactions yet
//   The owner's own premium (Lottie) stickers are saved automatically when they send them.
//   settings: order = random | order (one after another), count = 1-5 | random per message
//   .psticker add      (reply to a sticker)  -> save it, Lottie "premium" stickers too
//   .psticker list | del <n> | clear | test
// Every linked number has its own sticker list; a number with an empty list uses the main bot's list.
import { randomBytes } from 'crypto';
import { proto, downloadContentFromMessage, prepareWAMessageMedia } from './baileys.js';
import { loadStore, readStore, writeStore } from './store.js';
import { config } from '../config.js';

export const MAX_STICKERS = 20;
const MAX_BYTES = 1024 * 1024;
const REFRESH_MS = 7 * 24 * 3600e3;   // WhatsApp deletes old uploads, so the file is uploaded again after a week

const storeName = (sid) => `pstickers_${sid}`;
export const loadStickers = (sid) => loadStore(storeName(sid), { items: [] });

// Firebase can give an array back as an object, so both forms are accepted.
const ownList = (sid) => Object.values(readStore(storeName(sid), { items: [] }).items || {}).filter((x) => x?.data && x?.sticker);
const listFor = (sid) => { const own = ownList(sid); return own.length ? own : ownList(config.sessionId); };
const save = (sid, items) => writeStore(storeName(sid), { items });

export const stickerCount = (sid) => listFor(sid).length;
export const ownStickers = ownList;

// Is the sticker reaction on for THIS chat?  where: public (everywhere) | private (own chat) | inboxonly | grouponly
export function stickerAllowedHere(settings, jid, selfChat) {
  if (!settings.premiumSticker) return false;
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

// Saves a premium sticker the owner just sent, so nobody has to add stickers by hand.
export async function autoCapture(sid, message) {
  const found = findSticker(message);
  if (!found?.lottie || ownList(sid).length >= MAX_STICKERS) return false;
  try { await addSticker(sid, found); return true; }
  catch (e) { if (!/already saved/.test(e?.message)) console.error('Premium sticker capture failed:', e?.message || e); return false; }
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
export function sendPremiumSticker(sock, jid, { quoted, selfJid, sessionId, onSent, count = 1, order = 'random', style = 'reaction' } = {}) {
  const items = listFor(sessionId);
  if (!items.length) return Promise.resolve(false);
  const key = `${sessionId}|${jid}`;
  const run = (queues.get(key) || Promise.resolve()).then(async () => {
    let sent = 0;
    for (const item of choose(items, key, count, order)) {
      if (sent) await new Promise((r) => setTimeout(r, GAP_MS));
      if (await sendOne(sock, jid, item, items, { quoted: style === 'chat' && sent ? null : quoted, style, selfJid, sessionId, onSent })) sent++;
    }
    return sent > 0;
  });
  queues.set(key, run);
  run.finally(() => { if (queues.get(key) === run) queues.delete(key); });
  return run;
}

async function sendOne(sock, jid, item, items, { quoted, style, selfJid, sessionId, onSent }) {
  try {
    const before = item.uploadedAt;
    const sticker = proto.Message.StickerMessage.fromObject(await refresh(sock, jid, item));
    if (item.uploadedAt !== before) {   // keep the new link for next time
      const owner = ownList(sessionId).length ? sessionId : config.sessionId;
      save(owner, items);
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
