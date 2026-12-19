import { describe, expect, it, vi } from 'vitest';
import { AnthropicVisionBrain, OpenAICompatibleVisionBrain } from '../src/brain/byok-brains';
import { matchFastLocalIntent, normalizeVoiceCommand } from '../src/brain/fast-intent';
import { buildGeminiSetupMessage } from '../src/brain/gemini-live';
import { buildOpenAISessionUpdateMessage } from '../src/brain/openai-realtime';
import { EAR_TOOLS } from '../src/brain/tools';
import { parseAntigravityActionJson } from '../src/brain/vision-brain';
import type { ScreenFrame } from '../src/shared/types';

const MOCK_FRAME: ScreenFrame = {
  jpegBase64: 'AAAA',
  jpegBytes: 4,
  width: 1024,
  height: 576,
  timestamp: 1,
  diffScore: 0,
  display: { boundsX: 0, boundsY: 0, width: 1920, height: 1080, scaleFactor: 1 }
};

describe('Split Voice Ear + Smart Brain protocol', () => {
  it('uses compact EAR_TOOLS when earMode=true for Gemini Live and OpenAI Realtime', () => {
    const geminiEar = buildGeminiSetupMessage('gemini-live-1', false, true) as {
      setup: { tools: Array<{ functionDeclarations: Array<{ name: string }> }> };
    };
    const geminiNames = geminiEar.setup.tools[0].functionDeclarations.map((f) => f.name);
    expect(geminiNames).toEqual(EAR_TOOLS.map((t) => t.name));
    expect(geminiNames).toContain('run_task');
    expect(geminiNames).toContain('steer_task');
    expect(geminiNames).toContain('stop_task');
    expect(geminiNames).not.toContain('click');

    const openaiEar = buildOpenAISessionUpdateMessage(false, true) as {
      session: { tools: Array<{ name: string }> };
    };
    expect(openaiEar.session.tools.map((t) => t.name)).toEqual(EAR_TOOLS.map((t) => t.name));
  });

  it('parses Antigravity CLI JSON responses (both direct and wrapped)', () => {
    expect(
      parseAntigravityActionJson(
        JSON.stringify({
          response: '```json\n{"done": false, "tool": "click", "args": {"x": 412, "y": 185, "label": "Holiday Packages"}}\n```'
        })
      )
    ).toEqual({
      done: false,
      tool: 'click',
      args: { x: 412, y: 185, label: 'Holiday Packages' }
    });

    expect(parseAntigravityActionJson('{"done": true, "summary": "Opened MakeMyTrip"}')).toEqual({
      done: true,
      summary: 'Opened MakeMyTrip'
    });
  });

  it('runs OpenAI-compatible (OpenAI/OpenRouter/Custom) vision tool loop', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'open_app',
                      arguments: JSON.stringify({ app_name: 'notepad' })
                    }
                  }
                ]
              }
            }
          ]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [{ message: { role: 'assistant', content: 'Opened Notepad.' } }]
        })
      });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const brain = new OpenAICompatibleVisionBrain({
        apiKey: 'sk-or-test',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'anthropic/claude-sonnet-4',
        providerLabel: 'OpenRouter'
      });

      const executed: string[] = [];
      const summary = await brain.runGoal(
        'Open Notepad',
        {
          captureObservation: async () => ({ frame: MOCK_FRAME, contextText: 'Active: Desktop' }),
          executeTool: async (call) => {
            executed.push(call.name);
            return { callId: call.callId, name: call.name, ok: true, message: 'Launched Notepad' };
          },
          onStatus: () => {}
        },
        new AbortController().signal
      );

      expect(executed).toEqual(['open_app']);
      expect(summary).toBe('Opened Notepad.');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runs Anthropic Claude vision tool loop', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [
            {
              type: 'tool_use',
              id: 'toolu_1',
              name: 'click',
              input: { element_id: 3, label: 'Search' }
            }
          ]
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          content: [{ type: 'text', text: 'Clicked Search.' }]
        })
      });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const brain = new AnthropicVisionBrain('sk-ant-test', 'claude-sonnet-4-5');
      const executed: string[] = [];
      const summary = await brain.runGoal(
        'Click Search',
        {
          captureObservation: async () => ({ frame: MOCK_FRAME, contextText: 'Active: Chrome' }),
          executeTool: async (call) => {
            executed.push(`${call.name}:${call.args.element_id}`);
            return { callId: call.callId, name: call.name, ok: true, message: 'Clicked' };
          },
          onStatus: () => {}
        },
        new AbortController().signal
      );

      expect(executed).toEqual(['click:3']);
      expect(summary).toBe('Clicked Search.');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('routes unambiguous 1-step voice commands locally (<30ms) while passing multi-step goals to the Brain', () => {
    expect(normalizeVoiceCommand('Open comb')).toBe('Open chrome');
    expect(normalizeVoiceCommand('Open make my tree and search corg')).toBe(
      'Open MakeMyTrip and search Coorg'
    );

    const openChrome = matchFastLocalIntent('Open, Chrome.');
    expect(openChrome?.name).toBe('open_app');
    expect(openChrome?.args).toEqual({ app_name: 'chrome' });

    const openComb = matchFastLocalIntent('open comb');
    expect(openComb?.name).toBe('open_app');
    expect(openComb?.args).toEqual({ app_name: 'chrome' });

    const openYt = matchFastLocalIntent('Go to YouTube');
    expect(openYt?.name).toBe('open_url');
    expect(openYt?.args).toEqual({ url: 'https://www.youtube.com' });

    // Multi-step commands must NOT be intercepted locally
    expect(matchFastLocalIntent('Open Chrome and search for Coorg packages')).toBeNull();
  });
});
