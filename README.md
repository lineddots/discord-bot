# Roblox ↔ Discord Account Linking (No OAuth)

A complete account linking system for a Roblox game and a Discord server.

- **No Roblox OAuth.** No Roblox passwords. No Roblox cookies. No browser login.
- **Two linking methods**: Discord → Roblox and Roblox → Discord.
- **Support bot**: bug reports, player reports (checks the player played the game), game bans and ban appeals in Discord.
- **Backend**: Node.js, TypeScript, Express 5, discord.js 14.
- **Storage**: one JSON file (`data/db.json`). No database server to install or pay for.
- **Roblox side**: real Luau scripts (server Script, HMAC ModuleScript, LocalScript GUI) using `HttpService`.
- **Security**: HMAC-signed server requests, one-time hashed codes, 5-minute expiry, rate limits, duplicate prevention, atomic writes, structured logs.

---

## Contents

1. [How linking works](#how-linking-works)
2. [Project structure](#project-structure)
3. [Requirements](#requirements)
4. [Installation](#installation)
5. [Discord setup](#discord-setup)
6. [Roblox setup](#roblox-setup)
7. [Running the system](#running-the-system)
8. [Manual test with the game-server simulator](#manual-test-with-the-game-server-simulator)
9. [Automated tests](#automated-tests)
10. [Support reports and ban appeals](#support-reports-and-ban-appeals)
11. [API reference](#api-reference)
12. [Data file](#data-file)
13. [Security notes](#security-notes)
14. [Deployment](#deployment)
15. [Troubleshooting](#troubleshooting)

---

## How linking works

### Method 1: Discord → Roblox

| Step | Where | What happens |
| ---- | ----- | ------------ |
| 1 | Discord | Player runs `/link`. |
| 2 | Bot | Creates a random 8-character code that expires in 5 minutes and is tied to the Discord user. Only the SHA-256 hash is stored. |
| 3 | Discord | The bot shows the code in an ephemeral reply (only that user can see it). |
| 4 | Roblox | Player joins the game and opens the **Account Link** panel. |
| 5 | Roblox | Player enters the code under **I have a code from Discord** and presses **Link**. |
| 6 | Roblox server | `LinkServer` takes `player.UserId` from the server-side `Player` object, signs the request with HMAC-SHA256 and calls `POST /api/roblox/link`. |
| 7 | API | Verifies the signature and nonce, checks the code (exists, right direction, unused, not expired), then marks the code used and creates the link in one atomic file write. Checks stop duplicate links. |
| 8 | API → Bot | The API calls the bot's internal notification endpoint. The bot edits the original `/link` reply and sends a confirmation DM. The in-game panel shows the result. |

### Method 2: Roblox → Discord

| Step | Where | What happens |
| ---- | ----- | ------------ |
| 1 | Roblox | Player joins the game and opens the **Account Link** panel. |
| 2 | Roblox | Player presses **Get code**. |
| 3 | Roblox server | `LinkServer` gets `player.UserId` from the `Player` object, signs the request and calls `POST /api/roblox/codes`. |
| 4 | API | Creates a random 8-character code for that Roblox account. It expires in 5 minutes. |
| 5 | Roblox | The panel shows the code and the hint `/verify CODE`. |
| 6 | Discord | Player runs `/verify CODE` within 5 minutes. |
| 7 | Bot | Validates the code, marks it used and creates the link. The Roblox account comes from the code, not from the Discord user. |
| 8 | Discord | The bot confirms the link in the `/verify` reply. `/roblox`, `/whois` and `/linkstatus` now show the linked account. |

In both methods:

- If a code is invalid, expired, already used, or meant for the other method, nothing is linked and the user sees a clear message.
- If either account is already linked, the link is refused. One Discord account maps to exactly one Roblox account, and the other way round. Use `/unlink` first.
- Requesting a new code for an account makes the previous unused code invalid.
- `/unlink` also invalidates unused `/link` codes for that Discord user.

### Discord commands

| Command | Description |
| ------- | ----------- |
| `/link` | Generate a Roblox linking code (Method 1). |
| `/verify CODE` | Verify a code generated in Roblox (Method 2). Case, spaces and dashes are ignored. |
| `/unlink` | Remove the link of your Discord account. |
| `/whois USER` | View a Discord user's linked Roblox account. |
| `/roblox` | View your own linked Roblox profile. |
| `/linkstatus` | Check if you are linked, or if you have an active `/link` code. |
| `/report bug DETAILS` | Report a bug to the support channel. |
| `/report player PLAYER REASON` | Report a player. `PLAYER` is a Roblox username or User ID. The bot checks the player has played the game. |
| `/appeal REASON` | Appeal a game ban. Your Discord account must be linked to the banned Roblox account. |
| `/ban PLAYER REASON` | Ban a Roblox player from the game (support staff only). |
| `/unban PLAYER [REASON]` | Lift a game ban (support staff only). |
| `/support-panel` | Post the support ticket panel in the support channel (support staff only). |

---

## Support reports and ban appeals

Set `SUPPORT_CHANNEL_ID` in `.env` to the text channel where reports and appeals go. Without it, `/report` and `/appeal` show a setup message and save nothing. Optional: set `SUPPORT_STAFF_ROLE_ID` to a role that can use `/ban`, `/unban` and the appeal buttons. Members with **Manage Messages** or **Manage Server** can always do this.

### Ticket panel

Run `/support-panel` once as support staff. The bot posts a **Support** message in the support channel with three buttons: **Report a bug**, **Report a player** and **Ban appeal**.

- Clicking a button opens a form (Discord modal) for that request. The user fills in the fields and submits.
- The bot creates a new private text channel for the ticket in the same category as the support channel (for example `bug-username` or `player-report-name`). Only the reporter, the bot and members with `SUPPORT_STAFF_ROLE_ID` can see it. Staff reply in that channel.
- Every ticket message has a **Close ticket** button. Support staff or the ticket owner can close it; the ticket channel is deleted 5 seconds later.
- Ban appeal tickets also have **Approve appeal** and **Deny appeal** buttons for staff.
- If the bot cannot create a channel (for example it lacks **Manage Channels**), the ticket is posted in the support channel directly.

The bot needs these permissions in the support channel: **View Channel**, **Send Messages**, **Embed Links**, **Read Message History** and **Manage Channels**. Set `SUPPORT_STAFF_ROLE_ID` so your staff role can see and reply in the new ticket channels; server administrators can always see them. The slash commands `/report` and `/appeal` still work and post directly in the support channel.

### Bug reports

Run `/report bug` with the details. The bot saves the report and posts an embed in the support channel with the reporter and the report ID. The user gets an ephemeral confirmation.

### Player reports

Run `/report player` with a Roblox username or User ID and the reason.

- The API records a visit when a player joins the game. `LinkServer.server.lua` sends a signed `POST /api/roblox/visits` request for each player. A linked Roblox account also counts as played, because links are created in the game.
- If the player is not in the visit list (and not linked), the bot refuses the report with "That player has not played the game." Nothing is saved or posted.
- If the player is in the list, the embed shows the Roblox profile, User ID and when the player was last seen.
- Players who played before you added this version are recorded the next time they join. You can also use the Roblox User ID, which works for any recorded player.

### Bans, the game check and appeals

1. Staff ban a player with `/ban PLAYER REASON`. `PLAYER` can be a Roblox username or User ID. The ban is saved in the data file. Staff can lift it with `/unban`.
2. When a player joins, `LinkServer` sends a signed `POST /api/roblox/bans/check` request with the server-side `player.UserId`.
3. If the API says the account is banned, `LinkServer` kicks the player by default with the `BanKickMessage` text. The default text is an error-style message that does not say "banned" and tells the player to join Discord, link their account, and run `/appeal`. Change `BanKickMessage` (string attribute on `LinkServer`) to set your own text. Set `KickOnBan` (boolean attribute) to `false` to keep the player in the game and show the in-game **Ban appeal** panel instead.
4. `/appeal REASON` requires a linked Discord account. The bot finds the linked Roblox account and checks for an active ban. No link means "Link your Roblox account first." No active ban means "The linked Roblox account has no active ban." One open appeal per ban is allowed.
5. The appeal is posted in the support channel with **Approve appeal** and **Deny appeal** buttons. Only support staff can press them.
6. **Approve** lifts the ban and marks the appeal approved. **Deny** keeps the ban and marks the appeal denied. The embed updates, the buttons are removed, and the player gets a DM (best effort). The game sees the new state on the next ban check.

---

## Project structure

```
.
├── apps/
│   ├── api/                              Express API (Roblox-facing endpoints)
│   │   └── src/
│   │       ├── app.ts                    Routes, signature checks, rate limits, errors
│   │       ├── config.ts                 Environment validation (zod)
│   │       └── server.ts                 Entry point (start, graceful shutdown)
│   ├── bot/                              discord.js bot
│   │   └── src/
│   │       ├── commands/                 link, verify, unlink, whois, roblox, linkstatus, report, appeal, ban, unban, support-panel
│   │       ├── deployCommands.ts         CLI to register the slash commands
│   │       ├── registerCommands.ts       Registers the slash commands with Discord
│   │       ├── index.ts                  Bot entry point (gateway + notification server)
│   │       ├── notifications.ts          Confirmation edit + DM
│   │       ├── notifyServer.ts           Internal HTTP endpoint called by the API
│   │       ├── pendingLinks.ts           Remembers `/link` replies for editing
│   │       ├── support.ts                Support channel, staff check, embed builders
│   │       ├── supportInteractions.ts    Approve/Deny buttons for ban appeals
│   │       ├── store.ts                  Shared JSON data store
│   │       └── limiters.ts               Bot rate limits
│   └── roblox/
│       ├── default.project.json           Rojo project file
│       ├── README.md                      Roblox setup details
│       └── src/
│           ├── ServerScriptService/
│           │   ├── LinkServer.server.lua  Signed API calls, remotes, server-side limits
│           │   └── Hmac.lua               SHA-256 + HMAC-SHA256 in pure Luau
│           └── StarterGui/
│               └── LinkGui.client.lua     In-game "Account Link" panel
├── data/
│   └── .gitkeep                          data/db.json is created at runtime
├── packages/
│   └── shared/                           Code shared by API and bot
│       └── src/
│           ├── codes.ts                  Secure code generation + hashing
│           ├── errors.ts                 LinkError with HTTP status mapping
│           ├── store.ts                  JSON file store (lock, atomic write)
│           ├── linkingService.ts         Link/code operations
│           ├── supportService.ts         Visits, reports, bans and appeals
│           ├── robloxAuth.ts             HMAC signing + verification + nonce store
│           ├── rateLimit.ts              Fixed-window rate limiter
│           └── logger.ts                 JSON-line logger
├── scripts/
│   ├── dev.ts                            One-command start: build, API, bot
│   └── simulateGameServer.ts             CLI stand-in for the Roblox game server
├── tests/
│   ├── e2e.ts                            End-to-end workflow test (47 checks)
│   ├── setupTestEnv.ts                   Points tests at data/e2e-test.json
│   ├── tsconfig.json
│   └── lua/                              Luau test vectors + signature helper
├── .env.example
├── start.js                              Plain JavaScript start script
├── package.json
├── tsconfig.base.json
└── README.md
```

---

## Requirements

- **Node.js 20.12 or newer** (tested on Node 24) and npm 10 or newer.
- **A Discord application** with a bot token (Developer Portal access).
- **Roblox Studio** to run the game (Rojo is optional, see [Roblox setup](#roblox-setup)).
- Optional: the **Luau CLI** (`luau`) for the Lua test vectors (see [Automated tests](#automated-tests)).

No PostgreSQL, no Prisma, no database account. Links are saved in `data/db.json`.

---

## Installation

```bash
git clone https://github.com/lineddots/discord-bot roblox-discord-link
cd roblox-discord-link
npm install
cp .env.example .env
```

Fill in `.env`:

| Variable | Required | Description |
| -------- | -------- | ----------- |
| `PORT` | no (3000) | Port for the API. |
| `ROBLOX_API_SECRET` | yes | Shared secret between the Roblox server and the API. At least 32 characters. Generate: `openssl rand -hex 32`. |
| `BOT_INTERNAL_URL` | no (`http://127.0.0.1:3001`) | Where the API finds the bot's notification server. |
| `BOT_INTERNAL_SECRET` | yes | Shared secret for the internal notification endpoint. At least 32 characters. Generate: `openssl rand -hex 32`. |
| `BOT_NOTIFY_PORT` | no (3001) | Port for the bot's notification server. |
| `BOT_NOTIFY_HOST` | no (`127.0.0.1`) | Interface for the notification server. Keep `127.0.0.1` when API and bot share a host; use `0.0.0.0` only inside a private container network. |
| `DISCORD_TOKEN` | yes | Bot token from the Discord Developer Portal. |
| `DISCORD_CLIENT_ID` | yes | Application ID from the Discord Developer Portal. |
| `DISCORD_GUILD_ID` | no | If set, slash commands are registered in this server only (instant). If empty, they are registered globally (can take up to one hour). |
| `SUPPORT_CHANNEL_ID` | no* | Text channel ID for `/report` and `/appeal` posts. *Required to use the support commands. |
| `SUPPORT_STAFF_ROLE_ID` | no | Role ID that can use `/ban`, `/unban` and appeal buttons, and can see ticket channels. Without it, ticket channels are only visible to the reporter, the bot and administrators. Discord moderators (Manage Messages or Manage Server) can still use the commands, but cannot see ticket channels unless they have this role. |
| `DATA_FILE` | no (`data/db.json`) | Path of the JSON data file. |
| `LOG_LEVEL` | no (`info`) | `debug`, `info`, `warn` or `error`. Logs are JSON lines. |

The data file is created automatically on the first link or code request.

---

## Discord setup

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. **Bot** → **Reset Token** → copy the token into `DISCORD_TOKEN`.
   - No privileged intents are needed. The bot only uses `Guilds` and slash commands.
3. **General Information** → copy the **Application ID** into `DISCORD_CLIENT_ID`.
4. Create a bot invite link with the `bot` and `applications.commands` scopes. Example with the minimum permissions (`Send Messages` + `Embed Links` = `18432`):

   ```
   https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=18432&scope=bot%20applications.commands
   ```

   This is Discord's normal bot invite. It is not Roblox OAuth and there is no user login. For the support ticket panel, also grant **Manage Channels** and **Read Message History** in the Developer Portal URL generator.

5. Slash commands. The bot registers the slash commands automatically every time it starts (`npm run dev`, `npm run bot:dev` or `npm run bot:start`). To register them without starting the bot, run:

   ```bash
   npm run bot:deploy
   ```

   For instant command updates during development, set `DISCORD_GUILD_ID` in `.env` and start the bot again. Remove `DISCORD_GUILD_ID` (or empty it) and start it again to publish globally.

---

## Roblox setup

Full details are in [apps/roblox/README.md](apps/roblox/README.md). Short version:

1. Put these scripts into the place (`Rojo`: run `rojo serve apps/roblox/default.project.json` and sync; or copy them by hand in Studio):
   - `apps/roblox/src/ServerScriptService/LinkServer.server.lua` → **Script** named `LinkServer` in `ServerScriptService`
   - `apps/roblox/src/ServerScriptService/Hmac.lua` → **ModuleScript** named `Hmac` in `ServerScriptService`
   - `apps/roblox/src/StarterGui/LinkGui.client.lua` → **LocalScript** named `LinkGui` in `StarterGui`
2. Select `LinkServer` in the Explorer. In **Properties → Attributes**, add:
   - `ApiBaseUrl` (string): `http://localhost:3000` for Studio testing, or your public `https://...` URL for a published game.
   - `ApiSecret` (string): the exact value of `ROBLOX_API_SECRET`.
   - Optional: `BanKickMessage` (string) for the kick message banned players see, and `KickOnBan` (boolean, default true) to kick them or show the in-game ban appeal panel.
   - The secret exists only in this server Script. It never replicates to clients.
3. **Game Settings → Security → Allow HTTP Requests**: turn on. (The server Script also prints a warning at start-up if the configuration is missing.)
4. Play the game (or start a Studio test). A floating **Account Link** button appears. Open it to use either method.

Notes:

- In live Roblox games, `HttpService` only accepts **HTTPS** URLs. `http://localhost` and `http://127.0.0.1` work only in Roblox Studio on the same machine as the API.
- A live Roblox server cannot reach `localhost` of your computer. Deploy the API with a public HTTPS URL (see [Deployment](#deployment)).
- The LocalScript contains no secrets and sends no UserId. The server Script always reads `player.UserId` from the server-side `Player` object.

---

## Running the system

Start everything with one command:

```bash
npm run dev
```

Or with plain Node.js: `node start.js` (runs the same steps as `npm run dev`).

`npm run dev` does these steps in order:

1. **Build.** Compiles the shared package, the API and the bot.
2. **API.** Starts the API on `PORT` (default `3000`).
3. **Bot.** Starts the Discord bot. The bot registers the slash commands itself when it starts. If `DISCORD_TOKEN` or `DISCORD_CLIENT_ID` is empty, the bot is skipped with a message and the API keeps running.

Press **Ctrl+C** once to stop the API and the bot.

The API starts on `http://localhost:3000`. `GET /health` returns `{"ok":true,"status":"ok"}`. The bot logs `Registered Discord slash commands`, `Discord bot is ready` and `Internal notification server is listening` when it is online.

If the bot is offline when a Method 1 link completes, the link still succeeds. The API logs a warning and the in-game panel shows success. The bot only edits the `/link` reply and sends the DM when it is reachable.

### Run the parts separately (optional)

Each part also has its own script:

```bash
npm run build             # compile shared, API and bot
npm run bot:deploy        # register the slash commands without starting the bot (optional)
npm run api:dev           # API with auto-reload
npm run bot:dev           # Discord bot with auto-reload
```

Production-style start (after `npm run build`):

```bash
npm run api:start         # node apps/api/dist/server.js
npm run bot:start         # node apps/bot/dist/index.js
```

---

## Manual test with the game-server simulator

`scripts/simulateGameServer.ts` makes the same signed requests as `LinkServer.server.lua`, so you can test without Roblox Studio.

```bash
# Method 2, Roblox side: request a code for a Roblox player
npm run simulate:game -- request-code 123456789 Builderman
# -> prints the code. In Discord: /verify code:ABCD2345

# Method 1, Roblox side: submit a code you got from /link in Discord
npm run simulate:game -- submit-code 123456789 Builderman ABCD2345
```

The simulator reads `ROBLOX_API_SECRET` from `.env` and calls `API_BASE_URL` (default `http://127.0.0.1:3000`).

To see the complete flow, start the API and bot, run `/link` in Discord, then run `submit-code` with the code from the bot reply. The bot edits the `/link` reply and sends you a confirmation DM.

---

## Automated tests

```bash
npm run test:e2e
```

This runs `tests/e2e.ts` against the real Express API, the real bot command handlers, the real bot notification server and a real JSON data file (`data/e2e-test.json`). Only the Discord transport is faked: slash commands run through fake interaction objects and DMs are captured in memory. Real link data in `data/db.json` is not touched. **The test clears `data/e2e-test.json` first** — do not point `DATA_FILE` at production data when you run it.

The 47 checks cover:

- All eleven command definitions and their options.
- Method 1 end to end: `/link` → signed `POST /api/roblox/link` → saved link → edited reply and DM → `/roblox`, `/whois`, `/linkstatus`.
- Method 2 end to end: signed `POST /api/roblox/codes` → `/verify` → saved link → command replies.
- Invalid codes, wrong-direction codes, expired codes, reused codes and replaced codes.
- Duplicate prevention for Discord accounts and Roblox accounts, including codes created before the other account was linked.
- `/unlink`, unlinking twice, re-linking, and invalidation of unused codes on unlink.
- API authentication: missing headers, wrong secret, tampered body, stale/future timestamps, wrong path, nonce replay.
- Input validation and 404/health responses.
- Rate limits for `/link`, `/verify`, API code requests and API link attempts.
- Concurrency: the same code used twice at once, two Discord users linking the same Roblox account at once, one Discord user verifying two Roblox codes at once. Each race links exactly once and the losing request changes nothing.
- Support: signed player visit recording, bug reports, player reports that reject a player who has not played, player reports that accept a player who has played, ban checks, staff-only bans and unbans, appeal rules (linked account, active ban, one open appeal), staff approval and denial, the decision DM, the `/support-panel` post, and ticket forms that create private channels.
- Notification edge cases: closed DMs and the internal endpoint's secret and input checks.
- Roblox Lua: `Hmac.lua` against SHA-256/HMAC-SHA256 test vectors and a Lua-produced signature accepted by the real API.

The Luau checks run when the Luau CLI is at `.tools/luau/luau`; otherwise that check prints `skipped`. To enable it:

```bash
mkdir -p .tools/luau && cd .tools/luau
curl -LO https://github.com/luau-lang/luau/releases/latest/download/luau-ubuntu.zip
unzip luau-ubuntu.zip && cd ../..
npm run test:e2e
```

You can also run the Lua vectors directly: `.tools/luau/luau tests/lua/hmac_test.lua`.

Other checks:

```bash
npm run typecheck         # builds shared, typechecks API, bot, scripts and tests
npm run build             # compiles shared, API and bot to dist/
```

### What the automated tests do not cover

- A live Discord gateway connection and real Discord replies. Those need a real bot token.
- Roblox Studio: the GUI layout, `HttpService` behaviour, and RemoteFunction transport. The Lua files are syntax-checked with the Luau compiler (`luau-compile`) and the HMAC code runs in the Luau VM, but the GUI and server Script were not executed inside Roblox Studio. Test them in Studio before you publish.

---

## API reference

Base URL: `API_BASE_URL` (for example `https://link.example.com`).

Every Roblox → API request is signed. See [Request signing](#request-signing).

### `GET /health`

No authentication. Response: `{ "ok": true, "status": "ok" }`.

### `POST /api/roblox/codes` (signed)

Creates a Roblox → Discord code for the authenticated game server to show to a player.

Request body:

```json
{ "robloxUserId": "123456789", "robloxUsername": "Builderman" }
```

`robloxUserId` must be the UserId from the server-side `Player` object. It is accepted as a string (preferred) or an integer.

Responses:

- `201`: `{ "ok": true, "code": "ABCD2345", "expiresAt": "2026-12-30T14:05:00.000Z", "expiresInSeconds": 300 }`
- `400 INVALID_INPUT`, `401 UNAUTHORIZED`, `409 ROBLOX_ALREADY_LINKED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`

### `POST /api/roblox/link` (signed)

Submits a code created by `/link`.

Request body:

```json
{ "code": "ABCD2345", "robloxUserId": "123456789", "robloxUsername": "Builderman" }
```

Responses:

- `200`: `{ "ok": true, "link": { "discordUserId": "…", "discordUsername": "…", "robloxUserId": "…", "robloxUsername": "…", "linkedAt": "…" }, "message": "Linked to Discord user @name." }`
- `400 INVALID_CODE`, `400 INVALID_INPUT`, `401 UNAUTHORIZED`, `409 CODE_USED`, `409 DISCORD_ALREADY_LINKED`, `409 ROBLOX_ALREADY_LINKED`, `410 CODE_EXPIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`

Error responses have this shape:

```json
{ "ok": false, "error": { "code": "CODE_EXPIRED", "message": "That code has expired. Request a new code and try again." } }
```

`429` responses include a `Retry-After` header (seconds).

### `POST /api/roblox/visits` (signed)

Records that players joined the game. Used by `/report player` to check that the reported player has played.

Request body:

```json
{ "players": [{ "robloxUserId": "123456789", "robloxUsername": "Builderman" }] }
```

`players` must have 1 to 100 entries. Rejoining updates the last-seen time.

Responses:

- `200`: `{ "ok": true, "recorded": 1 }`
- `400 INVALID_INPUT`, `401 UNAUTHORIZED`

### `POST /api/roblox/bans/check` (signed)

Checks if a Roblox account has an active game ban. The game server sends the server-side `player.UserId`.

Request body:

```json
{ "robloxUserId": "123456789" }
```

Responses:

- `200` (banned): `{ "ok": true, "banned": true, "ban": { "id": "…", "reason": "Exploiting", "bannedAt": "…" } }`
- `200` (not banned): `{ "ok": true, "banned": false, "ban": null }`
- `400 INVALID_INPUT`, `401 UNAUTHORIZED`

### Request signing

Headers:

| Header | Value |
| ------ | ----- |
| `X-Roblox-Timestamp` | Unix time in seconds (decimal string). Must be within 5 minutes of the API clock. |
| `X-Roblox-Nonce` | Unique value per request, 8–64 characters of `A-Z a-z 0-9 -` (a GUID). A nonce is accepted once. |
| `X-Roblox-Signature` | Lowercase hex HMAC-SHA256 of the canonical string, key = `ROBLOX_API_SECRET`. |

Canonical string (lines joined with `\n`, no trailing newline):

```
METHOD
PATH
TIMESTAMP
NONCE
BODY
```

- `METHOD` is uppercase (`POST`).
- `PATH` is the request path including the query string (`/api/roblox/codes`).
- `BODY` is the exact request body string that is sent (for example the `HttpService:JSONEncode` output).

The API checks, in order: header presence and format, signature (constant-time compare), timestamp window, nonce replay. All failures return `401 UNAUTHORIZED`. The nonce cache and rate-limit counters are in memory (per process).

The Roblox implementation is in `apps/roblox/src/ServerScriptService/Hmac.lua` and `LinkServer.server.lua`. The Node reference is `packages/shared/src/robloxAuth.ts`.

### Internal bot endpoint

`POST http://BOT_INTERNAL_URL/internal/notify/link` with header `x-bot-secret: BOT_INTERNAL_SECRET`.

```json
{ "discordUserId": "…", "discordUsername": "…", "robloxUserId": "…", "robloxUsername": "…", "linkedAt": "…" }
```

Response: `{ "ok": true, "replyEdited": true, "dmSent": true }`. Keep this port private (loopback or a private network). It is called only by the API.

---

## Data file

All links, codes, support reports, player visits and bans are saved in one JSON file. Default: `data/db.json` (set `DATA_FILE` to change it). The folder and file are created automatically. Older files without `reports`, `visits` or `bans` are read as empty lists.

```json
{
  "version": 1,
  "links": [
    {
      "id": "…",
      "discordUserId": "…",
      "discordUsername": "…",
      "robloxUserId": "…",
      "robloxUsername": "…",
      "linkedAt": "2027-01-01T12:00:00.000Z"
    }
  ],
  "codes": [
    {
      "id": "…",
      "codeHash": "…",
      "direction": "DISCORD_TO_ROBLOX",
      "discordUserId": "…",
      "discordUsername": "…",
      "robloxUserId": null,
      "robloxUsername": null,
      "expiresAt": "2027-01-01T12:05:00.000Z",
      "usedAt": null,
      "createdAt": "2027-01-01T12:00:00.000Z"
    }
  ],
  "reports": [],
  "visits": [],
  "bans": []
}
```

- `reports` holds bug reports, player reports and ban appeals, with status `OPEN`, `APPROVED` or `DENIED`.
- `visits` holds each Roblox player seen in the game, with first and last seen time.
- `bans` holds game bans. Each ban has an `active` flag; lifting a ban keeps the record with `active: false`.
- The plain code is never saved. Only its SHA-256 hash is stored.
- The API and the bot are separate processes, so every change takes a lock file (`data/db.json.lock`), re-reads the file, checks the rules and writes the new file with an atomic rename. If a check fails, the file is not changed. A crash leaves the old file intact. A lock left by a crashed process is removed after 15 seconds.
- `data/db.json` is in `.gitignore`. Do not commit it: it holds Discord and Roblox account IDs, and a `git pull` would overwrite changes made by the bot. Back it up by copying the file.
- Old expired or used entries stay in `codes` until you delete them. You can remove entries with `usedAt` or `expiresAt` older than a day at any time while the bot and API are stopped.

---

## Security notes

- **No OAuth, passwords or cookies.** The Roblox side only sends the server-side `UserId` and username.
- **UserId trust.** `LinkServer.server.lua` ignores any UserId from the client. `SubmitCode` accepts only a code string; the identity comes from the `Player` argument that Roblox passes to `OnServerInvoke`.
- **Secrets stay server-side.** `ROBLOX_API_SECRET` lives in the server Script's attributes (or its constants) and is never replicated. `LinkGui.client.lua` has no secrets and only calls three RemoteFunctions (`RequestCode`, `SubmitCode`, `GetBanStatus`). `BOT_INTERNAL_SECRET` and `DISCORD_TOKEN` exist only in the API/bot environment.
- **Request authentication.** HMAC-SHA256 over method, path, timestamp, nonce and raw body; constant-time comparison; 5-minute timestamp window; one-time nonces.
- **Codes.** 8 characters from a 31-character unambiguous alphabet (about 39 bits), generated with `crypto.randomInt`, stored only as SHA-256 hashes, expire after 5 minutes, work once, and are bound to a direction and one account.
- **Duplicates.** Checks and insert happen in one locked write, so two requests cannot link the same account.
- **Rate limits.** `/link`: 5 per minute per Discord user. `/verify`: 10 per minute per Discord user. `/report`: 5 per 10 minutes per Discord user. `/appeal`: 3 per 10 minutes per Discord user. API code requests: 5 per minute per Roblox account. API link attempts: 10 per minute per Roblox account. The Roblox server Script also enforces a 3-second cooldown and 3 code requests per minute per player.
- **Support safety.** Reports, appeals, visits and ban checks use the same signed-channel rules. Only support staff can ban, unban, or press appeal buttons. `/appeal` requires a linked Discord account and an active ban on the linked Roblox account. Player reports are refused when the player has never been seen in the game.
- **Input validation.** The API and bot validate all input; usernames are limited to letters, digits and underscores; embed text is markdown-escaped.
- **Logs.** JSON lines with request method, path, status and duration, plus link events. Bodies, codes and secrets are never logged.
- **Errors.** Expected failures use `LinkError` with a safe message. Unexpected errors return a generic `500` and are logged with a stack trace.

Limitations to know:

- The JSON file store is for **one API process and one bot process** that share a local file. Do not run several API or bot instances on the same file, and do not put the file on a network drive.
- The rate limiter and nonce store are **in memory**. They reset when the process restarts.
- `pendingLinks` (the map used to edit the original `/link` reply) is also per bot process. After a bot restart the confirmation DM still works, but the old `/link` reply is not edited.
- Codes are short-lived and rate-limited, but not device-bound. A player who shares a code within 5 minutes lets someone else claim the link. The code is visible only to its owner (ephemeral reply in Discord, in-game panel in Roblox).
- `/whois` lets any Discord user see the Roblox account linked to a Discord user. That is its purpose; remove the command from `apps/bot/src/commands/index.ts` if you do not want it.

---

## Deployment

The system has two processes: the **API** and the **bot**. They share `data/db.json`, so run both on the same machine or container (for example on a bot hosting panel).

1. **Get the files and install.**

   ```bash
   git clone https://github.com/lineddots/discord-bot roblox-discord-link
   cd roblox-discord-link
   npm ci
   ```

2. **Environment.** Set these in `.env` or in the panel's environment variables (panel values win over `.env`):

   ```dotenv
   NODE_ENV=production
   PORT=3000
   ROBLOX_API_SECRET=<openssl rand -hex 32>
   BOT_INTERNAL_URL=http://127.0.0.1:3001
   BOT_INTERNAL_SECRET=<openssl rand -hex 32>
   BOT_NOTIFY_HOST=127.0.0.1
   BOT_NOTIFY_PORT=3001
   DISCORD_TOKEN=<bot token>
   DISCORD_CLIENT_ID=<application id>
   # DISCORD_GUILD_ID=<guild id>   optional, instant command registration
   SUPPORT_CHANNEL_ID=<support channel id>
   # SUPPORT_STAFF_ROLE_ID=<role id> optional, staff role for bans and appeals
   # DATA_FILE=data/db.json         optional
   LOG_LEVEL=info
   ```

3. **Start.** Use the panel startup command:

   ```bash
   npm install && node start.js
   ```

   `node start.js` builds the code, starts the API and starts the bot. The bot registers the slash commands on every start. No database is needed.

   Keep the `data` folder (or the folder named in `DATA_FILE`) on a persistent disk, and back up `data/db.json` regularly.

   If your panel restarts the process often, `npm install` on each start is fine. To skip it, run `npm ci && npm run build` once and start with `node apps/api/dist/server.js` and `node apps/bot/dist/index.js` under a process supervisor.

4. **HTTPS for the Roblox game.** Live Roblox servers only call HTTPS. Put the API behind a reverse proxy with a certificate (Caddy, Nginx, or your cloud load balancer) and expose only the API port.

   Caddy example:

   ```
   link.example.com {
       reverse_proxy 127.0.0.1:3000
   }
   ```

   - Health check path for load balancers: `GET /health` (no authentication).
   - Do not proxy `/internal/...`; that path exists only on the bot's private port 3001.
   - Then set `ApiBaseUrl` on `LinkServer` to `https://link.example.com`.

5. **Roblox place.**

   1. Sync or paste the scripts (see [Roblox setup](#roblox-setup)).
   2. Set the `ApiBaseUrl` attribute to your HTTPS URL and `ApiSecret` to the production `ROBLOX_API_SECRET`.
   3. Turn on **Allow HTTP Requests** and publish the place.

6. **Discord commands.** The bot registers them on each start. You can also run `npm run bot:deploy` once per environment. Set `DISCORD_GUILD_ID` for an instant guild-only update, then start without it when you are ready to publish globally.

### Rotating secrets

- `ROBLOX_API_SECRET`: generate a new value, put it in the API environment, restart the API, update `ApiSecret` on `LinkServer`, and publish the place. Old and new values do not work at the same time, so update both within a short window.
- `BOT_INTERNAL_SECRET`: put the same new value in the API and bot environments and restart both.
- `DISCORD_TOKEN`: reset it in the Developer Portal, update `.env`, restart the bot.

### Backups

Copy `data/db.json`. It holds all links. Links survive any restart or redeploy as long as the data file is kept.

---

## Troubleshooting

| Symptom | Cause and fix |
| ------- | ------------- |
| `[dev] DATABASE_URL is not set` | This message is from an old version. Update the code (`git pull`), then start again. The current version needs no database. |
| `/report` or `/appeal` says "Support reports are not set up yet" | Set `SUPPORT_CHANNEL_ID` to a text channel ID the bot can post in, then restart the bot. |
| `/report player` says "That player has not played the game" | No visit is recorded for that player. The player must join the game after this version is installed, or the player must be linked. Use the Roblox User ID or exact username. |
| "Only support staff can do that" | Give the member the `SUPPORT_STAFF_ROLE_ID` role, or the Discord **Manage Messages** / **Manage Server** permission. |
| In-game ban panel does not open for a banned player | The game server must have the latest `LinkServer` and `LinkGui` scripts, and the ban must be active. Check the server output for `[AccountLink]` warnings and test `POST /api/roblox/bans/check`. |
| Player is banned but in-game panel says they are not | The ban check runs when the player joins. Rejoin after the ban is created, and make sure the API data file is the same one used by the bot. |
| Roblox panel: "Account linking is not available right now." | `LinkServer` is not configured. Add the `ApiBaseUrl` and `ApiSecret` attributes (secret ≥ 32 characters). Check the server output for the `[AccountLink]` warning. |
| Roblox panel: "Could not reach the linking server." | In Studio: enable **Allow HTTP Requests** and check the API is running. In a live game: the URL must be public `https://`. Check the API URL and the reverse proxy. |
| API returns `401 UNAUTHORIZED` for every Roblox request | `ApiSecret` on `LinkServer` does not equal `ROBLOX_API_SECRET`, or the server clock is more than 5 minutes off. Check the API log field `reason` (`bad_signature`, `expired`, `replay`, `missing_headers`). |
| In-game: "That code is invalid" for a `/link` code | The code was created by the other method, was mistyped, or a newer `/link` replaced it. Request a new code. |
| In-game or Discord: "That code has expired" | Codes last 5 minutes. Request a new code. |
| "Already linked" errors | One account is linked. Run `/unlink` in Discord, then link again. |
| Slash commands do not appear in Discord | The bot registers them on start: check the bot log for `Registered Discord slash commands` and for errors. You can also run `npm run bot:deploy`. Check the bot was invited with the `applications.commands` scope. With global registration, wait up to one hour or set `DISCORD_GUILD_ID` during development. |
| Bot logs `Invalid bot configuration` | A required variable is missing in `.env`. The log lists each missing or invalid variable. |
| Link works in game but no DM arrives | The user has direct messages closed, or the bot could not reach the user. The link is saved; the user can run `/roblox` or `/linkstatus`. Check the bot log for "Confirmation DM not sent". |
| The `/link` reply is not edited after linking | The bot was offline or restarted between `/link` and the code submission. The DM is still attempted. Check `BOT_INTERNAL_URL` and `BOT_INTERNAL_SECRET`. |
| `Timed out waiting for the data file lock` | Another process holds the lock, or a lock file was left behind. Make sure only one API and one bot use the data file, then delete `data/db.json.lock` if it is older than a few seconds. |
| `The data file ... is not valid JSON` | The file was edited by hand and is broken. Fix the JSON or restore a backup. |
| `npm warn install-scripts ... esbuild` | npm blocked the esbuild install script. Run `npm install-scripts approve esbuild` or `npm rebuild esbuild`. The lockfile already lists the approved version. |
| `test:e2e` fails | Run `npm install` first. The test needs `.env` with `ROBLOX_API_SECRET` and `BOT_INTERNAL_SECRET`. It uses `data/e2e-test.json`, not your real data. |

For more Roblox-specific help, see [apps/roblox/README.md](apps/roblox/README.md).
