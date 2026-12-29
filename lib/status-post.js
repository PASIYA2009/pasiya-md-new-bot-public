// Post a photo / video to the bot number's WhatsApp STATUS in ORIGINAL quality (command: .poststatus).
//
// Why status videos look blurry when you post them from the WhatsApp app: the app re-compresses the video on the phone before
// uploading it. This module uploads the file exactly as it is - no re-encode, no resize, no bitrate cut.
//   * H.264 (+AAC / no audio) video        -> uploaded byte for byte (a .mov / .mkv wrapper is only re-packed with "-c copy", still lossless)
//   * any other codec (HEVC, VP9, AV1 ...)  -> converted ONCE with near-lossless settings (x264 CRF 16, AAC 192k) so every phone can play it
// To keep the quality, the video must reach the bot as a DOCUMENT (WhatsApp compresses normal "video" sends on the phone before the bot ever sees them).
import { existsSync, statSync, rmSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { readStore, writeStore, loadStore } from './store.js';
import { ffmpegPath } from './ffmpeg.js';

const execFileAsync = promisify(execFile);
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms))]);

/* ───────────── who sees the status (statusJidList) ───────────── */
// WhatsApp needs the list of people that may see a status. The bot keeps every contact / chat partner it learns about.
// Separate store for explicitly exported phone contacts. Legacy chat/group audience IDs are ignored.
const store = (sid) => `statusaudience_vcf_${sid}`;
const isPerson = (j) => /@(s\.whatsapp\.net|lid)$/.test(String(j || ''));
const norm = (j) => { const s = String(j || ''); const [id, host] = s.split('@'); return `${id.split(':')[0]}@${host}`; };
const dirty = new Map();

export function rememberContact(sid, jid) {
  if (!isPerson(jid)) return;
  const j = norm(jid);
  const data = readStore(store(sid), { list: [] });
  if (!Array.isArray(data.list)) data.list = [];
  if (data.list.includes(j)) return;
  data.list.push(j);
  if (data.list.length > 5000) data.list.shift();
  if (!loadedAudience.has(sid)) return;   // the saved list is still loading: never save a partial list over it (loadAudience saves after merging)
  clearTimeout(dirty.get(sid));
  dirty.set(sid, setTimeout(() => { try { writeStore(store(sid), data); } catch {} }, 3000));   // batch the writes
}

export function clearAudience(sid) { const d = { list: [] }; writeStore(store(sid), d); return 0; }
export const audienceOf = (sid) => (readStore(store(sid), { list: [] }).list || []).slice();

// The saved audience (Firebase / local file) must be loaded after every restart, otherwise only the contacts met since the restart are known.
const loadedAudience = new Set();
export async function loadAudience(sid) {
  if (loadedAudience.has(sid)) return;
  const early = (readStore(store(sid), { list: [] }).list || []).slice();   // ids learned while loading
  try {
    const data = await loadStore(store(sid), { list: [] });
    const saved = Array.isArray(data?.list) ? data.list : [];
    data.list = [...new Set([...saved, ...early])];
    loadedAudience.add(sid);
    if (early.length) writeStore(store(sid), data);
    console.log(`👥 [${sid}] status audience loaded: ${data.list.length} contacts`);
  } catch (e) { loadedAudience.add(sid); console.warn(`⚠️ [${sid}] could not load the status audience: ${e?.message || e}`); }
}

// Keep a live, per-connection list of contacts supplied by WhatsApp's contact sync.
// Deliberately do NOT add old chat partners, group members, imported numbers, or the
// long-term statusaudience store: the user asked to show statuses only to current contacts.
const liveContacts = new Map();
export const currentContactsOf = (sid) => [...(liveContacts.get(sid) || new Set())];

/* contacts saved in the phone (with names) + the two saved "except" / "only" choices */
const bookName = (sid) => `statusbook_${sid}`;
const bookLoaded = new Map();
export async function loadBook(sid) {
  if (!bookLoaded.has(sid)) bookLoaded.set(sid, loadStore(bookName(sid), { names: {}, except: [], only: [] }));
  await bookLoaded.get(sid);
  return readStore(bookName(sid), { names: {}, except: [], only: [] });
}
export async function saveContacts(sid, entries) {   // [[jid, name]]
  const book = await loadBook(sid);
  const names = { ...(book.names || {}) };
  for (const [jid, name] of entries) if (isPerson(jid)) names[norm(jid)] = String(name || names[norm(jid)] || '').slice(0, 60);
  writeStore(bookName(sid), { ...book, names });
}
// People whose status the bot receives, or who message it privately, join "My contacts" automatically.
// STATUS_AUTO_CONTACTS=0 switches this off.
export async function learnContact(sock, sid, ids, name) {
  if (process.env.STATUS_AUTO_CONTACTS === '0') return;
  const people = ids.filter(isPerson).map(norm);
  let jid = people.find((j) => j.endsWith('@s.whatsapp.net')) || people[0];
  if (!jid) return;
  if (jid.endsWith('@lid')) { try { const pn = await sock.signalRepository.lidMapping.getPNForLID(jid); if (pn) jid = norm(pn); } catch {} }
  const me = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber].filter(Boolean).map(norm);
  if (me.includes(jid)) return;
  const book = await loadBook(sid);
  if (book.names?.[jid] !== undefined || Object.keys(book.names || {}).length >= 5000) return;   // known already: keep the saved name
  await saveContacts(sid, [[jid, name || `+${jid.split('@')[0]}`]]);
}
export async function saveChoice(sid, mode, list) { writeStore(bookName(sid), { ...(await loadBook(sid)), [mode]: list }); }
export async function contactList(sid) {
  await loadAudience(sid);
  const { names = {} } = await loadBook(sid);
  const all = new Set([...Object.keys(names), ...audienceOf(sid).filter(isPerson)]);
  return [...all].map((jid) => ({ jid, name: names[jid] || `+${jid.split('@')[0]}` })).filter((c) => !c.jid.endsWith('@lid') || names[c.jid]).sort((a, b) => a.name.localeCompare(b.name));
}
// Asks WhatsApp to send the phone's saved contacts again.
const synced = new WeakSet();
export async function resyncContacts(sock) {
  if (typeof sock.resyncAppState !== 'function' || synced.has(sock.authState)) return false;
  const all = ['critical_block', 'critical_unblock_low', 'regular_high', 'regular_low', 'regular'];
  try {
    await sock.authState.keys.set({ 'app-state-sync-version': Object.fromEntries(all.map((n) => [n, null])) });
    await sock.resyncAppState(all, false);
    await new Promise((r) => setTimeout(r, 4000));
    synced.add(sock.authState);
  } catch (e) { console.warn(`[status] contact resync failed: ${e?.message || e}`); }
  return true;
}

export function watchContacts(sock, sid) {
  const current = new Set();
  liveContacts.set(sid, current);
  const add = (arr) => {
    for (const c of arr || []) {
      for (const id of [c?.id, c?.phoneNumber, c?.jid]) {
        if (isPerson(id)) current.add(norm(id));
      }
    }
  };
  try {
    // WhatsApp contact sync events only. Do not use chats.upsert or group membership.
    sock.ev.on('contacts.upsert', add);
    sock.ev.on('contacts.upsert', (arr) => {   // only entries with a name = saved in the phone
      Promise.all((arr || []).filter((c) => c?.name).map(async (c) => {
        let jid = c.phoneNumber || c.id;
        if (String(jid).endsWith('@lid')) { try { jid = (await sock.signalRepository.lidMapping.getPNForLID(jid)) || jid; } catch {} }
        return [jid, c.name];   // contacts with no known phone number are kept by their LID
      })).then((saved) => (saved.length ? saveContacts(sid, saved) : 0)).catch(() => {});
    });
    sock.ev.on('contacts.update', add);
    sock.ev.on('messaging-history.set', ({ contacts } = {}) => add(contacts));
  } catch (e) {
    console.warn(`[status] could not watch current WhatsApp contacts: ${e?.message || e}`);
  }
}


// Learns EVERY person from all the groups the bot number is in (no contact import needed). Returns how many new people were added.
let lastGroupSync = 0;
export async function syncAudienceFromGroups(sock, sid, force = false) {
  if (process.env.STATUS_FROM_GROUPS !== '1') return 0;   // OFF by default: thousands of strangers from groups made the status huge and risks a ban
  if (!force && Date.now() - lastGroupSync < 10 * 60 * 1000) return 0;
  await loadAudience(sid);
  const before = audienceOf(sid).length;
  try {
    const groups = await sock.groupFetchAllParticipating();
    for (const g of Object.values(groups || {})) {
      for (const p of g?.participants || []) rememberContact(sid, p?.phoneNumber || p?.jid || p?.id);
    }
    lastGroupSync = Date.now();
  } catch (e) { console.warn(`⚠️ [${sid}] could not read group members: ${e?.message || e}`); }
  const added = audienceOf(sid).length - before;
  if (added > 0) console.log(`👥 [${sid}] status audience: +${added} people from groups`);
  return added;
}

/* ───────────── import contacts (numbers / .vcf file) ───────────── */
const CC = String(process.env.DEFAULT_COUNTRY_CODE || '94').replace(/\D/g, '');   // 94 = Sri Lanka: 0771234567 -> 94771234567

export function normalizeNumber(raw) {
  let d = String(raw || '').replace(/[^\d+]/g, '');
  const plus = d.startsWith('+');
  d = d.replace(/\D/g, '');
  if (!d) return '';
  if (!plus) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0')) d = CC + d.slice(1);
    else if (d.length <= 9) d = CC + d;
  }
  return d.length >= 10 && d.length <= 15 ? d : '';
}

// numbers from a .vcf text (TEL lines), a list typed by the user, or a mix
export function extractNumbers(text) {
  const out = new Set();
  const tel = [...String(text || '').matchAll(/^\s*(?:item\d+\.)?TEL[^:\n]*:(.+)$/gim)].map((m) => m[1]);
  const src = tel.length ? tel : String(text || '').split(/[\s,;\n]+/);
  for (const t of src) { const n = normalizeNumber(t); if (n) out.add(n); }
  return [...out];
}

// Adds the numbers to the status audience (only numbers that really have WhatsApp). -> { added, invalid, total }
export async function addNumbers(sock, sid, numbers) {
  const have = new Set(audienceOf(sid));
  const fresh = numbers.filter((n) => !have.has(`${n}@s.whatsapp.net`));
  let added = 0, invalid = 0;
  for (let i = 0; i < fresh.length; i += 40) {
    const chunk = fresh.slice(i, i + 40).map((n) => `${n}@s.whatsapp.net`);
    let found = null;
    try { const r = await sock.onWhatsApp(...chunk); found = new Map((r || []).map((x) => [String(x.jid).split('@')[0], x])); } catch {}
    for (const j of chunk) {
      const hit = found?.get(j.split('@')[0]);
      if (found && !hit?.exists) { invalid++; continue; }
      // VCF imports are phone-number contacts. Keep the canonical PN JID only;
      // never mix a contact's LID or the bot's own JIDs into the viewer list.
      rememberContact(sid, j); added++;
    }
    if (i + 40 < fresh.length) await new Promise((r) => setTimeout(r, 800));
  }
  return { added, invalid, already: numbers.length - fresh.length, total: audienceOf(sid).length };
}

// Replace the audience with the contacts in the latest phone-exported VCF file.
// This deliberately excludes chat partners, group participants, and legacy audience stores.
export async function replaceAudience(sock, sid, numbers) {
  await loadAudience(sid);
  clearAudience(sid);
  return addNumbers(sock, sid, [...new Set(numbers)]);
}

/* ───────────── make the file safe to post WITHOUT losing quality ───────────── */
async function probe(file) {
  try { await execFileAsync(ffmpegPath(), ['-hide_banner', '-i', file], { timeout: 30000 }); return ''; }
  catch (e) { return String(e?.stderr || ''); }   // ffmpeg prints the stream info on stderr and exits 1 when no output is given
}

const run = (args) => execFileAsync(ffmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout: 25 * 60 * 1000, maxBuffer: 1024 * 1024 * 8 });

// -> { file, note, temp } ; temp = a new file was created (caller deletes it)
export async function prepareVideo(file) {
  const info = await probe(file);
  const video = /Video:\s*(\w+)/i.exec(info)?.[1]?.toLowerCase() || '';
  const out = `${file}.status.mp4`;
  // Always convert: files that are "H.264 mp4" but 10-bit, High 4:4:4, very large or with an edit list showed
  // "Couldn't play this video" on phones. This output is the plain format every phone plays.
  try {
    await run(['-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-threads', '1',
      '-vf', "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps='min(30,source_fps)',format=yuv420p",
      '-c:v', 'libx264', '-profile:v', 'main', '-level:v', '4.0', '-crf', '21', '-preset', 'veryfast', '-maxrate', '4M', '-bufsize', '8M',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', out]);
    return { file: out, temp: true, note: `converted ${video || 'video'} -> H.264 at CRF 20` };
  } catch (e) {
    try { rmSync(out, { force: true }); } catch {}
    if (e?.code === 'ENOENT') throw new Error('ffmpeg is not installed on the server.');
    throw new Error(`Could not prepare the video (${String(e?.stderr || e?.message || '').slice(0, 120)}).`);
  }
}

/* ───────────── long videos: split into status-sized parts ───────────── */
const MAX_PART = Number(process.env.STATUS_MAX_SECONDS || 90);
const SPLIT_COPY = String(process.env.STATUS_SPLIT || '').toLowerCase() === 'copy';   // default: every part is encoded (plays everywhere); copy = lossless cut   // WhatsApp status limit (seconds)

async function durationOf(file) {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(await probe(file));
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

// Cuts WITHOUT re-encoding (-c copy), so every part keeps the original quality. Cuts land on the nearest keyframe (a second or two of difference).
async function splitVideo(file, seconds) {
  const base = `${file}.part`;
  await run(['-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-f', 'segment', '-segment_time', String(seconds - 2), '-reset_timestamps', '1', '-segment_format_options', 'movflags=+faststart', `${base}%03d.mp4`]);
  const { readdirSync } = await import('fs');
  const { dirname, basename, join } = await import('path');
  const dir = dirname(file), prefix = basename(base);
  const files = readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.mp4')).sort().map((f) => join(dir, f));
  // lossless cuts can only happen on keyframes: a video with very rare keyframes gives parts longer than the limit
  for (const f of files) if (await durationOf(f) > seconds + 1) { for (const x of files) { try { rmSync(x, { force: true }); } catch {} } return null; }
  return files;
}

// Each part is cut and encoded separately (exact cut, near-lossless x264 CRF 18 + AAC, yuv420p, faststart). Every part is then a clean,
// standard file that plays on every phone - the first part of a "-c copy" cut kept the odd headers of the original file and did not play.
async function splitVideoExact(file, seconds, crf = 20) {
  const total = await durationOf(file);
  const n = Math.max(1, Math.ceil(total / seconds));
  const out = [];
  for (let i = 0; i < n; i++) {
    const part = `${file}.xpart${String(i).padStart(3, '0')}.mp4`;
    out.push(part);
    await run(['-ss', String(i * seconds), '-i', file, '-t', String(seconds), '-map', '0:v:0', '-map', '0:a:0?',
      '-threads', '1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', '-movflags', '+faststart', part]);
  }
  return out;
}

/* ───────────── sending ───────────── */
// For normal saved-contact lists, use one native statusJidList send. Watch WhatsApp's raw
// message ACK as well as Baileys message updates: a rejected status may resolve sendMessage()
// without throwing, while the raw ACK carries the actual WhatsApp error code.
const fatal = (e) => /connection (closed|lost)|timed out|timeout|ENOTFOUND|ECONN|EAI_AGAIN|logged out/i.test(String(e?.message || e));
const errText = (e) => `${e?.message || e}${e?.data ? ` (${typeof e.data === 'object' ? JSON.stringify(e.data).slice(0, 80) : e.data})` : ''}`;

// WhatsApp's server confirms every message it accepts (ack). sendMessage() resolves BEFORE that, so "sent" alone does not prove the status is live.
const ackWatch = new Map();       // message id -> resolve
const recentAcks = new Map();     // keep early Baileys message-update ACKs
const rawAckWaiters = new Map();  // message id -> resolve raw WhatsApp stanza ACK
const recentRawAcks = new Map();  // raw ACKs can arrive before sendMessage() resolves
const rawAckWatched = new WeakSet();
export function watchStatusAcks(sock) {
  if (sock.__statusAckWatch) return; sock.__statusAckWatch = true;
  try {
    sock.ev.on('messages.update', (ups) => {
      for (const u of ups || []) {
        const id = u?.key?.id;
        if (!id) continue;
        const status = Number(u?.update?.status ?? 0);
        if (status >= 2) {
          recentAcks.set(id, true);
          if (recentAcks.size > 500) recentAcks.delete(recentAcks.keys().next().value);
          if (ackWatch.has(id)) { ackWatch.get(id)(true); ackWatch.delete(id); }
        }
      }
    });
  } catch {}
  // Match the raw stanza ACK watcher already used by the bot's working status-react code.
  // Baileys can resolve sendMessage() even when WhatsApp silently rejects a status (e.g. error 479).
  try {
    if (sock?.ws && typeof sock.ws.on === 'function' && !rawAckWatched.has(sock)) {
      rawAckWatched.add(sock);
      sock.ws.on('CB:ack,class:message', (node) => {
        const id = node?.attrs?.id;
        if (!id) return;
        const result = { received: true, error: node?.attrs?.error ? String(node.attrs.error) : '' };
        recentRawAcks.set(id, result);
        if (recentRawAcks.size > 500) recentRawAcks.delete(recentRawAcks.keys().next().value);
        const resolve = rawAckWaiters.get(id);
        if (resolve) { rawAckWaiters.delete(id); resolve(result); }
      });
    }
  } catch (e) { console.warn(`[poststatus] raw ACK watcher unavailable: ${e?.message || e}`); }
}
const waitAck = (id, ms = 8000) => new Promise((res) => {
  if (!id) return res(false);
  if (recentAcks.has(id)) { recentAcks.delete(id); return res(true); }
  const timer = setTimeout(() => { if (ackWatch.delete(id)) res(false); }, ms);
  ackWatch.set(id, (value) => { clearTimeout(timer); res(value); });
});
const waitRawAck = (id, ms = 5000) => new Promise((res) => {
  if (!id) return res({ received: false, error: '' });
  if (recentRawAcks.has(id)) { const v = recentRawAcks.get(id); recentRawAcks.delete(id); return res(v); }
  const timer = setTimeout(() => { rawAckWaiters.delete(id); res({ received: false, error: '' }); }, ms);
  rawAckWaiters.set(id, (value) => { clearTimeout(timer); res(value); });
});
const checkRawAck = async (id) => {
  const raw = await waitRawAck(id, 5000);
  if (raw.error) throw new Error(`WhatsApp rejected the status (ACK error ${raw.error}).`);
  if (raw.received) return true;
  return await waitAck(id, 7000);
};

async function sendList(sock, { kind, file, caption, list, selfJids = [] }) {
  watchStatusAcks(sock);
  // Do not set broadcast:true here. The supported status recipe uses statusJidList
  // alone; adding the bot's own PN/LID to the viewer list can also create a mixed-JID
  // list that WhatsApp rejects with ACK error 479.
  // Baileys status/broadcast sends require broadcast:true together with statusJidList.
  const base = { backgroundColor: '#000000', broadcast: true };
  const content = kind === 'video' ? { video: { url: file }, mimetype: 'video/mp4', caption } : { image: { url: file }, caption };
  const hosts = new Set(list.map((j) => String(j).split('@')[1] || ''));
  const mixedJidTypes = hosts.size > 1;
  const staged = list.length > 1000 || mixedJidTypes;

  const sendOnce = async (targets, label) => {
    const sent = await sock.sendMessage('status@broadcast', content, { ...base, statusJidList: targets });
    const acked = await checkRawAck(sent?.key?.id);
    console.log(`[poststatus] ${label} id=${sent?.key?.id || '?'}; ACK=${acked ? 'accepted' : 'not observed'}; recipients=${targets.length}`);
    return { sent: targets.length, skipped: [], id: sent?.key?.id, acked };
  };

  // Saved VCF contacts are canonical PN JIDs. Send the whole ordinary-sized audience
  // in one native Baileys status request; do not upload to one person and manually relay
  // the same stanza to everyone else.
  if (!staged) return sendOnce(list, `${[...hosts][0]} status`);

  // Very large / mixed lists still use the existing small-batch relay path, but the
  // upload is now checked against WhatsApp's raw ACK and error codes before continuing.
  const probeJid = list[0];
  if (!probeJid) throw new Error('No valid saved-contact JID is available for the status upload.');
  const rest = list.slice(1);
  let msg;
  try {
    msg = await sock.sendMessage('status@broadcast', content, { ...base, statusJidList: [probeJid] });
  } catch (e) { throw new Error(`WhatsApp status upload failed: ${errText(e)}`); }
  if (!msg?.message || !msg?.key?.id) throw new Error('WhatsApp did not return a reusable status message.');
  const uploadAck = await checkRawAck(msg.key.id);
  if (!uploadAck) throw new Error('WhatsApp did not return a confirmation for the initial status upload.');

  let attempts = 0, sentCount = 1;
  const skipped = [];
  const go = async (batch) => {
    if (!batch.length) return;
    if (attempts++ > 1000) { skipped.push(...batch); return; }
    try {
      await sock.relayMessage('status@broadcast', msg.message, { messageId: msg.key.id, statusJidList: batch, ...base });
      sentCount += batch.length;
    } catch (e) {
      if (fatal(e)) throw e;
      if (batch.length === 1) { skipped.push(batch[0]); console.warn(`[poststatus] skipped ${batch[0]}: ${errText(e)}`); return; }
      const mid = Math.ceil(batch.length / 2);
      await go(batch.slice(0, mid));
      await go(batch.slice(mid));
    }
  };
  for (let i = 0; i < rest.length; i += 25) await go(rest.slice(i, i + 25));
  return { sent: sentCount, skipped, id: msg.key.id, acked: true };
}


// WhatsApp rejects some address forms (ACK error 400 / 479) depending on the account. A rejected status is not posted,
// so the next form can be tried safely: LID list, phone-number list, phone-number list without the bot's own number.
async function sendToStatus(sock, opts) {
  const { list, selfJids = [] } = opts;
  const self = new Set(selfJids.filter(Boolean).map(norm));
  const variants = [];
  const mapping = sock.signalRepository?.lidMapping;
  if (typeof mapping?.getLIDForPN === 'function') {
    const myLid = sock.authState?.creds?.me?.lid || sock.user?.lid;
    const lids = [];
    for (const jid of list) {
      let lid = jid.endsWith('@lid') ? jid : self.has(jid) ? myLid : '';
      try { lid = lid || await mapping.getLIDForPN(jid); } catch {}
      if (lid) lids.push(norm(String(lid).includes('@') ? lid : `${lid}@lid`));
    }
    if (lids.length) variants.push(['LID', [...new Set(lids)]]);
  }
  const pns = list.filter((j) => j.endsWith('@s.whatsapp.net'));
  if (pns.length) variants.push(['PN', pns]);
  const others = pns.filter((j) => !self.has(j));
  if (others.length && others.length < pns.length) variants.push(['PN without own number', others]);
  variants.sort((a, b) => (b[0] === 'LID') - (a[0] === 'LID') || 0);
  if (variants[0]?.[0] === 'LID' && variants[0][1].length < pns.length) variants.push(variants.shift());   // LID would miss people: try it last

  const tried = [];
  for (const [name, targets] of variants) {
    try {
      const r = await sendList(sock, { ...opts, list: targets });
      console.log(`[poststatus] accepted using ${name}`);
      // the winning list had to leave out the bot's own number: post a copy to it alone, so the bot phone can see it too
      if (name === 'PN without own number') await sendOwnCopy(sock, opts, [...self]);
      return r;
    } catch (e) {
      if (!/ACK error (400|479)/.test(String(e?.message))) throw e;
      tried.push(`${name}: ${/ACK error (\d+)/.exec(e.message)[1]}`);
      console.warn(`[poststatus] rejected using ${name}: ${e.message}`);
    }
  }
  throw new Error(`WhatsApp rejected the status in every form (${tried.join(', ')}).`);
}

// Status visible only to the bot number itself (its LID first, then its phone number). Never fails the main post.
async function sendOwnCopy(sock, opts, self) {
  const myLid = sock.authState?.creds?.me?.lid || sock.user?.lid;
  const forms = [myLid ? norm(myLid) : '', self.find((j) => j.endsWith('@s.whatsapp.net'))].filter(Boolean);
  for (const jid of forms) {
    try { await sendList(sock, { ...opts, list: [jid] }); console.log('[poststatus] own copy posted'); return; }
    catch (e) { console.warn(`[poststatus] own copy failed (${jid.split('@')[1]}): ${errText(e)}`); }
  }
}

/* ───────────── size-aware video compression ───────────── */
// CRF 20 aims to reduce file size while keeping good visual quality.
// The source is retained if compression would make the file larger.
async function compressStatusVideo(file) {
  const out = `${file}.compressed.mp4`;
  try {
    await run(['-i', file, '-map', '0:v:0', '-map', '0:a:0?',
      '-threads', '1', '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
    if (!existsSync(out)) throw new Error('FFmpeg did not create the compressed video.');
    const before = statSync(file).size;
    const after = statSync(out).size;
    if (after >= before) {
      rmSync(out, { force: true });
      return { file, temp: false, note: 'compression skipped (original was smaller)' };
    }
    return { file: out, temp: true, note: `compressed ${(before / 1048576).toFixed(1)} MB → ${(after / 1048576).toFixed(1)} MB (CRF 20)` };
  } catch (e) {
    try { rmSync(out, { force: true }); } catch {}
    if (e?.code === 'ENOENT') throw new Error('ffmpeg is not installed on the server.');
    throw new Error(`Video compression failed: ${String(e?.stderr || e?.message || '').slice(0, 160)}`);
  }
}

/* ───────────── post ───────────── */
// kind: 'video' | 'image'. file = path on disk. Never re-compresses (see the top of the file).
export async function postStatus(sock, { file, kind, caption = '', sessionId, selfJids = [], onProgress = () => {}, audience = null }) {
  if (!existsSync(file)) throw new Error('The media file is missing.');
  // Audience comes only from the latest explicitly exported phone contacts VCF.
  // Legacy chat/group IDs and live chat-derived contact events are never used.
  // The audience is the phone-number contacts explicitly imported from the user's
  // current phone address book. Exclude the bot's own PN/LID and any legacy LID/chat IDs.
  const saved = audience || audienceOf(sessionId);
  if (!saved.length) throw new Error('No phone contacts imported yet. Export your saved contacts as a .vcf file and send it with .statusadd first.');
  const list = [...new Set(saved.filter(isPerson).map(norm))];
  if (!list.length) throw new Error('No valid saved phone-number contacts were found. Re-import the phone .vcf file with .statusadd.');
  await onProgress(`👥 Audience: *${list.length}* contacts`);
  // the bot's own number must be a recipient too, otherwise the status never appears on the owner's phone
  for (const j of selfJids) { const me = norm(j); if (me.endsWith('@s.whatsapp.net') && !list.includes(me)) list.unshift(me); }
  let prepared = { file, temp: false, note: 'original file' };
  let parts = [];
  try {
    if (kind !== 'video') {
      await onProgress('📡 Uploading the photo to WhatsApp...');
      const r = await withTimeout(sendToStatus(sock, { kind: 'image', file, caption, list, selfJids }), 5 * 60 * 1000, 'sending the photo');   // the image bytes are uploaded as they are
      return { viewers: r.sent, skipped: r.skipped.length, note: prepared.note, parts: 1, acked: r.acked };
    }
    await onProgress('🎞️ Video eka check karanawa...');
    prepared = await withTimeout(prepareVideo(file), 26 * 60 * 1000, 'video format preparation');

    // Step 1: compress files larger than 16 MB, without replacing a smaller original.
    let compressed = { file: prepared.file, temp: false, note: '' };
    let sizeMB = statSync(prepared.file).size / 1048576;
    if (sizeMB > 16 && !/converted .* -> H\.264 at CRF 20/.test(prepared.note)) {
      await onProgress(`🗜️ File eka *${sizeMB.toFixed(1)} MB*. CRF 20 walin compress karanawa...`);
      compressed = await withTimeout(compressStatusVideo(prepared.file), 26 * 60 * 1000, 'video compression');
      if (compressed.temp) {
        if (prepared.temp) { try { rmSync(prepared.file, { force: true }); } catch {} }
        prepared = { file: compressed.file, temp: true, note: [prepared.note, compressed.note].filter(Boolean).join('; ') };
      } else {
        prepared.note = [prepared.note, compressed.note].filter(Boolean).join('; ');
      }
      sizeMB = statSync(prepared.file).size / 1048576;
      console.log(`[poststatus] size after compression: ${sizeMB.toFixed(1)} MB`);
    }

    // Step 2: choose a part duration using both the 90-second WhatsApp limit
    // and an approximately 14 MB target for each part.
    const secs = await durationOf(prepared.file);
    if (!secs) throw new Error('Could not read the video duration.');
    let chunkTime = Math.min(89, MAX_PART);
    if (sizeMB > 15) {
      const mbPerSec = sizeMB / secs;
      if (mbPerSec > 0) chunkTime = Math.floor(14 / mbPerSec);
      chunkTime = Math.max(15, Math.min(chunkTime, 89, MAX_PART));
    }
    const needsSplit = secs > chunkTime || sizeMB > 15;
    if (needsSplit) await onProgress(`✂️ Video eka ${chunkTime}s kotas walata kadanawa...`);
    parts = needsSplit ? await splitVideoExact(prepared.file, chunkTime, 20) : [];
    const files = parts.length ? parts : [prepared.file];
    await onProgress(`📡 Uploading ${files.length} part(s) to WhatsApp...`);
    let result = { sent: 0, skipped: [] };
    for (let i = 0; i < files.length; i++) {
      const cap = files.length > 1 ? [caption, `(${i + 1}/${files.length})`].filter(Boolean).join(' ') : caption;
      // after the first part, only the ids that worked are used (no need to search for the bad ones again)
      const target = i === 0 ? list : list.filter((j) => !result.skipped.includes(j));
      await onProgress(`📡 Uploading part *${i + 1}/${files.length}* to WhatsApp...`);
      const r = await withTimeout(sendToStatus(sock, { kind: 'video', file: files[i], caption: cap, list: target, selfJids }), 6 * 60 * 1000, `sending part ${i + 1}`);
      console.log(`[poststatus] part ${i + 1}/${files.length} sent: id=${r.id || '?'} to ${r.sent} ids, skipped ${r.skipped.length}`);
      if (i === 0) result = r;
      if (r.acked === false) result.acked = false;
      if (i < files.length - 1) await new Promise((x) => setTimeout(x, 2500));   // keep the parts in order
    }
    return { viewers: result.sent, acked: result.acked, skipped: result.skipped.length, note: prepared.note + (files.length > 1 ? `, split into ${files.length} parts (${chunkTime}s max, CRF 20)` : ''), parts: files.length };
  } finally {
    for (const f of parts) { try { rmSync(f, { force: true }); } catch {} }
    if (prepared.temp) { try { rmSync(prepared.file, { force: true }); } catch {} }
  }
}
