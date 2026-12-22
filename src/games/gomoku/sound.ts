import { isSoundEnabled } from './preferences'

let context: AudioContext | null = null
let noise: AudioBuffer | null = null

const RESONANCES = [
  { frequency: 320, volume: 0.1, decay: 0.04 },
  { frequency: 576, volume: 0.06, decay: 0.03 },
  { frequency: 832, volume: 0.03, decay: 0.02 }
]

/** A stone set down on wood: two filtered clicks over a few short resonances. */
export function playStoneSound(): void {
  if (!isSoundEnabled()) return
  try {
    context ??= new AudioContext()
    // Browsers keep the context suspended until the first interaction with the page.
    if (context.state === 'suspended') void context.resume()

    // No two stones sound quite the same.
    const pitch = 0.97 + Math.random() * 0.06
    const volume = 0.27 + Math.random() * 0.06
    const now = context.currentTime
    playClick(context, now, 3200 * pitch, volume, 0.025)
    playClick(context, now + 0.012, 3200 * pitch, volume * 0.3, 0.015)
    for (const { frequency, volume, decay } of RESONANCES) {
      const oscillator = context.createOscillator()
      oscillator.frequency.value = frequency * pitch
      playFading(context, oscillator, oscillator, now, volume, decay)
    }
  } catch {
    // A missing sound is no reason to interrupt the game.
  }
}

function playClick(
  context: AudioContext,
  at: number,
  frequency: number,
  volume: number,
  decay: number
): void {
  const source = context.createBufferSource()
  source.buffer = noise ??= createNoise(context)
  const filter = context.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = frequency
  filter.Q.value = 1.5
  source.connect(filter)
  playFading(context, source, filter, at, volume, decay)
}

function playFading(
  context: AudioContext,
  source: AudioScheduledSourceNode,
  output: AudioNode,
  at: number,
  volume: number,
  decay: number
): void {
  const gain = context.createGain()
  gain.gain.setValueAtTime(volume, at)
  gain.gain.exponentialRampToValueAtTime(0.001, at + decay)
  output.connect(gain)
  gain.connect(context.destination)
  source.start(at)
  source.stop(at + decay)
}

function createNoise(context: AudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, Math.floor(context.sampleRate * 0.1), context.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1
  return buffer
}
