/**
 * Cues of an audio part (the `.cues.json` sidecar read by the shadowing player). Shared by the
 * synthesis (tts.ts) and the re-alignment of existing audio (realign.ts), so both give the same
 * offsets and durations for the same sentence times. Pure functions, no I/O.
 */
import type { Cue } from '../../types/session';

/** Lead-in before the speech: the highlight starts a little before the sentence is heard. */
const LEAD_IN_SECONDS = 0.08;
/**
 * Fixed delay that the MP3 adds when encoded through a pipe: 576 samples from the LAME encoder +
 * 529 from the decoder = 1105 samples at 24 kHz ≈ 46 ms. Through a pipe, ffmpeg does not write the
 * LAME/Xing header with that figure, so NO browser trims it: the offset is the same in all of them
 * and is compensated here (measured: speech at 0.546 s in the MP3 vs 0.500 s in the PCM).
 */
export const MP3_DELAY_SECONDS = 1105 / 24000;

/**
 * Cues of a part from the start of each sentence (`starts`, in seconds of the aligned audio) and
 * the end of the speech (`speechEnd`). Each cue lasts until the next sentence; the last one until
 * the end of the speech. `mp3DelaySeconds` is added to the times: MP3_DELAY_SECONDS for audio that
 * was aligned before its MP3 encoding (synthesizePart), 0 for audio aligned after decoding the MP3
 * (realign), whose samples already include that delay.
 */
export function buildCues(
  sentences: readonly string[],
  starts: readonly number[],
  speechEnd: number,
  mp3DelaySeconds: number = MP3_DELAY_SECONDS,
): Cue[] {
  const offsets = starts.map((start) => round3(Math.max(0, start + mp3DelaySeconds - LEAD_IN_SECONDS)));
  return sentences.map((text, k) => {
    const offset = offsets[k];
    // The last sentence lasts until the end of the speech; the others until the next sentence.
    const next = k + 1 < offsets.length ? offsets[k + 1] : round3(Math.max(speechEnd + mp3DelaySeconds, offset));
    return { offset, duration: round3(next - offset), text };
  });
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
