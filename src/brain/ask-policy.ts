import type { AskMode } from '../shared/types';

/** What an action could do that the user may want to be asked about. */
export type RiskKind = 'money' | 'secret' | 'system' | 'send' | 'delete' | 'close' | 'smallEdit' | 'other';

export interface Risk {
  kind: RiskKind;
  /** Takes back only what Astra Live has just typed itself. */
  ownTyping?: boolean;
}

/** No setting, voice command or button switches these off. */
const ALWAYS_ASK: ReadonlySet<RiskKind> = new Set(['money', 'secret', 'system']);
/** One yes may cover the rest of the task. Every message is different, so sending is not here. */
const ONE_YES_IS_ENOUGH: ReadonlySet<RiskKind> = new Set(['delete', 'close', 'smallEdit', 'other']);

/** An order to send, not just a mention: "read the post" or "type some text" does not count. */
const SEND_WORDS = /(?:^|[,.;:]\s*|\b(?:and|then|please|also|now|to|you)\s+)(?:send|post|publish|submit|reply|tweet|share|forward)\b(?!\s+(?:price|office|code|market))|^(?:please\s+)?(?:e-?mail|message|text)\s+\w/i;
const NOT_SEND = /\b(don'?t|do not|never|without|not|no|before)\b[^.,;]*\b(send|sending|post|posting|publish|publishing|submit|submitting|reply|replying|tweet|share|sharing|forward)\b|\bdraft\b/i;

/**
 * Decides when to show the approval card. It only ever hears the user's own words
 * and clicks: nothing on the screen and nothing a model writes can reach it.
 */
export class AskPolicy {
  private setting: AskMode = 'balanced';
  /** Said by the user, for one task. */
  private taskMode: AskMode | null = null;
  /** Said on its own, so it is meant for the task that comes next. */
  private forNext = false;
  private words: string[] = [];
  private readonly allowed = new Set<RiskKind>();
  private epoch = 0;

  setSetting(mode: AskMode): void {
    this.setting = mode;
  }

  mode(): AskMode {
    return this.taskMode ?? this.setting;
  }

  /** The task in progress; pass it to `endTask`, so a late end cannot touch a newer task. */
  currentTask(): number {
    return this.epoch;
  }

  /**
   * Everything the user says or types goes through here. Returns the mode when it
   * asked for one; `whole` means there was nothing else in it.
   */
  hear(text: string, taskRunning: boolean): { mode: AskMode; whole: boolean } | null {
    const command = parseAskCommand(text);
    if (!taskRunning) {
      this.epoch++;
      this.words = [];
      this.allowed.clear();
      if (!this.forNext) this.taskMode = null;
      this.forNext = command?.whole === true;
    }
    if (command) {
      this.taskMode = command.mode;
      if (command.mode === 'careful') this.allowed.clear();
    }
    if (!command?.whole) this.words.push(text);
    return command;
  }

  endTask(task: number): void {
    if (task !== this.epoch || this.forNext) return;
    this.taskMode = null;
    this.words = [];
    this.allowed.clear();
  }

  mustAsk(risk: Risk): boolean {
    if (ALWAYS_ASK.has(risk.kind)) return true;
    if (this.allowed.has(risk.kind)) return false;
    const mode = this.mode();
    if (risk.kind === 'smallEdit') return mode === 'careful' && !risk.ownTyping;
    if (risk.kind === 'send') return mode !== 'handsfree' || !this.userAskedToSend();
    return true;
  }

  canAllowForTask(kind: RiskKind): boolean {
    return ONE_YES_IS_ENOUGH.has(kind);
  }

  approved(kind: RiskKind, forTask: boolean): void {
    if (!this.canAllowForTask(kind)) return;
    if (forTask || this.mode() === 'handsfree') this.allowed.add(kind);
  }

  private userAskedToSend(): boolean {
    return this.words.some((w) => SEND_WORDS.test(w)) && !this.words.some((w) => NOT_SEND.test(w));
  }
}

const LEAD = String.raw`(?:(?:ok(?:ay)?|hey|please|now|astra(?: live)?)[\s,]+)*`;
const TAIL = String.raw`(?:[\s,]+(?:mode|please|now|here|this time|(?:for|with|on) (?:this|the next|that)(?: (?:task|one))?))*`;
const SWITCH = String.raw`(?:(?:go|be|use|switch to|turn on|work|do (?:it|this))\s+)?`;
const COMMANDS: Array<[AskMode, string]> = [
  ['careful', String.raw`${SWITCH}(?:careful|extra careful)|ask me (?:before|about) every\s?thing|ask me every time`],
  ['balanced', String.raw`${SWITCH}balanced`],
  ['handsfree', String.raw`${SWITCH}hands[\s-]?free|don'?t ask me(?: (?:again|anything|every time))?`]
];
/** The words after these are what to write or look for, not an order to Astra Live. */
const DICTATION = /\b(type|write|say|says|saying|message|reply|tell|text|search|find|look up|play|call|named|called|title)\b/i;

/** "Go hands-free", or that at the start or end of a request. */
export function parseAskCommand(raw: string): { mode: AskMode; whole: boolean } | null {
  const text = raw.trim().replace(/’/g, "'").replace(/[.!?\s]+$/, '');
  for (const [mode, words] of COMMANDS) {
    const phrase = `${LEAD}(?:${words})${TAIL}`;
    if (new RegExp(`^${phrase}$`, 'i').test(text)) return { mode, whole: true };
    if (new RegExp(`^${phrase}(?:\\s*[,:;.]\\s*|\\s+and\\s+)`, 'i').test(text)) return { mode, whole: false };
    const end = new RegExp(`(?:[,;.]\\s*|\\s+(?:and|but)\\s+)${phrase}$`, 'i').exec(text);
    if (end && !DICTATION.test(text.slice(0, end.index))) return { mode, whole: false };
  }
  return null;
}
