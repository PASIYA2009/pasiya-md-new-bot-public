// Sync-style JSON store with write-through to Firebase (Railway disk is ephemeral).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { fbGet, fbSet, fbPatch } from './firebase.js';

const cache = new Map();
const timers = new Map();
const pending = new Map();

function localPath(name) { return `./data/${name}.json`; }

const patches = new Map();   // name -> keys changed here and not yet saved
const loaded = new Set();   // stores that were successfully loaded at least once

// IMPORTANT (bug fix): this is called every 15 s to pull web-panel changes. When Firebase had a hiccup the old code
// replaced the in-memory settings with an OLD local file or with {} -> status react / auto features switched OFF "randomly".
// Now: a failed read, or a read while a local change is still waiting to be saved, never overwrites what is in memory.
export async function loadStore(name, defaults) {
  if (loaded.has(name) && pending.has(name)) return cache.get(name);   // our own newer change is still being saved
  let data = null, ok = false;
  try { data = await fbGet(`data/${name}`); ok = true; } catch (e) { console.error(`⚠️ Firebase load ${name} failed:`, e?.message || e); }
  if (!ok && loaded.has(name)) return cache.get(name);                // keep the last good copy
  if (!data) {
    try { if (existsSync(localPath(name))) data = JSON.parse(readFileSync(localPath(name), 'utf8')); } catch {}
  }
  cache.set(name, { ...defaults, ...(data || {}), ...(patches.get(name) || {}) });
  if (ok) loaded.add(name);
  return cache.get(name);
}

export function readStore(name, defaults = {}) {
  if (!cache.has(name)) cache.set(name, { ...defaults });
  return cache.get(name);
}

export function writeStore(name, data) {
  cache.set(name, data);
  pending.set(name, data);
  try { mkdirSync('./data', { recursive: true }); writeFileSync(localPath(name), JSON.stringify(data, null, 2)); } catch {}
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => {
    pending.delete(name);
    fbSet(`data/${name}`, data).catch(e => console.error(`⚠️ Firebase save ${name} failed:`, e?.message || e));
  }, 500));
}

// Saves ONLY the given keys (the web panel and WhatsApp may change different settings on different servers).
export function patchStore(name, patch) {
  const data = { ...(cache.get(name) || {}), ...patch };
  cache.set(name, data);
  patches.set(name, { ...(patches.get(name) || {}), ...patch });
  try { mkdirSync('./data', { recursive: true }); writeFileSync(localPath(name), JSON.stringify(data, null, 2)); } catch {}
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => flushPatch(name), 500));
}
async function flushPatch(name) {
  const sending = patches.get(name);
  if (!sending) return;
  try { await fbPatch(`data/${name}`, sending); if (patches.get(name) === sending) patches.delete(name); }
  catch (e) { console.error(`⚠️ Firebase save ${name} failed:`, e?.message || e); }
}

// Called on SIGTERM (Railway redeploy) so a change made in the last half second is not lost.
export async function flushStores() {
  for (const name of [...patches.keys()]) { clearTimeout(timers.get(name)); await flushPatch(name); }
  for (const [name, data] of [...pending]) {
    clearTimeout(timers.get(name));
    try { await fbSet(`data/${name}`, data); } catch (e) { console.error(`⚠️ Firebase flush ${name} failed:`, e?.message || e); }
    pending.delete(name);
  }
}
