/**
 * Redacts API keys and bearer tokens from error messages before showing them
 * in overlay captions, status bars, or session transcripts.
 */
export function scrubSecrets(text: string): string {
  return text
    .replace(/key=[^&\s"']+/gi, 'key=[REDACTED]')
    .replace(/\bBearer\s+[0-9A-Za-z._-]{16,}\b/gi, 'Bearer [REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/\bsk-(?:proj-|live-|test-)?[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
}
