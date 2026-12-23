import { matchFastLocalIntent } from './fast-intent';
import type { ToolCallRequest } from './types';

const OPENING =
  /^(?:(?:hey|ok|okay)\s+)?(?:astra\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?((?:open|launch|start|switch to|go to)\b)/i;
const CONNECTOR = /\s*(?:,\s*(?:and|then)?|\s(?:and|then))(?=[\s.…]|$)\s*/i;
/** "open Chrome, no, Edge": the speaker is changing their mind. */
const SECOND_THOUGHT = /^(?:no|not|actually|wait|sorry|or|i mean)\b/i;
/** A site plus a search is opened at the results right away; see matchSiteSearch. */
const SEARCH = /^(?:search|look|find)\b/i;
const NOT_EARLY = new Set(['cmd', 'powershell', 'terminal']);

function split(partial: string): { first: string; rest: string; joined: boolean } | null {
  const text = partial.replace(/\s+/g, ' ').trim();
  const start = OPENING.exec(text);
  if (!start) return null;
  const body = text.slice(start[0].length - start[1].length);
  const link = CONNECTOR.exec(body);
  if (!link) return { first: body, rest: '', joined: false };
  return {
    first: body.slice(0, link.index),
    rest: body.slice(link.index + link[0].length).replace(/^[\s.…]+/, ''),
    joined: true
  };
}

/**
 * The part of an unfinished sentence that is already certain and harmless:
 * "open Chrome and …" can open Chrome while the user is still talking.
 * Only opens or focuses a known app or site; it never clicks, types or sends.
 */
export function findEarlyAction(partial: string): ToolCallRequest | null {
  const parts = split(partial);
  if (!parts?.joined || SECOND_THOUGHT.test(parts.rest)) return null;
  const call = matchFastLocalIntent(parts.first);
  if (call?.name === 'open_app') {
    // After a bare comma the next word may still take it back.
    if (!parts.rest && /,\s*[.…]*$/.test(partial.trim())) return null;
    return NOT_EARLY.has(String(call.args.app_name)) ? null : call;
  }
  if (call?.name === 'open_url' && parts.rest && !SEARCH.test(parts.rest)) return call;
  return null;
}

/** False once more words cannot make an early action possible. */
export function mayStillStartEarly(partial: string): boolean {
  if (findEarlyAction(partial)) return false;
  const words = partial.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 2) return true;
  const parts = split(partial);
  if (!parts) return false;
  return !parts.joined ? words.length <= 8 : !parts.rest;
}
