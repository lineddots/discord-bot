import { Client, Events, GatewayIntentBits, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import { createLogger, errorToLog } from '@linkbot/shared';
import { commandMap } from './commands/index.js';
import { loadBotConfig } from './config.js';
import { startNotifyServer } from './notifyServer.js';
import { pendingLinks } from './pendingLinks.js';
import { registerCommands } from './registerCommands.js';
import { handleSupportButton, handleSupportModal } from './supportInteractions.js';

const logger = createLogger('bot');

async function main(): Promise<void> {
  const config = loadBotConfig();

  // Register the slash commands automatically on every start.
  const registration = await registerCommands(config);
  logger.info('Registered Discord slash commands', {
    count: registration.count,
    scope: registration.scope,
    commands: [...commandMap.keys()],
  });

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, (ready) => {
    logger.info('Discord bot is ready', {
      user: ready.user.tag,
      id: ready.user.id,
      commands: [...commandMap.keys()],
    });
  });

  async function handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const command = commandMap.get(interaction.commandName);
    if (!command) {
      logger.warn('Received an unknown command', { commandName: interaction.commandName });
      return;
    }
    try {
      await command.execute(interaction);
    } catch (error) {
      logger.error('Unhandled command error', { commandName: interaction.commandName, ...errorToLog(error) });
      if (!interaction.replied && !interaction.deferred) {
        try {
          await interaction.reply({ content: 'Something went wrong. Try again later.', flags: MessageFlags.Ephemeral });
        } catch {
          // The interaction token is no longer valid; nothing else to do.
        }
      }
    }
  }

  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction.isChatInputCommand()) {
      void handleCommand(interaction);
      return;
    }
    if (interaction.isButton()) {
      void handleSupportButton(interaction).catch((error: unknown) => {
        logger.error('Unhandled support button error', errorToLog(error));
      });
      return;
    }
    if (interaction.isModalSubmit()) {
      void handleSupportModal(interaction).catch((error: unknown) => {
        logger.error('Unhandled support modal error', errorToLog(error));
      });
    }
  });

  // Start the internal notification server first so the API can reach it
  // as soon as the bot is online.
  const notifyServer = await startNotifyServer({
    host: config.notifyHost,
    port: config.notifyPort,
    secret: config.notifySecret,
    client,
    pending: pendingLinks,
    logger: logger.child('notify'),
  });
  logger.info('Internal notification server is listening', { host: notifyServer.host, port: notifyServer.port });

  await client.login(config.discordToken);

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    logger.info('Shutting down bot', { signal });
    try {
      await notifyServer.close();
    } catch (error) {
      logger.warn('Notification server did not close cleanly', errorToLog(error));
    }
    client.destroy();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  logger.error('Bot failed to start', errorToLog(error));
  process.exit(1);
});
