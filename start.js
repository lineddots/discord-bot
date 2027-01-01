#!/usr/bin/env node
/**
 * Plain JavaScript start script. Runs the same steps as `npm start`
 * (`tsx scripts/dev.ts`): local database, migrations, build, slash command
 * deployment, API and bot.
 *
 *   node start.js
 *
 * Press Ctrl+C once to stop everything.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

if (!existsSync(path.join(root, 'node_modules', 'tsx'))) {
  console.error('[start] Dependencies are missing. Run `npm install` first.');
  process.exit(1);
}

const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'scripts', 'dev.ts')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});

let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (child.exitCode === null && child.signalCode === null) {
    child.kill(signal);
  }
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 0 : 1));
});

child.on('error', (error) => {
  console.error(`[start] Failed to start: ${error.message}`);
  process.exit(1);
});
