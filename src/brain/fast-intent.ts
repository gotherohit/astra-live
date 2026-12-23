import { installedApps } from '../driver/installed-apps';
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
export function matchFastLocalIntent(rawGoal: string, activeWindow = ''): ToolCallRequest | null {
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
    const installed = /^(?:please\s+)?(?:open|launch|start|run)\b/i.test(lower) ? installedApps.exactName(target) : null;
    if (installed) return { callId, name: 'open_app', args: { app_name: installed } };
  }

  // 2. Quick monitor switch
  if (/^(?:switch|change|check|go to)\s+(?:the\s+)?(?:other|next|second)?\s*(?:screen|monitor)$/i.test(lower)) {
    return { callId, name: 'switch_monitor', args: {} };
  }

  // 3. Quick scroll of the active window
  const scroll =
    /^(?:please )?(?:scroll|page|go) (up|down)(?: (?:(a (?:little )?bit|a little|slightly|more|again|further)|(a lot|fast|much more)))?(?: please)?$/.exec(
      lower
    );
  if (scroll) {
    const ticks = scroll[3] ? 15 : /bit|little|slightly/.test(scroll[2] ?? '') ? 2 : 5;
    return { callId, name: 'scroll', args: { delta_y: scroll[1] === 'up' ? -ticks : ticks } };
  }

  // Browser navigation, only while a browser is the active window
  if (/(?:Google Chrome|Microsoft\W*Edge|Mozilla Firefox|Brave)$/i.test(activeWindow)) {
    const keys = /^(?:please )?go back(?: please)?$/.test(lower)
      ? ['alt', 'left']
      : /^(?:please )?go forward(?: please)?$/.test(lower)
        ? ['alt', 'right']
        : /^(?:please )?(?:refresh|reload)(?: (?:the|this) page)?(?: please)?$/.test(lower)
          ? ['f5']
          : /^(?:please )?(?:open )?(?:a )?new tab(?: please)?$/.test(lower)
            ? ['ctrl', 't']
            : null;
    if (keys) return { callId, name: 'press_hotkey', args: { keys, label: lower } };
  }

  // 4. Clear whiteboard / overlay
  if (/^(?:clear|hide|erase)\s+(?:the\s+)?(?:whiteboard|overlay|drawing|screen)$/i.test(lower)) {
    return { callId, name: 'draw_on_overlay', args: { action: 'clear' } };
  }

  return null;
}

const SEARCH_PAGES: Record<string, (q: string) => string> = {
  google: (q) => `https://www.google.com/search?q=${q}`,
  youtube: (q) => `https://www.youtube.com/results?search_query=${q}`,
  amazon: (q) => `https://www.amazon.in/s?k=${q}`,
  github: (q) => `https://github.com/search?q=${q}`
};
const PLACES = '(google chrome|chrome|microsoft edge|edge|browser|google|youtube|amazon|github)';
/** Words that ask for more than a page of results. */
const MORE_THAN_SEARCH =
  /\b(?:and|then|after|open|click|tell|summari[sz]e|compare|read|play|buy|book|order|download)\b/i;

/**
 * "Open YouTube and search for lofi": the results page has a known address, so no
 * model is needed. Only when the user names the site or browser; "search for lofi"
 * alone may mean the search box of the app in front.
 */
export function matchSiteSearch(rawGoal: string): ToolCallRequest | null {
  const text = normalizeVoiceCommand(rawGoal)
    .replace(/[.!?;…]+(?=\s|$)/g, '')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const lead = '^(?:(?:can|could|would) you )?(?:please )?';
  const forms: Array<[RegExp, number, number]> = [
    [new RegExp(`${lead}(?:open|launch|go to|switch to) (?:the )?${PLACES} (?:and|then|and then) (?:search|look) (?:for )?(.+)$`, 'i'), 1, 2],
    [new RegExp(`${lead}search ${PLACES} for (.+)$`, 'i'), 1, 2],
    [new RegExp(`${lead}search (?:for )?(.+) on (google|youtube|amazon|github)$`, 'i'), 2, 1]
  ];
  for (const [form, placeAt, queryAt] of forms) {
    const m = form.exec(text);
    if (!m) continue;
    const query = m[queryAt].replace(/ please$/i, '').trim();
    const place = m[placeAt].toLowerCase();
    // "search for lofi on YouTube" after "open Chrome and" names two places.
    if (!query || MORE_THAN_SEARCH.test(query) || / (?:on|in|at) (?:google|youtube|amazon|github)$/i.test(query)) {
      return null;
    }
    const page = SEARCH_PAGES[place] ?? SEARCH_PAGES.google;
    const browser = /chrome/.test(place) ? 'chrome' : /edge/.test(place) ? 'edge' : undefined;
    return {
      callId: `fast-${Date.now()}`,
      name: 'open_url',
      args: { url: page(encodeURIComponent(query)), ...(browser ? { browser } : {}) }
    };
  }
  return null;
}
