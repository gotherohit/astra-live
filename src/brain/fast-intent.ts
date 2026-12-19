import type { ToolCallRequest } from './types';

/**
 * Fixes common lightweight Whisper phonetic typos on desktop app & site names
 * with zero latency penalty.
 */
export function normalizeVoiceCommand(raw: string): string {
  let s = raw.trim();
  const replacements: Array<[RegExp, string]> = [
    [/\b(open|launch|start|switch to|focus)\s+(comb|crone|crown|crome|krome|room)\b/gi, '$1 chrome'],
    [/\bmake\s+my\s+tree\b/gi, 'MakeMyTrip'],
    [/\bmake\s+my\s+trip\b/gi, 'MakeMyTrip'],
    [/\bgo\s+ibibo\b/gi, 'Goibibo'],
    [/\bno\s+pad\b/gi, 'notepad'],
    [/\bnote\s+pad\b/gi, 'notepad'],
    [/\bms\s+paint\b/gi, 'paint'],
    [/\bvs\s+code\b/gi, 'vscode'],
    [/\bcode\s+x\b/gi, 'codex'],
    [/\bcorg\b/gi, 'Coorg']
  ];
  for (const [pattern, replacement] of replacements) {
    s = s.replace(pattern, replacement);
  }
  return s;
}

const KNOWN_APPS: Record<string, string> = {
  chrome: 'chrome',
  'google chrome': 'chrome',
  browser: 'chrome',
  edge: 'edge',
  'microsoft edge': 'edge',
  notepad: 'notepad',
  paint: 'paint',
  mspaint: 'paint',
  calculator: 'calculator',
  calc: 'calculator',
  explorer: 'explorer',
  'file explorer': 'explorer',
  files: 'explorer',
  vscode: 'vscode',
  'visual studio code': 'vscode',
  spotify: 'spotify',
  terminal: 'terminal',
  powershell: 'powershell',
  cmd: 'cmd',
  settings: 'settings',
  outlook: 'outlook'
};

const KNOWN_SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com',
  gmail: 'https://mail.google.com',
  google: 'https://www.google.com',
  makemytrip: 'https://www.makemytrip.com',
  goibibo: 'https://www.goibibo.com',
  github: 'https://github.com',
  chatgpt: 'https://chatgpt.com',
  whatsapp: 'https://web.whatsapp.com',
  linkedin: 'https://www.linkedin.com',
  amazon: 'https://www.amazon.in'
};

/**
 * Matches unambiguous single-step desktop commands for instant (<30ms) local execution
 * without waiting for a cloud Vision LLM round-trip.
 * Any multi-step goal (containing "and", "then", "search", etc.) returns null so the
 * full Vision Brain handles it.
 */
export function matchFastLocalIntent(rawGoal: string): ToolCallRequest | null {
  const cleaned = normalizeVoiceCommand(rawGoal)
    .replace(/[,]+/g, ' ')
    .replace(/[.!?;]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  // Never intercept multi-step goals (let the full Vision Brain plan them)
  if (/\b(and|then|search|find|book|click|type|check|draw|explain|write)\b/i.test(lower)) {
    return null;
  }

  const callId = `fast-${Date.now()}`;

  // 1. Open / launch / switch to a known desktop app or website
  const openMatch =
    /^(?:please\s+)?(?:open|launch|start|run|switch to|go to|show|focus)\s+(?:the\s+)?(.+)$/i.exec(
      lower
    );
  if (openMatch) {
    const target = openMatch[1].replace(/\s+(?:app|application|window|browser)$/i, '').trim();
    if (KNOWN_APPS[target]) {
      return { callId, name: 'open_app', args: { app_name: KNOWN_APPS[target] } };
    }
    if (KNOWN_SITES[target]) {
      return { callId, name: 'open_url', args: { url: KNOWN_SITES[target] } };
    }
    if (/^[a-z0-9-]+\.(com|in|org|net|io|ai|dev)$/i.test(target)) {
      return { callId, name: 'open_url', args: { url: `https://${target}` } };
    }
  }

  // 2. Quick monitor switch
  if (/^(?:switch|change|check|go to)\s+(?:the\s+)?(?:other|next|second)?\s*(?:screen|monitor)$/i.test(lower)) {
    return { callId, name: 'switch_monitor', args: {} };
  }

  // 3. Quick scroll
  if (/^(?:please\s+)?scroll\s+down$/i.test(lower)) {
    return { callId, name: 'scroll', args: { x: 500, y: 500, delta_y: 5 } };
  }
  if (/^(?:please\s+)?scroll\s+up$/i.test(lower)) {
    return { callId, name: 'scroll', args: { x: 500, y: 500, delta_y: -5 } };
  }

  // 4. Clear whiteboard / overlay
  if (/^(?:clear|hide|erase)\s+(?:the\s+)?(?:whiteboard|overlay|drawing|screen)$/i.test(lower)) {
    return { callId, name: 'draw_on_overlay', args: { action: 'clear' } };
  }

  return null;
}
