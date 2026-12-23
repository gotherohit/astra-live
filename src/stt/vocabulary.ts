const COMMON = [
  'Chrome', 'Edge', 'Notepad', 'VS Code', 'Spotify', 'YouTube', 'Gmail', 'GitHub', 'ChatGPT',
  'WhatsApp', 'LinkedIn', 'MakeMyTrip', 'Goibibo'
];
const MAX_CHARS = 400;

/**
 * Names the recogniser should expect. Window titles can hold private text:
 * pass them only when recognition runs on this computer.
 */
export function buildVocabulary(windowTitles: string[] = []): string {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const name = raw.replace(/[^\p{L}\p{N}'&+.\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (name.length < 3 || name.length > 40 || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    names.push(name);
  };
  for (const title of windowTitles) title.split(/\s[-–—|]\s/).slice(0, 3).forEach(add);
  COMMON.forEach(add);
  let out = 'Voice commands for a Windows PC:';
  for (const name of names) {
    if (out.length + name.length + 2 > MAX_CHARS) break;
    out += ` ${name},`;
  }
  return out.replace(/,$/, '.');
}

/** Whisper sometimes repeats its hint back when it hears only noise. */
export function isVocabularyEcho(text: string, vocabulary: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const t = norm(text);
  return t.split(' ').length >= 4 && norm(vocabulary).includes(t);
}
