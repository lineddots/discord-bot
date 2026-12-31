-- Usage (from the project root):
--   luau tests/lua/sign.lua -a POST /api/roblox/codes 1767225600 <nonce> <body> <secret>
--
-- Builds the canonical string exactly like callApi() in LinkServer.server.lua
-- and prints the HMAC-SHA256 signature. The e2e test compares this with the
-- Node.js implementation and sends the result to the real API.

local Hmac = require("../../apps/roblox/src/ServerScriptService/Hmac")

local method, path, timestamp, nonce, body, secret = ...

if not method or not path or not timestamp or not nonce or not body or not secret then
	error("expected 6 arguments: METHOD PATH TIMESTAMP NONCE BODY SECRET")
end

local canonical = table.concat({ string.upper(method), path, timestamp, nonce, body }, "\n")
print(Hmac.hmacSha256Hex(secret, canonical))
