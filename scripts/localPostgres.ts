/**
 * Local PostgreSQL for development and tests, without a system install.
 *
 *   npm run db:local:start
 *
 * Starts an embedded PostgreSQL server on 127.0.0.1:5433 (user/password:
 * postgres/postgres, database: roblox_discord) and keeps it running until you
 * press Ctrl+C. Data is stored in ./.pgdata and survives restarts.
 *
 * For production, use a normal PostgreSQL server and set DATABASE_URL.
 */
import { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Some containers and hosting panels run Node as a user ID that has no entry
// in /etc/passwd. os.userInfo() then throws ENOENT, and embedded-postgres calls
// it when it loads. Use a safe fallback so the helper can still start.
const realUserInfo = os.userInfo;
try {
  realUserInfo();
} catch {
  os.userInfo = ((options?: os.UserInfoOptions) => {
    try {
      return realUserInfo(options as os.UserInfoOptions);
    } catch {
      const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
      const gid = typeof process.getgid === 'function' ? process.getgid() : -1;
      return {
        uid,
        gid,
        username: process.env.USER || process.env.LOGNAME || 'node',
        homedir: process.env.HOME || '/tmp',
        shell: process.env.SHELL || null,
      };
    }
  }) as typeof os.userInfo;
  syncBuiltinESMExports();
}

const { default: EmbeddedPostgres } = await import('embedded-postgres');

const DATA_DIR = path.resolve(process.cwd(), '.pgdata');
const PORT = Number(process.env.LOCAL_PG_PORT ?? 5433);
const USER = 'postgres';
const PASSWORD = 'postgres';
const DATABASE = 'roblox_discord';

async function main(): Promise<void> {
  let stopping = false;
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {
      // Keep the console quiet; embedded-postgres logs every checkpoint.
    },
    onError: (message: unknown) => {
      // Stops during Ctrl+C log a "connection terminated" error; ignore it.
      if (stopping) return;
      console.error(`[local-postgres] ${String(message)}`);
    },
  });

  if (!existsSync(path.join(DATA_DIR, 'PG_VERSION'))) {
    console.log('[local-postgres] Initializing a new data directory in .pgdata ...');
    await pg.initialise();
  }

  await pg.start();
  console.log(`[local-postgres] PostgreSQL is running on 127.0.0.1:${PORT}`);

  try {
    await pg.createDatabase(DATABASE);
    console.log(`[local-postgres] Created database "${DATABASE}"`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already exists/i.test(message)) throw error;
  }

  console.log(`[local-postgres] DATABASE_URL="postgresql://${USER}:${PASSWORD}@127.0.0.1:${PORT}/${DATABASE}?schema=public"`);
  console.log('[local-postgres] Press Ctrl+C to stop.');

  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`\n[local-postgres] Stopping (${signal}) ...`);
    try {
      await pg.stop();
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGINT', () => void stop('SIGINT'));
  process.once('SIGTERM', () => void stop('SIGTERM'));

  // Keep the process alive while PostgreSQL runs.
  setInterval(() => undefined, 60_000);
}

main().catch((error: unknown) => {
  console.error('[local-postgres] Failed to start:', error instanceof Error ? error.message : error);
  console.error(
    '[local-postgres] The built-in database cannot always run on hosting panels or containers. ' +
      'If this keeps failing, create a PostgreSQL database with a hosting provider, set DATABASE_URL to its address, and start again.',
  );
  process.exit(1);
});
