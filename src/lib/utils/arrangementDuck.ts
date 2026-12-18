// ALC-363 — Loi pure du DUCKING de partition : la valeur d'enveloppe réellement appliquée au socle.
//
// DÉFAUT CORRIGÉ (relevé sur le rendu de la session du 15 déc. 2026, vidéo `2026-12-15_22h04_30.mp4`) :
// le ducking était asservi à l'enveloppe vocale du morceau OPPOSÉ, sans regarder si cette voix était
// seulement AUDIBLE. Résultat mesuré : aux cinq reprises instrumentales, où la voix B est coupée par la
// partition, le socle A restait atténué de −4,5 dB par une voix silencieuse — le morceau tombait de
// 7 dB et les réponses sonnaient comme des trous (relevé : 4 308 → 2 552 puis 1 900 sur la bande grave,
// soit exactement la profondeur du ducking). Un socle ne doit être ducké que par une voix QU'ON ENTEND.
//
// Cette loi ne connaît ni store ni audio : elle décide, à partir de deux faits d'état, ce que vaut le
// signal de ducking. Le store la consomme (`_applyArrangementDuck`).

/** Bornes de l'enveloppe (0..1) — une valeur non finie vaut 0, jamais une atténuation arbitraire. */
function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export interface DuckInput {
  /** Valeur d'enveloppe vocale lue sur le morceau OPPOSÉ au socle ducké. */
  envelopeValue: number;
  /** Le stem `vocals` du morceau opposé est-il MUET ? (partition, DJ, stem absent…) */
  oppositeVocalsMuted: boolean;
  /** Le stem visé par le ducking (`other`) est-il lui-même muet ? (rien à atténuer) */
  duckTargetMuted: boolean;
}

/**
 * Signal de ducking effectivement transmis au moteur : l'enveloppe vocale si et seulement si la voix
 * est AUDIBLE et qu'il y a quelque chose à atténuer ; `0` sinon — ce qui RELÂCHE l'atténuation au lieu
 * de la maintenir pendant un silence.
 */
export function duckEnvelopeValue(input: DuckInput): number {
  if (input.oppositeVocalsMuted || input.duckTargetMuted) return 0;
  return clamp01(input.envelopeValue);
}

/** Même décision, formulée pour l'affichage : « pourquoi le socle est-il atténué ? » */
export function duckStateText(input: DuckInput): string {
  if (input.duckTargetMuted) return 'ducking inactif — le socle visé est muet';
  if (input.oppositeVocalsMuted) return 'ducking relâché — la voix opposée est coupée';
  if (clamp01(input.envelopeValue) > 0) return 'ducking actif — la voix opposée chante';
  return 'ducking armé — la voix opposée est silencieuse';
}
