// ALC-421 — Stabilité du routage audio d'une partition : deux lois pures, testables hors navigateur.
//
//  1. `normalizeArrangementFilter` / `arrangementFilterChanged` : un filtre d'arrangement n'est RÉARMÉ que
//     lorsque sa cible change vraiment. Le filtre était réécrit à CHAQUE repère de la partition ; comme
//     un réarmement repart de la fréquence courante avec la rampe complète (`rampBeats`), une rampe de
//     16 temps relancée à chaque repère n'atteignait jamais sa cible et modulait l'instrumental — les
//     « ruptures de Deck A » constatées autour de M35.
//
//  2. `vocalRouteDefect` : la voix d'une platine est ANNONCÉE par le rouleau (bloc `deckB: ["vocals"]`)
//     mais l'écoute est muette. La loi compare l'INTENTION (le repère autorise la voix, le DJ ne l'a pas
//     coupée) et l'ÉTAT RÉEL du lecteur (mode stems, `el.muted`, gains, porte de platine) et nomme le
//     défaut exact — c'est ce que le diagnostic `[VOCAL-B-TRACE]` journalise et ce que la réparation
//     rejoue.

export type ArrangementFilterKind = 'none' | 'hpf' | 'lpf';

export interface ArrangementFilterState {
  kind: ArrangementFilterKind;
  freqHz: number;
  rampBeats: number;
}

/** Bornes réelles du filtre d'arrangement (miroir du lecteur : 80 Hz – 16 kHz, rampe 0 – 16 temps). */
export function normalizeArrangementFilter(
  kind: ArrangementFilterKind,
  freqHz: number,
  rampBeats: number
): ArrangementFilterState {
  const beats = Number.isFinite(rampBeats) ? Math.max(0, Math.min(16, rampBeats)) : 4;
  const freq = Number.isFinite(freqHz) ? Math.max(80, Math.min(16000, freqHz)) : 1000;
  return { kind, freqHz: freq, rampBeats: beats };
}

/**
 * La cible demandée diffère-t-elle de la cible DÉJÀ en vol ? `false` = ne rien réécrire (la rampe en
 * cours doit pouvoir aboutir ; réarmer la même cible la relancerait depuis sa valeur courante).
 */
export function arrangementFilterChanged(
  previous: ArrangementFilterState | null | undefined,
  next: ArrangementFilterState
): boolean {
  if (!previous) return true;
  return (
    previous.kind !== next.kind ||
    previous.freqHz !== next.freqHz ||
    previous.rampBeats !== next.rampBeats
  );
}

/** Ce qu'un repère de partition exige d'une platine. */
export interface VocalRouteIntent {
  deck: 'A' | 'B';
  /** Le repère courant porte-t-il `vocals` sur cette platine ? */
  blockAsksVocals: boolean;
  /** Le DJ a-t-il coupé la voix sur cette platine (bouton M) ? */
  djVocalMuted: boolean;
  /** La partition est-elle en cours d'exécution ? (hors partition, l'intention n'est pas jugée) */
  inArrangement: boolean;
}

/** Ce que le lecteur RÉEL expose à l'instant du contrôle. */
export interface VocalRouteActual {
  stemModeActive: boolean;
  mediaMuted: boolean | null;
  mediaPaused: boolean | null;
  stemGain: number | null;
  dryGain: number | null;
  wetGain: number | null;
  deckGate: number | null;
  currentTime: number;
}

export type VocalRouteDefect =
  | 'stem-mode-inactive'
  | 'media-muted'
  | 'media-paused'
  | 'gain-closed'
  | 'gate-closed'
  | null;

/** Seuil d'audibilité : en dessous, le stem est réputé fermé (le moteur borne les gains à 0..1). */
export const VOCAL_ROUTE_AUDIBLE_GAIN = 0.001;

/**
 * La voix est-elle réellement audible alors que le rouleau l'annonce ? Rend le PREMIER défaut trouvé
 * (`null` = chaîne ouverte), dans l'ordre du signal : mode stems → élément média → gain de stem →
 * porte de platine. Un défaut n'est cherché que si le repère autorise la voix et que le DJ ne l'a pas
 * coupée : dans les autres cas, le silence est l'intention.
 */
export function vocalRouteDefect(
  intent: VocalRouteIntent,
  actual: VocalRouteActual | null | undefined
): VocalRouteDefect {
  if (!intent.inArrangement || !intent.blockAsksVocals || intent.djVocalMuted) return null;
  if (!actual) return 'stem-mode-inactive';
  if (!actual.stemModeActive) return 'stem-mode-inactive';
  if (actual.mediaMuted === true) return 'media-muted';
  if (actual.mediaPaused === true) return 'media-paused';
  if (actual.stemGain !== null && actual.stemGain <= VOCAL_ROUTE_AUDIBLE_GAIN) return 'gain-closed';
  if (actual.deckGate !== null && actual.deckGate <= VOCAL_ROUTE_AUDIBLE_GAIN) return 'gate-closed';
  return null;
}

/** Champs exactement demandés par le diagnostic — une seule ligne, sans donnée de session. */
export interface VocalRouteTraceInput {
  deck: 'A' | 'B';
  cause: string;
  bar: number | null;
  intent: VocalRouteIntent;
  actual: VocalRouteActual | null;
  defect: VocalRouteDefect;
}

const fmt = (v: number | null | undefined, digits = 3): string =>
  typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'null';

/** Ligne `[VOCAL-B-TRACE]` : mode stems, mute média, position, gain du stem, dry/wet et porte de platine. */
export function vocalRouteTraceLine(input: VocalRouteTraceInput): string {
  const a = input.actual;
  return (
    `[VOCAL-B-TRACE] cause=${input.cause} deck=${input.deck} bar=${input.bar ?? 'null'} ` +
    `blockVocals=${input.intent.blockAsksVocals} djMuted=${input.intent.djVocalMuted} ` +
    `stemModeActive=${a ? a.stemModeActive : 'null'} elMuted=${a ? String(a.mediaMuted) : 'null'} ` +
    `elPaused=${a ? String(a.mediaPaused) : 'null'} currentTime=${fmt(a?.currentTime)} ` +
    `stemGain.vocals=${fmt(a?.stemGain)} dryGain=${fmt(a?.dryGain)} wetGain=${fmt(a?.wetGain)} ` +
    `deckGate=${fmt(a?.deckGate)} defect=${input.defect ?? 'aucun'}`
  );
}

/** Une entrée vocale est-elle franchie entre deux états résolus de la partition ? */
export function arrangementCrossesVocalEntry(
  before: { stemsA: readonly string[]; stemsB: readonly string[] } | null | undefined,
  after: { stemsA: readonly string[]; stemsB: readonly string[] }
): boolean {
  const had = (before?.stemsB ?? []).includes('vocals');
  const has = after.stemsB.includes('vocals');
  return !had && has;
}

/**
 * Une bascule de stems de l'assiette peut-elle se chevaucher avec une entrée vocale sur la MÊME mesure ?
 * Loi de stabilité (ALC-421 §2) : une platine ne bascule pas ses stems d'assiette et n'accueille pas
 * une voix sans rampe — la transition doit être fondue (`STEM_TRANSITION_RAMP_MS`), jamais sèche.
 */
export function arrangementSwitchNeedsRamp(
  previous: readonly string[] | null | undefined,
  next: readonly string[]
): boolean {
  if (!previous) return true;
  const a = [...previous].sort().join('|');
  const b = [...next].sort().join('|');
  return a !== b;
}
