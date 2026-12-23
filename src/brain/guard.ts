import { computeBitmapDiff, diffAround } from '../capture/diff';
import type { RiskKind } from './ask-policy';
import type { Place } from './place';
import type { ToolCallRequest } from './types';

export interface GuardAssessment {
  /** False for what nobody needs to be asked about in any mode. */
  needsReview: boolean;
  kind: RiskKind | null;
  reason: string;
  severity: 'low' | 'medium' | 'high';
}

export interface TargetShiftCheck {
  shifted: boolean;
  diffScore: number;
}

export interface RetryLoopCheck {
  retryLoopDetected: boolean;
  consecutiveNoOps: number;
}

const SENSITIVE_PATTERNS: Array<{ kind: RiskKind; pattern: RegExp; reason: string; severity: 'medium' | 'high' }> = [
  {
    kind: 'money',
    pattern: /\b(pay|payment|checkout|purchase|buy now|place order|confirm order|transfer|wire|billing|credit card)\b/i,
    reason: 'Financial or purchase action',
    severity: 'high'
  },
  {
    kind: 'delete',
    pattern: /\b(delete|remove|erase|trash|format|uninstall|wipe|destroy|drop table|rm -rf)\b/i,
    reason: 'Destructive or delete action',
    severity: 'high'
  },
  {
    kind: 'send',
    pattern: /\b(send|publish|post|submit|tweet|reply all|broadcast|share publicly)\b/i,
    reason: 'External send or publish action',
    severity: 'medium'
  },
  {
    kind: 'secret',
    pattern: /\b(password|passcode|otp|2fa|secret|api[_ -]?key|token|ssn|cvv)\b/i,
    reason: 'Sensitive credential or secret entry',
    severity: 'high'
  },
  {
    kind: 'system',
    pattern: /\b(admin|administrator|uac|powershell|cmd\.exe|registry|regedit|shutdown|restart|reboot)\b/i,
    reason: 'Privileged system or shell action',
    severity: 'high'
  }
];

/** Most serious first: a "Pay and send" button is about the money. */
const SEVEREST: RiskKind[] = ['money', 'secret', 'system', 'send', 'delete'];

const SENSITIVE_HOTKEYS = new Map<string, RiskKind>([
  ['alt+f4', 'close'],
  ['ctrl+w', 'close'],
  ['ctrl+shift+delete', 'delete'],
  ['win+r', 'system'],
  ['alt+ctrl+delete', 'system']
]);
const KEY_NAMES: Record<string, string> = {
  control: 'ctrl', del: 'delete', bksp: 'backspace', back: 'backspace', windows: 'win', meta: 'win', cmd: 'win'
};
const asText = (v: unknown): string => (typeof v === 'string' ? v : '');
const MODIFIERS = new Set(['alt', 'ctrl', 'shift', 'win']);

function keysOf(call: ToolCallRequest): string[] {
  if (call.name !== 'press_hotkey' || !Array.isArray(call.args.keys)) return [];
  return call.args.keys
    .flatMap((k) => String(k).toLowerCase().split('+'))
    .map((k) => KEY_NAMES[k.trim()] ?? k.trim())
    .filter(Boolean);
}

/** Delete or Backspace, alone or with Ctrl or Shift. */
export function pressesDelete(call: ToolCallRequest): boolean {
  return keysOf(call).some((k) => k === 'delete' || k === 'backspace');
}

/** Places where a deletion is a small edit that Ctrl+Z brings back. */
const UNDOABLE: ReadonlySet<Place> = new Set(['text', 'cell', 'canvas']);

export interface SafetyGuardOptions {
  /** Diff threshold above which we consider the target screen shifted before clicking. Default 0.06. */
  targetShiftThreshold?: number;
  /** Consecutive unchanged actions on the same target before halting blind retries. Default 3. */
  maxConsecutiveNoOps?: number;
}

export class SafetyGuard {
  private readonly targetShiftThreshold: number;
  private readonly maxConsecutiveNoOps: number;
  private lastSignature: string | null = null;
  private consecutiveNoOps = 0;

  constructor(options: SafetyGuardOptions = {}) {
    this.targetShiftThreshold = options.targetShiftThreshold ?? 0.06;
    this.maxConsecutiveNoOps = options.maxConsecutiveNoOps ?? 3;
  }

  /**
   * What the action could do. `controlName` is what the screen calls the target,
   * whatever the model calls it, and `place` is where keys would land.
   */
  assessAction(call: ToolCallRequest, controlName = '', place: Place = 'unknown'): GuardAssessment {
    const { args } = call;
    const flagged = args.needs_review === true;
    const ownReason = asText(args.reason).trim();
    const risk = (kind: RiskKind, reason: string, severity: GuardAssessment['severity']): GuardAssessment => ({
      needsReview: true,
      kind,
      reason: flagged && ownReason ? ownReason : reason,
      severity
    });

    if (call.name === 'type_text' && place === 'password') {
      return risk('secret', 'Typing into a password field', 'high');
    }
    const keys = keysOf(call);
    const combo = [...keys].sort((a, b) => Number(MODIFIERS.has(b)) - Number(MODIFIERS.has(a)) || a.localeCompare(b));
    const known = SENSITIVE_HOTKEYS.get(combo.join('+'));
    if (known) return risk(known, `Shortcut ${combo.join('+')}`, 'high');

    // Words in a letter or a cell are only words. In a terminal, or with Enter, they do something.
    const onlyWriting = call.name === 'type_text' && args.submit !== true && (place === 'text' || place === 'cell');
    const words = [args.label, args.reason, onlyWriting ? '' : args.text, controlName].map(asText).join(' ');
    const found = SENSITIVE_PATTERNS.filter((rule) => rule.pattern.test(words)).sort(
      (a, b) => SEVEREST.indexOf(a.kind) - SEVEREST.indexOf(b.kind)
    )[0];
    if (found && found.kind !== 'delete') return risk(found.kind, found.reason, found.severity);

    const onKeys = call.name === 'press_hotkey' || call.name === 'type_text';
    if (found || pressesDelete(call)) {
      if (place === 'terminal' && call.name === 'type_text') {
        return risk('system', 'Deletes something from a command line', 'high');
      }
      // Enter confirms something, even when the focus is in a text box.
      const confirms = args.submit === true || keys.includes('enter');
      const letters = place === 'text' || place === 'cell' || (place === 'terminal' && pressesDelete(call));
      if (onKeys && !confirms && (letters || (UNDOABLE.has(place) && !flagged))) {
        return risk('smallEdit', 'Deletes something that Ctrl+Z can bring back', 'low');
      }
      return risk('delete', 'Ctrl+Z may not bring this back', 'high');
    }
    if (flagged) return risk('other', 'The AI marked this as sensitive', 'medium');
    return { needsReview: false, kind: null, reason: '', severity: 'low' };
  }

  /**
   * Verifies that the screen did not drastically change between the frame
   * the model reasoned over and the instant before we click.
   */
  checkTargetShifted(
    referenceBitmap: Uint8Array | null,
    currentBitmap: Uint8Array
  ): TargetShiftCheck {
    if (!referenceBitmap || referenceBitmap.length !== currentBitmap.length) {
      return { shifted: false, diffScore: 0 };
    }
    const diffScore = computeBitmapDiff(referenceBitmap, currentBitmap);
    return {
      shifted: diffScore >= this.targetShiftThreshold,
      diffScore
    };
  }

  /**
   * Compares only the surroundings of the target. A video or a clock elsewhere
   * is no reason to refuse, and a small menu over the target is.
   */
  checkPointChanged(
    seen: Uint8Array,
    now: Uint8Array,
    width: number,
    point: { x: number; y: number }
  ): boolean {
    return diffAround(seen, now, width, point) >= this.targetShiftThreshold;
  }

  /**
   * Tracks consecutive no-op actions on the same target to prevent blind retry loops.
   */
  recordActionOutcome(signature: string, screenChanged: boolean): RetryLoopCheck {
    if (screenChanged) {
      this.lastSignature = null;
      this.consecutiveNoOps = 0;
      return { retryLoopDetected: false, consecutiveNoOps: 0 };
    }

    if (this.lastSignature === signature) {
      this.consecutiveNoOps += 1;
    } else {
      this.lastSignature = signature;
      this.consecutiveNoOps = 1;
    }

    return {
      retryLoopDetected: this.consecutiveNoOps >= this.maxConsecutiveNoOps,
      consecutiveNoOps: this.consecutiveNoOps
    };
  }

  resetLoopTracker(): void {
    this.lastSignature = null;
    this.consecutiveNoOps = 0;
  }
}
