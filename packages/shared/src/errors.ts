export type LinkErrorCode =
  | 'INVALID_CODE'
  | 'CODE_EXPIRED'
  | 'CODE_USED'
  | 'DISCORD_ALREADY_LINKED'
  | 'ROBLOX_ALREADY_LINKED'
  | 'NOT_LINKED'
  | 'RATE_LIMITED'
  | 'INVALID_INPUT';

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
