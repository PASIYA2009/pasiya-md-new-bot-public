// Remembers the messages this bot sent, so WhatsApp "retry" requests can be answered.
// Without this the phone shows "Waiting for this message. This may take a while." for the bot's replies, forever.
const store = new Map();
const LIMIT = Math.max(200, Number(process.env.MSG_CACHE_MAX) || 800);   // v1.48: was 3000 full message objects
export const cacheMessage = (id, message) => {
  if (!id || !message) return;
  store.set(id, message);
  if (store.size > LIMIT) store.delete(store.keys().next().value);
};
export const getCachedMessage = (id) => store.get(id);
