import { describe, expect, it, vi } from 'vitest';
import { matchFastLocalIntent } from '../src/brain/fast-intent';
import {
  buildVocabulary,
  isVocabularyEcho,
  judgeTurn,
  SttFallbackClient,
  TurnListener,
  type TurnListenerOptions
} from '../src/stt';

const RATE = 16000;

/** Sound at a given RMS level. `syllables` adds the dips real speech has. */
function sound(ms: number, level: number, syllables = false, seed = 7): Uint8Array {
  const out = new Int16Array((RATE * ms) / 1000);
  let r = seed;
  for (let i = 0; i < out.length; i++) {
    r = (r * 1103515245 + 12345) & 0x7fffffff;
    const noise = (r / 0x7fffffff) * 2 - 1;
    const envelope = syllables && Math.floor(i / (RATE * 0.02)) % 10 >= 8 ? 0.02 : 1;
    out[i] = noise * Math.sqrt(3) * level * envelope * 32767;
  }
  return new Uint8Array(out.buffer);
}
const speech = (ms: number, level = 0.08) => sound(ms, level, true);
const quiet = (ms: number, level = 0.0005) => sound(ms, level);
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

function harness(over: Partial<TurnListenerOptions> = {}) {
  const finals: string[] = [];
  const listener = new TurnListener({
    transcribe: async () => 'find a hotel in Coorg',
    drafts: true,
    isLocalCommand: (t) => matchFastLocalIntent(t) !== null,
    onFinal: (t) => finals.push(t),
    ...over
  });
  /** Feeds audio in real 20 ms steps and lets promises settle after each. */
  const feed = async (pcm: Uint8Array): Promise<void> => {
    for (let i = 0; i < pcm.byteLength; i += 640) {
      listener.push(pcm.subarray(i, i + 640));
      await Promise.resolve();
      await new Promise((r) => setImmediate(r));
    }
  };
  /** Milliseconds of quiet until the request is delivered. */
  const quietUntilFinal = async (level?: number): Promise<number> => {
    const before = finals.length;
    for (let ms = 20; ms <= 14000; ms += 20) {
      await feed(quiet(20, level));
      if (finals.length > before) return ms;
    }
    return Infinity;
  };
  return { listener, finals, feed, quietUntilFinal };
}

describe('TurnListener: when is a request finished?', () => {
  it('waits by meaning: short for a command, long for an unfinished sentence', async () => {
    const waits: number[] = [];
    for (const text of ['scroll down', 'find a hotel in Coorg', 'open Chrome and']) {
      const h = harness({ transcribe: async () => text });
      await h.feed(concat(quiet(1200), speech(900)));
      waits.push(await h.quietUntilFinal());
      expect(h.finals).toEqual([text]);
    }
    expect(waits[0]).toBeLessThanOrEqual(360);
    expect(waits[1]).toBeGreaterThan(600);
    expect(waits[1]).toBeLessThanOrEqual(700);
    expect(waits[2]).toBeGreaterThanOrEqual(1480);
  });

  it('does not cut a sentence because its draft was still being transcribed', async () => {
    // The answer takes longer than the normal wait.
    let answer: (text: string) => void = () => {};
    const h = harness({ transcribe: () => new Promise((r) => (answer = r)) });
    await h.feed(concat(quiet(1200), speech(900), quiet(800)));
    answer('open Chrome and');
    await h.feed(quiet(200));
    expect(h.finals).toEqual([]);
    await h.feed(concat(speech(900), quiet(300)));
    answer('open Chrome and search for hotels');
    await h.quietUntilFinal();
    expect(h.finals).toEqual(['open Chrome and search for hotels']);
  });

  it('hears the first words while the speaker is still talking, and then stops looking', async () => {
    const seen: string[] = [];
    let asked = 0;
    const h = harness({
      transcribe: async () => (++asked === 1 ? 'open Chrome' : 'open Chrome and'),
      wantsEarlyWords: (text) => text === 'open Chrome',
      onPartial: (text) => seen.push(text)
    });
    await h.feed(concat(quiet(1200), speech(3000)));
    expect(seen.slice(0, 2)).toEqual(['open Chrome', 'open Chrome and']);
    expect(h.finals).toEqual([]);
  });

  it('throws a draft away when the speaker goes on, and transcribes the whole sentence', async () => {
    const heard: number[] = [];
    const h = harness({
      transcribe: async (pcm) => {
        heard.push(pcm.byteLength);
        return heard.length === 1 ? 'open Chrome and' : 'open Chrome and search for Coorg';
      }
    });
    await h.feed(concat(quiet(1200), speech(800), quiet(500), speech(800)));
    await h.quietUntilFinal();
    expect(h.finals).toEqual(['open Chrome and search for Coorg']);
    expect(heard[heard.length - 1]).toBeGreaterThan(heard[0] + (RATE * 2 * 1200) / 1000);
  });

  it('delivers every request, in order, while earlier ones are still being transcribed', async () => {
    let calls = 0;
    const h = harness({
      drafts: false,
      transcribe: (_pcm) => {
        const n = ++calls;
        return new Promise((r) => setTimeout(() => r(`request ${n}`), n === 1 ? 300 : 5));
      }
    });
    await h.feed(concat(quiet(1200), speech(700), quiet(800), speech(700), quiet(800)));
    await vi.waitFor(() => expect(h.finals).toHaveLength(2), 2000);
    expect(h.finals).toEqual(['request 1', 'request 2']);
  });

  it('keeps the sound just before speech was detected', async () => {
    let bytes = 0;
    const h = harness({
      drafts: false,
      transcribe: async (pcm) => {
        bytes = pcm.byteLength;
        return 'ok then do it';
      }
    });
    await h.feed(concat(quiet(1200), speech(600), quiet(700)));
    const ms = (bytes / 2 / RATE) * 1000;
    expect(ms).toBeGreaterThanOrEqual(600 + 640 + 200);
  });

  it('finishes when a steady fan starts after speech, instead of recording it for 12 s', async () => {
    const h = harness();
    await h.feed(concat(quiet(1200), speech(900)));
    expect(await h.quietUntilFinal(0.02)).toBeLessThanOrEqual(3000);
  });

  it('hears a soft voice, and ignores key taps and steady noise', async () => {
    const soft = harness();
    await soft.feed(concat(quiet(1200), speech(700, 0.008)));
    await soft.quietUntilFinal();
    expect(soft.finals).toHaveLength(1);

    const start = vi.fn();
    const taps = harness({ onSpeechStart: start });
    for (let i = 0; i < 12; i++) await taps.feed(concat(quiet(180), sound(20, 0.2)));
    expect(start).not.toHaveBeenCalled();

    const late = harness({ onSpeechStart: start });
    await late.feed(sound(3000, 0.004));
    start.mockClear();
    await late.feed(sound(3000, 0.004));
    expect(start).not.toHaveBeenCalled();
  });

  it('says so when it heard a voice but no words, and when the microphone is dead', async () => {
    const onUnheard = vi.fn();
    const h = harness({ transcribe: async () => null, onUnheard });
    await h.feed(concat(quiet(1200), speech(900), quiet(900)));
    expect(onUnheard).toHaveBeenCalledTimes(1);

    const onDeadMic = vi.fn();
    const dead = harness({ onDeadMic });
    await dead.feed(new Uint8Array(RATE * 2 * 6));
    expect(onDeadMic).toHaveBeenCalledTimes(1);
  });

  it('reports a failed recognition once and still handles the next request', async () => {
    let calls = 0;
    const onError = vi.fn();
    const h = harness({
      drafts: false,
      onError,
      transcribe: async () => {
        if (++calls === 1) throw new Error('offline');
        return 'second one works';
      }
    });
    await h.feed(concat(quiet(1200), speech(700), quiet(800), speech(700), quiet(800)));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(h.finals).toEqual(['second one works']);
  });

  it('delivers nothing after a reset', async () => {
    const h = harness({
      drafts: false,
      transcribe: () => new Promise((r) => setTimeout(() => r('too late'), 30))
    });
    await h.feed(concat(quiet(1200), speech(700), quiet(700)));
    h.listener.reset();
    await new Promise((r) => setTimeout(r, 60));
    expect(h.finals).toEqual([]);
  });
});

describe('judgeTurn', () => {
  const local = (t: string) => matchFastLocalIntent(t) !== null;
  it.each([
    ['Stop.', 'complete'],
    ['Yes', 'complete'],
    ['Open Chrome.', 'complete'],
    ['Open Chrome and', 'unfinished'],
    ['search for', 'unfinished'],
    ['Open', 'unfinished'],
    ['go to the', 'unfinished'],
    ['find hotels,', 'unfinished'],
    ['log in', 'unknown'],
    ['turn the lights on', 'unknown'],
    ['what does this', 'unfinished'],
    ['close this', 'unknown'],
    ['what is the weather like', 'unknown'],
    ['Search for flights to Goa', 'unknown'],
    ['', 'unknown']
  ])('%s -> %s', (text, expected) => {
    expect(judgeTurn(text, local)).toBe(expected);
  });
});

describe('recognition request', () => {
  it('sends vocabulary, drops its echo, and keeps window titles out of the default list', async () => {
    const vocab = buildVocabulary(['Goa trip - Google Chrome', 'budget.xlsx']);
    expect(vocab).toContain('Goa trip');
    expect(buildVocabulary()).not.toContain('Goa trip');
    expect(isVocabularyEcho('Chrome, Edge, Notepad, VS Code', vocab)).toBe(true);
    expect(isVocabularyEcho('open Chrome', vocab)).toBe(false);

    let prompt: unknown;
    const fetchMock = vi.fn(async (_url: string, init: { body: FormData }) => {
      prompt = init.body.get('prompt');
      return { ok: true, json: async () => ({ text: 'open the budget' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const client = new SttFallbackClient({ backend: 'whisper-local', vocabulary: () => vocab });
      // Soft speech followed by a long pause: its average level is very low.
      const pcm = concat(speech(500, 0.008), quiet(1500));
      expect(await client.transcribePcm16(pcm)).toBe('open the budget');
      expect(prompt).toBe(vocab);
      expect(await client.transcribePcm16(quiet(1000))).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('short recognition window of the local model', () => {
  const speech = new Uint8Array(new Int16Array(16000).map((_, i) => Math.round(8000 * Math.sin(i / 8))).buffer);
  const ask = async (model: string, replies: string[]) => {
    const windows: Array<string | null> = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: FormData }) => {
      windows.push(init.body.get('audio_ctx') as string | null);
      return { ok: true, json: async () => ({ text: replies.shift() }) };
    });
    try {
      const client = new SttFallbackClient({ backend: 'whisper-local', localModel: () => model });
      return { text: await client.transcribePcm16(speech), windows };
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('is used for base and larger, and never for tiny or unknown models', async () => {
    expect((await ask('ggml-base.en.bin', ['Open Notepad.'])).windows).toEqual(['512']);
    expect((await ask('ggml-tiny.en.bin', ['Open Notepad.'])).windows).toEqual([null]);
    expect((await ask('', ['Open Notepad.'])).windows).toEqual([null]);
  });

  it('listens again with the full window when the text repeats or is empty', async () => {
    for (const bad of ['Open Notepad. Open Notepad. Open Notepad.', '']) {
      const res = await ask('ggml-base.en.bin', [bad, 'Open Notepad.']);
      expect(res).toEqual({ text: 'Open Notepad.', windows: ['512', null] });
    }
  });
});
