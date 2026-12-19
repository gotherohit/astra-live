import { describe, expect, it, vi } from 'vitest';
import { TakeoverMonitor } from '../src/driver/takeover';

describe('TakeoverMonitor', () => {
  it('triggers immediate takeover when Escape is pressed', () => {
    let esc = false;
    const monitor = new TakeoverMonitor({
      getCursorPos: () => ({ x: 100, y: 100 }),
      isEscapePressed: () => esc,
      getLastProgrammaticPos: () => ({ x: 100, y: 100 }),
      getLastProgrammaticActionAt: () => 0,
      now: () => 1000
    });

    const onTakeover = vi.fn();
    monitor.arm(onTakeover);
    expect(monitor.checkOnce()).toBeNull();

    esc = true;
    expect(monitor.checkOnce()).toBe('escape');
    expect(onTakeover).toHaveBeenCalledWith('escape');
    expect(monitor.isArmed()).toBe(false);
  });

  it('triggers takeover when user moves mouse past threshold after grace window', () => {
    let cursor = { x: 500, y: 500 };
    let nowMs = 100;
    const monitor = new TakeoverMonitor(
      {
        getCursorPos: () => cursor,
        isEscapePressed: () => false,
        getLastProgrammaticPos: () => ({ x: 500, y: 500 }),
        getLastProgrammaticActionAt: () => 50,
        now: () => nowMs
      },
      { mouseThresholdPx: 28, graceWindowMs: 120 }
    );

    const onTakeover = vi.fn();
    monitor.arm(onTakeover);

    // Inside grace window (100 - 50 < 120): should NOT trigger even if cursor moved
    cursor = { x: 600, y: 500 };
    expect(monitor.checkOnce()).toBeNull();

    // Past grace window, small jitter (<28px): should NOT trigger
    nowMs = 300;
    cursor = { x: 510, y: 510 };
    expect(monitor.checkOnce()).toBeNull();

    // Deliberate movement (>=28px): MUST trigger
    cursor = { x: 560, y: 500 };
    expect(monitor.checkOnce()).toBe('mouse');
    expect(onTakeover).toHaveBeenCalledWith('mouse');
    expect(monitor.isArmed()).toBe(false);
  });

  it('ignores Escape pressed programmatically by Astra itself (e.g. closing a popup)', () => {
    let nowMs = 1000;
    const monitor = new TakeoverMonitor(
      {
        getCursorPos: () => ({ x: 500, y: 500 }),
        isEscapePressed: () => true,
        getLastProgrammaticPos: () => ({ x: 500, y: 500 }),
        getLastProgrammaticActionAt: () => 950,
        getLastProgrammaticEscAt: () => 950,
        now: () => nowMs
      },
      { escGraceWindowMs: 500 }
    );

    const onTakeover = vi.fn();
    monitor.arm(onTakeover);

    // Within 500ms of Astra's own Esc press: must NOT pause
    expect(monitor.checkOnce()).toBeNull();
    expect(onTakeover).not.toHaveBeenCalled();

    // After 500ms grace window: real human Esc MUST pause
    nowMs = 1600;
    expect(monitor.checkOnce()).toBe('escape');
    expect(onTakeover).toHaveBeenCalledWith('escape');
  });

  it('never false-triggers mouse takeover from a stale programmatic position from a prior task', () => {
    let nowMs = 50000;
    const monitor = new TakeoverMonitor(
      {
        // User's mouse is resting peacefully at (2500, 400) on Monitor 2
        getCursorPos: () => ({ x: 2500, y: 400 }),
        isEscapePressed: () => false,
        // Stale programmatic click on Monitor 1 from 40 seconds ago
        getLastProgrammaticPos: () => ({ x: 960, y: 500 }),
        getLastProgrammaticActionAt: () => 10000,
        now: () => nowMs
      },
      { mouseThresholdPx: 85, graceWindowMs: 350 }
    );

    const onTakeover = vi.fn();
    monitor.arm(onTakeover);
    nowMs = 51000;
    // Mouse did not move since arming -> must NOT trigger takeover
    expect(monitor.checkOnce()).toBeNull();
    expect(onTakeover).not.toHaveBeenCalled();
  });
});
