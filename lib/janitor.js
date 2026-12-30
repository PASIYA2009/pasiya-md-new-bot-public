// Deletes leftover temp files (failed downloads, crashed ffmpeg runs) so the container never fills up.
import { existsSync, readdirSync, statSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpRoot } from './tmp-dir.js';

const DIRS = ['downloads', 'media', 'wa', 'pasiyaapi', 'pasiyayt', 'adult'].map(n => join(tmpRoot(), n));

export function sweepTmp(maxAgeMs = 30 * 60 * 1000) {
  const now = Date.now();
  for (const dir of DIRS) {
    try {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        try { if (now - statSync(p).mtimeMs > maxAgeMs) rmSync(p, { force: true, recursive: true }); } catch {}
      }
    } catch {}
  }
}

export function startJanitor() {
  sweepTmp(5 * 60 * 1000);
  setInterval(() => sweepTmp(), 10 * 60 * 1000).unref?.();
}
