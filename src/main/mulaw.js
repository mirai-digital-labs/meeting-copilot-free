'use strict';
/**
 * ITU-T G.711 mu-law <-> Linear PCM16 codec and WAV helpers for Twilio Media Streams.
 * Zero native dependencies: runs identically on Windows, Mac, and Linux servers.
 */

const BIAS = 0x84;
const CLIP = 32635;

// Precompute 256-entry decode table for fast mu-law -> PCM16 conversion.
const MULAW_DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const mu = (~i) & 0xff;
  const sign = mu & 0x80;
  const exponent = (mu >> 4) & 0x07;
  const mantissa = mu & 0x0f;
  let sample = ((mantissa << 3) + BIAS) << exponent;
  sample -= BIAS;
  MULAW_DECODE[i] = sign ? -sample : sample;
}

function mulawToPcm16(byte) {
  return MULAW_DECODE[byte & 0xff];
}

function pcm16ToMulaw(sample) {
  let s = sample | 0;
  let sign = 0;
  if (s < 0) {
    sign = 0x80;
    s = -s;
  }
  if (s > CLIP) s = CLIP;
  s += BIAS;

  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {
    // find highest set bit
  }
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

function decodeMulawBuffer(buf) {
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = MULAW_DECODE[buf[i]];
  return out;
}

/** Upsample 8 kHz mu-law bytes -> 16 kHz mono PCM16 WAV buffer for Whisper STT. */
function mulaw8kToWav16k(mulawChunks) {
  const raw = Buffer.concat(mulawChunks);
  const n8 = raw.length;
  const n16 = n8 * 2;
  const dataBytes = n16 * 2;
  const wav = Buffer.alloc(44 + dataBytes);

  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);

  let prev = 0;
  let off = 44;
  for (let i = 0; i < n8; i++) {
    const cur = MULAW_DECODE[raw[i]];
    const mid = (prev + cur) >> 1;
    wav.writeInt16LE(mid, off);
    wav.writeInt16LE(cur, off + 2);
    prev = cur;
    off += 4;
  }
  return wav;
}

/** Parse a PCM16 WAV buffer (with any chunk order) and convert to 8 kHz mu-law bytes. */
function wavToMulaw8k(wavBuf) {
  if (!wavBuf || wavBuf.length < 44 || wavBuf.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Invalid WAV buffer');
  }
  let sr = 24000;
  let channels = 1;
  let bits = 16;
  let dataStart = -1;
  let dataLen = 0;

  let pos = 12;
  while (pos + 8 <= wavBuf.length) {
    const id = wavBuf.toString('ascii', pos, pos + 4);
    const sz = wavBuf.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      channels = wavBuf.readUInt16LE(pos + 10);
      sr = wavBuf.readUInt32LE(pos + 12);
      bits = wavBuf.readUInt16LE(pos + 22);
    } else if (id === 'data') {
      dataStart = pos + 8;
      dataLen = Math.min(sz, wavBuf.length - dataStart);
      break;
    }
    pos += 8 + sz + (sz & 1);
  }
  if (dataStart < 0 || bits !== 16) {
    throw new Error(`Unsupported WAV format (bits=${bits})`);
  }

  const frameBytes = 2 * channels;
  const totalIn = Math.floor(dataLen / frameBytes);
  const mono = new Int16Array(totalIn);
  for (let i = 0; i < totalIn; i++) {
    let sum = 0;
    const base = dataStart + i * frameBytes;
    for (let c = 0; c < channels; c++) sum += wavBuf.readInt16LE(base + c * 2);
    mono[i] = Math.round(sum / channels);
  }

  const ratio = sr / 8000;
  const totalOut = Math.max(1, Math.floor(totalIn / ratio));
  const out = Buffer.alloc(totalOut);
  for (let i = 0; i < totalOut; i++) {
    const f = i * ratio;
    const i0 = Math.floor(f);
    const i1 = Math.min(totalIn - 1, i0 + 1);
    const frac = f - i0;
    const s = Math.round(mono[i0] * (1 - frac) + mono[i1] * frac);
    out[i] = pcm16ToMulaw(s);
  }
  return out;
}

module.exports = {
  mulawToPcm16,
  pcm16ToMulaw,
  decodeMulawBuffer,
  mulaw8kToWav16k,
  wavToMulaw8k,
};
