// Which linked WhatsApp number (session) is running the current code.
// AsyncLocalStorage follows every await, so a 2-minute download still knows which bot it belongs to.
import { AsyncLocalStorage } from 'async_hooks';
import { config } from '../config.js';

const als = new AsyncLocalStorage();
export const runInSession = (ctx, fn) => als.run(ctx, fn);
export const currentSession = () => als.getStore() || null;
export const currentSessionId = () => als.getStore()?.id || config.sessionId;
export const isMainSession = () => currentSessionId() === config.sessionId;
export const currentOwnerJid = () => { const c = als.getStore(); return c ? (c.ownerJid() || '') : ''; };
