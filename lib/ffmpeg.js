// Finds ffmpeg for EVERY host.
// Order: FFMPEG_PATH env -> ffmpeg installed on the system -> the bundled binary from the "ffmpeg-static" package.
// Some hosts (hostless / pterodactyl style) have no ffmpeg: before this, Facebook audio / document / voice and .song voice failed there.
import { execFileSync } from 'child_process';
import { createRequire } from 'module';

let cached = null;

function works(bin) {
  try { execFileSync(bin, ['-version'], { stdio: 'ignore', timeout: 8000 }); return true; } catch { return false; }
}

export function ffmpegPath() {
  if (cached) return cached;
  const candidates = [process.env.FFMPEG_PATH, 'ffmpeg'];
  try { const st = createRequire(import.meta.url)('ffmpeg-static'); if (st) candidates.push(st); } catch {}
  cached = candidates.filter(Boolean).find(works) || 'ffmpeg';
  console.log(`🎞️ ffmpeg: ${cached}`);
  return cached;
}
