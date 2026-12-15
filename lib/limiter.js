// Limits how many heavy jobs (yt-dlp / ffmpeg / big downloads) run at once.
// Without this, 5 people sending .video together can blow the RAM of a small Railway plan and crash the bot.
const MAX = Math.max(1, Number(process.env.MAX_JOBS || 1));
let active = 0;
const waiting = [];

export async function heavy(fn) {
  if (active >= MAX) await new Promise((resolve) => waiting.push(resolve));
  active++;
  try { return await fn(); }
  finally { active--; waiting.shift()?.(); }
}
