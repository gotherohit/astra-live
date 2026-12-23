export type Completeness = 'complete' | 'unfinished' | 'unknown';

const STANDALONE =
  /^(?:stop|cancel|abort|pause|never\s*mind|yes|yeah|yep|no|nope|ok|okay|approve|deny|confirm|go ahead)$/;

/** Words a finished request rarely ends with. */
const DANGLING = new Set(
  ('and then or but to for the a an of with from into at by my your his her their our this these ' +
    'those is are was if when because so called named about between than as in on um uh er hmm')
    .split(' ')
);

/** "log in", "turn on", "what is this": these do finish on such a word. */
const FINISHED_ENDING =
  /\b(?:(?:log|sign|zoom|check|fill|type|move|scroll|come|plug)(?: \w+)? in|(?:turn|switch|carry|move|log|sign|go|click|tap|try|hold)(?: \w+){0,2} on|(?:what|who|where|how|which)\b.* (?:is|are|was)|(?:close|open|click|delete|read|explain|about|like|is|do|with) (?:this|these|those))$/;

/** A bare verb is the start of a request. */
const BARE_VERB =
  /^(?:please )?(?:open|search|find|click|type|write|go|show|play|book|launch|start|switch|select|look)$/;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Judges whether the words so far are a whole request.
 * `isLocalCommand` recognises commands that Astra Live can run without a model.
 */
export function judgeTurn(
  text: string,
  isLocalCommand: (text: string) => boolean = () => false
): Completeness {
  const norm = normalize(text);
  if (!norm) return 'unknown';
  if (STANDALONE.test(norm)) return 'complete';
  if (BARE_VERB.test(norm)) return 'unfinished';
  if (/(?:,|…|\.\.\.|-)\s*$/.test(text)) return 'unfinished';
  if (isLocalCommand(text)) return 'complete';
  const last = norm.split(' ').pop() ?? '';
  if (DANGLING.has(last) && !FINISHED_ENDING.test(norm)) return 'unfinished';
  return 'unknown';
}
