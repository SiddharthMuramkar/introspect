export const MAX_USER_MESSAGE_CHARS = 24_000;
export const MAX_USER_MESSAGE_UTF8_BYTES = 24_000;
export const MAX_USER_MESSAGE_JSON_BYTES = 26_000;

export const TUTOR_MESSAGE_TOO_LONG_MESSAGE =
  'That message is too long. Shorten it to about 20,000 characters, then try again.';

const utf8Encoder = new TextEncoder();

export function measureUserMessageLengths(text: string): {
  chars: number;
  utf8Bytes: number;
  jsonBytes: number;
} {
  const chars = text.length;
  const utf8Bytes = utf8Encoder.encode(text).byteLength;
  const jsonBytes = utf8Encoder.encode(JSON.stringify(text)).byteLength;
  return { chars, utf8Bytes, jsonBytes };
}

/**
 * Matches the exact server-side message limits in `POST /api/tutor`:
 * 24,000 characters, 24,000 UTF-8 bytes, and 26,000 JSON-encoded bytes.
 * 24,000 plain ASCII letters fit; 24,001 do not; 20,000 letters with ordinary line breaks fit.
 */
export function isUserMessageWithinLimit(text: string): boolean {
  if (text.length > MAX_USER_MESSAGE_CHARS) return false;
  const { utf8Bytes, jsonBytes } = measureUserMessageLengths(text);
  return utf8Bytes <= MAX_USER_MESSAGE_UTF8_BYTES && jsonBytes <= MAX_USER_MESSAGE_JSON_BYTES;
}
