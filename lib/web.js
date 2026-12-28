import { COMMANDS } from './menus.js';
import express from 'express';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { config } from '../config.js';
import { botStats, refreshTotals } from './stats.js';
import { requestPairCode, getSessionOverview, restartSession, startQrSession, pollQr, getOpenSockets, applyPresenceMode, removeSessionById, handoffSessionToServer, startTransferredSession } from './connection.js';
import { createJob, getJob, getAuto, addAuto, removeAuto, toggleAuto, refreshAuto, keepChannelsLive, processJobs } from './channel-tools.js';
import { getSettings, updateSettings, loadSettings, readUserSettings, saveUserSettings, refreshUserSettings, AI_MODES } from './settings.js';
import { loginWithPassword, checkToken } from './user-auth.js';
import { systemUsage } from './sysinfo.js';
import { fbGet, fbSet, fbDelete, encKey, fbStatus } from './firebase.js';
import { readFileSync } from 'fs';
import { LIB_NAME } from './baileys.js';
import { parseEmojiList } from './status.js';
import { syncAllCalls, convertCallMedia, cleanNumber, callReport, hasCallBot, MAX_NUMBERS } from './auto-call.js';
import { uploadBotLogo } from './bot-logo.js';
import { runInSession } from './session-context.js';
import { fetchToFile, cleanupMedia } from './media.js';
import { writeFileSync, rmSync, appendFileSync, renameSync, statSync } from 'fs';
import { checkWebChanges, checkAllWebChanges } from './web-notify.js';
import { tmpSubdir } from './tmp-dir.js';
const baileysVersion = LIB_NAME;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ID = String(process.env.SERVER_ID || process.env.RAILWAY_SERVICE_NAME || process.env.HOSTNAME || `server-${process.pid}`).replace(/[^\w.-]/g, '_');
let processingJobs = false;
const startedAt = Date.now();
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const snapshot = () => {
  const u = systemUsage();   // RAM / CPU of this container = what the hosting plan allows, not the whole machine
  return { id: SERVER_ID, priority: Number(process.env.SERVER_PRIORITY || 100), online: botStats.online > 0, bots: botStats.online, linked: botStats.linked || 0,
    uptime: Math.floor((Date.now() - startedAt) / 1000), ram: u.ram, ramTotal: u.ramTotal, botRam: u.botRam, heap: u.heap, cpu: u.cpu, cores: u.cores,
    maxSessions: Number(getSettings().serverLimits?.[SERVER_ID] || getSettings().maxSessions || process.env.MAX_SESSIONS || 6), usedSessions: getSessionOverview().length + ((!process.env.SERVER_PRIORITY || Number(process.env.SERVER_PRIORITY) <= 1) && !['false','0','no','off'].includes(String(process.env.RUN_MAIN_SESSION ?? 'true').toLowerCase()) && !getSessionOverview().some(x => x.main) ? 1 : 0), at: Date.now(), messages: botStats.messages, pairs: botStats.pairs,
    errors: Number(botStats.errors || 0), sessions: getSessionOverview().map(({ debug, ...s }) => s), platform: os.platform() };
};

export function startWebServer() {
  const app = express();
  // CORS: the Pair Web / Dashboard live on Vercel, the bot lives on another host, so the browser needs these headers.
  // - trailing slashes / spaces in WEB_ORIGINS are ignored
  // - if WEB_ORIGINS is empty, every origin is allowed (the API uses Bearer tokens, not cookies, so this is safe)
  // - any https://*.vercel.app site is always allowed so a new Vercel preview URL never breaks pairing
  const allowedOrigins = String(process.env.WEB_ORIGINS || '').split(',').map(x => x.trim().replace(/\/+$/, '')).filter(Boolean);
  const originOk = (o) => !allowedOrigins.length || allowedOrigins.includes('*') || allowedOrigins.includes(o) || /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.vercel\.app$/i.test(o);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && originOk(origin)) {
      res.setHeader('Access-Control-Allow-Origin', (!allowedOrigins.length || allowedOrigins.includes('*')) ? '*' : origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  // Some hosting proxies drop or time out POST requests (error 499). The web pages fall back to GET with the JSON body in ?_b=...
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'POST'].includes(req.method)) return res.sendStatus(405);
    if (req.method === 'GET' && typeof req.query._b === 'string') { try { req.body = JSON.parse(req.query._b); } catch { req.body = {}; } }
    next();
  });
  app.use(express.static(path.join(__dirname, '../public')));
  app.use('/media', express.static(path.join(__dirname, '../media')));
  app.disable('x-powered-by');

  // Shared heartbeat lets every server using the same Firebase root appear in the master dashboard.
  let lastHistory = 0;
  const beat = () => { const data = snapshot(); fbSet(`servers/${SERVER_ID}`, data).catch(e => console.error('Server heartbeat failed:', e?.message || e)).finally(() => refreshTotals()); if (Date.now() - lastHistory > 60000) { lastHistory = Date.now(); fbSet(`serverHistory/${SERVER_ID}/${Date.now()}`, { at: data.at, ram: data.ram, cpu: data.cpu, bots: data.bots }).catch(() => {}); } };
  async function processPairJobs() {
    if (processingJobs) return; processingJobs = true;
    try {
      const jobs = await fbGet('pairJobs').catch(() => ({}));
      for (const [id, job] of Object.entries(jobs || {})) {
        if (job?.serverId !== SERVER_ID || job.status !== 'queued') continue;
        await fbSet(`pairJobs/${id}`, { ...job, status: 'processing', startedAt: Date.now() });
        try {
          const code = await requestPairCode(job.phone);
          await fbSet(`pairJobs/${id}`, { ...job, status: 'done', code, finishedAt: Date.now() });
        } catch (e) {
          await fbSet(`pairJobs/${id}`, { ...job, status: 'error', error: e?.message || 'Pairing failed', finishedAt: Date.now() });
        }
      }
    } finally { processingJobs = false; }
  }
  let processingMoveJobs = false;
  async function processMoveJobs() {
    if (processingMoveJobs) return;
    processingMoveJobs = true;
    try {
      const jobs = await fbGet('sessionMoveJobs').catch(() => ({}));
      const servers = await fbGet('servers').catch(() => ({}));
      for (const [jobId, job] of Object.entries(jobs || {})) {
        if (!job || ['done', 'error', 'cancelled'].includes(job.status)) continue;
        if (job.sourceServerId === SERVER_ID && job.status === 'queued') {
          await fbSet(`sessionMoveJobs/${jobId}`, { ...job, status: 'processing', startedAt: Date.now() });
          try {
            const result = await handoffSessionToServer(job.sessionId, job.targetServerId);
            await fbSet(`sessionMoveJobs/${jobId}`, { ...job, ...result, status: 'ready', handedOffAt: Date.now() });
          } catch (e) {
            await fbSet(`sessionMoveJobs/${jobId}`, { ...job, status: 'error', error: e?.message || 'Session handoff failed', finishedAt: Date.now() }).catch(() => {});
          }
          continue;
        }
        if (job.targetServerId !== SERVER_ID || !['ready', 'queued', 'processing'].includes(job.status)) continue;
        // If the source host disappeared, wait beyond the session lease TTL before taking over.
        if (job.status === 'queued' || job.status === 'processing') {
          const source = servers?.[job.sourceServerId];
          if (source && Date.now() - Number(source.at || 0) < 75000) continue;
          if (Date.now() - Number(job.createdAt || 0) < 75000) continue;
          const registry = await fbGet(`registry/${encKey(job.phone || '')}`).catch(() => null);
          if (!registry || String(registry.id) !== String(job.sessionId)) {
            await fbSet(`sessionMoveJobs/${jobId}`, { ...job, status: 'error', error: 'Session registry no longer exists.', finishedAt: Date.now() });
            continue;
          }
          await fbSet(`registry/${encKey(job.phone)}`, { ...registry, serverId: SERVER_ID, pending: false, movedAt: Date.now(), at: Date.now() });
        }
        await fbSet(`sessionMoveJobs/${jobId}`, { ...job, status: 'starting', targetStartedAt: Date.now() });
        try {
          await startTransferredSession(job.sessionId, job.phone);
          await fbSet(`sessionMoveJobs/${jobId}`, { ...job, status: 'done', finishedAt: Date.now() });
        } catch (e) {
          // If the destination cannot restore but the source is still alive, roll the
          // assignment back so the source's normal restore loop can recover it.
          try {
            const [registry, source] = await Promise.all([
              fbGet(`registry/${encKey(job.phone || '')}`),
              fbGet(`servers/${encKey(job.sourceServerId)}`)
            ]);
            if (registry && String(registry.serverId) === SERVER_ID && source && Date.now() - Number(source.at || 0) < 75000) {
              const { manualAssignment, assignmentMode, moveId, ...rest } = registry;
              await fbSet(`registry/${encKey(job.phone)}`, { ...rest, serverId: job.sourceServerId, rolledBackAt: Date.now(), at: Date.now() });
            }
          } catch {}
          await fbSet(`sessionMoveJobs/${jobId}`, { ...job, status: 'error', error: e?.message || 'Destination restore failed', finishedAt: Date.now() }).catch(() => {});
        }
      }
    } finally { processingMoveJobs = false; }
  }
  async function processDeleteJobs() {
    const jobs = await fbGet('sessionDeleteJobs').catch(() => ({}));
    for (const [jobId, job] of Object.entries(jobs || {})) {
      if (job?.serverId !== SERVER_ID || ['done', 'cancelled'].includes(job.status)) continue;
      try {
        const tombstone = await fbGet(`deletedBots/${encKey(job.phone || '')}`).catch(() => null);
        if (!tombstone || tombstone.sessionId !== job.sessionId) {
          await fbSet(`sessionDeleteJobs/${jobId}/status`, 'cancelled');
          continue;
        }
        await fbSet(`sessionDeleteJobs/${jobId}/status`, 'processing');
        await removeSessionById(String(job.sessionId || ''));
        await fbSet(`sessionDeleteJobs/${jobId}/status`, 'done');
      } catch (e) {
        await fbSet(`sessionDeleteJobs/${jobId}`, { ...job, status: 'error', error: e?.message || 'Delete failed' }).catch(() => {});
      }
    }
  }
  // v1.48 low-resource: every timer below makes Firebase requests (network + JSON parsing = CPU/RAM). Defaults are relaxed; change with env vars.
  //   HEARTBEAT_MS  server heartbeat + pair / delete jobs  (default 20 s; other servers treat a server as offline after 75 s, so keep it <= 25 s)
  //   SETTINGS_POLL_MS  settings / auto-react / channel keep-live refresh (default 45 s)
  const HEARTBEAT_MS = Math.min(25000, Math.max(10000, Number(process.env.HEARTBEAT_MS) || 20000));
  const SETTINGS_POLL_MS = Math.max(15000, Number(process.env.SETTINGS_POLL_MS) || 45000);
  const JOB_POLL_MS = Math.max(5000, Number(process.env.JOB_POLL_MS) || 15000);
  beat(); const heartbeat = setInterval(() => { beat(); processPairJobs(); processDeleteJobs(); processMoveJobs(); }, HEARTBEAT_MS); heartbeat.unref?.();
  const settingsTimer = setInterval(() => { loadSettings().then(checkAllWebChanges).catch(() => {}); refreshUserSettings(getSessionOverview().filter(x => !x.main).map(x => x.id)).then(syncAllCalls).then(checkAllWebChanges).catch(() => {}); refreshAuto().then(keepChannelsLive).catch(() => {}); }, SETTINGS_POLL_MS); settingsTimer.unref?.();
  const jobTimer = setInterval(() => { processJobs().catch((e) => console.error('Channel jobs failed:', e?.message || e)); }, JOB_POLL_MS); jobTimer.unref?.();

  // Public, sanitised overview for the Pair Web: every server as "Server 1", "Server 2"... (real host names are never sent).
  app.get('/api/public-status', async (_req, res) => {
    try {
      const all = Object.values(await fbGet('servers').catch(() => ({})) || {});
      if (!all.some(x => x.id === SERVER_ID)) all.push(snapshot());
      const now = Date.now();
      const list = all.sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100) || String(a.id).localeCompare(String(b.id)))
        .map((x, i) => {
          const max = Math.max(1, Number(x.maxSessions || 1)); const used = Math.min(max, Number(x.usedSessions ?? x.linked ?? 0));
          const live = x.id === SERVER_ID || now - Number(x.at || 0) < 60000;
          return { name: `Server ${i + 1}`, online: live, used, max, free: Math.max(0, max - used), bots: Number(x.bots || 0) };
        });
      res.json({ servers: list, totalUsed: list.reduce((n, x) => n + x.used, 0), totalMax: list.reduce((n, x) => n + x.max, 0),
        totalFree: list.filter(x => x.online).reduce((n, x) => n + x.free, 0), commands: COMMANDS.size, at: now });
    } catch (e) { res.status(503).json({ error: 'Status unavailable' }); }
  });
  app.get('/api/stats', (_req, res) => {
    const { ownerJid: _hidden, runtimeErrors: _privateErrors, ...publicStats } = botStats;
    const { sessions: _numbers, ...server } = snapshot();   // public page: never send linked phone numbers
    res.json({ ...publicStats, ...server, mode: getSettings().mode, botName: getSettings().botName });
  });
  // Pairing can take a while (WhatsApp handshake). Hosting proxies cut slow requests (error 499/504), so the work runs
  // in the background and the page keeps asking: a request answers within 2.5 s, with 202 {pending:true} when it is not ready yet.
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const pairTasks = new Map();   // phone -> { at, state, result, error, promise }
  async function runPair(phone, requestedServerId = '') {
    try {
      // An explicit new pairing request re-enables a number previously removed by admin.
      // Clear any late registry/credentials written by a stale old server before re-enabling.
      const deleted = await fbGet(`deletedBots/${encKey(phone)}`).catch(() => null);
      if (deleted) {
        const oldId = String(deleted.sessionId || `u${phone}`);
        await Promise.all([
          fbDelete(`registry/${encKey(phone)}`),
          fbDelete(`sessions/${encKey(oldId)}`),
          fbDelete(`sessionLeases/${encKey(oldId)}`),
          fbDelete(`data/${encKey(`settings_${oldId}`)}`),
          fbDelete(`data/${encKey(`secrets_${oldId}`)}`),
          fbDelete(`data/${encKey(`aiprefs_${oldId}`)}`),
          fbDelete(`userAuth/${encKey(phone)}`)
        ]);
        await fbDelete(`deletedBots/${encKey(phone)}`);
      }
      let registered = await fbGet(`registry/${encKey(phone)}`).catch(() => null);
      // A registry entry whose saved WhatsApp login does not exist (or never finished linking) is a leftover of a failed/removed link: drop it so the number can be paired again.
      if (registered && !registered.pending) {
        const credsRaw = await fbGet(`sessions/${encKey(String(registered.id || `u${phone}`))}/creds`).catch(() => undefined);
        const linkedCreds = typeof credsRaw === 'string' && (credsRaw.includes('"account"') || /"registered"\s*:\s*true/.test(credsRaw));
        if (credsRaw !== undefined && !linkedCreds) {
          console.log(`🧹 Stale registry entry for ${phone.slice(0, 4)}… (no linked login saved). Removing it so the number can be paired again.`);
          await fbDelete(`registry/${encKey(phone)}`).catch(() => {});
          registered = null;
        }
      }
      if (registered && !registered.pending) throw fail(409, 'This WhatsApp number is already linked to a bot server.');   // pending = an earlier pair code that was never typed in: asking again is fine
      const reservation = await fbGet(`pairReservations/${encKey(phone)}`).catch(() => null);
      if (reservation && Date.now() - Number(reservation.at || 0) < 20000) throw fail(409, 'A pairing request for this number is already running. Wait 20 seconds and try again.');
      await fbSet(`pairReservations/${encKey(phone)}`, { phone, at: Date.now(), expiresAt: Date.now() + 5 * 60 * 1000 }).catch(() => {});
      const [servers, jobs, controls] = await Promise.all([
        fbGet('servers').catch(() => ({})),
        fbGet('pairJobs').catch(() => ({})),
        fbGet('serverControls').catch(() => ({}))
      ]);
      const now = Date.now();
      const pendingByServer = {};
      for (const job of Object.values(jobs || {})) {
        // Queued jobs have not reached the worker's in-memory session map yet.
        // Processing jobs are already counted by that worker's usedSessions heartbeat.
        if (job?.serverId && job.status === 'queued') pendingByServer[job.serverId] = (pendingByServer[job.serverId] || 0) + 1;
      }
      const used = (x) => Number(x.usedSessions ?? x.linked ?? 0) + Number(pendingByServer[x.id] || 0);
      const candidates = Object.values(servers || {}).filter(x => {
        const ctl = controls?.[x.id] || {};
        return now - Number(x.at || 0) < 60000 && ctl.acceptNew !== false && used(x) < Number(x.maxSessions || 1);
      });
      // Lower priority numbers fill first. Dashboard controls override SERVER_PRIORITY.
      candidates.sort((a, b) => Number(controls?.[a.id]?.priority ?? a.priority ?? 100) - Number(controls?.[b.id]?.priority ?? b.priority ?? 100) ||
        (used(a) / Math.max(1, Number(a.maxSessions || 1))) - (used(b) / Math.max(1, Number(b.maxSessions || 1))));
      if (!candidates.length) throw fail(503, 'All accepting bot servers are currently full or offline. Please try again later.');
      const pinned = registered?.pending ? candidates.find((x) => x.id === registered.serverId) : null;
      const requested = requestedServerId ? candidates.find((x) => x.id === requestedServerId) : null;
      if (requestedServerId && !requested) throw fail(409, 'Selected server is offline, full, or not accepting new sessions.');
      const target = (pinned || requested || candidates[0]).id;
      if (target === SERVER_ID) { const code = await requestPairCode(phone); botStats.pairs++; return { code, server: SERVER_ID }; }
      const id = crypto.randomUUID();
      await fbSet(`pairJobs/${id}`, { id, phone, serverId: target, status: 'queued', createdAt: Date.now() });
      const deadline = Date.now() + 115000;
      while (Date.now() < deadline) {
        await sleep(900);
        const job = await fbGet(`pairJobs/${id}`).catch(() => null);
        if (job?.status === 'done' && job.code) { botStats.pairs++; return { code: job.code, server: target }; }
        if (job?.status === 'error') throw fail(503, job.error || 'Pairing failed on selected server.');
      }
      throw fail(504, `Server ${target} did not respond in time. Try again.`);
    } catch (error) {
      await fbDelete(`pairReservations/${encKey(phone)}`).catch(() => {});
      if (!error.status) console.error('❌ Pairing error:', error);
      throw error;
    }
  }
  app.all('/api/pair', async (req, res) => {
    const phone = String(req.body?.phone || '').replace(/\D/g, '');
    const requestedServerId = String(req.body?.serverId || '').trim();
    if (!/^\d{10,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code.' });
    if (requestedServerId && !/^[\w.-]{1,100}$/.test(requestedServerId)) return res.status(400).json({ error: 'Invalid server selection.' });
    const taskKey = `${phone}:${requestedServerId || 'auto'}`;
    let task = pairTasks.get(taskKey);
    if (!task || Date.now() - task.at > 4 * 60 * 1000) {          // a new attempt (re-asking about a running one is free)
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      const now = Date.now(); const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
      if (recent.length >= 6) return res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
      hits.set(ip, [...recent, now]); if (hits.size > 500) hits.clear();
      task = { at: Date.now(), state: 'pending' };
      task.promise = runPair(phone, requestedServerId).then(r => { task.state = 'done'; task.result = r; }).catch(e => { task.state = 'error'; task.error = e; });
      pairTasks.set(taskKey, task);
    }
    await Promise.race([task.promise, sleep(2500)]);
    if (task.state === 'pending') return res.status(202).json({ pending: true });
    pairTasks.delete(taskKey);
    if (task.state === 'error') return res.status(task.error.status || 503).json({ error: task.error.message || 'Pairing failed. Start the bot and try again.' });
    res.json(task.result);
  });
  /* ── per-number settings: login with number + the password from the WhatsApp command .webpass ── */
  const loginHits = new Map();
  const user = async (req, res, next) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const who = await checkToken(token).catch(() => null);
    if (!who) return res.status(401).json({ error: 'Login expired. Log in again.' });
    req.user = who; next();
  };
  const publicSettings = (s) => ({ aiMode: AI_MODES.includes(s.aiMode) ? s.aiMode : 'cmd', aiName: s.aiName || '', aiGroups: !!s.aiGroups, statusEmoji: s.statusEmoji || '', statusEmojiRandom: s.statusEmojiRandom !== false, antiDelete: s.antiDelete !== false, botName: s.botName, mode: s.mode, replyMode: s.replyMode, reaction: s.reaction, autoReact: !!s.autoReact, premiumSticker: !!s.premiumSticker, premiumStickerWhere: s.premiumStickerWhere || 'public', premiumStickerCount: String(s.premiumStickerCount || '1'), premiumStickerOrder: s.premiumStickerOrder || 'random', premiumStickerStyle: s.premiumStickerStyle || 'reaction', premiumStickerFor: s.premiumStickerFor || 'normal', premiumStickerCollect: s.premiumStickerCollect || 'all', premiumStickerFrom: s.premiumStickerFrom || 'both', autoTyping: !!s.autoTyping, onlineVisibility: ['hidden', 'everyone', 'owner'].includes(s.onlineVisibility) ? s.onlineVisibility : 'hidden', statusSeen: !!s.statusSeen, statusReact: !!s.statusReact, fakeQuote: !!s.fakeQuote,
    autoVoiceCall: !!s.autoVoiceCall, autoVideoCall: !!s.autoVideoCall, callNumbers: s.callNumbers || '', callAudio: s.callAudio || '', callVideo: s.callVideo || '',
    autoViewOnce: !!s.autoViewOnce, welcomeOn: !!s.welcomeOn, autoReply: !!s.autoReply, newYearOn: !!s.newYearOn, botLogo: s.botLogo || '' });
  app.all('/api/user/login', async (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const now = Date.now(); const recent = (loginHits.get(ip) || []).filter(t => now - t < 60000);
    if (recent.length >= 10) return res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
    loginHits.set(ip, [...recent, now]); if (loginHits.size > 500) loginHits.clear();
    try {
      const r = await loginWithPassword(req.body?.phone, req.body?.password);
      res.json({ token: r.token, phone: r.phone, expiresAt: r.expiresAt });
    } catch (e) { res.status(e.status || 503).json({ error: e.message || 'Login failed.' }); }
  });
  app.get('/api/user/me', user, async (req, res) => {
    try {
      const reg = await fbGet(`registry/${encKey(req.user.phone)}`).catch(() => null);
      if (!reg) return res.status(404).json({ error: 'This number is not linked to the bot any more.' });
      res.json({ phone: req.user.phone, server: reg.serverId, settings: publicSettings(await readUserSettings(req.user.id)) });
    } catch (e) { res.status(503).json({ error: e.message || 'Could not load settings.' }); }
  });
  app.all('/api/user/settings', user, async (req, res) => {
    const b = req.body || {}; const patch = {};
    for (const k of ['premiumSticker', 'autoReact', 'autoTyping', 'statusSeen', 'statusReact', 'fakeQuote', 'aiGroups', 'statusEmojiRandom', 'antiDelete', 'autoVoiceCall', 'autoVideoCall', 'autoViewOnce', 'welcomeOn', 'autoReply', 'newYearOn']) if (typeof b[k] === 'boolean') patch[k] = b[k];
    if (b.onlineVisibility !== undefined) { if (!['hidden', 'everyone', 'owner'].includes(b.onlineVisibility)) return res.status(400).json({ error: 'Invalid online visibility mode.' }); patch.onlineVisibility = b.onlineVisibility; }
    if (b.premiumStickerWhere !== undefined) { if (!['public', 'private', 'grouponly', 'inboxonly'].includes(b.premiumStickerWhere)) return res.status(400).json({ error: 'Invalid sticker react mode.' }); patch.premiumStickerWhere = b.premiumStickerWhere; }
    if (b.premiumStickerCount !== undefined) { const c = String(b.premiumStickerCount); if (!['1', '2', '3', '4', '5', 'random'].includes(c)) return res.status(400).json({ error: 'Stickers per message must be 1-5 or random.' }); patch.premiumStickerCount = c; }
    if (b.premiumStickerOrder !== undefined) { if (!['random', 'order'].includes(b.premiumStickerOrder)) return res.status(400).json({ error: 'Invalid sticker order.' }); patch.premiumStickerOrder = b.premiumStickerOrder; }
    if (b.premiumStickerStyle !== undefined) { if (!['reaction', 'chat'].includes(b.premiumStickerStyle)) return res.status(400).json({ error: 'Invalid sticker style.' }); patch.premiumStickerStyle = b.premiumStickerStyle; }
    if (b.premiumStickerFor !== undefined) { if (!['normal', 'all', 'commands'].includes(b.premiumStickerFor)) return res.status(400).json({ error: 'Invalid sticker react target.' }); patch.premiumStickerFor = b.premiumStickerFor; }
    if (b.premiumStickerCollect !== undefined) { if (!['all', 'mine', 'off'].includes(b.premiumStickerCollect)) return res.status(400).json({ error: 'Invalid sticker collect mode.' }); patch.premiumStickerCollect = b.premiumStickerCollect; }
    if (b.premiumStickerFrom !== undefined) { if (!['both', 'mine', 'shared'].includes(b.premiumStickerFrom)) return res.status(400).json({ error: 'Invalid sticker list.' }); patch.premiumStickerFrom = b.premiumStickerFrom; }
    if (b.aiMode !== undefined) { if (!AI_MODES.includes(b.aiMode)) return res.status(400).json({ error: 'Invalid AI mode.' }); patch.aiMode = b.aiMode; }
    if (b.aiName !== undefined) { patch.aiName = String(b.aiName).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 30); }
    if (b.statusEmoji !== undefined) { const raw = String(b.statusEmoji).trim(); const list = parseEmojiList(raw); if (raw && !list.length) return res.status(400).json({ error: 'Status reaction must be one or more emojis (or empty for the default pool).' }); patch.statusEmoji = list.join(' '); }
    if (b.mode !== undefined) { if (!['public', 'private', 'grouponly', 'inboxonly'].includes(b.mode)) return res.status(400).json({ error: 'Invalid mode.' }); patch.mode = b.mode; }
    if (b.replyMode !== undefined) { if (!['both', 'button', 'number'].includes(b.replyMode)) return res.status(400).json({ error: 'Invalid reply mode.' }); patch.replyMode = b.replyMode; patch.buttonMode = b.replyMode !== 'number'; }
    if (b.botName !== undefined) { const n = String(b.botName).trim().slice(0, 40); if (!n) return res.status(400).json({ error: 'Bot name cannot be empty.' }); patch.botName = n; }
    if (b.reaction !== undefined) { const r = String(b.reaction).trim().split(/\s+/)[0].slice(0, 8); if (r && !/\p{Extended_Pictographic}/u.test(r)) return res.status(400).json({ error: 'Reaction must be an emoji.' }); if (r) patch.reaction = r; }
    if (b.callNumbers !== undefined) { const parts = String(b.callNumbers).split(/[,;\n]+/).map(x => x.trim()).filter(Boolean); const list = [...new Set(parts.map(cleanNumber))]; if (list.some(n => !n) || list.length > MAX_NUMBERS) return res.status(400).json({ error: `Call numbers: up to ${MAX_NUMBERS} phone numbers, separated by commas.` }); patch.callNumbers = list.join(','); }
    for (const k of ['callAudio', 'callVideo', 'botLogo']) if (b[k] === '') patch[k] = '';   // '' = remove
    try { await checkWebChanges(req.user.id); const saved = await saveUserSettings(req.user.id, patch); if (patch.onlineVisibility) await applyPresenceMode(req.user.id, patch.onlineVisibility); await syncAllCalls(); res.json({ settings: publicSettings(saved) }); checkWebChanges(req.user.id); }
    catch (e) { res.status(503).json({ error: e.message || 'Could not save settings.' }); }
  });

  /* ── uploads: call audio / video and bot logo. Converting can take minutes, so the page polls the job. ── */
  const uploads = new Map();   // job id -> { user, at, state, error, settings }
  const UPLOAD_KINDS = { audio: 'callAudio', video: 'callVideo', logo: 'botLogo' };
  const partial = new Map();   // user:upload id -> next part number
  app.post('/api/user/media/:kind', user, express.raw({ type: () => true, limit: '50mb' }), (req, res) => {
    const kind = req.params.kind; const { id } = req.user;
    if (!Object.hasOwn(UPLOAD_KINDS, kind)) return res.status(404).json({ error: 'Unknown upload type.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Choose a file first.' });
    for (const [k, j] of uploads) if (Date.now() - j.at > 30 * 60e3) uploads.delete(k);
    if ([...uploads.values()].some(j => j.state === 'working')) return res.status(429).json({ error: 'The server is busy with another upload. Try again in a minute.' });
    const jobId = crypto.randomUUID(); const job = { user: id, at: Date.now(), state: 'working' }; uploads.set(jobId, job);
    const file = path.join(tmpSubdir('calls'), `web-${jobId}`);
    // big files arrive in pieces (the website's proxy refuses large requests)
    const parts = Number(req.query.parts || 1), part = Number(req.query.part || 0);
    if (parts > 1) {
      uploads.delete(jobId);
      const up = String(req.query.upload || '');
      if (!/^[\w-]{8,64}$/.test(up) || !Number.isInteger(parts) || parts > 20) return res.status(400).json({ error: 'Bad upload.' });
      const key = `${id}:${up}`, tmp = path.join(tmpSubdir('calls'), `part-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}`);
      if (part !== (partial.get(key) || 0)) return res.status(409).json({ error: 'Upload interrupted. Try again.' });
      if (part === 0) writeFileSync(tmp, req.body); else appendFileSync(tmp, req.body);
      if (statSync(tmp).size > 50 * 1024 * 1024) { rmSync(tmp, { force: true }); partial.delete(key); return res.status(413).json({ error: 'That file is over 50 MB.' }); }
      if (part < parts - 1) { partial.set(key, part + 1); return res.json({ next: part + 1 }); }
      partial.delete(key); renameSync(tmp, file); uploads.set(jobId, job);
    } else writeFileSync(file, req.body);
    (async () => {
      await checkWebChanges(id);
      const url = kind === 'logo' ? (await uploadBotLogo(file, id)).url : await runInSession({ id, ownerJid: () => '' }, () => convertCallMedia(kind, file, id));
      job.settings = publicSettings(await saveUserSettings(id, { [UPLOAD_KINDS[kind]]: url }));
      job.state = 'done'; await syncAllCalls(); await checkWebChanges(id);
    })().catch(e => { job.state = 'error'; job.error = String(e?.message || e).slice(0, 200); }).finally(() => rmSync(file, { force: true }));
    res.status(202).json({ job: jobId });
  });
  app.get('/api/user/media-job/:job', user, (req, res) => {
    const j = uploads.get(req.params.job);
    if (!j || j.user !== req.user.id) return res.status(404).json({ error: 'Upload not found. Try again.' });
    res.json({ state: j.state, error: j.error, settings: j.settings });
  });
  // The saved logo / audio / video, served by the bot so every phone and laptop can preview it.
  app.get('/api/user/file/:kind', user, async (req, res) => {
    const key = UPLOAD_KINDS[req.params.kind];
    if (!key) return res.status(404).json({ error: 'Unknown file.' });
    try {
      const url = (await readUserSettings(req.user.id))[key];
      if (!/^https?:/i.test(url || '')) return res.status(404).json({ error: 'No file saved.' });
      const got = await fetchToFile(url, { maxBytes: 45 * 1024 * 1024, timeoutMs: 60000 });
      res.type({ logo: 'image/jpeg', audio: 'audio/mp4', video: 'video/mp4' }[req.params.kind]);
      res.sendFile(path.resolve(got.file), { dotfiles: 'allow' }, () => cleanupMedia(got.file));
    } catch (e) { res.status(502).json({ error: `The saved file could not be loaded: ${String(e?.message || e).slice(0, 150)}` }); }
  });
  app.get('/api/user/call-check', user, async (req, res) => {
    const { id } = req.user;
    if (!hasCallBot(id)) return res.json({ report: 'Your bot runs on another server. Send .autocall check in WhatsApp to see the report.' });
    res.json({ report: await runInSession({ id, ownerJid: () => '' }, callReport) });
  });

  /* ── QR login (alternative to the pair code). Runs on THIS server; the QR image is drawn in the browser. ── */
  const qrHits = new Map();
  let lastQr = '', lastImg = '';
  const qrImage = async (text) => {
    if (!text) return '';
    if (text === lastQr) return lastImg;
    try { const mod = await import('qrcode'); lastImg = await (mod.default || mod).toDataURL(text, { margin: 1, width: 320, errorCorrectionLevel: 'M' }); lastQr = text; return lastImg; }
    catch { return ''; }   // the web page then draws the QR itself from the raw text
  };
  app.all('/api/qr/start', async (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const now = Date.now(); const recent = (qrHits.get(ip) || []).filter(t => now - t < 60000);
    if (recent.length >= 5) return res.status(429).json({ error: 'Too many attempts. Wait a minute and try again.' });
    qrHits.set(ip, [...recent, now]); if (qrHits.size > 500) qrHits.clear();
    try { const r = await startQrSession(); res.json({ ...r, image: await qrImage(r.qr) }); }
    catch (e) {
      if (e?.notReady) return res.status(202).json({ pending: true, reason: e.message });   // bot is still booting: the page keeps asking
      console.error('❌ QR start error:', e?.message || e); res.status(503).json({ error: e?.message || 'Could not start QR login.' });
    }
  });
  app.get('/api/qr/poll', async (req, res) => { const r = pollQr(req.query.token); res.json(r.qr ? { ...r, image: await qrImage(r.qr) } : r); });

  app.all('/api/admin/login', async (req, res) => {
    try {
      const stored = await fbGet('adminAuth').catch(() => null);
      let valid = false;
      if (stored?.salt && stored?.hash) {
        const candidate = crypto.scryptSync(String(req.body?.password || ''), stored.salt, 64).toString('hex');
        valid = safeEqual(candidate, stored.hash);
      } else {
        const expected = String(process.env.MASTER_ADMIN_PASSWORD || '');
        if (!expected) return res.status(503).json({ error: 'Set MASTER_ADMIN_PASSWORD in hosting variables first.' });
        valid = safeEqual(req.body?.password || '', expected);
      }
      if (!valid) return res.status(401).json({ error: 'Incorrect admin password.' });
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      await fbSet(`adminTokens/${tokenHash}`, { createdAt: Date.now(), expiresAt: Date.now() + 12 * 60 * 60 * 1000 });
      res.json({ token });
    } catch (e) { res.status(503).json({ error: e.message || 'Login service unavailable.' }); }
  });
  // Admin tokens are stored in the shared Firebase database so a dashboard login
  // remains valid when the frontend fails over from one bot server to another.
  const admin = async (req, res, next) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!/^[a-f0-9]{64}$/i.test(token)) return res.status(401).json({ error: 'Admin login expired.' });
    try {
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const record = await fbGet(`adminTokens/${tokenHash}`);
      if (!record || Number(record.expiresAt || 0) < Date.now()) {
        if (record) fbDelete(`adminTokens/${tokenHash}`).catch(() => {});
        return res.status(401).json({ error: 'Admin login expired.' });
      }
      req.adminToken = token;
      next();
    } catch (e) { res.status(503).json({ error: e.message || 'Admin authentication unavailable.' }); }
  };
  app.get('/api/admin/data', admin, async (_req, res) => {
    try {
      const all = await fbGet('servers').catch(() => ({}));
      const errors = await fbGet('runtimeErrors').catch(() => ({}));
      const history = await fbGet('serverHistory').catch(() => ({}));
      const deleted = await fbGet('deletedBots').catch(() => ({}));
      const moveJobs = await fbGet('sessionMoveJobs').catch(() => ({}));
      const serverControls = await fbGet('serverControls').catch(() => ({}));
      const deletedPhones = new Set(Object.values(deleted || {}).map(x => String(x?.phone || '').replace(/\D/g, '')).filter(Boolean));
      const cutoff = Date.now() - 60000;
      const servers = Object.values(all || {}).map(s => ({
        ...s,
        online: Number(s.at || 0) > cutoff,
        // Old/offline server heartbeats can contain stale session cards. Tombstones
        // are authoritative, so never show a deleted number in the dashboard.
        sessions: (s.sessions || []).filter(b => {
          const phone = String(b.phone || '').replace(/\D/g, '');
          return !phone || !deletedPhones.has(phone);
        })
      }));
      const local = snapshot();
      if (!servers.some(s => s.id === SERVER_ID)) servers.push(local);
      res.json({ servers, local, settings: getSettings(), serverControls, moveJobs: Object.values(moveJobs || {}).sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)).slice(0,50), runtimeErrors: Object.values(errors || {}).sort((a,b)=>(b.at||0)-(a.at||0)).slice(0,100), history });
    } catch (e) { res.status(503).json({ error: e.message || 'Could not load server data.' }); }
  });
  app.all('/api/admin/move-session', admin, async (req, res) => {
    try {
      const phone = String(req.body?.phone || '').replace(/\D/g, '');
      const targetServerId = String(req.body?.targetServerId || '').trim();
      if (!/^\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Invalid WhatsApp number.' });
      if (!/^[\w.-]{1,100}$/.test(targetServerId)) return res.status(400).json({ error: 'Invalid destination server.' });
      const [registry, servers, jobs, controls] = await Promise.all([
        fbGet(`registry/${encKey(phone)}`), fbGet('servers'), fbGet('sessionMoveJobs').catch(() => ({})), fbGet('serverControls').catch(() => ({}))
      ]);
      if (!registry || registry.pending || registry.main || String(registry.id || '') === 'main') return res.status(409).json({ error: 'This session is not an eligible linked secondary session.' });
      const sourceServerId = String(registry.serverId || '');
      if (!sourceServerId) return res.status(409).json({ error: 'Current session server is unknown.' });
      if (sourceServerId === targetServerId) return res.status(400).json({ error: 'Session is already assigned to this server.' });
      const now = Date.now();
      const target = (servers || {})[targetServerId];
      if (!target || now - Number(target.at || 0) >= 60000) return res.status(409).json({ error: 'Destination server is offline or has no recent heartbeat.' });
      if (controls?.[targetServerId]?.acceptNew === false) return res.status(409).json({ error: 'Destination server is marked as draining and cannot receive sessions.' });
      const pending = Object.values(jobs || {}).filter(j => j?.targetServerId === targetServerId && !['done','error','cancelled'].includes(j.status)).length;
      const used = Number(target.usedSessions ?? target.linked ?? 0) + pending;
      if (used >= Number(target.maxSessions || 1)) return res.status(409).json({ error: 'Destination server has reached its session capacity.' });
      const active = Object.values(jobs || {}).find(j => String(j.phone || '') === phone && !['done','error','cancelled'].includes(j.status));
      if (active) return res.status(409).json({ error: 'A move for this number is already in progress.' });
      const id = crypto.randomUUID();
      const job = { id, phone, sessionId: String(registry.id), sourceServerId, targetServerId, status: 'queued', createdAt: now, createdBy: 'admin' };
      await fbSet(`sessionMoveJobs/${id}`, job);
      res.json({ ok: true, jobId: id, sourceServerId, targetServerId, status: 'queued', message: 'Move queued. The source server will release the session before the destination restores it.' });
    } catch (e) { res.status(503).json({ error: e?.message || 'Could not queue session move.' }); }
  });
  app.all('/api/admin/server-controls', admin, async (req, res) => {
    const id = String(req.body?.id || '').trim();
    if (!/^[\w.-]{1,100}$/.test(id)) return res.status(400).json({ error: 'Invalid server ID.' });
    const priority = Number(req.body?.priority);
    const acceptNew = req.body?.acceptNew;
    if (!Number.isInteger(priority) || priority < 1 || priority > 1000 || typeof acceptNew !== 'boolean') {
      return res.status(400).json({ error: 'Priority must be 1–1000 and acceptNew must be true or false.' });
    }
    try {
      const value = { priority, acceptNew, updatedAt: Date.now() };
      await fbSet(`serverControls/${encKey(id)}`, value);
      res.json({ ok: true, id, ...value });
    } catch (e) { res.status(503).json({ error: e?.message || 'Could not save server controls.' }); }
  });
  app.all('/api/admin/server-limits', admin, (req, res) => {
    const incoming = req.body?.limits;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return res.status(400).json({ error: 'Invalid server limits.' });
    const limits = { ...(getSettings().serverLimits || {}) };
    for (const [id, raw] of Object.entries(incoming)) {
      const key = String(id).trim();
      const value = Number(raw);
      if (!/^[\w.-]{1,100}$/.test(key) || !Number.isInteger(value) || value < 1 || value > 1000) return res.status(400).json({ error: 'Each server limit must be a whole number from 1 to 1000.' });
      limits[key] = value;
    }
    const settings = updateSettings({ serverLimits: limits });
    res.json({ serverLimits: settings.serverLimits });
  });
  app.all('/api/admin/password', admin, async (req, res) => {
    const password = String(req.body?.password || '');
    if (password.length < 12) return res.status(400).json({ error: 'Use at least 12 characters.' });
    try { const salt = crypto.randomBytes(16).toString('hex'); const hash = crypto.scryptSync(password, salt, 64).toString('hex'); await fbSet('adminAuth', { salt, hash, updatedAt: Date.now() }); res.json({ ok: true }); }
    catch (e) { res.status(503).json({ error: e.message || 'Could not save the new password.' }); }
  });
  app.all('/api/admin/restart-bot', admin, async (req, res) => {
    try { await restartSession(String(req.body?.id || '')); res.json({ ok: true }); }
    catch (e) { res.status(400).json({ error: e.message || 'Could not restart bot.' }); }
  });
  app.all('/api/admin/delete-bot', admin, async (req, res) => {
    const phone = String(req.body?.phone || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Invalid WhatsApp number.' });
    try {
      const key = encKey(phone);
      const [registry, previousTombstone, allServers] = await Promise.all([
        fbGet(`registry/${key}`).catch(() => null),
        fbGet(`deletedBots/${key}`).catch(() => null),
        fbGet('servers').catch(() => ({}))
      ]);
      const sessionId = String(registry?.id || previousTombstone?.sessionId || `u${phone}`);
      const ownerServer = String(registry?.serverId || previousTombstone?.ownerServer ||
        Object.values(allServers || {}).find(server => (server?.sessions || []).some(b =>
          String(b.phone || '').replace(/\D/g, '') === phone || String(b.id || '') === sessionId
        ))?.id || '');
      // Write the durable block FIRST. Any server that comes online later must
      // observe it before it can restore credentials or publish a registry entry.
      await fbSet(`deletedBots/${key}`, {
        phone, sessionId, ownerServer, deletedAt: Date.now(), deletedBy: 'admin'
      });

      // Delete all persistent data belonging to this linked number. In this build,
      // settings, AI preferences and AI secrets are separate Firebase stores.
      const paths = [
        `registry/${key}`,
        `sessionLeases/${encKey(sessionId)}`,
        `sessions/${encKey(sessionId)}`,
        `data/${encKey(`settings_${sessionId}`)}`,
        `data/${encKey(`secrets_${sessionId}`)}`,
        `data/${encKey(`aiprefs_${sessionId}`)}`,
        `userAuth/${key}`,
        `pairReservations/${key}`
      ];
      const cleanup = await Promise.allSettled(paths.map(path => fbDelete(path)));
      const failed = cleanup.map((r, i) => r.status === 'rejected' ? { path: paths[i], error: r.reason?.message || String(r.reason) } : null).filter(Boolean);

      // Remove stale dashboard snapshots too, including snapshots belonging to an
      // offline server. A live server will publish a fresh heartbeat after reconnect.
      for (const [serverKey, server] of Object.entries(allServers || {})) {
        const sessions = (server?.sessions || []).filter(b => {
          const p = String(b.phone || '').replace(/\D/g, '');
          return p !== phone && String(b.id || '') !== sessionId;
        });
        if (sessions.length !== (server?.sessions || []).length) {
          await fbSet(`servers/${encKey(serverKey)}`, { ...server, sessions, linked: sessions.filter(b => !b.main).length }).catch(() => {});
        }
      }

      // Keep the owner-server cleanup job for its in-memory socket. If the registry
      // was already missing, use the server ID saved in the previous tombstone.
      if (ownerServer) {
        await fbSet(`sessionDeleteJobs/${crypto.randomUUID()}`, {
          serverId: ownerServer, sessionId, phone, status: 'queued', createdAt: Date.now()
        });
      }
      await removeSessionById(sessionId).catch(() => {});
      if (failed.length) {
        return res.status(503).json({ error: 'Bot was blocked, but some Firebase records could not be deleted.', phone, sessionId, failed });
      }
      res.json({
        ok: true, phone, sessionId, ownerServer, deleted: true,
        message: 'Bot data removed and old server dashboard records cleaned. Tombstone prevents restoration.'
      });
    } catch (e) { res.status(503).json({ error: e.message || 'Could not delete bot.' }); }
  });
  app.all('/api/admin/settings', admin, (req, res) => {
    const allowed = ['botName', 'mode', 'autoReact', 'autoTyping', 'statusSeen', 'statusReact', 'replyMode', 'fakeQuote', 'maxSessions'];
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
    if (patch.maxSessions !== undefined) { const limits = { ...(getSettings().serverLimits || {}), [SERVER_ID]: Math.max(1, Math.min(1000, Number(patch.maxSessions) || 6)) }; delete patch.maxSessions; patch.serverLimits = limits; }
    if (patch.botName) patch.botName = String(patch.botName).slice(0, 40);
    if (patch.mode && !['public', 'private', 'grouponly', 'inboxonly'].includes(patch.mode)) return res.status(400).json({ error: 'Invalid mode.' });
    if (patch.replyMode && !['both', 'button', 'number'].includes(patch.replyMode)) return res.status(400).json({ error: 'Invalid reply mode.' });
    res.json({ settings: updateSettings(patch) });
  });
  /* ── channel tools (admin only): follow / react to a post / vote in a poll with the linked bots + auto react packs ── */
  app.all('/api/admin/channels', admin, (_req, res) => res.json({ channels: Object.values(getAuto()), botsOnThisServer: getOpenSockets().length }));
  app.all('/api/admin/channels/job', admin, async (req, res) => {
    try { const job = await createJob(req.body || {}); res.json({ id: job.id, planned: job.planned }); }
    catch (e) { res.status(400).json({ error: e?.message || 'Could not start the job.' }); }
  });
  app.all('/api/admin/channels/job-status', admin, async (req, res) => {
    try { const j = await getJob(req.body?.id || req.query?.id || ''); if (!j) return res.status(404).json({ error: 'Job not found (it may be older than one hour).' }); res.json(j); }
    catch (e) { res.status(503).json({ error: e?.message || 'Could not read the job.' }); }
  });
  app.all('/api/admin/channels/auto', admin, async (req, res) => {
    try {
      const first = getOpenSockets()[0];
      if (!first) return res.status(503).json({ error: 'No bot is online on this server to look the channel up.' });
      const r = await addAuto(first.sock, req.body?.link, req.body?.emojis, req.body?.count);
      res.json({ ok: true, ...r, channels: Object.values(getAuto()) });
    } catch (e) { res.status(400).json({ error: e?.message || 'Could not save the auto react.' }); }
  });
  app.all('/api/admin/channels/auto-remove', admin, (req, res) => { removeAuto(String(req.body?.id || '')); res.json({ ok: true, channels: Object.values(getAuto()) }); });
  app.all('/api/admin/channels/auto-toggle', admin, (req, res) => { toggleAuto(String(req.body?.id || ''), !!req.body?.enabled); res.json({ ok: true, channels: Object.values(getAuto()) }); });
  app.get('/health', (_req, res) => {
    const sessions = getSessionOverview(); const main = sessions.find(x => x.main);
    const fb = fbStatus.ok === null ? 'not used yet' : fbStatus.ok ? 'ok' : `FAILING: ${fbStatus.error}`;
    const hints = [];
    if (fbStatus.ok === false) hints.push(`Firebase problem: ${fbStatus.error}. Check FIREBASE_DB_URL and FIREBASE_SECRET in the host variables.`);
    if (!main) hints.push('Bot is still starting. Wait 20-30 seconds.');
    else if (!main.debug.socket) hints.push(`WhatsApp socket is not running yet${main.debug.lastClose ? ' (last close: ' + main.debug.lastClose + ')' : ''}. If this stays, open the host logs.`);
    else if (!main.online && !main.debug.registered && /^code 408/.test(main.debug.lastClose || '')) hints.push('Bot is waiting to be linked: request a pair code or QR on the Pair Web and finish it in WhatsApp within 2 minutes. (code 408 is normal while nobody has scanned.)');
    else if (!main.online && main.debug.lastClose) hints.push(`WhatsApp closed the connection (${main.debug.lastClose}).`);
    const ready = Boolean(main?.debug.socket) && fbStatus.ok !== false;
    res.json({ ok: true, ready, hints, online: botStats.online, mainSession: main ? { online: main.online, phone: main.phone ? '+' + main.phone.slice(0, 4) + '…' : '', ...main.debug } : 'not started yet',
      firebase: fb, baileys: baileysVersion, env: { FIREBASE_DB_URL: Boolean(process.env.FIREBASE_DB_URL), FIREBASE_SECRET: Boolean(process.env.FIREBASE_SECRET), WEB_ORIGINS: allowedOrigins.length ? allowedOrigins : 'not set (all origins allowed)' }, uptime: Math.floor((Date.now() - startedAt) / 1000) });
  });
  app.use((_req, res) => res.sendFile(path.join(__dirname, '../public/index.html')));
  if (!process.env.FIREBASE_DB_URL) console.warn('⚠️ FIREBASE_DB_URL is not set: using the built-in default database. Set your own FIREBASE_DB_URL + FIREBASE_SECRET.');
  if (!process.env.FIREBASE_SECRET) console.warn('⚠️ FIREBASE_SECRET is not set: Firebase rules must allow public read/write or pairing will fail.');
  if (!allowedOrigins.length) console.warn('ℹ️ WEB_ORIGINS is not set: every website origin may call this API.');
  listenOnPorts(app, config.ports, SERVER_ID);
}

// Opens the site on every port in the list; one busy port never stops the others.
export function listenOnPorts(app, ports, serverId = '') {
  let open = false;
  return ports.map((port) => {
    const server = app.listen(port, '0.0.0.0');
    server.on('listening', () => {
      // .pair calls this server on 127.0.0.1: use a port that really opened
      if (!open || port === ports[0]) config.port = port;
      open = true;
      console.log(`🌐 Web server on port ${port} | ${serverId}`);
    });
    server.on('error', (e) => console.warn(`⚠️ Web port ${port} could not be opened: ${e?.code || e?.message || e}`));
    return server;
  });
}
const hits = new Map();
