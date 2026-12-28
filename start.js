// Starts the bot with a memory (heap) ceiling of 300 MB per number.
// All numbers on one server share one process, so the ceiling is MB_PER_NUMBER x MAX_SESSIONS,
// and never more than 75% of the server's RAM (ffmpeg / yt-dlp need the rest).
import os from 'os';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const perNumber = Number(process.env.MB_PER_NUMBER) || 300;
const numbers = Number(process.env.MAX_SESSIONS) || 1000;
const limit = process.constrainedMemory?.() || 0;                       // container limit, 0 = none
const ramMb = Math.floor((limit > 0 ? Math.min(limit, os.totalmem()) : os.totalmem()) / 1048576);
const heapMb = Math.max(300, Math.min(perNumber * numbers, Math.floor(ramMb * 0.75)));

console.log(`🧠 Memory ceiling ${heapMb} MB (server RAM ${ramMb} MB, ${perNumber} MB x ${numbers} numbers)`);
const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, '--max-semi-space-size=4', fileURLToPath(new URL('./index.js', import.meta.url))], { stdio: 'inherit' });
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => process.exit(code ?? 1));
