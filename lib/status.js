// Status auto seen + status auto react (v22: phone JID only, one log line per status).
//
//   seen  : sock.readMessages([key]) + one explicit 'read' receipt to the poster
//           (readMessages alone only sends 'read-self' when the account's read-receipts privacy is off -> poster never sees the view)
//   react : the proven recipe  sendMessage('status@broadcast', {react:{key,text}}, {statusJidList:[poster, me]})
//           + the same reaction straight to the poster's chat (what newer WhatsApp shows as "liked your status")
//
// Log (only this): 👀❤️ [main] status 9477… seen ✓ react ✓ (❤️)   |   ⚠️ [main] status 9477… seen ✗ (error) react ✓
// STATUS_DEBUG=1 additionally sends the same line (with every error) to the bot's own chat.
import { getSettings } from './settings.js';
import { currentSessionId } from './session-context.js';
import { learnFromMessage, resolvePn } from './jid.js';

const num = (j) => String(j || '').split('@')[0].split(':')[0];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out`)), ms))]);

const done = new Set();
const announced = new Set();
const queues = new Map();
const IGNORE = /^(protocolMessage|reactionMessage|senderKeyDistributionMessage|messageContextInfo)$/;

// "❤️ 😍🔥" -> ['❤️','😍','🔥'] (spaces optional, max 12)
export function parseEmojiList(v) {
  const text = String(v || '');
  const parts = typeof Intl?.Segmenter === 'function' ? [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].map((x) => x.segment) : text.split(/\s+/);
  return parts.map((x) => x.trim()).filter((x) => x && /\p{Extended_Pictographic}/u.test(x)).slice(0, 12);
}
const DEFAULT_POOL = ['❤️', '😍', '🔥', '😂', '👍', '💯', '🥰', '😎', '🙌', '✨', '💚', '😮'];
// Random ON : a different emoji from the list (or the default pool) every time. Random OFF : always the first emoji of the list (❤️ when empty).
export function statusEmoji(s) {
  const list = parseEmojiList(s.statusEmoji);
  if (s.statusEmojiRandom === false) return list[0] || '❤️';
  const pool = list.length ? list : DEFAULT_POOL;
  return pool[Math.floor(Math.random() * pool.length)];
}

const isPn = (j) => String(j || '').endsWith('@s.whatsapp.net');
const ownPn = (sock) => (sock.user?.id ? `${num(sock.user.id)}@s.whatsapp.net` : '');

// The poster's phone JID (when the key only carries a LID) so the receipt / reaction can be encrypted for the right device.
async function posterPn(sock, key) {
  const raw = [key.participantPn, key.participantAlt, key.participant, key.participantLid].filter(Boolean);
  const lid = raw.find((j) => String(j).endsWith('@lid'));
  let pn = raw.find(isPn) || '';
  if (!pn) {
    for (const l of raw.filter((j) => String(j).endsWith('@lid'))) {
      let n = '';
      try { n = await resolvePn(sock, l); } catch {}
      if (!n) { try { const r = await sock.signalRepository?.lidMapping?.getPNForLID?.(l); if (r) n = num(r); } catch {} }
      if (n) { pn = `${n}@s.whatsapp.net`; break; }
    }
  }
  if (pn) pn = `${num(pn)}@s.whatsapp.net`;   // no device suffix
  if (pn && lid) { try { await sock.signalRepository?.lidMapping?.storeLIDPNMappings?.([{ lid: `${num(lid)}@lid`, pn }]); } catch {} }
  return pn;
}

// v27: the key EXACTLY as WhatsApp delivered it goes first (same as the plain recipe: readMessages([m.key]) / react with m.key).
// v22 rewrote the participant to the phone JID first: Baileys accepts that without an error, WhatsApp silently ignores a receipt / reaction whose
// participant is not the one in the original stanza (LID accounts), and because nothing threw, the original key was never tried.
// The phone-JID form is now only the fallback when the original attempt itself errors.
async function markSeen(sock, key, pn) {
  const errors = [];
  const forms = pn && pn !== key.participant ? [key, { ...key, participant: pn }] : [key];   // [key as delivered, (fallback) phone-JID key]
  for (const k of forms) {
    let ok = false;
    try { await withTimeout(sock.readMessages([k]), 15000, 'readMessages'); ok = true; }
    catch (e) { errors.push(`readMessages(${num(k.participant)}): ${e?.message || e}`); }
    // explicit 'read' receipt: readMessages alone sends 'read-self' when the account's read-receipts privacy is off
    if (typeof sock.sendReceipt === 'function' && k.participant) {
      try { await withTimeout(sock.sendReceipt('status@broadcast', k.participant, [k.id], 'read'), 15000, 'receipt'); ok = true; }
      catch (e) { errors.push(`receipt(${num(k.participant)}): ${e?.message || e}`); }
    }
    if (ok) return { ok: true, errors: [] };
  }
  return { ok: false, errors };
}

// v47: Baileys issue #2794 - on LID-migrated accounts a status@broadcast send whose statusJidList MIXES phone (@s.whatsapp.net) and @lid JIDs is
// rejected by WhatsApp with <ack error="479">. sendMessage() does not throw for that ("returns 200 but the status never shows"), which is exactly
// "react ✓ in the log, no reaction on the phone". v46 made it worse (mixed list). Now:
//   - every attempt uses ONE kind of JID only (LID-only list + LID key, or phone-only list + phone key),
//   - the ack of each attempt is watched (ws 'CB:ack,class:message'); an error ack = try the next form, and it is printed in the log.
const ackErr = new Map();      // message id -> error code
const watched = new WeakSet();
function watchAcks(sock) {
  if (!sock?.ws || watched.has(sock) || typeof sock.ws.on !== 'function') return;
  watched.add(sock);
  try { sock.ws.on('CB:ack,class:message', (node) => { const id = node?.attrs?.id; const er = node?.attrs?.error; if (id && er) { ackErr.set(id, String(er)); if (ackErr.size > 500) ackErr.delete(ackErr.keys().next().value); } }); } catch {}
}
const isLid = (j) => String(j || '').endsWith('@lid');

async function lidOf(sock, key, pn) {
  const raw = [key.participantLid, key.participant, key.participantAlt].filter(Boolean).find(isLid);
  if (raw) return `${num(raw)}@lid`;
  if (pn) { try { const r = await sock.signalRepository?.lidMapping?.getLIDForPN?.(pn); if (r) return `${num(r)}@lid`; } catch {} }
  return '';
}

async function react(sock, key, emoji, pn) {
  const errors = [];
  const sent = [];
  const mePn = ownPn(sock);
  const meLid = sock.user?.lid ? `${num(sock.user.lid)}@lid` : '';
  const posterLid = await lidOf(sock, key, pn);
  const posterPnJid = pn || (isPn(key.participant) ? `${num(key.participant)}@s.whatsapp.net` : '');
  const variants = [];
  if (posterLid && meLid) variants.push({ name: 'lid', poster: posterLid, list: [...new Set([posterLid, meLid])] });
  if (posterPnJid && mePn) variants.push({ name: 'pn', poster: posterPnJid, list: [...new Set([posterPnJid, mePn])] });
  if (!variants.length) variants.push({ name: 'raw', poster: key.participant, list: [...new Set([key.participant, mePn].filter(Boolean))] });
  for (const v of variants) {
    const k = { ...key, participant: v.poster };
    try {
      const res = await withTimeout(sock.sendMessage('status@broadcast', { react: { text: emoji, key: k } }, { statusJidList: v.list }), 20000, 'status list');
      const id = res?.key?.id;
      await wait(2500);   // give WhatsApp time to answer with an error ack
      const er = id ? ackErr.get(id) : '';
      if (er) { errors.push(`${v.name} list rejected by WhatsApp (ack error ${er})`); continue; }
      sent.push(`list:${v.name}`);
      break;   // accepted - do not send it again in another form
    } catch (e) { errors.push(`${v.name} list: ${e?.message || e}`); }
  }
  // the reaction straight to the poster's chat (what newer WhatsApp shows as "liked your status"); phone JID when known
  const direct = posterPnJid || (variants[0]?.poster);
  if (direct) {
    try { await withTimeout(sock.sendMessage(direct, { react: { text: emoji, key: { ...key, participant: direct } } }), 20000, 'direct'); sent.push('direct'); }
    catch (e) { errors.push(`direct: ${e?.message || e}`); }
  }
  return { ok: sent.length > 0, errors, sent };
}

// sock = the raw socket, selfJid = the bot's own JID. Never throws.
export function handleStatusEvent(sock, message, selfJid) {
  try {
    const key = message?.key;
    if (!key?.id || key.fromMe) return;
    try { learnFromMessage(message); } catch {}
    watchAcks(sock);
    const content = message.message || {};   // empty when the status could not be decrypted: the key is enough for seen / react
    const kind = Object.keys(content)[0] || '';
    if (kind && IGNORE.test(kind) && !Object.keys(content).some((k) => !IGNORE.test(k))) return;
    const sid = currentSessionId();
    const uid = `${sid}:${key.id}`;
    if (done.has(uid)) return;
    done.add(uid); if (done.size > 2000) done.delete(done.values().next().value);

    const s = getSettings();
    const wantSeen = Boolean(s.statusSeen), wantReact = Boolean(s.statusReact);
    if (!announced.has(sid)) { announced.add(sid); console.log(`📣 [${sid}] statuses are arriving | seen=${wantSeen ? 'ON' : 'off'} react=${wantReact ? 'ON' : 'off'}`); }   // once per number per start
    if (!wantSeen && !wantReact) return;
    const emoji = statusEmoji(s);

    const job = async () => {
      const pn = await withTimeout(posterPn(sock, key), 5000, 'poster lookup').catch(() => '');   // a stuck LID lookup must never block the status queue
      const who = num(pn || key.participant);
      const out = [];
      let failed = false;
      if (wantSeen) {
        const r = await markSeen(sock, key, pn);
        out.push(r.ok ? 'seen ✓' : `seen ✗ (${r.errors[0] || '?'})`);
        if (!r.ok) failed = true;
        if (r.errors.length && r.ok) out.push(`[${r.errors.join('; ')}]`);
      }
      if (wantReact) {
        await wait(900 + Math.floor(Math.random() * 700));   // v45: a little longer after the seen receipt
        const r = await react(sock, key, emoji, pn);
        out.push(r.ok ? `react ✓ (${emoji}) [${r.sent.join(',')}]${r.errors.length ? ' errors: ' + r.errors.join(' | ') : ''}` : `react ✗ (${r.errors.join(' | ') || '?'})`);
        if (!r.ok) failed = true;
      }
      if (failed) done.delete(uid);   // WhatsApp's redelivery may try again
      const line = `${failed ? '⚠️' : '👀'} [${sid}] status ${who} ${out.join(' ')}`;
      console.log(line.slice(0, 300));
      if (String(process.env.STATUS_DEBUG) === '1' && selfJid) { try { await sock.sendMessage(selfJid, { text: line.slice(0, 1500) }); } catch {} }
    };
    const prev = queues.get(sid) || Promise.resolve();
    queues.set(sid, prev.catch(() => {}).then(job).catch((e) => console.error(`[${sid}] status job error: ${e?.message || e}`)));
  } catch (e) { console.error('[status] handler error:', e?.message || e); }
}
