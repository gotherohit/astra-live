import { describe, expect, it } from 'vitest';
import { AskPolicy, parseAskCommand, type RiskKind } from '../src/brain/ask-policy';
import { SafetyGuard } from '../src/brain/guard';
import { placeOf, type Place } from '../src/brain/place';

const guard = new SafetyGuard();
const kindOf = (name: string, args: Record<string, unknown>, place?: Place, control = '') =>
  guard.assessAction({ callId: 'x', name, args }, control, place).kind;
const press = (keys: string[], place: Place, more = {}) => kindOf('press_hotkey', { keys, ...more }, place);

describe('what an action could do', () => {
  it('tells a small edit from deleting something real, by place and not by label', () => {
    for (const place of ['text', 'cell', 'canvas'] as const) {
      expect(press(['delete'], place)).toBe('smallEdit');
      expect(press(['delete'], place, { label: 'Delete second part' })).toBe('smallEdit');
    }
    for (const place of ['items', 'unknown'] as const) {
      expect(press(['delete'], place)).toBe('delete');
      expect(press(['Shift', 'Del'], place, { label: 'tidy up' })).toBe('delete');
    }
    expect(press(['delete'], 'canvas', { needs_review: true })).toBe('delete');
    expect(press(['enter'], 'text', { label: 'Delete the folder' })).toBe('delete');
    expect(kindOf('type_text', { text: 'DELETE', submit: true }, 'text')).toBe('delete');
    expect(kindOf('click', { label: 'Delete' }, 'text')).toBe('delete');
  });

  it('does not mind words in a letter, but minds them on a command line', () => {
    const letter = 'Please send me the post, delete the rest and pay the billing office';
    expect(kindOf('type_text', { text: letter }, 'text')).toBeNull();
    expect(kindOf('type_text', { text: letter }, 'cell')).toBeNull();
    expect(kindOf('type_text', { text: 'rm -rf build' }, 'terminal')).toBe('system');
    expect(kindOf('type_text', { text: 'hello' }, 'password')).toBe('secret');
  });

  it('knows the risky shortcuts in any order', () => {
    expect(press(['F4', 'Alt'], 'text')).toBe('close');
    expect(press(['delete', 'shift', 'control'], 'text')).toBe('delete');
    expect(press(['r', 'win'], 'text')).toBe('system');
    expect(press(['ctrl', 's'], 'text')).toBeNull();
  });

  it('puts money first', () => {
    expect(kindOf('click', { label: 'Submit payment' })).toBe('money');
    expect(kindOf('click', { label: 'OK' }, 'unknown', 'Place order')).toBe('money');
  });
});

describe('where the keys land', () => {
  const at = (type: number, more = {}) => ({ type, name: '', className: '', password: false, readOnly: null, app: 'app.exe', ...more });
  it.each([
    ['a text box', at(50004), false, 'text'],
    ['a read-only box', at(50004, { readOnly: true }), false, 'unknown'],
    ['Notepad', at(50030, { app: 'Notepad.exe', readOnly: false }), false, 'text'],
    ['a web page such as Gmail', at(50030, { app: 'chrome.exe', readOnly: true }), true, 'unknown'],
    ['a web page that does not say', at(50030, { app: 'chrome.exe' }), true, 'unknown'],
    ['an Excel cell', at(50029, { app: 'EXCEL.EXE', className: 'XLSpreadsheetCell' }), true, 'cell'],
    ['an email in Outlook', at(50029, { app: 'OUTLOOK.EXE' }), true, 'items'],
    ['a file in Explorer', at(50007, { app: 'explorer.exe' }), true, 'items'],
    ['renaming a file', at(50004, { app: 'explorer.exe' }), false, 'text'],
    ['a video timeline', at(50033), true, 'canvas'],
    ['the same without Undo', at(50033), false, 'unknown'],
    ['a terminal', at(50004, { app: 'WindowsTerminal.exe' }), false, 'terminal'],
    ['the terminal in VS Code', at(50004, { app: 'Code.exe', name: 'Terminal 1, powershell' }), false, 'terminal'],
    ['a password', at(50004, { password: true }), false, 'password']
  ])('%s -> %s', (_what, focus, undo, place) => {
    expect(placeOf(focus, undo as boolean)).toBe(place);
  });
  it('cannot tell when Windows does not answer', () => expect(placeOf(null, true)).toBe('unknown'));
});

describe('when to ask', () => {
  const asks = (p: AskPolicy) =>
    (['money', 'secret', 'system', 'send', 'delete', 'close', 'other', 'smallEdit'] as RiskKind[]).filter((kind) => p.mustAsk({ kind }));
  const policy = (mode: 'careful' | 'balanced' | 'handsfree') => {
    const p = new AskPolicy();
    p.setSetting(mode);
    p.hear('tidy up my desktop', false);
    return p;
  };
  const ALWAYS = ['money', 'secret', 'system'];

  it('follows the setting', () => {
    expect(new AskPolicy().mode()).toBe('balanced');
    expect(asks(policy('careful'))).toEqual([...ALWAYS, 'send', 'delete', 'close', 'other', 'smallEdit']);
    expect(asks(policy('balanced'))).toEqual([...ALWAYS, 'send', 'delete', 'close', 'other']);
    expect(policy('careful').mustAsk({ kind: 'smallEdit', ownTyping: true })).toBe(false);
  });

  it('hands-free: one yes per kind, sending only when told to, the serious ones always', () => {
    const p = policy('handsfree');
    for (const kind of [...ALWAYS, 'send', 'delete'] as RiskKind[]) p.approved(kind, true);
    expect(asks(p)).toEqual([...ALWAYS, 'send', 'close', 'other']);
    p.endTask(p.currentTask());
    expect(p.mustAsk({ kind: 'delete' })).toBe(true);
  });

  it.each([
    ['send an email to Dana', true],
    ['write to Dana and send it', true],
    ['email Dana that I am late', true],
    ['read the last post', false],
    ['type some text in the message box', false],
    ['write a reply but do not send it', false],
    ['prepare it without sending', false],
    ['draft and send later', false]
  ])('"%s" lets it send hands-free: %s', (words, may) => {
    const p = policy('handsfree');
    p.hear(words, false);
    expect(p.mustAsk({ kind: 'send' })).toBe(!may);
  });

  it('"allow for this task" ends with the task and never covers sending or paying', () => {
    const p = policy('balanced');
    expect(p.canAllowForTask('send')).toBe(false);
    expect(p.canAllowForTask('money')).toBe(false);
    p.approved('delete', true);
    expect(p.mustAsk({ kind: 'delete' })).toBe(false);
    p.hear('now the other folder', true); // same task
    expect(p.mustAsk({ kind: 'delete' })).toBe(false);
    p.hear('something new', false);
    expect(p.mustAsk({ kind: 'delete' })).toBe(true);
  });

  it('a spoken change lasts one task', () => {
    const p = policy('balanced');
    p.hear('go hands-free', false);
    p.endTask(p.currentTask()); // the end of something older
    p.hear('sort my files', false);
    expect(p.mode()).toBe('handsfree');
    p.hear('be careful', true);
    expect(p.mode()).toBe('careful');
    p.endTask(p.currentTask());
    expect(p.mode()).toBe('balanced');
  });

  it('a late end of a stopped task does not touch the next one', () => {
    const p = policy('balanced');
    const old = p.currentTask();
    p.hear('be careful and clean the list', false);
    p.endTask(old);
    expect(p.mode()).toBe('careful');
  });
});

describe('hearing the choice', () => {
  it.each([
    ['Go hands-free.', 'handsfree', true],
    ['Astra Live, hands free for this task please', 'handsfree', true],
    ['go hands-free and sort my files', 'handsfree', false],
    ['sort my files, go hands-free', 'handsfree', false],
    ["don't ask me again", 'handsfree', true],
    ['be careful', 'careful', true],
    ['ask me before everything', 'careful', true],
    ['switch to balanced mode', 'balanced', true]
  ])('"%s"', (words, mode, whole) => expect(parseAskCommand(words)).toEqual({ mode, whole }));

  it.each([
    "don't go hands-free",
    'type: we work, hands-free',
    'search for hands-free headsets',
    'write an email saying be careful',
    'hands-free kit for my car',
    'make a balanced diet plan'
  ])('is not fooled by "%s"', (words) => expect(parseAskCommand(words)).toBeNull());
});
