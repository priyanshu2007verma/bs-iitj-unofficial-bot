import crypto from 'node:crypto';

export const CIPHER_PREFIX = 'SB1:';
export const MAX_CIPHER_PLAINTEXT_LENGTH = 1000;
const TAG_LENGTH_BYTES = 8;

// Custom URL-safe 64-character cipher alphabet (permutation of base64url chars)
const BASE64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const CIPHER_ALPHABET = 'QWERTYUIOPASDFGHJKLZXCVBNMqwertyuiopasdfghjklzxcvbnm9876543210_-';

const ENCODE_MAP = new Map<string, string>();
const DECODE_MAP = new Map<string, string>();

for (let i = 0; i < BASE64URL_CHARS.length; i++) {
  const std = BASE64URL_CHARS[i]!;
  const custom = CIPHER_ALPHABET[i]!;
  ENCODE_MAP.set(std, custom);
  DECODE_MAP.set(custom, std);
}

function toCustomToken(buf: Buffer): string {
  const b64url = buf.toString('base64url');
  let out = '';
  for (let i = 0; i < b64url.length; i++) {
    const ch = b64url[i]!;
    out += ENCODE_MAP.get(ch) ?? ch;
  }
  return out;
}

function fromCustomToken(token: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Malformed cipher payload characters.');
  }
  let b64url = '';
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!;
    const mapped = DECODE_MAP.get(ch);
    if (!mapped) {
      throw new Error('Malformed cipher payload characters.');
    }
    b64url += mapped;
  }
  return Buffer.from(b64url, 'base64url');
}

function deriveKeys(secretSeed: string, optionalKey?: string): { encKey: Buffer; macKey: Buffer } {
  if (!secretSeed || secretSeed.trim().length === 0) {
    throw new Error('Cipher secret seed is required.');
  }
  const normalizedKey = optionalKey?.trim() ?? '';
  const encKey = crypto
    .createHmac('sha256', secretSeed)
    .update(`sb1:enc:${normalizedKey}`)
    .digest();
  const macKey = crypto
    .createHmac('sha256', secretSeed)
    .update(`sb1:mac:${normalizedKey}`)
    .digest();
  return { encKey, macKey };
}

function xorKeystream(data: Buffer, encKey: Buffer): Buffer {
  const result = Buffer.allocUnsafe(data.length);
  let offset = 0;
  let counter = 0;
  while (offset < data.length) {
    const counterBuf = Buffer.allocUnsafe(4);
    counterBuf.writeUInt32BE(counter, 0);
    const block = crypto.createHmac('sha256', encKey).update(counterBuf).digest();
    const take = Math.min(block.length, data.length - offset);
    for (let i = 0; i < take; i++) {
      result[offset + i] = data[offset + i]! ^ block[i]!;
    }
    offset += take;
    counter++;
  }
  return result;
}

/**
 * Strips @everyone and @here mentions from decoded output to prevent mass pings.
 */
export function sanitizeDecodedText(text: string): string {
  return text.replace(/@(everyone|here)\b/gi, '$1');
}

/**
 * Encodes plaintext into a deterministic, integrity-protected `SB1:...` cipher string.
 */
export function encodeCipher(
  plaintext: string,
  secretSeed: string,
  optionalKey?: string,
): string {
  if (!plaintext || plaintext.trim().length === 0) {
    throw new Error('Plaintext message cannot be empty.');
  }
  if (plaintext.length > MAX_CIPHER_PLAINTEXT_LENGTH) {
    throw new Error(
      `Plaintext exceeds maximum allowed length of ${MAX_CIPHER_PLAINTEXT_LENGTH} characters.`,
    );
  }

  const trimmedKey = optionalKey?.trim();
  const isKeyed = Boolean(trimmedKey && trimmedKey.length > 0);
  const { encKey, macKey } = deriveKeys(secretSeed, trimmedKey);

  const plainBytes = Buffer.from(plaintext, 'utf8');
  const cipherBytes = xorKeystream(plainBytes, encKey);
  const flagByte = Buffer.from([isKeyed ? 0x01 : 0x00]);

  const macInput = Buffer.concat([flagByte, cipherBytes]);
  const tag = crypto.createHmac('sha256', macKey).update(macInput).digest().subarray(0, TAG_LENGTH_BYTES);

  const rawPayload = Buffer.concat([flagByte, cipherBytes, tag]);
  return `${CIPHER_PREFIX}${toCustomToken(rawPayload)}`;
}

/**
 * Decodes and verifies an `SB1:...` cipher string.
 * Fails cleanly on tampered payloads, missing keys, or wrong keys.
 */
export function decodeCipher(
  payload: string,
  secretSeed: string,
  optionalKey?: string,
): string {
  const trimmed = payload.trim();
  if (!trimmed.startsWith(CIPHER_PREFIX)) {
    throw new Error(`Invalid cipher format. Expected payload starting with "${CIPHER_PREFIX}".`);
  }

  const token = trimmed.slice(CIPHER_PREFIX.length);
  if (token.length === 0) {
    throw new Error('Empty cipher payload.');
  }

  const raw = fromCustomToken(token);
  if (raw.length < 1 + TAG_LENGTH_BYTES + 1) {
    throw new Error('Truncated or corrupted cipher payload.');
  }

  const flagByte = raw[0]!;
  if (flagByte !== 0x00 && flagByte !== 0x01) {
    throw new Error('Corrupted cipher header.');
  }

  const isKeyedPayload = flagByte === 0x01;
  const trimmedKey = optionalKey?.trim();
  const hasProvidedKey = Boolean(trimmedKey && trimmedKey.length > 0);

  if (isKeyedPayload && !hasProvidedKey) {
    throw new Error('This cipher message is key-protected. Please provide the secret key.');
  }

  const cipherBytes = raw.subarray(1, raw.length - TAG_LENGTH_BYTES);
  const providedTag = raw.subarray(raw.length - TAG_LENGTH_BYTES);

  const { encKey, macKey } = deriveKeys(secretSeed, trimmedKey);
  const expectedTag = crypto
    .createHmac('sha256', macKey)
    .update(raw.subarray(0, raw.length - TAG_LENGTH_BYTES))
    .digest()
    .subarray(0, TAG_LENGTH_BYTES);

  if (!crypto.timingSafeEqual(providedTag, expectedTag)) {
    throw new Error('Invalid key or tampered cipher payload.');
  }

  const plainBytes = xorKeystream(cipherBytes, encKey);
  const decoded = plainBytes.toString('utf8');
  return sanitizeDecodedText(decoded);
}

/**
 * Extracts the first `SB1:...` payload from embed text or message content.
 */
export function extractCipherPayload(text: string): string | null {
  const match = text.match(/SB1:[A-Za-z0-9_-]+/);
  return match ? match[0] : null;
}
