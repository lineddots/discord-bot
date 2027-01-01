import { commands } from './commands/index.js';
import { loadDeployConfig } from './config.js';
import { registerCommands } from './registerCommands.js';

async function main(): Promise<void> {
  const config = loadDeployConfig();
  const result = await registerCommands(config);
  console.log(
    `Registered ${result.count} slash command(s) ${result.scope}: ${commands.map((command) => `/${command.data.name}`).join(', ')}`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
