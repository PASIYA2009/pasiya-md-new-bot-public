export function isFacebookUrl(input) {
  try {
    const host = new URL(input).hostname;
    return /(^|\.)facebook\.com$|(^|\.)fb\.watch$/.test(host);
  } catch {
    return false;
  }
}

export function getFacebookUrl(input) {
  return isFacebookUrl(input) ? input : null;
}
