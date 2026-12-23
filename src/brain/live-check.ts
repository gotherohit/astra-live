import { isModelGone, modelList } from '../config/model-list';
import { GeminiLiveClient } from './gemini-live';
import { OpenAIRealtimeClient } from './openai-realtime';

export type LiveProvider = 'gemini' | 'openai';

const ROLE = { gemini: 'gemini-live', openai: 'openai-realtime' } as const;
const NAME = { gemini: 'Gemini', openai: 'OpenAI' } as const;
/** These connect as well, but cannot control a PC. */
const OTHER_JOB = /translate|transcribe|whisper|robotics/i;
const nothing = () => {};

/** Models that can listen, watch and act over one connection: the ones we know first. */
export async function listLiveModels(provider: LiveProvider, apiKey: string | null): Promise<{ models: string[]; error?: string }> {
  if (!apiKey) return { models: [], error: `Add your ${NAME[provider]} key first` };
  const { models, error } = await modelList.available(ROLE[provider], apiKey);
  const known = modelList.names(ROLE[provider]).filter((m) => models.includes(m));
  // "x-2025-08-28" is a fixed copy of "x".
  const isCopy = (m: string) => {
    const name = m.replace(/-\d{4}-\d\d-\d\d$/, '');
    return name !== m && models.includes(name);
  };
  const rest = models.filter((m) => !known.includes(m) && !isCopy(m));
  return { models: [...known, ...rest], ...(error ? { error: `${NAME[provider]} did not send its list (${error})` } : {}) };
}

/** Opens a short connection with the settings Astra Live really uses. Null means that it works. */
export async function checkLiveModel(
  provider: LiveProvider,
  apiKey: string | null,
  model: string,
  timeoutMs = 10_000
): Promise<string | null> {
  if (!apiKey) return `Add your ${NAME[provider]} key first`;
  if (OTHER_JOB.test(model)) return `${model} is made for another job, such as translating, and cannot control your PC`;
  const options = {
    apiKey,
    model,
    voiceRepliesEnabled: false,
    earMode: false,
    callbacks: {
      onConnected: nothing,
      onDisconnected: nothing,
      onError: nothing,
      onToolCall: nothing,
      onToolCallCancelled: nothing,
      onInterrupted: nothing,
      onAudioOutput: nothing,
      onTextOutput: nothing,
      onTurnComplete: nothing
    }
  };
  const client = provider === 'gemini' ? new GeminiLiveClient(options) : new OpenAIRealtimeClient(options);
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      client.connect(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      })
    ]);
    return null;
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (isModelGone(error)) return `${model} is not a live model that your ${NAME[provider]} key can use`;
    if (text === 'timeout') return `${NAME[provider]} did not answer in time`;
    if (/40[13]|api.?key|unauthori[sz]ed/i.test(text)) return `${NAME[provider]} did not accept your key`;
    if (/429|quota|rate.?limit/i.test(text)) return `Your ${NAME[provider]} key has reached its limit`;
    if (/ENOTFOUND|ECONN|EAI_AGAIN|network/i.test(text)) return `Could not reach ${NAME[provider]}`;
    return `${model} does not work with Astra Live`;
  } finally {
    clearTimeout(timer);
    client.disconnect();
  }
}
