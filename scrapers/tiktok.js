export function isTikTokUrl(input) {
  try {
    const host = new URL(input).hostname;
    return /(^|\.)tiktok\.com$/.test(host);
  } catch {
    return false;
  }
}

export function getTikTokUrl(input) {
  return isTikTokUrl(input) ? input : null;
}
