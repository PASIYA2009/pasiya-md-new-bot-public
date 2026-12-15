export * from './youtube.js';
export * from './facebook.js';
export * from './tiktok.js';
export * from './mediafire.js';

export function detectSource(input) {
  const value = String(input || '').trim();
  const checks = [
    ['youtube', /(^|\.)youtube\.com$|(^|\.)youtu\.be$|(^|\.)music\.youtube\.com$/i],
    ['facebook', /(^|\.)facebook\.com$|(^|\.)fb\.watch$/i],
    ['tiktok', /(^|\.)tiktok\.com$/i],
    ['mediafire', /(^|\.)mediafire\.com$/i]
  ];

  try {
    const host = new URL(value).hostname;
    return checks.find(([, re]) => re.test(host))?.[0] || 'unknown';
  } catch {
    return 'search';
  }
}
