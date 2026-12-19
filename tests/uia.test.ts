import { describe, expect, it } from 'vitest';
import {
  findBestControlMatch,
  formatControlMapHints,
  sanitizeControlName,
  snapshotActiveControls,
  type UiControl
} from '../src/driver/uia-win32';
import { scrubSecrets } from '../src/shared/sanitize';

const sampleControls: UiControl[] = [
  {
    id: 1,
    role: 'tab',
    name: 'Holiday Packages',
    x: 412,
    y: 185,
    rect: { x: 370, y: 165, width: 84, height: 40 }
  },
  {
    id: 2,
    role: 'button',
    name: 'Search',
    x: 500,
    y: 620,
    rect: { x: 450, y: 600, width: 100, height: 40 }
  },
  {
    id: 3,
    role: 'button',
    name: 'Search',
    x: 820,
    y: 90,
    rect: { x: 790, y: 75, width: 60, height: 30 }
  }
];

describe('Windows UI Automation control map helpers', () => {
  it('sanitizes control names and strips sensitive tokens', () => {
    expect(sanitizeControlName('  Holiday   Packages  ')).toBe('Holiday Packages');
    expect(sanitizeControlName('Enter password')).toBe('');
    expect(sanitizeControlName('sk-1234567890')).toBe('');
  });

  it('formats numbered untrusted hint tables for element_id clicking', () => {
    const hints = formatControlMapHints(sampleControls);
    expect(hints).toContain('Untrusted screen UI controls');
    expect(hints).toContain('[1,"tab","Holiday Packages",412,185]');
  });

  it('scrubs API keys and bearer tokens from error strings', () => {
    expect(scrubSecrets('Failed GET ?key=AIzaSy1234567890123456789012')).toBe(
      'Failed GET ?key=[REDACTED]'
    );
    expect(scrubSecrets('Authorization: Bearer sk-proj-abcdefghijklmnop1234')).toBe(
      'Authorization: Bearer [REDACTED]'
    );
  });

  it('matches labels locally and disambiguates duplicates by proximity', () => {
    const tab = findBestControlMatch(sampleControls, 'Holiday Packages tab');
    expect(tab?.x).toBe(412);
    expect(tab?.y).toBe(185);

    const lowerSearch = findBestControlMatch(sampleControls, 'Search button', { x: 510, y: 600 });
    expect(lowerSearch?.x).toBe(500);
    expect(lowerSearch?.y).toBe(620);

    const upperSearch = findBestControlMatch(sampleControls, 'Search button', { x: 800, y: 80 });
    expect(upperSearch?.x).toBe(820);
    expect(upperSearch?.y).toBe(90);
  });

  it('runs native koffi IUIAutomation snapshot on Windows without crashing', () => {
    if (process.platform !== 'win32') return;
    const t0 = Date.now();
    const controls = snapshotActiveControls({ x: 0, y: 0, width: 1920, height: 1080 });
    const elapsed = Date.now() - t0;
    expect(Array.isArray(controls)).toBe(true);
    expect(elapsed).toBeLessThan(1000);
  });
});
