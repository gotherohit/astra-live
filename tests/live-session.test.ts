import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ screen: {}, shell: {} }));

import { OpenAIRealtimeClient } from '../src/brain/openai-realtime';
import { LiveSessionManager } from '../src/brain/live-session';

function setup() {
  const captions: string[] = [];
  const answers: boolean[] = [];
  const state = { approval: false, drawing: false, question: null as string | null, asks: [] as boolean[], since: 0 };
  const overlay = new Proxy(
    {
      hasPendingApproval: () => state.approval,
      hasPendingClarification: () => false,
      openCard: () => (state.approval ? { id: 'card', since: state.since } : null),
      hasDrawing: () => state.drawing,
      clearDrawing: () => (state.drawing = false),
      askToCloseDrawing: (ask: boolean) => state.asks.push(ask),
      hasQuestion: () => state.question !== null,
      showQuestion: (q: string | null) => (state.question = q),
      resolvePendingApproval: (ok: boolean) => {
        answers.push(ok);
        state.approval = false;
      },
      showCaption: (c: { text: string }) => captions.push(c.text)
    } as Record<string, unknown>,
    { get: (t, k: string) => t[k] ?? (() => {}) }
  );
  const session = new LiveSessionManager({
    driver: {} as never,
    capture: { wake: () => {}, sleep: () => {} } as never,
    overlay: overlay as never,
    onStateChange: () => {},
    onAudioOutput: () => {},
    onAudioStop: () => {},
    onSpeakingChange: () => {},
    onSessionClosed: () => {}
  });
  const planner = (session as unknown as { planner: { runTask: unknown; stop: unknown } }).planner;
  const goals: string[] = [];
  planner.runTask = async (goal: string) => {
    goals.push(goal);
    return goals.length > 1 ? null : 'done';
  };
  const stop = vi.fn();
  planner.stop = stop;
  const say = async (text: string) => {
    (session as unknown as { handleSttTranscript: (...a: unknown[]) => void }).handleSttTranscript(
      text,
      'Local Whisper',
      'chatgpt-sub',
      {}
    );
    await new Promise((r) => setImmediate(r));
  };
  return { session, state, answers, captions, goals, stop, say };
}

describe('the live audio and video model', () => {
  function live() {
    const sent: Array<{ callId: string; ok: boolean; message: string }> = [];
    const log: string[] = [];
    const t = setup();
    const inner = t.session as unknown as {
      client: unknown;
      brainMode: string;
      executor: { execute: unknown };
      handleToolCall: (c: { callId: string; name: string; args: object }) => Promise<void>;
    };
    inner.brainMode = 'direct';
    inner.client = { isConnected: () => true, sendToolResult: (r: never) => sent.push(r), provider: 'gemini' };
    inner.executor.execute = async (c: { callId: string; name: string }, signal: AbortSignal) => {
      log.push(`start ${c.callId}`);
      await new Promise((r) => setTimeout(r, 30));
      log.push(`${signal.aborted ? 'aborted' : 'end'} ${c.callId}`);
      return { callId: c.callId, name: c.name, ok: !signal.aborted, message: 'ok' };
    };
    return { ...t, sent, log, call: (callId: string, name = 'click', args = {}) => inner.handleToolCall({ callId, name, args }) };
  }

  it('runs several actions one after the other, and answers each', async () => {
    const t = live();
    await Promise.all([t.call('a'), t.call('b')]);
    expect(t.log).toEqual(['start a', 'end a', 'start b', 'end b']);
    expect(t.sent.map((r) => [r.callId, r.ok])).toEqual([['a', true], ['b', true]]);
  });

  it('does not carry on with waiting actions after one failed', async () => {
    const t = live();
    const ran: string[] = [];
    (t.session as unknown as { executor: { execute: unknown } }).executor.execute = async (c: { callId: string; name: string }) => {
      ran.push(c.callId);
      await new Promise((r) => setTimeout(r, 10));
      return { callId: c.callId, name: c.name, ok: c.callId !== 'a', message: '' };
    };
    await Promise.all([t.call('a'), t.call('b', 'type_text')]);
    expect(ran).toEqual(['a']);
    expect(t.sent.map((r) => r.ok)).toEqual([false, false]);
    await t.call('c');
    expect(ran).toEqual(['a', 'c']);
  });

  it('stops running and waiting actions together', async () => {
    const t = live();
    const both = [t.call('a'), t.call('b')];
    await new Promise((r) => setTimeout(r, 10));
    t.session.abortCurrentAction();
    await Promise.all(both);
    expect(t.log).toContain('aborted a');
    expect(t.log).not.toContain('end b');
  });

  it('gives a request to the brain when the model hears it and does nothing', async () => {
    const t = live();
    const inner = t.session as unknown as { creds: object; rescue: (s: string) => void };
    inner.creds = {};
    inner.rescue('Thanks, that was nice.');
    inner.rescue('He said open the door later.');
    expect(t.goals).toEqual([]);
    inner.rescue('And draw a real looking image of a person.');
    expect(t.goals).toEqual(['draw a real looking image of a person.']);
  });

  it('does not run a request again when the model only reacts to our receipt', async () => {
    const t = live();
    const inner = t.session as unknown as { creds: object; liveCallbacks: () => { onTurnComplete: () => void; onInputTranscript: (s: string) => void } };
    inner.creds = {};
    const cb = inner.liveCallbacks();
    await t.call('a', 'run_task', { goal: 'add a row' });
    await t.call('b', 'run_task', { goal: 'and save it' }); // the same turn: a second request
    cb.onTurnComplete();
    await t.call('c', 'steer_task', { instruction: 'Add one row.' });
    expect(t.goals).toEqual(['add a row', 'and save it']);
    expect(t.sent).toHaveLength(3);
    expect(t.sent.every((r) => (r as { quiet?: boolean }).quiet)).toBe(true);
    cb.onInputTranscript('add a row'); // the user really says it again
    await t.call('d', 'run_task', { goal: 'add a row' });
    expect(t.goals).toHaveLength(3);
  });

  it('hands a long job to the careful brain', async () => {
    const t = live();
    (t.session as unknown as { creds: object }).creds = {};
    await t.call('a', 'run_task', { goal: 'compare three hotels' });
    expect(t.goals).toEqual(['compare three hotels']);
    expect(t.sent[0]).toMatchObject({ ok: true });
  });
});

describe('OpenAI Realtime', () => {
  it('asks for one response at a time, and only when all results are in', () => {
    const client = new OpenAIRealtimeClient({ apiKey: 'k', model: 'm', voiceRepliesEnabled: false, callbacks: {} as never });
    const types: string[] = [];
    const inner = client as unknown as { ws: unknown; ready: boolean; openCalls: Set<string>; responding: boolean; respondWhenPossible: () => void };
    inner.ws = { readyState: 1, send: (m: string) => types.push(JSON.parse(m).type), close: () => {} };
    inner.ready = true;
    inner.responding = true; // the model is still speaking
    inner.openCalls.add('a').add('b');
    const result = { name: 'click', ok: true, message: '' };
    client.sendToolResult({ ...result, callId: 'a' });
    client.sendToolResult({ ...result, callId: 'b' });
    expect(types).not.toContain('response.create');
    inner.responding = false;
    inner.respondWhenPossible();
    expect(types.filter((t) => t === 'response.create')).toHaveLength(1);
  });

  it('does not ask for a response after a mere receipt', () => {
    const client = new OpenAIRealtimeClient({ apiKey: 'k', model: 'm', voiceRepliesEnabled: false, callbacks: {} as never });
    const types: string[] = [];
    Object.assign(client, { ready: true, ws: { readyState: 1, send: (m: string) => types.push(JSON.parse(m).type), close: () => {} } });
    client.sendToolResult({ callId: 'a', name: 'run_task', ok: true, message: '', quiet: true });
    expect(types).toEqual(['conversation.item.create']);
  });

  it('keeps only the newest pictures', () => {
    const client = new OpenAIRealtimeClient({ apiKey: 'k', model: 'm', voiceRepliesEnabled: false, callbacks: {} as never });
    const types: string[] = [];
    Object.assign(client, { ready: true, ws: { readyState: 1, send: (m: string) => types.push(JSON.parse(m).type), close: () => {} } });
    for (let i = 0; i < 5; i++) client.sendScreenFrame({ jpegBase64: 'x' } as never);
    expect(types.filter((t) => t === 'conversation.item.delete')).toHaveLength(2);
  });
});

describe('spoken replies in live mode', () => {
  type Live = { onInputTranscript: (t: string) => void; onTextOutput: (t: string) => void; onTurnComplete: () => void };
  async function talk() {
    const t = setup();
    const inner = t.session as unknown as { liveCallbacks: () => Live; client: unknown };
    inner.client = { isConnected: () => true, sendToolResult: () => {}, provider: 'gemini' };
    return { ...t, live: inner.liveCallbacks() };
  }
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('approves with words that arrive in pieces, after a short pause', async () => {
    const t = await talk();
    Object.assign(t.state, { approval: true, since: Date.now() - 3000 });
    t.live.onInputTranscript('Yeah, app');
    t.live.onInputTranscript('rove this task.');
    expect(t.answers).toEqual([]);
    vi.advanceTimersByTime(800);
    expect(t.answers).toEqual([true]);
  });

  it('refuses the card, and lets the model pass on what to do in its place', async () => {
    const t = await talk();
    const inner = t.session as unknown as {
      creds: object;
      liveCallbacks: () => { onToolCall: (c: { callId: string; name: string; args: object }) => void };
    };
    inner.creds = {};
    Object.assign(t.state, { approval: true, since: Date.now() - 3000 });
    t.live.onInputTranscript('Not approved. Use your own manually and paint to draw.');
    inner.liveCallbacks().onToolCall({ callId: 'a', name: 'steer_task', args: { instruction: 'Paint it by hand.' } });
    expect([t.answers, t.goals]).toEqual([[false], ['Paint it by hand.']]);
  });

  it('does not take words from before the card as an answer', async () => {
    const t = await talk();
    t.live.onInputTranscript('Send the mail to Dana. Yes. ');
    Object.assign(t.state, { approval: true, since: Date.now() });
    t.live.onInputTranscript('Okay.');
    vi.advanceTimersByTime(2000);
    expect(t.answers).toEqual([]);
    t.live.onInputTranscript('Yes');
    vi.advanceTimersByTime(800);
    expect(t.answers).toEqual([true]);
  });

  it('keeps a question on the screen until the user speaks', async () => {
    const t = await talk();
    t.live.onTextOutput('Which date do you want?');
    t.live.onTurnComplete();
    vi.advanceTimersByTime(60000);
    expect(t.state.question).toBe('Which date do you want?');
    t.live.onInputTranscript('Mon');
    expect(t.state.question).toBeNull();
  });

  it('closes a drawing on request, and asks when the user seems done', async () => {
    const t = await talk();
    t.state.drawing = true;
    t.live.onInputTranscript('Close Chrome');
    vi.advanceTimersByTime(800);
    expect(t.state.drawing).toBe(true);
    t.live.onTurnComplete();
    t.live.onInputTranscript('Okay, got it.');
    vi.advanceTimersByTime(800);
    expect([t.state.asks, t.state.drawing]).toEqual([[true], true]);
    t.live.onInputTranscript('Yes.');
    vi.advanceTimersByTime(800);
    expect(t.state.drawing).toBe(false);
    t.state.drawing = true;
    t.live.onInputTranscript('okay close it');
    vi.advanceTimersByTime(800);
    expect(t.state.drawing).toBe(false);
  });
});

describe('what spoken words do', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('answers an approval card only with a plain yes or no', async () => {
    t.state.approval = true;
    await t.say('Yesterday I saw a nice one');
    expect([t.answers, t.goals]).toEqual([[], []]);
    await t.say('Yes.');
    expect([t.answers, t.goals]).toEqual([[true], []]);
  });

  it('refuses the action and passes the correction on', async () => {
    t.state.approval = true;
    await t.say("No, don't send it, change Friday to Monday");
    expect(t.answers).toEqual([false]);
    expect(t.goals).toEqual(["No, don't send it, change Friday to Monday"]);
  });

  it('accepts the same request twice, and says when words joined a running task', async () => {
    await t.say('scroll down');
    await t.say('scroll down');
    expect(t.goals).toEqual(['scroll down', 'scroll down']);
    expect(t.captions.some((c) => c.startsWith('Added:'))).toBe(true);
  });

  it('stops at once on "stop"', async () => {
    await t.say('Stop.');
    expect(t.stop).toHaveBeenCalled();
    expect(t.goals).toEqual([]);
  });
});
