// Calculate the largest practical V8 heap from the actual server/container RAM.
// Keep 25% free for Node.js external/native memory, Baileys, media buffers and the OS.
// All linked WhatsApp sessions share this single Node.js process.
import os from 'os';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const cgroupLimit = process.constrainedMemory?.() || 0;
const totalBytes = cgroupLimit > 0
  ? Math.min(cgroupLimit, os.totalmem())
  : os.totalmem();
const ramMb = Math.max(256, Math.floor(totalBytes / 1048576));

// Use 75% of the detected RAM for V8 old-space; reserve the rest for non-heap use.
// This is a practical maximum, not an unlimited heap.
const reserveMb = Math.max(192, Math.ceil(ramMb * 0.25));
const heapMb = Math.max(128, ramMb - reserveMb);

console.log(`🧠 Memory ceiling ${heapMb} MB (server/container RAM ${ramMb} MB; ${reserveMb} MB reserved for external/native memory and system)`);

const child = spawn(
  process.execPath,
  [`--max-old-space-size=${heapMb}`, '--max-semi-space-size=4', fileURLToPath(new URL('./index.js', import.meta.url))],
  { stdio: 'inherit' }
);

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => child.kill(sig));
}
child.on('exit', (code) => process.exit(code ?? 1));
