/**
 * Spec §17: timing rules are tested with a fake clock, never with sleeps.
 */
export interface FakeClock {
  now: () => Date
  nowMs: () => number
  advance: (deltaMs: number) => void
  set: (valueMs: number) => void
}

export function fakeClock(startMs = 1_700_000_000_000): FakeClock {
  let ms = startMs
  return {
    now: () => new Date(ms),
    nowMs: () => ms,
    advance: (deltaMs: number) => {
      ms += deltaMs
    },
    set: (valueMs: number) => {
      ms = valueMs
    },
  }
}
