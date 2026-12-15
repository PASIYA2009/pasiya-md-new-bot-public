export function isHttpUrl(input) { try { const u=new URL(input); return u.protocol==='http:'||u.protocol==='https:'; } catch { return false; } }
