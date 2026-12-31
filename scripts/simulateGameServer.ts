/**
 * Simulates the Roblox game server (apps/roblox/src/ServerScriptService/LinkServer.server.lua)
 * from the command line. Use it to test both linking flows without Roblox Studio.
 *
 * Examples:
 *   npm run simulate:game -- request-code 123456789 TestPlayer
 *   npm run simulate:game -- submit-code 123456789 TestPlayer ABCD2345
 *
 * Environment:
 *   API_BASE_URL       default http://127.0.0.1:3000
 *   ROBLOX_API_SECRET  read from .env (same value as the API)
 */
import 'dotenv/config';
import { createRobloxAuthHeaders } from '@linkbot/shared';

interface ApiResult {
  status: number;
  body: Record<string, unknown>;
}

async function callApi(method: 'POST', path: string, payload: Record<string, unknown>): Promise<ApiResult> {
  const baseUrl = (process.env.API_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const secret = process.env.ROBLOX_API_SECRET;
  if (!secret) throw new Error('ROBLOX_API_SECRET is not set. Copy .env.example to .env and fill it in.');

  const body = JSON.stringify(payload);
  const authHeaders = createRobloxAuthHeaders(secret, { method, path, body });

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...authHeaders },
    body,
  });

  let parsed: Record<string, unknown>;
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    parsed = { raw: await response.text().catch(() => '') };
  }
  return { status: response.status, body: parsed };
}

function usage(): never {
  console.error('Usage:');
  console.error('  npm run simulate:game -- request-code <robloxUserId> <robloxUsername>');
  console.error('  npm run simulate:game -- submit-code <robloxUserId> <robloxUsername> <code>');
  process.exit(1);
}

async function main(): Promise<void> {
  const [command, robloxUserId, robloxUsername, code] = process.argv.slice(2);
  if (!command || !robloxUserId || !robloxUsername) usage();

  if (command === 'request-code') {
    const result = await callApi('POST', '/api/roblox/codes', { robloxUserId, robloxUsername });
    printResult(result);
    if (result.status === 201) {
      console.log(`\nIn Discord, run: /verify code:${String(result.body.code)}`);
    }
    process.exitCode = result.status === 201 ? 0 : 1;
    return;
  }

  if (command === 'submit-code') {
    if (!code) usage();
    const result = await callApi('POST', '/api/roblox/link', { code, robloxUserId, robloxUsername });
    printResult(result);
    process.exitCode = result.status === 200 ? 0 : 1;
    return;
  }

  usage();
}

function printResult(result: ApiResult): void {
  console.log(`HTTP ${result.status}`);
  console.log(JSON.stringify(result.body, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
