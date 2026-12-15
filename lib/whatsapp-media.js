import { ffmpegPath } from './ffmpeg.js';
import { existsSync, mkdirSync, rmSync, createWriteStream, statSync, readFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { pipeline } from 'stream/promises';
import { downloadContentFromMessage } from './baileys.js';
import { tmpSubdir } from './tmp-dir.js';

const execFileAsync = promisify(execFile);
const TMP_DIR = tmpSubdir('wa');
const MAX_WA_BYTES = 60 * 1024 * 1024;

const WRAPPERS = ['ephemeralMessage', 'documentWithCaptionMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'editedMessage', 'deviceSentMessage', 'associatedChildMessage', 'groupMentionedMessage', 'botInvokeMessage'];
const MEDIA_NODES = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage', 'ptvMessage'];   // ptv = round video note
const typeOfNode = (node) => (node === 'ptvMessage' ? 'video' : node.replace('Message', ''));

// Peels the wrapper layers WhatsApp puts around messages (disappearing chats, view-once, messages sent from the owner's other device, captions...).
export function unwrap(m) {
  let cur = m;
  for (let i = 0; i < 8 && cur; i++) {
    let inner = null;
    for (const w of WRAPPERS) if (cur[w]?.message) { inner = cur[w].message; break; }
    if (!inner) break;
    cur = inner;
  }
  return cur || null;
}

// WhatsApp keeps inventing new wrappers (view-once v2 extension, associated child messages...). When the known ones do not lead to a
// media node, search the whole message tree for it instead of giving up.
export function deepFindMedia(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6 || obj instanceof Uint8Array) return null;
  for (const node of MEDIA_NODES) if (obj[node] && typeof obj[node] === 'object') return { node, content: obj[node] };
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !(v instanceof Uint8Array)) { const r = deepFindMedia(v, depth + 1); if (r) return r; }
  }
  return null;
}

// true when the message (or any wrapper level) is a view-once message
export function isViewOnceMessage(message) {
  // STRICT: only a real view-once wrapper (viewOnceMessage / V2 / V2Extension) on the message's own wrapper chain, or the media node itself
  // flagged viewOnce:true. The old version searched the WHOLE message tree, which could flag ordinary photos / videos as view-once.
  let cur = message?.message;
  for (let i = 0; i < 8 && cur && typeof cur === 'object'; i++) {
    if (cur.viewOnceMessage || cur.viewOnceMessageV2 || cur.viewOnceMessageV2Extension) return true;
    for (const n of MEDIA_NODES) if (cur[n] && cur[n].viewOnce === true) return true;
    let inner = null;
    for (const w of WRAPPERS) if (cur[w]?.message) { inner = cur[w].message; break; }
    if (!inner) break;
    cur = inner;
  }
  return false;
}

export function getContextInfo(message) {
  const m = unwrap(message?.message);
  if (!m) return null;
  return m.extendedTextMessage?.contextInfo || m.imageMessage?.contextInfo || m.videoMessage?.contextInfo || m.ptvMessage?.contextInfo ||
    m.documentMessage?.contextInfo || m.audioMessage?.contextInfo || m.stickerMessage?.contextInfo || null;
}

export function getQuotedMessage(message) {
  const ctx = getContextInfo(message);
  if (!ctx?.quotedMessage) return null;
  return { message: unwrap(ctx.quotedMessage), participant: ctx.participant || '', stanzaId: ctx.stanzaId || '' };
}

export function getMediaMessage(message) {
  const m = unwrap(message?.message);
  if (!m) return null;
  for (const node of MEDIA_NODES) if (m[node]) return { content: m[node], type: typeOfNode(node), node };
  const quoted = getQuotedMessage(message);
  if (quoted?.message) {
    for (const node of MEDIA_NODES) if (quoted.message[node]) return { content: quoted.message[node], type: typeOfNode(node), node, quoted: true, participant: quoted.participant, stanzaId: quoted.stanzaId };
  }
  // unknown wrapper: look through the whole message (the context info is skipped, so a quoted media is not mistaken for the message itself)
  const { messageContextInfo, ...own } = message?.message || {};
  const deep = deepFindMedia(own);
  if (deep) return { content: deep.content, type: typeOfNode(deep.node), node: deep.node };
  return null;
}

const hasSource = (c) => Boolean(c?.url || c?.directPath);
const describe = (c) => `url=${Boolean(c?.url)} directPath=${Boolean(c?.directPath)} mediaKey=${Boolean(c?.mediaKey)} fileEncSha256=${Boolean(c?.fileEncSha256)} fileLength=${c?.fileLength || 0}`;

async function saveStream(content, type, file) {
  const stream = await downloadContentFromMessage(content, type);
  await pipeline(stream, createWriteStream(file));
  if (!existsSync(file) || statSync(file).size === 0) throw new Error('empty download');
}

// Asks the phone to upload the media again (needs the media key). Works for expired links; a view-once that was already opened on the phone is gone for good.
async function refreshMedia(sock, message, media) {
  if (typeof sock?.updateMediaMessage !== 'function' || !media.content?.mediaKey) return null;
  const target = media.quoted
    ? { key: { remoteJid: message?.key?.remoteJid, id: media.stanzaId, participant: media.participant || undefined, fromMe: false }, message: { [media.node]: media.content } }
    : message;
  const updated = await Promise.race([sock.updateMediaMessage(target), new Promise((_, rej) => setTimeout(() => rej(new Error('re-upload request timed out')), 25000))]);
  return getMediaMessage(updated)?.content || null;
}

export async function downloadWhatsAppMedia(sock, message, maxBytes = MAX_WA_BYTES) {
  const media = getMediaMessage(message);
  if (!media) throw new Error('Reply to an image, video, audio or document, or send the media with the command.');
  if (Number(media.content?.fileLength || 0) > maxBytes) throw new Error(`That file is too large for the bot (limit ${Math.round(maxBytes / 1048576)} MB).`);
  const file = join(TMP_DIR, randomUUID());
  let content = media.content;
  try {
    if (!hasSource(content)) {
      // "No valid media URL or directPath present in message": the message carries no download address (a quoted view-once, or a stripped copy).
      console.warn(`[media] no download address (${media.type}${media.quoted ? ', quoted' : ''}): ${describe(content)}`);
      const fresh = await refreshMedia(sock, message, media).catch((e) => { console.warn('[media] re-upload request failed:', e?.message || e); return null; });
      if (!hasSource(fresh)) throw new Error('This media has no download data left. A view-once that was already opened (or that arrived while the bot was offline) cannot be recovered.');
      content = fresh;
    }
    try { await saveStream(content, media.type, file); }
    catch (first) {
      // expired link (404 / 410 / 403): ask the phone for a fresh copy once, then retry
      const fresh = /40[134]|410|expired|not found|gone|forbidden/i.test(String(first?.message)) ? await refreshMedia(sock, message, { ...media, content }).catch(() => null) : null;
      if (!hasSource(fresh)) throw first;
      await saveStream(fresh, media.type, file);
    }
    return { file, type: media.type, content };
  } catch (e) {
    try { rmSync(file, { force: true }); } catch {}
    throw new Error(`Could not download that media (${e?.message || 'expired or view-once already opened'}).`);
  }
}

export async function videoToSticker(input, o = { fps: 12, q: 65, t: 6, size: 512 }) {
  const output = `${input}.webp`;
  try {
    await execFileAsync(ffmpegPath(), ['-y', '-i', input, '-t', String(o.t), '-vf', `fps=${o.fps},scale=${o.size}:${o.size}:force_original_aspect_ratio=decrease,pad=${o.size}:${o.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`, '-threads', '1', '-c:v', 'libwebp', '-q:v', String(o.q), '-loop', '0', '-an', output], { timeout: 120000 });
  } catch (e) {
    try { rmSync(output, { force: true }); } catch {}
    if (e?.code === 'ENOENT') throw new Error('ffmpeg is not installed on the server.');
    throw new Error('Could not turn that file into a sticker.');
  }
  return output;
}

// WhatsApp shows an EMPTY sticker when an animated sticker is bigger than ~500 KB (the old code made a 6 s animation even from a photo).
//   photo  -> ONE static 512x512 WebP (sharp)
//   video  -> animated WebP, re-encoded smaller until it fits
const MAX_STICKER = 480 * 1024;
function isStillImage(file) {   // PNG / JPEG / WEBP / BMP by magic bytes (temp files have no extension)
  try {
    const b = readFileSync(file).subarray(0, 16);
    return (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0xff && b[1] === 0xd8) || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') || (b[0] === 0x42 && b[1] === 0x4d);
  } catch { return false; }
}
export async function toSticker(input) {
  if (isStillImage(input)) {
    const output = `${input}.webp`;
    try {
      const sharp = (await import('sharp')).default;
      sharp.cache(false); sharp.concurrency(1);   // low RAM / CPU
      await sharp(input, { animated: false }).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 85 }).toFile(output);
      return output;
    } catch (e) { console.warn('sharp sticker failed, using ffmpeg:', e?.message || e); }
    try {   // one single frame, never an animation
      await execFileAsync(ffmpegPath(), ['-y', '-i', input, '-frames:v', '1', '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba', '-threads', '1', '-c:v', 'libwebp', '-q:v', '80', '-an', output], { timeout: 60000 });
      if (statSync(output).size > 100) return output;
    } catch (e) { console.warn('ffmpeg still sticker failed:', e?.message || e); }
    try { rmSync(output, { force: true }); } catch {}
  }
  const tries = [{ fps: 12, q: 55, t: 6, size: 512 }, { fps: 10, q: 40, t: 5, size: 480 }, { fps: 8, q: 30, t: 4, size: 400 }, { fps: 6, q: 20, t: 3, size: 320 }];
  for (const x of tries) {
    const output = await videoToSticker(input, x);
    const size = statSync(output).size;
    if (size > 100 && size <= MAX_STICKER) return output;
    try { rmSync(output, { force: true }); } catch {}
  }
  throw new Error('Could not make a sticker from that file (video too long / heavy, or not an image).');
}

export function cleanupWa(file) { try { if (file && existsSync(file)) rmSync(file, { force: true }); } catch {} }

// ---------- AUDIO STICKER (.asticker) ----------
// A WhatsApp "audio sticker" is a stickerMessage that carries an audioMessage. From a video (with sound) we make:
//   animated WebP (<= ~480 KB, same size tries as toSticker) + the SAME seconds of audio as an opus voice note (ogg).
export async function videoToAudioSticker(input) {
  // Longest clip first (STICKER_MAX_SECONDS, default 20, 3-60). For each duration the quality / size drops step by step until the WebP
  // fits in ~480 KB (WhatsApp shows an EMPTY sticker above ~500 KB); only then the duration gets shorter.
  const MAXT = Math.min(60, Math.max(3, Number(process.env.STICKER_MAX_SECONDS) || 20));
  const tiers = [{ fps: 12, q: 55, size: 512 }, { fps: 10, q: 40, size: 400 }, { fps: 8, q: 30, size: 320 }, { fps: 6, q: 20, size: 256 }, { fps: 5, q: 15, size: 224 }];
  const durations = [...new Set([MAXT, 30, 20, 15, 10, 8, 6, 4, 3].filter((t) => t <= MAXT))].sort((a, b) => b - a);
  const tries = durations.flatMap((t) => tiers.map((x) => ({ ...x, t })));
  let sticker = null, used = null;
  for (const x of tries) {
    const out = await videoToSticker(input, x);
    const size = statSync(out).size;
    if (size > 100 && size <= MAX_STICKER) { sticker = out; used = x; break; }
    try { rmSync(out, { force: true }); } catch {}
  }
  if (!sticker) throw new Error('Could not make a sticker from that video (too heavy). Try a shorter video.');
  const audio = `${input}.opus.ogg`;
  try {
    await execFileAsync(ffmpegPath(), ['-y', '-i', input, '-t', String(used.t), '-vn', '-map', '0:a:0', '-c:a', 'libopus', '-b:a', '48k', '-ar', '48000', '-ac', '1', '-f', 'ogg', audio], { timeout: 120000 });
    if (!existsSync(audio) || statSync(audio).size < 200) throw new Error('empty audio');
  } catch (e) {
    try { rmSync(audio, { force: true }); } catch {}
    try { rmSync(sticker, { force: true }); } catch {}
    throw new Error('That video has no audio, so an audio sticker cannot be made. Reply to a video that has sound.');
  }
  return { sticker, audio, seconds: used.t };
}
