/**
 * Encodes mono 16-bit signed little-endian PCM bytes into a standard RIFF WAV buffer.
 */
export function encodePcm16ToWav(pcm16Bytes: Uint8Array, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcm16Bytes.byteLength;

  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  Buffer.from(pcm16Bytes.buffer, pcm16Bytes.byteOffset, pcm16Bytes.byteLength).copy(buffer, 44);
  return buffer;
}

/**
 * Computes normalized RMS energy [0..1] of a 16-bit signed LE PCM buffer.
 */
export function computePcm16Rms(pcm16Bytes: Uint8Array): number {
  const sampleCount = Math.floor(pcm16Bytes.byteLength / 2);
  if (sampleCount === 0) return 0;

  const view = new DataView(pcm16Bytes.buffer, pcm16Bytes.byteOffset, pcm16Bytes.byteLength);
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / sampleCount);
}
