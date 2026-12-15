// @itsliaaa/baileys calls the system "ffmpeg" and "ffprobe" programs when it sends audio / video / stickers
// (thumbnails, waveforms, metadata). Hosts like Hostless / Pterodactyl have neither, so every media message failed.
// This puts the bundled copies (ffmpeg-static + ffprobe-static from npm) on PATH under the names the library expects.
import { mkdirSync, existsSync, symlinkSync, copyFileSync, chmodSync, rmSync } from 'fs';
import { join, delimiter } from 'path';
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';

const require = createRequire(import.meta.url);
const works = (bin) => { try { execFileSync(bin, ['-version'], { stdio: 'ignore', timeout: 8000 }); return true; } catch { return false; } };
const bundled = (pkg, pick) => { try { const v = require(pkg); const p = pick(v); return p && existsSync(p) ? p : null; } catch { return null; } };

try {
  const dir = join(process.env.TMP_ROOT || tmpdir(), 'pasiya-bin');
  mkdirSync(dir, { recursive: true });
  const link = (name, target) => {
    const dest = join(dir, name);
    try { rmSync(dest, { force: true }); } catch {}
    try { symlinkSync(target, dest); } catch { copyFileSync(target, dest); }
    try { chmodSync(dest, 0o755); } catch {}
  };
  const added = [];
  if (!works('ffmpeg')) {
    const p = process.env.FFMPEG_PATH || bundled('ffmpeg-static', (v) => v?.default || v);
    if (p) { link('ffmpeg', p); added.push('ffmpeg'); }
  }
  if (!works('ffprobe')) {
    const p = bundled('ffprobe-static', (v) => v?.path || v?.default?.path);
    if (p) { link('ffprobe', p); added.push('ffprobe'); }
  }
  if (added.length) process.env.PATH = `${dir}${delimiter}${process.env.PATH || ''}`;
  console.log(`🎞️ media tools: ${added.length ? `using bundled ${added.join(' + ')}` : 'system ffmpeg/ffprobe found (or no bundled copy available)'}`);
} catch (e) { console.warn('⚠️ media tools setup failed:', e?.message || e); }
