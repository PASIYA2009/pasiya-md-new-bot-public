// Small file helpers shared by the commands.
// (YouTube downloads go through lib/youtube.js -> PASIYA API + ffmpeg.)
import { existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { tmpSubdir } from './tmp-dir.js';
import { ffmpegPath } from './ffmpeg.js';

const WORK_DIR = tmpSubdir('downloads');

// Any audio file -> WhatsApp voice note (ogg / opus).
export function convertToVoice(inputFile) {
  return new Promise((resolve, reject) => {
    if (!inputFile || !existsSync(inputFile)) return reject(new Error('Audio file for voice conversion was not found.'));
    const out = join(WORK_DIR, `${randomUUID()}.ogg`);
    execFile(ffmpegPath(), ['-y', '-i', inputFile, '-vn', '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1', '-application', 'voip', out],
      { timeout: 120000, maxBuffer: 4 * 1024 * 1024 }, (err, _o, se) => {
        if (err) {
          cleanup(out);
          console.error('[voice] ffmpeg failed:', String(se || err.message).slice(-300));
          return reject(new Error(err.code === 'ENOENT' ? 'ffmpeg is not installed on the server (run npm install to add the bundled one).' : 'Voice conversion failed.'));
        }
        resolve(out);
      });
  });
}

export function cleanup(file) {
  try { if (file && existsSync(file)) unlinkSync(file); } catch (e) { console.warn(`[cleanup] ${e?.message || e}`); }
}
export const cleanupMany = (files = []) => files.forEach(cleanup);
