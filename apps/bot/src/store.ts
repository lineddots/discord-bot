import 'dotenv/config';
import { JsonLinkStore } from '@linkbot/shared';

/** Shared JSON data store for all bot commands (data/db.json by default). */
export const store = new JsonLinkStore();
