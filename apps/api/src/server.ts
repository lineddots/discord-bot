import { JsonLinkStore, createLogger, errorToLog } from '@linkbot/shared';
import { createApp } from './app.js';
import { loadApiConfig } from './config.js';

const logger = createLogger('api');

function main(): void {
  const config = loadApiConfig();
  const store = new JsonLinkStore();
  const app = createApp({ store, config, logger });

  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info('API listening', { port: config.port, env: config.nodeEnv, dataFile: store.filePath });
  });

  server.on('error', (error) => {
    logger.error('API server error', errorToLog(error));
    process.exit(1);
  });

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    logger.info('Shutting down API', { signal });
    server.close(() => process.exit(0));
    // Do not hang forever on open keep-alive connections.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

try {
  main();
} catch (error) {
  logger.error('API failed to start', errorToLog(error));
  process.exit(1);
}
