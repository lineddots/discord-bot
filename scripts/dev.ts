/**
 * Starts the whole system with one command:
 *
 *   npm run dev
 *
 * Steps:
 *   1. If DATABASE_URL points at this machine and nothing listens there yet,
 *      start the embedded PostgreSQL helper (same as `npm run db:local:start`).
 *      If a database already listens on that address, use it. Remote databases
 *      (hosted or another machine) are used as-is.
 *   2. Apply pending migrations (`prisma migrate deploy`).
 *   3. Build shared, API and bot.
 *   4. Register the Discord slash commands, when Discord credentials are set.
 *   5. Start the API and the bot. If DISCORD_TOKEN or DISCORD_CLIENT_ID is
 *      missing, the API and database still start and the bot is skipped with
 *      a warning.
 *
 * Press Ctrl+C once to stop everything (API, bot and the local database).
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
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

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

function runToCompletion(command: string, args: string[], label: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', env, shell: isWindows });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

function startManaged(name: string, args: string[], fatal = true, env: NodeJS.ProcessEnv = process.env): ChildProcess {
  const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', env });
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
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill in DATABASE_URL.');
  }

  let dbHost: string;
  let dbPort: number;
  try {
    const parsed = new URL(databaseUrl);
    dbHost = parsed.hostname;
    dbPort = Number(parsed.port || 5432);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL.');
  }

  // 1. Local database: start the embedded helper when nothing listens yet.
  if (LOCAL_HOSTS.has(dbHost)) {
    const connectHost = dbHost === 'localhost' || dbHost === '::1' || dbHost === '[::1]' ? '127.0.0.1' : dbHost;
    if (await canConnect(connectHost, dbPort)) {
      log(`Using the PostgreSQL server already running on ${connectHost}:${dbPort}.`);
    } else {
      log(`Starting local PostgreSQL on ${connectHost}:${dbPort} ...`);
      const pgChild = startManaged(
        'Local PostgreSQL',
        ['--import', 'tsx', path.join(root, 'scripts', 'localPostgres.ts')],
        true,
        { ...process.env, LOCAL_PG_PORT: String(dbPort) },
      );
      await waitForPort(connectHost, dbPort, 60_000, pgChild, 'Local PostgreSQL');
      log('Local PostgreSQL is ready.');
    }
  } else {
    log(`Using the database at ${dbHost}:${dbPort}.`);
  }

  // 2. Database migrations.
  log('Applying database migrations ...');
  const migrateCode = await runToCompletion(npmCommand, ['run', 'db:migrate'], 'migrations');
  if (migrateCode !== 0) {
    throw new Error('Database migration failed. Check DATABASE_URL and that the database is reachable.');
  }

  // 3. Build shared, API and bot.
  log('Building ...');
  const buildCode = await runToCompletion(npmCommand, ['run', 'build'], 'build');
  if (buildCode !== 0) {
    throw new Error('Build failed.');
  }

  // 4. Slash commands and bot, only when Discord credentials are present.
  const hasToken = Boolean(process.env.DISCORD_TOKEN?.trim());
  const hasClientId = Boolean(process.env.DISCORD_CLIENT_ID?.trim());
  const hasDiscord = hasToken && hasClientId;

  if (hasDiscord) {
    log('Registering Discord slash commands ...');
    const deployCode = await runToCompletion(process.execPath, [path.join(root, 'apps', 'bot', 'dist', 'deployCommands.js')], 'deploy');
    if (deployCode !== 0) {
      throw new Error('Slash command registration failed. Check DISCORD_TOKEN, DISCORD_CLIENT_ID and DISCORD_GUILD_ID in .env.');
    }
  } else {
    const missing = [!hasToken && 'DISCORD_TOKEN', !hasClientId && 'DISCORD_CLIENT_ID'].filter(Boolean).join(' and ');
    log(`Discord bot will not start: ${missing} ${hasToken || hasClientId ? 'is' : 'are'} not set in .env.`);
    log('The database and API still start. Set the Discord values and run `npm run dev` again to start the bot.');
  }

  // 5. API.
  const apiPort = Number(process.env.PORT ?? 3000);
  log(`Starting API on port ${apiPort} ...`);
  startManaged('API', [path.join(root, 'apps', 'api', 'dist', 'server.js')]);
  await waitForPort('127.0.0.1', apiPort, 20_000, managed[managed.length - 1]?.child, 'API');
  log(`API is ready: http://localhost:${apiPort} (health check: /health).`);

  // 6. Bot.
  if (hasDiscord) {
    log('Starting Discord bot ...');
    startManaged('Discord bot', [path.join(root, 'apps', 'bot', 'dist', 'index.js')]);
  }

  log('Everything is running. Press Ctrl+C to stop.');
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));

main().catch((error: unknown) => {
  log(error instanceof Error ? error.message : String(error));
  void shutdown(1);
});
