# PASIYA MD Bot Backend

Node.js 20+ WhatsApp bot runtime and API backend. Pairing Website and Master Dashboard are separate projects.

## Setup
1. Copy `.env.example` to `.env` (or add the variables in your host).
2. Set `OWNER_NUMBER`, `FIREBASE_DB_URL`, `FIREBASE_SECRET`, `PASIYA_API_KEY`, and `MASTER_ADMIN_PASSWORD`.
3. Set `SERVER_PRIORITY=1` on the owner server, `2` on the next, etc. The owner session runs by default on priority 1 (or when priority is unset) and is disabled on higher-priority-number servers; `RUN_MAIN_SESSION=true/false` can override this if needed. Keep each `SERVER_ID` unique and stable across restarts.
4. Set the same Firebase database and secret on every bot server.
5. `WEB_ORIGINS` is optional now (empty = any site, `*.vercel.app` always allowed). If you set it, use the Vercel domains comma-separated.
6. Install with `npm install`, run with `npm start`. Requires Node.js 20+ and ffmpeg/python3 where media features need them.

## Identity values
- `SESSION_ID`: unique bot session ID, e.g. `bot-01`; use a different ID for each separately paired WhatsApp number. Keep it stable across redeploys for that same bot.
- `SERVER_ID`: unique host/server ID, e.g. `server-01`; same for all bot processes on that host only if they share the server identity intentionally.
- `SERVER_PRIORITY`: numeric order for pairing allocation; lower number fills first (use 1 for Hostless, 2 for Altare, 3 for a later server).
- `RUN_MAIN_SESSION`: optional override for whether this server starts the owner WhatsApp session; by default it is enabled on priority 1 and disabled on higher priority numbers.
- `MAX_SESSIONS`: fallback capacity for that server; the Master Dashboard can override each server separately.

Never run the same WhatsApp session on two servers at once. Keep `.env` private.

## Per-number settings (new)
Every linked number has its own settings (mode, reply style, bot name, reactions, auto features).
The owner of a linked number sends `.webpass` to their own bot on WhatsApp, receives a password, and logs in at
Pair Web ➜ *My bot settings* with their number + that password. Each number has its own stable password; sending `.webpass` again returns the same password.
Global defaults, server limits and the admin password are managed in the Master Dashboard.

## v1.4 changes
- Settings are now **web only** (Pair Web ➜ My bot settings, login with `.webpass`). The old `.settings`, `.public`, `.autoreact`, `.aimode` ... commands were removed; the owner gets a hint if he types them.
- New web settings: **Inbox only** mode, AI name, `.ai` command on/off, **Auto-reply AI** on/off (+ also in groups), status reaction emoji.
- Menu ➜ **Owner** now shows the owner profile card (name, location, skills, website).
- `.song` / `.play` / `.video` use the built-in yt-dlp downloader with the owner-managed cookie jar when configured.
- `.facebook` has a page-scrape fallback when yt-dlp fails; `.tiktok` keeps its tikwm fallback.
- Status auto react rewritten (LID-safe, random/own emoji, logs every reaction in the host logs).
- Optional env: `PAIR_WEB_URL` (shown on the owner card for the bot owner).

## v1.5 changes
- `.song` / `.play` / `.video` / `.csong` use the built-in yt-dlp engine; the owner may configure a cookie file when a login is legitimately required.
- `.csong <WhatsApp channel link> <song name>` posts YouTube song details (title, artist, duration) and the audio to a channel where the bot is an admin. `.csongcap <text>` adds extra caption text; `.csongcap clear` removes it.
- **AI now downloads.** When the AI runs `song` / `play` / `video` it searches AND sends the file at once (no number to pick).
- **Facebook / TikTok audio, document and voice note fixed.** Cause: no ffmpeg on some hosts. The bot now finds ffmpeg itself (system -> bundled `ffmpeg-static`).
- **Status seen / react fixed** (it worked only sometimes). Causes fixed: settings reset by a failed Firebase read, statuses sent in parallel, no retry, late statuses dropped, no timeouts, frozen sockets (new 90 s watchdog restarts a frozen number).
- **Channel tools (Master Dashboard, admin only):** follow a channel, react to a post, vote in a poll with N bots, and auto react to every new post with your own emoji pack. `.followchannel`, `.channelreact`, `.postreact` now resolve the channel link correctly.
- Channel **poll voting** needs a Baileys build that has a channel-poll vote call; Baileys 6.7.x does not. The dashboard button reports this clearly.


### Per-number web settings password
Each WhatsApp number receives its own stable password. Repeating `.webpass` returns the same number-specific password. Set the same `WEBPASS_SECRET` (at least 16 characters) on every bot server. If omitted, `MASTER_ADMIN_PASSWORD` or `FIREBASE_SECRET` is used as the derivation secret.

### WhatsApp online visibility
Pair Web → My bot settings → WhatsApp online visibility supports Hidden (default), Everyone, and Owner only. Hidden does not send online/typing presence; Owner only sends chat presence only in the owner's chat; Everyone enables account-wide online presence. WhatsApp's own privacy rules still apply.


## Admin deletion / stale-server protection (Nov 2026)
- Admin deletion writes a durable `deletedBots/<encoded-phone>` tombstone before removing the registry and Firebase auth data.
- Every updated server checks this tombstone before starting a linked session, before writing its registry entry, and during lease renewal.
- A stale server coming back online cannot restore a deleted bot. The tombstone remains until the owner deliberately starts a fresh pairing request for that number.
- Update **every bot server** to this release. An old deployment does not know about tombstones and can still write stale registry data.
- Keep the existing Firebase Realtime Database URL, root (`FIREBASE_ROOT`) and credentials. Do not create a new database.


## Full admin delete and dashboard cleanup (Nov 2026)
- Admin delete writes `deletedBots/<phone>` first, then deletes the linked number's registry, lease, WhatsApp auth (`sessions/<id>`), per-number settings, AI secrets/preferences, web password, and pair reservation.
- The delete handler also removes stale copies of that number from every saved `servers/<serverId>/sessions` heartbeat, so an offline server's old dashboard card disappears immediately.
- `/api/admin/data` filters every server snapshot against `deletedBots`, making tombstones authoritative even if an old heartbeat remains.
- The server ID for the cleanup job is recovered from the registry, prior tombstone, or saved server heartbeat.
- For multi-server deployments, all bot servers must use the same `FIREBASE_DB_URL`, `FIREBASE_ROOT`, and `FIREBASE_SECRET` (if used). If they point at different Firebase roots, one server cannot clean records stored under another root.


## v1.6 changes
### YouTube request protection
- `YT_MIN_REQUEST_GAP_MS` (default `5000`): minimum gap between yt-dlp requests.
- `YT_BOT_COOLDOWN_MINUTES` (default `30`): pause after YouTube's bot-check response.
- `YT_RATE_COOLDOWN_MINUTES` (default `15`): pause after HTTP 429 / rate-limit responses.
- `YT_MAX_QUEUED_REQUESTS` (default `6`): bound the in-memory request queue.
- `YTDLP_REMOTE_COMPONENTS=0`: disable yt-dlp's EJS remote component download if the host blocks GitHub.
- Cooldowns are per running process; if multiple replicas share one outbound IP, use one replica or coordinate limits across replicas. These safeguards reduce request pressure but cannot remove a restriction already imposed by YouTube or guarantee downloads from datacenter IPs.

- YouTube requests use one standard yt-dlp path; player-client rotation and repeated fallback attempts after bot-checks were removed.
- Added serialized requests, a delay measured from request completion, bounded queueing, and in-memory search / metadata caches.
- HTTP 429 and anti-bot responses activate automatic cooldowns. Requests are paused locally rather than repeatedly sent to a restricted IP.
- `.ytcheck` is local-only and reports runtime / FFmpeg / queue / cooldown state without making a test request to YouTube.
- The `scrapers/youtube.js` helper now reuses the shared YouTube engine rather than starting a second yt-dlp request path.
- These safeguards reduce request pressure but cannot unblock an IP restricted by YouTube or guarantee that datacenter IPs can download videos.
- Status auto-seen and auto-react are enabled by default in this build; the web settings can turn either one off. The bot must stay connected to receive new status events.
- `.jid` shows the bot jid; `.jid <number>`, `.jid <channel link>` and `.jid <group invite link>` give the number / channel / group jid (owner only).
- `.fb` = `.facebook`, `.tt` = `.tiktok`.
- `.csongch <channel link>` saves a default channel. Then send an audio/video to the bot inbox and reply to it with `.csong` (or `.csong <channel link> <title>`) to post it to the channel.
