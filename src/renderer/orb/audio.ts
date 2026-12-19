/**
 * Downsamples Float32 PCM audio from `inRate` to `outRate`, applies gentle soft-clipped
 * speech gain so normal conversational voices are clearly heard, and converts to Int16 LE bytes.
 */
function downsampleToPcm16(
  input: Float32Array,
  inRate: number,
  outRate: number,
  gain = 2.2
): Uint8Array {
  const softClip = (v: number): number => {
    const boosted = v * gain;
    // Smooth tanh-like soft limiter so normal voices get boosted without harsh clipping
    return Math.tanh(boosted);
  };

  if (inRate === outRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = softClip(input[i]);
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return new Uint8Array(out.buffer);
  }

  const ratio = inRate / outRate;
  const newLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(newLength);

  for (let i = 0; i < newLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const sample = count > 0 ? softClip(sum / count) : 0;
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  return new Uint8Array(out.buffer);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
}

export class MicCaptureController {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private silentSink: GainNode | null = null;
  private active = false;

  async start(
    targetSampleRate: number,
    onChunk: (pcm16Base64: string, sampleRate: number) => void,
    onLevel?: (rms: number) => void
  ): Promise<void> {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        // Disable aggressive WebRTC noiseSuppression so soft/normal voices are not gated out.
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true
      }
    });

    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;

    processor.onaudioprocess = (event) => {
      if (!this.active) return;
      const input = event.inputBuffer.getChannelData(0);
      if (onLevel) {
        let sumSq = 0;
        for (let i = 0; i < input.length; i += 4) {
          sumSq += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(input.length / 4)));
        onLevel(Math.min(1, rms * 8));
      }
      const pcmBytes = downsampleToPcm16(input, ctx.sampleRate, targetSampleRate, 2.2);
      onChunk(uint8ToBase64(pcmBytes), targetSampleRate);
    };

    source.connect(processor);
    processor.connect(silentSink);
    silentSink.connect(ctx.destination);

    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.processor = processor;
    this.silentSink = silentSink;
    this.active = true;
  }

  stop(): void {
    this.active = false;
    try {
      this.processor?.disconnect();
      this.silentSink?.disconnect();
      this.source?.disconnect();
      this.stream?.getTracks().forEach((t) => t.stop());
      if (this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.close();
      }
    } catch {
      // ignore cleanup errors
    }
    this.processor = null;
    this.silentSink = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
  }
}

export class PcmAudioPlayer {
  private ctx: AudioContext | null = null;
  private nextPlayTime = 0;
  private activeNodes = new Set<AudioBufferSourceNode>();

  enqueue(pcm16Base64: string, sampleRate: number): void {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext({ sampleRate });
      this.nextPlayTime = this.ctx.currentTime;
    }

    const int16 = base64ToInt16(pcm16Base64);
    if (int16.length === 0) return;

    const buffer = this.ctx.createBuffer(1, int16.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < int16.length; i++) {
      channel[i] = int16[i] / 0x8000;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);

    const startAt = Math.max(this.ctx.currentTime, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;

    this.activeNodes.add(src);
    src.onended = () => {
      this.activeNodes.delete(src);
    };
  }

  stop(): void {
    for (const node of this.activeNodes) {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeNodes.clear();
    if (this.ctx) {
      this.nextPlayTime = this.ctx.currentTime;
    }
  }
}
