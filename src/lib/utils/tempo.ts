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

/**
 * ALC-444 : tempo EFFECTIF d'une platine — le tempo de base corrigé par la vitesse (pitch), à une
 * décimale. C'est la même grandeur que le moteur applique (`setDeckPitch` → `player.setPlaybackRate`),
 * et elle vit ici (module pur) pour être rejouée par les tests : une loi à runes n'est pas testable.
 */
export function computeEffectiveBpm(baseBpm: number, pitchPercent: number): number {
  const base = Number.isFinite(baseBpm) ? baseBpm : 0;
  const pct = Number.isFinite(pitchPercent) ? pitchPercent : 0;
  return Number((base * (1 + pct / 100)).toFixed(1));
}

/**
 * ALC-466 : VERDICT DE TEMPO MUSICAL — la réponse à une seule question : ces deux morceaux peuvent-ils
 * cohabiter, et sinon quelle platine faut-il bouger de combien ?
 *
 * Un écart en pourcentage ne dit rien à personne : `+67,80 %` sur `A 81,7 / B 137,1` est présenté comme
 * une erreur alors que c'est un rapport **3:2** presque juste (81,7 × 1,5 = 122,6). Inversement `+100 %`
 * est un rapport **2:1**, jouable en double-time. On teste donc les relations musicales — 1:1, 3:2, 4:3,
 * 2:1 et leurs inverses — et l'on ne garde que la meilleure, avec la cible écrite en BPM.
 *
 * `tolerancePct` (3 % par défaut) est l'écart maximal admis sur le rapport RETENU — pas sur 1:1.
 * `transposeSemitones` chiffre ce que le déplacement coûte à la voix : au-delà de ±3 %, un mashup
 * parallèle s'entend faux même si le rythme est juste.
 */
export type TempoRatioName = '1:1' | '3:2' | '2:3' | '4:3' | '3:4' | '2:1' | '1:2' | '—';

export interface TempoVerdict {
  /** Nom de la relation musicale retenue (« 3:2 », « 1:1 », « — » si l'une des platines est muette). */
  ratio: TempoRatioName;
  /** Facteur appliqué à A pour obtenir la cible sur B (`1` = même tempo, `1.5` = 3:2). */
  factor: number;
  /** Vrai si l'écart au rapport retenu tient dans la tolérance. */
  playable: boolean;
  /** Écart signé de B par rapport à A, en % (B plus rapide = positif) — l'ancien chiffre, conservé. */
  gapPct: number;
  /** BPM cible pour B (A × facteur). */
  targetBpm: number;
  /** Variation à appliquer à B pour atteindre la cible (%). */
  targetDeltaPct: number;
  /** Coût vocal du déplacement, en demi-tons (positif = la voix monte). */
  transposeSemitones: number;
  /** Étiquette courte, pour une pastille : « RATIO 3:2 · JOUABLE ». */
  label: string;
  /** Phrase française complète, pour une infobulle. */
  detail: string;
}

const TEMPO_CANDIDATES: Array<{ ratio: TempoRatioName; factor: number }> = [
  { ratio: '1:1', factor: 1 },
  { ratio: '3:2', factor: 1.5 },
  { ratio: '2:3', factor: 2 / 3 },
  { ratio: '4:3', factor: 4 / 3 },
  { ratio: '3:4', factor: 3 / 4 },
  { ratio: '2:1', factor: 2 },
  { ratio: '1:2', factor: 0.5 },
];

const fr = (n: number, digits = 1): string => n.toFixed(digits).replace('.', ',');

export function tempoVerdict(args: {
  bpmA: number;
  bpmB: number;
  tolerancePct?: number;
}): TempoVerdict {
  const a = Number.isFinite(args.bpmA) && args.bpmA > 0 ? args.bpmA : 0;
  const b = Number.isFinite(args.bpmB) && args.bpmB > 0 ? args.bpmB : 0;
  const tol = Number.isFinite(args.tolerancePct ?? NaN) ? Math.max(0, args.tolerancePct as number) : 3;
  if (!(a > 0 && b > 0)) {
    return {
      ratio: '—', factor: 1, playable: false, gapPct: 0, targetBpm: 0, targetDeltaPct: 0,
      transposeSemitones: 0, label: 'RATIO — ', detail: 'Charger les platines A et B pour juger le tempo.',
    };
  }
  const gapPct = (b / a - 1) * 100;
  // Meilleur candidat au sens du LOG du rapport : un rapport 2:1 est aussi « juste » qu'un 1:1.
  let best = TEMPO_CANDIDATES[0];
  let bestErr = Number.POSITIVE_INFINITY;
  for (const c of TEMPO_CANDIDATES) {
    const err = Math.abs(Math.log(b / a / c.factor));
    if (err < bestErr) { bestErr = err; best = c; }
  }
  const targetBpm = Number((a * best.factor).toFixed(2));
  const targetDeltaPct = Number(((targetBpm / b - 1) * 100).toFixed(2));
  const deviationPct = Number(((Math.exp(bestErr) - 1) * 100).toFixed(2));
  const playable = deviationPct <= tol;
  // Sous un quart de ton (0,25 demi-ton ≈ 25 cents), l'oreille ne nomme pas de transposition : on
  // écrit 0 plutôt qu'un « 0,3 demi-ton » qui laisse croire à un décalage audible.
  const rawSemis = 12 * Math.log2(1 + targetDeltaPct / 100);
  const transposeSemitones = Math.abs(rawSemis) < 0.5 ? 0 : Number(rawSemis.toFixed(1));
  /**
   * ALC-476 — LE LIBELLÉ ORIENTÉ DÉCISION.
   *
   * « IMPOSSIBLE » énonçait un constat sans issue, et restait affiché en permanence dans la barre de
   * transport (capture du 22 déc. 11h23). Une relation 3:2 n'est pas une panne : c'est un RAPPORT
   * rythmique, qui demande un choix — ÷2 / ×2 sur une platine, ou le stretch du pourcentage écrit.
   * Le libellé dit désormais ce choix ; le chiffre vient de `targetDeltaPct`, la même valeur que
   * l'infobulle et que le bouton d'alignement.
   */
  const base = best.ratio === '1:1' ? 'MÊME TEMPO' : `RATIO ${best.ratio}`;
  const stretchPct = Math.round(Math.abs(targetDeltaPct));
  /**
   * ALC-493 : quand AUCUN rapport n'est jouable, la pastille ne doit PAS affirmer un ratio.
   * L'ancien libellé annonçait « RATIO 3:2 » pour une paire à 1,70 (81,7 ↔ 139,1) alors que sa propre
   * infobulle disait « aucun rapport jouable » — deux vérités contradictoires à l'écran.
   * Ici, l'absence est dite, et la mesure réelle la remplace.
   */
  const label = playable
    ? `${base} · JOUABLE`
    : `AUCUN RAPPORT · ${fr(a)} ↔ ${fr(b)} · STRETCH ~${stretchPct} % OU MESURES`;
  const detail = playable
    ? `A ${fr(a)} BPM × ${fr(best.factor, best.factor === 1 ? 1 : 2)} = ${fr(targetBpm)} BPM : ramener B à ${fr(targetBpm)} (${targetDeltaPct >= 0 ? '+' : ''}${fr(targetDeltaPct)} %) — écart au rapport ${fr(deviationPct, 2)} %, tolérance ${fr(tol)} %.`
    : `Aucun rapport jouable : A ${fr(a)} / B ${fr(b)} (écart ${gapPct >= 0 ? '+' : ''}${fr(gapPct, 2)} %). La meilleure relation reste ${best.ratio} en ramenant B à ${fr(targetBpm)} BPM (${targetDeltaPct >= 0 ? '+' : ''}${fr(targetDeltaPct)} %, soit ${transposeSemitones >= 0 ? '+' : ''}${fr(transposeSemitones)} demi-ton${Math.abs(transposeSemitones) > 1 ? 's' : ''} sur la voix) — au-delà de ±3 % de transposition, préférer un montage par MESURES.`;
  return {
    ratio: best.ratio, factor: best.factor, playable, gapPct: Number(gapPct.toFixed(2)),
    targetBpm, targetDeltaPct, transposeSemitones, label, detail,
  };
}

/**
 * ALC-469 (Méthode Ultime, étape « pitch-matching réparti ») : PARTAGER la correction de tempo entre les
 * DEUX platines au lieu de tout faire porter à B.
 *
 * Pourquoi : corriger 6 % de tempo sur une seule platine transposé la voix de ~1 demi-ton — ça s'entend.
 * Réparti symétriquement (A monte de δ, B descend de δ), chaque platine ne bouge que de la MOITIÉ de
 * l'écart, donc deux fois moins de transposition, et le rapport musical visé est atteint exactement.
 *
 *   δ = (bpmB − f·bpmA) / (bpmB + f·bpmA)      avec f = facteur de la relation visée (1 pour 1:1, 1,5 pour 3:2)
 *   A : +δ %      B : −δ %      ⇒  bpmB(1−δ) = f · bpmA(1+δ)
 *
 * `transparencyPct` (3 % par défaut ≈ 51 cents) est le seuil au-delà duquel la correction s'entend comme
 * une transposition : au-delà, le plan est rendu quand même, mais il est MARQUÉ — c'est une alerte, pas un
 * refus, parce qu'un mashup peut vouloir ce demi-ton.
 */
export interface PitchSplitPlan {
  ratio: TempoRatioName;
  factor: number;
  /** Corrections à appliquer, en % (positif = accélérer la platine). */
  pitchA: number;
  pitchB: number;
  centsA: number;
  centsB: number;
  /** Ce qu'il aurait fallu faire sur B seule — pour comparer et expliquer le gain. */
  pitchBAlone: number;
  bpmAAfter: number;
  bpmBAfter: number;
  transparent: boolean;
  transparencyPct: number;
  label: string;
  detail: string;
}

const pctToCents = (pct: number): number => Number((1200 * Math.log2(1 + pct / 100)).toFixed(1));

export function splitPitchMatch(args: {
  bpmA: number;
  bpmB: number;
  transparencyPct?: number;
  tolerancePct?: number;
  strategy?: 'split' | 'b-only';
}): PitchSplitPlan {
  const a = Number.isFinite(args.bpmA) && args.bpmA > 0 ? args.bpmA : 0;
  const b = Number.isFinite(args.bpmB) && args.bpmB > 0 ? args.bpmB : 0;
  const thr = Number.isFinite(args.transparencyPct ?? NaN) ? Math.abs(args.transparencyPct as number) : 3;
  const strategy = args.strategy ?? 'split';
  if (!(a > 0 && b > 0)) {
    return {
      ratio: '—', factor: 1, pitchA: 0, pitchB: 0, centsA: 0, centsB: 0, pitchBAlone: 0,
      bpmAAfter: 0, bpmBAfter: 0, transparent: false, transparencyPct: thr,
      label: 'PITCH RÉPARTI · —', detail: 'Charger les platines A et B pour calculer une correction.',
    };
  }
  const verdict = tempoVerdict({ bpmA: a, bpmB: b, tolerancePct: args.tolerancePct });
  const f = verdict.factor;
  const pitchBAlone = Number(((verdict.targetBpm / b) * 100 - 100).toFixed(2));
  let pitchA = 0;
  let pitchB = pitchBAlone;
  if (strategy === 'split') {
    const delta = (b - f * a) / (b + f * a);
    pitchA = Number((delta * 100).toFixed(2));
    pitchB = Number((-delta * 100).toFixed(2));
  }
  const bpmAAfter = Number((a * (1 + pitchA / 100)).toFixed(3));
  const bpmBAfter = Number((b * (1 + pitchB / 100)).toFixed(3));
  const transparent = Math.abs(pitchA) <= thr && Math.abs(pitchB) <= thr;
  const sign = (v: number): string => `${v >= 0 ? '+' : ''}${fr(v, 2)}`;
  const label = strategy === 'split'
    ? `PITCH RÉPARTI · A ${sign(pitchA)} % / B ${sign(pitchB)} %${transparent ? '' : ' · HORS SEUIL'}`
    : `PITCH SUR B · ${sign(pitchB)} %${transparent ? '' : ' · HORS SEUIL'}`;
  const detail = strategy === 'split'
    ? `Relation ${verdict.ratio} (${fr(f, 2)}×) : A ${fr(a, 2)} → ${fr(bpmAAfter, 2)} BPM (${sign(pitchA)} %, ${sign(pctToCents(pitchA))} cents), B ${fr(b, 2)} → ${fr(bpmBAfter, 2)} BPM (${sign(pitchB)} %, ${sign(pctToCents(pitchB))} cents). Sur B seule, la correction aurait été de ${sign(pitchBAlone)} % : la répartition divise la transposition par deux.${transparent ? '' : ` Attention : ${fr(thr, 1)} % de transparence dépassés — la voix change de hauteur.`}`
    : `Relation ${verdict.ratio} : B ${fr(b, 2)} → ${fr(bpmBAfter, 2)} BPM (${sign(pitchB)} %, ${sign(pctToCents(pitchB))} cents), A inchangée.`;
  return {
    ratio: verdict.ratio, factor: f, pitchA, pitchB,
    centsA: pctToCents(pitchA), centsB: pctToCents(pitchB), pitchBAlone,
    bpmAAfter, bpmBAfter, transparent, transparencyPct: thr, label, detail,
  };
}
