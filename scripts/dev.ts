/**
 * Starts the whole system with one command:
 *
 *   npm run dev
 *
 * Steps:
 *   1. Build shared, API and bot.
 *   2. Start the API.
 *   3. Start the bot, when DISCORD_TOKEN and DISCORD_CLIENT_ID are set. The bot
 *      registers its Discord slash commands itself on startup. If one of the
 *      values is missing, the API still starts and the bot is skipped with a
 *      warning.
 *
 * Data is stored in a JSON file (data/db.json by default, or DATA_FILE). No
 * database server is needed.
 *
 * Press Ctrl+C once to stop everything (API and bot).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env'), quiet: true });

const isWindows = process.platform === 'win32';
const npmCommand = isWindows ? 'npm.cmd' : 'npm';

interface Managed {
  name: string;
  child: ChildProcess;
  /** When true, an unexpected exit of this process stops the whole system. */
  fatal: boolean;
}

const managed: Managed[] = [];
let shuttingDown = false;

function log(message: string): void {
  console.log(`[dev] ${message}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

function runToCompletion(command: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', env: process.env, shell: isWindows });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

function startManaged(name: string, args: string[], fatal = true): ChildProcess {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', env: process.env });
  const entry: Managed = { name, child, fatal };
  managed.push(entry);
  child.once('exit', (code, signal) => {
    if (shuttingDown || !fatal) return;
    log(`${name} stopped unexpectedly (${signal ?? `exit code ${code}`}). Stopping the system.`);
    void shutdown(1);
  });
  child.once('error', (error) => {
    if (shuttingDown || !fatal) return;
    log(`${name} failed to start: ${error.message}`);
    void shutdown(1);
  });
  return child;
}

function canConnect(host: string, port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function waitForPort(host: string, port: number, timeoutMs: number, child?: ChildProcess, name = 'service'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) return;
    if (child && !isRunning(child)) {
      throw new Error(`${name} exited before it was ready.`);
    }
    if (await canConnect(host, port)) return;
    await sleep(250);
  }
  throw new Error(`${name} did not open ${host}:${port} within ${Math.round(timeoutMs / 1000)} seconds.`);
}

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log('Stopping everything ...');

  const running = managed.filter((entry) => isRunning(entry.child));
  for (const entry of [...running].reverse()) {
    entry.child.kill('SIGTERM');
  }

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && running.some((entry) => isRunning(entry.child))) {
    await sleep(150);
  }
  for (const entry of running) {
    if (isRunning(entry.child)) entry.child.kill('SIGKILL');
  }
  process.exit(code);
}

async function main(): Promise<void> {
  // 1. Build shared, API and bot.
  log('Building ...');
  const buildCode = await runToCompletion(npmCommand, ['run', 'build']);
  if (buildCode !== 0) {
    throw new Error('Build failed.');
  }

  const dataFile = process.env.DATA_FILE?.trim() || path.join('data', 'db.json');
  log(`Data file: ${path.resolve(root, dataFile)}`);

  // 2. Discord credentials decide whether the bot starts.
  const hasToken = Boolean(process.env.DISCORD_TOKEN?.trim());
  const hasClientId = Boolean(process.env.DISCORD_CLIENT_ID?.trim());
  const hasDiscord = hasToken && hasClientId;

  if (!hasDiscord) {
    const missing = [!hasToken && 'DISCORD_TOKEN', !hasClientId && 'DISCORD_CLIENT_ID'].filter(Boolean).join(' and ');
    log(`Discord bot will not start: ${missing} ${hasToken || hasClientId ? 'is' : 'are'} not set in .env.`);
    log('The API still starts. Set the Discord values and run `npm run dev` again to start the bot.');
  }

  // 3. API.
  const apiPort = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
  log(`Starting API on port ${apiPort} ...`);
  startManaged('API', [path.join(root, 'apps', 'api', 'dist', 'server.js')]);
  await waitForPort('127.0.0.1', apiPort, 20_000, managed[managed.length - 1]?.child, 'API');
  log(`API is ready: http://localhost:${apiPort} (health check: /health).`);

  // 4. Bot. It registers the slash commands itself when it starts.
  if (hasDiscord) {
    log('Starting Discord bot ...');
    startManaged('Discord bot', [path.join(root, 'apps', 'bot', 'dist', 'index.js')]);
  }

  log('Everything is running. Press Ctrl+C to stop.');
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));

main().catch((error: unknown) => {
  if (shuttingDown) return;
  log(error instanceof Error ? error.message : String(error));
  void shutdown(1);
});
