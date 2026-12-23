import { adaptRequest } from './adapt-request';
import { BYOK_PLANNER_PROMPT } from './byok-brains';
import { toOpenAIRealtimeTools, DESKTOP_TOOLS } from './tools';
import type { ToolExecutionResult } from './types';
import type { BrainStepCallbacks } from './vision-brain';
import type { ScreenFrame } from '../shared/types';

type Item = Record<string, unknown> & { type?: string; content?: unknown };

const picture = (frame: ScreenFrame) => ({
  type: 'input_image',
  image_url: `data:image/jpeg;base64,${frame.jpegBase64}`,
  detail: 'high'
});

/**
 * Desktop brain on OpenAI's own API. It uses the Responses API: current models refuse
 * tools in Chat Completions, which stays in use for OpenRouter and custom endpoints.
 */
export class OpenAIBrain {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly get: typeof fetch = (...args) => fetch(...args)
  ) {}

  async runGoal(goal: string, callbacks: BrainStepCallbacks, signal: AbortSignal, maxSteps = 40): Promise<string> {
    const obs = await callbacks.captureObservation();
    if (signal.aborted) return 'Aborted';
    const input: Item[] = [
      { role: 'user', content: [picture(obs.frame), { type: 'input_text', text: `Goal: ${goal}\n\n${obs.contextText}` }] }
    ];
    let request: Record<string, unknown> = {
      model: this.model,
      instructions: BYOK_PLANNER_PROMPT,
      tools: toOpenAIRealtimeTools(DESKTOP_TOOLS.filter((t) => t.name !== 'stop_session')),
      reasoning: { effort: 'low' },
      max_output_tokens: 8192,
      // Nothing is kept at OpenAI: the model gets its own thoughts back in encrypted form.
      store: false,
      include: ['reasoning.encrypted_content']
    };

    for (let step = 0; step < maxSteps; step++) {
      if (signal.aborted) return 'Aborted';
      const res = await this.get('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        signal,
        body: JSON.stringify({ ...request, input })
      });
      if (!res.ok) {
        const error = await res.text().catch(() => '');
        const next = adaptRequest(request, res.status, error);
        if (next) {
          request = next;
          step--;
          continue;
        }
        throw new Error(`OpenAI HTTP ${res.status}: ${error.replace(/\s+/g, ' ').slice(0, 240)}`);
      }

      const { output = [] } = (await res.json()) as { output?: Item[] };
      input.push(...output);
      const calls = output.filter((o) => o.type === 'function_call');
      if (calls.length === 0) {
        const said = output
          .filter((o) => o.type === 'message')
          .flatMap((o) => (Array.isArray(o.content) ? (o.content as Array<{ text?: string }>) : []))
          .map((part) => part.text ?? '')
          .join('')
          .trim();
        if (said) callbacks.onStatus(said.slice(0, 100));
        return said || 'Done';
      }

      let last: ToolExecutionResult | null = null;
      for (const call of calls) {
        if (signal.aborted) return 'Aborted';
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(String(call.arguments ?? '{}')) as Record<string, unknown>;
        } catch {
          // The tool will say what is missing.
        }
        const callId = String(call.call_id ?? '');
        const result = await callbacks.executeTool({ callId, name: String(call.name ?? ''), args }, signal);
        if (result.postFrame) last = result;
        input.push({
          type: 'function_call_output',
          call_id: callId,
          output: JSON.stringify({ ok: result.ok, message: result.message, screenChanged: result.screenChanged ?? null })
        });
        if (result.aborted || result.needsReviewDenied || result.retryLoopDetected) return result.message;
      }

      // Only the newest pictures count; old ones cost time and money.
      for (const item of input) {
        if (Array.isArray(item.content) && item.role === 'user') {
          item.content = (item.content as Item[]).filter((part) => part.type !== 'input_image');
        }
      }
      const fresh = last?.postFrame ? { frame: last.postFrame, contextText: '' } : await callbacks.captureObservation();
      if (signal.aborted) return 'Aborted';
      const { detail } = last ?? {};
      input.push({
        role: 'user',
        content: [
          picture(fresh.frame),
          ...(detail
            ? [{ type: 'input_text', text: detail.note }, ...[detail.before, detail.frame].filter((f) => f !== undefined).map(picture)]
            : []),
          { type: 'input_text', text: `The screen now.\n${fresh.contextText}\nGo on, or answer in a few words if everything is done.` }
        ]
      });
    }
    return 'Reached step limit';
  }
}
