/** Gemini's list also holds models that speak, transcribe, draw or research. */
const OTHER_PURPOSE =
  /embedding|tts|audio|live|transcribe|translate|imagen?\b|banana|veo|lyria|genie|robotics|computer-use|research|antigravity|omni|aqa|decision/i;

/** Quick models that see images and call tools, best first. */
const ORDER = [
  /^gemini-flash-latest$/,
  /^gemini-[\d.]+-flash$/,
  /^gemini-(?:[\d.]+-)?helium$/,
  /^gemini-(?:[\d.]+-)?hydrogen$/,
  /^gemini-(?:[\d.]+-)?flash-lite(?:-latest)?$/
];

export interface GeminiModelInfo {
  name?: string;
  supportedGenerationMethods?: string[];
}

const version = (id: string) => Number(/^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);

/** The models that can look at a screen, best choice for Astra Live first. */
export function screenModels(listed: GeminiModelInfo[]): string[] {
  const rank = (id: string) => {
    const at = ORDER.findIndex((form) => form.test(id));
    return at < 0 ? ORDER.length : at;
  };
  return listed
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => (m.name ?? '').replace(/^models\//, ''))
    .filter((id) => id && !OTHER_PURPOSE.test(id))
    .sort((a, b) => rank(a) - rank(b) || version(b) - version(a) || a.localeCompare(b));
}

export async function listScreenModels(apiKey: string): Promise<{ models: string[]; error?: string }> {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
    headers: { 'x-goog-api-key': apiKey }
  });
  if (!res.ok) return { models: [], error: `Gemini HTTP ${res.status}` };
  return { models: screenModels(((await res.json()) as { models?: GeminiModelInfo[] }).models ?? []) };
}

/** Another model may do what this one refused. */
export function isWrongModel(status: number, error: string): boolean {
  return status === 404 || (status === 400 && /modality|not (?:enabled|supported)|unsupported|thinking/i.test(error));
}
