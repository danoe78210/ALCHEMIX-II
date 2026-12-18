// ALC-211 : normalisation d'octave BPM (double / demi-tempo) — module PUR, testable sous `node --test`.
// Lorsque deux pistes sont à une octave musicale l'une de l'autre (ex. Julia ≈ 166 BPM vs
// Crying in the Rain ≈ 86 BPM), un calage de tempo naïf produirait un playbackRate ~2× (artefacts).
// On normalise le candidat sur l'octave du référent AVANT de calculer le playbackRate.

/** ALC-325 : bande d'octave HISTORIQUE d'ALC-211 — n'est plus la politique appliquée (cf.
 *  `normalizeOctaveBpm`, qui délègue aux bandes √2 d'ALC-212). Conservée pour la compatibilité des
 *  appels et la documentation. */
export const OCTAVE_HALF_MIN = 1.75;
export const OCTAVE_HALF_MAX = 2.25;
export const OCTAVE_DOUBLE_MIN = 0.44;
export const OCTAVE_DOUBLE_MAX = 0.57;

/**
 * Normalise un tempo candidat sur l'octave du tempo de référence.
 * - bpm/ref ∈ [1.75 ; 2.25]  → renvoie bpm/2 (le candidat est à l'octave supérieure).
 * - bpm/ref ∈ [0.44 ; 0.57]  → renvoie bpm×2 (le candidat est à l'octave inférieure).
 * - sinon → renvoie bpm inchangé.
 * Valeurs non positives → bpm inchangé (aucun calcul).
 */
export function normalizeOctaveBpm(referenceBpm: number, candidateBpm: number): number {
  if (!(referenceBpm > 0) || !(candidateBpm > 0)) return candidateBpm;
  // ALC-325 : une SEULE politique d'octave pour tout le projet — celle d'ALC-212 (bandes √2 : le
  // candidat est ramené sur l'octave métrique la PLUS PROCHE de la référence). La bande étroite
  // historique d'ALC-211 ([1,75 ; 2,25] / [0,44 ; 0,57]) laissait passer les rapports ×1,5 à ×1,74
  // (ex. 163,0 face à 96,2 BPM, ratio 1,694) : l'affichage gardait 163,0 quand le moteur jouait déjà
  // 81,5 — d'où un écart artificiel de 2× à l'écran et un phrasé vocal déréglé.
  // `computeNormalizedTempoRatio` replie son PREMIER argument sur l'octave de son SECOND : on passe
  // donc le CANDIDAT en source et la RÉFÉRENCE en cible.
  return computeNormalizedTempoRatio(candidateBpm, referenceBpm).effectiveSourceBpm;
}

/** Résultat de la normalisation d'octave : le tempo source effectif et le ratio tempo cible / source effectif. */
export interface NormalizedTempoRatio {
  /** BPM source ajusté à la métrique octave la plus proche du BPM cible (×2 / ÷2). */
  effectiveSourceBpm: number;
  /** `targetBpm / effectiveSourceBpm` — le `playbackRate` à appliquer pour caler la source sur la cible. */
  ratio: number;
}

function round(v: number, d: number): number {
  const p = 10 ** d;
  return Math.round(v * p) / p;
}

/**
 * ALC-212 : helper UNIQUE de normalisation d'octave BPM (source → cible).
 * Ajuste `effectiveSourceBpm` par facteurs ×2 / ÷2 tant que `target/eff > √2` (≈1.414)
 * ou `< 1/√2` (≈0.707), afin de toujours choisir l'octave métrique la plus proche de la cible.
 * Ex. Julia 166.1 BPM (source) face à Crying in the Rain 86.3 BPM (cible) :
 *   → effectiveSourceBpm = 83.05, ratio = 86.3 / 83.05 = 1.0391 (et JAMAIS 0.519).
 */
export function computeNormalizedTempoRatio(sourceBpm: number, targetBpm: number): NormalizedTempoRatio {
  if (!(sourceBpm > 0) || !(targetBpm > 0)) {
    return { effectiveSourceBpm: sourceBpm, ratio: sourceBpm > 0 ? round(targetBpm / sourceBpm, 4) : 1 };
  }
  let eff = sourceBpm;
  let ratio = targetBpm / eff;
  let iter = 8;
  while (ratio > Math.SQRT2 && iter-- > 0) {
    eff *= 2;
    ratio = targetBpm / eff;
  }
  iter = 8;
  while (ratio < 1 / Math.SQRT2 && iter-- > 0) {
    eff /= 2;
    ratio = targetBpm / eff;
  }
  return { effectiveSourceBpm: round(eff, 2), ratio: round(ratio, 4) };
}

/**
 * ALC-222 : écart de BPM EFFECTIF entre Deck B et Deck A, normalisé à l'octave (×2 / ÷2).
 * `effectiveSourceBpm` = A ramené sur l'octave métrique la plus proche de B, puis on soustrait.
 * ex. A=166,1 & B=86,3 (demi-tempo) → bpmDelta ≈ +3,2 (et non -80) : octave-compatibles, résidu faible.
 */
export function effectiveBpmDelta(effA: number, effB: number): number {
  if (!(effA > 0) || !(effB > 0)) return 0;
  const { effectiveSourceBpm } = computeNormalizedTempoRatio(effA, effB);
  return Number((effB - effectiveSourceBpm).toFixed(2));
}

/** Bornes du garde-fou dur de vitesse de lecture (hors scratch/brake explicite). */
export const PLAYBACK_RATE_MIN = 0.75;
export const PLAYBACK_RATE_MAX = 1.35;

/**
 * ALC-212 : garde-fou dur du playbackRate.
 * - un ratio ~0.5 (< 0.65) ou ~2.0 (> 1.55) est d'abord normalisé ×2 / ÷2 (réjecte les calages d'octave fautifs) ;
 * - le résultat est ensuite borné à [0.75 ; 1.35] pour ne jamais dénaturer la voix (−48 % / +95 % interdits).
 */
export function normalizePlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  let r = rate;
  if (r < 0.65) r *= 2;
  else if (r > 1.55) r /= 2;
  return Math.max(PLAYBACK_RATE_MIN, Math.min(PLAYBACK_RATE_MAX, r));
}

/** ALC-313 : au-delà de cet écart NATIF (sans normalisation d'octave), le lancement avertit. */
export const TEMPO_NATIVE_WARN_PCT = 25;

/** ALC-313 : résultat prêt à jouer — tempo normalisé par octave PUIS borné au garde-fou dur. */
export interface BoundedTempoRatio extends NormalizedTempoRatio {
  /** `playbackRate` réellement applicable (`normalizePlaybackRate(ratio)`). */
  playedRatio: number;
  /** Vrai quand le bornage/garde-fou a modifié le ratio normalisé (écart extrême). */
  clamped: boolean;
/** Écart NATIF en % entre source et cible (référence = tempo le plus rapide), avant normalisation. */
  nativeDeltaPct: number;
  /** Avertissement à afficher quand `nativeDeltaPct` dépasse le seuil, sinon `null`. */
  warning: string | null;
}

/**
 * ALC-313 : prépare un calage de tempo **jouable** entre deux BPM natifs.
 * 1) octave normalisée (`computeNormalizedTempoRatio` : ×2 / ÷2 jusqu'à l'octave métrique la plus proche) ;
 * 2) ratio borné au garde-fou dur `[0.75 ; 1.35]` (`normalizePlaybackRate`) — jamais de voix dénaturée ;
 * 3) avertissement explicite quand l'écart **natif** dépasse `warnPct` (ex. 165 BPM vs 107 BPM :
 *    ÷2 vers 82.5 BPM, écart natif 35 %, lecture à ~1.30×) au lieu d'un silence gêné.
 */
export function computeBoundedTempoRatio(
  sourceBpm: number,
  targetBpm: number,
  warnPct = TEMPO_NATIVE_WARN_PCT
): BoundedTempoRatio {
  const norm = computeNormalizedTempoRatio(sourceBpm, targetBpm);
  const playedRatio = normalizePlaybackRate(norm.ratio);
  const clamped = Math.abs(playedRatio - norm.ratio) > 0.0005;
  const ref = Math.max(sourceBpm > 0 ? sourceBpm : 0, targetBpm > 0 ? targetBpm : 0);
  const nativeDeltaPct =
    ref > 0 ? round((Math.abs(targetBpm - sourceBpm) / ref) * 100, 1) : 0;
  const warning =
    nativeDeltaPct > warnPct
      ? `Écart de tempo natif ${nativeDeltaPct} % (${round(sourceBpm, 1)} → ${round(targetBpm, 1)} BPM) : calage par octave, lecture à ${round(playedRatio, 3)}×`
      : null;
  return { ...norm, playedRatio, clamped, nativeDeltaPct, warning };
}

// ── ALC-325 : cohérence d'octave du Deck B (BPM affiché ↔ BPM utilisé) ───────────────────────────

/** ALC-325 : rapport croisé lisible entre deux tempos (le plus lisible des ×2 / ×1,5 / ÷2). */
export type OctaveCrossFactor = '×4' | '×2' | '×1.5' | '÷1.5' | '÷2' | '÷4' | '=';

/** ALC-325 : verdict de cohérence d'octave entre le BPM de référence (Deck A) et le candidat (Deck B). */
export interface OctaveCoherence {
  /** BPM brut du candidat (tel que lu/affiché par la télémétrie). */
  rawBpm: number;
  /** BPM du candidat ramené sur l'octave métrique de la référence — ce que le moteur utilise. */
  normalizedBpm: number;
  /** Facteur appliqué AU CANDIDAT pour le ramener sur l'octave de la référence : 0.5 = ÷2 (le candidat
   *  était trop haut), 2 = ×2 (il était trop bas), 0.25 / 4 pour un écart d'une octave et demie. */
  octaveFactor: number;
  /** Vrai quand une octave a réellement été repliée (l'affichage doit alors montrer la normalisation). */
  folded: boolean;
  /** Rapport croisé lisible (×2 / ×1.5 / ÷2 / ÷1.5 / =). */
  cross: OctaveCrossFactor;
  /** `playbackRate` normalisé puis borné au garde-fou dur — ce qui sera RÉELLEMENT joué. */
  playedRatio: number;
  /** Écart natif en % avant normalisation (référence = tempo le plus rapide). */
  nativeDeltaPct: number;
  /** `true` si l'écart natif est extrême (> `TEMPO_NATIVE_WARN_PCT`). */
  severe: boolean;
  /** Motif lisible à afficher quand `folded` (chip de télémétrie), sinon `null`. */
  note: string | null;
}

/** Nombre de replis d'octave par rapport à la référence (positif = candidat trop haut). */
function octaveSteps(referenceBpm: number, candidateBpm: number): number {
  const { effectiveSourceBpm } = computeNormalizedTempoRatio(candidateBpm, referenceBpm);
  if (!(effectiveSourceBpm > 0) || !(candidateBpm > 0)) return 0;
  return Math.round(Math.log2(effectiveSourceBpm / candidateBpm));
}

/**
 * ALC-325 — Cohérence d'octave du Deck secondaire : un titre dont le BPM brut est nettement hors
 * octave (×1,5 / ×2 / ÷2) par rapport au BPM de référence (ex. 163,0 face à 96,2) est replié sur
 * l'octave métrique la plus proche ; le verdict porte le BPM normalisé, le facteur appliqué, le
 * rapport croisé lisible et le `playbackRate` réellement jouable — l'affichage télémétrique et le
 * moteur lisent donc la MÊME valeur, sans écart artificiel de 2×. Fonction PURE.
 */
export function octaveCoherence(args: {
  referenceBpm: number;
  candidateBpm: number;
  warnPct?: number;
}): OctaveCoherence {
  const ref = Number.isFinite(args.referenceBpm) ? args.referenceBpm : 0;
  const raw = Number.isFinite(args.candidateBpm) ? args.candidateBpm : 0;
  const bounded = computeBoundedTempoRatio(raw, ref, args.warnPct ?? TEMPO_NATIVE_WARN_PCT);
  const steps = ref > 0 && raw > 0 ? octaveSteps(ref, raw) : 0;
  const octaveFactor = steps === 0 ? 1 : steps > 0 ? 2 ** steps : 1 / 2 ** -steps;
  const normalizedBpm = round(bounded.effectiveSourceBpm, 2);
  const folded = steps !== 0;
  const ratioRaw = ref > 0 && raw > 0 ? raw / ref : 1;
  // Le rapport affiché décrit la relation MUSICALE détectée : une relation ×1,5 (croche pointée /
  // triolet, ratio 1,4–1,6) est repliée par ×2 comme les autres, mais on la nomme pour expliquer le
  // repli ; au-delà d'une octave on affiche le facteur réel (×4 / ÷4).
  let cross: OctaveCrossFactor = '=';
  if (!folded) cross = '=';
  else if (ratioRaw >= 1.4 && ratioRaw <= 1.6) cross = '×1.5';
  else if (ratioRaw >= 0.62 && ratioRaw <= 0.72) cross = '÷1.5';
  else if (ratioRaw > 1) cross = octaveFactor <= 0.25 ? '×4' : '×2';
  else cross = octaveFactor >= 4 ? '÷4' : '÷2';
  return {
    rawBpm: round(raw, 2),
    normalizedBpm,
    octaveFactor: round(octaveFactor, 4),
    folded,
    cross: folded ? cross : '=',
    playedRatio: bounded.playedRatio,
    nativeDeltaPct: bounded.nativeDeltaPct,
    severe: bounded.nativeDeltaPct > (args.warnPct ?? TEMPO_NATIVE_WARN_PCT),
    note: folded
      ? `${round(raw, 1)} → ${normalizedBpm.toFixed(1)} BPM (${cross})${bounded.clamped ? ` · lecture ${bounded.playedRatio.toFixed(3)}×` : ''}`
      : null,
  };
}
