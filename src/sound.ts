import type { Label } from './classify';
import { getPref, setPref } from './prefs';

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let muted = getPref('muted') === '1';

export const isMuted = () => muted;
export function setMuted(value: boolean) {
  muted = value;
  setPref('muted', value ? '1' : '0');
}

function audio(): AudioContext | null {
  if (muted || typeof AudioContext === 'undefined') return null;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

/** A short filtered noise burst, which sounds like a piece being set down. */
function knock(c: AudioContext, at: number, pitch: number, volume: number) {
  if (!noise) {
    noise = c.createBuffer(1, c.sampleRate * 0.08, c.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const source = c.createBufferSource();
  source.buffer = noise;
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = pitch;
  filter.Q.value = 1.4;
  const gain = c.createGain();
  gain.gain.setValueAtTime(volume, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + 0.07);
  source.connect(filter).connect(gain).connect(c.destination);
  source.start(at);
  source.stop(at + 0.08);
}

function tone(c: AudioContext, at: number, from: number, to: number, length: number, volume: number, type: OscillatorType = 'sine') {
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(from, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + length);
  const gain = c.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(c.destination);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

/** Plays a move's sound, working out the kind of move from its notation. */
export function playMoveSound(san: string) {
  const c = audio();
  if (!c) return;
  const now = c.currentTime;
  if (san.startsWith('O-O')) {
    knock(c, now, 1100, 0.7);
    knock(c, now + 0.09, 1000, 0.7);
  } else if (san.includes('x')) {
    knock(c, now, 700, 1);
    knock(c, now + 0.035, 1500, 0.6);
  } else {
    knock(c, now, 1200, 0.7);
  }
  if (san.endsWith('#')) {
    tone(c, now + 0.06, 392, 392, 0.45, 0.1);
    tone(c, now + 0.06, 523, 523, 0.45, 0.08);
  } else if (san.endsWith('+')) {
    tone(c, now + 0.04, 880, 880, 0.14, 0.07);
  }
}

/** Plays a label's sound, timed to go with its blast. Other labels are silent. */
export function playLabelSound(label: Label) {
  const c = audio();
  if (!c) return;
  const at = c.currentTime + 0.12;
  const notes = (list: number[], gap: number, length: number, volume: number) =>
    list.forEach((f, i) => tone(c, at + i * gap, f, f, length, volume));
  if (label === 'brilliant') notes([523, 659, 784, 1047, 1319], 0.07, 0.32, 0.12);
  else if (label === 'great') notes([659, 988], 0.09, 0.24, 0.12);
  else if (label === 'mistake') notes([494, 392], 0.12, 0.22, 0.12);
  else if (label === 'blunder') {
    tone(c, at, 220, 70, 0.6, 0.13, 'sawtooth');
    tone(c, at, 110, 50, 0.6, 0.16);
  }
}
