import { describe, expect, it } from 'vitest';
import { SafetyGuard } from '../src/brain/guard';

describe('SafetyGuard', () => {
  it('allows benign clicks without human review', () => {
    const guard = new SafetyGuard();
    const res = guard.assessAction({
      callId: '1',
      name: 'click',
      args: { x: 400, y: 300, label: 'Search bar' }
    });
    expect(res.needsReview).toBe(false);
  });

  it('requires review when model sets needs_review=true', () => {
    const guard = new SafetyGuard();
    const res = guard.assessAction({
      callId: '2',
      name: 'click',
      args: { x: 500, y: 500, label: 'Confirm', needs_review: true, reason: 'Final confirmation' }
    });
    expect(res.needsReview).toBe(true);
    expect(res.reason).toBe('Final confirmation');
  });

  it('requires review for sensitive financial, delete, send, and hotkey actions', () => {
    const guard = new SafetyGuard();

    expect(
      guard.assessAction({
        callId: '3',
        name: 'click',
        args: { x: 500, y: 500, label: 'Place Order button' }
      }).needsReview
    ).toBe(true);

    expect(
      guard.assessAction({
        callId: '4',
        name: 'click',
        args: { x: 500, y: 500, label: 'Delete repository' }
      }).needsReview
    ).toBe(true);

    expect(
      guard.assessAction({
        callId: '5',
        name: 'click',
        args: { x: 500, y: 500, label: 'Send email' }
      }).needsReview
    ).toBe(true);

    expect(
      guard.assessAction({
        callId: '6',
        name: 'press_hotkey',
        args: { keys: ['Alt', 'F4'] }
      }).needsReview
    ).toBe(true);
  });

  it('detects when screen target shifted before clicking', () => {
    const guard = new SafetyGuard({ targetShiftThreshold: 0.05 });
    const ref = new Uint8Array(400).fill(30);
    const same = new Uint8Array(400).fill(30);
    const shifted = new Uint8Array(400).fill(210);

    expect(guard.checkTargetShifted(ref, same).shifted).toBe(false);
    expect(guard.checkTargetShifted(ref, shifted).shifted).toBe(true);
  });

  it('detects blind retry loops after 3 consecutive unchanged actions', () => {
    const guard = new SafetyGuard({ maxConsecutiveNoOps: 3 });

    expect(guard.recordActionOutcome('click:10:20', false)).toEqual({
      retryLoopDetected: false,
      consecutiveNoOps: 1
    });
    expect(guard.recordActionOutcome('click:10:20', false)).toEqual({
      retryLoopDetected: false,
      consecutiveNoOps: 2
    });
    expect(guard.recordActionOutcome('click:10:20', false)).toEqual({
      retryLoopDetected: true,
      consecutiveNoOps: 3
    });

    // Screen change resets counter
    expect(guard.recordActionOutcome('click:10:20', true)).toEqual({
      retryLoopDetected: false,
      consecutiveNoOps: 0
    });
  });
});
