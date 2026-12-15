// RAM / CPU of THIS container (what the hosting plan gives the bot), not of the physical machine.
// Reads cgroup v2 / v1 limits; falls back to OS values when no limit is set.
import { readFileSync } from 'fs';
import os from 'os';

const read = (p) => { try { return readFileSync(p, 'utf8').trim(); } catch { return null; } };
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const MB = 1048576;

function memory() {
  const total = os.totalmem();
  let limit = null, used = null;
  const max2 = read('/sys/fs/cgroup/memory.max');
  if (max2 !== null) {
    limit = max2 === 'max' ? null : num(max2);
    used = num(read('/sys/fs/cgroup/memory.current'));
    const inactive = /inactive_file\s+(\d+)/.exec(read('/sys/fs/cgroup/memory.stat') || '');
    if (used !== null && inactive) used = Math.max(0, used - Number(inactive[1]));   // page cache is not "used"
  } else {
    limit = num(read('/sys/fs/cgroup/memory/memory.limit_in_bytes'));
    used = num(read('/sys/fs/cgroup/memory/memory.usage_in_bytes'));
    const inactive = /total_inactive_file\s+(\d+)/.exec(read('/sys/fs/cgroup/memory/memory.stat') || '');
    if (used !== null && inactive) used = Math.max(0, used - Number(inactive[1]));
  }
  if (!limit || limit > total) limit = total;                 // "no limit" shows up as a huge number
  if (used === null) used = process.memoryUsage().rss;
  return { usedMb: Math.round(used / MB), limitMb: Math.round(limit / MB) };
}

function cpuLimitCores() {
  const v2 = read('/sys/fs/cgroup/cpu.max');
  if (v2) { const [q, p] = v2.split(/\s+/); if (q !== 'max' && num(q) && num(p)) return num(q) / num(p); }
  const q = num(read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us')), p = num(read('/sys/fs/cgroup/cpu/cpu.cfs_period_us'));
  if (q && q > 0 && p) return q / p;
  return os.cpus().length || 1;
}

// Total CPU time used by the container so far, in microseconds.
function cpuUsedUs() {
  const v2 = /usage_usec\s+(\d+)/.exec(read('/sys/fs/cgroup/cpu.stat') || '');
  if (v2) return Number(v2[1]);
  const v1 = num(read('/sys/fs/cgroup/cpuacct/cpuacct.usage'));
  if (v1 !== null) return v1 / 1000;
  const u = process.cpuUsage();
  return u.user + u.system;                                    // only this process
}

let last = { at: Date.now(), us: cpuUsedUs() };
let cpuPct = 0;
export function sampleCpu() {
  const now = Date.now(), us = cpuUsedUs();
  const dt = (now - last.at) * 1000;                           // microseconds of wall time
  if (dt >= 1000000) {
    cpuPct = Math.max(0, Math.min(100, ((us - last.us) / (dt * cpuLimitCores())) * 100));
    last = { at: now, us };
  }
  return Number(cpuPct.toFixed(1));
}

export function systemUsage() {
  const m = memory();
  const mem = process.memoryUsage();
  return { ram: m.usedMb, ramTotal: m.limitMb, cpu: sampleCpu(), cores: Number(cpuLimitCores().toFixed(2)), botRam: Math.round(mem.rss / MB), heap: Math.round(mem.heapUsed / MB) };
}
