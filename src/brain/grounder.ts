import type { NormalizedPoint, NormalizedRect, ScreenFrame } from '../shared/types';

export interface GroundedTarget {
  found: boolean;
  point: NormalizedPoint;
  rect: NormalizedRect;
}

const DEFAULT_GROUNDER_MODEL = 'gemini-flash-latest';

/**
 * Parses Gemini's native [ymin, xmin, ymax, xmax] (0..1000) bounding box JSON
 * into a normalized click center and overlay highlight rectangle.
 */
export function parseGroundedBox(rawText: string): GroundedTarget | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const jsonMatch = /\{[\s\S]*\}/.exec(cleaned);
  if (!jsonMatch) return null;

  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      found?: boolean;
      box_2d?: unknown;
    };
    if (parsed.found === false) return null;
    if (!Array.isArray(parsed.box_2d) || parsed.box_2d.length !== 4) return null;

    const [ymin, xmin, ymax, xmax] = parsed.box_2d.map((n) => Number(n));
    if (![ymin, xmin, ymax, xmax].every((n) => Number.isFinite(n))) return null;

    const cXmin = Math.max(0, Math.min(1000, xmin));
    const cYmin = Math.max(0, Math.min(1000, ymin));
    const cXmax = Math.max(cXmin, Math.min(1000, xmax));
    const cYmax = Math.max(cYmin, Math.min(1000, ymax));

    const width = Math.max(4, cXmax - cXmin);
    const height = Math.max(4, cYmax - cYmin);

    return {
      found: true,
      point: {
        x: Math.round((cXmin + cXmax) / 2),
        y: Math.round((cYmin + cYmax) / 2)
      },
      rect: {
        x: Math.round(cXmin),
        y: Math.round(cYmin),
        width: Math.round(width),
        height: Math.round(height)
      }
    };
  } catch {
    return null;
  }
}

/**
 * Uses Gemini 2.5 Flash's native bounding-box grounding to locate the exact
 * pixel center of a UI element on the current screenshot, eliminating fuzzy
 * coordinate misses from fast streaming audio models.
 */
export class VisualGrounder {
  private readonly apiKey: string;
  private model: string;
  private readonly timeoutMs: number;
  private resolvedFallbackModel = false;

  constructor(apiKey: string, model = DEFAULT_GROUNDER_MODEL, timeoutMs = 3500) {
    this.apiKey = apiKey;
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  private async discoverFlashModel(): Promise<string | null> {
    if (this.resolvedFallbackModel) return null;
    this.resolvedFallbackModel = true;
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(this.apiKey)}`
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const candidates = (json.models ?? [])
        .filter(
          (m) =>
            typeof m.name === 'string' &&
            /flash/i.test(m.name) &&
            !/live|audio|tts|image/i.test(m.name) &&
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => m.name!.replace(/^models\//, ''));
      if (candidates.length === 0) return null;
      // Prefer newest stable flash model
      candidates.sort().reverse();
      return candidates[0];
    } catch {
      return null;
    }
  }

  async locateElement(
    frame: ScreenFrame,
    label: string,
    hintPoint?: NormalizedPoint,
    signal?: AbortSignal
  ): Promise<GroundedTarget | null> {
    const cleanLabel = label.trim();
    if (!cleanLabel || !this.apiKey) return null;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const hintText = hintPoint
      ? ` Approximate location hint: x≈${Math.round(hintPoint.x)}, y≈${Math.round(hintPoint.y)} (verify visually; ignore the hint if it is slightly off).`
      : '';

    const prompt =
      `Locate the exact clickable UI element matching: "${cleanLabel}".${hintText}\n` +
      `Return ONLY valid JSON with no extra text:\n` +
      `{"found": true, "box_2d": [ymin, xmin, ymax, xmax]} using integers in 0..1000 where [0,0] is top-left and [1000,1000] is bottom-right.\n` +
      `If the element is not visible on this screenshot, return {"found": false}.`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onParentAbort = () => controller.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/jpeg',
                    data: frame.jpegBase64
                  }
                },
                { text: prompt }
              ]
            }
          ],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: 256,
            responseMimeType: 'application/json',
            thinkingConfig: {
              thinkingBudget: 0
            }
          }
        })
      });

      if (!res.ok) {
        if (res.status === 404 && !this.resolvedFallbackModel) {
          const discovered = await this.discoverFlashModel();
          if (discovered && discovered !== this.model) {
            console.log(`[VisualGrounder] Switching model ${this.model} -> ${discovered}`);
            this.model = discovered;
            return this.locateElement(frame, label, hintPoint, signal);
          }
        }
        console.warn(`[VisualGrounder] HTTP ${res.status} for "${cleanLabel}" (model=${this.model})`);
        return null;
      }
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const grounded = parseGroundedBox(text);
      if (grounded) {
        console.log(
          `[VisualGrounder] "${cleanLabel}" -> (${grounded.point.x}, ${grounded.point.y}) box=[${grounded.rect.x},${grounded.rect.y},${grounded.rect.width}x${grounded.rect.height}]`
        );
      } else {
        console.warn(`[VisualGrounder] Could not ground "${cleanLabel}" (raw=${text.slice(0, 80)})`);
      }
      return grounded;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }
}
