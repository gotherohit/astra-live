import { modelList } from '../config/model-list';
export interface ImageKeys {
  geminiApiKey: string | null;
  openaiApiKey: string | null;
}

export interface ImageService {
  /** Shown on the card that asks the user. */
  label: string;
  cost: string;
  create: (prompt: string, wide: boolean, signal: AbortSignal) => Promise<Buffer>;
}

const TIMEOUT_MS = 90000;

/** The service whose key the user has added; null when there is none. */
export function pickImageService(keys: ImageKeys | null): ImageService | null {
  if (keys?.geminiApiKey) {
    const key = keys.geminiApiKey;
    return {
      label: 'Google',
      cost: 'a few cents on your Gemini key',
      create: async (prompt, wide, signal) => {
        const json = await modelList.use('gemini-image', key, (model) => post(
          'https://generativelanguage.googleapis.com/v1beta/interactions',
          { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
          {
            model,
            input: [{ type: 'text', text: prompt }],
            response_format: { type: 'image', mime_type: 'image/jpeg', aspect_ratio: wide ? '16:9' : '1:1', image_size: '1K' }
          },
          signal
        ));
        const steps = (json.steps ?? []) as Array<{ type?: string; content?: Array<{ type?: string; data?: string }> }>;
        return decode(
          steps
            .filter((s) => s.type === 'model_output')
            .flatMap((s) => s.content ?? [])
            .find((c) => c.type === 'image')?.data
        );
      }
    };
  }
  if (keys?.openaiApiKey) {
    const key = keys.openaiApiKey;
    return {
      label: 'OpenAI',
      cost: 'a few cents on your OpenAI key',
      create: async (prompt, wide, signal) => {
        const json = await modelList.use('openai-image', key, (model) => post(
          'https://api.openai.com/v1/images/generations',
          { Authorization: `Bearer ${key}` },
          { model, prompt, size: wide ? '1536x1024' : '1024x1024', quality: 'medium' },
          signal
        ));
        return decode((json.data as Array<{ b64_json?: string }> | undefined)?.[0]?.b64_json);
      }
    };
  }
  return null;
}

async function post(
  url: string,
  headers: Record<string, string>,
  body: object,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`);
  return (await res.json()) as Record<string, unknown>;
}

function decode(base64: string | undefined): Buffer {
  if (!base64) throw new Error('the service returned no picture; it may have declined the description');
  return Buffer.from(base64, 'base64');
}
