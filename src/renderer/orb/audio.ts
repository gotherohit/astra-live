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

/** 20 ms of mono PCM16 per message, matching the speech detector's frame. */
const WORKLET_URL = './mic-worklet.js';

export class MicCaptureController {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private generation = 0;

  async start(
    targetSampleRate: number,
    onChunk: (pcm16Base64: string, sampleRate: number) => void,
    onLevel?: (rms: number) => void,
    onEnded?: () => void
  ): Promise<void> {
    this.stop();
    const generation = this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        // Speech recognition copes with a quiet voice, not with a fan over it.
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    // The browser resamples properly for a context at the wanted rate.
    const ctx = new AudioContext({ sampleRate: targetSampleRate });
    const discard = () => {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    };
    try {
      await ctx.audioWorklet.addModule(WORKLET_URL);
    } catch (err) {
      discard();
      throw err;
    }
    // stop() or another start() ran while the microphone was opening.
    if (generation !== this.generation) {
      discard();
      return;
    }

    const worklet = new AudioWorkletNode(ctx, 'mic-capture', { numberOfOutputs: 0 });
    worklet.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
      if (generation !== this.generation) return;
      onLevel?.(Math.min(1, event.data.level * 10));
      onChunk(uint8ToBase64(new Uint8Array(event.data.pcm)), targetSampleRate);
    };
    ctx.createMediaStreamSource(stream).connect(worklet);
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (generation === this.generation) onEnded?.();
    });
    this.stream = stream;
    this.ctx = ctx;
  }

  stop(): void {
    this.generation++;
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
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
