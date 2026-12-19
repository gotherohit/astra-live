import { computeBitmapDiff } from '../capture/diff';
import type { ToolCallRequest } from './types';

export interface GuardAssessment {
  needsReview: boolean;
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

const SENSITIVE_PATTERNS: Array<{ pattern: RegExp; reason: string; severity: 'medium' | 'high' }> = [
  {
    pattern: /\b(pay|payment|checkout|purchase|buy now|place order|confirm order|transfer|wire|billing|credit card)\b/i,
    reason: 'Financial or purchase action',
    severity: 'high'
  },
  {
    pattern: /\b(delete|remove|erase|trash|format|uninstall|wipe|destroy|drop table|rm -rf)\b/i,
    reason: 'Destructive or delete action',
    severity: 'high'
  },
  {
    pattern: /\b(send|publish|post|submit|tweet|reply all|broadcast|share publicly)\b/i,
    reason: 'External send or publish action',
    severity: 'medium'
  },
  {
    pattern: /\b(password|passcode|otp|2fa|secret|api[_ -]?key|token|ssn|cvv)\b/i,
    reason: 'Sensitive credential or secret entry',
    severity: 'high'
  },
  {
    pattern: /\b(admin|administrator|uac|powershell|cmd\.exe|registry|regedit|shutdown|restart|reboot)\b/i,
    reason: 'Privileged system or shell action',
    severity: 'high'
  }
];

const SENSITIVE_HOTKEYS = new Set([
  'alt+f4',
  'ctrl+w',
  'ctrl+shift+delete',
  'win+r',
  'ctrl+alt+delete'
]);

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

  assessAction(call: ToolCallRequest): GuardAssessment {
    const args = call.args;

    if (args.needs_review === true) {
      const modelReason =
        typeof args.reason === 'string' && args.reason.trim()
          ? args.reason.trim()
          : 'Action flagged for human review';
      return {
        needsReview: true,
        reason: modelReason,
        severity: 'medium'
      };
    }

    if (call.name === 'press_hotkey' && Array.isArray(args.keys)) {
      const normalized = args.keys
        .map((k) => String(k).trim().toLowerCase())
        .join('+');
      if (SENSITIVE_HOTKEYS.has(normalized)) {
        return {
          needsReview: true,
          reason: `Sensitive system hotkey (${normalized})`,
          severity: 'high'
        };
      }
    }

    // Inspect label, reason, and typed text for sensitive operations
    const haystackParts: string[] = [];
    if (typeof args.label === 'string') haystackParts.push(args.label);
    if (typeof args.reason === 'string') haystackParts.push(args.reason);
    if (typeof args.text === 'string') haystackParts.push(args.text);
    const haystack = haystackParts.join(' ');

    if (haystack.trim().length > 0) {
      for (const rule of SENSITIVE_PATTERNS) {
        if (rule.pattern.test(haystack)) {
          return {
            needsReview: true,
            reason: rule.reason,
            severity: rule.severity
          };
        }
      }
    }

    return {
      needsReview: false,
      reason: '',
      severity: 'low'
    };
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
