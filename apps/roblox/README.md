# Roblox side

This folder contains the Roblox scripts for the linking system. They use `HttpService` and a shared secret. There is no OAuth, no password field and no cookie.

| File | Roblox instance | Where |
| ---- | --------------- | ----- |
| `src/ServerScriptService/LinkServer.server.lua` | Script `LinkServer` | `ServerScriptService` |
| `src/ServerScriptService/Hmac.lua` | ModuleScript `Hmac` | `ServerScriptService` (child of the same parent as `LinkServer`) |
| `src/StarterGui/LinkGui.client.lua` | LocalScript `LinkGui` | `StarterGui` |

`LinkServer` requires `script.Parent:WaitForChild("Hmac")`, so `Hmac` must be a **sibling** of `LinkServer` in `ServerScriptService`.

## Install

### Option A: Rojo

1. Install the [Rojo CLI](https://rojo.space/) and the Rojo Studio plugin.
2. From the project root, run:

   ```bash
   rojo serve apps/roblox/default.project.json
   ```

3. In Roblox Studio, open the place, open the Rojo plugin, connect to `localhost:34872`, and sync.

### Option B: manual copy

1. In Roblox Studio, open **View → Explorer**.
2. Right-click `ServerScriptService` → **Insert Object → Script**. Rename it to `LinkServer`, delete the default code, and paste the contents of `src/ServerScriptService/LinkServer.server.lua`.
3. Right-click `ServerScriptService` → **Insert Object → ModuleScript**. Rename it to `Hmac` and paste `src/ServerScriptService/Hmac.lua`.
4. Right-click `StarterGui` → **Insert Object → LocalScript**. Rename it to `LinkGui` and paste `src/StarterGui/LinkGui.client.lua`.
5. Right-click `ReplicatedStorage` → **Insert Object → Folder** and rename it to `LinkRemotes` (optional; the server creates it if it is missing).

## Configure

1. Select `LinkServer` in the Explorer.
2. In **Properties**, scroll to **Attributes** and click **Add Attribute** twice:
   - `ApiBaseUrl` — type **string**. Use `http://localhost:3000` for Studio on the same machine as the API. Use your public `https://...` URL for live games.
   - `ApiSecret` — type **string**. Paste the value of `ROBLOX_API_SECRET` from the API `.env`. It must be at least 32 characters.
3. Open **Home → Game Settings → Security** and turn on **Allow HTTP Requests**.
4. Optional ban settings on `LinkServer` (attributes):
   - `BanKickMessage` (string): the kick message for banned players. It must be a string. The default is an error-style message that does not say "banned" and tells the player to link their account and run `/appeal` in Discord.
   - `KickOnBan` (boolean): default `true`. Banned players are kicked when they join. Set it to `false` to keep them in the game and show the in-game **Ban appeal** panel instead.
5. Play the game. The server output shows `[AccountLink] Linking server ready. API: ...` when the configuration is valid.

For a quick test you can also edit `DEFAULT_API_BASE_URL` / `DEFAULT_API_SECRET` at the top of `LinkServer.server.lua`. Do not commit a real secret, and use the attributes for production.

## Using the panel in game

A floating **Account Link** button appears in the top-right corner. It opens the panel (the button then reads **Close panel**; the `X` in the panel also closes it).

- **I have a code from Discord** (Method 1): run `/link` in Discord, type the 8-character code into the text box, then press **Link** (or press Enter in the box). The panel shows the result, for example "Success! This Roblox account is now linked to @name." or an error such as "That code has expired. Request a new code and try again."
- **Get code for Discord** (Method 2): press **Get code**. The panel shows a code and the hint `In Discord, run /verify CODE within 5 minutes.` The code box is selectable and copyable. Run `/verify` with that code in Discord. The Discord bot confirms the link in its reply.
- **Ban appeal**: when the player joins, the server asks the API if the account is banned. By default the server then kicks the player with the `BanKickMessage` text (error-style, no word "banned", with `/appeal` steps). If `KickOnBan` is `false`, the player stays in the game and the panel opens on its own with a red **Ban appeal** box that shows the ban reason and the `/appeal` steps.
- **Support**: a Support section at the bottom of the panel tells players to use the Discord support channel and the Support ticket panel for bug reports, player reports and ban appeals.

The panel is built by code, so there is no separate model or image asset to import. It resets with `ResetOnSpawn = false`, scales down on small screens, and creates itself again if the player respawns.

## What the scripts do

### `LinkServer.server.lua` (server Script)

- Creates three `RemoteFunction` objects in `ReplicatedStorage/LinkRemotes`: `RequestCode`, `SubmitCode` and `GetBanStatus`. The server creates them; clients cannot replace them.
- On join (and for players already in the server at start):
  - Sends a signed `POST /api/roblox/visits` with the player's `UserId` and username. The API uses this to verify player reports.
  - Sends a signed `POST /api/roblox/bans/check` with the player's `UserId`.
  - If the account is banned and `KickOnBan` is not `false`, calls `player:Kick(BAN_KICK_MESSAGE)`.
  - `GetBanStatus.OnServerInvoke(player)` returns `{ ok = true, banned, reason, bannedAt }`. It waits up to 6 seconds if the check is still running. It never returns a ban list or secret.
- `RequestCode.OnServerInvoke(player)`:
  - Enforces a 3-second cooldown and at most 3 code requests per minute per player.
  - Calls `POST /api/roblox/codes` with `robloxUserId = tostring(player.UserId)` and the username from `Players:GetNameFromUserIdAsync(player.UserId)` (fallback: `player.Name`).
  - Returns `{ ok = true, code, expiresInSeconds, message }` or `{ ok = false, code, message }`.
- `SubmitCode.OnServerInvoke(player, code)`:
  - Accepts only a string, normalizes it (uppercase, removes spaces and dashes) and checks its shape.
  - Enforces the cooldown, then calls `POST /api/roblox/link` with the code, `player.UserId` and the username.
  - Returns `{ ok = true, message }` or `{ ok = false, code, message }` with the API's user-facing message (invalid, expired, already used, already linked, rate limited, network error).
- **Identity**: the UserId always comes from the `Player` argument that Roblox passes to `OnServerInvoke`. Nothing from the client is used to identify the player.
- **Signing**: each request sends `X-Roblox-Timestamp` (`os.time()`), `X-Roblox-Nonce` (`HttpService:GenerateGUID(false)`) and `X-Roblox-Signature` = HMAC-SHA256(secret, `METHOD\nPATH\nTIMESTAMP\nNONCE\nBODY`). See `packages/shared/src/robloxAuth.ts` for the server-side check.
- **Transport**: `ApiBaseUrl` must start with `https://`, except `http://localhost` and `http://127.0.0.1`, which are accepted for Studio only. The script refuses to send requests otherwise and logs a warning.
- Errors from `HttpService` are caught with `pcall`. The player sees a short message; details go to the server output with `warn`.

### `Hmac.lua` (server ModuleScript)

Pure Luau SHA-256 and HMAC-SHA256 (uses the built-in `bit32` library). The output matches Node.js `crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex')`. The test vectors live in `tests/lua/hmac_test.lua`.

### `LinkGui.client.lua` (LocalScript)

Builds the `AccountLinkGui` ScreenGui and calls only `RequestCode`, `SubmitCode` and `GetBanStatus`. It has no secret, no API URL and no UserId logic. Remote errors and lost connections become normal on-screen messages. Buttons are disabled while a request is running, so a double click cannot send two requests. When `GetBanStatus` reports a ban, the panel opens and shows the Ban appeal box.

## Security checklist before publishing

- [ ] `ApiSecret` is set on `LinkServer` (attribute or constant) and equals `ROBLOX_API_SECRET`. It does not appear in any LocalScript, ModuleScript that replicates to clients, or `ReplicatedStorage`.
- [ ] `ApiBaseUrl` uses `https://` and points to the public API behind a TLS reverse proxy.
- [ ] **Allow HTTP Requests** is on.
- [ ] You reviewed the Explorer to confirm nothing named `ApiSecret` exists outside `ServerScriptService`.
- [ ] The secret in `LinkServer` is only visible in Studio to people who can edit the place. Use Team Create permissions or a private place for production secrets, and rotate the secret if the place file is shared.

## Local testing with Roblox Studio

1. Start the API and bot (`npm run dev`). No database is needed; data is saved in `data/db.json`.
2. In Studio, set `ApiBaseUrl = http://localhost:3000` and `ApiSecret` to your local `ROBLOX_API_SECRET`.
3. Press **Play** (F5). Open the Account Link panel.
4. Method 1: run `/link` in Discord, type the code in the panel, press **Link**. Check the panel, the edited `/link` reply, and the DM.
5. Method 2 (press **Stop**, then **Play** again for a fresh player, or use a second Studio client): press **Get code**, then run `/verify CODE` in Discord with the code shown.
6. Error paths to try: enter a wrong code ("invalid"), wait more than 5 minutes before using a code ("expired"), use the same code twice ("already used" / "expired" for `/link` codes that were replaced), and link an account that is already linked ("already linked").

A live Roblox server cannot reach `localhost`. For a published game, deploy the API with a public HTTPS URL first (see the root `README.md`, section **Deployment**).
