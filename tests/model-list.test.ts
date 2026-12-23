import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { adaptRequest } from '../src/brain/adapt-request';
import { isModelGone, ModelList } from '../src/config/model-list';

const reply = (body: unknown, ok = true) =>
  ({ ok, status: ok ? 200 : 404, text: async () => JSON.stringify(body), json: async () => body }) as Response;
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'astra-live-models-'));

describe('a retired model', () => {
  it('is told apart from a busy service, a wrong key and a refused setting', () => {
    for (const text of [
      'Groq STT HTTP 404: {"error":{"message":"The model `x` does not exist or you do not have access to it."}}',
      'Gemini Live closed before setup: models/x is not found for API version v1beta',
      'OpenAI Realtime closed before ready: invalid_request_error.invalid_model',
      "HTTP 400: The model 'gpt-image-9' does not exist.",
      "The 'x' model is not supported when using Codex with a ChatGPT account.",
      'Claude HTTP 404: {"type":"error","error":{"type":"not_found_error","message":"model: claude-x"}}',
      'HTTP 400: The model `x` has been decommissioned and is no longer supported.'
    ])
      expect(isModelGone(new Error(text)), text).toBe(true);
    for (const text of [
      'OpenAI HTTP 429: quota exceeded for model x',
      'HTTP 401: invalid key',
      'HTTP 503: The model is overloaded',
      "HTTP 400: Unsupported parameter: 'max_tokens' is not supported with this model. unsupported_parameter",
      'fetch failed'
    ])
      expect(isModelGone(new Error(text)), text).toBe(false);
  });

  it('is replaced by the next one, told once, and not tried again', async () => {
    const list = new ModelList();
    list.onSwitch = vi.fn();
    const tried: string[] = [];
    const run = async (model: string) => {
      tried.push(model);
      if (model === 'my-old-model') throw new Error('model_not_found');
      return model;
    };
    expect(await list.use('openai-stt', 'k', run, 'my-old-model')).toBe('gpt-4o-transcribe');
    await list.use('openai-stt', 'k', run, 'my-old-model');
    expect(tried).toEqual(['my-old-model', 'gpt-4o-transcribe', 'gpt-4o-transcribe']);
    expect(list.onSwitch).toHaveBeenCalledOnce();
  });

  it('does not change the model for any other error', async () => {
    const run = vi.fn(async () => Promise.reject(new Error('HTTP 429: quota')));
    await expect(new ModelList().use('openai-stt', 'k', run)).rejects.toThrow('429');
    expect(run).toHaveBeenCalledOnce();
  });

  it('is searched in the provider’s list when all known ones are gone', async () => {
    const get = vi.fn(async () =>
      reply({ data: ['gpt-9-transcribe', 'gpt-10-transcribe', 'gpt-10-transcribe-diarize', 'gpt-10'].map((id) => ({ id })) })
    );
    const run = async (model: string) => (/^gpt-4/.test(model) ? Promise.reject(new Error('model_not_found')) : model);
    expect(await new ModelList(get as never).use('openai-stt', 'k', run)).toBe('gpt-10-transcribe');
  });
});

describe('the list on GitHub', () => {
  const online = { format: 1, models: { 'gemini-live': ['gemini-live-9'], 'openai-stt': ['bad name!'], other: ['x'] } };

  it('is read once a day, kept for offline starts, and the shipped names stay as a backup', async () => {
    const dir = folder();
    const get = vi.fn(async () => reply(online));
    const list = new ModelList(get as never);
    await list.start(dir);
    await list.refresh();
    list.stop();
    expect(get).toHaveBeenCalledOnce();
    expect(list.names('gemini-live').slice(0, 2)).toEqual(['gemini-live-9', 'gemini-live-1']);
    expect(list.names('openai-stt')[0]).toBe('gpt-4o-transcribe');

    const offline = new ModelList(vi.fn(async () => Promise.reject(new Error('offline'))) as never);
    await offline.start(dir);
    offline.stop();
    expect(offline.names('gemini-live')[0]).toBe('gemini-live-9');
    fs.rmSync(dir, { recursive: true });
  });

  it.each([{ format: 2, models: online.models }, 'nonsense', { format: 1 }, null])('is ignored when unreadable: %j', async (body) => {
    const dir = folder();
    const list = new ModelList(vi.fn(async () => reply(body)) as never);
    await list.start(dir);
    list.stop();
    expect(list.names('gemini-live')[0]).toBe('gemini-live-1');
    fs.rmSync(dir, { recursive: true });
  });
});

describe('a setting that a newer model refuses', () => {
  it('is renamed or left out; other errors are not hidden', () => {
    const say = (message: string) => JSON.stringify({ error: { message } });
    const body = { model: 'm', max_tokens: 5, temperature: 0.1 };
    expect(adaptRequest(body, 400, say("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."))).toEqual({ model: 'm', temperature: 0.1, max_completion_tokens: 5 });
    expect(adaptRequest(body, 400, say('`temperature` is deprecated for this model.'))).toEqual({ model: 'm', max_tokens: 5 });
    expect(adaptRequest(body, 400, say('The picture is too large.'))).toBeNull();
    expect(adaptRequest(body, 401, say('temperature unsupported'))).toBeNull();
  });
});
