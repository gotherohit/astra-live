/** Runs on the audio thread: collects 20 ms of samples and posts them as PCM16. */
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const FRAME = Math.round(sampleRate / 50);

class MicCapture extends AudioWorkletProcessor {
  private samples = new Int16Array(FRAME);
  private filled = 0;
  private energy = 0;

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const value of input) {
      const s = Math.max(-1, Math.min(1, value));
      this.energy += s * s;
      this.samples[this.filled++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.filled === FRAME) {
        const pcm = this.samples.buffer;
        this.port.postMessage({ pcm, level: Math.sqrt(this.energy / this.filled) }, [pcm]);
        // Sending the buffer away empties this.samples, so start a new one.
        this.samples = new Int16Array(FRAME);
        this.filled = 0;
        this.energy = 0;
      }
    }
    return true;
  }
}

registerProcessor('mic-capture', MicCapture);

export {};
