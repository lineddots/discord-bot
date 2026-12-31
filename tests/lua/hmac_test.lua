-- Development test for Hmac.lua. Run with the Luau CLI from the project root:
--   luau tests/lua/hmac_test.lua
-- The expected values are RFC 4231 / RFC 6234 test vectors.

local Hmac = require("../../apps/roblox/src/ServerScriptService/Hmac")

local failures = 0

local function check(name, actual, expected)
	if actual ~= expected then
		failures += 1
		print(string.format("FAIL %s\n  expected: %s\n  actual:   %s", name, expected, actual))
	else
		print(string.format("ok   %s", name))
	end
end

-- FIPS 180-4 test vectors for SHA-256.
check("sha256('')", Hmac.sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
check("sha256('abc')", Hmac.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
check(
	"sha256(448-bit message)",
	Hmac.sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
	"248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
)

-- RFC 4231 test case 1.
check(
	"hmac-sha256(key=0x0b*20 data='Hi There')",
	Hmac.hmacSha256Hex(string.rep("\11", 20), "Hi There"),
	"b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
)

-- RFC 4231 test case 2.
check(
	"hmac-sha256(key='Jefe' data='what do ya want for nothing?')",
	Hmac.hmacSha256Hex("Jefe", "what do ya want for nothing?"),
	"5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
)

-- RFC 4231 test case 6 (key longer than one block).
check(
	"hmac-sha256(key=0xaa*131 data='Test Using Larger Than Block-Size Key - Hash Key First')",
	Hmac.hmacSha256Hex(string.rep("\170", 131), "Test Using Larger Than Block-Size Key - Hash Key First"),
	"60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
)

-- A key and message with the exact shape used for request signing.
check(
	"hmac-sha256(request signing example)",
	Hmac.hmacSha256Hex("0123456789abcdef0123456789abcdef", "POST\n/api/roblox/codes\n1767225600\n1b4e28ba-2fa1-11d2-883f-0016d3cca427\n{\"robloxUserId\":\"123456789\",\"robloxUsername\":\"Builderman\"}"),
	"2dd85ea828fb4a63d685c17154efded9c5ae4e183045a6cd6c38c82ef9e568db"
)

if failures > 0 then
	error(string.format("%d HMAC test(s) failed", failures))
end
print("All HMAC tests passed.")
