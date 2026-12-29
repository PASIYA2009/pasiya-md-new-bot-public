// .csong  <WhatsApp channel link> <song name>
// Finds the song on YouTube, then posts to the channel: 1) thumbnail + caption  2) the audio.
// The bot's WhatsApp number must be an ADMIN (or owner) of that channel.
import { ytInfo } from './youtube.js';
import { downloadSongFile } from './pasiya-yt.js';   // download = PASIYA API (same as .song / .play)
import { prepareWAMessageMedia, generateWAMessageFromContent, encodeNewsletterMessage, proto } from './baileys.js';
import { greyFooter } from './grey-footer.js';
import { cleanup } from './downloader.js';
import { lookupInvite } from './channels.js';
import { heavy } from './limiter.js';
import { ffmpegPath } from './ffmpeg.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { readFileSync, existsSync, rmSync, statSync } from 'fs';

const execFileAsync = promisify(execFile);

const LINK_RE = /(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([\w-]+)\S*/i;
const JID_RE = /\b(\d{8,}@newsletter)\b/i;

export function formatDuration(sec) {
  const n = Math.round(Number(sec) || 0);
  if (!n) return 'N/A';
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), r = n % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

// "https://whatsapp.com/channel/0029Vb... Believer" -> { channel: { invite }, query: 'Believer' }
export function parseChannelInput(input) {
  let text = String(input || '');
  let channel = null;
  const link = text.match(LINK_RE);
  if (link) { channel = { invite: link[1] }; text = text.replace(link[0], ' '); }
  else {
    const jid = text.match(JID_RE);
    if (jid) { channel = { jid: jid[1] }; text = text.replace(jid[0], ' '); }
  }
  return { channel, query: text.replace(/\s+/g, ' ').trim() };
}

export async function resolveChannel(sock, channel) {
  if (channel.jid) return { id: channel.jid, name: channel.jid };
  const meta = await lookupInvite(sock, channel.invite);
  if (!meta?.id) throw new Error('Channel not found. Check the channel link.');
  return { id: meta.id, name: meta.name || meta.thread_metadata?.name?.text || 'channel' };
}

async function fetchImage(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
  } catch { return null; }
}

// The song name, artist and duration are ALWAYS in the caption. `customText` (set with .csongcap) is added under them.
export function buildCaption({ title, artist, duration, customText, footer }) {
  return `╭━━━〔 🎵 *NEW SONG* 〕━━━╮\n┃ 🎶 *Song:* ${title}\n┃ 🎤 *Artist:* ${artist}\n┃ ⏱️ *Duration:* ${duration}\n╰━━━━━━━━━━━━━━━━━━━━╯\n\n${(customText || '').trim() || footer}`;
}


// Names the step that failed, so the error says WHERE ("[send audio] ...") instead of a bare library message.
async function step(name, fn) {
  try { return await fn(); }
  catch (e) { const m = String(e?.message || e); if (m.startsWith('[')) throw e; const err = new Error(`[${name}] ${m}`); err.stack = e?.stack; throw err; }
}

// A channel shows a normal audio file / m4a as "You received a channel update but your version of WhatsApp doesn't support it".
// Channels play VOICE-NOTE audio: opus in ogg, sent as ptt. So every song is converted to that first.
async function toChannelVoice(file) {
  const out = `${file}.ptt.ogg`;
  await ff(['-i', file, '-vn', '-map', '0:a:0', '-c:a', 'libopus', '-b:a', '96k', '-ar', '48000', '-ac', '2', '-f', 'ogg', out]);
  if (!existsSync(out) || statSync(out).size < 500) throw new Error('could not convert the song to a voice note');
  return out;
}

// Posts to a channel BY HAND and waits for WhatsApp's answer. Vanilla sendMessage() to a channel never checks the answer, so a refused post
// (bot not an admin, bad media...) looked like "posted" while nothing appeared in the channel. Here a refusal becomes a real error.
// Only if the post could not even be prepared (before anything was sent) the normal sendMessage is tried.
async function sendChannel(sock, jid, spec) {
  spec = greyFooter(spec);   // channel posts are built by hand below
  let sent = false, voice = null;
  try {
    if (spec.audioFile) { voice = await toChannelVoice(spec.audioFile); spec = { ...spec, audioFile: voice, mimetype: 'audio/ogg; codecs=opus' }; }
    let message, mediatype = '';
    if (spec.image || spec.audioFile) {
      const upload = sock.waUploadToServer?.bind(sock);
      if (!upload) throw new Error('upload is not ready');
      if (spec.image) { const m = await prepareWAMessageMedia({ image: spec.image }, { upload, jid }); m.imageMessage.caption = spec.caption; message = { imageMessage: m.imageMessage }; mediatype = 'image'; }
      else { const m = await prepareWAMessageMedia({ audio: readFileSync(spec.audioFile), mimetype: 'audio/ogg; codecs=opus', ptt: true }, { upload, jid }); message = { audioMessage: m.audioMessage }; mediatype = 'ptt'; }
    } else message = { extendedTextMessage: { text: spec.text } };
    const msg = generateWAMessageFromContent(jid, message, { userJid: sock.user?.id });
    const bytes = encodeNewsletterMessage ? encodeNewsletterMessage(msg.message) : proto.Message.encode(msg.message).finish();
    const id = msg.key.id;
    if (typeof sock.sendNode !== 'function') throw new Error('sendNode missing');
    const waiter = typeof sock.waitForMessage === 'function' ? sock.waitForMessage(id, 25000).catch(() => null) : null;
    sent = true;
    await sock.sendNode({ tag: 'message', attrs: { to: jid, id, type: mediatype ? 'media' : 'text' }, content: [{ tag: 'plaintext', attrs: mediatype ? { mediatype } : {}, content: bytes }] });
    if (waiter) {
      const ack = await waiter;
      if (!ack) { const e = new Error('WhatsApp did not answer (timeout). The post may not have been accepted.'); e.final = true; throw e; }
      if (ack.attrs?.error) { const e = new Error(`WhatsApp refused the channel post (error ${ack.attrs.error}). The bot number must be an ADMIN of the channel (open the channel > Admins).`); e.final = true; throw e; }
    }
  } catch (e) {
    if (sent || e.final) throw e;
    console.warn('[csong] hand-made post failed before sending (' + (e?.message || e) + '), using sendMessage');
    const content = spec.image ? { image: spec.image, caption: spec.caption } : spec.audioFile ? { audio: { url: spec.audioFile }, mimetype: 'audio/ogg; codecs=opus', ptt: true } : { text: spec.text };
    await sock.sendMessage(jid, content);
  } finally { if (voice) rm(voice); }
}

export async function postSongToChannel(sock, { channel, query, customText, footer, fallbackImage }) {
  const target = await step('channel', () => resolveChannel(sock, channel));          // fail fast, before any download
  const info = await step('youtube search', () => ytInfo(query));
  const r = await step('download', () => heavy(() => downloadSongFile(info.webpageUrl || query)));
  try {
    const seconds = Number(info.duration) || 0;
    const artist = String(info.artist || info.uploader || 'Unknown').replace(/\s*-\s*Topic$/i, '').trim() || 'Unknown';
    const title = info.title || 'Unknown title';
    const duration = formatDuration(seconds);
    const caption = buildCaption({ title, artist, duration, customText, footer });
    const image = (info.thumbnail && await fetchImage(info.thumbnail)) || fallbackImage;
    await step('send cover', () => sendChannel(sock, target.id, image ? { image, caption } : { text: caption }));
    await step('send audio', () => sendChannel(sock, target.id, { audioFile: r.file, mimetype: 'audio/mp4' }));
    return { channelName: target.name, title, artist, duration };
  } finally { cleanup(r.file); }
}

/* ───────────────────────── .csong with MEDIA (audio / video / document sent or replied to in the bot inbox) ───────────────────────── */

const rm = (f) => { try { if (f && existsSync(f)) rmSync(f, { force: true }); } catch {} };

// mp3 / m4a(mp4) are posted as they are; anything else (ogg, opus, wav, flac, a video...) is converted to m4a first.
function sniffAudio(file) {
  try {
    const b = readFileSync(file).subarray(0, 12);
    if (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
    if (b.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  } catch {}
  return 'other';
}

// ffmpeg prints the tags + duration on stderr ("ffmpeg -i file" always exits with an error, that is fine).
async function probe(file) {
  let info = '';
  try { await execFileAsync(ffmpegPath(), ['-hide_banner', '-i', file], { timeout: 30000 }); }
  catch (e) { info = String(e?.stderr || ''); }
  const tag = (name) => (info.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'im')) || [])[1]?.trim() || '';
  const d = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return { title: tag('title'), artist: tag('artist') || tag('album_artist'), seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0, hasVideo: info.split('\n').some((l) => /Stream #\S+: Video:/i.test(l) && !/attached pic/i.test(l)) };
}

async function ff(args) {
  try { await execFileAsync(ffmpegPath(), ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout: 180000 }); }
  catch (e) { if (e?.code === 'ENOENT') throw new Error('ffmpeg is not installed on the server.'); throw e; }
}

// Posts an audio file the OWNER already has (sent to the bot inbox / replied to) to a channel: 1) cover + caption  2) the audio.
//   file      downloaded media (temp file, deleted by the caller)
//   title     optional: name typed after .csong  |  fileName: name of the document
export async function postMediaToChannel(sock, { channel, file, title, fileName, artist, seconds, customText, footer, fallbackImage }) {
  const target = await step('channel', () => resolveChannel(sock, channel));          // fail fast
  const temps = [];
  try {
    const meta = await probe(file);
    const kind = sniffAudio(file);
    let audioFile = file, mimetype = kind === 'mp3' ? 'audio/mpeg' : 'audio/mp4';
    if (kind === 'other' || meta.hasVideo) {
      // video (or an unsupported audio type): keep only the sound, as AAC in an m4a container
      audioFile = `${file}.m4a`; temps.push(audioFile);
      await ff(['-i', file, '-vn', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', audioFile]);
      mimetype = 'audio/mp4';
    }
    // cover art inside the file (mp3 / m4a tag) -> the thumbnail of the post
    let image = null;
    try {
      const cover = `${file}.cover.jpg`; temps.push(cover);
      await ff(['-i', file, '-an', '-frames:v', '1', '-vf', 'scale=640:-2', cover]);
      if (existsSync(cover) && statSync(cover).size > 500) image = readFileSync(cover);
    } catch {}
    image = image || fallbackImage;

    const name = String(title || meta.title || String(fileName || '').replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/[_]+/g, ' ').trim() || 'Unknown title').trim();
    const by = String(artist || meta.artist || 'Unknown').trim() || 'Unknown';
    const duration = formatDuration(meta.seconds || seconds);
    const caption = buildCaption({ title: name, artist: by, duration, customText, footer });
    await step('send cover', () => sendChannel(sock, target.id, image ? { image, caption } : { text: caption }));
    await step('send audio', () => sendChannel(sock, target.id, { audioFile, mimetype }));
    return { channelName: target.name, channelId: target.id, title: name, artist: by, duration };
  } finally { temps.forEach(rm); }
}
