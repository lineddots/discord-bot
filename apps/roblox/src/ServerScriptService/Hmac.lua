--[[
	Hmac.lua - SHA-256 and HMAC-SHA256 in pure Luau.

	LinkServer.server.lua uses this module to sign requests to the linking API.
	This is a server-only ModuleScript. Never require it from a LocalScript.

	The output matches Node.js exactly:
		crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex')
]]

local Hmac = {}

-- SHA-256 round constants.
local K = {
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
}

local MASK = 0xFFFFFFFF
local BLOCK_SIZE = 64
local TWO_POW_32 = 4294967296

-- Keep every value in the unsigned 32-bit range after an addition.
local function wrap(value)
	return bit32.band(value, MASK)
end

local function rrot(value, bits)
	return bit32.bor(bit32.rshift(value, bits), bit32.lshift(value, 32 - bits))
end

-- Encode an unsigned 32-bit number as 4 big-endian bytes.
local function u32be(value)
	value = wrap(value)
	return string.char(
		bit32.band(bit32.rshift(value, 24), 0xFF),
		bit32.band(bit32.rshift(value, 16), 0xFF),
		bit32.band(bit32.rshift(value, 8), 0xFF),
		bit32.band(value, 0xFF)
	)
end

-- SHA-256 of a string, returned as 32 raw bytes.
local function sha256Raw(message)
	local h0, h1, h2, h3, h4, h5, h6, h7 =
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
		0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19

	-- Pad: message + 0x80 + zeros + 64-bit big-endian bit length.
	local bitLength = #message * 8
	local padded = message .. "\128"
	local zeroCount = (56 - (#padded % BLOCK_SIZE)) % BLOCK_SIZE
	padded = padded .. string.rep("\0", zeroCount)
	padded = padded .. u32be(math.floor(bitLength / TWO_POW_32)) .. u32be(bitLength % TWO_POW_32)

	local w = {}
	for offset = 1, #padded, BLOCK_SIZE do
		for i = 0, 15 do
			local b1, b2, b3, b4 = string.byte(padded, offset + i * 4, offset + i * 4 + 3)
			w[i + 1] = bit32.bor(bit32.lshift(b1, 24), bit32.lshift(b2, 16), bit32.lshift(b3, 8), b4)
		end
		for i = 17, 64 do
			local w15 = w[i - 15]
			local w2 = w[i - 2]
			local s0 = bit32.bxor(rrot(w15, 7), rrot(w15, 18), bit32.rshift(w15, 3))
			local s1 = bit32.bxor(rrot(w2, 17), rrot(w2, 19), bit32.rshift(w2, 10))
			w[i] = wrap(w[i - 16] + s0 + w[i - 7] + s1)
		end

		local a, b, c, d, e, f, g, h = h0, h1, h2, h3, h4, h5, h6, h7
		for i = 1, 64 do
			local S1 = bit32.bxor(rrot(e, 6), rrot(e, 11), rrot(e, 25))
			local ch = bit32.bxor(bit32.band(e, f), bit32.band(bit32.bnot(e), g))
			local temp1 = wrap(h + S1 + ch + K[i] + w[i])
			local S0 = bit32.bxor(rrot(a, 2), rrot(a, 13), rrot(a, 22))
			local maj = bit32.bxor(bit32.band(a, b), bit32.band(a, c), bit32.band(b, c))
			local temp2 = wrap(S0 + maj)
			h = g
			g = f
			f = e
			e = wrap(d + temp1)
			d = c
			c = b
			b = a
			a = wrap(temp1 + temp2)
		end

		h0 = wrap(h0 + a)
		h1 = wrap(h1 + b)
		h2 = wrap(h2 + c)
		h3 = wrap(h3 + d)
		h4 = wrap(h4 + e)
		h5 = wrap(h5 + f)
		h6 = wrap(h6 + g)
		h7 = wrap(h7 + h)
	end

	return u32be(h0) .. u32be(h1) .. u32be(h2) .. u32be(h3)
		.. u32be(h4) .. u32be(h5) .. u32be(h6) .. u32be(h7)
end

local function hmacRaw(key, message)
	if #key > BLOCK_SIZE then
		key = sha256Raw(key)
	end
	key = key .. string.rep("\0", BLOCK_SIZE - #key)

	local innerPad = {}
	local outerPad = {}
	for i = 1, BLOCK_SIZE do
		local byte = string.byte(key, i)
		innerPad[i] = string.char(bit32.bxor(byte, 0x36))
		outerPad[i] = string.char(bit32.bxor(byte, 0x5c))
	end

	local innerHash = sha256Raw(table.concat(innerPad) .. message)
	return sha256Raw(table.concat(outerPad) .. innerHash)
end

local function toHex(binary)
	return (string.gsub(binary, ".", function(char)
		return string.format("%02x", string.byte(char))
	end))
end

-- Raw 32-byte digest.
function Hmac.sha256(message)
	return sha256Raw(message)
end

-- 64-character lowercase hex digest.
function Hmac.sha256Hex(message)
	return toHex(sha256Raw(message))
end

-- Raw 32-byte HMAC.
function Hmac.hmacSha256(key, message)
	return hmacRaw(key, message)
end

-- 64-character lowercase hex HMAC. This is what the API expects in X-Roblox-Signature.
function Hmac.hmacSha256Hex(key, message)
	return toHex(hmacRaw(key, message))
end

return Hmac
