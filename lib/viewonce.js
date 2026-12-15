// View-once recovery - rebuilt from scratch.
//
//   1. EVERY view-once message is saved to disk the moment it arrives (after the phone opens it, WhatsApp deletes it from its servers).
//   2. The owner gets it in the bot inbox (own chat) by replying .vv to it, or by reacting to it with any emoji.
//   3. Download order: the library's own downloader (knows every wrapper + asks the phone to re-upload) -> raw media node.
//   4. When it cannot be saved, the exact reason is logged together with the shape of the message, so it can be fixed for real.
import { writeFileSync, rmSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import pino from 'pino';
import { downloadMediaMessage, downloadContentFromMessage } from './baileys.js';
import { getMediaMessage, isViewOnceMessage } from './whatsapp-media.js';
import { tmpSubdir } from './tmp-dir.js';

const DIR = tmpSubdir('vv');
// How long a saved view-once stays on the server (default 24 h, VV_TTL_HOURS to change). Reply / react to it any time before that.
const TTL = Math.max(1, Number(process.env.VV_TTL_HOURS) || 24) * 60 * 60 * 1000;
const MAX_ENTRIES = Math.max(20, Number(process.env.VV_MAX) || 150);
const INDEX = join(DIR, 'index.json');
const MAX_BYTES = 80 * 1024 * 1024;
const silent = pino({ level: 'silent' });
const cache = new Map();   // message id -> { id, jid, key, message, from, file, type, mimetype, ptt, error, ready }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const jidNum = (j) => String(j || '').split('@')[0].split(':')[0];

// The list of saved files survives a restart (the media files stay in DIR), so a view-once saved yesterday can still be recovered.
function persist() {
  try {
    const rows = [...cache.values()].filter((e) => e.file).map((e) => ({ id: e.id, jid: e.jid, key: e.key, from: e.from, file: e.file, type: e.type, mimetype: e.mimetype, ptt: e.ptt, at: e.at }));
    writeFileSync(INDEX, JSON.stringify(rows));
  } catch {}
}
function restore() {
  try {
    for (const r of JSON.parse(readFileSync(INDEX, 'utf8'))) {
      if (!r?.id || !r.file || !existsSync(r.file) || Date.now() - (r.at || 0) > TTL) { if (r?.file) try { rmSync(r.file, { force: true }); } catch {} continue; }
      cache.set(r.id, { ...r, error: '', ready: Promise.resolve() });
      setTimeout(() => drop(r.id), Math.max(1000, TTL - (Date.now() - r.at))).unref?.();
    }
  } catch {}
}

export { isViewOnceMessage };
export const getCaptured = (id) => (id ? cache.get(id) : undefined);

// Shape of a message (field names + which download fields exist, never the content) for the logs.
function shape(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 5 || o instanceof Uint8Array) return '';
  return Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return `${k}{${shape(v, depth + 1)}}`;
    return /^(url|directPath|mediaKey|fileEncSha256|viewOnce)$/.test(k) ? `${k}=${Boolean(v)}` : k;
  }).join(',');
}

async function toBuffer(stream) {
  const parts = []; let size = 0;
  for await (const c of stream) { size += c.length; if (size > MAX_BYTES) throw new Error('media is too large'); parts.push(c); }
  return Buffer.concat(parts);
}

const hasSource = (c) => Boolean(c?.url || c?.directPath);
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out`)), ms))]);

// -> { buf, type, mimetype, ptt }
// Order (the first step is exactly how the PASIYA MD mini bot saves view-once media):
//   1. unwrap the view-once layers, then downloadContentFromMessage on the inner media node
//   2. the library's downloadMediaMessage (it also knows the newer wrappers)
//   3. no url / directPath (or an expired link): ask the phone to RE-UPLOAD the media, then download that
export async function fetchMedia(sock, message) {
  const errs = [];
  const media = getMediaMessage(message);
  const info = (m, buf) => ({ buf, type: media?.type || 'document', mimetype: (m || media?.content)?.mimetype || media?.content?.mimetype || '', ptt: Boolean((m || media?.content)?.ptt) });

  // 1. mini-bot way
  if (media?.content && hasSource(media.content) && downloadContentFromMessage) {
    try {
      const buf = await toBuffer(await downloadContentFromMessage(media.content, media.type));
      if (buf.length) return info(media.content, buf);
    } catch (e) { errs.push(`direct: ${e?.message || e}`); }
  } else if (media?.content) errs.push('direct: no url / directPath in the message');

  // 2. library downloader
  if (downloadMediaMessage) {
    try {
      const buf = await downloadMediaMessage(message, 'buffer', {}, { logger: silent, reuploadRequest: sock?.updateMediaMessage?.bind(sock) });
      if (buf?.length) return info(null, buf);
    } catch (e) { errs.push(`lib: ${e?.message || e}`); }
  }

  // 3. ask the phone for a fresh copy (needs the media key)
  if (media?.content?.mediaKey && typeof sock?.updateMediaMessage === 'function') {
    try {
      const updated = await withTimeout(sock.updateMediaMessage(message), 25000, 're-upload request');
      const fresh = getMediaMessage(updated);
      if (hasSource(fresh?.content)) {
        const buf = await toBuffer(await downloadContentFromMessage(fresh.content, fresh.type));
        if (buf.length) return info(fresh.content, buf);
      } else errs.push('reupload: the phone returned no download address');
    } catch (e) { errs.push(`reupload: ${e?.message || e}`); }
  }
  if (!media) errs.push('no media found in the message');
  throw new Error(errs.join(' | ').slice(0, 400));
}

const EXT = { image: 'jpg', video: 'mp4', audio: 'ogg', document: 'bin', sticker: 'webp' };

// Called for EVERY incoming message. Saves view-once media in the background.
export function captureViewOnce(sock, message, jid) {
  const id = message?.key?.id;
  if (!id || cache.has(id) || !isViewOnceMessage(message)) return;
  const entry = { id, at: Date.now(), jid, key: message.key, message, file: '', type: '', mimetype: '', ptt: false, error: '', from: message.key.participant || jid };
  console.log(`👁️ View-once arrived from ${jidNum(entry.from)} | ${shape(message.message).slice(0, 300)}`);
  { const mm = getMediaMessage(message);
    if (!mm?.content || (!mm.content.url && !mm.content.directPath)) console.warn('👁️ This view-once came WITHOUT media data (only a placeholder). WhatsApp does that for desktop / web style linked devices. Unlink the bot and pair it again so it is registered as a real Android device (BROWSER_PROFILE=android_real, the default).'); }
  entry.ready = (async () => {
    let last;
    for (let i = 0; i < 3; i++) {
      try {
        const m = await fetchMedia(sock, message);
        entry.file = join(DIR, `${randomUUID()}.${EXT[m.type] || 'bin'}`);
        writeFileSync(entry.file, m.buf);
        Object.assign(entry, { type: m.type, mimetype: m.mimetype, ptt: m.ptt, error: '' });
        console.log(`👁️ View-once saved (${m.type}, ${m.buf.length} bytes)`);
        persist();
        return;
      } catch (e) { last = e; await wait(2500 * (i + 1)); }
    }
    entry.error = String(last?.message || last);
    console.error(`👁️ View-once NOT saved: ${entry.error}`);
  })();
  cache.set(id, entry);
  setTimeout(() => drop(id), TTL).unref?.();
  while (cache.size > MAX_ENTRIES) drop(cache.keys().next().value);
}

function drop(id) {
  const e = cache.get(id);
  if (e?.file) try { rmSync(e.file, { force: true }); } catch {}
  cache.delete(id);
  persist();
}
restore();

// A sender is a phone JID or a LID (…@lid). A LID is not a phone number: look for the real number first.
async function label(sock, entry) {
  const k = entry.key || {};
  const raw = [k.participantPn, k.participantAlt, k.remoteJidAlt, k.participant, k.remoteJid, entry.from].filter(Boolean);
  const pn = raw.find((j) => String(j).endsWith('@s.whatsapp.net'));
  if (pn) return `+${jidNum(pn)}`;
  for (const lid of raw.filter((j) => String(j).endsWith('@lid'))) {
    try { const m = await sock.signalRepository?.lidMapping?.getPNForLID?.(lid); if (m) return `+${jidNum(m)}`; } catch {}
  }
  const lid = raw.find((j) => String(j).endsWith('@lid'));
  return lid ? `${jidNum(lid)} (hidden number)` : `+${jidNum(raw[0])}`;
}

async function sendFirst(sock, targets, content) {
  let last;
  for (const to of targets) { try { return await sock.sendMessage(to, content); } catch (e) { last = e; console.error(`Send to ${jidNum(to)} failed:`, e?.message || e); } }
  throw last || new Error('No chat to send to.');
}

// Sends a saved view-once media to `targets` (the bot inbox = the owner's own chat). Throws when it is not available.
export async function deliver(sock, entry, targets, footer = '') {
  await entry.ready;
  const from = await label(sock, entry).catch(() => `+${jidNum(entry.from)}`);
  if (!entry.file || !existsSync(entry.file)) {
    const raw = entry.error || 'The media was not saved.';
    const why = /no valid media url|directpath|no url|no download/i.test(raw)
      ? 'WhatsApp no longer has this media (it was already opened / deleted, or it arrived while the bot was offline).\n🔁 If this happens for EVERY view-once: unlink the bot in WhatsApp > Linked devices and pair again, it must be linked as Android.'
      : raw;
    try { await sendFirst(sock, targets, { text: `❌ *VIEW ONCE NOT RECOVERED*\n\n👤 From: ${from}\n${why.slice(0, 220)}\n\n💡 Only view-once messages that arrived while the bot was online can be saved.\n\n${footer}` }); } catch {}
    throw new Error(why);
  }
  const cap = `👁️ *VIEW ONCE MEDIA RECOVERED*\n\n👤 From: ${from}\n\n${footer}`;
  const src = { url: entry.file };
  if (entry.type === 'image') return sendFirst(sock, targets, { image: src, caption: cap });
  if (entry.type === 'video') return sendFirst(sock, targets, { video: src, caption: cap });
  if (entry.type === 'audio') return sendFirst(sock, targets, { audio: src, mimetype: entry.mimetype || 'audio/ogg; codecs=opus', ptt: entry.ptt });
  return sendFirst(sock, targets, { document: src, fileName: 'PASIYA_MD_MEDIA', mimetype: entry.mimetype || 'application/octet-stream', caption: cap });
}

// A message that was NOT captured on arrival (e.g. a quoted one): try once to download it now. -> entry
export async function captureNow(sock, message, jid) {
  const entry = { id: message?.key?.id || randomUUID(), jid, key: message?.key || {}, message, file: '', type: '', mimetype: '', ptt: false, error: '', from: message?.key?.participant || jid };
  entry.ready = (async () => {
    try {
      const m = await fetchMedia(sock, message);
      entry.file = join(DIR, `${randomUUID()}.${EXT[m.type] || 'bin'}`);
      writeFileSync(entry.file, m.buf);
      Object.assign(entry, { type: m.type, mimetype: m.mimetype, ptt: m.ptt });
    } catch (e) { entry.error = String(e?.message || e); }
  })();
  await entry.ready;
  return entry;
}
export const release = (entry) => { if (entry?.file && !cache.has(entry.id)) try { rmSync(entry.file, { force: true }); } catch {} };
