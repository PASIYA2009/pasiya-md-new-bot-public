import { existsSync, mkdirSync, readFileSync, rmSync, createWriteStream } from 'fs';
import { join, extname } from 'path';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { assertPublicUrl } from './net-guard.js';
import { tmpSubdir } from './tmp-dir.js';
import { ffmpegPath } from './ffmpeg.js';

const execFileAsync = promisify(execFile);
const TMP_DIR = tmpSubdir('media');

const MAX_BYTES = 55 * 1024 * 1024;

function safeName(value) {
  return String(value || 'PASIYA_MD').replace(/[\\/:*?"<>|\x00-\x1F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 70) || 'PASIYA_MD';
}

// Downloads straight to disk (never holds the whole file in RAM) and refuses private/internal addresses.
export async function fetchToFile(url, { extension = '', maxBytes = MAX_BYTES, timeoutMs = 180000 } = {}) {
  let current = String(url);
  let res;
  for (let hop = 0; hop < 6; hop++) {
    await assertPublicUrl(current);
    res = await fetch(current, {
      redirect: 'manual',
      headers: { 'user-agent': 'Mozilla/5.0 PASIYA MD' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      try { await res.body?.cancel(); } catch {}
      res = null;
      continue;
    }
    break;
  }
  if (!res) throw new Error('Too many redirects.');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > maxBytes) throw new Error('File is too large for WhatsApp bot download.');
  const type = res.headers.get('content-type') || 'application/octet-stream';
  const ext = extension || (type.includes('jpeg') ? '.jpg' : type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : type.includes('gif') ? '.gif' : type.includes('mp4') ? '.mp4' : type.includes('pdf') ? '.pdf' : '');
  const disp = res.headers.get('content-disposition') || '';
  const dispName = disp.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1];
  let name = '';
  try { name = dispName ? decodeURIComponent(dispName) : ''; } catch { name = dispName || ''; }

  if (!res.body) throw new Error('Unable to read download stream.');
  const file = join(TMP_DIR, `${randomUUID()}${ext}`);
  let total = 0;
  const cap = new Transform({
    transform(chunk, _enc, cb) {
      total += chunk.length;
      if (total > maxBytes) return cb(new Error('File is too large for WhatsApp bot download.'));
      cb(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(res.body), cap, createWriteStream(file));
    return { file, mime: type, size: total, name, finalUrl: current };
  } catch (e) {
    try { rmSync(file, { force: true }); } catch {}
    throw e;
  }
}

export async function convertWithFfmpeg(input, outputExt, argsBuilder) {
  const output = join(TMP_DIR, `${randomUUID()}.${outputExt.replace(/^\./, '')}`);
  const args = argsBuilder(output);
  try {
    await execFileAsync(ffmpegPath(), ['-y', '-i', input, ...args], { timeout: 180000, maxBuffer: 1024 * 1024 });
  } catch (e) {
    try { rmSync(output, { force: true }); } catch {}
    if (e?.code === 'ENOENT') throw new Error('ffmpeg is not installed on the server.');
    throw new Error('Conversion failed (unsupported or corrupted file).');
  }
  if (!existsSync(output)) throw new Error('FFmpeg did not create the output file.');
  return output;
}

export async function makeSticker(input) {
  return convertWithFfmpeg(input, 'webp', output => [
    '-vf', "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba",
    '-vcodec', 'libwebp', '-lossless', '0', '-q:v', '70', '-loop', '0', '-an', output
  ]);
}

export async function convertMedia(input, format) {
  const f = String(format || '').toLowerCase().replace(/^\./, '');
  const audio = ['mp3', 'm4a', 'wav', 'ogg', 'opus'].includes(f);
  const video = ['mp4', 'webm', 'mkv', 'mov'].includes(f);
  const image = ['jpg', 'jpeg', 'png', 'webp'].includes(f);
  if (!audio && !video && !image) throw new Error('Supported formats: mp3, m4a, wav, ogg, opus, mp4, webm, mkv, mov, jpg, png, webp');
  return convertWithFfmpeg(input, f === 'jpeg' ? 'jpg' : f, output => {
    if (audio) return ['-vn', ...(f === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', '192k'] : f === 'opus' || f === 'ogg' ? ['-c:a', 'libopus', '-b:a', '96k'] : f === 'wav' ? [] : ['-c:a', 'aac', '-b:a', '192k']), output];
    if (video) return ['-threads', '1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', output];
    return ['-frames:v', '1', output];
  });
}

export function cleanupMedia(file) {
  try { if (file && existsSync(file)) rmSync(file, { force: true }); } catch {}
}

export function fileBuffer(file) { return readFileSync(file); }
export function baseName(file) { return safeName(file.split('/').pop()?.replace(extname(file), '')); }
