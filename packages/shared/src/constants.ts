/** Linking codes expire 5 minutes after they are created. */
export const CODE_TTL_MS = 5 * 60 * 1000;

/** Number of characters in a linking code. */
export const CODE_LENGTH = 8;

/**
 * Unambiguous uppercase characters. 0, 1, I, L and O are excluded so players
 * can read and type a code without mistakes.
 */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Maximum accepted length of raw code input (before normalization). */
export const MAX_CODE_INPUT_LENGTH = 64;

/** Roblox request signatures are valid for 5 minutes around the server clock. */
export const ROBLOX_SIGNATURE_WINDOW_MS = 5 * 60 * 1000;
