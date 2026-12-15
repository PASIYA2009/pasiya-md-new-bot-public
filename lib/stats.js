// Shared runtime state (kept in its own file so modules do not import each other in circles).
export const botStats = {
  messages: 0,
  online: 0,
  pairs: 0,
  startedAt: Date.now(),
  ownerJid: '',
  linked: 0,
  errors: 0,
  runtimeErrors: []
};
