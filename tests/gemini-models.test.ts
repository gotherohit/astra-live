import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveEffectiveBrainModel } from '../src/brain/byok-brains';
import { isWrongModel, screenModels } from '../src/brain/gemini-models';
import { GeminiVisionBrain } from '../src/brain/vision-brain';

const listed = (...ids: string[]) =>
  ids.map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] }));
const ALL = listed(
  'gemini-transcribe-1', 'gemini-3.5-transcribe', 'gemini-nano-banana-3', 'gemini-3.1-flash-image', 'lyria-4',
  'gemini-3.8-flash-tts', 'gemini-robotics-er-2-preview', 'gemini-omni-1.2-flash', 'gemini-4-carbon',
  'gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-helium', 'gemini-flash-latest'
);
afterEach(() => vi.unstubAllGlobals());

describe('choosing a Gemini model that can see the screen', () => {
  it('leaves out models for speech, pictures and music, and puts quick ones first', () => {
    expect(screenModels(ALL)).toEqual([
      'gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-helium', 'gemini-4-carbon'
    ]);
    expect(screenModels([{ name: 'models/gemini-4-live', supportedGenerationMethods: ['bidiGenerateContent'] }])).toEqual([]);
  });

  it('does not take "gemini" for a "mini" model', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ models: ALL }) }));
    const creds = { geminiApiKey: 'k' } as never;
    expect(await resolveEffectiveBrainModel('gemini-vision', 'auto', creds)).toBe('gemini-flash-latest');
  });

  it('moves on when a model cannot take pictures, but not when the quota is used up', async () => {
    const used: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const model = /models\/([^:?]+):/.exec(url)?.[1];
      if (!model) return { ok: true, json: async () => ({ models: ALL }) };
      used.push(model);
      if (used.length === 1) {
        return { ok: false, status: 400, text: async () => 'Image input modality is not enabled for this model' };
      }
      return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'All done' }] } }] }) };
    });
    const brain = new GeminiVisionBrain('k', 'gemini-transcribe-1');
    const callbacks = {
      captureObservation: async () => ({ frame: { jpegBase64: 'x' }, contextText: '' }),
      onStatus: () => {}
    } as never;
    expect(await brain.runGoal('hi', callbacks, new AbortController().signal)).toBe('All done');
    expect(used).toEqual(['gemini-transcribe-1', 'gemini-flash-latest']);
    expect(isWrongModel(429, 'quota')).toBe(false);
  });
});
