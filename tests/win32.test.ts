import { describe, expect, it } from 'vitest';
import { getActiveWindowTitle, listOpenWindows, Win32Driver } from '../src/driver';

const describeWin = process.platform === 'win32' ? describe : describe.skip;

describeWin('Win32Driver koffi user32.dll bindings (read-only checks)', () => {
  it('loads user32.dll with exact Win32 INPUT struct size and queries OS state', () => {
    const driver = new Win32Driver();
    const expectedSize = process.arch === 'x64' ? 40 : 28;
    expect(driver.getInputStructSize()).toBe(expectedSize);

    const pos = driver.getCursorPos();
    expect(typeof pos.x).toBe('number');
    expect(typeof pos.y).toBe('number');

    const idle = driver.getIdleTimeMs();
    expect(idle).toBeGreaterThanOrEqual(0);

    const metrics = driver.getScreenMetrics();
    expect(metrics.width).toBeGreaterThan(0);
    expect(metrics.height).toBeGreaterThan(0);
    expect(metrics.virtualWidth).toBeGreaterThanOrEqual(metrics.width);
    expect(metrics.virtualHeight).toBeGreaterThanOrEqual(metrics.height);

    expect(typeof driver.isEscapePressed()).toBe('boolean');
  });

  it('inspects foreground and open Windows desktop windows via user32.dll', () => {
    const active = getActiveWindowTitle();
    expect(typeof active).toBe('string');

    const windows = listOpenWindows(20);
    expect(Array.isArray(windows)).toBe(true);
  });
});
