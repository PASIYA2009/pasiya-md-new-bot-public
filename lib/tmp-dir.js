// Picks a writable temp directory. Some hosts (e.g. hostless.cloud) have a read-only or odd /app,
// so ./tmp may not be creatable. Falls back to the OS temp dir, and never throws at import time.
import { mkdirSync, accessSync, constants } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';

const ROOT_CANDIDATES = [
  process.env.TMP_ROOT,
  resolve('./tmp'),
  join(tmpdir(), 'pasiya-md'),
  join('/tmp', 'pasiya-md'),
].filter(Boolean);

function usable(dir) {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return true;
  } catch { return false; }
}

let rootCache;
export function tmpRoot() {
  if (rootCache) return rootCache;
  rootCache = ROOT_CANDIDATES.find(usable) || join(tmpdir(), 'pasiya-md');
  return rootCache;
}

export function tmpSubdir(name) {
  const dir = join(tmpRoot(), name);
  try { mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}
