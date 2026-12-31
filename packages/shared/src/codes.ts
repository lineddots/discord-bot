import { createHash, randomInt } from 'node:crypto';
import { CODE_ALPHABET, CODE_LENGTH, MAX_CODE_INPUT_LENGTH } from './constants.js';

/**
 * Create a cryptographically secure code with `crypto.randomInt`, which is
 * unbiased (unlike `Math.random` or a naive modulo on random bytes).
 */
export function generateCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Normalize code input from a player. Returns an empty string when the input
 * cannot be a valid code, so callers never query with junk.
 */
export function normalizeCode(input: unknown): string {
  if (typeof input !== 'string') return '';
  if (input.length > MAX_CODE_INPUT_LENGTH) return '';
  const normalized = input.trim().toUpperCase().replace(/[\s-]/g, '');
  if (normalized.length === 0 || normalized.length > MAX_CODE_INPUT_LENGTH) return '';
  return normalized;
}

/** Codes are stored as SHA-256 hashes so a database leak does not reveal live codes. */
export function hashCode(normalizedCode: string): string {
  return createHash('sha256').update(`link-code:v1:${normalizedCode}`, 'utf8').digest('hex');
}
