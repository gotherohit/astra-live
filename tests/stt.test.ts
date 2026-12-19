import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { SttEarSession } from '../src/brain/stt-ear';
import { WhisperWsEarSession } from '../src/brain/whisper-ws-ear';
import {
  cleanWhisperTranscript,
  computePcm16Rms,
  encodePcm16ToWav,
  isWhisperHallucination,
  UtteranceBuffer
} from '../src/stt';
import {
  checkSystemForWhisper,
  extractWhisperBinariesFromZip
} from '../src/stt/local-whisper-manager';
import { LocalWhisperWsBridge } from '../src/stt/local-whisper-ws-bridge';

function makeTonePcm16(samples: number, amplitude: number): Uint8Array {
  const buf = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    buf[i] = Math.round(Math.sin(i * 0.25) * amplitude);
  }
  return new Uint8Array(buf.buffer);
}

describe('STT WAV encoding & RMS energy', () => {
  it('writes a valid 44-byte RIFF WAVE header around PCM16 data', () => {
    const pcm = makeTonePcm16(160, 4000);
    const wav = encodePcm16ToWav(pcm, 16000);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(pcm.byteLength);
    expect(wav.byteLength).toBe(44 + pcm.byteLength);
  });

  it('distinguishes silence from active speech via RMS', () => {
    const silence = new Uint8Array(3200);
    const speech = makeTonePcm16(1600, 8000);
    expect(computePcm16Rms(silence)).toBe(0);
    expect(computePcm16Rms(speech)).toBeGreaterThan(0.1);
  });
});

describe('Whisper silence-hallucination filter', () => {
  it('filters common Whisper silence hallucinations', () => {
    expect(isWhisperHallucination('')).toBe(true);
    expect(isWhisperHallucination('Thank you.')).toBe(true);
    expect(isWhisperHallucination('Thanks for watching!')).toBe(true);
    expect(isWhisperHallucination('[Music]')).toBe(true);
    expect(isWhisperHallucination('(silence)')).toBe(true);
    expect(isWhisperHallucination('Subtitles by Amara.org')).toBe(true);
    expect(isWhisperHallucination('you you you you')).toBe(true);
    expect(cleanWhisperTranscript('  Thank you.  ')).toBeNull();
  });

  it('preserves genuine spoken commands', () => {
    expect(cleanWhisperTranscript('Open Chrome and search for flights on Goibibo')).toBe(
      'Open Chrome and search for flights on Goibibo'
    );
    expect(cleanWhisperTranscript('Stop, do not click that')).toBe('Stop, do not click that');
  });
});

describe('UtteranceBuffer VAD segmentation', () => {
  it('skips pure silence and flushes complete speech utterances after trailing silence', () => {
    const vad = new UtteranceBuffer({
      sampleRate: 16000,
      speechRmsThreshold: 0.02,
      minSpeechMs: 200,
      silenceFlushMs: 300
    });

    const silent100ms = new Uint8Array(1600 * 2); // 100ms at 16kHz
    const speech100ms = makeTonePcm16(1600, 9000);

    // Pure silence never triggers
    expect(vad.push(silent100ms)).toBeNull();
    expect(vad.push(silent100ms)).toBeNull();

    // 300ms of speech accumulates
    expect(vad.push(speech100ms)).toBeNull();
    expect(vad.push(speech100ms)).toBeNull();
    expect(vad.push(speech100ms)).toBeNull();

    // 300ms of trailing silence flushes the utterance
    expect(vad.push(silent100ms)).toBeNull();
    expect(vad.push(silent100ms)).toBeNull();
    const flushed = vad.push(silent100ms);
    expect(flushed).not.toBeNull();
    expect(flushed!.byteLength).toBe(6 * 3200);
  });
});

describe('SttEarSession', () => {
  it('transcribes spoken PCM16 chunks via local whisper-server without Gemini', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'Open Chrome and check weather' })
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const transcripts: string[] = [];
      const ear = new SttEarSession({
        backend: 'whisper-local',
        whisperServerUrl: 'http://127.0.0.1:8178/inference',
        onTranscript: (t) => transcripts.push(t),
        onStatus: () => {},
        onError: () => {}
      });

      ear.start();
      expect(ear.isActive()).toBe(true);

      const speech200ms = Buffer.from(makeTonePcm16(3200, 9000)).toString('base64');
      const silence200ms = Buffer.from(new Uint8Array(3200 * 2)).toString('base64');

      // 400ms speech + 800ms silence triggers flush
      ear.pushAudioBase64(speech200ms);
      ear.pushAudioBase64(speech200ms);
      ear.pushAudioBase64(silence200ms);
      ear.pushAudioBase64(silence200ms);
      ear.pushAudioBase64(silence200ms);
      ear.pushAudioBase64(silence200ms);

      await new Promise((r) => setTimeout(r, 20));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(transcripts).toEqual(['Open Chrome and check weather']);

      ear.stop();
      expect(ear.isActive()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function buildTestZip(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // DEFLATE
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10); // DEFLATE
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(entry.content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('LocalWhisperManager system check & pure-Node ZIP extraction', () => {
  it('checks system RAM, CPU cores, and recommends an appropriate model', () => {
    const check = checkSystemForWhisper();
    expect(check.totalRamGb).toBeGreaterThan(0);
    expect(check.cpuCores).toBeGreaterThan(0);
    expect(['tiny.en', 'base.en', 'small.en', 'large-v3-turbo-q5_0']).toContain(
      check.recommendedModel
    );
    expect(check.summary).toContain('GB RAM');
  });

  it('extracts whisper-server.exe and companion .dll files while ignoring unrelated files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-whisper-zip-'));
    try {
      const zip = buildTestZip([
        { name: 'Release/whisper-server.exe', content: Buffer.from('MZ-SERVER') },
        { name: 'Release/ggml.dll', content: Buffer.from('MZ-DLL') },
        { name: 'Release/README.txt', content: Buffer.from('ignore me') }
      ]);
      const extracted = extractWhisperBinariesFromZip(zip, tmpDir);
      expect(extracted.map((p) => path.basename(p)).sort()).toEqual([
        'ggml.dll',
        'whisper-server.exe'
      ]);
      expect(fs.readFileSync(path.join(tmpDir, 'whisper-server.exe'), 'utf8')).toBe('MZ-SERVER');
      expect(fs.existsSync(path.join(tmpDir, 'README.txt'))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Built-in LocalWhisperWsBridge + WhisperWsEarSession', () => {
  it('streams PCM16 over local WebSocket and emits final transcript without external server', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'Open MakeMyTrip and search Coorg' })
    });
    vi.stubGlobal('fetch', fetchMock);

    const bridge = new LocalWhisperWsBridge({
      speechRmsThreshold: 0.015,
      minSpeechMs: 200,
      silenceFlushMs: 300,
      partialIntervalMs: 5000
    });

    try {
      const port = await bridge.ensureStarted('ws://127.0.0.1:0/ws', 'http://127.0.0.1:8178/inference');
      expect(port).toBeGreaterThan(0);

      const finals: string[] = [];
      const ear = new WhisperWsEarSession({
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        onConnected: () => {},
        onPartial: () => {},
        onTranscript: (t) => finals.push(t),
        onDisconnected: () => {},
        onError: () => {}
      });

      await ear.connect();
      expect(ear.isActive()).toBe(true);

      const speech200ms = Buffer.from(makeTonePcm16(3200, 9000)).toString('base64');
      const silence200ms = Buffer.from(new Uint8Array(3200 * 2)).toString('base64');

      ear.pushAudioBase64(speech200ms);
      ear.pushAudioBase64(speech200ms);
      ear.pushAudioBase64(silence200ms);
      ear.pushAudioBase64(silence200ms);

      await new Promise((r) => setTimeout(r, 80));
      expect(finals).toEqual(['Open MakeMyTrip and search Coorg']);

      ear.stop();
    } finally {
      bridge.stop();
      vi.unstubAllGlobals();
    }
  });
});
