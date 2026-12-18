// ALC-224 : télémétrie du Beatgrid — helpers PURS testables sous `node --test`.
// Courbe d'évolution du tempo et courbe d'évolution de la clé Camelot locale au fil du morceau.

import { parseCamelot } from '$lib/audio/harmony';

// ALC-275-4 : bornes d'octave de la normalisation du tempo local (vague P0 — fin de l'effet « yoyo ») :
// local_bpm > refBpm × 1,45 → ÷2 ; local_bpm < refBpm × 0,68 → ×2.
export const TEMPO_OCTAVE_UP = 1.45;
export const TEMPO_OCTAVE_DOWN = 0.68;

export interface TeleSegment {
  startSec: number;
  endSec: number;
  localBpm?: number;
  localCamelot?: string;
}

/**
 * ALC-275-4 : normalise un BPM de segment dans l'octave du BPM global de référence de la piste.
 * Tout point hors de `[refBpm × 0,68 ; refBpm × 1,45]` est ramené par ÷2 / ×2 (boucle gardée ≤ 8 pas) —
 * ainsi la courbe TEMPO reste autour de la ligne de référence du BPM global, sans bond d'octave.
 */
export function normalizeTempoToOctave(segmentLocalBpm: number, globalBpm: number): number {
  if (!(globalBpm > 0)) return segmentLocalBpm;
  if (!(Number.isFinite(segmentLocalBpm) && segmentLocalBpm > 0)) return globalBpm;
  let b = segmentLocalBpm;
  let guard = 0;
  while ((b > globalBpm * TEMPO_OCTAVE_UP || b < globalBpm * TEMPO_OCTAVE_DOWN) && guard++ < 8) {
    if (b > globalBpm * TEMPO_OCTAVE_UP) b /= 2; // trop haut → demi-tempo
    else b *= 2; // trop bas → double-tempo
  }
  return b;
}

/**
 * Normalise un BPM de segment dans l'octave du BPM global (seuils ALC-275-4) puis applique le
 * `playbackRate` (pitch) pour obtenir le BPM effectif affiché.
 */
export function getEffectiveSegmentBpm(
  segmentLocalBpm: number,
  globalBpm: number,
  playbackRate: number
): number {
  const b = normalizeTempoToOctave(segmentLocalBpm, globalBpm);
  const r = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  return Number((b * r).toFixed(1));
}

export interface KeyPoint {
  key: string;
  num: number | null; // 1..12 (rang Camelot)
  mode: 'A' | 'B' | null;
  rank: number; // rang vertical normalisé 0..1 ((num-1)/11)
}

/** Clé Camelot locale active à l'instant `elapsedSeconds` + rang vertical pour tracer la courbe. */
export function getActiveKeyPointAtTime(
  segments: TeleSegment[] | null | undefined,
  elapsedSeconds: number,
  fallbackCamelot: string
): KeyPoint {
  const t = Math.max(0, elapsedSeconds || 0);
  let seg: TeleSegment | null = null;
  for (const s of segments || []) {
    if (t >= (s.startSec ?? 0) && t < (s.endSec ?? Number.POSITIVE_INFINITY)) {
      seg = s;
      break;
    }
  }
  const raw = (seg?.localCamelot || fallbackCamelot || '').trim().toUpperCase();
  const parsed = parseCamelot(raw);
  const num = parsed?.num ?? null;
  const mode = parsed?.mode ?? null;
  const rank = num != null ? (num - 1) / 11 : 0;
  return {
    key: parsed ? `${parsed.num}${parsed.mode}` : raw,
    num,
    mode,
    rank,
  };
}