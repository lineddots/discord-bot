export type LinkErrorCode =
  | 'INVALID_CODE'
  | 'CODE_EXPIRED'
  | 'CODE_USED'
  | 'DISCORD_ALREADY_LINKED'
  | 'ROBLOX_ALREADY_LINKED'
  | 'NOT_LINKED'
  | 'RATE_LIMITED'
  | 'INVALID_INPUT'
  | 'PLAYER_NOT_PLAYED'
  | 'NOT_BANNED'
  | 'ALREADY_BANNED'
  | 'APPEAL_ALREADY_OPEN'
  | 'APPEAL_ALREADY_HANDLED'
  | 'SUPPORT_NOT_CONFIGURED'
  | 'FORBIDDEN';

const DEFAULT_MESSAGES: Record<LinkErrorCode, string> = {
  INVALID_CODE: 'That code is invalid. Check the code and try again.',
  CODE_EXPIRED: 'That code has expired. Request a new code and try again.',
  CODE_USED: 'That code was already used. Request a new code and try again.',
  DISCORD_ALREADY_LINKED:
    'This Discord account is already linked to a Roblox account. Run /unlink in Discord before you link again.',
  ROBLOX_ALREADY_LINKED:
    'This Roblox account is already linked to a Discord account. Run /unlink in Discord before you link again.',
  NOT_LINKED: 'This Discord account is not linked to a Roblox account.',
  RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
  INVALID_INPUT: 'The request is not valid.',
  PLAYER_NOT_PLAYED: 'That player has not played the game. Check the username or User ID.',
  NOT_BANNED: 'This Roblox account has no active ban.',
  ALREADY_BANNED: 'This Roblox account is already banned.',
  APPEAL_ALREADY_OPEN: 'You already have an open ban appeal. Wait for staff to review it.',
  APPEAL_ALREADY_HANDLED: 'This appeal was already handled.',
  SUPPORT_NOT_CONFIGURED: 'Support reports are not set up yet. Ask an admin to set SUPPORT_CHANNEL_ID.',
  FORBIDDEN: 'You do not have permission to do that.',
};

const HTTP_STATUS: Record<LinkErrorCode, number> = {
  INVALID_CODE: 400,
  CODE_EXPIRED: 410,
  CODE_USED: 409,
  DISCORD_ALREADY_LINKED: 409,
  ROBLOX_ALREADY_LINKED: 409,
  NOT_LINKED: 404,
  RATE_LIMITED: 429,
  INVALID_INPUT: 400,
  PLAYER_NOT_PLAYED: 404,
  NOT_BANNED: 404,
  ALREADY_BANNED: 409,
  APPEAL_ALREADY_OPEN: 409,
  APPEAL_ALREADY_HANDLED: 409,
  SUPPORT_NOT_CONFIGURED: 503,
  FORBIDDEN: 403,
};

export interface LinkErrorOptions {
  /** User-facing message. Keep it safe to show in Discord and in the Roblox game. */
  message?: string;
  /** Seconds until the caller may retry. Only used for RATE_LIMITED. */
  retryAfterSeconds?: number;
}

/**
 * An expected, user-facing linking failure. The API maps `code` to an HTTP
 * status and the bot shows `message` to the Discord user.
 */
export class LinkError extends Error {
  readonly code: LinkErrorCode;
  readonly httpStatus: number;
  readonly retryAfterSeconds?: number;

  constructor(code: LinkErrorCode, options: LinkErrorOptions = {}) {
    super(options.message ?? DEFAULT_MESSAGES[code]);
    this.name = 'LinkError';
    this.code = code;
    this.httpStatus = HTTP_STATUS[code];
    this.retryAfterSeconds = options.retryAfterSeconds;
  }

  toJSON(): { code: LinkErrorCode; message: string } {
    return { code: this.code, message: this.message };
  }
}
