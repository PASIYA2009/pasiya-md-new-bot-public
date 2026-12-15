// yt-dlp runner.
//
// YouTube changes its anti-bot checks every few weeks, so an OLD yt-dlp is the number one reason for
// "Sign in to confirm you're not a bot". The yt-dlp that youtube-dl-exec downloads at `npm install` time is frozen at the
// build date, so this file keeps its OWN fresh copy:
//   1. the standalone yt-dlp binary (no python needed) is downloaded from the official GitHub releases,
//   2. it is refreshed at most once every 24 hours (the old copy keeps working if GitHub is unreachable),
//   3. if that is impossible (no network / read-only disk) the yt-dlp bundled with youtube-dl-exec is used.
// Set YTDLP_STANDALONE=0 to always use the bundled one.
import youtubeDl from 'youtube-dl-exec';
import { existsSync, mkdirSync, chmodSync, createWriteStream, renameSync, rmSync, statSync } from 'fs';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

const REFRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_FAIL_MS = 15 * 60 * 1000;

let runner = null;
let pending = null;
let validUntil = 0;
let version = '';

const isMusl = () => { try { return existsSync('/lib/ld-musl-x86_64.so.1') || existsSync('/lib/ld-musl-aarch64.so.1'); } catch { return false; } };

function standaloneName() {
  const arm = process.arch === 'arm64';
  if (isMusl()) return arm ? 'yt-dlp_musllinux_aarch64' : 'yt-dlp_musllinux';
  return arm ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
}

function versionOf(file) {
  try { return String(execFileSync(file, ['--version'], { timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).trim(); } catch { return ''; }
}

async function downloadStandalone() {
  const name = standaloneName();
  const dir = join(tmpdir(), 'pasiya-ytdlp');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  const fresh = existsSync(file) && statSync(file).size > 1_000_000 && Date.now() - statSync(file).mtimeMs < REFRESH_MS;
  if (fresh) return file;

  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${name}`;
  console.log(`⬇️ Updating yt-dlp (${name})...`);
  const tmp = `${file}.part`;
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
    if (statSync(tmp).size < 1_000_000) throw new Error('downloaded file is too small');
    chmodSync(tmp, 0o755);
    if (!versionOf(tmp)) throw new Error('the downloaded binary does not run on this host');
    renameSync(tmp, file);
    return file;
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    if (existsSync(file) && statSync(file).size > 1_000_000 && versionOf(file)) {
      console.warn(`⚠️ yt-dlp update failed (${e?.message || e}). Keeping the previous copy.`);
      return file;
    }
    throw e;
  }
}

async function prepare() {
  if (process.platform !== 'linux' || String(process.env.YTDLP_STANDALONE) === '0' || typeof youtubeDl.create !== 'function') return youtubeDl;
  try {
    const file = await downloadStandalone();
    version = versionOf(file);
    console.log(`✅ yt-dlp ready: ${version || 'unknown version'} (standalone)`);
    return youtubeDl.create(file);
  } catch (e) {
    console.error('⚠️ Could not get the standalone yt-dlp, using the bundled one:', e?.message || e);
    return null;
  }
}

async function getRunner() {
  if (runner && Date.now() < validUntil) return runner;
  pending ||= prepare().finally(() => { pending = null; });
  const r = await pending;
  if (r) { runner = r; validUntil = Date.now() + REFRESH_MS; }
  else validUntil = Date.now() + RETRY_AFTER_FAIL_MS;   // do not hammer GitHub on every download
  return runner || youtubeDl;
}

export const ytdlpVersion = () => version || 'bundled';

// yt-dlp is called as a function: ytdlp(url, flags, execaOptions)
export default async function ytdlp(url, flags, options) {
  return (await getRunner())(url, flags, options);
}
