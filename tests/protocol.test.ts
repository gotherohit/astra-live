import { describe, expect, it } from 'vitest';
import {
  buildGeminiAudioChunkMessage,
  buildGeminiImageFrameMessage,
  buildGeminiSetupMessage,
  buildGeminiToolResponseMessage,
  parseGeminiServerMessage
} from '../src/brain/gemini-live';
import {
  buildOpenAIAudioAppendMessage,
  buildOpenAIImageFrameMessage,
  buildOpenAISessionUpdateMessage,
  buildOpenAIToolResultMessage,
  parseOpenAIServerMessage
} from '../src/brain/openai-realtime';
import type { ScreenFrame } from '../src/shared/types';

const sampleFrame: ScreenFrame = {
  jpegBase64: 'AAAA',
  jpegBytes: 3,
  width: 1280,
  height: 720,
  timestamp: 12345,
  diffScore: 0.1,
  display: { boundsX: 0, boundsY: 0, width: 1920, height: 1080, scaleFactor: 1 }
};

describe('Gemini Live protocol builders & parsers', () => {
  it('builds setup, audio, image, and toolResponse messages', () => {
    const setup = buildGeminiSetupMessage('gemini-live-1', false) as {
      setup: { model: string; tools: Array<{ functionDeclarations: unknown[] }> };
    };
    expect(setup.setup.model).toBe('models/gemini-live-1');
    expect(setup.setup.tools[0].functionDeclarations.length).toBeGreaterThanOrEqual(8);

    const audio = buildGeminiAudioChunkMessage('PCM16', 16000) as {
      realtimeInput: { audio: { mimeType: string; data: string } };
    };
    expect(audio.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');

    const img = buildGeminiImageFrameMessage(sampleFrame) as {
      realtimeInput: { video: { mimeType: string; data: string } };
    };
    expect(img.realtimeInput.video).toEqual({ mimeType: 'image/jpeg', data: 'AAAA' });

    const resp = buildGeminiToolResponseMessage({
      callId: 'c1',
      name: 'click',
      ok: true,
      message: 'Clicked',
      screenChanged: true,
      diffScore: 0.05
    }) as { toolResponse: { functionResponses: Array<{ id: string; name: string }> } };
    expect(resp.toolResponse.functionResponses[0].id).toBe('c1');
  });

  it('keeps live sessions going beyond two minutes, and waits for each action', () => {
    const { setup } = buildGeminiSetupMessage('gemini-live-1', false) as {
      setup: { contextWindowCompression?: unknown; tools: Array<{ functionDeclarations: Array<{ behavior?: string }> }> };
    };
    expect(setup.contextWindowCompression).toEqual({ slidingWindow: {} });
    expect(setup.tools[0].functionDeclarations.every((f) => f.behavior === 'BLOCKING')).toBe(true);
  });

  it('parses tool calls, cancellations, interruptions, and audio chunks', () => {
    const parsed = parseGeminiServerMessage({
      setupComplete: {},
      toolCall: {
        functionCalls: [{ id: 'fc-1', name: 'click', args: { x: 500, y: 500, label: 'OK' } }]
      },
      toolCallCancellation: { ids: ['fc-0'] },
      serverContent: {
        interrupted: true,
        turnComplete: true,
        modelTurn: {
          parts: [
            { text: 'Clicking OK' },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AUDIO' } }
          ]
        }
      }
    });

    expect(parsed.setupComplete).toBe(true);
    expect(parsed.interrupted).toBe(true);
    expect(parsed.turnComplete).toBe(true);
    expect(parsed.cancelledToolCallIds).toEqual(['fc-0']);
    expect(parsed.toolCalls?.[0]).toEqual({
      callId: 'fc-1',
      name: 'click',
      args: { x: 500, y: 500, label: 'OK' }
    });
    expect(parsed.audioChunks?.[0]).toEqual({ pcm16Base64: 'AUDIO', sampleRate: 24000 });
    expect(parsed.textParts).toEqual(['Clicking OK']);
  });
});

describe('OpenAI Realtime protocol builders & parsers', () => {
  it('sets text-only modality when silent by default and audio when enabled', () => {
    const silent = buildOpenAISessionUpdateMessage(false) as {
      session: { type: string; output_modalities: string[] };
    };
    expect(silent.session.output_modalities).toEqual(['text']);

    const spoken = buildOpenAISessionUpdateMessage(true) as {
      session: { type: string; output_modalities: string[] };
    };
    expect(spoken.session.output_modalities).toEqual(['audio']);
    expect(spoken.session.type).toBe('realtime');
  });

  it('builds audio, image, and tool output messages', () => {
    expect(buildOpenAIAudioAppendMessage('PCM')).toEqual({
      type: 'input_audio_buffer.append',
      audio: 'PCM'
    });

    const img = buildOpenAIImageFrameMessage(sampleFrame) as {
      item: { content: Array<{ image_url: string }> };
    };
    expect(img.item.content[0].image_url).toBe('data:image/jpeg;base64,AAAA');

    const msg = buildOpenAIToolResultMessage({ callId: 'call-9', name: 'click', ok: true, message: 'Clicked' }) as {
      item: { type: string; call_id: string };
    };
    expect(msg.item).toMatchObject({ type: 'function_call_output', call_id: 'call-9' });
  });

  it('parses speech_started barge-in and function call arguments', () => {
    expect(parseOpenAIServerMessage({ type: 'input_audio_buffer.speech_started' }).interrupted).toBe(
      true
    );

    const fnEvt = parseOpenAIServerMessage({
      type: 'response.function_call_arguments.done',
      call_id: 'oai-1',
      name: 'stop_session',
      arguments: '{"reason":"done"}'
    });
    expect(fnEvt.toolCall).toEqual({
      callId: 'oai-1',
      name: 'stop_session',
      args: { reason: 'done' }
    });
  });
});
