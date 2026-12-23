import { describe, expect, it } from 'vitest';
import { looksLikeSame,
  describeText,
  formatControlMapHints,
  sanitizeControlName,
  UiaSession,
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

  it('shows what a control holds, but no secrets', () => {
    expect(formatControlMapHints([{ ...sampleControls[0], state: 'value 30' }])).toContain('412,185,"value 30"]');
    expect(describeText('')).toBe('empty');
    expect(describeText('99456 70812')).toBe('contains: 99456 70812');
    expect(describeText('x'.repeat(200)).length).toBeLessThan(80);
    expect(describeText('sk-1234567890 my key')).toBe('contains hidden text');
  });

  it('scrubs API keys and bearer tokens from error strings', () => {
    expect(scrubSecrets('Failed GET ?key=AIzaSy1234567890123456789012')).toBe(
      'Failed GET ?key=[REDACTED]'
    );
    expect(scrubSecrets('Authorization: Bearer sk-proj-abcdefghijklmnop1234')).toBe(
      'Authorization: Bearer [REDACTED]'
    );
  });

  it('runs native koffi IUIAutomation snapshot on Windows without crashing', () => {
    if (process.platform !== 'win32') return;
    const t0 = Date.now();
    const controls = new UiaSession().snapshot({ x: 0, y: 0, width: 1920, height: 1080 });
    const elapsed = Date.now() - t0;
    expect(Array.isArray(controls)).toBe(true);
    expect(elapsed).toBeLessThan(3000);
  });
});

describe('the same panel under a new identity', () => {
  const panel = { process: 7, name: 'Timeline', rect: { left: 1, top: 2, right: 30, bottom: 40 } };

  it('is recognised, but nothing that merely covers it is', () => {
    expect(looksLikeSame({ ...panel }, panel)).toBe(true);
    expect(looksLikeSame({ ...panel, name: 'Save changes?' }, panel)).toBe(false);
    expect(looksLikeSame({ ...panel, process: 8 }, panel)).toBe(false);
    expect(looksLikeSame({ ...panel, rect: { ...panel.rect, right: 31 } }, panel)).toBe(false);
    const unnamed = { ...panel, name: '' };
    expect(looksLikeSame(unnamed, unnamed)).toBe(false);
  });
});
