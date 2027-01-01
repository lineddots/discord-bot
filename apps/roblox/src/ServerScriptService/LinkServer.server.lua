--[[
	LinkServer.server.lua

	Server-side linking logic for the Roblox <-> Discord account linking system.

	Security rules that this script follows:
	  * The Roblox UserId ALWAYS comes from the server-side Player object.
	    Values sent by a LocalScript are never trusted for identity.
	  * The API secret lives only in this server Script (an Attribute or the
	    constant below). It is never sent to clients.
	  * Every API request is signed with HMAC-SHA256 (method, path, timestamp,
	    nonce, body). The API rejects old timestamps and reused nonces.
	  * The API base URL must be https:// for live games. http:// is accepted
	    only for localhost / 127.0.0.1 (Roblox Studio testing).

	Setup (see apps/roblox/README.md):
	  1. Put this file and Hmac.lua in ServerScriptService.
	  2. Put LinkGui.client.lua in StarterGui.
	  3. Select LinkServer and add Attributes:
	       ApiBaseUrl  string  For example "https://link.example.com"
	       ApiSecret   string  The ROBLOX_API_SECRET value from the API .env
	     (Or edit DEFAULT_API_BASE_URL / DEFAULT_API_SECRET below.)
	  4. Enable HttpService requests for the experience.
]]

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")
local Hmac = require(script.Parent:WaitForChild("Hmac"))

-- ============================================================================
-- Configuration
-- ============================================================================

-- Prefer the ApiBaseUrl and ApiSecret attributes on this script. The constants
-- below are only fallbacks for quick local testing. Never put ApiSecret in a
-- LocalScript, ModuleScript, or any object that replicates to clients.
local DEFAULT_API_BASE_URL = "http://localhost:3000"
local DEFAULT_API_SECRET = ""

-- Server-side limits per player, applied before any API request is made.
local MIN_SECONDS_BETWEEN_REQUESTS = 3
local MAX_CODE_REQUESTS_PER_MINUTE = 3

-- When a player is banned, kick them by default with an error-style message
-- that does not say "banned" and tells them how to appeal in Discord.
-- Change the text with the BanKickMessage attribute (string).
-- Set the KickOnBan attribute (boolean) to false to keep the player in the game
-- and show the in-game Ban appeal panel instead.
local DEFAULT_BAN_KICK_MESSAGE = "Error: You cannot join this game right now. If you think this is a mistake, join our Discord server, link your Roblox account, and run /appeal."
local BAN_KICK_MESSAGE = tostring(script:GetAttribute("BanKickMessage") or DEFAULT_BAN_KICK_MESSAGE)
local KICK_ON_BAN = script:GetAttribute("KickOnBan") ~= false

local function trimTrailingSlashes(value)
	return (string.gsub(value, "/+$", ""))
end

local API_BASE_URL = trimTrailingSlashes(tostring(script:GetAttribute("ApiBaseUrl") or DEFAULT_API_BASE_URL))
-- The secret is kept in a local variable and is never returned to clients.
local API_SECRET = tostring(script:GetAttribute("ApiSecret") or DEFAULT_API_SECRET)

local function isLocalUrl(url)
	return string.match(url, "^https?://localhost[:/]") ~= nil
		or string.match(url, "^https?://127%.0%.0%.1[:/]") ~= nil
end

local function isConfigured()
	if #API_SECRET < 32 then
		return false
	end
	if string.sub(API_BASE_URL, 1, 8) == "https://" then
		return true
	end
	return isLocalUrl(API_BASE_URL)
end

if isConfigured() then
	print("[AccountLink] Linking server ready. API: " .. API_BASE_URL)
else
	warn(
		"[AccountLink] Not configured. Add ApiBaseUrl and ApiSecret attributes to LinkServer "
			.. "(ApiSecret must be at least 32 characters). Live games must use an https:// URL."
	)
end

-- ============================================================================
-- Remotes (created by the server; clients cannot replace them)
-- ============================================================================

local remotes = ReplicatedStorage:FindFirstChild("LinkRemotes")
if not remotes then
	remotes = Instance.new("Folder")
	remotes.Name = "LinkRemotes"
	remotes.Parent = ReplicatedStorage
end

local function getOrCreateRemote(name)
	local existing = remotes:FindFirstChild(name)
	if existing and existing:IsA("RemoteFunction") then
		return existing
	end
	local remote = Instance.new("RemoteFunction")
	remote.Name = name
	remote.Parent = remotes
	return remote
end

local requestCodeRemote = getOrCreateRemote("RequestCode")
local submitCodeRemote = getOrCreateRemote("SubmitCode")
local getBanStatusRemote = getOrCreateRemote("GetBanStatus")

-- ============================================================================
-- Per-player server-side state (cooldowns and request counts)
-- ============================================================================

-- playerState[player] = { lastActionAt = number, codeRequestTimes = { number } }
local playerState = {}
local banStatus = {}

local function getState(player)
	local state = playerState[player]
	if not state then
		state = { lastActionAt = 0, codeRequestTimes = {} }
		playerState[player] = state
	end
	return state
end

Players.PlayerRemoving:Connect(function(player)
	playerState[player] = nil
	banStatus[player] = nil
end)

-- ============================================================================
-- Helpers
-- ============================================================================

-- The account username. GetNameFromUserIdAsync is authoritative; player.Name
-- is an acceptable fallback if the lookup fails.
local function getRobloxUsername(player)
	local ok, name = pcall(function()
		return Players:GetNameFromUserIdAsync(player.UserId)
	end)
	if ok and type(name) == "string" and #name > 0 then
		return name
	end
	return player.Name
end

local function errorResult(code, message)
	return { ok = false, code = code, message = message }
end

--[[
	Send a signed request to the linking API.

	Signature input (exactly like packages/shared/src/robloxAuth.ts):
		METHOD \n PATH \n TIMESTAMP \n NONCE \n BODY
	Every line is joined with "\n". The signature is lowercase hex HMAC-SHA256.

	Returns the decoded success table, or { ok = false, code = ..., message = ... }.
]]
local function callApi(method, path, payload)
	if not isConfigured() then
		return errorResult("NOT_CONFIGURED", "Account linking is not available right now. Try again later.")
	end

	local body = HttpService:JSONEncode(payload)
	local timestamp = tostring(os.time())
	local nonce = HttpService:GenerateGUID(false)
	local canonical = table.concat({ string.upper(method), path, timestamp, nonce, body }, "\n")
	local signature = Hmac.hmacSha256Hex(API_SECRET, canonical)

	local httpOk, response = pcall(function()
		return HttpService:RequestAsync({
			Url = API_BASE_URL .. path,
			Method = method,
			Headers = {
				["Content-Type"] = "application/json",
				["X-Roblox-Timestamp"] = timestamp,
				["X-Roblox-Nonce"] = nonce,
				["X-Roblox-Signature"] = signature,
			},
			Body = body,
		})
	end)

	if not httpOk then
		-- Roblox Studio without "Allow HTTP Requests", or a network outage.
		warn("[AccountLink] HTTP request failed: " .. tostring(response))
		return errorResult("NETWORK_ERROR", "Could not reach the linking server. Try again later.")
	end

	local decodedOk, decoded = pcall(function()
		return HttpService:JSONDecode(response.Body)
	end)

	if not decodedOk or type(decoded) ~= "table" then
		warn("[AccountLink] Unexpected response (" .. tostring(response.StatusCode) .. "): " .. tostring(response.Body))
		return errorResult("SERVER_ERROR", "The linking server sent an unexpected response. Try again later.")
	end

	if response.Success and decoded.ok == true then
		return decoded
	end

	-- The API always sends { ok = false, error = { code, message } } for failures.
	local errorInfo = decoded.error
	if type(errorInfo) == "table" then
		return errorResult(
			tostring(errorInfo.code or "SERVER_ERROR"),
			tostring(errorInfo.message or "Something went wrong. Try again later.")
		)
	end

	return errorResult("SERVER_ERROR", "Something went wrong. Try again later.")
end

-- ============================================================================
-- Support: player visits and ban check
-- ============================================================================

-- Tell the API that this player joined. The API uses this to check that a
-- reported player has really played the game.
local function recordVisit(player)
	local result = callApi("POST", "/api/roblox/visits", {
		players = {
			{
				robloxUserId = tostring(player.UserId),
				robloxUsername = getRobloxUsername(player),
			},
		},
	})
	if not result.ok then
		warn("[AccountLink] Could not record player visit: " .. tostring(result.message))
	end
end

-- Ask the API if this player is banned. The result is stored for GetBanStatus.
local function checkBan(player)
	local result = callApi("POST", "/api/roblox/bans/check", {
		robloxUserId = tostring(player.UserId),
	})
	if not result.ok then
		banStatus[player] = { banned = false }
		return
	end

	local banInfo = type(result.ban) == "table" and result.ban or nil
	local banned = result.banned == true
	banStatus[player] = {
		banned = banned,
		reason = banInfo and banInfo.reason or nil,
		bannedAt = banInfo and banInfo.bannedAt or nil,
	}

	if banned and KICK_ON_BAN then
		pcall(function()
			player:Kick(BAN_KICK_MESSAGE)
		end)
	end
end

-- The client asks for the ban state. Wait briefly if the check is still running.
getBanStatusRemote.OnServerInvoke = function(player)
	local waited = 0
	while banStatus[player] == nil and waited < 6 do
		task.wait(0.1)
		waited = waited + 0.1
	end

	local status = banStatus[player]
	if not status then
		return { ok = true, banned = false, reason = "", bannedAt = "" }
	end
	return {
		ok = true,
		banned = status.banned == true,
		reason = status.reason or "",
		bannedAt = status.bannedAt or "",
	}
end

local function handlePlayer(player)
	task.spawn(function()
		recordVisit(player)
	end)
	task.spawn(function()
		checkBan(player)
	end)
end

Players.PlayerAdded:Connect(handlePlayer)
for _, player in ipairs(Players:GetPlayers()) do
	handlePlayer(player)
end

-- ============================================================================
-- Method 2, step 3-5: create a code for the player to use with /verify
-- ============================================================================

requestCodeRemote.OnServerInvoke = function(player)
	local state = getState(player)
	local now = os.time()

	if now - state.lastActionAt < MIN_SECONDS_BETWEEN_REQUESTS then
		return errorResult("COOLDOWN", "Please wait a moment before you try again.")
	end

	-- Keep only code requests from the last 60 seconds.
	local recent = {}
	for _, requestTime in ipairs(state.codeRequestTimes) do
		if now - requestTime < 60 then
			table.insert(recent, requestTime)
		end
	end
	state.codeRequestTimes = recent

	if #recent >= MAX_CODE_REQUESTS_PER_MINUTE then
		return errorResult("RATE_LIMITED", "Too many code requests. Wait a minute and try again.")
	end

	state.lastActionAt = now

	-- The UserId comes from the Player object on the server, never from the client.
	local result = callApi("POST", "/api/roblox/codes", {
		robloxUserId = tostring(player.UserId),
		robloxUsername = getRobloxUsername(player),
	})

	if result.ok then
		table.insert(state.codeRequestTimes, now)
		return {
			ok = true,
			code = result.code,
			expiresInSeconds = result.expiresInSeconds,
			message = "Code created. Run /verify in Discord within 5 minutes.",
		}
	end

	return errorResult(result.code, result.message)
end

-- ============================================================================
-- Method 1, step 5-8: submit a code the player received from /link
-- ============================================================================

submitCodeRemote.OnServerInvoke = function(player, submittedCode)
	if type(submittedCode) ~= "string" then
		return errorResult("INVALID_CODE", "Enter the code you received from Discord.")
	end

	-- Accept the same input shapes as the backend: trim, uppercase, drop spaces and dashes.
	local code = string.upper(submittedCode)
	code = string.gsub(code, "%s", "")
	code = string.gsub(code, "%-", "")
	if #code < 4 or #code > 32 or string.match(code, "^[A-Z0-9]+$") == nil then
		return errorResult("INVALID_CODE", "That code is invalid. Check the code and try again.")
	end

	local state = getState(player)
	local now = os.time()
	if now - state.lastActionAt < MIN_SECONDS_BETWEEN_REQUESTS then
		return errorResult("COOLDOWN", "Please wait a moment before you try again.")
	end
	state.lastActionAt = now

	local result = callApi("POST", "/api/roblox/link", {
		code = code,
		robloxUserId = tostring(player.UserId),
		robloxUsername = getRobloxUsername(player),
	})

	if result.ok then
		local discordLabel = "your Discord account"
		if type(result.link) == "table" then
			local discordUsername = result.link.discordUsername
			if type(discordUsername) == "string" and #discordUsername > 0 then
				discordLabel = "@" .. discordUsername
			end
		end
		return {
			ok = true,
			message = "Success! This Roblox account is now linked to " .. discordLabel .. ".",
		}
	end

	return errorResult(result.code, result.message)
end
