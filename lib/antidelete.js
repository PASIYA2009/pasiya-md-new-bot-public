// Anti-delete (LID + JID aware): remembers incoming messages for a while. When somebody deletes (revokes) one, the saved copy is sent to the bot inbox (owner's own chat).
//  * Media is downloaded the moment it ARRIVES (after a delete WhatsApp's servers often no longer have the file, so downloading at delete time fails).
//  * The deleted id is detected from BOTH events: the revoke message in messages.upsert and the REVOKE stub in messages.update.
//  * Sender / deleter are shown as phone numbers even when WhatsApp addresses them by LID (@lid).
import { writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { getMediaMessage, unwrap, isViewOnceMessage } from './whatsapp-media.js';
import { fetchMedia } from './viewonce.js';
import { tmpSubdir } from './tmp-dir.js';
import { phoneOf } from './jid.js';

const DIR = tmpSubdir('antidelete');
const TTL = Math.max(1, Number(process.env.ANTIDELETE_TTL_HOURS) || 6) * 3600 * 1000;
const MAX = Math.max(200, Number(process.env.ANTIDELETE_MAX) || 1000);
const MEDIA_MAX = Math.max(1, Number(process.env.ANTIDELETE_MEDIA_MB) || 10) * 1024 * 1024;          // one file
const MEDIA_TOTAL = Math.max(20, Number(process.env.ANTIDELETE_MEDIA_TOTAL_MB) || 150) * 1024 * 1024;  // all saved files together
const store = new Map();   // "<session>:<id>" -> { message, jid, at, file, type, mimetype, ptt, size, ready }
let mediaBytes = 0;
const jidNum = (j) => String(j || '').split('@')[0].split(':')[0];
const sk = (sid, id) => `${sid}:${id}`;
const EXT = { image: 'jpg', video: 'mp4', audio: 'ogg', sticker: 'webp' };

const textOf = (m) => { const u = unwrap(m) || {}; return u.conversation || u.extendedTextMessage?.text || u.imageMessage?.caption || u.videoMessage?.caption || u.documentMessage?.caption || ''; };

function dropFile(e) {
  if (!e?.file) return;
  try { rmSync(e.file, { force: true }); } catch {}
  mediaBytes = Math.max(0, mediaBytes - (e.size || 0));
  e.file = ''; e.size = 0;
}
function dropEntry(key) {
  const e = store.get(key);
  if (e) dropFile(e);
  store.delete(key);
}
function trim() {
  while (store.size > MAX) dropEntry(store.keys().next().value);
  if (mediaBytes > MEDIA_TOTAL) for (const e of store.values()) { if (mediaBytes <= MEDIA_TOTAL * 0.8) break; if (e.file) dropFile(e); }   // oldest files go first, the text stays
}
setInterval(() => { const now = Date.now(); for (const [k, e] of store) if (now - e.at > TTL) dropEntry(k); }, 10 * 60 * 1000).unref?.();

// Saves the media of one message in the background (never throws).
function saveMedia(sock, entry) {
  const m = entry.message;
  const media = getMediaMessage(m);
  if (!media || media.quoted || !sock) return;
  const len = Number(media.content?.fileLength?.toNumber ? media.content.fileLength.toNumber() : media.content?.fileLength) || 0;
  if (len > MEDIA_MAX) { entry.skipped = `file is bigger than ${Math.round(MEDIA_MAX / 1048576)} MB`; return; }
  entry.ready = (async () => {
    try {
      const r = await fetchMedia(sock, m);
      if (r.buf.length > MEDIA_MAX) { entry.skipped = 'file is too big'; return; }
      if (!store.has(sk(entry.sid, m.key.id))) return;   // dropped while downloading
      const file = join(DIR, `${randomUUID()}.${EXT[r.type] || 'bin'}`);
      writeFileSync(file, r.buf);
      Object.assign(entry, { file, size: r.buf.length, type: r.type, mimetype: r.mimetype, ptt: r.ptt });
      mediaBytes += r.buf.length;
      trim();
    } catch (e) { entry.error = String(e?.message || e).slice(0, 160); }
  })();
}

// call for EVERY incoming message (not status / channels). `sock` is used to download media right away.
export function rememberMessage(sid, message, sock) {
  try {
    const id = message?.key?.id;
    if (!id || !message.message || message.key.fromMe) return;
    const u = unwrap(message.message) || {};
    if (u.protocolMessage || u.reactionMessage || u.senderKeyDistributionMessage) return;
    const k = sk(sid, id);
    if (store.has(k)) return;
    const entry = { sid, message, jid: message.key.remoteJid, at: Date.now(), file: '', size: 0, ready: null };
    store.set(k, entry);
    trim();
    if (!isViewOnceMessage(message)) saveMedia(sock, entry);   // view-once messages are saved by lib/viewonce.js
  } catch {}
}

// A revoke message (messages.upsert): returns the id of the deleted message, or ''.
export function revokedId(message) {
  const p = unwrap(message?.message)?.protocolMessage;
  if (!p || (p.type !== 0 && p.type !== 'REVOKE')) return '';
  return p.key?.id || '';
}

// The REVOKE stub (messages.update): returns [{ id, who }] for every deleted message in the update list.
export function revokedFromUpdates(updates) {
  const out = [];
  for (const u of Array.isArray(updates) ? updates : []) {
    const stub = u?.update?.messageStubType;
    if (stub !== 1 && stub !== 'REVOKE') continue;
    const id = u?.key?.id || u?.update?.key?.id;
    if (!id) continue;
    const by = u.update?.key || {};
    out.push({ id, who: by.participant || by.participantAlt || by.participantPn || (by.fromMe ? '' : by.remoteJid) || '', fromMe: Boolean(by.fromMe) });
  }
  return out;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Sends the deleted message to `targets`. Returns true when something was sent.
export async function reportDeleted(sock, sid, id, targets, who = '') {
  const e = store.get(sk(sid, id));
  if (!e || Date.now() - e.at > TTL) return false;
  store.delete(sk(sid, id));   // first caller wins (upsert + update both fire for one delete)
  const m = e.message;
  const group = String(e.jid).endsWith('@g.us');
  const k = m.key || {};
  const senderNum = await phoneOf(sock, k.participantAlt, k.participantPn, k.remoteJidAlt, k.senderPn, k.participant, group ? null : e.jid).catch(() => '');
  const senderRaw = jidNum(k.participant || e.jid);
  const senderTxt = senderNum ? `+${senderNum}` : `${senderRaw} (hidden number)`;
  const name = String(m.pushName || '').trim();
  let whoTxt = '';
  if (who) { const n = await phoneOf(sock, who).catch(() => ''); whoTxt = n ? `+${n}` : (jidNum(who) ? `${jidNum(who)} (hidden number)` : ''); }
  let groupTxt = '';
  if (group) { try { const md = await sock.groupMetadata(e.jid); groupTxt = md?.subject || ''; } catch {} }
  const head = `🗑️ *DELETED MESSAGE*\n\n👤 From: ${name ? `${name} ` : ''}${senderTxt}${group ? `\n👥 Group: ${groupTxt || jidNum(e.jid)}` : ''}${whoTxt && whoTxt !== senderTxt ? `\n🧹 Deleted by: ${whoTxt}` : ''}`;
  const send = async (content) => { let last; for (const to of targets) { try { return await sock.sendMessage(to, content); } catch (err) { last = err; } } throw last || new Error('no inbox'); };
  const media = getMediaMessage(m);
  const txt = textOf(m.message);
  try {
    if (media && !media.quoted) {
      // the copy saved on arrival; if it is still downloading, wait for it
      if (e.ready) await Promise.race([e.ready, wait(30000)]);
      let file = e.file, type = e.type, mimetype = e.mimetype, ptt = e.ptt, temp = false;
      if (!file || !existsSync(file)) {   // not saved on arrival: last try now
        try {
          const r = await fetchMedia(sock, m);
          file = join(DIR, `${randomUUID()}.${EXT[r.type] || 'bin'}`); writeFileSync(file, r.buf); temp = true;
          type = r.type; mimetype = r.mimetype; ptt = r.ptt;
        } catch { file = ''; }
      }
      try {
        const cap = `${head}${txt ? `\n\n💬 ${txt}` : ''}`;
        if (!file) { await send({ text: `${cap}\n\n📎 (${media.type} could not be recovered${e.skipped ? `: ${e.skipped}` : ''})` }); return true; }
        if (type === 'image') await send({ image: { url: file }, caption: cap });
        else if (type === 'video') await send({ video: { url: file }, caption: cap });
        else if (type === 'audio') { await send({ text: cap }); await send({ audio: { url: file }, mimetype: mimetype || 'audio/ogg; codecs=opus', ptt }); }
        else if (type === 'sticker') { await send({ text: cap }); await send({ sticker: { url: file } }); }
        else await send({ document: { url: file }, fileName: 'PASIYA_MD_DELETED', mimetype: mimetype || 'application/octet-stream', caption: cap });
        return true;
      } finally { if (temp && file) try { rmSync(file, { force: true }); } catch {} }
    }
    if (!txt) return false;
    await send({ text: `${head}\n\n💬 ${txt}` });
    return true;
  } finally { dropFile(e); }
}
