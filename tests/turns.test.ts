import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ screen: {}, shell: {} }));
vi.mock('../src/driver/windows-win32', () => ({
  getWorkingWindow: () => ({ hwnd: 1, title: 'Shop - Google Chrome' }),
  getActiveWindowTitle: () => 'Shop',
  listOpenWindows: () => []
}));

import { CodexBrainClient } from '../src/brain/codex-brain';
import { findEarlyAction, mayStillStartEarly } from '../src/brain/early-start';
import { matchFastLocalIntent, matchSiteSearch } from '../src/brain/fast-intent';
import { soundsUnfinished, TaskPlanner } from '../src/brain/task-planner';
import type { ToolCallRequest, ToolExecutionResult } from '../src/brain/types';

const clients: CodexBrainClient[] = [];
function fakeCodex(): CodexBrainClient {
  const client = new CodexBrainClient(() => ({
    program: process.execPath,
    args: [path.join(__dirname, 'fixtures', 'fake-codex.mjs')]
  }));
  clients.push(client);
  return client;
}
afterEach(() => {
  clients.splice(0).forEach((c) => c.close());
  vi.unstubAllGlobals();
});

const frame = { jpegBase64: 'x' } as never;

function makePlanner(tool?: (call: ToolCallRequest) => Promise<Partial<ToolExecutionResult>>) {
  const calls: ToolCallRequest[] = [];
  const planner: TaskPlanner = new TaskPlanner(
    {
      capture: { wake: () => {}, getMonitorNumberForRect: () => 1 } as never,
      uiMap: { startTask: () => {} } as never,
      executor: {
        reset: () => {}, newRequest: () => {}, describeDrawing: () => '',
        observe: async () => ({ frame, hints: '' }),
        execute: async (call) => {
          calls.push(call);
          const res = await tool?.(call);
          return { callId: call.callId, name: call.name, ok: true, message: 'did it', postFrame: frame, ...res };
        }
      },
      onStatus: () => {},
      onActivityUpdate: () => {}
    },
    fakeCodex()
  );
  return { planner, calls };
}
const creds = { codexBrainModel: 'auto', openaiApiKey: 'k', openaiBrainModel: 'm' } as never;

describe('goals on the ChatGPT brain', () => {
  it('answers a short question beside a running goal without disturbing it', async () => {
    const codex = fakeCodex();
    const callbacks = { executeTool: async () => ({}) as never, captureObservation: async () => ({ frame, contextText: '' }), onStatus: () => {} };
    const goal = codex.runGoal('SLOW', callbacks, new AbortController().signal, 'big');
    const answer = await codex.ask('Is it yes?', AbortSignal.timeout(5000));
    expect(answer).toMatch(/^t\d+:small-mini got: Is it yes\?$/);
    expect(await goal).toBe('slow done');
    await expect(codex.ask('HANG', AbortSignal.timeout(50))).rejects.toThrow('no answer');
    await expect(codex.ask('FAIL', AbortSignal.timeout(5000))).rejects.toThrow('no answer');
  });

  it('uses a clean thread per goal and mentions earlier goals only as background', async () => {
    const { planner } = makePlanner();
    const first = await planner.runTask('find the blue shirt', 'chatgpt-sub', creds);
    const second = await planner.runTask('what is its price', 'chatgpt-sub', creds);
    expect(first).toMatch(/^t1:small-mini got: User goal: find the blue shirt/);
    expect(second).toMatch(/^t2:small-mini/);
    expect(second).toContain('- "find the blue shirt" ->');
  });

  it('still knows what was agreed at the start after many short requests', async () => {
    const { planner } = makePlanner();
    await planner.runTask('we take turns, you are the second player', 'chatgpt-sub', creds);
    for (const move of ['one', 'two', 'three', 'four', 'four', 'four', 'four', 'five']) await planner.runTask(move, 'chatgpt-sub', creds);
    const last = await planner.runTask('six', 'chatgpt-sub', creds);
    expect(last).toContain('- "we take turns, you are the second player" ->');
    expect(last!.split('- "four"')).toHaveLength(2);
  });

  it('adds what the user says to the running goal instead of restarting it', async () => {
    let release = () => {};
    const { planner, calls } = makePlanner(async () => {
      await new Promise<void>((r) => (release = r));
      return {};
    });
    const running = planner.runTask('STEER buy a shirt', 'chatgpt-sub', creds);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await planner.runTask('make it red', 'chatgpt-sub', creds)).toBeNull();
    expect(planner.hasNewWords()).toBe(true); // a batch would pause here
    release();
    expect(await running).toBe('steered: make it red');
    expect(planner.isRunning()).toBe(false);
    expect(await planner.runTask('next', 'chatgpt-sub', creds)).toContain('then the user said: make it red');
  });

  it('is not ended by a late event of the goal that was stopped before it', async () => {
    const { planner } = makePlanner();
    const old = planner.runTask('HANG', 'chatgpt-sub', creds);
    await new Promise((r) => setTimeout(r, 400));
    planner.stop();
    const next = planner.runTask('SLOW', 'chatgpt-sub', creds);
    expect(await old).toBe('Aborted');
    expect(await next).toBe('slow done');
  });

  it('reports a failed turn, and can run the next goal', async () => {
    const { planner } = makePlanner();
    await expect(planner.runTask('FAIL', 'chatgpt-sub', creds)).rejects.toThrow('limit reached');
    expect(await planner.runTask('hello', 'chatgpt-sub', creds)).toContain('got: User goal: hello');
  });

  it('runs two tool calls one after the other', async () => {
    let busy = 0;
    let most = 0;
    const { planner } = makePlanner(async (call) => {
      most = Math.max(most, ++busy);
      await new Promise((r) => setTimeout(r, 20));
      busy--;
      return { message: String(call.args.label) };
    });
    expect(await planner.runTask('TWO', 'chatgpt-sub', creds)).toBe('a,b');
    expect(most).toBe(1);
  });

  it('changes the model without starting the server again', async () => {
    const client = fakeCodex();
    const cb = { executeTool: vi.fn(), captureObservation: async () => ({ frame, contextText: '' }), onStatus: () => {} };
    const signal = new AbortController().signal;
    await client.prepare('auto');
    expect(await client.runGoal('x', cb, signal, 'big')).toMatch(/^t2:big/);
  });
});

describe('being quick', () => {
  it('ends the task when a batch did everything, without asking the model again', async () => {
    const { planner } = makePlanner(async () => ({ finished: 'Typed hello' }));
    const startedAt = Date.now();
    expect(await planner.runTask('BATCH', 'chatgpt-sub', creds)).toBe('Typed hello');
    expect(Date.now() - startedAt).toBeLessThan(2500);
    expect(await planner.runTask('hello', 'chatgpt-sub', creds)).toContain('- "BATCH" -> Typed hello');
  });

  it('sends a model that says "not all done" back to work, then to the stronger one', async () => {
    const { planner } = makePlanner();
    const answer = await planner.runTask('HALF THEN ALL', 'chatgpt-sub', creds);
    expect(answer).toContain('Not finished: delete the rest. The request was: HALF THEN ALL');

    const statuses: string[] = [];
    const other = makePlanner();
    (other.planner as unknown as { deps: { onStatus: (s: string) => void } }).deps.onStatus = (s) => statuses.push(s);
    expect(await other.planner.runTask('HALF', 'chatgpt-sub', creds)).toContain('Not finished');
    expect(statuses).toContain('Taking a closer look…');
  });

  it('gives a goal to the stronger model when the fast one keeps failing', async () => {
    const { planner, calls } = makePlanner(async () => ({ ok: false, message: 'Not clicked' }));
    const answer = await planner.runTask('STUCK here', 'chatgpt-sub', creds);
    expect(calls).toHaveLength(2);
    expect(answer).toMatch(/^t\d+:big got: User goal: STUCK here/);
    expect(answer).toContain('- click: nope: failed');
  });

  it('uses only the chosen model when "Fast model first" is off', async () => {
    const { planner } = makePlanner();
    const off = { codexBrainModel: 'big', fastModelFirst: false } as never;
    expect(await planner.runTask('hello', 'chatgpt-sub', off)).toMatch(/^t\d+:big/);
  });

  it('does not repeat what it started while the user was talking', async () => {
    const { planner, calls } = makePlanner();
    const early = findEarlyAction('Open Chrome and');
    expect(planner.startEarly(early!)).toBe(true);
    expect(planner.startEarly(early!)).toBe(false);
    const answer = await planner.runTask('Open Chrome and read the news', 'chatgpt-sub', creds);
    expect(answer).toContain('Astra Live already did this while the user was still speaking: open_app: chrome');
    expect(calls).toHaveLength(1);

    planner.startEarly(findEarlyAction('Open Chrome and')!);
    expect(await planner.runTask('open chrome', 'chatgpt-sub', creds)).toBe('Done');
    expect(calls).toHaveLength(2);
  });

  it('starts only certain, harmless things early', () => {
    const app = (t: string) => findEarlyAction(t)?.args;
    expect(app('Open Chrome and')).toEqual({ app_name: 'chrome' });
    expect(app('Can you open Chrome and...')).toEqual({ app_name: 'chrome' });
    expect(app('Open YouTube and play')).toEqual({ url: 'https://www.youtube.com' });
    for (const text of [
      'Open Chrome', // more may follow: "Open Chrome settings"
      'Open Chrome,',
      'Open Chrome, no, Edge',
      'Open YouTube and', // a search opens the results directly
      'Open YouTube and search for',
      'Open notepad plus plus and',
      "Don't open Chrome and",
      'Open PowerShell and delete',
      'Send the mail and',
      'Close Chrome and'
    ]) {
      expect(app(text), text).toBeUndefined();
    }
    expect(['', 'Open', 'Open Chrome', 'Open YouTube and'].map(mayStillStartEarly)).toEqual([true, true, true, true]);
    expect(['Open Chrome and', 'Find me a hotel'].map(mayStillStartEarly)).toEqual([false, false]);
  });

  it('opens a search on a named site without a model', () => {
    const url = (t: string) => matchSiteSearch(t)?.args;
    expect(url('Open Chrome and search for hotels in Goa.')).toEqual({
      url: 'https://www.google.com/search?q=hotels%20in%20Goa',
      browser: 'chrome'
    });
    expect(url('Open YouTube and search for lofi music')?.url).toContain('search_query=lofi%20music');
    expect(url('search for AC/DC on YouTube')?.url).toContain('AC%2FDC');
    for (const text of [
      'search for hotels', // maybe the search box in front
      'Open Chrome and search for hotels and book the cheapest',
      'Open Chrome and search for lofi on YouTube',
      'Open Notepad and search for hello'
    ]) {
      expect(url(text), text).toBeUndefined();
    }
  });
});

describe('goals on an API brain', () => {
  it('delivers words with the next tool result, and runs words that came too late', async () => {
    const bodies: Array<{ input: Array<{ type?: string; output?: unknown }> }> = [];
    let late: Promise<string | null> | null = null;
    const { planner } = makePlanner(async () => {
      expect(await planner.runTask('use Goibibo instead', 'openai-api', creds)).toBeNull();
      return {};
    });
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      const n = bodies.length;
      if (n === 2) late = planner.runTask('and sort by price', 'openai-api', creds);
      const item =
        n === 1
          ? { type: 'function_call', call_id: '1', name: 'click', arguments: '{"element_id":1,"label":"x"}' }
          : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${n}` }] };
      return { ok: true, json: async () => ({ output: [item] }) };
    });
    expect(await planner.runTask('book a hotel', 'openai-api', creds)).toBe('answer 3');
    expect(await late).toBeNull();

    const code = /\[USER ([0-9a-f]{8})\]/.exec(JSON.stringify(bodies[0].input))?.[1];
    const toolResult = bodies[1].input.find((m) => m.type === 'function_call_output');
    expect(String(toolResult?.output)).toContain(`[USER ${code}] use Goibibo instead`);
    expect(JSON.stringify(bodies[2].input[0])).toContain('and sort by price');
  });
});

describe('instant commands', () => {
  it('runs every repeated command', async () => {
    const { planner, calls } = makePlanner();
    await Promise.all([1, 2, 3].map(() => planner.runTask('scroll down', 'chatgpt-sub', creds)));
    expect(calls.map((c) => c.name)).toEqual(['scroll', 'scroll', 'scroll']);
  });

  it('knows more ways to scroll, and browser keys only in a browser', () => {
    const args = (t: string, w?: string) => matchFastLocalIntent(t, w)?.args;
    expect(args('Scroll down a bit.')).toEqual({ delta_y: 2 });
    expect(args('scroll up')).toEqual({ delta_y: -5 });
    expect(args('go back', 'News - Google Chrome')).toMatchObject({ keys: ['alt', 'left'] });
    expect(args('go back', 'notes.txt - Notepad')).toBeUndefined();
    expect(args('scroll down and click buy')).toBeUndefined();
  });
});

describe('a quick model that gives up', () => {
  it('is told apart from one that finished', () => {
    for (const said of [
      'I couldn’t verify the moves, so I stopped.',
      'I couldn’t reliably read the full list, so I haven’t entered an answer.',
      'Applied the settings; Hindi selection couldn’t be verified.',
      'I was unable to open it.',
      'I attempted the edit, but couldn’t verify the result.'
    ]) {
      expect(soundsUnfinished(said), said).toBe(true);
    }
    for (const said of ['Done.', 'Opened Chrome.', 'The shop can’t deliver on Sunday.', 'Typed "I can" in Notepad.']) {
      expect(soundsUnfinished(said), said).toBe(false);
    }
  });
});
