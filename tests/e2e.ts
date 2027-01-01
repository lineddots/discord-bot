/**
 * End-to-end test of the whole linking workflow.
 *
 * It runs the real Express API, the real bot command handlers, the real bot
 * notification server, and the JSON data file (data/e2e-test.json).
 * Only the Discord transport is faked: slash commands run through
 * FakeInteraction objects and DMs are captured in memory.
 *
 *   npm run test:e2e
 *
 * The test clears data/e2e-test.json first. Real link data is not touched.
 */
import 'dotenv/config';
import './setupTestEnv.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type MessageCreateOptions,
  type ModalSubmitInteraction,
} from 'discord.js';
import {
  buildRobloxSignature,
  createLogger,
  createRobloxAuthHeaders,
  hashCode,
  type Logger,
  type StoredCode,
  type StoredLink,
} from '@linkbot/shared';
import { createApp } from '../apps/api/src/app.js';
import { loadApiConfig, type ApiConfig } from '../apps/api/src/config.js';
import { commands, commandMap } from '../apps/bot/src/commands/index.js';
import { store } from '../apps/bot/src/store.js';
import { linkCodeLimiter, verifyAttemptLimiter } from '../apps/bot/src/limiters.js';
import { pendingLinks } from '../apps/bot/src/pendingLinks.js';
import { startNotifyServer, type NotifyServer } from '../apps/bot/src/notifyServer.js';
import type { NotifyClient } from '../apps/bot/src/notifications.js';
import { handleSupportButton, handleSupportModal } from '../apps/bot/src/supportInteractions.js';

let fakeDiscordClient: unknown = null;

// ---------------------------------------------------------------------------
// Test identifiers
// ---------------------------------------------------------------------------

const d = (n: number): string => String(100000000000000000n + BigInt(n));
const r = (n: number): string => String(910000000 + n);

const U = {
  one: d(1),
  two: d(2),
  three: d(3),
  four: d(4),
  five: d(5),
  six: d(6),
  seven: d(7),
  eight: d(8),
  nine: d(9),
  ten: d(10),
  eleven: d(11),
  fourteen: d(14),
  closedDm: d(15),
  looker: d(20),
  linkRate: d(31),
  verifyRate: d(32),
  direction: d(33),
  reporter: d(50),
  staff: d(51),
};

// ---------------------------------------------------------------------------
// Store helpers (read from the JSON data file)
// ---------------------------------------------------------------------------

interface LinkWhere {
  discordUserId?: string;
  robloxUserId?: string;
}

interface CodeWhere {
  codeHash?: string;
  discordUserId?: string;
  robloxUserId?: string;
}

interface CodeView {
  id: string;
  codeHash: string;
  direction: string;
  discordUserId: string | null;
  discordUsername: string | null;
  robloxUserId: string | null;
  robloxUsername: string | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

function matchesLink(where: LinkWhere): (link: StoredLink) => boolean {
  return (link) =>
    (where.discordUserId === undefined || link.discordUserId === where.discordUserId) &&
    (where.robloxUserId === undefined || link.robloxUserId === where.robloxUserId);
}

function matchesCode(where: CodeWhere): (code: StoredCode) => boolean {
  return (code) =>
    (where.codeHash === undefined || code.codeHash === where.codeHash) &&
    (where.discordUserId === undefined || code.discordUserId === where.discordUserId) &&
    (where.robloxUserId === undefined || code.robloxUserId === where.robloxUserId);
}

function toCodeView(code: StoredCode): CodeView {
  return {
    ...code,
    expiresAt: new Date(code.expiresAt),
    usedAt: code.usedAt ? new Date(code.usedAt) : null,
    createdAt: new Date(code.createdAt),
  };
}

async function findLink(where: LinkWhere): Promise<StoredLink | null> {
  return store.read((data) => data.links.find(matchesLink(where)) ?? null);
}

async function findLinks(where: LinkWhere): Promise<StoredLink[]> {
  return store.read((data) => data.links.filter(matchesLink(where)));
}

async function countLinks(where: LinkWhere): Promise<number> {
  return store.read((data) => data.links.filter(matchesLink(where)).length);
}

async function findCode(where: CodeWhere): Promise<CodeView | null> {
  return store.read((data) => {
    const code = data.codes.find(matchesCode(where));
    return code ? toCodeView(code) : null;
  });
}

async function findCodes(where: CodeWhere): Promise<CodeView[]> {
  return store.read((data) => data.codes.filter(matchesCode(where)).map(toCodeView));
}

// ---------------------------------------------------------------------------
// Fake Discord interaction
// ---------------------------------------------------------------------------

interface FakeUser {
  id: string;
  username: string;
  bot?: boolean;
}

interface ReplyPayload {
  content?: string;
  embeds?: EmbedBuilder[];
  flags?: number;
  allowedMentions?: unknown;
}

interface RunOptions {
  strings?: Record<string, string>;
  users?: Record<string, FakeUser>;
  subcommand?: string;
  permissions?: { has(flag: bigint): boolean } | null;
}

class FakeInteraction {
  readonly user: { id: string; username: string };
  readonly client = fakeDiscordClient;
  readonly memberPermissions: { has(flag: bigint): boolean } | null;
  readonly member = { roles: [] as string[] };
  readonly replies: ReplyPayload[] = [];
  readonly edits: ReplyPayload[] = [];
  replied = false;
  deferred = false;

  private readonly strings: Record<string, string>;
  private readonly users: Record<string, FakeUser>;
  private readonly subcommand: string | undefined;

  readonly options: {
    getString(name: string, required?: boolean): string | null;
    getUser(name: string, required?: boolean): FakeUser | null;
    getSubcommand(required?: boolean): string;
  };

  constructor(user: { id: string; username: string }, options: RunOptions = {}) {
    this.user = user;
    this.strings = options.strings ?? {};
    this.users = options.users ?? {};
    this.subcommand = options.subcommand;
    this.memberPermissions = options.permissions ?? null;
    this.options = {
      getString: (name, required) => {
        const value = this.strings[name];
        if (value === undefined) {
          if (required) throw new Error(`Missing required string option "${name}" in the test`);
          return null;
        }
        return value;
      },
      getUser: (name, required) => {
        const value = this.users[name];
        if (value === undefined) {
          if (required) throw new Error(`Missing required user option "${name}" in the test`);
          return null;
        }
        return value;
      },
      getSubcommand: (required) => {
        if (this.subcommand === undefined) {
          if (required) throw new Error('Missing subcommand in the test');
          return '';
        }
        return this.subcommand;
      },
    };
  }

  async reply(payload: ReplyPayload): Promise<void> {
    this.replies.push(payload);
    this.replied = true;
  }

  async editReply(payload: ReplyPayload): Promise<void> {
    this.edits.push(payload);
  }

  async followUp(payload: ReplyPayload): Promise<void> {
    this.replies.push(payload);
  }

  asInteraction(): ChatInputCommandInteraction {
    return this as unknown as ChatInputCommandInteraction;
  }
}

interface ButtonUpdatePayload {
  embeds?: unknown[];
  components?: unknown[];
}

class FakeModalInteraction {
  readonly customId: string;
  readonly user: { id: string; username: string };
  readonly client = fakeDiscordClient;
  readonly fields: { getTextInputValue(name: string): string };
  readonly edits: ReplyPayload[] = [];
  readonly replies: ReplyPayload[] = [];
  replied = false;
  deferred = false;

  constructor(customId: string, user: { id: string; username: string }, values: Record<string, string>) {
    this.customId = customId;
    this.user = user;
    this.fields = { getTextInputValue: (name) => values[name] ?? '' };
  }

  async deferReply(): Promise<void> {
    this.deferred = true;
  }

  async editReply(payload: ReplyPayload): Promise<void> {
    this.edits.push(payload);
  }

  async reply(payload: ReplyPayload): Promise<void> {
    this.replies.push(payload);
    this.replied = true;
  }

  async followUp(payload: ReplyPayload): Promise<void> {
    this.replies.push(payload);
  }
}

class FakeButtonInteraction {
  readonly customId: string;
  readonly user: { id: string; username: string };
  readonly client = fakeDiscordClient;
  readonly channel = null;
  readonly memberPermissions: { has(flag: bigint): boolean };
  readonly member = { roles: [] as string[] };
  readonly updates: ButtonUpdatePayload[] = [];
  readonly replies: ReplyPayload[] = [];
  replied = false;
  deferred = false;

  constructor(customId: string, user: { id: string; username: string }, staff: boolean) {
    this.customId = customId;
    this.user = user;
    this.memberPermissions = { has: () => staff };
  }

  async update(payload: ButtonUpdatePayload): Promise<void> {
    this.updates.push(payload);
    this.replied = true;
  }

  async reply(payload: ReplyPayload): Promise<void> {
    this.replies.push(payload);
    this.replied = true;
  }

  async followUp(payload: ReplyPayload): Promise<void> {
    this.replies.push(payload);
  }
}

async function runCommand(name: string, userId: string, username: string, options: RunOptions = {}): Promise<FakeInteraction> {
  const fake = new FakeInteraction({ id: userId, username }, options);
  const command = commandMap.get(name);
  assert.ok(command, `/${name} must be registered`);
  await command.execute(fake.asInteraction());
  return fake;
}

// ---------------------------------------------------------------------------
// Reply helpers
// ---------------------------------------------------------------------------

interface EmbedData {
  title?: string | null;
  description?: string | null;
  fields?: { name: string; value: string }[];
}

function embedData(embed: unknown): EmbedData {
  const value = embed as { data?: EmbedData } & EmbedData;
  return value.data ?? value;
}

function payloadText(payload: { content?: string | null; embeds?: readonly unknown[] } | undefined): string {
  if (!payload) return '';
  const parts: string[] = [];
  if (payload.content) parts.push(payload.content);
  for (const embed of payload.embeds ?? []) {
    const data = embedData(embed);
    if (data.title) parts.push(data.title);
    if (data.description) parts.push(data.description);
    for (const field of data.fields ?? []) parts.push(`${field.name}: ${field.value}`);
  }
  return parts.join('\n');
}

function lastReplyText(interaction: FakeInteraction): string {
  return payloadText(interaction.replies.at(-1));
}

function extractCode(interaction: FakeInteraction): string {
  const embed = interaction.replies.at(-1)?.embeds?.[0];
  const field = embed?.data.fields?.find((candidate) => candidate.name === 'Your code');
  const match = field?.value.match(/[A-Z2-9]{8}/);
  assert.ok(match, 'the /link reply must contain an 8-character code');
  return match[0];
}

// ---------------------------------------------------------------------------
// API client helpers
// ---------------------------------------------------------------------------

interface ApiBody {
  ok?: boolean;
  code?: string;
  expiresAt?: string;
  expiresInSeconds?: number;
  error?: { code: string; message: string };
  link?: {
    discordUserId: string;
    discordUsername: string | null;
    robloxUserId: string;
    robloxUsername: string;
    linkedAt: string;
  };
  message?: string;
  replyEdited?: boolean;
  dmSent?: boolean;
  recorded?: number;
  banned?: boolean;
  ban?: { id: string; reason: string; bannedAt: string } | null;
}

interface ApiResponse {
  status: number;
  body: ApiBody;
  headers: Headers;
}

// ---------------------------------------------------------------------------
// Test runner state
// ---------------------------------------------------------------------------

const quietLogger: Logger = createLogger('e2e', { level: 'error', write: () => undefined });

let passed = 0;

async function step(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${String(passed).padStart(2, '0')} - ${name}`);
  } catch (error) {
    console.error(`FAIL - ${name}`);
    throw error;
  }
}

async function main(): Promise<void> {
  const baseConfig = loadApiConfig();

  // Closed-DM simulation and captured DMs.
  const dms: { userId: string; payload: MessageCreateOptions }[] = [];
  const closedDmUsers = new Set<string>();

  // Support channel messages posted by the report/ban commands.
  const supportChannelId = '123456789012345678';
  process.env.SUPPORT_CHANNEL_ID = supportChannelId;
  delete process.env.SUPPORT_STAFF_ROLE_ID;
  const supportMessages: { channelId: string; payload: { embeds?: unknown[]; components?: unknown[] } }[] = [];
  const threadMessages: { threadId: string; name: string; payload: { embeds?: unknown[]; components?: unknown[] } }[] = [];
  const ticketChannels: {
    id: string;
    name: string;
    parent?: string;
    permissionOverwrites?: { id: string; allow?: bigint[]; deny?: bigint[] }[];
  }[] = [];
  let threadCounter = 0;
  const fakeSupportChannel = {
    id: supportChannelId,
    parentId: '888888888888888888',
    isTextBased: () => true,
    isDMBased: () => false,
    send: async (payload: { embeds?: unknown[]; components?: unknown[] }) => {
      supportMessages.push({ channelId: supportChannelId, payload });
      return { id: 'support-message' };
    },
    guild: {
      id: '777777777777777777',
      roles: { everyone: { id: '777777777777777777' } },
      channels: {
        create: async (options: {
          name: string;
          parent?: string;
          permissionOverwrites?: { id: string; allow?: bigint[]; deny?: bigint[] }[];
        }) => {
          threadCounter += 1;
          const ticketChannelId = `90000000000000000${threadCounter}`;
          ticketChannels.push({
            id: ticketChannelId,
            name: options.name,
            parent: options.parent,
            permissionOverwrites: options.permissionOverwrites,
          });
          return {
            id: ticketChannelId,
            send: async (payload: { embeds?: unknown[]; components?: unknown[] }) => {
              threadMessages.push({ threadId: ticketChannelId, name: options.name, payload });
              return { id: 'ticket-message' };
            },
          };
        },
      },
    },
  };
  const fakeClient = {
    users: {
      fetch: async (userId: string) => ({
        send: async (options: MessageCreateOptions) => {
          if (closedDmUsers.has(userId)) {
            throw Object.assign(new Error('Cannot send messages to this user'), { code: 50007 });
          }
          dms.push({ userId, payload: options });
          return {};
        },
      }),
    },
    channels: {
      fetch: async (channelId: string) => (channelId === supportChannelId ? fakeSupportChannel : null),
    },
  };
  fakeDiscordClient = fakeClient;
  const notifyClient = fakeClient as unknown as NotifyClient;

  const notify: NotifyServer = await startNotifyServer({
    host: '127.0.0.1',
    port: 0,
    secret: baseConfig.botInternalSecret,
    client: notifyClient,
    pending: pendingLinks,
    logger: quietLogger,
  });

  const config: ApiConfig = {
    ...baseConfig,
    nodeEnv: 'test',
    botInternalUrl: `http://127.0.0.1:${notify.port}`,
  };

  const app = createApp({ store, config, logger: quietLogger });
  const server: Server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const apiPort = (server.address() as AddressInfo).port;
  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  const secret = config.robloxApiSecret;

  const apiPost = async (
    path: string,
    payload: unknown,
    overrides: { secret?: string; timestamp?: number; nonce?: string; rawBody?: string } = {},
  ): Promise<ApiResponse> => {
    const body = overrides.rawBody ?? JSON.stringify(payload);
    const auth = createRobloxAuthHeaders(overrides.secret ?? secret, {
      method: 'POST',
      path,
      body,
      timestamp: overrides.timestamp,
      nonce: overrides.nonce,
    });
    const response = await fetch(`${apiBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body,
    });
    const json = (await response.json().catch(() => ({}))) as ApiBody;
    return { status: response.status, body: json, headers: response.headers };
  };

  const requestRobloxCode = async (robloxUserId: string, robloxUsername: string): Promise<ApiResponse> =>
    apiPost('/api/roblox/codes', { robloxUserId, robloxUsername });

  const submitFromRoblox = async (code: string, robloxUserId: string, robloxUsername: string): Promise<ApiResponse> =>
    apiPost('/api/roblox/link', { code, robloxUserId, robloxUsername });

  const dmsFor = (userId: string): MessageCreateOptions[] =>
    dms.filter((dm) => dm.userId === userId).map((dm) => dm.payload);

  try {
    // Start from an empty database so counts and uniqueness are deterministic.
    await store.clear();
    linkCodeLimiter.reset();
    verifyAttemptLimiter.reset();
    pendingLinks.clear();

    // =======================================================================
    // 1. Command definitions
    // =======================================================================

    await step('slash commands: all eleven commands are registered with the right options', () => {
      const names = commands.map((command) => command.data.name).sort();
      assert.deepEqual(names, [
        'appeal',
        'ban',
        'link',
        'linkstatus',
        'report',
        'roblox',
        'support-panel',
        'unban',
        'unlink',
        'verify',
        'whois',
      ]);

      const verifyJson = commandMap.get('verify')!.data.toJSON() as { options?: { name: string; required?: boolean }[] };
      assert.equal(verifyJson.options?.[0]?.name, 'code');
      assert.equal(verifyJson.options?.[0]?.required, true);

      const whoisJson = commandMap.get('whois')!.data.toJSON() as { options?: { name: string; required?: boolean }[] };
      assert.equal(whoisJson.options?.[0]?.name, 'user');
      assert.equal(whoisJson.options?.[0]?.required, true);
    });

    // =======================================================================
    // 2. /link before the account is linked
    // =======================================================================

    let code1 = '';
    // The unused /link code of U.seven, kept for the /unlink test below.
    let codeForSeven = '';

    await step('/link: creates an 8-character code, expires in 5 minutes and stores only the hash', async () => {
      const interaction = await runCommand('link', U.one, 'disco_one');
      assert.equal(interaction.replies.length, 1);
      assert.equal(interaction.replies[0]!.flags, MessageFlags.Ephemeral);

      const text = lastReplyText(interaction);
      assert.match(text, /Account Link/);
      assert.match(text, /I have a code from Discord/);

      code1 = extractCode(interaction);
      assert.match(code1, /^[A-Z2-9]{8}$/);
      assert.doesNotMatch(code1, /[01ILO]/);

      const record = await findCode({ discordUserId: U.one });
      assert.ok(record, 'a code row must exist');
      assert.equal(record.direction, 'DISCORD_TO_ROBLOX');
      assert.equal(record.discordUsername, 'disco_one');
      assert.equal(record.usedAt, null);
      assert.equal(record.codeHash, hashCode(code1));
      assert.notEqual(record.codeHash, code1);
      assert.equal(record.expiresAt.getTime() - record.createdAt.getTime(), 5 * 60 * 1000);
    });

    await step('/linkstatus, /roblox, /whois and /unlink: correct answers while not linked', async () => {
      const status = await runCommand('linkstatus', U.one, 'disco_one');
      assert.equal(status.replies[0]!.flags, MessageFlags.Ephemeral);
      assert.match(lastReplyText(status), /not linked/i);
      assert.match(lastReplyText(status), /active linking code/i);

      const roblox = await runCommand('roblox', U.one, 'disco_one');
      assert.match(lastReplyText(roblox), /do not have a linked Roblox account/i);

      const whois = await runCommand('whois', U.looker, 'looker', { users: { user: { id: U.one, username: 'disco_one' } } });
      assert.match(lastReplyText(whois), /is not linked to a Roblox account/i);

      const unlink = await runCommand('unlink', U.one, 'disco_one');
      assert.match(lastReplyText(unlink), /not linked to a Roblox account/i);
    });

    // =======================================================================
    // 3. Method 1: validation and expiry
    // =======================================================================

    let link1Retry!: FakeInteraction;

    await step('Method 1: a new /link code replaces the previous code', async () => {
      link1Retry = await runCommand('link', U.one, 'disco_one');
      const result = await submitFromRoblox(code1, r(1), 'PlayerOne');
      assert.equal(result.status, 410);
      assert.equal(result.body.error?.code, 'CODE_EXPIRED');
    });

    await step('Method 1: an expired code is rejected and the accounts stay unlinked', async () => {
      const linkExpired = await runCommand('link', U.two, 'disco_two');
      const expiredCode = extractCode(linkExpired);
      await store.transact((data) => {
        for (const code of data.codes) {
          if (code.discordUserId === U.two) code.expiresAt = new Date(Date.now() - 1000).toISOString();
        }
      });

      const result = await submitFromRoblox(expiredCode, r(50), 'PlayerFifty');
      assert.equal(result.status, 410);
      assert.equal(result.body.error?.code, 'CODE_EXPIRED');
      assert.match(result.body.error?.message ?? '', /expired/i);

      assert.equal(await countLinks({ discordUserId: U.two }), 0);
      const record = await findCode({ discordUserId: U.two });
      assert.equal(record?.usedAt, null, 'an expired code must not be marked as used');
      assert.equal(dmsFor(U.two).length, 0, 'no confirmation DM for an expired code');
      assert.equal(linkExpired.edits.length, 0, 'the /link reply must not be edited for an expired code');
    });

    await step('Method 1: unknown code and wrong-direction code return INVALID_CODE without revealing why', async () => {
      const unknown = await submitFromRoblox('ZZZZ2345', r(51), 'PlayerFiftyOne');
      assert.equal(unknown.status, 400);
      assert.equal(unknown.body.error?.code, 'INVALID_CODE');

      const robloxCode = await requestRobloxCode(r(52), 'PlayerFiftyTwo');
      assert.equal(robloxCode.status, 201);
      const wrongDirection = await submitFromRoblox(robloxCode.body.code!, r(52), 'PlayerFiftyTwo');
      assert.equal(wrongDirection.status, 400);
      assert.equal(wrongDirection.body.error?.code, 'INVALID_CODE');
      assert.equal(await countLinks({ robloxUserId: r(52) }), 0);
    });

    // =======================================================================
    // 4. Method 1: full Discord -> Roblox flow
    // =======================================================================

    let code1Retry = '';

    await step('Method 1: /link code submitted from Roblox links both accounts', async () => {
      code1Retry = extractCode(link1Retry);
      const result = await submitFromRoblox(code1Retry, r(1), 'PlayerOne');
      assert.equal(result.status, 200);
      assert.equal(result.body.ok, true);
      assert.equal(result.body.link?.discordUserId, U.one);
      assert.equal(result.body.link?.discordUsername, 'disco_one');
      assert.equal(result.body.link?.robloxUserId, r(1));
      assert.equal(result.body.link?.robloxUsername, 'PlayerOne');
      assert.ok(result.body.link?.linkedAt);
      assert.match(result.body.message ?? '', /@disco_one/);

      const saved = await findLink({ discordUserId: U.one });
      assert.ok(saved);
      assert.equal(saved.robloxUserId, r(1));
      assert.equal(saved.robloxUsername, 'PlayerOne');
      assert.equal(saved.discordUsername, 'disco_one');

      const record = await findCode({ codeHash: hashCode(code1Retry) });
      assert.ok(record?.usedAt, 'the code must be marked as used');
      assert.ok(record.expiresAt > record.createdAt);
    });

    await step('Method 1: the bot edits the original /link reply and sends a confirmation DM', () => {
      assert.equal(link1Retry.edits.length, 1, 'the /link reply must be edited once');
      const editText = payloadText(link1Retry.edits[0]);
      assert.match(editText, /Roblox account linked/);
      assert.match(editText, /PlayerOne/);
      assert.match(editText, new RegExp(r(1)));
      assert.equal(link1Retry.edits[0]!.flags, undefined, 'edited replies keep their original flags');

      const sent = dmsFor(U.one);
      assert.equal(sent.length, 1, 'the Discord user must get one confirmation DM');
      const dmText = payloadText({ embeds: sent[0]!.embeds as unknown[] });
      assert.match(dmText, /Roblox account linked/);
      assert.match(dmText, /PlayerOne/);
      assert.match(dmText, /@disco\\_one/);
    });

    await step('Method 1: a used code cannot be used again', async () => {
      const replay = await submitFromRoblox(code1Retry, r(53), 'PlayerFiftyThree');
      assert.equal(replay.status, 409);
      assert.equal(replay.body.error?.code, 'CODE_USED');
      assert.equal(await countLinks({ robloxUserId: r(53) }), 0);
    });

    await step('Commands after linking: /roblox, /whois and /linkstatus show the linked account', async () => {
      const roblox = await runCommand('roblox', U.one, 'disco_one');
      const robloxEmbed = roblox.replies[0]!.embeds![0]!;
      assert.match(payloadText(roblox.replies[0]), /PlayerOne/);
      assert.match(payloadText(roblox.replies[0]), /Roblox User ID: `910000001`/);
      assert.equal(robloxEmbed.data.url, `https://www.roblox.com/users/${r(1)}/profile`);

      const whois = await runCommand('whois', U.looker, 'looker', { users: { user: { id: U.one, username: 'disco_one' } } });
      assert.equal(whois.replies[0]!.flags, MessageFlags.Ephemeral);
      assert.match(lastReplyText(whois), /Roblox account of @disco\\_one/);
      assert.match(lastReplyText(whois), /PlayerOne/);
      assert.match(lastReplyText(whois), new RegExp(r(1)));

      const status = await runCommand('linkstatus', U.one, 'disco_one');
      assert.match(lastReplyText(status), /Linking status: linked/);
      assert.match(lastReplyText(status), /PlayerOne/);
    });

    await step('Duplicate prevention: /link and /verify refuse a Discord account that is already linked', async () => {
      const linkAgain = await runCommand('link', U.one, 'disco_one');
      assert.match(lastReplyText(linkAgain), /already linked/i);
      assert.match(lastReplyText(linkAgain), /\/unlink/);

      const codeForNine = await requestRobloxCode(r(9), 'PlayerNine');
      assert.equal(codeForNine.status, 201);
      const verify = await runCommand('verify', U.one, 'disco_one', { strings: { code: codeForNine.body.code! } });
      assert.match(lastReplyText(verify), /already linked/i);

      const nineRecord = await findCode({ codeHash: hashCode(codeForNine.body.code!) });
      assert.equal(nineRecord?.usedAt, null, 'a rejected verify must not consume the code');
      assert.equal(await countLinks({ robloxUserId: r(9) }), 0);
    });

    // =======================================================================
    // 5. Method 2: full Roblox -> Discord flow
    // =======================================================================

    await step('Method 2: Roblox requests a code for a player', async () => {
      const result = await requestRobloxCode(r(2), 'PlayerTwo');
      assert.equal(result.status, 201);
      assert.equal(result.body.ok, true);
      assert.match(result.body.code ?? '', /^[A-Z2-9]{8}$/);
      assert.equal(result.body.expiresInSeconds, 300);

      const record = await findCode({ codeHash: hashCode(result.body.code!) });
      assert.ok(record);
      assert.equal(record.direction, 'ROBLOX_TO_DISCORD');
      assert.equal(record.robloxUserId, r(2));
      assert.equal(record.robloxUsername, 'PlayerTwo');
      assert.equal(record.discordUserId, null);
      assert.equal(record.usedAt, null);
      assert.equal(record.expiresAt.getTime() - record.createdAt.getTime(), 5 * 60 * 1000);
      assert.equal(record.expiresAt.toISOString(), result.body.expiresAt);
    });

    await step('Method 2: /verify CODE links the Discord account to the code owner', async () => {
      const created = await requestRobloxCode(r(2), 'PlayerTwo');
      const code = created.body.code!;
      const verify = await runCommand('verify', U.two, 'disco_two', { strings: { code } });
      assert.equal(verify.replies[0]!.flags, MessageFlags.Ephemeral);
      assert.match(lastReplyText(verify), /Roblox account linked/);
      assert.match(lastReplyText(verify), /PlayerTwo/);
      assert.match(lastReplyText(verify), /Roblox User ID: `910000002`/);
      assert.equal(dmsFor(U.two).length, 0, 'method 2 confirms in the /verify reply, not by DM');

      const saved = await findLink({ discordUserId: U.two });
      assert.ok(saved);
      assert.equal(saved.robloxUserId, r(2));
      assert.equal(saved.robloxUsername, 'PlayerTwo');
      assert.equal(saved.discordUserId, U.two);
      assert.equal(saved.discordUsername, 'disco_two');

      const record = await findCode({ codeHash: hashCode(code) });
      assert.ok(record?.usedAt, 'the code must be marked as used');
    });

    await step('Method 2: /roblox, /whois and /linkstatus show the linked account', async () => {
      const roblox = await runCommand('roblox', U.two, 'disco_two');
      assert.match(lastReplyText(roblox), /PlayerTwo/);
      assert.match(lastReplyText(roblox), new RegExp(r(2)));

      const whois = await runCommand('whois', U.looker, 'looker', { users: { user: { id: U.two, username: 'disco_two' } } });
      assert.match(lastReplyText(whois), /PlayerTwo/);

      const status = await runCommand('linkstatus', U.two, 'disco_two');
      assert.match(lastReplyText(status), /Linking status: linked/);
      assert.match(lastReplyText(status), /PlayerTwo/);
    });

    await step('Method 2: a used code is rejected for another Discord user', async () => {
      const created = await requestRobloxCode(r(3), 'PlayerThree');
      const code = created.body.code!;
      const first = await runCommand('verify', U.three, 'disco_three', { strings: { code } });
      assert.match(lastReplyText(first), /Roblox account linked/);

      const second = await runCommand('verify', U.looker, 'looker', { strings: { code } });
      assert.match(lastReplyText(second), /already used/i);
      assert.equal(await countLinks({ discordUserId: U.looker }), 0);
    });

    await step('Method 2: /verify accepts lowercase input with spaces and a dash', async () => {
      const created = await requestRobloxCode(r(4), 'PlayerFour');
      const code = created.body.code!;
      const messy = ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()} `;

      const verify = await runCommand('verify', U.four, 'disco_four', { strings: { code: messy } });
      assert.match(lastReplyText(verify), /Roblox account linked/);
      assert.match(lastReplyText(verify), /PlayerFour/);

      const saved = await findLink({ discordUserId: U.four });
      assert.equal(saved?.robloxUserId, r(4));
    });

    await step('Method 2: a code created by /link is rejected by /verify', async () => {
      const link = await runCommand('link', U.direction, 'disco_direction');
      const discordCode = extractCode(link);

      const verify = await runCommand('verify', U.direction, 'disco_direction', { strings: { code: discordCode } });
      assert.match(lastReplyText(verify), /invalid/i);
      assert.equal(await countLinks({ discordUserId: U.direction }), 0);

      // The code still works for its real direction.
      const result = await submitFromRoblox(discordCode, r(33), 'PlayerThirtyThree');
      assert.equal(result.status, 200);
    });

    // =======================================================================
    // 6. Duplicate account prevention and /unlink
    // =======================================================================

    await step('Duplicate prevention: a Roblox account linked in between cannot be linked by another Discord user', async () => {
      const preCreated = await requestRobloxCode(r(5), 'PlayerFive');
      assert.equal(preCreated.status, 201);
      const codeForFive = preCreated.body.code!;

      const linkFive = await runCommand('link', U.five, 'disco_five');
      const linked = await submitFromRoblox(extractCode(linkFive), r(5), 'PlayerFive');
      assert.equal(linked.status, 200);

      const verify = await runCommand('verify', U.six, 'disco_six', { strings: { code: codeForFive } });
      assert.match(lastReplyText(verify), /already linked/i);
      assert.equal(await countLinks({ discordUserId: U.six }), 0);

      const record = await findCode({ codeHash: hashCode(codeForFive) });
      assert.equal(record?.usedAt, null, 'the code must stay unused after the rejected attempt');
    });

    await step('Duplicate prevention: a Discord account linked in between cannot be linked by another Roblox account', async () => {
      const linkSeven = await runCommand('link', U.seven, 'disco_seven');
      codeForSeven = extractCode(linkSeven);

      const robloxCode = await requestRobloxCode(r(7), 'PlayerSeven');
      const verify = await runCommand('verify', U.seven, 'disco_seven', { strings: { code: robloxCode.body.code! } });
      assert.match(lastReplyText(verify), /Roblox account linked/);
      assert.match(lastReplyText(verify), /PlayerSeven/);

      const submit = await submitFromRoblox(codeForSeven, r(8), 'PlayerEight');
      assert.equal(submit.status, 409);
      assert.equal(submit.body.error?.code, 'DISCORD_ALREADY_LINKED');
      assert.equal(await countLinks({ robloxUserId: r(8) }), 0);

      const record = await findCode({ codeHash: hashCode(codeForSeven) });
      assert.equal(record?.usedAt, null, 'the code must stay unused after the rejected attempt');

      const linkAgain = await runCommand('link', U.seven, 'disco_seven');
      assert.match(lastReplyText(linkAgain), /already linked/i);
      assert.equal(dmsFor(U.seven).length, 0, 'no DM for the rejected Discord -> Roblox attempt');
    });

    await step('/unlink removes the link, a second /unlink fails, and unused /link codes are invalidated', async () => {
      const unlink = await runCommand('unlink', U.seven, 'disco_seven');
      assert.match(lastReplyText(unlink), /no longer linked/i);
      assert.match(lastReplyText(unlink), /PlayerSeven/);
      assert.equal(await countLinks({ discordUserId: U.seven }), 0);

      const again = await runCommand('unlink', U.seven, 'disco_seven');
      assert.match(lastReplyText(again), /not linked to a Roblox account/i);

      // codeForSeven was created by /link before the /verify. /unlink expires it.
      const submit = await submitFromRoblox(codeForSeven, r(8), 'PlayerEight');
      assert.equal(submit.status, 410);
      assert.equal(submit.body.error?.code, 'CODE_EXPIRED');
      assert.equal(await countLinks({ robloxUserId: r(8) }), 0);
      assert.equal(dmsFor(U.seven).length, 0, 'the old pending /link reply was cancelled by /unlink');
    });

    await step('After /unlink the same Discord account can link again with a new code', async () => {
      const newLink = await runCommand('link', U.seven, 'disco_seven');
      const newCode = extractCode(newLink);

      const submit = await submitFromRoblox(newCode, r(8), 'PlayerEight');
      assert.equal(submit.status, 200);
      assert.equal(submit.body.link?.discordUserId, U.seven);
      assert.equal(submit.body.link?.robloxUserId, r(8));

      const saved = await findLink({ discordUserId: U.seven });
      assert.equal(saved?.robloxUserId, r(8));
      assert.equal(saved?.robloxUsername, 'PlayerEight');

      assert.equal(dmsFor(U.seven).length, 1);
      const dmText = payloadText({ embeds: dmsFor(U.seven)[0]!.embeds as unknown[] });
      assert.match(dmText, /PlayerEight/);
      assert.equal(newLink.edits.length, 1, 'the new /link reply must be edited after the link');
      assert.match(payloadText(newLink.edits[0]), /PlayerEight/);
    });

    await step('/unlink invalidates unused /link codes for that Discord user', async () => {
      const linkNine = await runCommand('link', U.nine, 'disco_nine');
      const codeNine = extractCode(linkNine);

      // Link U.nine through a code from Roblox, so codeNine stays unused.
      const robloxCode = await requestRobloxCode(r(19), 'PlayerNineteen');
      const verify = await runCommand('verify', U.nine, 'disco_nine', { strings: { code: robloxCode.body.code! } });
      assert.match(lastReplyText(verify), /Roblox account linked/);

      const unlink = await runCommand('unlink', U.nine, 'disco_nine');
      assert.match(lastReplyText(unlink), /no longer linked/i);

      const submit = await submitFromRoblox(codeNine, r(18), 'PlayerEighteen');
      assert.equal(submit.status, 410);
      assert.equal(submit.body.error?.code, 'CODE_EXPIRED');
      assert.equal(await countLinks({ discordUserId: U.nine }), 0);
    });

    // =======================================================================
    // 7. API authentication
    // =======================================================================

    await step('API authentication: missing, wrong-secret, tampered, expired and wrong-path requests are rejected', async () => {
      const url = `${apiBaseUrl}/api/roblox/codes`;

      const noAuth = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ robloxUserId: r(60), robloxUsername: 'PlayerSixty' }),
      });
      assert.equal(noAuth.status, 401);
      assert.equal(((await noAuth.json()) as ApiBody).error?.code, 'UNAUTHORIZED');

      const wrongSecret = await apiPost('/api/roblox/codes', { robloxUserId: r(60), robloxUsername: 'PlayerSixty' }, { secret: 'wrong-secret-wrong-secret-wrong-secret' });
      assert.equal(wrongSecret.status, 401);

      const stale = await apiPost('/api/roblox/codes', { robloxUserId: r(60), robloxUsername: 'PlayerSixty' }, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
      assert.equal(stale.status, 401);

      const future = await apiPost('/api/roblox/codes', { robloxUserId: r(60), robloxUsername: 'PlayerSixty' }, { timestamp: Math.floor(Date.now() / 1000) + 3600 });
      assert.equal(future.status, 401);

      // Signature made for /api/roblox/codes but sent to /api/roblox/link.
      const body = JSON.stringify({ code: 'ABCD2345', robloxUserId: r(60), robloxUsername: 'PlayerSixty' });
      const auth = createRobloxAuthHeaders(secret, { method: 'POST', path: '/api/roblox/codes', body });
      const wrongPath = await fetch(`${apiBaseUrl}/api/roblox/link`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth },
        body,
      });
      assert.equal(wrongPath.status, 401);

      // Signature made for a different body (tampering).
      const payload = JSON.stringify({ robloxUserId: r(60), robloxUsername: 'PlayerSixty' });
      const bodyAuth = createRobloxAuthHeaders(secret, { method: 'POST', path: '/api/roblox/codes', body: payload });
      const tampered = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bodyAuth },
        body: payload.replace('PlayerSixty', 'PlayerSixtY'),
      });
      assert.equal(tampered.status, 401);

      assert.equal(await countLinks({ robloxUserId: r(60) }), 0);
    });

    await step('API authentication: a valid request is accepted once and the same nonce is rejected on replay', async () => {
      const url = `${apiBaseUrl}/api/roblox/codes`;
      const body = JSON.stringify({ robloxUserId: r(61), robloxUsername: 'PlayerSixtyOne' });
      const nonce = randomUUID();
      const auth = createRobloxAuthHeaders(secret, { method: 'POST', path: '/api/roblox/codes', body, nonce });

      const first = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body });
      assert.equal(first.status, 201);

      const replay = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body });
      assert.equal(replay.status, 401);
      assert.equal(((await replay.json()) as ApiBody).error?.code, 'UNAUTHORIZED');
    });

    await step('API validation: malformed input is rejected with INVALID_INPUT', async () => {
      const badUsername = await requestRobloxCode(r(62), 'Bad Name!');
      assert.equal(badUsername.status, 400);
      assert.equal(badUsername.body.error?.code, 'INVALID_INPUT');

      const badId = await requestRobloxCode('not-a-number', 'PlayerSixtyTwo');
      assert.equal(badId.status, 400);
      assert.equal(badId.body.error?.code, 'INVALID_INPUT');

      const missingCode = await apiPost('/api/roblox/link', { robloxUserId: r(62), robloxUsername: 'PlayerSixtyTwo' });
      assert.equal(missingCode.status, 400);
      assert.equal(missingCode.body.error?.code, 'INVALID_INPUT');

      // Numeric UserIds are accepted and stored as strings.
      const numeric = await apiPost('/api/roblox/codes', { robloxUserId: 910000063, robloxUsername: 'PlayerSixtyThree' });
      assert.equal(numeric.status, 201);
      const record = await findCode({ codeHash: hashCode(numeric.body.code!) });
      assert.equal(record?.robloxUserId, r(63));
    });

    await step('API: unknown routes return 404 JSON', async () => {
      const response = await fetch(`${apiBaseUrl}/nope`);
      assert.equal(response.status, 404);
      assert.equal(((await response.json()) as ApiBody).error?.code, 'NOT_FOUND');

      const health = await fetch(`${apiBaseUrl}/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { ok: true, status: 'ok' });
    });

    // =======================================================================
    // 8. Rate limiting
    // =======================================================================

    await step('Rate limit: /link allows 5 codes per minute per Discord user', async () => {
      const interactions: FakeInteraction[] = [];
      for (let i = 0; i < 6; i += 1) {
        interactions.push(await runCommand('link', U.linkRate, 'disco_ratelimit'));
      }
      for (let i = 0; i < 5; i += 1) {
        assert.doesNotMatch(lastReplyText(interactions[i]!), /Too many/i);
        assert.match(extractCode(interactions[i]!), /^[A-Z2-9]{8}$/);
      }
      assert.match(lastReplyText(interactions[5]!), /Too many linking codes requested/i);
      assert.equal(interactions[5]!.replies[0]!.embeds, undefined, 'the rate-limited reply is plain text');

      const rows = await findCodes({ discordUserId: U.linkRate });
      assert.equal(rows.length, 5, 'the 6th request must not create a code');
      const active = rows.filter((row) => row.usedAt === null && row.expiresAt.getTime() > Date.now());
      assert.equal(active.length, 1, 'only the newest code stays active');
    });

    await step('Rate limit: /verify allows 10 attempts per minute per Discord user', async () => {
      const interactions: FakeInteraction[] = [];
      for (let i = 0; i < 11; i += 1) {
        interactions.push(await runCommand('verify', U.verifyRate, 'disco_ratelimit', { strings: { code: 'ZZZZ2345' } }));
      }
      for (let i = 0; i < 10; i += 1) {
        assert.match(lastReplyText(interactions[i]!), /invalid/i);
      }
      assert.match(lastReplyText(interactions[10]!), /Too many verification attempts/i);
    });

    await step('Rate limit: API allows 5 code requests per minute per Roblox account', async () => {
      for (let i = 0; i < 5; i += 1) {
        const result = await requestRobloxCode(r(64), 'PlayerSixtyFour');
        assert.equal(result.status, 201);
      }
      const blocked = await requestRobloxCode(r(64), 'PlayerSixtyFour');
      assert.equal(blocked.status, 429);
      assert.equal(blocked.body.error?.code, 'RATE_LIMITED');
      assert.ok(Number(blocked.headers.get('retry-after')) >= 1, 'Retry-After header must be set');

      const rows = await findCodes({ robloxUserId: r(64) });
      assert.equal(rows.length, 5);
    });

    await step('Rate limit: API allows 10 link attempts per minute per Roblox account', async () => {
      for (let i = 0; i < 10; i += 1) {
        const result = await submitFromRoblox('ZZZZ2345', r(65), 'PlayerSixtyFive');
        assert.equal(result.status, 400);
        assert.equal(result.body.error?.code, 'INVALID_CODE');
      }
      const blocked = await submitFromRoblox('ZZZZ2345', r(65), 'PlayerSixtyFive');
      assert.equal(blocked.status, 429);
      assert.equal(blocked.body.error?.code, 'RATE_LIMITED');
    });

    // =======================================================================
    // 9. Concurrency: transactions, one-time use and unique constraints
    // =======================================================================

    await step('Concurrency: the same code used by two Roblox accounts at the same time links only once', async () => {
      const link = await runCommand('link', d(41), 'disco_race_one');
      const code = extractCode(link);

      const [a, b] = await Promise.all([
        submitFromRoblox(code, r(66), 'PlayerSixtySix'),
        submitFromRoblox(code, r(67), 'PlayerSixtySeven'),
      ]);
      const statuses = [a.status, b.status].sort((x, y) => x - y);
      assert.deepEqual(statuses, [200, 409]);
      const loser = a.status === 409 ? a : b;
      assert.equal(loser.body.error?.code, 'CODE_USED');

      const links = await findLinks({ discordUserId: d(41) });
      assert.equal(links.length, 1);
      const otherRobloxId = links[0]!.robloxUserId === r(66) ? r(67) : r(66);
      assert.equal(await countLinks({ robloxUserId: otherRobloxId }), 0);
      assert.equal(dmsFor(d(41)).length, 1, 'only the winning link sends a DM');
    });

    await step('Concurrency: two Discord users submit codes for the same Roblox account at the same time', async () => {
      const linkA = await runCommand('link', d(42), 'disco_race_two');
      const linkB = await runCommand('link', d(43), 'disco_race_three');
      const codeA = extractCode(linkA);
      const codeB = extractCode(linkB);

      const [a, b] = await Promise.all([
        submitFromRoblox(codeA, r(68), 'PlayerSixtyEight'),
        submitFromRoblox(codeB, r(68), 'PlayerSixtyEight'),
      ]);
      const statuses = [a.status, b.status].sort((x, y) => x - y);
      assert.deepEqual(statuses, [200, 409]);
      const winner = a.status === 200 ? a : b;
      const loser = a.status === 200 ? b : a;
      assert.equal(loser.body.error?.code, 'ROBLOX_ALREADY_LINKED');

      const links = await findLinks({ robloxUserId: r(68) });
      assert.equal(links.length, 1);
      assert.equal(links[0]!.discordUserId, winner.body.link?.discordUserId);

      const loserCode = winner === a ? codeB : codeA;
      const loserRecord = await findCode({ codeHash: hashCode(loserCode) });
      assert.equal(loserRecord?.usedAt, null, 'the losing transaction must roll back its code claim');
    });

    await step('Concurrency: one Discord user runs /verify with two Roblox codes at the same time', async () => {
      const codeA = (await requestRobloxCode(r(69), 'PlayerSixtyNine')).body.code!;
      const codeB = (await requestRobloxCode(r(70), 'PlayerSeventy')).body.code!;
      const raceUser = d(44);

      const [a, b] = await Promise.all([
        runCommand('verify', raceUser, 'disco_race_four', { strings: { code: codeA } }),
        runCommand('verify', raceUser, 'disco_race_five', { strings: { code: codeB } }),
      ]);
      const aWon = /Roblox account linked/.test(lastReplyText(a));
      const bWon = /Roblox account linked/.test(lastReplyText(b));
      assert.equal(Number(aWon) + Number(bWon), 1, 'exactly one /verify must succeed');
      assert.match(lastReplyText(aWon ? b : a), /already linked/i);

      const links = await findLinks({ discordUserId: raceUser });
      assert.equal(links.length, 1);
      assert.equal(links[0]!.robloxUserId, aWon ? r(69) : r(70));

      const loserCode = aWon ? codeB : codeA;
      const loserRecord = await findCode({ codeHash: hashCode(loserCode) });
      assert.equal(loserRecord?.usedAt, null, 'the losing transaction must roll back its code claim');
    });

    // =======================================================================
    // 10. Bot notification edge cases
    // =======================================================================

    await step('Notification: closed DMs do not fail the link; the /link reply is still updated', async () => {
      closedDmUsers.add(U.closedDm);
      const link = await runCommand('link', U.closedDm, 'disco_closed');
      const code = extractCode(link);

      const result = await submitFromRoblox(code, r(71), 'PlayerSeventyOne');
      assert.equal(result.status, 200);
      assert.equal(result.body.ok, true);

      const saved = await findLink({ discordUserId: U.closedDm });
      assert.equal(saved?.robloxUserId, r(71));
      assert.equal(dmsFor(U.closedDm).length, 0, 'no DM was delivered');
      assert.equal(link.edits.length, 1, 'the /link reply must still be edited');
      assert.match(payloadText(link.edits[0]), /PlayerSeventyOne/);
    });

    await step('Notification: the internal endpoint requires the shared secret and valid input', async () => {
      const url = `http://127.0.0.1:${notify.port}/internal/notify/link`;
      const payload = JSON.stringify({ discordUserId: U.one, robloxUserId: r(1), robloxUsername: 'PlayerOne' });

      const noSecret = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
      assert.equal(noSecret.status, 401);

      const wrongSecret = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-secret': 'nope' }, body: payload });
      assert.equal(wrongSecret.status, 401);

      const badPayload = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bot-secret': config.botInternalSecret },
        body: JSON.stringify({ discordUserId: 'abc', robloxUserId: '', robloxUsername: '' }),
      });
      assert.equal(badPayload.status, 400);

      const wrongPath = await fetch(`http://127.0.0.1:${notify.port}/other`, { method: 'POST', headers: { 'x-bot-secret': config.botInternalSecret } });
      assert.equal(wrongPath.status, 404);
    });

    // =======================================================================
    // 10b. Support: visits, bug reports, player reports, bans and appeals
    // =======================================================================

    const findReport = async (reportId: string) =>
      store.read((data) => data.reports.find((report) => report.id === reportId) ?? null);

    await step('Support: signed visit endpoint records players; unsigned requests are rejected', async () => {
      const url = `${apiBaseUrl}/api/roblox/visits`;
      const body = JSON.stringify({ players: [{ robloxUserId: r(80), robloxUsername: 'PlayerEighty' }] });
      const unsigned = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      assert.equal(unsigned.status, 401);

      const recorded = await apiPost('/api/roblox/visits', {
        players: [{ robloxUserId: r(80), robloxUsername: 'PlayerEighty' }],
      });
      assert.equal(recorded.status, 200);
      assert.equal(recorded.body.ok, true);
      assert.equal(recorded.body.recorded, 1);

      const visit = await store.read((data) => data.visits.find((candidate) => candidate.robloxUserId === r(80)) ?? null);
      assert.ok(visit);
      assert.equal(visit.robloxUsername, 'PlayerEighty');
    });

    await step('Support: /report bug posts to the support channel and saves the report', async () => {
      const before = supportMessages.length;
      const interaction = await runCommand('report', U.reporter, 'reporter', {
        subcommand: 'bug',
        strings: { details: 'The shop button does nothing when I press it.' },
      });
      assert.match(lastReplyText(interaction), /Bug report sent/);
      assert.equal(supportMessages.length, before + 1);
      const message = supportMessages.at(-1)!;
      assert.equal(message.channelId, supportChannelId);
      const text = payloadText({ embeds: message.payload.embeds });
      assert.match(text, /Bug report/);
      assert.match(text, /shop button/);
    });

    await step('Support: /report player rejects a player who has not played the game', async () => {
      const before = supportMessages.length;
      const ghost = await runCommand('report', U.reporter, 'reporter', {
        subcommand: 'player',
        strings: { player: 'GhostPlayer', reason: 'They were cheating in the game' },
      });
      assert.match(lastReplyText(ghost), /has not played the game/i);
      assert.equal(supportMessages.length, before, 'no support message for a rejected report');
      const reports = await store.read((data) => data.reports.filter((report) => report.type === 'PLAYER'));
      assert.equal(reports.length, 0);
    });

    await step('Support: /report player accepts a player who played the game', async () => {
      const before = supportMessages.length;
      const interaction = await runCommand('report', U.reporter, 'reporter', {
        subcommand: 'player',
        strings: { player: 'PlayerEighty', reason: 'They were cheating in the game' },
      });
      assert.match(lastReplyText(interaction), /Player report sent/);
      assert.equal(supportMessages.length, before + 1);
      const message = supportMessages.at(-1)!;
      const text = payloadText({ embeds: message.payload.embeds });
      assert.match(text, /Player report/);
      assert.match(text, /PlayerEighty/);
      assert.match(text, /Played the game: Yes/);

      const saved = await store.read((data) => data.reports.find((report) => report.type === 'PLAYER') ?? null);
      assert.ok(saved);
      assert.equal(saved.robloxUserId, r(80));
      assert.equal(saved.robloxUsername, 'PlayerEighty');
    });

    let appealId = '';

    await step('Support: /appeal needs a linked account and an active ban', async () => {
      const unlinked = await runCommand('appeal', U.looker, 'looker', {
        strings: { reason: 'I did nothing wrong and want to play again.' },
      });
      assert.match(lastReplyText(unlinked), /Link your Roblox account first/i);

      const notBanned = await runCommand('appeal', U.one, 'disco_one', {
        strings: { reason: 'I did nothing wrong and want to play again.' },
      });
      assert.match(lastReplyText(notBanned), /no active ban/i);
    });

    await step('Support: /ban requires staff, stores an active ban, and the game ban check sees it', async () => {
      const denied = await runCommand('ban', U.reporter, 'reporter', {
        strings: { player: 'PlayerOne', reason: 'Exploiting in game' },
      });
      assert.match(lastReplyText(denied), /Only support staff can do that/i);
      assert.equal(await store.read((data) => data.bans.length), 0);

      const staff = { has: () => true };
      const banned = await runCommand('ban', U.staff, 'staff', {
        permissions: staff,
        strings: { player: 'PlayerOne', reason: 'Exploiting in game' },
      });
      assert.match(lastReplyText(banned), /Player banned/);
      assert.match(lastReplyText(banned), /Exploiting in game/);

      const active = await store.read((data) => data.bans.find((ban) => ban.robloxUserId === r(1) && ban.active) ?? null);
      assert.ok(active);

      const check = await apiPost('/api/roblox/bans/check', { robloxUserId: r(1) });
      assert.equal(check.status, 200);
      assert.equal(check.body.banned, true);
      assert.equal(check.body.ban?.reason, 'Exploiting in game');

      const clean = await apiPost('/api/roblox/bans/check', { robloxUserId: r(2) });
      assert.equal(clean.status, 200);
      assert.equal(clean.body.banned, false);
    });

    await step('Support: a linked banned player can appeal once; the appeal is posted with staff buttons', async () => {
      const before = supportMessages.length;
      const interaction = await runCommand('appeal', U.one, 'disco_one', {
        strings: { reason: 'I am sorry, please remove the ban.' },
      });
      assert.match(lastReplyText(interaction), /Ban appeal sent/);
      assert.equal(supportMessages.length, before + 1);
      const message = supportMessages.at(-1)!;
      const text = payloadText({ embeds: message.payload.embeds });
      assert.match(text, /Ban appeal/);
      assert.match(text, /Exploiting in game/);
      assert.match(text, /I am sorry/);
      assert.equal(message.payload.components?.length, 1, 'appeal message must have staff buttons');

      const saved = await store.read((data) => data.reports.find((report) => report.type === 'APPEAL') ?? null);
      assert.ok(saved);
      assert.equal(saved.status, 'OPEN');
      assert.equal(saved.robloxUserId, r(1));
      appealId = saved.id;

      const duplicate = await runCommand('appeal', U.one, 'disco_one', {
        strings: { reason: 'Please, I really want to play again.' },
      });
      assert.match(lastReplyText(duplicate), /already have an open ban appeal/i);
      assert.equal(await store.read((data) => data.reports.filter((report) => report.type === 'APPEAL').length), 1);
    });

    await step('Support: non-staff cannot approve; staff approval lifts the ban and updates the appeal', async () => {
      const nonStaff = new FakeButtonInteraction(`support:appeal:approve:${appealId}`, { id: U.reporter, username: 'reporter' }, false);
      await handleSupportButton(nonStaff as unknown as ButtonInteraction);
      assert.match(payloadText(nonStaff.replies.at(-1)), /Only support staff/i);
      assert.equal(nonStaff.updates.length, 0);
      assert.ok(
        await store.read((data) => data.bans.find((ban) => ban.robloxUserId === r(1) && ban.active)),
        'the ban must stay active',
      );

      const dmsBefore = dmsFor(U.one).length;
      const staff = new FakeButtonInteraction(`support:appeal:approve:${appealId}`, { id: U.staff, username: 'staff' }, true);
      await handleSupportButton(staff as unknown as ButtonInteraction);
      assert.equal(staff.updates.length, 1);
      assert.match(payloadText({ embeds: staff.updates[0]!.embeds }), /Approved \(ban lifted\)/);
      assert.equal(staff.updates[0]!.components?.length, 0, 'buttons are removed after a decision');

      const report = await findReport(appealId);
      assert.equal(report?.status, 'APPROVED');
      assert.equal(report?.resolvedByDiscordUserId, U.staff);
      assert.equal(await store.read((data) => data.bans.filter((ban) => ban.robloxUserId === r(1) && ban.active).length), 0);

      const check = await apiPost('/api/roblox/bans/check', { robloxUserId: r(1) });
      assert.equal(check.body.banned, false);

      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(dmsFor(U.one).length, dmsBefore + 1, 'the player gets a DM about the decision');
      assert.match(payloadText(dmsFor(U.one).at(-1)), /ban appeal was approved/i);
    });

    await step('Support: /support-panel posts the ticket panel with three buttons', async () => {
      const denied = await runCommand('support-panel', U.reporter, 'reporter');
      assert.match(lastReplyText(denied), /Only support staff can do that/i);

      const before = supportMessages.length;
      const interaction = await runCommand('support-panel', U.staff, 'staff', { permissions: { has: () => true } });
      assert.match(lastReplyText(interaction), /Support panel posted/i);
      assert.equal(supportMessages.length, before + 1);
      const payload = supportMessages.at(-1)!.payload;
      assert.match(payloadText({ embeds: payload.embeds }), /Support/);
      assert.match(payloadText({ embeds: payload.embeds }), /open a ticket/i);
      assert.equal(payload.components?.length, 1, 'the panel has one row of buttons');
    });

    await step('Support: modal forms create private ticket channels; player reports still check visits', async () => {
      const threadsBefore = threadMessages.length;
      const bugModal = new FakeModalInteraction(
        'support:modal:bug',
        { id: U.reporter, username: 'reporter' },
        { details: 'A bug I found from the support panel ticket form.' },
      );
      await handleSupportModal(bugModal as unknown as ModalSubmitInteraction);
      assert.match(payloadText(bugModal.edits.at(-1)), /Ticket created in <#/);
      assert.equal(threadMessages.length, threadsBefore + 1);
      const bugTicket = threadMessages.at(-1)!;
      assert.match(bugTicket.name, /^bug-reporter/);
      assert.match(payloadText({ embeds: bugTicket.payload.embeds }), /Bug report/);
      assert.equal(bugTicket.payload.components?.length, 1, 'the ticket has a Close ticket button');

      const createdChannel = ticketChannels.at(-1)!;
      assert.equal(createdChannel.parent, '888888888888888888', 'the ticket is in the support channel category');
      const reporterOverwrite = createdChannel.permissionOverwrites?.find((entry) => entry.id === U.reporter);
      assert.ok(reporterOverwrite?.allow?.length, 'the reporter can view and write in the ticket channel');
      const everyoneOverwrite = createdChannel.permissionOverwrites?.find((entry) => entry.id === '777777777777777777');
      assert.ok(everyoneOverwrite?.deny?.length, '@everyone cannot view the ticket channel');

      const ghostModal = new FakeModalInteraction(
        'support:modal:player',
        { id: U.reporter, username: 'reporter' },
        { player: 'GhostPlayer', reason: 'They were cheating in the game' },
      );
      await handleSupportModal(ghostModal as unknown as ModalSubmitInteraction);
      assert.match(payloadText(ghostModal.edits.at(-1) ?? ghostModal.replies.at(-1)), /has not played the game/i);
      assert.equal(threadMessages.length, threadsBefore + 1, 'a rejected modal must not create a channel');

      const playerModal = new FakeModalInteraction(
        'support:modal:player',
        { id: U.reporter, username: 'reporter' },
        { player: 'PlayerEighty', reason: 'They were cheating in the game' },
      );
      await handleSupportModal(playerModal as unknown as ModalSubmitInteraction);
      assert.match(payloadText(playerModal.edits.at(-1)), /Ticket created in <#/);
      assert.equal(threadMessages.length, threadsBefore + 2);
      const playerTicket = threadMessages.at(-1)!;
      assert.match(playerTicket.name, /^player-report-playereighty/);
      assert.match(payloadText({ embeds: playerTicket.payload.embeds }), /Played the game: Yes/);
    });

    await step('Support: /unban lifts a ban, and a denied appeal keeps the ban', async () => {
      const staff = { has: () => true };
      const banAgain = await runCommand('ban', U.staff, 'staff', {
        permissions: staff,
        strings: { player: r(2), reason: 'Second ban reason' },
      });
      assert.match(lastReplyText(banAgain), /Player banned/);

      const appeal = await runCommand('appeal', U.two, 'disco_two', {
        strings: { reason: 'I want to appeal the second ban.' },
      });
      assert.match(lastReplyText(appeal), /Ban appeal sent/);
      const open = await store.read(
        (data) => data.reports.find((report) => report.type === 'APPEAL' && report.status === 'OPEN') ?? null,
      );
      assert.ok(open);

      const deny = new FakeButtonInteraction(`support:appeal:deny:${open.id}`, { id: U.staff, username: 'staff' }, true);
      await handleSupportButton(deny as unknown as ButtonInteraction);
      assert.match(payloadText({ embeds: deny.updates[0]!.embeds }), /Denied/);
      assert.equal((await findReport(open.id))?.status, 'DENIED');
      assert.ok(
        await store.read((data) => data.bans.find((ban) => ban.robloxUserId === r(2) && ban.active)),
        'a denied appeal keeps the ban',
      );

      const lifted = await runCommand('unban', U.staff, 'staff', {
        permissions: staff,
        strings: { player: 'PlayerTwo', reason: 'Staff manual unban' },
      });
      assert.match(lastReplyText(lifted), /Ban lifted/);
      assert.equal(await store.read((data) => data.bans.filter((ban) => ban.robloxUserId === r(2) && ban.active).length), 0);

      const check = await apiPost('/api/roblox/bans/check', { robloxUserId: r(2) });
      assert.equal(check.body.banned, false);
    });

    // =======================================================================
    // 11. Roblox Luau signing code (optional; needs the Luau CLI)
    // =======================================================================

    await step('Roblox Lua: HMAC module passes official test vectors and produces a signature the API accepts', async () => {
      const binary = existsSync('.tools/luau/luau') ? '.tools/luau/luau' : null;
      if (!binary) {
        console.log('     (skipped: Luau CLI not found at .tools/luau/luau)');
        return;
      }

      const vectors = spawnSync(binary, ['tests/lua/hmac_test.lua'], { encoding: 'utf8' });
      assert.equal(vectors.status, 0, `${vectors.stdout}\n${vectors.stderr}`);

      const timestamp = Math.floor(Date.now() / 1000);
      const nonce = randomUUID();
      const body = JSON.stringify({ robloxUserId: r(72), robloxUsername: 'PlayerSeventyTwo' });
      const path = '/api/roblox/codes';

      const lua = spawnSync(binary, ['tests/lua/sign.lua', '-a', 'POST', path, String(timestamp), nonce, body, secret], { encoding: 'utf8' });
      assert.equal(lua.status, 0, `${lua.stdout}\n${lua.stderr}`);
      const signature = lua.stdout.trim();

      const nodeSignature = buildRobloxSignature(secret, { method: 'POST', path, timestamp: String(timestamp), nonce, body });
      assert.equal(signature, nodeSignature, 'Luau and Node.js must compute the same signature');

      const response = await fetch(`${apiBaseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Roblox-Timestamp': String(timestamp),
          'X-Roblox-Nonce': nonce,
          'X-Roblox-Signature': signature,
        },
        body,
      });
      assert.equal(response.status, 201);
    });

    console.log(`\nAll ${passed} end-to-end checks passed.`);
  } finally {
    server.close();
    await notify.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
