import { rmSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pictures = vi.hoisted(() => `${process.env.TEMP ?? '/tmp'}/astra-live-test-pictures`);
vi.mock('electron', () => ({
  screen: { dipToScreenPoint: (p: { x: number; y: number }) => p },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  app: { getPath: () => pictures },
  clipboard: { write: async () => {} },
  ClipboardItem: class {},
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, toJPEG: () => Buffer.from('x'), toPNG: () => Buffer.from('x'), getSize: () => ({ width: 1, height: 1 }), crop: () => ({ resize: () => ({ toJPEG: () => Buffer.from('x') }) }) }) }
}));
const front = vi.hoisted(() => ({ hwnd: 7, title: 'Shop' }));
vi.mock('../src/driver/windows-win32', () => ({
  focusWindow: vi.fn(),
  focusWindowByTitle: vi.fn(() => null),
  getActiveWindowTitle: () => 'Shop',
  getWindowRectByHwnd: () => null,
  getWorkingWindow: () => ({ hwnd: front.hwnd, title: front.title }),
  isAstraInFront: () => false,
  isInFront: () => true,
  listOpenWindows: () => []
}));

import { ActionExecutor } from '../src/brain/executor';
import { SafetyGuard } from '../src/brain/guard';
import { toMousePaths } from '../src/brain/strokes';
import { matchScore, resolveClick } from '../src/brain/targeting';
import { hasVisibleChange } from '../src/capture/diff';
import { UiMap, type UiaBackend } from '../src/driver/ui-map';
import type { ControlRole, FocusInfo, KeyedControl, LocateResult, UiControl } from '../src/driver/uia-win32';

const DISPLAY = { boundsX: 0, boundsY: 0, width: 1000, height: 1000, scaleFactor: 1 };
const WIDTH = 640;

function control(key: string, name: string, x: number, y: number, role: ControlRole = 'button'): KeyedControl {
  return { id: 0, key, role, name, x, y, rect: { x: x - 30, y: y - 15, width: 60, height: 30 } };
}

function picture(): Uint8Array {
  return new Uint8Array(WIDTH * WIDTH * 4).fill(40);
}
function paint(pic: Uint8Array, x: number, y: number, size = 60): Uint8Array {
  const out = pic.slice();
  const s = WIDTH / 1000;
  for (let py = Math.round((y - size / 2) * s); py < (y + size / 2) * s; py++) {
    for (let px = Math.round((x - size / 2) * s); px < (x + size / 2) * s; px++) {
      out.fill(230, (py * WIDTH + px) * 4, (py * WIDTH + px) * 4 + 4);
    }
  }
  return out;
}

function setup() {
  const world = {
    controls: [] as KeyedControl[],
    located: {} as Record<string, LocateResult | null>,
    screen: picture(),
    reacts: true,
    afterKeys: () => {},
    keys: [] as string[],

    approve: true,
    newWords: false,
    focus: null as FocusInfo | null,
    forTask: false,
    afterClick: () => {}
  };
  const backend: UiaBackend = {
    snapshot: async () => world.controls.map((c) => ({ ...c })),
    setValue: async (_key, value) => ({ status: 'ok', value: Math.min(100, value), min: 0, max: 100 }),
    locate: async (key) => {
      if (key in world.located) return world.located[key];
      const c = world.controls.find((k) => k.key === key);
      if (!c) return { status: 'gone' };
      return {
        status: 'ok',
        name: c.name,
        point: { x: c.x, y: c.y },
        rect: { x: c.rect.x, y: c.rect.y, width: c.rect.width, height: c.rect.height }
      };
    },
    focus: async () => world.focus,
    dispose: () => {}
  };
  const clicks: Array<[number, number]> = [];
  const typed: string[] = [];
  const strokes: number[] = [];
  const held: string[] = [];
  const made: string[] = [];
  const approvals: string[] = [];
  const overlay = new Proxy(
    {
      withCapsuleClickThrough: <T>(run: () => Promise<T>) => run(),
      requestApproval: async (req: { id: string; actionSummary: string }) => {
        approvals.push(req.actionSummary);
        return { id: req.id, approved: world.approve, forTask: world.forTask };
      }
    } as Record<string, unknown>,
    { get: (t, k: string) => t[k] ?? (() => {}) }
  );
  const uiMap = new UiMap(backend);
  const executor = new ActionExecutor({
    driver: {
      clickPhysical: async (x: number, y: number) => {
        clicks.push([Math.round(x), Math.round(y)]);
        world.afterClick();
      },
      whileHolding: async (keys: string[], run: () => Promise<void>) => {
        held.push(...keys);
        await run();
      },
      strokePhysical: async (path: unknown[]) => void strokes.push(path.length),
      typeText: async (t: string) => void typed.push(t),
      hotkey: async (k: string[]) => {
        world.keys.push(k.join('+'));
        world.afterKeys();
      }
    } as never,
    capture: {
      getDisplayMetrics: () => DISPLAY,
      isLive: () => true,
      mark: async () => {},
      settle: async () => world.reacts,
      captureNow: async () => ({
        frame: { jpegBase64: 'x', display: DISPLAY },
        bitmap: world.screen,
        displayId: 1,
        live: true
      }),
      captureArea: async () => ({ jpegBase64: 'crop', display: DISPLAY }),
      getMonitorNumberForRect: () => 1
    } as never,
    overlay: overlay as never,
    guard: new SafetyGuard(),
    uiMap,
    getImageService: () => ({ label: 'Test', cost: '$0.03', create: async (p: string) => (made.push(p), Buffer.from('x')) }),
    hasNewWords: () => world.newWords,
    onStateChange: () => {}
  });
  let n = 0;
  const run = (name: string, args: Record<string, unknown>) =>
    executor.execute({ callId: `c${++n}`, name, args }, new AbortController().signal);
  return { world, uiMap, executor, clicks, typed, strokes, held, made, approvals, run };
}

describe('matching a label to a control', () => {
  const c = (name: string, role: ControlRole = 'button') => ({ name, role });
  it.each([
    ['Search flights button', c('Flights'), false],
    ['Save draft icon', c('Save'), false],
    ['Search', c('Search tabs'), false],
    ['Close settings dialog', c('Settings'), false],
    ['Search button', c('Search'), true],
    ['Holiday Packages tab', c('Holiday Packages', 'tab'), true],
    ['the Save button', c('Save'), true]
  ])('"%s" vs %o -> %s', (label, target, expected) => {
    expect(matchScore(label, target) >= 0.8).toBe(expected);
  });

  it('uses the nearest of two equal names, and asks when there is no position', () => {
    const list: UiControl[] = [control('a', 'Search', 500, 620), control('b', 'Search', 820, 90)].map(
      (k, i) => ({ ...k, id: i + 1 })
    );
    const at = (point: { x: number; y: number } | null) =>
      resolveClick({ elementId: null, point, label: 'Search button' }, () => null, list);
    expect(at({ x: 510, y: 600 })).toMatchObject({ kind: 'control', control: { id: 1 } });
    expect(at({ x: 800, y: 80 })).toMatchObject({ kind: 'control', control: { id: 2 } });
    const unclear = at(null);
    expect(unclear.kind).toBe('refuse');
    expect(unclear.kind === 'refuse' && unclear.message).toContain('#1');
  });
});

describe('clicking', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    t.world.controls = [control('save', 'Save', 500, 300), control('open', 'Open', 200, 300)];
    await t.executor.observe();
  });

  it('follows a control that moved after the model looked', async () => {
    t.world.controls = [control('save', 'Save', 500, 700)];
    const res = await t.run('click', { element_id: 1, label: 'Save' });
    expect(res.ok).toBe(true);
    expect(t.clicks).toEqual([[500, 700]]);
  });

  it('never gives an id to a different control', async () => {
    t.world.controls = [control('new', 'Buy', 500, 300), ...t.world.controls];
    const res = await t.executor.observe();
    expect(res.hints).toContain('[3,"button","Buy"');
    expect(res.hints).toContain('[1,"button","Save"');
  });

  it('finds a control again when the page rebuilt it, but only if there is exactly one', async () => {
    t.world.controls = [control('save-2', 'Save', 640, 410)];
    await t.run('click', { element_id: 1, label: 'Save' });
    expect(t.clicks).toEqual([[640, 410]]);

    t.world.controls = [control('open-2', 'Open', 100, 100), control('open-3', 'Open', 100, 200)];
    const res = await t.run('click', { element_id: 2, label: 'Open' });
    expect(res.ok).toBe(false);
    expect(res.postFrame).toBeDefined();
    expect(t.clicks).toHaveLength(1);
  });

  it.each([
    [{ status: 'covered', by: 'Cookie banner' } as LocateResult, 'Cookie banner'],
    [{ status: 'disabled' } as LocateResult, 'disabled'],
    [{ status: 'hidden' } as LocateResult, 'Scroll'],
    [
      { status: 'ok', name: 'Delete account', point: { x: 1, y: 1 }, rect: { x: 0, y: 0, width: 9, height: 9 } } as LocateResult,
      'Delete account'
    ]
  ])('does not click when the control is %o', async (state, says) => {
    t.world.located.save = state;
    const res = await t.run('click', { element_id: 1, label: 'Save' });
    expect(res.ok).toBe(false);
    expect(res.message).toContain(says);
    expect(t.clicks).toEqual([]);
  });

  it('refuses a click without a target instead of clicking the corner', async () => {
    for (const args of [{}, { label: 'Nothing like this' }, { x: 'abc', y: 4, label: '' }, { element_id: 99 }]) {
      const res = await t.run('click', args);
      expect(res.ok).toBe(false);
    }
    expect(t.clicks).toEqual([]);
  });

  it('refuses an id whose control is not what the label says', async () => {
    const res = await t.run('click', { element_id: 2, label: 'Checkout now' });
    expect(res.ok).toBe(false);
    expect(t.clicks).toEqual([]);
  });

  it('clicks by position only if that spot still looks the same', async () => {
    const before = t.world.screen;
    t.world.screen = paint(before, 800, 100); // a clock elsewhere
    expect((await t.run('click', { x: 700, y: 800, label: 'heart icon' })).ok).toBe(true);
    expect(t.clicks).toEqual([[700, 800]]);

    t.world.screen = paint(t.world.screen, 700, 800, 11); // a small icon changed
    const res = await t.run('click', { x: 700, y: 800, label: 'heart icon' });
    expect(res.ok).toBe(false);
    expect(t.clicks).toHaveLength(1);
    // the model has now seen the new screen
    expect((await t.run('click', { x: 700, y: 800, label: 'heart icon' })).ok).toBe(true);
  });

  it('maps a click inside a close-up back to the screen', async () => {
    expect((await t.run('look_closer', { x: 700, y: 800, size: 200 })).postFrame?.jpegBase64).toBe('crop');
    await t.run('click', { x: 250, y: 500, label: 'tiny icon', in_closeup: true });
    expect(t.clicks).toEqual([[650, 800]]);
    // the close-up belongs to an older screen now
    const res = await t.run('click', { x: 250, y: 500, label: 'tiny icon', in_closeup: true });
    expect(res.ok).toBe(false);
  });

  it('asks for approval by the real name, whatever the model calls it', async () => {
    t.world.controls = [control('p', 'Place order', 500, 300)];
    await t.executor.observe();
    t.world.approve = false;
    const res = await t.run('click', { x: 500, y: 300, label: 'continue' });
    expect(res.needsReviewDenied).toBe(true);
    expect(t.approvals[0]).toContain('Place order');
    expect(t.clicks).toEqual([]);
    t.world.approve = true;
    expect((await t.run('click', { x: 500, y: 300, label: 'continue' })).ok).toBe(true);
    expect(t.clicks).toHaveLength(1);
  });

  it('batches: stops when the user speaks, and when a step has no valid target', async () => {
    const steps = [
      { tool: 'click', args: { element_id: 1, label: 'Save' } },
      { tool: 'type_text', args: { text: 'hello' } }
    ];
    t.world.afterClick = () => {
      t.world.newWords = true;
    };
    const paused = await t.run('run_steps', { steps });
    expect(paused.message).toContain('Paused after step 1');
    expect(t.typed).toEqual([]);

    t.world.afterClick = () => {
      t.world.newWords = false;
    };
    const done = await t.run('run_steps', { steps: steps.map((s) => JSON.stringify(s)) });
    // newWords is cleared by the click of this batch
    expect(done.ok).toBe(true);
    expect(t.typed).toEqual(['hello']);

    const broken = await t.run('run_steps', { steps: ['{not json', JSON.stringify(steps[1])] });
    expect(broken.ok).toBe(false);
    expect(t.typed).toEqual(['hello']);
  });

  it('types nothing into a window that came to the front after the model looked', async () => {
    front.hwnd = 8;
    try {
      const res = await t.run('type_text', { text: 'secret note' });
      expect(res.ok).toBe(false);
      expect(res.message).toContain('another window');
      expect(res.postFrame).toBeDefined();
      expect(t.typed).toEqual([]);
      // the model has now seen the new window, so typing there is its own choice
      expect((await t.run('type_text', { text: 'hello' })).ok).toBe(true);
    } finally {
      front.hwnd = 7;
    }
  });

  it('may type in a window that an earlier step of the batch opened', async () => {
    t.world.afterClick = () => {
      front.hwnd = 9;
    };
    try {
      const steps = [
        { tool: 'click', args: { element_id: 1, label: 'Save' } },
        { tool: 'type_text', args: { text: 'report' } }
      ];
      expect((await t.run('run_steps', { steps })).ok).toBe(true);
      expect(t.typed).toEqual(['report']);
    } finally {
      front.hwnd = 7;
    }
  });

  it('waits in a batch for the control that an earlier step brings up, then finishes', async () => {
    t.world.afterClick = () => {
      setTimeout(() => t.world.controls.push(control('dlg', 'Export as PDF', 700, 700)), 300);
      t.world.afterClick = () => {};
    };
    const res = await t.run('run_steps', {
      steps: [
        { tool: 'click', label: 'Open' },
        { tool: 'click', label: 'Export as PDF' }
      ],
      done_message: 'Exported'
    });
    expect(res.message).toContain('Completed 2 steps');
    expect(t.clicks).toEqual([[200, 300], [700, 700]]);
    expect(res.finished).toBe('Exported');
  });

  it('goes on where its own planned step changed the spot, but not onto something else', async () => {
    const steps = [
      { tool: 'press_hotkey', keys: ['delete'] },
      { tool: 'click', label: 'Clip end', x: 700, y: 800 }
    ];
    await t.executor.observe();
    t.world.afterKeys = () => {
      t.world.screen = paint(t.world.screen, 700, 800);
    };
    expect((await t.run('run_steps', { steps })).message).toContain('Completed 2 steps');
    expect(t.clicks).toEqual([[700, 800]]);

    t.world.afterKeys = () => {
      t.world.screen = picture();
      t.world.controls.push(control('danger', 'Delete everything', 700, 800));
    };
    const res = await t.run('run_steps', { steps });
    expect(res.message).toContain('Not clicked');
    expect(t.clicks).toHaveLength(1);
  });

  it('asks for a file but not for letters, and one yes can cover the task', async () => {
    const spot = { name: '', className: '', password: false, readOnly: false };
    t.world.focus = { ...spot, type: 50030, app: 'Notepad.exe' };
    await t.run('press_hotkey', { keys: ['delete'], label: 'Delete this line' });
    await t.run('type_text', { text: 'please send the post' });
    expect(t.approvals).toEqual([]);

    t.world.focus = { ...spot, type: 50007, app: 'explorer.exe' };
    t.world.approve = false;
    expect((await t.run('press_hotkey', { keys: ['delete'] })).needsReviewDenied).toBe(true);
    t.world.approve = true;
    t.world.forTask = true;
    await t.run('press_hotkey', { keys: ['delete'] });
    expect(t.approvals).toHaveLength(2);
    await t.run('press_hotkey', { keys: ['delete'] });
    expect(t.approvals).toHaveLength(2);
    expect(t.world.keys).toEqual(['delete', 'delete', 'delete']);
  });

  it('stops a batch in the wrong window, and never calls a stopped batch finished', async () => {
    const res = await t.run('run_steps', {
      steps: [{ tool: 'type_text', text: 'hello', window: 'Untitled' }],
      done_message: 'Typed'
    });
    expect(res.ok).toBe(false);
    expect(res.message).toContain('expected a window titled "Untitled"');
    expect(res.finished).toBeUndefined();
    expect(t.typed).toEqual([]);
  });

  it('holds only Ctrl, Shift and Alt, and waits for a change until told to stop', async () => {
    await t.run('click', { label: 'Open', hold_keys: ['shift', 'win', 'delete'] });
    expect(t.held).toEqual(['shift']);
    expect((await t.run('wait', { until_change: true })).message).toContain('The screen changed');
  });

  it('does not wait for a change that came while the model was thinking', async () => {
    await t.executor.observe();
    t.world.reacts = false;
    expect((await t.run('wait', { until_change: true })).message).toContain('Nothing changed');
    t.world.screen = paint(t.world.screen, 300, 300); // the opponent moves
    expect((await t.run('wait', { until_change: true })).message).toContain('already changed');
    expect((await t.run('wait', { until_change: true })).message).toContain('Nothing changed');
  });

  it('finds a slider whose name holds its value', async () => {
    const slider = { role: 'slider' as const, name: 'Quality 30', state: 'value 30' };
    expect(matchScore('Quality', slider)).toBe(1);
    expect(matchScore('Quality 30', slider)).toBe(1);
    expect(matchScore('Quality', { role: 'button', name: 'Quality 30' })).toBeLessThan(0.8);
  });

  it('never makes a picture without asking, even inside a batch', async () => {
    t.world.approve = false;
    const no = await t.run('create_image', { prompt: 'a beach', paste: true, needs_review: false });
    expect(no.ok).toBe(false);
    expect(no.message).toContain('Do not ask again');
    await t.run('run_steps', { steps: [{ tool: 'create_image', prompt: 'a beach' }] });
    expect(t.made).toEqual([]);

    t.world.approve = true;
    const yes = await t.run('create_image', { prompt: 'a beach', paste: true });
    expect(yes.message).toContain('Pasted');
    expect(t.approvals).toEqual(['a beach', 'a beach']);
    expect(t.made).toEqual(['a beach']);
    expect(t.world.keys).toEqual(['ctrl+v']);
    rmSync(pictures, { recursive: true, force: true });
  });

  it('draws only on free canvas, and asks first outside a drawing app', async () => {
    const picture = { left: 100, top: 400, right: 900, bottom: 900, strokes: ['ellipse 500,500 200,200', '100,100 200,300 300,100'] };
    front.title = 'Untitled - Paint';
    t.world.controls = [control('b', 'Save', 500, 100)];
    expect((await t.run('draw_strokes', picture)).ok).toBe(true);
    expect(t.strokes).toHaveLength(2);
    expect(t.approvals).toEqual([]);
    expect((await t.run('draw_strokes', { ...picture, top: 50 })).message).toContain('"Save" is inside');
    front.title = 'Documents - File Explorer';
    t.world.approve = false;
    expect((await t.run('draw_strokes', picture)).needsReviewDenied).toBe(true);
    expect(t.strokes).toHaveLength(2);
    front.title = 'Shop';
  });

  it('keeps circles round and curves smooth on a wide canvas', () => {
    const [circle, curve, none] = toMousePaths(['ellipse 500,500 400,400', '0,500 500,0 1000,500', 'scribble'], {
      left: 100, top: 200, width: 1600, height: 800
    });
    const xs = circle.map((p) => p.x);
    const ys = circle.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(640, -1);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(640, -1);
    expect(curve[0]).toEqual({ x: 500, y: 600 });
    expect(curve.length).toBeGreaterThan(40);
    expect(none).toBeUndefined();
  });

  it('paints the inside of a shape, and lifts the brush over a gap in it', () => {
    const box = { left: 0, top: 0, width: 1000, height: 1000 };
    const [disc, ...rest] = toMousePaths(['area/20 500,200 800,500 500,800 200,500'], box);
    expect(rest).toEqual([]);
    expect(disc.length).toBeGreaterThan(200);
    for (const p of disc) expect(Math.hypot(p.x - 500, p.y - 500)).toBeLessThan(330);
    // An arch: both legs are painted, the opening between them stays free.
    const arch = toMousePaths(['area/20 100,900 100,100 900,100 900,900 700,900 700,350 300,350 300,900'], box);
    expect(arch.length).toBeGreaterThan(1);
    expect(arch.flat().some((p) => p.y > 500 && p.y < 800 && p.x > 380 && p.x < 620)).toBe(false);
    expect(toMousePaths(['area 1,1 2,2'], box)).toEqual([]);
  });

  it('paints with several colours in one batch', async () => {

    front.title = 'Untitled - Paint';
    const canvas = { tool: 'draw_strokes', left: 100, top: 300, right: 900, bottom: 900 };
    const steps = Array.from({ length: 12 }, () => ({ ...canvas, strokes: ['100,100 900,900'] }));
    const result = await t.run('run_steps', { steps });
    expect(result.message).toContain('Completed 12 steps');
    expect(t.strokes).toHaveLength(12);
    front.title = 'Shop';
  });

  describe('typing into a new tab', () => {
    const typeInNew = (open: object = { tool: 'press_hotkey', keys: ['ctrl', 't'] }) =>
      t.run('run_steps', { steps: [open, { tool: 'type_text', text: 'hello' }], done_message: 'Typed' });
    beforeEach(() => {
      front.hwnd = 7;
      front.title = 'shopping.txt - Notepad';
      return () => {
        front.hwnd = 7;
        front.title = 'Shop';
      };
    });

    it('does not type into an existing note when no new tab opened', async () => {
      for (const title of ['shopping.txt - Notepad', '*Dear diary - Notepad', 'main.ts - Visual Studio Code']) {
        front.title = title;
        const res = await typeInNew();
        expect(res.ok, title).toBe(false);
        expect(res.finished).toBeUndefined();
      }
      expect(t.typed).toEqual([]);
    });

    it('pauses when the key did nothing, but lets the model type after a look', async () => {
      front.title = 'Untitled - Notepad';
      t.world.reacts = false; // the key did nothing at all
      expect((await typeInNew()).ok).toBe(false);
      expect(t.typed).toEqual([]);
      // Having looked, the model may type there.
      t.world.reacts = true;
      expect((await t.run('type_text', { text: 'hello' })).ok).toBe(true);
    });

    it('types when a new tab, window or document opened, also a slow one', async () => {
      const cases: Array<[string, () => void]> = [
        ['shopping.txt - Notepad', () => (front.title = 'Untitled - Notepad')],
        ['News - Google Chrome', () => (front.title = 'New Tab - Google Chrome')],
        ['report.docx - Word', () => (front.hwnd = 8)],
        ['notes.txt - Notepad', () => void setTimeout(() => (front.title = 'Untitled - Notepad'), 500)],
        ['Untitled - Notepad', () => {}], // one blank tab after another
        ['Slack', () => {}] // an app that keeps its title
      ];
      for (const [title, opens] of cases) {
        front.title = title;
        t.world.afterKeys = opens;
        const res = await typeInNew();
        expect(res.ok, title).toBe(true);
        expect(res.finished, title).toBe('Typed');
      }
      expect(t.typed).toHaveLength(cases.length);
    });

    it('checks new-tab buttons too, and leaves all other typing alone', async () => {
      t.world.controls = [control('n', 'Add New Tab', 500, 100), control('f', 'Text editor', 500, 500, 'edit' as ControlRole)];
      expect((await typeInNew({ tool: 'click', label: 'Add New Tab' })).ok).toBe(false);
      expect((await typeInNew({ tool: 'click', label: 'Text editor' })).ok).toBe(true);
      expect((await typeInNew({ tool: 'press_hotkey', keys: ['ctrl', 'end'] })).ok).toBe(true);
      expect(t.typed).toHaveLength(2);
    });
  });

  it('does not call three different buttons a retry loop', async () => {
    const guard = new SafetyGuard();
    for (const id of [1, 2, 3]) {
      expect(guard.recordActionOutcome(`click:#${id}`, false).retryLoopDetected).toBe(false);
    }
  });
});

describe('noticing changes', () => {
  it('sees a ticked checkbox that a whole-screen average misses, and ignores noise', () => {
    const before = picture();
    expect(hasVisibleChange(before, paint(before, 500, 500, 16), WIDTH)).toBe(true);
    expect(hasVisibleChange(before, before.map((v) => v + 2), WIDTH)).toBe(false);
  });
});
