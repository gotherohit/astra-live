/**
 * Filters common Whisper silence/background-noise hallucinations so empty
 * microphone chunks never trigger spurious assistant actions.
 */
const HALLUCINATION_EXACT = new Set([
  'thank you',
  'thank you.',
  'thanks for watching',
  'thanks for watching.',
  'thanks for watching!',
  'thank you for watching',
  'thank you for watching.',
  'thank you for watching!',
  'please subscribe',
  'like and subscribe',
  'you',
  'you.',
  'bye',
  'bye.',
  'goodbye',
  'goodbye.',
  'uh',
  'um',
  'hmm',
  'silence',
  'music',
  'applause'
]);

const HALLUCINATION_PATTERNS: RegExp[] = [
  /^[\s.,!?;:…\-–—]+$/,
  /^\[[^\]]+\]$/, // e.g. [Music], [Silence], [Blank_Audio]
  /^\([^)]+\)$/, // e.g. (silence), (music)
  /^subtitles by\b/i,
  /^amara\.org\b/i,
  /^transcribed by\b/i,
  /^copyright\b/i,
  /^mbc\s*뉴스/i
];

export function isWhisperHallucination(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return true;

  const normalized = trimmed.toLowerCase().replace(/\s+/g, ' ');
  if (HALLUCINATION_EXACT.has(normalized)) {
    return true;
  }

  for (const pattern of HALLUCINATION_PATTERNS) {
    if (pattern.test(trimmed)) {
      return true;
    }
  }

  // Repeated single token hallucinations like "you you you you"
  const words = normalized.replace(/[.,!?]/g, '').split(' ').filter(Boolean);
  if (words.length >= 4 && new Set(words).size === 1) {
    return true;
  }

  return false;
}

export function cleanWhisperTranscript(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (isWhisperHallucination(trimmed)) {
    return null;
  }
  return trimmed;
}
