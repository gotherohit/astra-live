import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLiveModel, listLiveModels } from '../src/brain/live-check';
import { parseOpenAIServerMessage } from '../src/brain/openai-realtime';

afterEach(() => vi.unstubAllGlobals());

describe('the live model choice', () => {
  const answer = (body: unknown, status = 200) =>
    vi.stubGlobal('fetch', async () => ({ ok: status === 200, status, json: async () => body }));

  it('shows only models that listen, watch and act: tested ones first, no dated copies', async () => {
    answer({
      data: ['gpt-6.1-sol', 'gpt-realtime-3', 'gpt-realtime-mini', 'gpt-realtime', 'gpt-realtime-2025-08-28', 'gpt-realtime-translate', 'gpt-realtime-whisper', 'gpt-4o-transcribe'].map((id) => ({ id }))
    });
    expect((await listLiveModels('openai', 'k')).models).toEqual(['gpt-realtime', 'gpt-realtime-3', 'gpt-realtime-mini']);
    answer({
      models: ['gemini-flash-latest', 'gemini-9-live', 'gemini-live-1', 'gemini-4-live-translate', 'gemini-transcribe-live-1', 'gemini-live-duplex-1'].map((n) => ({ name: `models/${n}` }))
    });
    expect((await listLiveModels('gemini', 'k')).models).toEqual(['gemini-live-1', 'gemini-9-live']);
  });

  it('refuses a model that connects but has another job', async () => {
    expect(await checkLiveModel('openai', 'k', 'gpt-realtime-translate')).toContain('another job');
  });

  it('says why there is no list', async () => {
    expect((await listLiveModels('gemini', null)).error).toContain('key');
    answer({}, 500);
    expect((await listLiveModels('gemini', 'k')).error).toContain('HTTP 500');
  });

  it('is ready only after OpenAI accepted the settings', () => {
    expect(parseOpenAIServerMessage({ type: 'session.created' }).sessionReady).toBeFalsy();
    expect(parseOpenAIServerMessage({ type: 'session.updated' }).sessionReady).toBe(true);
  });
});
