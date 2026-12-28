// Auto answer for voice / video calls, per linked number (everything is OFF by default).
// When one of the listed numbers calls and nobody answers or declines it within 15 seconds, the bot answers,
// plays the saved audio / video and hangs up. Calls are handled by "baileys-voip" (needs baileys 7.2+).
//   Env: AUTO_CALL_DELAY_MS (default 15000), CALL_RELAY = udp | webrtc (default: udp for Android logins)
import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'fs';
import { join } from 'path';
import { getSettings, updateSettings } from './settings.js';
import { currentSession, currentSessionId, runInSession } from './session-context.js';
import { fetchToFile, cleanupMedia } from './media.js';
import { uploadToPone } from './pone.js';
import { ffmpegPath } from './ffmpeg.js';
import { tmpSubdir } from './tmp-dir.js';
import { phoneOf } from './jid.js';
import { LIB_NAME } from './baileys.js';

export const MAX_SOURCE_BYTES = 100 * 1024 * 1024;   // file sent by the owner
const MAX_STORED_BYTES = 40 * 1024 * 1024;           // converted file (5 minutes of video is about 22 MB)
export const MAX_SECONDS = 300;                       // 5 minutes
export const MAX_NUMBERS = 20;
export const VIDEO = { width: 480, height: 640, fps: 15 };
const delayMs = () => Number(process.env.AUTO_CALL_DELAY_MS) || 15000;
const DIR = tmpSubdir('calls');

/* ── numbers ── */
export function cleanNumber(input) {
  let n = String(input || '').replace(/\D/g, '');
  if (n.length === 10 && n.startsWith('0')) n = `94${n.slice(1)}`;   // 077xxxxxxx -> 9477xxxxxxx
  return n.length >= 9 && n.length <= 15 ? n : '';
}
export const callNumbers = () => String(getSettings().callNumbers || '').split(',').filter(Boolean);
export const saveNumbers = (list) => updateSettings({ callNumbers: [...new Set(list)].join(',') });

/* ── media ── */
const ffmpeg = (args) => new Promise((resolve, reject) => {
  execFile(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 900000, maxBuffer: 4 * 1024 * 1024 },
    (err, _out, se) => (err ? reject(new Error(String(se || err.message).trim().slice(-200))) : resolve()));
});
const pathFor = (url, ext) => join(DIR, `${createHash('sha256').update(url).digest('hex').slice(0, 24)}.${ext}`);
const temp = (ext) => join(DIR, `${randomUUID()}.${ext}`);

// type 'audio' | 'video' : converts the file once, uploads it to Pone.rs and saves the link for this number.
export async function setCallMedia(type, input) {
  const url = await convertCallMedia(type, input, currentSessionId());
  const key = type === 'video' ? 'callVideo' : 'callAudio';
  const previous = getSettings()[key];
  updateSettings({ [key]: url });
  if (previous && previous !== url) for (const ext of type === 'video' ? ['mp4', 'h264'] : ['m4a']) rmSync(pathFor(previous, ext), { force: true });
  return url;
}

// Convert + upload only (saves nothing): also used by the web panel.
export async function convertCallMedia(type, input, sessionId) {
  const video = type === 'video';
  const out = temp(video ? 'mp4' : 'm4a');
  const { width, height, fps } = VIDEO;
  try {
    await ffmpeg(video
      ? ['-i', input, '-t', String(MAX_SECONDS), '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps},format=yuv420p`,
        '-c:v', 'libx264', '-profile:v', 'baseline', '-level:v', '3.1', '-preset', 'veryfast', '-bf', '0', '-g', String(fps), '-b:v', '500k', '-maxrate', '500k', '-bufsize', '250k',
        '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-movflags', '+faststart', out]
      : ['-i', input, '-t', String(MAX_SECONDS), '-vn', '-c:a', 'aac', '-b:a', '64k', '-ac', '1', out]);
    const url = await uploadToPone(readFileSync(out), `call-${type}-${sessionId}.${video ? 'mp4' : 'm4a'}`, video ? 'video/mp4' : 'audio/mp4');
    copyFileSync(out, pathFor(url, video ? 'mp4' : 'm4a'));   // no download needed when the call comes
    return url;
  } finally { rmSync(out, { force: true }); }
}

async function localCopy(url, ext) {
  const file = pathFor(url, ext);
  if (existsSync(file)) return file;
  const got = await fetchToFile(url, { extension: `.${ext}`, maxBytes: MAX_STORED_BYTES, timeoutMs: 120000 });
  try {
    await ffmpeg(['-i', got.file, '-t', '1', '-f', 'null', '-']).catch(() => { throw new Error('the saved link did not return a playable file'); });
    copyFileSync(got.file, file);
  } finally { cleanupMedia(got.file); }
  return file;
}

// What to play: video calls use ONLY the call video, voice calls ONLY the call audio.
// -> { audio, video } (local files; video = raw H.264 that can be sent as it is)
export async function prepareMedia(isVideo, settings) {
  const { callAudio, callVideo } = settings;
  if (!isVideo) return callAudio ? { audio: await localCopy(callAudio, 'm4a'), video: '' } : null;
  if (!callVideo) return null;
  const mp4 = await localCopy(callVideo, 'mp4');
  const h264 = pathFor(callVideo, 'h264');
  if (!existsSync(h264)) {
    const part = temp('h264');
    await ffmpeg(['-i', mp4, '-an', '-c:v', 'copy', '-bsf:v', 'h264_mp4toannexb,h264_metadata=aud=insert', '-f', 'h264', part]);
    renameSync(part, h264);
  }
  return { audio: mp4, video: h264 };
}

export const hasMedia = (isVideo, s) => Boolean(isVideo ? s.callVideo : s.callAudio);

/* ── calls ── */
const bots = new Map();   // session id -> { sock, ctx, android, manager, waiting, busy, starting }
const loadVoip = () => import('baileys-voip');
let voipLoader = loadVoip;
export const setVoipLoader = (fn) => { voipLoader = fn || loadVoip; };   // used by tests

// What happened to the last calls, shown by ".autocall check" (so nobody has to dig through server logs).
function note(bot, text) {
  bot.events.push(`${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Colombo' })}  ${text}`);
  if (bot.events.length > 10) bot.events.shift();
  console.log(`📞 [${bot.ctx?.id || 'main'}] ${text}`);
}

export async function callReport() {
  const s = getSettings();
  const bot = bots.get(currentSessionId());
  let library = '✅ installed';
  try { await voipLoader(); } catch (e) { library = `❌ not loaded - run *npm install* and restart (${String(e?.message || e).slice(0, 120)})`; }
  const mark = (ok, yes, no) => (ok ? `✅ ${yes}` : `❌ ${no}`);
  const lines = [
    `WhatsApp library: ${LIB_NAME}`,
    `Call add-on: ${library}`,
    `Call handler: ${bot?.manager ? '✅ running' : `❌ not running${bot?.error ? ` (${bot.error.slice(0, 150)})` : !bot ? ' (restart the bot)' : ''}`}`,
    `Voice: ${mark(s.autoVoiceCall, 'ON', 'OFF (.autocall voice on)')} | audio ${mark(s.callAudio, 'set', 'not set')}`,
    `Video: ${mark(s.autoVideoCall, 'ON', 'OFF (.autocall video on)')} | video ${mark(s.callVideo, 'set', 'not set')}`,
    `Mode: ${{ numbers: 'Selected numbers only', groups: 'Group calls only', public: 'All incoming calls' }[s.callMode] || 'Selected numbers only'}`,
    `Numbers: ${callNumbers().join(', ') || (s.callMode === 'numbers' ? '❌ none (.autocall add 947XXXXXXXX)' : 'not required in this mode')}`
  ];
  return `${lines.join('\n')}\n\n*Last calls:*\n${bot?.events.length ? bot.events.join('\n') : 'No call signal has reached the bot since it started.'}`;
}

function detach(bot) {
  for (const w of bot.waiting.values()) clearTimeout(w.timer);
  bot.waiting.clear();
  const m = bot.manager;
  bot.manager = null;
  if (m) Promise.resolve().then(() => m.destroy()).catch(() => {});
}

// Called (inside the session) every time a number connects.
export async function registerCallSocket(sock, { android = true } = {}) {
  const sid = currentSessionId();
  const old = bots.get(sid);
  if (old?.sock === sock) return syncAutoCall();
  if (old) detach(old);
  const bot = { sock, ctx: currentSession(), android, manager: null, waiting: new Map(), busy: false, starting: null, error: '', events: old?.events || [] };
  bots.set(sid, bot);
  // every call WhatsApp delivers is recorded, whether or not it can be answered
  sock.ws?.on?.('CB:call', (node) => { if (bots.get(sid) === bot && Array.isArray(node?.content) && node.content.some((c) => c?.tag === 'offer')) note(bot, '📲 call signal received from WhatsApp'); });
  return syncAutoCall();
}

// Starts / stops call handling to match this number's settings. Returns an error text when it cannot start.
export async function syncAutoCall() {
  const sid = currentSessionId();
  const bot = bots.get(sid);
  if (!bot) return '';
  const s = getSettings();
  if (!s.autoVoiceCall && !s.autoVideoCall) { if (!bot.busy) detach(bot); return ''; }
  // fetch the saved files now, so a long one is already on disk when the call comes
  for (const isVideo of [false, true]) if (isVideo ? s.autoVideoCall : s.autoVoiceCall) prepareMedia(isVideo, s).catch((e) => console.error('📞 call media could not be prepared:', e?.message || e));
  if (bot.manager) return '';
  bot.starting ||= (async () => {
    const voip = await voipLoader();
    process.env.FFMPEG_PATH ||= ffmpegPath();
    const relay = String(process.env.CALL_RELAY || (bot.android ? 'udp' : 'webrtc')).toLowerCase();
    // Try the expected relay type first and the other one if it cannot be opened.
    const udp = voip.createUdpDialer?.({ timeoutMs: 8000 });
    const webrtc = voip.createNodeDatachannelDialer?.({ timeoutMs: 8000 });
    const order = (relay === 'udp' ? [udp, webrtc] : [webrtc, udp]).filter(Boolean);
    const manager = voip.createCallManager(withSessionRepair(bot.sock, (t) => note(bot, t)), order.length ? { dialRelay: withFallback(order, (t) => note(bot, t)) } : {});
    if (bots.get(sid) !== bot) { await manager.destroy?.(); return; }
    bot.manager = manager;
    const inBot = (fn) => (bot.ctx ? runInSession(bot.ctx, fn) : fn());
    const cancel = (id) => { const w = bot.waiting.get(id); if (w) { clearTimeout(w.timer); bot.waiting.delete(id); } };
    manager.on('incoming', (offer) => Promise.resolve(inBot(() => onIncoming(voip, bot, offer))).catch((e) => console.error(`📞 [${sid}] auto call failed:`, e?.message || e)));
    manager.on('missed', (id) => { if (bot.waiting.has(id)) note(bot, 'cancelled: the caller hung up before 15 s'); cancel(id); });
    manager.on('endedElsewhere', (id) => { if (bot.waiting.has(id)) note(bot, 'cancelled: answered / declined on the phone'); cancel(id); });
    manager.on('error', (e) => note(bot, `❌ call error: ${String(e?.message || e).slice(0, 150)}`));
    console.log(`📞 [${sid}] auto call answer is ready (relay: ${relay}).`);
  })().finally(() => { bot.starting = null; });
  try { await bot.starting; bot.error = ''; return ''; }
  catch (e) { bot.error = String(e?.message || e); note(bot, `❌ call handler could not start: ${bot.error.slice(0, 150)}`); return bot.error; }
}

export function withFallback(dialers, log = () => {}) {
  return async (endpoint, events) => {
    let last;
    for (const [i, dial] of dialers.entries()) {
      let open = false;
      try {
        // a failed attempt must not tell the call that the relay closed
        const channel = await dial(endpoint, { onPacket: (p) => events.onPacket(p), onClose: (r) => { if (open) events.onClose(r); } });
        open = true;
        return channel;
      } catch (e) { last = e; if (i < dialers.length - 1) log(`relay failed (${String(e?.message || e).slice(0, 80)}), trying the other type`); }
    }
    events.onClose(last?.message);
    throw last;
  };
}

// "callKey decrypt failed: SessionNotFound": the bot has no usable Signal session for the caller's phone.
//  1) a session still stored under the phone-number address is moved to the LID address and tried again;
//  2) otherwise a new session is built and a short message is sent over it, so the caller's phone switches to it
//     and the NEXT call can be answered (this one cannot: its key was made for the lost session).
const repaired = new Map();   // caller jid -> time of the last repair
export function withSessionRepair(sock, log = () => {}) {
  const repo = sock.signalRepository;
  if (!repo?.decryptMessage) return sock;
  const missing = (e) => /SessionNotFound|no session|session record/i.test(String(e?.message || e));
  const decryptMessage = async (args) => {
    try { return await repo.decryptMessage(args); }
    catch (e) {
      if (!missing(e)) throw e;
      const { jid } = args;
      let pn = '';
      try { if (String(jid).endsWith('@lid')) pn = await repo.lidMapping.getPNForLID(jid); } catch {}
      if (pn) {
        try { await repo.migrateSession(pn, jid); return await repo.decryptMessage(args); } catch {}
      }
      if (Date.now() - (repaired.get(jid) || 0) > 60000) {
        repaired.set(jid, Date.now());
        try {
          await sock.assertSessions([jid], true);
          const chat = String(pn || jid).replace(/:\d+@/, '@');
          await sock.sendMessage(chat, { text: '📞 I could not answer that call. Please call again in a few seconds.' });
          log(`🔧 no encryption session with ${chat.split('@')[0]}: made a new one. Call again`);
        } catch (err) { log(`❌ session repair failed: ${String(err?.message || err).slice(0, 100)}`); }
      }
      throw e;
    }
  };
  return Object.create(sock, { signalRepository: { value: { ...repo, decryptMessage }, enumerable: true } });
}

export const hasCallBot = (id) => bots.has(id);
// Web-panel changes arrive through the store refresh: start / stop call handling to match them.
export const syncAllCalls = () => Promise.all([...bots.values()].map((b) => (b.ctx ? runInSession(b.ctx, syncAutoCall) : syncAutoCall()).catch?.(() => {})));

const wanted = (s, offer) => (offer.isVideo ? s.autoVideoCall : s.autoVoiceCall);

async function onIncoming(voip, bot, offer) {
  const s = getSettings();
  const mode = ['numbers', 'groups', 'public'].includes(s.callMode) ? s.callMode : 'numbers';
  const isGroup = Boolean(offer.isGroup);
  const kind = offer.isVideo ? 'video' : 'voice';
  if (mode === 'groups' && !isGroup) return note(bot, `ignored: ${kind} call is not a group call`);
  if (mode === 'numbers' && isGroup) return note(bot, 'ignored: group call (mode is selected numbers only)');
  if (!wanted(s, offer)) return note(bot, `ignored: ${kind} call answer is OFF`);
  if (!hasMedia(offer.isVideo, s)) return note(bot, `ignored: no ${offer.isVideo ? 'video' : 'audio'} saved for ${kind} calls`);
  let phone = '';
  if (!isGroup && mode === 'numbers') {
    phone = await phoneOf(bot.sock, offer.callerPn, offer.caller);
    if (!phone) return note(bot, `ignored: could not find the caller's phone number (id ${offer.caller})`);
    if (!callNumbers().includes(phone)) return note(bot, `ignored: ${phone} is not in the number list`);
  }
  const from = isGroup ? 'group call' : (phone || (mode === 'public' ? 'public caller' : 'caller'));
  note(bot, `${kind} ${from}: answering in ${Math.round(delayMs() / 1000)} s`);
  const ready = prepareMedia(offer.isVideo, s).catch((e) => { console.error('📞 call media could not be prepared:', e?.message || e); return null; });
  const manager = bot.manager;
  const timer = setTimeout(() => {
    bot.waiting.delete(offer.id);
    const run = () => answer(voip, bot, manager, offer, ready);
    Promise.resolve(bot.ctx ? runInSession(bot.ctx, run) : run()).catch((e) => note(bot, `❌ answering failed: ${String(e?.message || e).slice(0, 150)}`));
  }, delayMs());
  bot.waiting.set(offer.id, { timer });
}

async function answer(voip, bot, manager, offer, ready) {
  const s = getSettings();
  if (!wanted(s, offer)) return note(bot, 'not answered: it was switched off');
  if (bot.busy) return note(bot, 'not answered: already on another call');
  if (manager !== bot.manager || !manager.ringing.has(offer.id)) return note(bot, 'not answered: the call was no longer ringing');
  const media = await ready;
  if (!media) return note(bot, '❌ not answered: the saved file could not be loaded (set it again)');
  if (bot.busy || !manager.ringing.has(offer.id)) return note(bot, 'not answered: the call was no longer ringing');
  bot.busy = true;
  let call = null;
  const players = [];
  try {
    const withVideo = Boolean(offer.isVideo && media.video);
    call = await offer.accept(withVideo ? { video: true, fps: VIDEO.fps } : {});
    note(bot, 'answered, connecting...');
    await voip.entersState(call, voip.CallStatus.Active, 30000);
    note(bot, '✅ connected, playing');
    const audio = voip.createAudioPlayer({ behaviors: { noSubscriber: 'stop' } });
    audio.on('error', (e) => console.error('📞 call audio:', e?.message || e));
    call.subscribe(audio);
    players.push([audio, voip.AudioPlayerStatus.Idle]);
    if (withVideo) {
      const video = voip.createVideoPlayer({ behaviors: { noSubscriber: 'stop' } });
      video.on('error', (e) => console.error('📞 call video:', e?.message || e));
      call.subscribe(video);
      players.push([video, voip.VideoPlayerStatus.Idle]);
      video.play(voip.createVideoResource(media.video, { ...VIDEO, inputType: voip.VideoStreamType.H264 }));
    }
    audio.play(voip.createAudioResource(media.audio));
    const finished = Promise.all(players.map(([p, idle]) => voip.entersState(p, idle, (MAX_SECONDS + 10) * 1000).catch(() => {})));
    const hungUp = voip.entersState(call, voip.CallStatus.Ended, (MAX_SECONDS + 15) * 1000).catch(() => {});
    await Promise.race([finished, hungUp]);
  } finally {
    for (const [p] of players) p.stop();
    try { await call?.hangup(); } catch {}
    bot.busy = false;
    await syncAutoCall();   // it may have been switched off during the call
  }
}
