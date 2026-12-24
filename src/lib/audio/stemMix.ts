// ALC-187-1 : logique PURE du mix 4 Stems (source unique, testable sous `node --test`).
//
// Le store (`mixer.svelte.ts`) utilise des runes Svelte 5 et n'est pas importable sous Node
// (même constat que `tests/stemsStop.test.ts`). Toutes les lois de calcul sont donc
// centralisées ici, puis DÉLÉGUÉES par les actions du store : platines latérales et console
// centrale lisent les mêmes champs (`stemGains`, `stemMutes`) → la cohérence est garantie par
// construction (un seul objet de vérité par deck).

import { harmonicIntervalText, isDissonant, parseCamelot, relationFrom } from '$lib/audio/harmony'; // ALC-321 : fenêtres modulantes (source unique harmonique ALC-143)
import { computeNormalizedTempoRatio } from '$lib/utils/tempo'; // ALC-324 : écart de tempo normalisé à l'octave

export type StemMixPreset = 'all' | 'acapella' | 'instrumental' | 'theme';

/** Volumes utilisateur par défaut des 4 stems (100 % partout). */
export const STEM_DEFAULT_GAINS: Record<string, number> = {
  vocals: 1,
  drums: 1,
  bass: 1,
  other: 1,
};

/** Borne un volume utilisateur dans [0, 1] (valeurs non finies → 1). */
export function clampStemVolume(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));
}

/** ALC-222 : détecte une collision vocale — les deux platines ont leurs stems prêts ET VOIX actif partout. */
export function bothVocalsActive(
  aStatus: string,
  bStatus: string,
  aMutes: Record<string, boolean>,
  bMutes: Record<string, boolean>,
  opts?: { aVocalOnly?: boolean; bVocalOnly?: boolean }
): boolean {
  // ALC-333 : une platine « (vocal only) » n'aura JAMAIS `stemsStatus === 'ready'` (aucune séparation
  // n'est lancée) : sans cette reconnaissance, le mashup la comptait « sans voix » et l'alerte de
  // collision vocale ne pouvait jamais se déclencher alors que la piste chante bel et bien.
  const aVoice = opts?.aVocalOnly ? true : aStatus === 'ready';
  const bVoice = opts?.bVocalOnly ? true : bStatus === 'ready';
  return aVoice && bVoice && !aMutes.vocals && !bMutes.vocals;
}

/** ALC-222 : décision d'arbitrage AUTO VOIX — couper la voix B pendant une phrase chantée de A. */
export function autoVocalMuteDecision(aVocalActive: boolean, bMuted: boolean): 'mute' | 'none' {
  return aVocalActive && !bMuted ? 'mute' : 'none';
}

/** ALC-219 : message de retour UI affiché après un reset des stems (badge temporaire). */
export const STEMS_RESET_MESSAGE = 'STEMS RÉINITIALISÉS';
/** ALC-219 : message de confirmation après Aligner Tempo & Phase. */
export const TEMPO_PHASE_MESSAGE = 'TEMPO & PHASE ALIGNÉS';

/**
 * ALC-338 : verrou manuel du DJ sur la voix. `true` = voix audible, `false` = coupée.
 * Posé par le bouton « VOIX A + INST A (COUPER B) » ; appliqué par le SEUL écrivain des mutes
 * (`applyStemMutes`), donc ni l'arrangement, ni l'appel-réponse, ni le doublage ne peuvent le défaire.
 */
export interface ManualVocalLock {
  A: boolean;
  B: boolean;
}

export type VocalSoloStemMutes = Record<'vocals' | 'drums' | 'bass' | 'other', boolean>;

const INSTRUMENTAL_STEMS_LOCK = ['drums', 'bass', 'other'] as const;

/**
 * Loi pure : calcule les mutes de la bascule « Voix A + Inst A (couper B) ».
 * - A : `vocals` audible ; les instrumentaux DÉJÀ choisis par le DJ sont conservés ;
 *   seulement si aucun instrumental n'est audible sur A, ils sont rétablis (sans rien couper d'autre).
 * - B : tous les stems coupés (voix + secondaires) : aucune fuite de B ne subsiste.
 */
export function planDeckAVocalOverDeckAInst(
  mutesA: Partial<Record<string, boolean>>,
  mutesB: Partial<Record<string, boolean>>
): {
  mutesA: VocalSoloStemMutes;
  mutesB: VocalSoloStemMutes;
  lock: ManualVocalLock;
  instrumentalsRestored: boolean;
} {
  const a: VocalSoloStemMutes = {
    vocals: false,
    drums: !!mutesA.drums,
    bass: !!mutesA.bass,
    other: !!mutesA.other,
  };
  const anyInstrumentalAudible = INSTRUMENTAL_STEMS_LOCK.some((s) => !a[s]);
  let instrumentalsRestored = false;
  if (!anyInstrumentalAudible) {
    a.drums = false;
    a.bass = false;
    a.other = false;
    instrumentalsRestored = true;
  }
  return {
    mutesA: a,
    mutesB: { vocals: true, drums: true, bass: true, other: true },
    lock: { A: true, B: false },
    instrumentalsRestored,
  };
}

/** Loi pure : mute effectif de `vocals` sous verrou (`undefined` = pas de verrou, mute demandé). */
export function effectiveVocalMute(lockAudible: boolean | undefined, requestedMuted: boolean): boolean {
  return lockAudible === undefined ? requestedMuted : !lockAudible;
}

/** Loi pure : vrai quand A chante avec ses instruments et B est coupée (témoin du bouton). */
export function isDeckAVocalSoloActive(lock: ManualVocalLock | null | undefined): boolean {
  return !!lock && lock.A === true && lock.B === false;
}

/** ALC-214 : état « mixture complète » des mutes (aucun stem coupé). */
export function freshStemMutes(): Record<string, boolean> {
  return { vocals: false, drums: false, bass: false, other: false };
}

/** ALC-214 : gains unitaires (100 %) pour les 4 stems. */
export function unitStemGains(): Record<string, number> {
  return { vocals: 1, drums: 1, bass: 1, other: 1 };
}

/**
 * Gain effectif d'un stem : muet → 0, sinon le volume utilisateur.
 * `effectiveGain = muted ? 0 : volume` (ALC-187-1).
 */
export function effectiveStemGain(
  mutes: Record<string, boolean>,
  gains: Record<string, number>,
  stem: string
): number {
  return mutes[stem] ? 0 : clampStemVolume(gains[stem] ?? 1);
}

/**
 * Applique un preset aux mutes sans toucher aux volumes : TOUT (aucun mute),
 * ACAPELLA (uniquement la voix), INST (tout sauf la voix). Retourne un nouveau
 * record (immutabilité fonctionnelle).
 */
export function applyStemPreset(
  mutes: Record<string, boolean>,
  preset: StemMixPreset
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...mutes };
  const stems = Object.keys(next).length > 0 ? Object.keys(next) : ['vocals', 'drums', 'bass', 'other'];
  if (preset === 'all') {
    for (const k of stems) next[k] = false;
  } else if (preset === 'acapella') {
    for (const k of stems) next[k] = k !== 'vocals';
  } else if (preset === 'theme') {
    // Crossover OST × OST — Platine Thème : seul `other` (cordes/cuivres/thème), drums+bass+vocals coupés.
    for (const k of stems) next[k] = k !== 'other';
  } else {
    // instrumental (Platine Rythmique d'un crossover : drums + bass + other actifs, vocals muté)
    for (const k of stems) next[k] = k === 'vocals';
  }
  return next;
}

/**
 * ALC-188-2 : un stem est AUDIBLE si non muet ET volume effectif > 0.02 (source unique de la
 * synchro latérale ⟷ centrale — les boutons des tiroirs utilisent CETTE définition).
 */
export function stemActive(
  mutes: Record<string, boolean>,
  gains: Record<string, number>,
  stem: string
): boolean {
  return !mutes[stem] && clampStemVolume(gains[stem] ?? 1) > 0.02;
}

/**
 * ALC-273-3 : adoucissement spectral du stem `VOIX SEULE` en rôle `'vocal'` du mashup — filtre doux
 * de dé-dureté (`de-harsh` : creux peaking **-2,0 dB @ 2 800 Hz, Q = 1.4**) en COMPLÉMENT du passe-haut
 * **115 Hz**, afin d'atténuer les artefacts métalliques HTDemucs des voix chargées (chœurs/réverbation,
 * ex. *Army of Lovers – Crucified*). Ne touche pas aux autres rôles.
 */
export const VOCAL_DEHARSH = {
  highpassHz: 115,
  deHarshHz: 2800,
  deHarshGainDb: -2.0,
  deHarshQ: 1.4,
} as const;

export interface VocalRoleFilterSpec {
  highpassHz: number;
  deHarshHz: number;
  deHarshGainDb: number;
  deHarshQ: number;
}

/** Spec d'adoucissement spectral pour une platine en rôle `'vocal'` (`VOIX SEULE`) — `null` sinon. */
export function vocalRoleFilterFor(role: string | null | undefined): VocalRoleFilterSpec | null {
  return role === 'vocal' ? { ...VOCAL_DEHARSH } : null;
}

/**
 * ALC-328 : lissage/enrobage (« polish ») du stem VOCAL — en COMPLÉMENT du dé-dureté d'ALC-273-3,
 * il arrondit les duretés/artefacts HTDemucs par un passe-bas **doux** (les sibilances et souffles
 * métalliques vivent au-dessus de ~9,5 kHz) et un soupçon de **réverbération contrôlée** (surcroît
 * d'envoi vers la réverbération partagée de la platine — jamais le `wet` du bus, qui a un seul
 * écrivain). DÉSACTIVABLE : au retrait, la coupure et l'envoi reviennent EXACTEMENT au nominal.
 */
export const VOCAL_POLISH = {
  /** Passe-bas de lissage (Hz). ALC-331 : remonté de 9 500 à **11 000 Hz** — un passe-bas à 9,5 kHz
   *  rendait la voix sourde ; à 11 kHz il ne fait plus que retirer le « fizz » de séparation. */
  softLowPassHz: 11000,
  softLowPassQ: 0.5,
  /** Facteur appliqué au niveau d'envoi nominal vers la réverbération partagée (léger surcroît). */
  reverbSendFactor: 1.8,
  /** ALC-329 : PLAFOND du surcroît d'envoi — « sans noyer la voix » : la voix reste sèche-dominante,
   *  on ne fait que l'enrober. Un facteur au-delà de 2 noierait le texte chanté dans la queue. */
  reverbSendFactorMax: 2,
  /** Rampe de pose/retrait (secondes) — jamais un saut sec. */
  rampSeconds: 0.08,
  /** ALC-331 : creux nasal — RÉDUIT (−0,8 dB, Q 1,6) et non plus −1,5 dB : creuser 1,8 kHz
   *  évide le timbre (voix « dans un seau »). Corrige la voix sourde du Deck B. */
  nasalNotchHz: 1800,
  nasalNotchQ: 1.6,
  nasalCutDb: -0.6,
  /** ALC-331 : bande d'AIR — c'est une BOSSE, plus une atténuation (−1,5 dB étouffait la diction) :
   *  l'intelligibilité des consonnes vit au-dessus de 8 kHz. */
  airShelfHz: 10000,
  airBoostDb: 0.8,
  /** ALC-330 : bande des artefacts d'étirement/séparation (HTDemucs laisse un « bruit musical »
   *  autour de 5 kHz) — creux étroit, ADOUCI (ALC-331 : −1,0 → −0,6 dB) pour ne pas ternir. */
  artifactNotchHz: 5200,
  artifactNotchQ: 0.7,
  artifactCutDb: -0.5,
  /** ALC-330/331 : présence de la voix (intelligibilité) — bosse qui porte la diction, plafonnée
   *  (`presenceBoostDbMax`) pour ne jamais devenir une dureté. */
  presenceHz: 2600,
  presenceQ: 0.7,
  presenceBoostDb: 1.4,
  presenceBoostDbMax: 2,
} as const;

/**
 * ALC-331 — GARDE-FOU DE CLARTÉ : la somme des corrections du lissage ne doit JAMAIS atténuer la
 * bande d'articulation (où vit la diction) ni la bande d'air (consonnes). Un `VOCAL_POLISH` qui
 * empile quatre creux rend la voix sourde — c'est exactement le défaut signalé sur le Deck B, et
 * ce garde-fou POUR est ce qui empêche la régression de revenir au prochain ajustement.
 */
export function vocalClarityGuard(spec: VocalPolishSpec): {
  articulationDb: number;
  airDb: number;
  dulling: boolean;
  reason: string;
} {
  // Bande d'articulation : creux nasal + bosse de présence + creux des artefacts (somme additive,
  // approximation conservative : chaque bande est étroite et disjointe).
  const articulationDb = Number((spec.nasalGainDb + spec.presenceGainDb + spec.artifactGainDb).toFixed(3));
  const airDb = Number(spec.airGainDb.toFixed(3));
  const dulling = articulationDb < 0 || airDb < 0;
  return {
    articulationDb,
    airDb,
    dulling,
    reason: dulling
      ? `lissage ASSOURDISSANT : articulation ${articulationDb} dB, air ${airDb} dB`
      : `clarté préservée : articulation +${articulationDb} dB, air +${airDb} dB`,
  };
}

/**
 * ALC-331 — ÉTIREMENT TEMPOREL ET DICTION : un vocal joué loin de 1,0× (time-stretch du beatmatch)
 * perd de la netteté sur les consonnes. On compense par un léger appui de présence **borné** (jamais
 * plus de `DICTION_STRETCH.maxBoostDb`), nul tant que l'étirement reste modéré : aucune correction
 * inutile sur un vocal joué à son tempo.
 */
export const DICTION_STRETCH = {
  /** Écart de vitesse en deçà duquel aucune compensation n'est appliquée. */
  deadbandRatio: 0.04,
  /** Appui de présence par tranche de 10 % d'écart de vitesse (dB). */
  dbPerTenPercent: 0.5,
  /** Plafond de la compensation (dB). */
  maxBoostDb: 1,
} as const;

export function dictionStretchCompensationDb(playbackRate?: number | null): number {
  const r = Number.isFinite(playbackRate) && (playbackRate as number) > 0 ? (playbackRate as number) : 1;
  const excess = Math.max(0, Math.abs(r - 1) - DICTION_STRETCH.deadbandRatio);
  if (excess <= 0) return 0;
  const db = (excess / 0.1) * DICTION_STRETCH.dbPerTenPercent;
  return Number(Math.min(DICTION_STRETCH.maxBoostDb, Math.max(0, db)).toFixed(3));
}

/**
 * ALC-408 — *Auto-Match Vocal* (inspiré de la mise à niveau Matchering / UVR6) : au lieu de retoucher
 * la voix « à l'aveugle », on la CALE sur l'équilibre réel du lit instrumental porteur
 * (`A.drums + A.bass + A.other`). Complément — jamais substitut — du *Vocal Pocket* (creux 2 kHz sur
 * `other`) et de la *Shared Glue Reverb* : ici on agit sur le niveau et le timbre de la VOIX.
 *
 * Bornes : trim de niveau ±4.5 dB (jamais de saturation), brillance −3.0..+3.5 dB (peaking 3.2 kHz),
 * chaleur −3.0..+2.0 dB (lowshelf 250 Hz).
 */
export const VOCAL_MATCH = {
  /** Bornes STRICTES du trim de niveau moyen de la voix (ALC-414 : plafond relevé de +4.5 à +9.0 dB
   *  pour rattraper les écarts de 10 à 12 dB entre un master moderne et une voix d'*extended mix*). */
  gainTrimDbMin: -4.5,
  gainTrimDbMax: 9.0,
  /** ALC-414 : part du PIC en deçà de laquelle une trame d'enveloppe n'est PAS du chant (silence
   *  d'intro, respiration, break). Le RMS vocal est mesuré sur les SEULES trames actives — une
   *  moyenne « à plat » noyée par les silences sous-estimait la voix et le trim restait trop bas. */
  activeFrameRatio: 0.25,
  /** Brillance vocale — peaking 3 200 Hz. */
  presenceHz: 3200,
  presenceQ: 0.9,
  presenceDbMin: -3.0,
  presenceDbMax: 3.5,
  /** Chaleur bas-médium — lowshelf 250 Hz. */
  warmthHz: 250,
  warmthDbMin: -3.0,
  warmthDbMax: 2.0,
  /** Pente « déficit voix/lit → chaleur » : 0,25 dB de chaleur par dB de voix manquant. */
  warmthSlope: 0.25,
  /** Lit instrumental considéré comme DENSE (−6 dBFS RMS) ou AÉRÉ (−36 dBFS RMS) — pilote la brillance. */
  bedLoudRmsDb: -6,
  bedQuietRmsDb: -36,
  /** Plancher de silence : en deçà, profil NEUTRE (aucune correction inventée sur un silence). */
  silenceFloorDb: -60,
  /** Rampe anti-clic d'application (secondes) — jamais un saut sec dans la chaîne WebAudio. */
  rampSeconds: 0.08,
} as const;

/** Profil d'adaptation de la voix au lit instrumental (ALC-408) — trois corrections bornées, en dB. */
export interface VocalMatchProfile {
  /** Trim de niveau moyen de la voix (borné −4.5..+9.0 dB depuis ALC-414). */
  gainTrimDb: number;
  /** Brillance vocale autour de 3 200 Hz (bornée −3.0..+3.5 dB). */
  presenceShelfDb: number;
  /** Chaleur bas-médium autour de 250 Hz (bornée −3.0..+2.0 dB). */
  warmthDb: number;
}

/** Profil neutre : `0 dB` partout — l'état de repos EXACT (repli et réinitialisation). */
export const VOCAL_MATCH_NEUTRAL: VocalMatchProfile = { gainTrimDb: 0, presenceShelfDb: 0, warmthDb: 0 };

/** Borne une valeur dans `[min, max]` (non finie → `min`). */
function clampRangeDb(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/** Arrondi au millième — même convention que les autres lois de mixage. */
function round3(v: number): number {
  return Number(v.toFixed(3));
}

/**
 * ALC-408 — Niveau RMS (dBFS) d'une enveloppe d'amplitude (`Float32Array` 0..1, cf.
 * `Player.computeEnvelope`). Une enveloppe absente, vide ou nulle rend `-Infinity` : l'appelant
 * retombe alors sur le profil neutre, jamais sur une correction arbitraire.
 */
export function envelopeRmsDb(envelope: ArrayLike<number> | null | undefined): number {
  if (!envelope || envelope.length === 0) return -Infinity;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < envelope.length; i++) {
    const v = Number(envelope[i]);
    if (!Number.isFinite(v)) continue;
    sum += v * v;
    count++;
  }
  if (count === 0 || sum <= 0) return -Infinity;
  return 20 * Math.log10(Math.sqrt(sum / count));
}

/**
 * ALC-414 — Niveau RMS (dBFS) mesuré sur les **trames ACTIVES** uniquement : seules comptent les
 * trames dont l'amplitude dépasse `ratio` (0..1) fois le PIC de l'enveloppe. Une intro silencieuse, une
 * respiration ou un break instrumental ne tirent donc plus la moyenne vers le bas — c'est ce biais
 * « à plat » qui laissait la voix de B trop faible (le profil la croyait déjà au niveau).
 *
 * Repli : une enveloppe constante (100 % de ses trames au pic) rend EXACTEMENT `envelopeRmsDb` ;
 * `ratio <= 0` ou non fini → toutes les trames comptent. Pic nul (silence strict) → `-Infinity`.
 */
export function envelopeActiveRmsDb(
  envelope: ArrayLike<number> | null | undefined,
  activeFrameRatio: number = VOCAL_MATCH.activeFrameRatio
): number {
  if (!envelope || envelope.length === 0) return -Infinity;
  let peak = 0;
  let first = 0;
  let last = -1;
  for (let i = 0; i < envelope.length; i++) {
    const v = Number(envelope[i]);
    if (!Number.isFinite(v)) continue;
    if (last < 0) first = i;
    last = i;
    if (v > peak) peak = v;
  }
  if (last < 0 || peak <= 0) return -Infinity;
  const ratio = Number.isFinite(activeFrameRatio) && activeFrameRatio > 0 ? activeFrameRatio : 0;
  const floor = peak * ratio;
  let sum = 0;
  let count = 0;
  for (let i = first; i <= last; i++) {
    const v = Number(envelope[i]);
    if (!Number.isFinite(v) || v < floor) continue;
    sum += v * v;
    count++;
  }
  // Un plancher qui éliminerait TOUT (pic isolé entouré de silence) : la trame du pic fait foi.
  if (count === 0) {
    sum = peak * peak;
    count = 1;
  }
  return 20 * Math.log10(Math.sqrt(sum / count));
}

/**
 * ALC-408 — *Auto-Match Vocal* : profil d'égalisation et de mise à niveau RMS, calculé PUREMENT à
 * partir des enveloppes d'amplitude (aucun accès WebAudio, donc testable sous `node --test`).
 *
 * - `instEnvelopes` : les enveloppes du LIT instrumental (`drums`, `bass`, `other` de la platine
 *   porteuse) — leurs puissances sont sommées (sources indépendantes), pas moyennées ;
 * - `vocalEnvelope` : l'enveloppe du stem `vocals` de la platine vocale ;
 * - `targetRmsDb` : cible de niveau optionnelle ; à défaut, la voix est calée sur le lit lui-même.
 *
 * ALC-414 : les DEUX côtés sont mesurés sur leurs **trames actives** (`envelopeActiveRmsDb`) — la
 * comparaison porte donc sur le chant tel qu'il s'entend, jamais sur ses silences. Sur une enveloppe
 * constante (tests), la mesure est identique à `envelopeRmsDb`.
 *
 * Rend trois corrections BORNÉES :
 * 1. `gainTrimDb` ∈ −4.5..+9.0 — cale le niveau moyen de la voix sur la cible (jamais de saturation) ;
 * 2. `presenceShelfDb` ∈ −3.0..+3.5 — un lit dense (proche de 0 dBFS) laisse peu de place à la
 *    brillance vocale, un lit aéré en réclame (peaking 3 200 Hz) ;
 * 3. `warmthDb` ∈ −3.0..+2.0 — une voix en DÉFICIT paraîtrait maigre (on réchauffe le bas-médium) ;
 *    une voix dominante empâterait le mix (on l'éclaircit légèrement) — lowshelf 250 Hz.
 *
 * Repli NEUTRE (`0 dB` partout) dès qu'une enveloppe manque, est vide ou silencieuse.
 */
export function computeVocalMatchProfile(
  instEnvelopes: ReadonlyArray<ArrayLike<number> | null | undefined> | null | undefined,
  vocalEnvelope: ArrayLike<number> | null | undefined,
  targetRmsDb?: number | null,
): VocalMatchProfile {
  const vocalDb = envelopeActiveRmsDb(vocalEnvelope);
  const bedDbs = (instEnvelopes ?? [])
    .map((env) => envelopeActiveRmsDb(env))
    .filter((db) => Number.isFinite(db));
  if (!Number.isFinite(vocalDb) || bedDbs.length === 0) return { ...VOCAL_MATCH_NEUTRAL };

  const bedPower = bedDbs.reduce((acc, db) => acc + Math.pow(10, db / 10), 0);
  const bedDb = bedPower > 0 ? 10 * Math.log10(bedPower) : -Infinity;
  if (!Number.isFinite(bedDb)) return { ...VOCAL_MATCH_NEUTRAL };
  // Silence d'un côté ou de l'autre : aucune correction inventée.
  if (vocalDb <= VOCAL_MATCH.silenceFloorDb || bedDb <= VOCAL_MATCH.silenceFloorDb) {
    return { ...VOCAL_MATCH_NEUTRAL };
  }

  // 1. Niveau : la voix rejoint la cible (le lit instrumental par défaut), sans jamais dépasser
  //    +9.0 dB (ALC-414 : le plafond relevé rattrape un master moderne face à une voix ancienne).
  const target = Number.isFinite(targetRmsDb as number) ? (targetRmsDb as number) : bedDb;
  const gainTrimDb = clampRangeDb(
    target - vocalDb,
    VOCAL_MATCH.gainTrimDbMin,
    VOCAL_MATCH.gainTrimDbMax,
  );

  // 2. Brillance : `density` va de 0 (lit dense) à 1 (lit aéré).
  const density = clampRangeDb(
    (bedDb - VOCAL_MATCH.bedLoudRmsDb) / (VOCAL_MATCH.bedQuietRmsDb - VOCAL_MATCH.bedLoudRmsDb),
    0,
    1,
  );
  const presenceShelfDb = clampRangeDb(
    VOCAL_MATCH.presenceDbMin +
      (VOCAL_MATCH.presenceDbMax - VOCAL_MATCH.presenceDbMin) * density,
    VOCAL_MATCH.presenceDbMin,
    VOCAL_MATCH.presenceDbMax,
  );

  // 3. Chaleur : déficit de la voix par rapport au lit (positif = voix plus faible que le lit).
  const warmthDb = clampRangeDb(
    (bedDb - vocalDb) * VOCAL_MATCH.warmthSlope,
    VOCAL_MATCH.warmthDbMin,
    VOCAL_MATCH.warmthDbMax,
  );

  return {
    gainTrimDb: round3(gainTrimDb),
    presenceShelfDb: round3(presenceShelfDb),
    warmthDb: round3(warmthDb),
  };
}

/** ALC-328 : fréquence de coupure NOMINALE du passe-bas du stem vocal (avant tout lissage). */
export const STEM_VOCAL_LOWPASS_HZ = 11500;

/** ALC-328 / ALC-329 : spec de lissage vocal — nominal → cible — `null` hors rôle `'vocal'`. */
export interface VocalPolishSpec {
  enabled: boolean;
  nominalLowPassHz: number;
  targetLowPassHz: number;
  lowPassQ: number;
  reverbSendFactor: number;
  rampSeconds: number;
  /** ALC-329 : creux nasal (dB, ≤ 0) — 0 hors mode renforcé ou au repos. */
  nasalGainDb: number;
  nasalNotchHz: number;
  nasalNotchQ: number;
  /** ALC-329 : shelf d'air (dB, ≤ 0) — 0 hors mode renforcé ou au repos. */
  airGainDb: number;
  airShelfHz: number;
  /** ALC-330 : creux des artefacts de séparation (dB, ≤ 0) — 0 hors mode renforcé ou au repos. */
  artifactGainDb: number;
  artifactNotchHz: number;
  artifactNotchQ: number;
  /** ALC-330 : bosse de présence (dB, ≥ 0, PLAFONNÉE) — 0 hors mode renforcé ou au repos. */
  presenceGainDb: number;
  presenceHz: number;
  presenceQ: number;
  /** ALC-330 : la présence reste-t-elle sous le plafond (jamais une dureté) ? */
  presenceWithinCeiling: boolean;
  /** ALC-329 : le surcroît d'envoi est-il resté sous le plafond « sans noyer la voix » ? */
  sendWithinCeiling: boolean;
}

/**
 * ALC-328 — Spec de lissage du stem vocal d'une platine : `null` si la platine n'est pas en rôle
 * `'vocal'` (le lissage ne s'applique JAMAIS à une platine instrumentale). Activé → coupure douce
 * (9,5 kHz) et envoi de réverbération ×1,8 ; désactivé → retour au nominal strict (11,5 kHz, ×1).
 * ALC-329 : `reinforced = true` ajoute le renfort qualité du Deck B (creux nasal −1,5 dB @ 1 800 Hz
 * Q 1,0 + shelf d'air −1,5 dB @ 8 kHz) — équilibre spectral sans ternir le corps de la voix — et
 * BORNE le surcroît d'envoi (`reverbSendFactorMax` = 2) pour ne pas noyer la voix.
 */
export function vocalPolishSpec(
  role: string | null | undefined,
  enabled: boolean,
  reinforced = false,
  stretchRate = 1
): VocalPolishSpec | null {
  if (role !== 'vocal') return null;
  const on = !!enabled;
  const factor = on ? VOCAL_POLISH.reverbSendFactor : 1;
  const capped = Math.min(factor, VOCAL_POLISH.reverbSendFactorMax);
  const boost = on && !!reinforced;
  // ALC-331 : la présence porte en plus la compensation d'étirement temporel (diction), le tout
  // PLAFONNÉ — la netteté ne devient jamais une dureté. Et le lissage est **auto-corrigeant** : si la
  // somme des corrections atténuait la bande d'articulation (creux nasal + artefacts), la présence est
  // remontée DANS SA LIMITE jusqu'à la neutraliser — un lissage assourdissant est structurellement
  // impossible (cf. `vocalClarityGuard`, qui vérifie ce contrat).
  const stretch = boost ? dictionStretchCompensationDb(stretchRate) : 0;
  const cuts = VOCAL_POLISH.nasalCutDb + VOCAL_POLISH.artifactCutDb; // ≤ 0
  let presenceDb = boost ? VOCAL_POLISH.presenceBoostDb + stretch : 0;
  if (boost && presenceDb + cuts < 0) presenceDb = Math.min(VOCAL_POLISH.presenceBoostDbMax, -cuts);
  presenceDb = Math.min(presenceDb, VOCAL_POLISH.presenceBoostDbMax);
  return {
    enabled: on,
    nominalLowPassHz: STEM_VOCAL_LOWPASS_HZ,
    targetLowPassHz: on ? VOCAL_POLISH.softLowPassHz : STEM_VOCAL_LOWPASS_HZ,
    lowPassQ: VOCAL_POLISH.softLowPassQ,
    reverbSendFactor: capped,
    rampSeconds: VOCAL_POLISH.rampSeconds,
    nasalGainDb: boost ? VOCAL_POLISH.nasalCutDb : 0,
    nasalNotchHz: VOCAL_POLISH.nasalNotchHz,
    nasalNotchQ: VOCAL_POLISH.nasalNotchQ,
    airGainDb: boost ? VOCAL_POLISH.airBoostDb : 0,
    airShelfHz: VOCAL_POLISH.airShelfHz,
    // ALC-330/331 : creux des artefacts de séparation + appui de présence, tous deux bornés (le
    // premier ne peut qu'atténuer, le second est PLAFONNÉ — la netteté ne devient jamais une dureté).
    artifactGainDb: boost ? VOCAL_POLISH.artifactCutDb : 0,
    artifactNotchHz: VOCAL_POLISH.artifactNotchHz,
    artifactNotchQ: VOCAL_POLISH.artifactNotchQ,
    presenceGainDb: Number(presenceDb.toFixed(3)),
    presenceHz: VOCAL_POLISH.presenceHz,
    presenceQ: VOCAL_POLISH.presenceQ,
    presenceWithinCeiling: VOCAL_POLISH.presenceBoostDb <= VOCAL_POLISH.presenceBoostDbMax,
    sendWithinCeiling: factor <= VOCAL_POLISH.reverbSendFactorMax,
  };
}

/**
 * ALC-328 — État de **REPLI de la voix secondaire**. Quand la voix de la platine B ne peut pas être
 * positionnée/calée proprement, la tentation est de « combler » en prolongeant par défaut le chant
 * de la platine TITULAIRE. Ce plan l'INTERDIT : le comblement par la voix titulaire est le dernier
 * recours, **borné**, et jamais le défaut.
 */
export type VocalFallbackMode = 'aligned' | 'instrumental-breath' | 'owner-fill';

/** ALC-328 : plafond STRICT du comblement par la voix titulaire (mesures) — jamais au-delà. */
export const OWNER_FILL_MAX_MEASURES = 2;

export interface VocalFallbackPlan {
  mode: VocalFallbackMode;
  /** Ouvrir la voix de la platine titulaire pour combler ? RÉSERVÉ au seul mode `owner-fill`. */
  fillOwnerVocals: boolean;
  /** Ménager une respiration instrumentale propre (accompagnement seul) ? */
  instrumentalBreath: boolean;
  /** Durée MAX (mesures) d'un éventuel comblement par la voix titulaire (0 sinon). */
  ownerFillMaxMeasures: number;
  reason: string;
}

/**
 * ALC-328 — Décision PURE du repli vocal :
 *   • voix calée                    → `aligned` (aucune modulation de repli) ;
 *   • sinon respiration possible     → `instrumental-breath` — on préfère ménager une respiration
 *     instrumentale propre à prolonger le chant de la titulaire (le défaut visé) ;
 *   • sinon (aucune respiration ET voix titulaire exploitable) → `owner-fill`, **borné** à
 *     `OWNER_FILL_MAX_MEASURES` mesures — dernier recours explicite, jamais systématique.
 * `breathAvailable` absent = `true` (une respiration peut toujours être synthétisée, cf. ALC-320).
 */
export function resolveVocalFallback(args: {
  vocalAligned: boolean;
  breathAvailable?: boolean;
  ownerVocalUsable?: boolean;
}): VocalFallbackPlan {
  const aligned = !!args.vocalAligned;
  const breath = args.breathAvailable !== false;
  const owner = !!args.ownerVocalUsable;
  if (aligned) {
    return {
      mode: 'aligned',
      fillOwnerVocals: false,
      instrumentalBreath: false,
      ownerFillMaxMeasures: 0,
      reason: 'voix secondaire calée — aucune modulation de repli',
    };
  }
  if (breath || !owner) {
    return {
      mode: 'instrumental-breath',
      fillOwnerVocals: false,
      instrumentalBreath: true,
      ownerFillMaxMeasures: 0,
      reason: 'respiration instrumentale préférée au chant prolongé de la titulaire',
    };
  }
  return {
    mode: 'owner-fill',
    fillOwnerVocals: true,
    instrumentalBreath: false,
    ownerFillMaxMeasures: OWNER_FILL_MAX_MEASURES,
    reason: 'aucune respiration possible ET voix titulaire exploitable — comblement borné',
  };
}

/** ALC-328 : mutes de stems INDUITS par un plan de repli (pur, consommé par le store). */
export function vocalFallbackStemPlan(plan: VocalFallbackPlan): {
  muteOwnerVocals: boolean;
  openSecondaryVocals: boolean;
  instrumentalBreath: boolean;
} {
  return {
    // La voix de la platine TITULAIRE ne sert JAMAIS de bouche-trou (sauf comblement borné explicite).
    muteOwnerVocals: !plan.fillOwnerVocals,
    // La voix de la platine secondaire reste FERMÉE tant qu'elle n'est pas calée.
    openSecondaryVocals: plan.mode === 'aligned',
    instrumentalBreath: plan.instrumentalBreath,
  };
}

/**
 * ALC-329 — ALTERNANCE VOCALE appel-réponse (tour de parole) entre les voix des deux platines.
 * Un échange n'est jamais une coupure sèche : il se fait par RAMPES (entrée de la voix qui prend la
 * parole + sortie de celle qui la cède), la sortie étant assez LONGUE pour que le mute matériel soit
 * différé (cf. ALC-320) — sinon la rampe n'est jamais entendue.
 */
export const CALL_RESPONSE = {
  /** Durée MINIMALE d'un tour de parole (mesures) — un tour plus court n'est pas un appel-réponse. */
  minTurnMeasures: 4,
  /** Respiration instrumentale MINIMALE entre deux tours (mesures) — en dessous, échange direct. */
  minBreathMeasures: 2,
  /** Rampe d'échange (ms) : entrée ET sortie. >= 100 → le mute matériel est différé (ALC-320). */
  handoverRampMs: 220,
  /** Nombre de tours MAX d'un plan (borne le JSON/la structure affichée). */
  maxTurns: 8,
  /** ALC-330 : tolérance (mesures) du recalage des bornes du plan sur les repères du Rouleau. */
  markerToleranceMeasures: 1,
  /**
   * ALC-335 : les DERNIÈRES mesures de la séquence ne connaissent plus AUCUN échange de voix. Un
   * relais juste avant la fin (ou lorsque le plan se termine sur une respiration) fermait la voix
   * encore audible et produisait l'impression de « micro-coupure en fin de séquence » ; le dernier
   * tour de parole est désormais TENU jusqu'au bout.
   */
  finalHoldMeasures: 4,
} as const;

/**
 * ALC-335 — rampe plancher des bascules de stems PENDANT la lecture (ms). Un `rampMs = 0` n'est
 * légitime qu'AVANT le premier échantillon (lancement de partition) : en lecture il produit une
 * bascule sèche, donc un clic. Même valeur que `STEM_TRANSITION_RAMP_MS` du lecteur (90 ms), gardée
 * ici pour que la loi de rampe reste PURE et testable sans dépendance WebAudio.
 */
export const SEQUENCE_SOFT_RAMP_MS = 90;

/**
 * ALC-335 — loi de rampe EFFECTIVE d'une bascule de stems : en lecture on ne descend jamais sous
 * `SEQUENCE_SOFT_RAMP_MS` (aucune bascule sèche, donc aucun clic ni micro-coupure) ; à l'arrêt, la
 * valeur demandée est conservée (le lancement garde sa bascule nette, rien ne joue encore). PURE.
 */
export function effectiveStemRampMs(requestedMs: number, playing: boolean, floorMs = SEQUENCE_SOFT_RAMP_MS): number {
  const req = Number.isFinite(requestedMs) ? Math.max(0, requestedMs) : 0;
  if (!playing) return req;
  const floor = Number.isFinite(floorMs) && floorMs > 0 ? floorMs : SEQUENCE_SOFT_RAMP_MS;
  return Math.max(req, floor);
}

/** ALC-329 : platine qui tient la parole. */
export type RelaySpeaker = 'A' | 'B';

export interface CallResponseWindow {
  /** Platine qui possède le créneau. */
  speaker: RelaySpeaker;
  /** `vocal` = tour de parole chanté ; `breath` = respiration instrumentale entre deux tours. */
  kind: 'vocal' | 'breath';
  /** Mesure d'entrée (incluse) sur l'axe du Rouleau. */
  startBar: number;
  /** Mesure de sortie (exclue) — jamais de chevauchement avec la fenêtre suivante. */
  endBar: number;
}

export interface CallResponsePlan {
  windows: CallResponseWindow[];
  /** Mesures où la parole change de platine — exactement les transitions à afficher sur le Rouleau. */
  handoverBars: number[];
  /** Rampe appliquée à chaque échange (ms). */
  rampMs: number;
  /** Nombre d'échanges (alternances) retenus. */
  alternations: number;
  reason: string;
}

function _sortedUniqueBars(list: number[] | undefined, from: number, to: number): number[] {
  if (!list || !list.length) return [];
  const out: number[] = [];
  for (const raw of list) {
    if (!Number.isFinite(raw)) continue;
    const v = Math.round(raw);
    if (v < from || v >= to) continue;
    if (!out.includes(v)) out.push(v);
  }
  out.sort((a, b) => a - b);
  return out;
}

/**
 * ALC-329 — Plan PUR d'une alternance **appel-réponse** : les deux voix se répondent tour à tour,
 * séparées par de vraies **respirations instrumentales** quand la place le permet, plutôt que de se
 * chevaucher (empilement confus) ou de retomber sur un repli rigide (une seule voix, ou une coupure
 * sèche). Les créneaux sont **contigus et sans recouvrement** ; chaque tour est quantifié sur le
 * début de strophe de la platine qui prend la parole, et borné à `minTurnMeasures`. Les échanges
 * sont calculés sur l'axe du score (mesures) et exposés (`handoverBars`) pour que le Rouleau affiche
 * EXACTEMENT ce que l'audio joue.
 */
export function planVocalCallResponse(args: {
  startBar: number;
  endBar: number;
  /** Débuts de strophes (en MESURES) par platine — hors créneaux ignorés. */
  stanzaStarts?: { A?: number[]; B?: number[] };
  maxTurns?: number;
}): CallResponsePlan {
  const from = Math.max(1, Math.floor(args.startBar || 1));
  const to = Math.max(from + 1, Math.ceil(args.endBar || from + 1));
  const maxTurns = Math.max(1, Math.min(16, Math.round(args.maxTurns ?? CALL_RESPONSE.maxTurns)));
  const pool: Record<RelaySpeaker, number[]> = {
    A: _sortedUniqueBars(args.stanzaStarts?.A, from, to),
    B: _sortedUniqueBars(args.stanzaStarts?.B, from, to),
  };
  // Une platine sans strophe détectée garde un tour possible (sinon l'alternance s'effondre sur une
  // seule voix — exactement le « repli rigide » que cette loi supprime).
  const hasAny = pool.A.length > 0 || pool.B.length > 0;
  if (!hasAny) {
    // Aucun début de strophe détecté : on découpe la portée en DEUX pour que l'alternance reste
    // réelle (un tour par platine) — un plan à une seule voix serait le « repli rigide » visé.
    const mid = from + Math.max(CALL_RESPONSE.minTurnMeasures, Math.floor((to - from) / 2));
    pool.A = [from];
    pool.B = [Math.min(to - 1, Math.max(from + 1, mid))];
  } else {
    if (!pool.A.length) pool.A = [from];
    if (!pool.B.length) pool.B = [from];
  }

  const windows: CallResponseWindow[] = [];
  let cursor = from;
  let speaker: RelaySpeaker = 'A';
  let made = 0;
  while (cursor < to && made < maxTurns) {
    const own = pool[speaker].filter((s) => s >= cursor);
    const start = Math.max(cursor, own.length ? Math.min(own[0], to) : cursor);
    if (start >= to) break;
    const other: RelaySpeaker = speaker === 'A' ? 'B' : 'A';
    // Le tour court jusqu'au prochain début de strophe, de l'une OU l'autre platine : dès que
    // quelqu'un doit reprendre la parole, le tour s'arrête (jamais de chevauchement des deux voix).
    const ownNext = pool[speaker].find((s) => s > start) ?? to;
    const otherNext = pool[other].find((s) => s > start) ?? to;
    let end = Math.min(ownNext, otherNext, to);
    if (end - start < CALL_RESPONSE.minTurnMeasures) {
      end = Math.min(to, Math.max(end, start + CALL_RESPONSE.minTurnMeasures));
    }
    if (end <= start) break;
    windows.push({ speaker, kind: 'vocal', startBar: start, endBar: end });
    made++;
    if (end >= to) break;
    // Respiration instrumentale : seulement s'il RESTE un tour à venir (sinon elle avalerait la fin
    // du morceau) et si la place entre les deux tours le permet.
    if (otherNext < to && otherNext - end >= CALL_RESPONSE.minBreathMeasures) {
      windows.push({ speaker: other, kind: 'breath', startBar: end, endBar: otherNext });
      made++;
      cursor = otherNext;
    } else {
      cursor = end;
    }
    speaker = other;
  }

  const handoverBars: number[] = [];
  for (let i = 1; i < windows.length; i++) {
    if (windows[i].speaker !== windows[i - 1].speaker) handoverBars.push(windows[i].startBar);
  }
  return {
    windows,
    handoverBars,
    rampMs: CALL_RESPONSE.handoverRampMs,
    alternations: handoverBars.length,
    reason: hasAny
      ? `${windows.filter((w) => w.kind === 'vocal').length} tours · ${handoverBars.length} échanges`
      : 'aucune strophe détectée — un tour par platine (alternance neutre)',
  };
}

export interface CallResponseHandover {
  openDeck: RelaySpeaker;
  closeDeck: RelaySpeaker | null;
  rampMs: number;
  /** Rampe assez longue pour que le mute matériel soit DIFFÉRÉ (ALC-320) : la sortie s'entend. */
  deferredMute: boolean;
  /** Le geste du DJ prime : la voix cible a été coupée à la main → le relais cède. */
  blocked: boolean;
  reason: string;
}

/**
 * ALC-330 — ALIGNEMENT DU PLAN SUR LES MARQUEURS DU ROULEAU. L'affichage et l'audio ne peuvent
 * diverger que si les bornes du plan tombent ENTRE deux repères. On fait donc glisser chaque borne
 * interne sur le marqueur le plus proche **dans la tolérance** (±1 mesure par défaut) ; au-delà, la
 * borne est laissée telle quelle (on ne réécrit pas la musique pour faire joli). Les créneaux sont
 * recousus (partition préservée : `endBar` d'un créneau = `startBar` du suivant) et les mesures
 * d'échange sont recalculées — l'exécution audio se cale alors EXACTEMENT sur les indicateurs.
 */
export function alignCallResponseToMarkers(
  plan: CallResponsePlan,
  markerBars: number[],
  tolerance = 1
): CallResponsePlan {
  if (!plan.windows.length) return plan;
  const markers = [...new Set(markerBars.filter((b) => Number.isFinite(b)).map((b) => Math.round(b)))].sort(
    (a, b) => a - b
  );
  const boundaries: number[] = plan.windows.map((w) => w.startBar);
  boundaries.push(plan.windows[plan.windows.length - 1].endBar);
  const snap = (b: number, isFirst: boolean) => {
    if (isFirst || !markers.length) return b;
    let best: number | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const m of markers) {
      const d = Math.abs(m - b);
      if (d < bestD) {
        bestD = d;
        best = m;
      }
    }
    return best != null && bestD <= tolerance ? best : b;
  };
  const snapped = boundaries.map((b, i) => snap(b, i === 0));
  for (let i = 1; i < snapped.length; i++) {
    if (snapped[i] <= snapped[i - 1]) snapped[i] = snapped[i - 1] + 1; // monotone stricte
  }
  const windows: CallResponseWindow[] = [];
  for (let i = 0; i < plan.windows.length; i++) {
    const startBar = snapped[i];
    const endBar = snapped[i + 1];
    if (endBar <= startBar) continue;
    windows.push({ ...plan.windows[i], startBar, endBar });
  }
  const handoverBars: number[] = [];
  for (let i = 1; i < windows.length; i++) {
    if (windows[i].speaker !== windows[i - 1].speaker) handoverBars.push(windows[i].startBar);
  }
  return {
    ...plan,
    windows,
    handoverBars,
    alternations: handoverBars.length,
    reason: `${plan.reason} · aligné sur les marqueurs (±${tolerance} mesure)`,
  };
}

/** ALC-330 : tous les échanges tombent-ils sur un repère du Rouleau ? (contrôle pur, testable) */
export function callResponseFollowsRows(
  plan: CallResponsePlan,
  markerBars: number[]
): { aligned: boolean; unaligned: number[] } {
  const markers = new Set(markerBars.filter((b) => Number.isFinite(b)).map((b) => Math.round(b)));
  const unaligned = plan.handoverBars.filter((b) => !markers.has(Math.round(b)));
  return { aligned: unaligned.length === 0, unaligned };
}

/**
 * ALC-330 — PAS D'EXÉCUTION À UNE MESURE DONNÉE : ce que l'automate doit faire MAINTENANT pour que
 * l'alternance suive le plan (donc le Rouleau) pendant la lecture. Idempotent par construction :
 * tant que la platine qui tient la parole est celle du créneau courant, aucun échange n'est demandé.
 * Une **respiration** ne fait pas chanter l'autre voix : elle retire la voix courante par rampe pour
 * ne laisser que l'accompagnement (le vrai « tour de respiration »), puis le tour suivant rouvre.
 */
export interface CallResponseStep {
  window: CallResponseWindow | null;
  handover: boolean;
  speaker: RelaySpeaker | null;
  openVocals: boolean;
  closeDeck: RelaySpeaker | null;
  rampMs: number;
  blocked: boolean;
  reason: string;
}

export function callResponseStep(args: {
  plan: CallResponsePlan | null | undefined;
  bar: number;
  currentSpeaker: RelaySpeaker | null;
  djCut?: { A?: boolean; B?: boolean };
  /** ALC-335 : fin de séquence — le dernier tour est TENU, plus aucun échange (aucune coupure finale). */
  finalHold?: boolean;
}): CallResponseStep {
  const plan = args.plan;
  const bar = Number.isFinite(args.bar) ? Math.round(args.bar) : 1;
  if (!plan || !plan.windows.length) {
    return {
      window: null,
      handover: false,
      speaker: args.currentSpeaker,
      openVocals: false,
      closeDeck: null,
      rampMs: 0,
      blocked: false,
      reason: 'aucun plan d’alternance',
    };
  }
  const w =
    plan.windows.find((x) => bar >= x.startBar && bar < x.endBar) ??
    (bar >= plan.windows[plan.windows.length - 1].endBar ? plan.windows[plan.windows.length - 1] : plan.windows[0]);
  // ALC-335 : en fin de séquence, la voix en cours est TENUE — pas de relais tardif (le relais de
  // dernière minute fermait la voix audible et s'entendait comme une micro-coupure).
  if (args.finalHold) {
    return {
      window: w,
      handover: false,
      speaker: args.currentSpeaker ?? w.speaker,
      openVocals: false,
      closeDeck: null,
      rampMs: 0,
      blocked: false,
      reason: `fin de séquence — le tour de ${args.currentSpeaker ?? w.speaker} est tenu jusqu’au bout (aucun échange)`,
    };
  }
  if (args.currentSpeaker === w.speaker) {
    return {
      window: w,
      handover: false,
      speaker: w.speaker,
      openVocals: false,
      closeDeck: null,
      rampMs: 0,
      blocked: false,
      reason: `${w.speaker} tient déjà la parole`,
    };
  }
  // Le geste du DJ prime : la voix du tour à venir a été coupée À LA MAIN → l'alternance cède.
  if (args.djCut?.[w.speaker] === true) {
    return {
      window: w,
      handover: false,
      speaker: args.currentSpeaker,
      openVocals: false,
      closeDeck: null,
      rampMs: 0,
      blocked: true,
      reason: `voix ${w.speaker} coupée par le DJ — tour sauté, aucune réouverture forcée`,
    };
  }
  return {
    window: w,
    handover: true,
    // ALC-335 : une RESPIRATION ne change PAS la platine qui tient la parole. Elle ne fait que retirer
    // la voix courante ; l'état reste donc sur cette platine, ce qui permet au tour suivant de
    // déclencher un vrai échange (`currentSpeaker !== w.speaker`) et de ROUVRIR la voix suivante.
    // Avant ce correctif, l'état passait au chanteur à venir dès la respiration : au tour suivant la
    // condition « il tient déjà la parole » était vraie et sa voix n'était JAMAIS rouverte — la voix
    // suivante restait muette après chaque respiration (silence en cascade, l'autre voix monopolisant
    // le mashup).
    speaker: w.kind === 'breath' ? args.currentSpeaker : w.speaker,
    // Pendant une respiration, PERSONNE ne chante : on ne fait que retirer la voix courante.
    openVocals: w.kind === 'vocal',
    closeDeck: args.currentSpeaker,
    rampMs: CALL_RESPONSE.handoverRampMs,
    blocked: false,
    reason:
      w.kind === 'breath'
        ? `respiration instrumentale à M${w.startBar} — la voix se retire par rampe (accompagnement seul) ; ${args.currentSpeaker ?? 'la platine'} garde l’état pour rouvrir le tour suivant`
        : `échange de parole vers ${w.speaker} à M${w.startBar} — rampe ${CALL_RESPONSE.handoverRampMs} ms, mute différé`,
  };
}

/** ALC-330 : prochain événement du plan STRICTEMENT après cette mesure (`null` = fin de plan). */
export function nextCallResponseEvent(
  plan: CallResponsePlan | null | undefined,
  bar: number
): { bar: number; kind: 'vocal' | 'breath'; speaker: RelaySpeaker } | null {
  if (!plan || !plan.windows.length) return null;
  const b = Number.isFinite(bar) ? Math.round(bar) : 1;
  const next = plan.windows.find((w) => w.startBar > b);
  return next ? { bar: next.startBar, kind: next.kind, speaker: next.speaker } : null;
}

/**
 * ALC-335 — l'alternance peut-elle s'ARMER TOUTE SEULE ? Exigences cumulées : une séquence LANCÉE
 * (mashup ou partition — on n'automatise jamais les voix d'un simple enchaînement DJ), un plan qui
 * comporte au moins un échange, les DEUX platines portant une voix **exploitable** (stems montés),
 * et **aucune des deux voix coupée À LA MAIN** (`_djStemOverride`).
 *
 * ALC-335 RÉVISION ASSUMÉE (cf. ALC-331) : la condition portait auparavant sur « les deux voix
 * ACTUELLEMENT audibles (`!stemMutes.vocals`) ». Or la recette de mashup coupe par défaut la voix de
 * la platine instrumentale (ex. `instA_vocB` coupe `vocals` sur A) : l'alternance ne pouvait donc
 * JAMAIS s'armer sur le mashup OST × vocal et seule la voix B s'entendait — la voix A ne prenait
 * jamais la parole. Ce que l'automate ne doit pas rouvrir, c'est une voix fermée **par le DJ**
 * (geste manuel) : c'est désormais exactement ce que `*VocalsDjCut` protège. Fonction PURE.
 */
export function canArmCallResponse(args: {
  plan?: CallResponsePlan | null;
  aVocalsAvailable?: boolean;
  bVocalsAvailable?: boolean;
  aVocalsDjCut?: boolean;
  bVocalsDjCut?: boolean;
  /** ALC-335 : une séquence est-elle en cours (mashup lancé ou partition jouée) ? */
  sequenceActive?: boolean;
}): { armed: boolean; reason: string } {
  const plan = args.plan;
  if (!args.sequenceActive) {
    return { armed: false, reason: 'aucune séquence lancée — l’alternance automatique ne concerne que le mashup/la partition' };
  }
  if (!plan || plan.alternations < 1) {
    return { armed: false, reason: 'aucun échange d’alternance disponible dans le plan' };
  }
  if (!args.aVocalsAvailable || !args.bVocalsAvailable) {
    return { armed: false, reason: 'une des deux platines n’a pas de voix exploitable (stems absents)' };
  }
  if (args.aVocalsDjCut || args.bVocalsDjCut) {
    return { armed: false, reason: 'une des deux voix est coupée à la main par le DJ : l’alternance ne la rouvrirait pas' };
  }
  return {
    armed: true,
    reason: `séquence lancée, deux voix exploitables — ${plan.alternations} échange(s) programmé(s)`,
  };
}

/**
 * ALC-335 — la séquence entre-t-elle dans sa phase de TENUE FINALE ? Dans les
 * `CALL_RESPONSE.finalHoldMeasures` dernières mesures du plan, plus aucun échange n'est appliqué :
 * le tour en cours va jusqu'au bout. Sans cette loi, un relais tombant juste avant la fin (ou un plan
 * qui se termine sur une respiration) fermait la voix encore audible → « micro-coupure en fin de
 * séquence ». PURE.
 */
export function callResponseFinalHold(args: {
  plan: CallResponsePlan | null | undefined;
  bar: number;
  holdMeasures?: number;
}): boolean {
  const plan = args.plan;
  if (!plan || !plan.windows.length) return false;
  const endBar = plan.windows[plan.windows.length - 1].endBar;
  const hold = Number.isFinite(args.holdMeasures) && (args.holdMeasures ?? 0) > 0
    ? Math.round(args.holdMeasures as number)
    : CALL_RESPONSE.finalHoldMeasures;
  const bar = Number.isFinite(args.bar) ? Math.round(args.bar) : 1;
  return bar >= Math.max(1, endBar - hold);
}

/**
 * ALC-329 — Loi PURE d'un échange de parole : la voix qui prend la parole est OUVERTE par rampe, la
 * voix qui la cède est FERMÉE par une rampe assez longue pour que le mute matériel soit différé —
 * jamais une coupure sèche (les « à-coups »). Si la voix cible a été coupée **manuellement** par le
 * DJ (`_djStemOverride`), l'échange est bloqué : un automate ne rouvre pas un stem que le DJ a fermé.
 */
export function callResponseHandover(args: {
  from?: RelaySpeaker | null;
  to: RelaySpeaker;
  targetVocalsDjCut?: boolean;
}): CallResponseHandover {
  if (args.targetVocalsDjCut) {
    return {
      openDeck: args.to,
      closeDeck: args.from ?? null,
      rampMs: 0,
      deferredMute: false,
      blocked: true,
      reason: 'voix cible coupée manuellement par le DJ — le relais cède (aucune réouverture forcée)',
    };
  }
  return {
    openDeck: args.to,
    closeDeck: args.from ?? null,
    rampMs: CALL_RESPONSE.handoverRampMs,
    deferredMute: CALL_RESPONSE.handoverRampMs >= 100,
    blocked: false,
    reason: 'échange par rampes (entrée + sortie) avec mute différé — jamais de coupure sèche',
  };
}

/** ALC-251-2 : garde-fou BPM d'une télémétrie stems (`applyStemsTelemetry`) — seuls le tempo
 * analysé de la piste (`knownBpm`) ou ses OCTAVES binaires (×2 / ÷2, tolérance ±8 %) sont
 * acceptés ; les ratios biaisés ~1,25 / ~0,80 (`×5/4`, ex. 163,4 vs 130,3 — vieux caches
 * `stems_meta.json`) sont REJETÉS → purge + recalcul (auto-guérison universelle, n'importe quel
 * morceau). Sans référence exploitable, la télémétrie n'est pas bloquée. */
export function isStemsTelemetryBpmAcceptable(telemetryBpm: number, knownBpm: number): boolean {
  if (
    !Number.isFinite(telemetryBpm) ||
    telemetryBpm <= 0 ||
    !Number.isFinite(knownBpm) ||
    knownBpm <= 0
  ) {
    return true; // pas de référence exploitable → on laisse passer (validé au prochain run)
  }
  const r = telemetryBpm / knownBpm;
  if (Math.abs(r - 1.25) <= 0.08 || Math.abs(r - 0.8) <= 0.08) return false; // ×5/4 biaisé
  if (isTempoRatioConflict(r)) return true; // ALC-471 : ×1,5 / ÷1,5 — ratio MUSICAL, pas un cache biaisé
  return Math.abs(r - 1) <= 0.08 || Math.abs(r - 2) <= 0.08 || Math.abs(r - 0.5) <= 0.08;
}

/**
 * ALC-471 — L'INCIDENT « CE QU'ON ENTEND N'EST PAS CE QU'ON VOIT ».
 *
 * Constat mesuré sur la capture du 22 déc. 09h04 : la platine joue la matière à son tempo réel
 * (pulsation mesurée à 0,490 s, soit 122,4 BPM) pendant que toute l'interface est construite sur
 * 81,7 / 82 BPM. Le rapport vaut exactement ×1,4986 — soit 3:2, un ratio MUSICAL, pas un défaut.
 *
 * Cause : cette garde n'acceptait que 1 ±8 %, ×2 et ÷2. Une télémétrie stems disant 122,4 face à une
 * référence de 81,7 était donc REJETÉE, et la référence fausse l'emportait sur la mesure — alors que
 * la télémétrie mesure les DRUMS du fichier joué, et que `knownBpm` peut venir d'une étiquette
 * d'album (autre version, autre master). La grille, la règle, les durées de clip et la tête de lecture
 * étaient tous décalés d'un facteur 1,5 : ce qu'on voit n'était pas ce qu'on entend.
 *
 * `CONFLICT_TOLERANCE` est volontairement SERRÉE (3 %) : on ne prend pas un « à peu près 1,5 » pour
 * une relation 3:2 — c'est une correspondance exacte qui vaut arbitrage.
 */
export const TEMPO_CONFLICT_TOLERANCE = 0.03;

export function isTempoRatioConflict(ratio: number): boolean {
  return (
    Number.isFinite(ratio) &&
    ratio > 0 &&
    (Math.abs(ratio - 1.5) <= TEMPO_CONFLICT_TOLERANCE || Math.abs(ratio - 1 / 1.5) <= TEMPO_CONFLICT_TOLERANCE / 1.5)
  );
}

/** Le nom de la relation, pour le dire en clair dans l'interface et dans le journal. */
export function tempoConflictLabel(ratio: number): string {
  return Math.abs(ratio - 1.5) <= TEMPO_CONFLICT_TOLERANCE ? '3:2 (×1,5)' : '2:3 (÷1,5)';
}

/** ALC-319 : décision PURE de `applyStemsTelemetry` — que faire du BPM d'une télémétrie stems ?
 *
 *  - `bpm` : le tempo à appliquer au deck (`null` = ne rien appliquer) ;
 *  - `recompute` : `true` → purge + recalcul du cache (`stemsTelemetry(..., force = true)`), une
 *    seule fois, avant toute application.
 *
 *  Un cache biaisé (~1,25 / ~0,80) n'est **jamais** appliqué : il déclenche le recalcul, et c'est
 *  le BPM issu de ce recalcul qui est appliqué s'il est lui-même acceptable. Un cache aux octaves
 *  binaires (±8 % de ×2 / ÷2) est appliqué tel quel — c'est la même grille à l'octave près.
 *
 *  Extrait du store pour être testable sous `node --test` (les runes de `mixer.svelte.ts` ne le
 *  sont pas) : le store et le test partagent donc EXACTEMENT la même règle. */
export interface StemsTelemetryVerdict {
  bpm: number | null;
  recompute: boolean;
  /**
   * ALC-471 : divergence NON binaire mais MUSICALE entre la mesure des drums et la référence connue
   * (`null` dans le cas ordinaire). La mesure est CONFIRMÉE par un recalcul avant d'être adoptée.
   */
  conflict: { ratio: number; measured: number; reference: number; label: string } | null;
}

export function resolveStemsTelemetryBpm(
  telemetryBpm: number | null | undefined,
  knownBpm: number | null | undefined,
  options: { afterRecompute?: boolean } = {}
): StemsTelemetryVerdict {
  const ref = typeof knownBpm === 'number' && Number.isFinite(knownBpm) && knownBpm > 0 ? knownBpm : 0;
  if (telemetryBpm == null || !Number.isFinite(telemetryBpm) || telemetryBpm <= 0) {
    return { bpm: null, recompute: false, conflict: null };
  }
  const ratio = ref > 0 ? telemetryBpm / ref : 1;
  // ALC-471 : un désaccord de RATIO MUSICAL (×1,5 / ÷1,5) n'est pas un cache biaisé. On purge et on
  // recalcule UNE fois ; si le recalcul redit la même chose, la mesure est confirmée et ADOPTÉE — la
  // grille se recale sur ce que joue réellement la platine, et l'interface cesse de mentir.
  if (isTempoRatioConflict(ratio)) {
    const conflict = {
      ratio: Number(ratio.toFixed(4)),
      measured: Number(telemetryBpm.toFixed(1)),
      reference: Number(ref.toFixed(1)),
      label: tempoConflictLabel(ratio),
    };
    return options.afterRecompute
      ? { bpm: Number(telemetryBpm.toFixed(1)), recompute: false, conflict }
      : { bpm: null, recompute: true, conflict };
  }
  if (!isStemsTelemetryBpmAcceptable(telemetryBpm, ref)) {
    return { bpm: null, recompute: ref > 0, conflict: null }; // cache biaisé → recalcul (jamais appliqué)
  }
  return { bpm: Number(telemetryBpm.toFixed(1)), recompute: false, conflict: null };
}

/**
 * ALC-188-2 : réaction au clic d'un bouton de stem sous un lecteur latéral.
 * - stem audible → MUTE ;
 * - stem inactif (muet OU fader central à 0 %) → lève le mute ET restaure le volume à 1.0
 *   (100 %) pour que le son revienne immédiatement et que le fader central remonte en miroir.
 */
export function resolveStemHit(
  mutes: Record<string, boolean>,
  gains: Record<string, number>,
  stem: string
): { muted: boolean; volume: number } {
  const active = stemActive(mutes, gains, stem);
  return {
    muted: active,
    volume: active ? clampStemVolume(gains[stem] ?? 1) : 1,
  };
}

function toFloat32(src: number[] | Float32Array | ArrayLike<number>): Float32Array {
  return new Float32Array(Array.from(src));
}

/**
 * ALC-190-1 : compose l'enveloppe de BEATGRID à partir des SEULS stems actifs
 * (`!muted && gain > 0.02`), pondérés par leur volume. Chaque bin = max des stems
 * actifs à cet endroit (une voix seule n'affiche plus les silences instrumentaux).
 * - tous les stems présents actifs / aucun actif / pas d'enveloppes → `fallbackGlobal`
 *   (l'enveloppe globale habituelle du morceau).
 */
export function composeSelectedStemsEnvelope(
  envelopes: Record<string, Float32Array>,
  gains: Record<string, number>,
  mutes: Record<string, boolean>,
  fallbackGlobal: number[] | Float32Array
): Float32Array {
  const names = Object.keys(envelopes);
  if (!names.length) return toFloat32(fallbackGlobal);
  const active = names.filter((n) => stemActive(mutes, gains, n));
  // Tous les stems actifs ou aucun → enveloppe globale (jamais d'onde vide / tronquée).
  if (active.length === names.length || active.length === 0) return toFloat32(fallbackGlobal);
  const bins = Math.max(1, envelopes[active[0]] ? envelopes[active[0]].length : 512);
  const out = new Float32Array(bins);
  for (const n of active) {
    const env = envelopes[n];
    if (!env) continue;
    const g = clampStemVolume(gains[n] ?? 1);
    for (let b = 0; b < bins; b++) {
      const v = env[b] * g;
      if (v > out[b]) out[b] = v;
    }
  }
  return out;
}

/**
 * ALC-190-1 : DÉTECTION du mashup complémentaire entre les deux platines.
 * Vrai quand les deux ont des stems `ready` ET que l'une porte la voix seule
 * (vocals active, instruments coupés) pendant que l'autre joue l'instrumentale
 * (voix coupée, au moins un instrument actif) — cible de l'Auto-Mix « 50/50 ».
 */
export function isComplementaryMashup(
  a: { stemsStatus: string; stemMutes: Record<string, boolean>; stemGains: Record<string, number> },
  b: { stemsStatus: string; stemMutes: Record<string, boolean>; stemGains: Record<string, number> }
): boolean {
  if (a.stemsStatus !== 'ready' || b.stemsStatus !== 'ready') return false;
  const aVocals = stemActive(a.stemMutes, a.stemGains, 'vocals');
  const bVocals = stemActive(b.stemMutes, b.stemGains, 'vocals');
  const aInstr = ['drums', 'bass', 'other'].some((n) => stemActive(a.stemMutes, a.stemGains, n));
  const bInstr = ['drums', 'bass', 'other'].some((n) => stemActive(b.stemMutes, b.stemGains, n));
  return (aVocals && !bVocals && bInstr) || (bVocals && !aVocals && aInstr);
}

/**
 * ALC-190-3 : cible du Crossfader Master pour l'AUTO-MIX.
 * En mashup complémentaire → équilibre 50/50 (fusion des stems complémentaires).
 * Sinon → transition DJ standard vers la platine entrante (0 si B_TO_A, 100 si A_TO_B).
 */
export function resolveAutoMixTarget(
  isMashup: boolean,
  direction: 'A_TO_B' | 'B_TO_A'
): number {
  if (isMashup) return 50;
  return direction === 'A_TO_B' ? 100 : 0;
}

/**
 * Cible du Pont Mashup (ALC-187-1) : la platine porteuse de la voix passe en ACAPELLA,
 * l'autre platine en INSTRUMENTAL — en un seul appel.
 */
export function resolveCrossDeckMashup(
  vocalDeck: 'A' | 'B'
): Record<'A' | 'B', StemMixPreset> {
  return vocalDeck === 'A'
    ? { A: 'acapella', B: 'instrumental' }
    : { A: 'instrumental', B: 'acapella' };
}

/**
 * Crossover OST × OST : routage complémentaire des 4 stems.
 *  - Platine Rythmique (`rhythm`) : preset `instrumental` → drums + bass + other actifs (vocals muté) ;
 *  - Platine Thème (`theme`) : preset `theme` → seul `other` (cordes / cuivres), drums + bass + vocals coupés.
 */
export function resolveCrossoverStems(rhythm: 'A' | 'B'): Record<'A' | 'B', StemMixPreset> {
  return rhythm === 'A' ? { A: 'instrumental', B: 'theme' } : { A: 'theme', B: 'instrumental' };
}

/**
 * ALC-196-1 / ALC-203-1 / ALC-226 : détecte l'instant (s) où le stem `vocals` commence à chanter.
 * DÉTECTION ADAPTATIVE — le seuil est proportionnel au PIC vocal réel (`max(0.08, peak*0.25)`) sur
 * ≥ 3 bins consécutifs, afin que les voix douces / réverbérées (Something About Us, I Ran)
 * déclenchent toujours la Platine B. Si le stem est quasi plat, repli garanti à la 8ᵉ mesure.
 * Le résultat est QUANTIFIÉ sur le temps fort (beat) le plus proche (offset `gridOffsetMs`).
 */
export function detectFirstVocalEntrySeconds(
  vocalEnvelope: Float32Array,
  durationSeconds: number,
  bpm: number,
  gridOffsetMs: number
): number {
  const bins = vocalEnvelope.length;
  if (!bins || bins < 3 || !(durationSeconds > 0)) return 0;
  const beat = 60 / (bpm > 0 ? bpm : 120);
  const offset = (gridOffsetMs || 0) / 1000;
  // Seuil adaptatif = max(0.08, pic * 0.25).
  let peak = 0;
  for (const v of vocalEnvelope) if (v > peak) peak = v;
  const THRESHOLD = Math.max(0.08, peak * 0.25);
  const MIN_RUN = 3; // ALC-226 : créneau soutenu d'au moins 3 bins
  let start = -1;
  let run = 0;
  for (let i = 0; i < bins && start < 0; i++) {
    if (vocalEnvelope[i] > THRESHOLD) {
      run++;
      if (run >= MIN_RUN) start = i - (MIN_RUN - 1);
    } else {
      run = 0;
    }
  }
  // Repli garanti à la 8ᵉ mesure si le stem est quasi plat (aucune voix soutenue détectée).
  if (start < 0) return Math.min(durationSeconds, offset + 8 * 4 * beat);
  const t = (start / bins) * durationSeconds;
  const k = Math.round((t - offset) / beat);
  return Math.max(0, offset + k * beat);
}

/**
 * ALC-196-1 : identifie le rôle des platines pour un déclenchement mashup selon les stems
 * sélectionnés : `instDeck` = platine instrumentale (voix coupée, instruments actifs),
 * `vocalDeck` = platine vocale (voix active). Par défaut (decks identiques / cas ambigus) :
 * `instDeck='A'`, `vocalDeck='B'`.
 */
export function resolveMashupRoles(
  a: { stemMutes: Record<string, boolean>; stemGains: Record<string, number> },
  b: { stemMutes: Record<string, boolean>; stemGains: Record<string, number> }
): { instDeck: 'A' | 'B'; vocalDeck: 'A' | 'B' } {
  const aVoc = stemActive(a.stemMutes, a.stemGains, 'vocals');
  const bVoc = stemActive(b.stemMutes, b.stemGains, 'vocals');
  const aIns = ['drums', 'bass', 'other'].some((n) => stemActive(a.stemMutes, a.stemGains, n));
  const bIns = ['drums', 'bass', 'other'].some((n) => stemActive(b.stemMutes, b.stemGains, n));
  if (!aVoc && bVoc && aIns) return { instDeck: 'A', vocalDeck: 'B' };
  if (!bVoc && aVoc && bIns) return { instDeck: 'B', vocalDeck: 'A' };
  return { instDeck: 'A', vocalDeck: 'B' }; // défaut (decks identiques)
}

/** ALC-196-2 : la platine vocale doit démarrer dès que l'instrumentale franchit l'entrée vocale cible. */
export function vocalTriggerDue(instElapsedSeconds: number, targetEntrySeconds: number): boolean {
  return instElapsedSeconds >= targetEntrySeconds;
}

/**
 * ALC-203-1 : le curseur utilisateur du vocal est-il déjà posé dans une zone vocale ACTIVE
 * (amplitude > 0.18 de façon soutenue) ? Si oui, on respecte son placement manuel au lieu de
 * re-pré-cuer sur l'entrée vocale détectée (`entryB`).
 */
export function detectActiveVocalZoneAt(
  vocalEnvelope: Float32Array,
  durationSeconds: number,
  tSeconds: number,
  threshold = 0.18
): boolean {
  const bins = vocalEnvelope.length;
  if (!bins || !(durationSeconds > 0) || !(tSeconds >= 0)) return false;
  const idx = Math.max(0, Math.min(bins - 1, Math.floor((tSeconds / durationSeconds) * bins)));
  let run = 0;
  let best = 0;
  const lo = Math.max(0, idx - 4);
  const hi = Math.min(bins, idx + 6);
  for (let i = lo; i < hi; i++) {
    run = vocalEnvelope[i] > threshold ? run + 1 : 0;
    if (run > best) best = run;
  }
  return best >= 4;
}

/**
 * ALC-223 : fin de la PREMIÈRE phrase vocale — premier bloc soutenu (amplitude > 0.18 sur ≥ 4 bins)
 * suivi d'une pause vocale ≥ 3 bins ; renvoie l'instant (s) de fin quantifié sur le temps fort (beat)
 * suivant. Repli : durée du morceau si aucune phrase vocale ne se termine.
 */
export function detectFirstVocalPhraseEndSeconds(
  vocalEnvelope: Float32Array,
  durationSeconds: number,
  bpm: number,
  gridOffsetMs: number
): number {
  const bins = vocalEnvelope.length;
  if (!bins || bins < 8 || !(durationSeconds > 0)) return durationSeconds;
  const beat = 60 / (bpm > 0 ? bpm : 120);
  const THRESHOLD = 0.18;
  const MIN_RUN = 4;
  const MIN_PAUSE = 3;
  let start = -1;
  let run = 0;
  for (let i = 0; i < bins && start < 0; i++) {
    if (vocalEnvelope[i] > THRESHOLD) {
      run++;
      if (run >= MIN_RUN) start = i - (MIN_RUN - 1);
    } else {
      run = 0;
    }
  }
  if (start < 0) return durationSeconds; // aucune voix → pas de relais avant la fin
  let end = bins - 1;
  let pause = 0;
  for (let i = start; i < bins; i++) {
    if (vocalEnvelope[i] > THRESHOLD) {
      pause = 0;
      end = i;
    } else {
      pause++;
      if (pause >= MIN_PAUSE) {
        end = i - MIN_PAUSE;
        break;
      }
    }
  }
  if (end < start) end = start;
  const t = ((end + 1) / bins) * durationSeconds;
  const offset = (gridOffsetMs || 0) / 1000;
  const k = Math.ceil((t - offset) / beat - 1e-9);
  const quant = offset + Math.max(0, k) * beat;
  return Math.min(durationSeconds, Math.max(t, quant));
}

/** ALC-227 : segment temporel d'une strophe vocale (début/fin en secondes). */
export interface VocalStanza {
  start: number;
  end: number;
}

/**
 * ALC-227 / ALC-238 : extrait les strophes vocales (seuil adaptatif `max(0.08, pic*0.25)`,
 * créneaux soutenus ≥ 3 bins, séparés par des pauses ≥ `minPauseSeconds` = 0.22 s, repli 1 bin)
 * — pour le relais bidirectionnel et la segmentation fine du Phrase-Synced Vocal Slicing.
 */
export function extractVocalStanzas(
  vocalEnvelope: Float32Array,
  durationSeconds: number,
  bpm: number,
  gridOffsetMs: number,
  minPauseSeconds = 0.22
): VocalStanza[] {
  const bins = vocalEnvelope.length;
  void gridOffsetMs;
  if (!bins || bins < 3 || !(durationSeconds > 0)) return [];
  const binSec = durationSeconds / bins;
  const MIN_PAUSE = Math.max(1, Math.ceil((minPauseSeconds > 0 ? minPauseSeconds : 0.22) / Math.max(0.001, binSec)));
  const MIN_RUN = 3;
  let peak = 0;
  for (const v of vocalEnvelope) if (v > peak) peak = v;
  const THRESHOLD = Math.max(0.08, peak * 0.25);
  const out: VocalStanza[] = [];
  let run = 0;
  let s = -1;
  let e = -1;
  let hole = 0;
  for (let i = 0; i <= bins; i++) {
    const on = i < bins && vocalEnvelope[i] > THRESHOLD;
    if (on) {
      if (run === 0) {
        s = i;
        hole = 0;
      }
      run++;
      e = i;
    } else if (run > 0) {
      hole++;
      if (hole >= MIN_PAUSE) {
        if (run >= MIN_RUN && s >= 0) {
          out.push({ start: (s / bins) * durationSeconds, end: ((e + 1) / bins) * durationSeconds });
        }
        run = 0;
        s = -1;
        e = -1;
        hole = 0;
      }
    }
  }
  if (run >= MIN_RUN && s >= 0) {
    out.push({ start: (s / bins) * durationSeconds, end: ((e + 1) / bins) * durationSeconds });
  }
  return out;
}

/**
 * ALC-227 : début de la PREMIÈRE strophe STRICTEMENT après `currentSeconds + 0.5`, quantifié sur le
 * downbeat ; repli sur le prochain cycle de 8 mesures de la grille si aucune strophe future.
 */
export function findNextStanzaStartAfter(
  vocalEnvelope: Float32Array,
  durationSeconds: number,
  bpm: number,
  gridOffsetMs: number,
  currentSeconds: number
): number {
  const cur = Math.max(0, currentSeconds || 0);
  const beat = 60 / (bpm > 0 ? bpm : 120);
  const offset = (gridOffsetMs || 0) / 1000;
  const stanzas = extractVocalStanzas(vocalEnvelope, durationSeconds, bpm, gridOffsetMs);
  for (const st of stanzas) {
    if (st.start > cur + 0.5) {
      const k = Math.ceil((st.start - offset) / beat - 1e-9);
      return Math.max(cur, offset + Math.max(0, k) * beat);
    }
  }
  // Repli : prochain cycle de 8 mesures de la grille.
  const cycle = 8 * 4 * beat;
  const fallback = offset + Math.max(1, Math.ceil((cur + 0.5 - offset) / cycle)) * cycle;
  return Math.max(fallback, cur);
}

/** ALC-227 : début de la première strophe vocale (entrée active de B, repli 8 mesures). */
export function findFirstVocalStanzaStart(
  vocalEnvelope: Float32Array,
  durationSeconds: number,
  bpm: number,
  gridOffsetMs: number
): number {
  return findNextStanzaStartAfter(vocalEnvelope, durationSeconds, bpm, gridOffsetMs, 0);
}

/** ALC-414 — bornes du recalage d'entrée vocale sur un vrai début de phrase. */
export const VOCAL_ENTRY_REALIGN = {
  /** Attente maximale tolérée dans un silence avant recalage (en mesures) — au-delà, on recale. */
  maxSilenceBars: 1,
  /** Fondu anti-clic appliqué autour du recalage (ms). */
  fadeMs: 60,
  /** Retard maximal au-delà du DÉBUT d'une strophe avant de considérer qu'on tombe « en plein milieu ». */
  phraseStartToleranceBars: 1,
} as const;

/**
 * ALC-414 — **calage de B sur un vrai début de phrase à chaque entrée** : quand la voix de B s'ouvre
 * (muette → active) sur une partition, sa tête de lecture ne doit tomber ni dans un silence de plus
 * d'une mesure, ni au milieu / à la fin d'une phrase déjà entamée — sinon l'auditeur entend une voix
 * qui démarre en plein mot (ou un long silence avant qu'elle n'arrive).
 *
 * Loi PURE : rend la position (en secondes) sur laquelle recaler la tête de lecture, ou `null` quand
 * la position courante est déjà acceptable.
 *
 * - silence en cours : recalage si le prochain début de strophe est à plus d'une mesure ;
 * - à l'intérieur d'une strophe : recalage si l'on est déjà à plus d'une mesure de son début ;
 * - le début de strophe est **quantifié au downbeat** (`gridOffsetSeconds` + k × mesure) ;
 * - jamais de retour en arrière : une cible antérieure ou égale à la position courante est refusée.
 */
export function vocalEntryRealignTargetSeconds(args: {
  positionSeconds: number;
  barSeconds: number;
  stanzas: ReadonlyArray<{ start: number; end: number }>;
  gridOffsetSeconds?: number;
}): number | null {
  const pos = Number.isFinite(args.positionSeconds) ? Math.max(0, args.positionSeconds) : 0;
  const bar = Number.isFinite(args.barSeconds) ? args.barSeconds : 0;
  if (!(bar > 0) || !args.stanzas.length) return null;
  const offset = Number.isFinite(args.gridOffsetSeconds) ? (args.gridOffsetSeconds as number) : 0;
  const quantize = (sec: number): number => {
    const k = Math.round((sec - offset) / bar);
    return Math.max(0, offset + k * bar);
  };
  const current = args.stanzas.find((s) => pos >= s.start && pos < s.end) ?? null;
  let needs = false;
  if (current) {
    needs = pos - current.start > bar * VOCAL_ENTRY_REALIGN.phraseStartToleranceBars;
  } else {
    const upcoming = args.stanzas.find((s) => s.start > pos);
    needs = !!upcoming && upcoming.start - pos > bar * VOCAL_ENTRY_REALIGN.maxSilenceBars;
  }
  if (!needs) return null;
  // Prochain DÉBUT de strophe STRICTEMENT après la position courante (jamais de retour en arrière).
  const next = args.stanzas.find((s) => s.start > pos + 1e-6);
  if (!next) return null;
  const target = quantize(next.start);
  if (target <= pos + 1e-6) return null;
  return target;
}

export interface AutoVocalPlan {
  /** Début de la voix sur l'instrumentale — repère de déclenchement du vocal. */
  entryA: number;
  /** Début de la voix du vocal — pré-cue : B part de CETTE position. */
  entryB: number;
  /** Position de pré-cue effective du vocal B (s). */
  vocalStartSeconds: number;
  /** Position de départ de l'instrumentale (s). */
  instStartSeconds: number;
  /** Seuil inst.elapsedSeconds qui déclenche le vocal (null = vocal immédiat). */
  vocalTriggerTarget: number | null;
  /** L'instrumentale a déjà dépassé entryA → déclencher le vocal immédiatement. */
  triggerVocalImmediately: boolean;
}

/**
 * ALC-203-1 : plan de déclenchement ⚡ AUTO VOIX.
 *  - `entryA` (voix de l'instrumentale) : instant où le déclencheur arme le vocal.
 *  - `entryB` (voix du vocal) : pré-cue — on démarre B directement à sa propre entrée vocale pour
 *    que son chant soit audible IMMÉDIATEMENT dès que A franchit `entryA` (sans subir l'intro de B).
 *  - `vocalStartSeconds` = `entryB` (déjà quantifié sur le downbeat), SAUF si l'utilisateur a déjà
 *    placé le curseur de B dans une zone vocale active (> 0.18) → on respecte son choix manuel.
 *  - inst arrêtée à 00:00 (ou avant entryA) → inst démarre maintenant et le vocal part au moment
 *    exact où inst.elapsedSeconds >= entryA (`vocalTriggerTarget`).
 *  - inst a déjà dépassé entryA au clic → vocal déclenché immédiatement.
 */
export function computeAutoVocalPlan(args: {
  entryA: number;
  entryB: number;
  instNow: number;
  vocNow: number;
  userInActiveVocalZone: boolean;
}): AutoVocalPlan {
  const entryA = Math.max(0, args.entryA || 0);
  const entryB = Math.max(0, args.entryB || 0);
  const instNow = Math.max(0, args.instNow || 0);
  const vocNow = Math.max(0, args.vocNow || 0);
  const vocalStartSeconds = args.userInActiveVocalZone ? vocNow : entryB;
  if (instNow < entryA) {
    // Inst en amont (00:00 ou avant sa voix) : inst part maintenant, vocal au franchissement entryA.
    return {
      entryA,
      entryB,
      vocalStartSeconds,
      instStartSeconds: instNow,
      vocalTriggerTarget: entryA,
      triggerVocalImmediately: false,
    };
  }
  // Inst déjà passée entryA → vocal immédiat (déjà positionné sur son downbeat).
  return {
    entryA,
    entryB,
    vocalStartSeconds,
    instStartSeconds: instNow,
    vocalTriggerTarget: null,
    triggerVocalImmediately: true,
  };
}

/**
 * ALC-198-2 : enveloppe vocale effective pour les briques de phrase — pondérée par le volume du
 * stem `vocals`, et **à zéro si la voix est coupée** (`mutes.vocals`). Aucune brique vocale ne doit
 * apparaître sur un passage instrumental : ce sont les espaces libres « SILENCE / INSTRUMENTAL ».
 */
export function vocalPhraseEnvelope(
  vocalsEnv: Float32Array,
  mutes: Record<string, boolean>,
  gains: Record<string, number>
): Float32Array {
  const g = mutes.vocals ? 0 : clampStemVolume(gains.vocals ?? 1);
  const out = new Float32Array(vocalsEnv.length);
  for (let i = 0; i < vocalsEnv.length; i++) out[i] = vocalsEnv[i] * g;
  return out;
}

/** ALC-231 : plan de mashup « Profil OST / Cinéma » — repères de l'OST + du vocal, tous valides. */
export interface OstVocalMashupPlan {
  /** Début de la zone calme de l'OST (piano/cordes légères) — 1re fenêtre 8 mesures E ∈ [0.15,0.45]. */
  calmStartSeconds: number;
  /** Instant du climax orchestral (percussions épiques / cuivres) — 1re mesure E ≥ 0.75 (repli pic global). */
  climaxSeconds: number;
  /** Début du couplet du vocal (1re entrée chantée soutenue, quantifiée au downbeat). */
  vocalVerseSeconds: number;
  /** Début du refrain du vocal (1re fenêtre 8 mesures de densité vocale ≥ 0.80×pic après le couplet). */
  vocalChorusSeconds: number;
  /** Entrée du vocal sur la grille de l'OST : le refrain tombe exactement sur le climax orchestral. */
  ostEntrySeconds: number;
  /** ALC-235 : risque de dialogue/résidu vocal de l'OST (0..1) — 0 = purement instrumentale. */
  dialogueRisk: number;
}

/**
 * ALC-231 : énergie vocale RELATIVE d'une platine OST.
 * `sum(vocals) / (sum(vocals)+sum(other)+sum(drums))` — sous 5 %, la piste est quasi instrumentale
 * (bande originale) → le profil `'ost-cinema'` est suggéré automatiquement.
 */
export function computeOstVocalEnergyRatio(
  vocalsEnvelope: Float32Array,
  otherEnvelope: Float32Array,
  drumsEnvelope: Float32Array
): number {
  const sumOf = (a: Float32Array | null | undefined): number => {
    if (!a) return 0;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] || 0;
    return s;
  };
  const v = sumOf(vocalsEnvelope);
  const total = v + sumOf(otherEnvelope) + sumOf(drumsEnvelope);
  return total > 0 ? v / total : 0;
}

/** ALC-233/247 : mots-clés de genre déclenchant le profil OST / Cinéma (insensible à la casse et aux
 * accents ; « bande originale » reconnu sous forme réduite). */
export const OST_GENRE_KEYWORDS = ['ost', 'cinema', 'cinéma', 'soundtrack', 'score', 'film', 'bandeoriginale', 'bandesoriginales'] as const;

/** Normalise un genre : minuscules, sans accents (NFD + suppression des diacritiques). */
function normalizeGenre(genre: string): string {
  return genre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * ALC-233 / ALC-247-2 : le genre de la platine porteuse évoque-t-il une bande originale / un film ?
 * Détection « par mot » (tokenisation, insensible à la casse ET aux accents) afin d'éviter les faux
 * positifs (ex. « Ghost » contient « ost » mais ne doit PAS déclencher le profil OST). Ampliée au
 * champ réduit « bandeoriginale » et au mot « film ».
 */
export function genreHintsOstCinema(genre: string | null | undefined): boolean {
  if (!genre) return false;
  const norm = normalizeGenre(genre);
  const tokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  const collapsed = norm.replace(/[^a-z0-9]+/g, '');
  const kw = OST_GENRE_KEYWORDS as readonly string[];
  return tokens.some((tok) => kw.includes(tok)) || kw.includes(collapsed);
}

/** ALC-231-5 : alias API homogène — le genre d'une piste évoque-t-il une bande originale / un film ? */
export const isOstGenre: typeof genreHintsOstCinema = genreHintsOstCinema;

/**
 * Règle métier Pop vs Rock / Rock vs Pop — détection de genre « mot-clé utile » (insensible à la casse).
 * NB : `rock` doit rester déclencheur (`hard rock`, `alt rock`) — pas de tokenisation stricte ici.
 */
const isPopGenreHint = (genre: string | null | undefined): boolean => {
  const g = (genre || '').toLowerCase();
  return g.includes('pop');
};
const isRockGenreHint = (genre: string | null | undefined): boolean => {
  const g = (genre || '').toLowerCase();
  return g.includes('rock');
};

/**
 * ALC-282 : détection de genre Hip-Hop / Boom-Bap / Rap (socle rythmique d'un genre-flip).
 * ALC-283 (archétype IA genre-flip-rock-hiphop) : mêmes mots-clés.
 */
const HIPHOP_GENRE_KEYWORDS: readonly string[] = [
  'hip', 'hop', 'hiphop', 'rap', 'boom', 'bap', 'boombap', 'trap', 'drill', 'rnb', 'r&b', 'rb',
];
export function isHipHopGenreHint(genre: string | null | undefined): boolean {
  if (!genre) return false;
  const norm = normalizeGenre(genre);
  const tokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  const collapsed = norm.replace(/[^a-z0-9]+/g, '');
  return tokens.some((tok) => HIPHOP_GENRE_KEYWORDS.includes(tok)) || HIPHOP_GENRE_KEYWORDS.includes(collapsed);
}

/**
 * ALC-283 : détection de genre Electro-House / Nu-Disco / House / Indie-Dance (socle rythmique de
 * l'archétype funk80s-electro-house). Mots-clés : electro, house, nuh disco, indie dance, dance.
 */
export function isElectroHouseGenreHint(genre: string | null | undefined): boolean {
  if (!genre) return false;
  const norm = normalizeGenre(genre);
  const tokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  const collapsed = norm.replace(/[^a-z0-9]+/g, '');
  return ['electro', 'house', 'nudisco', 'indiedance', 'dance']
    .some((kw) => tokens.includes(kw) || collapsed.includes(kw));
}

/**
 * ALC-283 : détection de genre Funk / Pop 80s / Disco (voix principale de l'archétype
 * funk80s-electro-house). Mots-clés : funk, disco, 80s (et globalement pop 80s).
 */
export function isFunk80sGenreHint(genre: string | null | undefined): boolean {
  if (!genre) return false;
  const norm = normalizeGenre(genre);
  const tokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  const collapsed = norm.replace(/[^a-z0-9]+/g, '');
  return ['funk', 'disco', '80s', 'retro'].some((kw) => tokens.includes(kw) || collapsed.includes(kw));
}

/** Spécialité de mashup décidée par le routeur unifié des règles métier OST/Vocal · OST/OST · Pop/Rock · Genre-flip · Funk80s. */
export type MashupSpecialty =
  | 'ost-crossover'
  | 'ost-vocal'
  | 'pop-rock'
  | 'genre-flip'
  | 'genre-flip-rock-hiphop'
  | 'funk80s-electro-house'
  | 'vocal-cameo-midtempo'
  | 'ambient-downtempo-dub-breaks'
  | 'jazzfunk-brass-pop-groove'
  | 'postpunk-motorik-house-vocal'
  | 'cinematic-ballad-anthem-drop'
  | 'bigroom-trance-breakdown-theme-swap'
  | 'bilingual-duet-alternating-synthpop'
  | 'deep-progressive-hypnotic-layering'
  | 'sophistipop-synthpop80s-radio-groove'
  | 'breakbeat-french-funk-soul-groove'
  | 'softrock80s-wallofsound-finale-handover'
  | 'funkpop80s-hiphop90s-hook-duet'
  | 'standard';

export interface MashupSpecialtyResult {
  /** Spécialité décidée. */
  specialty: MashupSpecialty;
  /** Fréquence (Hz) du creux médium à appliquer sur le stem `other` de l'instrumental (0 = aucun). */
  midNotchHz: number;
}

/**
 * Routeur unifié des trois spécialités de mashup (règles métier `.clinerules/04 • 05 • 06`) :
 *  - les DEUX platines quasi-instrumentales + au moins une B.O. → `ost-crossover` (creux `1 500 Hz`) ;
 *  - une voix dominante + au moins une B.O.                     → `ost-vocal` (creux `1 800 Hz`) ;
 *  - une piste Pop + une piste Rock (les 2 sens A/B)            → `pop-rock` — creux **Guitar Pocket** :
 *    `2 200 Hz` si l'instrumental est Rock, `1 250 Hz` s'il est Pop ;
 *  - sinon                                                       → `standard` (aucun creux).
 */
export function resolveMashupSpecialty(
  a: MashupStemsMeta | null,
  b: MashupStemsMeta | null
): MashupSpecialtyResult {
  if (!a || !b) return { specialty: 'standard', midNotchHz: 0 };
  const aV = Math.max(0, Math.min(1, a.vocalActivityRatio));
  const bV = Math.max(0, Math.min(1, b.vocalActivityRatio));
  const aOst = genreHintsOstCinema(a.genre);
  const bOst = genreHintsOstCinema(b.genre);
  // ① OST × OST : aucune voix dominante + au moins une bande originale.
  if (aV < VOCAL_QUASI_NULL && bV < VOCAL_QUASI_NULL && (aOst || bOst)) {
    return { specialty: 'ost-crossover', midNotchHz: 1500 };
  }
  // ② OST × Vocal : une voix dominante + au moins une bande originale.
  const oneVocal =
    (aV >= VOCAL_SIGNIFICANT && bV < VOCAL_QUASI_NULL) ||
    (bV >= VOCAL_SIGNIFICANT && aV < VOCAL_QUASI_NULL);
  if (oneVocal && (aOst || bOst)) {
    return { specialty: 'ost-vocal', midNotchHz: 1800 };
  }
  // ⑯ Soft-Rock / Pop 80s wall-of-sound × passation finale (ALC-403, 102–112 BPM, MAJEUR) : deux
  //    titres porteurs d'un refrain chanté fort (`A.vocals` et `B.vocals` ≥ 0,25), socle Soft-Rock /
  //    Pop-Rock 80s complet avec `vocals` RÉSERVÉE au grand final, tempo 102–112 BPM, écart ≤ 4 %,
  //    harmonie MAJEURE stricte (0 pas ou relatif A ↔ B, socle `*B`) → ouverture in medias res sur le
  //    refrain de B (`entryBar = 1`), puis **sas instrumental pur** et **passation définitive** à
  //    `A.vocals` (`computeSoftrockHandoverPlan`).
  //    ⚠️ ARBITRAGE assumé : cette branche est évaluée **AVANT** le duo alterné (⑫) et le pont caméo
  //    (⑥), avec lesquels elle partage tempo, harmonie et double activité vocale ; elle ne s'en
  //    distingue que par le **mode majeur du socle**. Conséquence : le cas de référence du pont caméo
  //    (104 BPM, socle majeur, deux voix fortes) route désormais ici. Réversible en déplaçant ce bloc
  //    après le pont caméo (voir `.clinerules/27-…`).
  if (aV >= VOCAL_SIGNIFICANT && bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateSoftrockHandoverCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'softrock80s-wallofsound-finale-handover', midNotchHz: SOFTROCK_HANDOVER_RULE.duckFreqHz };
    }
  }
  //    Cette branche précède volontairement la paire de genres ③ Pop × Rock (et ④/⑤) : ces
  //    heuristiques de genre ne portent ni fenêtre de tempo ni contrainte harmonique, alors que la
  //    partition de référence (Pop 80s × Soft-Rock sur socle majeur à 107 BPM) satisferait ③.
  // ⑰ Funk-Pop 80s × Hip-Hop / Rap 90s — appel-réponse & dance break (ALC-404, 112–120 BPM) : **deux
  //    platines chantées** (`A.vocals` en appel-réponse sur les hooks/refrains, `B.vocals` en flow
  //    rap), harmonie large (0 pas, ±1 quinte ou relatif A ↔ B), écart ≤ **7 %** → socle Funk-Pop 80s
  //    binaire + flow rap, dance break percussif allégé sans `A.other`
  //    (`computeFunkpopHiphopPlan`). Placée AVANT les heuristiques de genre (③/④/⑤), que la partition
  //    de référence (Funk-Pop 80s × Hip-Hop sur socle majeur à 115,5 BPM) satisferait — même doctrine
  //    que la passation finale ALC-403.
  //    Garde de GENRE : la règle est identifiée par ses matières — socle Funk/80s côté A, flow
  //    Hip-Hop/Rap côté B. Sans elle, la fenêtre large (112–120 BPM, ±1 quinte, écart ≤ 7 %) capterait
  //    les paires du duo alterné, du pont caméo, de la ballade et du deep-layering.
  const funkA = isFunk80sGenreHint(a.genre);
  const rapB = isHipHopGenreHint(b.genre);
  if (funkA && rapB && aV >= VOCAL_SIGNIFICANT && bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateFunkpopHiphopCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'funkpop80s-hiphop90s-hook-duet', midNotchHz: FUNKPOP_HIPHOP_RULE.duckFreqHz };
    }
  }
  // ③ Pop × Rock : une piste Pop, une piste Rock (les deux sens A/B).
  const aPop = isPopGenreHint(a.genre);
  const aRock = isRockGenreHint(a.genre);
  const bPop = isPopGenreHint(b.genre);
  const bRock = isRockGenreHint(b.genre);
  if ((aPop && bRock) || (aRock && bPop)) {
    // Platine instrumentale = la moins vocale ; son genre détermine la fréquence (Rock → 2 200, Pop → 1 250).
    const inst = bV < aV ? b : a;
    return { specialty: 'pop-rock', midNotchHz: isRockGenreHint(inst.genre) ? 2200 : 1250 };
  }
  // ④ Genre-flip Hymnes Rock/Pop × Beat Hip-Hop / Boom-Bap (ALC-282 moteur / ALC-283 archétype IA) :
  //    une piste Hip-Hop/Rap/Trap et une piste Rock/Pop → la platine Hip-Hop devient le SOCLE
  //    RYTHMIQUE (drums + bass + other), l'autre porte la voix ; **Vocal Pocket** = creux −3,5 dB
  //    @ 2 000 Hz (Q = 1,2) sur le `other` rythmique.
  const aHip = isHipHopGenreHint(a.genre);
  const bHip = isHipHopGenreHint(b.genre);
  if ((aHip && (bPop || bRock)) || (bHip && (aPop || aRock))) {
    return { specialty: 'genre-flip-rock-hiphop', midNotchHz: 2000 };
  }
  // ⑤ Funk/Pop 80s × Electro-House / Nu-Disco (ALC-283) : une piste Electro-House/House/dance et
  //    une piste Funk/Disco/80s → la platine Electro devient le SOCLE, l'autre porte la voix ;
  //    **Vocal Pocket Electro** = creux −3,5 dB @ 2 100 Hz (Q = 1,2) sur le `other` du socle.
  const aE = isElectroHouseGenreHint(a.genre);
  const bE = isElectroHouseGenreHint(b.genre);
  const aF = isFunk80sGenreHint(a.genre);
  const bF = isFunk80sGenreHint(b.genre);
  if ((aE && bF) || (bE && aF)) {
    return { specialty: 'funk80s-electro-house', midNotchHz: 2100 };
  }
  // ⑥ Genre-Flip mid-tempo × Pont caméo vocal (ALC-393) : deux platines chantées, tempo 100–115 BPM
  //    avec écart ≤ 4 % et clé Camelot identique (0 pas) ou relative (A ↔ B) → Platine A = socle
  //    rythmique et harmonique complet (drums + bass + other), Platine B = voix principale sur les
  //    couplets/refrains ; **Vocal Pocket** = creux −3,5 dB @ 1 850 Hz (Q = 1,2) sur `A.other`
  //    pendant les refrains denses, pont assuré par `A.vocals` (voir `computeVocalCameoPlan`).
  // ⑫ Duo vocal alterné synth-pop cinématique (ALC-399) — placé AVANT le pont caméo : fenêtre plus
  //    étroite (100–110 ⊂ 100–115), contrainte supplémentaire de mode mineur, et surtout interdiction
  //    absolue de superposition des deux voix (alternance stricte). Deux platines à activité vocale
  //    FORTE (≥ 0,25), harmonie mineure stricte (0 pas ou relatif A ↔ B), écart ≤ 4 %.
  if (aV >= VOCAL_SIGNIFICANT && bV >= VOCAL_SIGNIFICANT) {
    const duet = evaluateDuetAlternatingCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (duet.eligible) {
      return { specialty: 'bilingual-duet-alternating-synthpop', midNotchHz: DUET_ALTERNATING_RULE.duckFreqHz };
    }
  }
  if (aV >= VOCAL_SIGNIFICANT && bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateVocalCameoCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'vocal-cameo-midtempo', midNotchHz: VOCAL_CAMEO_RULE.duckFreqHz };
    }
  }
  // ⑮ Breakbeat / Trip-Hop organique × voix Funk-Soul rythmique (ALC-402, 92–102 BPM, mineur) :
  //    voix Funk-Soul (B ≥ 0,25) sur un socle Breakbeat / Hip-Hop organique, harmonie MINEURE stricte
  //    (0 pas ou relatif A ↔ B), écart ≤ 4 % → Platine A = socle (drums + bass + other, voix jamais
  //    ouverte), Platine B = voix seule ; **Vocal Pocket Funk** = creux −3,0 dB @ 1 900 Hz (Q = 1,2)
  //    sur `A.other` pendant les couplets et refrains (voir `computeBreakbeatFunkPlan`).
  //    Placée AVANT l'ambient-drop : dans le recouvrement 98–102 BPM, la règle breakbeat prend la
  //    main, mais **les deux règles gardent leur partition de référence** (97 BPM ici, 104,5 BPM
  //    pour l'ambient-drop, 102–108 BPM).
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateBreakbeatFunkCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'breakbeat-french-funk-soul-groove', midNotchHz: BREAKBEAT_FUNK_RULE.duckFreqHz };
    }
  }
  // ⑦ Ambient-to-Drop & breaks instrumentaux sombres (ALC-394) : une voix aérienne (B ≥ 0,25) sur un
  //    socle électro/synthwave, tempo 98–108 BPM, écart ≤ 4 %, harmonie MINEURE stricte (0 pas ou
  //    relatif A ↔ B, socle en mode mineur) → Platine A = socle (drums + bass + other, voix jamais
  //    ouverte), Platine B = voix seule ; **Vocal Pocket** = creux −4,0 dB @ 2 100 Hz (Q = 1,3) sur
  //    `A.other` pendant les couplets (voir `computeAmbientDropPlan`).
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateAmbientDropCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'ambient-downtempo-dub-breaks', midNotchHz: AMBIENT_DROP_RULE.duckFreqHz };
    }
  }
  // ⑧ Jazz-Funk cuivré × Pop-Rock 80s (ALC-395) : une voix Pop-Rock (B ≥ 0,25) sur un socle
  //    Jazz-Funk / Acid-Jazz organique, tempo 100–108 BPM, écart ≤ 4 %, harmonie MAJEURE stricte
  //    (0 pas ou relatif A ↔ B, socle en mode majeur `*B`) → Platine A = socle (drums + bass +
  //    other, voix jamais ouverte), Platine B = voix ; **Vocal Pocket Cuivres** = creux −3,5 dB
  //    @ 2 200 Hz (Q = 1,3) sur `A.other` pendant les couplets (voir `computeJazzfunkBrassPlan`).
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateJazzfunkBrassCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'jazzfunk-brass-pop-groove', midNotchHz: JAZZFUNK_BRASS_RULE.duckFreqHz };
    }
  }
  // ⑨ Post-Punk motorik × voix House / Pop mélancolique (ALC-396) : une voix continue (B ≥ 0,25) sur
  //    un socle Post-Punk / Coldwave hypnotique, tempo 126–134 BPM, écart ≤ 5 %, harmonie MINEURE
  //    stricte (0 pas ou relatif A ↔ B, socle en mode `*A`) → Platine A = socle (drums + bass +
  //    other, voix jamais ouverte), Platine B = voix ; **Vocal Pocket** = creux −3,0 dB @ 2 000 Hz
  //    (Q = 1,2) sur `A.other` pendant TOUT le chant (voir `computePostpunkMotorikPlan`).
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluatePostpunkMotorikCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'postpunk-motorik-house-vocal', midNotchHz: POSTPUNK_MOTORIK_RULE.duckFreqHz };
    }
  }
  // ⑩ Ballade cinématique × hymne Electro-Rock (ALC-397) : voix intense (B ≥ 0,25) sur un socle
  //    Cinématique / Electro-Rock dramatique, tempo 102–114 BPM, écart ≤ 4 %, harmonie MINEURE
  //    stricte (0 pas ou relatif A ↔ B, socle en mode `*A`) → Platine A = socle (drums + bass +
  //    other, voix jamais ouverte), Platine B = voix ; **Vocal Pocket Cinématique** = creux
  //    −3,5 dB @ 1 950 Hz (Q = 1,2) sur `A.other` pendant les refrains chargés
  //    (voir `computeCinematicBalladPlan`).
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateCinematicBalladCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'cinematic-ballad-anthem-drop', midNotchHz: CINEMATIC_BALLAD_RULE.duckFreqHz };
    }
  }
  // ⑪ Big Room / Electro × Trance breakdown theme-swap (ALC-398, **instrumental**) : un thème
  //    mélodique B SANS voix (`other` seul, pas de lead vocal), socle Club / Big Room côté A,
  //    tempo 124–132 BPM, écart ≤ 7 %, harmonie MINEURE stricte (0 pas ou ±1 quinte, socle `*A`)
  //    → Platine A = socle (drums + bass + other), Platine B = thème (`other` seul) ;
  //    **HPF 140 Hz sur `B.other`** + creux −3,0 dB @ 1 800 Hz (Q = 1,2) sur `A.other` pendant que
  //    le thème est actif (voir `computeBigroomTrancePlan`).
  if (aV < VOCAL_QUASI_NULL && bV < VOCAL_QUASI_NULL) {
    const compat = evaluateBigroomTranceCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'bigroom-trance-breakdown-theme-swap', midNotchHz: BIGROOM_TRANCE_RULE.duckFreqHz };
    }
  }
  // ⑬ Deep / Progressive House hypnotique × vocalises éthérées (ALC-400) : une couche vocale sans
  //    paroles (B ≥ 0,25) sur un socle Deep / Melodic Progressive House, tempo 116–124 BPM, écart
  //    ≤ 4 %, harmonie MINEURE stricte (0 pas ou ±1 quinte, socle `*A`) → Platine A = socle
  //    (drums + bass + other, voix jamais ouverte), Platine B = vocalises (vocals seul) ;
  //    **Fusion Soyeuse** = passe-haut 130 Hz sur `B.vocals` + creux doux −2,5 dB @ 2 200 Hz
  //    (Q = 1,1) sur `A.other` tant que les vocalises sont actives (voir `computeDeepLayeringPlan`).
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateDeepLayeringCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'deep-progressive-hypnotic-layering', midNotchHz: DEEP_LAYERING_RULE.duckFreqHz };
    }
  }
  // ⑭ Sophisti-pop / Soul 80s × Synth-pop dance radio groove (ALC-401) : une voix Soul /
  //    Sophisti-pop (B ≥ 0,25) sur un socle Synth-Pop / Dance-Pop 80s continu, tempo 114–120 BPM,
  //    écart ≤ 4 %, harmonie **même clé (0 pas) ou contraste relatif majeur/mineur** (aucune
  //    contrainte de mode sur le socle) → Platine A = socle (drums + bass + other, voix jamais
  //    ouverte), Platine B = voix seule ; **Vocal Pocket** = creux modéré −3,0 dB @ 2 050 Hz
  //    (Q = 1,2) sur `A.other` pendant les sections chantées (voir `computeSophistipopRadioPlan`).
  //    Placée APRÈS le deep-layering : à 116–120 BPM sur socle MINEUR, le deep garde la main (et son
  //    propre cas de référence) ; cette règle prend notamment le contraste relatif à socle MAJEUR.
  if (bV >= VOCAL_SIGNIFICANT) {
    const compat = evaluateSophistipopRadioCompatibility({
      bpmA: a.bpm,
      bpmB: b.bpm,
      camelotA: a.camelotKey,
      camelotB: b.camelotKey,
    });
    if (compat.eligible) {
      return { specialty: 'sophistipop-synthpop80s-radio-groove', midNotchHz: SOPHISTIPOP_RADIO_RULE.duckFreqHz };
    }
  }
  return { specialty: 'standard', midNotchHz: 0 };
}

/**
 * Règle métier Medley & Alternance Thématique OST ↔ OST (`.clinerules/07-regle-medley-transitions-ost.md`).
 * Input des deux platines instrumentales — grille quantifiée en blocs de 8 mesures sur le downbeat
 * percussif (`drums.wav`, ALC-253) :
 *   - Intro (0–8 mes) : drums muté, `other` d'amorce ouvert ;
 *   - Exposition Question-Réponse : `other A` ↔ `other B` basculés à chaque frontière de 8 mesures,
 *     `drums + bass` verrouillés sur la Platine Socle ;
 *   - Breakdown Pivot (8 mes à mi-parcours) : `drums` muté sur la Socle ;
 *   - Climax Contrapuntique (tiers final) : `other A` + `other B` ouverts avec LPF 950 Hz (grave) /
 *     HPF 1050 Hz (aigu).
 */
export interface OstMedleyDeckInput {
  bpm: number;
  /** Downbeat percussif (kick) de `drums.wav` — ancre la grille. */
  firstDownbeatSeconds?: number;
  /** Énergie percussive RMS (désigne la Platine Socle). */
  drumsRms?: number;
}

export type MedleyDeckTarget = { vocals: number; drums: number; bass: number; other: number };

export interface OstMedleyPhase {
  index: number;
  label: 'intro' | 'exposure' | 'breakdown' | 'climax';
  startSeconds: number;
  endSeconds: number;
  /** Gains cibles (0 | 1) par stem pour chaque platine. */
  A: MedleyDeckTarget;
  B: MedleyDeckTarget;
  /** Platine « Socle » qui porte la pulsation drums + bass. */
  socle: 'A' | 'B';
  /** Séparation spectrale complémentaire au climax (LPF grave / HPF aigu) — sinon absente. */
  bandSplit?: { lowHz: number; highHz: number; grave: 'A' | 'B'; aigu: 'A' | 'B' };
}

export interface OstMedleyPlan {
  bpm: number;
  measureSeconds: number;
  bar8: number;
  phases: OstMedleyPhase[];
  socle: 'A' | 'B';
}

const MEDLEY_BAND_LOW = 950;
const MEDLEY_BAND_HIGH = 1050;

export function computeOstMedleyPlan(
  deckA: OstMedleyDeckInput,
  deckB: OstMedleyDeckInput,
  durationSeconds = 192,
  gridOffsetMs = 0
): OstMedleyPlan {
  const bpm = (deckA.bpm > 0 ? deckA.bpm : deckB.bpm) || 120;
  const beat = 60 / bpm;
  const measureSeconds = 4 * beat; // 1 mesure = 4 temps
  const bar8 = 8 * measureSeconds; // bloc de 8 mesures
  const dur = Math.max(bar8 * 3, Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 192);
  const fdbA = Number.isFinite(deckA.firstDownbeatSeconds) && deckA.firstDownbeatSeconds! >= 0 ? deckA.firstDownbeatSeconds! : 0;
  const fdbB = Number.isFinite(deckB.firstDownbeatSeconds) && deckB.firstDownbeatSeconds! >= 0 ? deckB.firstDownbeatSeconds! : 0;
  const offset = (gridOffsetMs || 0) / 1000;
  const anchor = Math.max(0, offset, fdbA, fdbB); // downbeat réel de drums.wav
  const socle: 'A' | 'B' = (deckB.drumsRms ?? -1) > (deckA.drumsRms ?? -1) ? 'B' : 'A';
  const totalBlocks = Math.max(3, Math.floor(dur / bar8));
  const midBlock = Math.floor(totalBlocks / 2); // breakdown pivot à mi-parcours
  const climaxStartBlock = Math.max(midBlock + 2, Math.floor((totalBlocks * 2) / 3));
  const zero: MedleyDeckTarget = { vocals: 0, drums: 0, bass: 0, other: 0 };
  const make = (
    i: number,
    label: OstMedleyPhase['label'],
    A: MedleyDeckTarget,
    B: MedleyDeckTarget,
    bandSplit?: OstMedleyPhase['bandSplit']
  ): OstMedleyPhase => ({
    index: i,
    label,
    startSeconds: anchor + i * bar8,
    endSeconds: Math.min(dur, anchor + (i + 1) * bar8),
    A,
    B,
    socle,
    bandSplit,
  });

  const phases: OstMedleyPhase[] = [];
  for (let i = 0; i < totalBlocks; i++) {
    const A: MedleyDeckTarget = { ...zero };
    const B: MedleyDeckTarget = { ...zero };
    // ① Intro minimaliste sans batterie (other d'amorce = Socle).
    if (i === 0) {
      if (socle === 'A') A.other = 1;
      else B.other = 1;
      phases.push(make(i, 'intro', A, B));
      continue;
    }
    // ② Breakdown pivot : 8 mesures sans drums/bass (changement de thème).
    if (i === midBlock) {
      if (i % 2 === 0) A.other = 1;
      else B.other = 1;
      phases.push(make(i, 'breakdown', A, B));
      continue;
    }
    // ③ Climax contrapuntique : les deux thèmes ouverts + séparation grave/aigu (LPF 950 / HPF 1050).
    if (i >= climaxStartBlock) {
      A.other = 1;
      B.other = 1;
      if (socle === 'A') {
        A.drums = 1;
        A.bass = 1;
      } else {
        B.drums = 1;
        B.bass = 1;
      }
      const grave: 'A' | 'B' = socle; // le socle rythmique porte le thème grave
      const aigu: 'A' | 'B' = socle === 'A' ? 'B' : 'A';
      phases.push(make(i, 'climax', A, B, { lowHz: MEDLEY_BAND_LOW, highHz: MEDLEY_BAND_HIGH, grave, aigu }));
      continue;
    }
    // ④ Exposition Question-Réponse : alterner other A / other B par blocs de 8 mesures sur le Socle.
    const turn: 'A' | 'B' = (i - 1) % 2 === 0 ? 'A' : 'B';
    if (socle === 'A') {
      A.drums = 1;
      A.bass = 1;
      if (turn === 'A') A.other = 1;
      else B.other = 1;
    } else {
      B.drums = 1;
      B.bass = 1;
      if (turn === 'B') B.other = 1;
      else A.other = 1;
    }
    phases.push(make(i, 'exposure', A, B));
  }
  return { bpm, measureSeconds, bar8, phases, socle };
}

/**
 * ALC-235 : plan de tempo du mashup « Profil OST / Cinéma » — PROTECTION DU TIMBRE VOCAL.
 * La platine VOCALE ne subit JAMAIS d'étirement : `vocalPlaybackRate = 1.000` (timbre pur, clé
 * intacte). C'est l'OST instrumentale qui glisse vers le BPM cible (nappes orchestrales tolérantes).
 * `targetBpm` = BPM naturel du vocal, ou l'octave la plus proche de l'OST si l'écart dépasse ±10 %.
 */
export interface OstMashupTempoPlan {
  targetBpm: number;
  /** Toujours 1.000 en profil OST — aucun resampling de la voix. */
  vocalPlaybackRate: number;
  /** Taux de lecture de l'OST (ex. 122.6/131.2 ≈ 0.9344 pour un ralentissement léger −6.5 %). */
  ostPlaybackRate: number;
  /** Vraie si la cible a été choisie sur l'octave du vocal (64 ↔ 128 BPM). */
  octaveMatched: boolean;
}

export function computeOstMashupTempo(ostBpm: number, vocalBpm: number): OstMashupTempoPlan {
  const o = Number.isFinite(ostBpm) && ostBpm > 0 ? ostBpm : 120;
  const v = Number.isFinite(vocalBpm) && vocalBpm > 0 ? vocalBpm : 120;
  let target = v;
  let octaveMatched = false;
  if (Math.abs(o - v) / v > 0.1) {
    // L'écart dépasse ±10 % → on prend l'octave du vocal la plus proche de l'OST (64 ↔ 128).
    const candidates = [v / 2, v, v * 2];
    let best = v;
    let bestGap = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
      const gap = Math.abs(o - c) / Math.max(o, c);
      if (gap < bestGap) {
        bestGap = gap;
        best = c;
      }
    }
    if (best !== v) octaveMatched = true;
    target = best;
  }
  // La voix ne s'étire jamais ; l'OST instrumentale se cale sur le vocal.
  const vocalPlaybackRate = 1;
  const ostPlaybackRate = target / o;
  return { targetBpm: target, vocalPlaybackRate, ostPlaybackRate, octaveMatched };
}

/** ALC-235 : garde-fou universel du playbackRate vocal en profil OST (±3 % max). */
export function clampOstVocalPlaybackRate(rate: number): number {
  return Math.min(1.03, Math.max(0.97, Number.isFinite(rate) ? rate : 1));
}

/** ALC-235 : écart de hauteur (cents) induit par un playbackRate (12 × 100 × log2(rate)). */
export function playbackRateToCents(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  return 12 * 100 * Math.log2(rate);
}

/** ALC-235 : compensation de hauteur Key Lock — `detune` (cents) à appliquer au BufferSource. */
export function keyLockCompensationCents(rate: number): number {
  const cents = playbackRateToCents(rate);
  return cents === 0 ? 0 : -cents;
}

/** ALC-235 : un key-lock est nécessaire si le pitch shift dépasse ±25 cents. */
export function needsKeyLock(rate: number): boolean {
  return Math.abs(playbackRateToCents(rate)) > 25;
}

/** ALC-237 : slice de vocal « Phrase-Synced » — l'OST ET le vocal jouent à 1.0x. */
export interface PhraseSlice {
  /** Temps réel (1.0x) sur la timeline de l'OST où la strophe doit démarrer (downbeat). */
  airSeconds: number;
  /** Position dans le FICHIER vocal à laquelle le lecteur doit se trouver à cet instant. */
  vocalFileSeconds: number;
  /** ALC-238 : fin ACOUSTIQUE de la sous-tranche (strophe d'origine ou coupe 2–4 mesures). */
  vocalEndSeconds: number;
  /** ALC-238 : tranche MUETTE — respiration orchestrale (intro/dialogue/thème solo) : voix coupée. */
  mutedWindow: boolean;
}

/** ALC-238 : fenêtre de respiration orchestrale — la voix doit rester coupée sur l'OST. */
export interface PhraseSyncedBreathingWindow {
  startSeconds: number;
  endSeconds: number;
  reason: 'intro' | 'dialogue' | 'theme';
}

/** ALC-237 / ALC-238 : plan de découpe du vocal recalé strophe par strophe sur les temps forts de l'OST 1.0x. */
export interface PhraseSyncedVocalPlan {
  /** Toujours 1 (OST jouée à son tempo naturel). */
  ostRate: number;
  /** Toujours 1 (vocal joué à son tempo naturel, timbre/clé 100 % préservés). */
  vocalRate: number;
  /** ALC-238 : dérive rythmique maximale (s) accumulée dans une tranche avant ré-ancrage. */
  maxSliceDriftSeconds: number;
  slices: PhraseSlice[];
  /** ALC-238 : Orchestral Breathing Windows (intro / dialogues résiduels / thèmes cuivres solo). */
  breathingWindows: PhraseSyncedBreathingWindow[];
}

/** ALC-238/239 : seuil du stem `vocals` de l'OST au-delà duquel la voix est coupée (dialogues parlés
 * résiduels — abaissé de 0.22 à 0.12 car les voix Demucs de film ont une amplitude crête plus faible). */
const OST_DIALOGUE_THRESHOLD = 0.12;
/** ALC-238 : ratio du pic global du stem `other` pour identifier les thèmes cuivres/percussions solo. */
const OST_THEME_RATIO = 0.88;
/** ALC-239 : creux rythmique (break cinématographique) — `drums` < 0.20 du pic après entrée du drop > 0.50. */
const OST_DRUM_BREAK_RATIO = 0.2;
const OST_DRUM_ENTRY_RATIO = 0.5;
/** ALC-247-1 : un DROP ACTIF (`drums >= 0.35 × pic`) interdit toute fenêtre THÈME OST SOLO — la
 * grosse caisse/batterie doit TOUJOURS laisser chanter le vocal. */
const OST_DRUM_ACTIVE_RATIO = 0.35;
/** ALC-247-1 : durée maximale d'une fenêtre de respiration + fusion (8 mesures = fin de break garantie). */
const OST_MAX_BREATHING_BARS = 8;
/** ALC-239 : énergie résiduelle `other` requise pendant un creux de batterie pour valider le break. */
const OST_OTHER_BREAK_RATIO = 0.3;
/** ALC-239 : fusion des fenêtres séparées de moins de 4 mesures / marge de sécurité ±1 mesure. */
const OST_BREAK_MERGE_MEASURES = 4;
const OST_BREAK_PADDING_MEASURES = 1;
/** ALC-238 : cible de dérive maximale (s) avant ré-ancrage d'une tranche. */
const SLICE_DRIFT_TARGET_SECONDS = 0.15;

/** ALC-238 : découpe d'une strophe en sous-tranches de 2 ou 4 mesures (max 4), jamais < 2. */
function chunkStanzaByMeasures(
  start: number,
  end: number,
  measureSec: number,
  stepBars: number
): { start: number; end: number }[] {
  const step = Math.min(4, Math.max(2, Math.trunc(stepBars) || 4)) * measureSec;
  const out: { start: number; end: number }[] = [];
  let s = start;
  while (end - s > 1e-6) {
    let e = Math.min(end, s + step);
    const rem = end - e;
    // Reste < 2 mesures → on recule la coupe de 2 mesures pour un dernier morceau de 2..4 mesures.
    if (rem > 1e-6 && rem < 2 * measureSec && e - s >= 4 * measureSec) {
      e -= 2 * measureSec;
    }
    out.push({ start: s, end: e });
    s = e;
  }
  return out;
}

/**
 * ALC-239 : post-traitement des fenêtres de respiration — padding de sécurité ±1 mesure (extensions
 * quantifiées sur le downbeat suivant de l'OST) et fusion des fenêtres séparées de moins de 4 mesures
 * en un bloc continu unique. L'intro orchestrale n'est ni étendue ni fusionnée (elle ne doit jamais
 * couper l'entrée du vocal).
 */
function mergeOstBreathingWindows(
  windows: PhraseSyncedBreathingWindow[],
  measureSec: number,
  beat: number,
  offset: number,
  dur: number
): PhraseSyncedBreathingWindow[] {
  const quantizeUp = (t: number): number => {
    if (!Number.isFinite(t)) return Math.max(0, offset);
    const k = Math.ceil((t - offset) / beat - 1e-9);
    return Math.max(0, offset + Math.max(0, k) * beat);
  };
  const intro = windows.filter((w) => w.reason === 'intro');
  const rest = windows
    .filter((w) => w.reason !== 'intro')
    .map((w) => ({
      startSeconds: Math.max(0, w.startSeconds - OST_BREAK_PADDING_MEASURES * measureSec),
      endSeconds: Math.min(dur, quantizeUp(w.endSeconds + OST_BREAK_PADDING_MEASURES * measureSec)),
      reason: w.reason,
    }))
    .sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  const merged: PhraseSyncedBreathingWindow[] = [];
  for (const w of rest) {
    const last = merged[merged.length - 1];
    if (last && w.startSeconds - last.endSeconds < OST_BREAK_MERGE_MEASURES * measureSec) {
      last.endSeconds = Math.max(last.endSeconds, w.endSeconds);
      if (w.reason === 'theme' || last.reason === 'theme') last.reason = 'theme';
    } else {
      merged.push({ ...w });
    }
  }
  return [...intro, ...merged].sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
}

/** ALC-238 : Orchestral Breathing Windows — là où la voix du mashup doit s'effacer sur l'OST. */
function detectOstBreathingWindows(args: {
  ostBpm: number;
  baseEntrySeconds: number;
  gridOffsetMs: number;
  ostVocals?: Float32Array;
  ostOther?: Float32Array;
  ostDrums?: Float32Array;
  ostDurationSeconds?: number;
  chorusEndSeconds?: number;
}): PhraseSyncedBreathingWindow[] {
  const out: PhraseSyncedBreathingWindow[] = [];
  const base = Math.max(0, args.baseEntrySeconds || 0);
  const odur = Number.isFinite(args.ostDurationSeconds) && (args.ostDurationSeconds || 0) > 0 ? args.ostDurationSeconds! : null;
  const beat = 60 / (args.ostBpm > 0 ? args.ostBpm : 120);
  const measureSec = 4 * beat;
  const offset = (args.gridOffsetMs || 0) / 1000;

  // ① Intro orchestrale avant l'entrée du vocal.
  if (base > 0.02) out.push({ startSeconds: 0, endSeconds: base, reason: 'intro' });

  // ② Dialogues / voix résiduelle de l'OST : stem vocals > 0.12 (abaissé ALC-239, ≥ 0.5 s, après
  //    l'entrée du vocal — les dialogues parlés Demucs ont une amplitude crête plus faible).
  if (odur != null && args.ostVocals && args.ostVocals.length >= 2) {
    const bins = args.ostVocals.length;
    const binSec = odur / bins;
    let s = -1;
    for (let i = 0; i <= bins; i++) {
      const on = i < bins && args.ostVocals[i] > OST_DIALOGUE_THRESHOLD;
      if (on && s < 0) s = i;
      else if (!on && s >= 0) {
        const ws = s * binSec;
        const we = i * binSec;
        if (we - ws >= 0.5 && ws >= base) out.push({ startSeconds: ws, endSeconds: we, reason: 'dialogue' });
        s = -1;
      }
    }
    if (s >= 0) {
      const ws = s * binSec;
      const we = bins * binSec;
      if (we - ws >= 0.5 && ws >= base) out.push({ startSeconds: ws, endSeconds: we, reason: 'dialogue' });
    }
  }

  // ③ Thèmes cuivres/percussions solo : fenêtres de 4 mesures après le refrain vocal où l'énergie
  //    moyenne du stem `other` dépasse 0.88 × pic global — la nappe orchestrale respire seule.
  if (odur != null && args.ostOther && args.ostOther.length >= 4) {
    const bins = args.ostOther.length;
    const binSec = odur / bins;
    let peak = 0;
    for (let i = 0; i < bins; i++) {
      const v = args.ostOther[i] || 0;
      if (v > peak) peak = v;
    }
    const thr = peak * OST_THEME_RATIO;
    const chorusEnd = Number.isFinite(args.chorusEndSeconds) && (args.chorusEndSeconds || 0) > 0 ? args.chorusEndSeconds! : 0;
    const themeWin = 4 * measureSec; // fenêtre de 4 mesures
    const startAt = Math.max(base, chorusEnd);
    if (odur > startAt + 1e-6) {
      const nWin = Math.max(0, Math.floor((odur - startAt) / themeWin));
      for (let wnd = 0; wnd < nWin; wnd++) {
        const ws = startAt + wnd * themeWin;
        const we = Math.min(odur, ws + themeWin);
        const i0 = Math.max(0, Math.floor((ws / odur) * bins));
        const i1 = Math.min(bins, Math.max(i0 + 1, Math.ceil((we / odur) * bins)));
        let sum = 0;
        for (let i = i0; i < i1; i++) sum += args.ostOther[i] || 0;
        const mean = i1 - i0 > 0 ? sum / (i1 - i0) : 0;
        if (mean > thr) out.push({ startSeconds: ws, endSeconds: we, reason: 'theme' });
      }
    }
  }

  // ④ Breaks cinématographiques (ALC-239) : creux de batterie APRÈS l'entrée du 1er drop — fenêtres
  //    où `drums` chute sous 0.20 de son pic alors que `other` ou `vocals` reste actif (signature d'un
  //    break orchestral ou d'un dialogue de film).
  if (odur != null && args.ostDrums && args.ostDrums.length >= 4) {
    const bins = args.ostDrums.length;
    const binSec = odur / bins;
    let drumPeak = 0;
    for (let i = 0; i < bins; i++) {
      const v = args.ostDrums[i] || 0;
      if (v > drumPeak) drumPeak = v;
    }
    let otherPeak = 0;
    for (let i = 0; args.ostOther && i < args.ostOther.length; i++) {
      const v = args.ostOther[i] || 0;
      if (v > otherPeak) otherPeak = v;
    }
    if (drumPeak > 0) {
      // entrée du premier drop : premier run soutenu de 2 bins au-dessus de 0.50 × pic drums.
      let dropEntry = -1;
      let run = 0;
      for (let i = 0; i <= bins && dropEntry < 0; i++) {
        run = i < bins && (args.ostDrums[i] || 0) > OST_DRUM_ENTRY_RATIO * drumPeak ? run + 1 : 0;
        if (run >= 2) dropEntry = i - run + 1;
      }
      if (dropEntry >= 0) {
        let s = -1;
        for (let i = dropEntry; i <= bins; i++) {
          const low = i < bins && (args.ostDrums[i] || 0) < OST_DRUM_BREAK_RATIO * drumPeak;
          const activeOther = args.ostOther ? (args.ostOther[i] || 0) > OST_OTHER_BREAK_RATIO * otherPeak : false;
          const activeVoc = args.ostVocals ? (args.ostVocals[i] || 0) > OST_DIALOGUE_THRESHOLD : false;
          const inBreak = low && (activeOther || activeVoc);
          if (inBreak && s < 0) s = i;
          else if (!inBreak && s >= 0) {
            const ws = s * binSec;
            const we = i * binSec;
            if (we - ws >= measureSec) out.push({ startSeconds: ws, endSeconds: we, reason: 'theme' });
            s = -1;
          }
        }
        if (s >= 0) {
          const ws = s * binSec;
          const we = bins * binSec;
          if (we - ws >= measureSec) out.push({ startSeconds: ws, endSeconds: we, reason: 'theme' });
        }
      }
    }
  }

  // ALC-239 : padding ±1 mesure (quantifié au downbeat suivant) + fusion des fenêtres < 4 mesures.
  return mergeOstBreathingWindows(out, measureSec, beat, offset, odur ?? Number.MAX_SAFE_INTEGER);
}

/**
 * ALC-237 / ALC-238 : Phrase-Synced Vocal Slicing — remplace l'ancien « ralentissement de l'OST ».
 * L'OST reste à 1.0x (ex. 131.2 BPM) et le vocal à 1.0x (ex. 122.6 BPM) : la dérive rythmique est
 * absorbée en découpant le vocal en sous-tranches fines (2–4 mesures, `maxSliceBars`) recalentées
 * sur les downbeats de l'OST. ALC-238 : seuil de respiration 0.22 s, découpe ≤ 4 mesures (dérive
 * < 150 ms cible, palier 2 mesures sinon), `vocalEndSeconds`, `mutedWindow` et Orchestral
 * Breathing Windows (intro / dialogues résiduels / thèmes solo) — aucun pitch-shift.
 */
export function computePhraseSyncedVocalPlan(args: {
  ostBpm: number;
  vocalBpm: number;
  stanzas: VocalStanza[];
  baseEntrySeconds: number;
  gridOffsetMs?: number;
  durationSeconds: number;
  maxSliceBars?: number;
  minPauseSeconds?: number;
  ostVocals?: Float32Array;
  ostOther?: Float32Array;
  ostDrums?: Float32Array;
  ostDurationSeconds?: number;
  chorusEndSeconds?: number;
}): PhraseSyncedVocalPlan {
  const ostBpm = args.ostBpm > 0 ? args.ostBpm : 120;
  const vBpm = args.vocalBpm > 0 ? args.vocalBpm : ostBpm;
  const beat = 60 / ostBpm;
  const measureSec = 4 * beat; // 1 mesure = 4 temps
  const offset = (args.gridOffsetMs || 0) / 1000;
  const quantizeDownbeat = (t: number): number => {
    if (!Number.isFinite(t)) return Math.max(0, offset);
    const k = Math.round((t - offset) / beat);
    return Math.max(0, offset + k * beat);
  };
  const stanzas = (args.stanzas || []).filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.start < s.end);
  const dur = args.durationSeconds > 0 ? args.durationSeconds : Number.MAX_SAFE_INTEGER;
  void args.minPauseSeconds; // documentation — extractVocalStanzas applique déjà le seuil 0.22 s

  // Cantonne la dérive : 4 mesures si l'écart tient sous 150 ms, sinon palier bas de 2 mesures.
  const driftPerSec = Math.abs(ostBpm - vBpm) / vBpm;
  const relGap = Math.abs(ostBpm - vBpm) / ostBpm;
  const requested = Math.min(8, Math.max(2, Math.trunc(args.maxSliceBars || 4) || 4));
  // ALC-244-3 : dérive > 2 % → tranches maximales de 2 mesures (élimine le glissement rythmique
  // résiduel sur les phrases longues jouées à 1.0x).
  const maxSliceBars = relGap > 0.02 ? Math.min(requested, 2) : requested;
  const fourMeasDrift = 4 * measureSec * driftPerSec;
  const stepBars = fourMeasDrift > SLICE_DRIFT_TARGET_SECONDS ? Math.min(2, maxSliceBars) : maxSliceBars;

  // Subdivise chaque strophe en sous-tranches de 2–4 mesures (jamais plus de maxSliceBars).
  const raw: { start: number; end: number }[] = [];
  for (const st of stanzas) raw.push(...chunkStanzaByMeasures(st.start, st.end, measureSec, stepBars));

  const windows = detectOstBreathingWindows({
    ostBpm,
    baseEntrySeconds: Math.max(0, args.baseEntrySeconds || 0),
    gridOffsetMs: args.gridOffsetMs || 0,
    ostVocals: args.ostVocals,
    ostOther: args.ostOther,
    ostDrums: args.ostDrums,
    ostDurationSeconds: args.ostDurationSeconds,
    chorusEndSeconds: args.chorusEndSeconds,
  });

  const slices: PhraseSlice[] = [];
  let pending = quantizeDownbeat(Math.max(0, args.baseEntrySeconds || 0));
  let maxDrift = 0;
  // ALC-245-1 : curseur fichier des tranches vocales — STRICTEMENT CROISSANT (jamais de répétition
  // de phrase de 2 mesures en boucle / stutter). Dès que tout le contenu chanté est parcouru, le
  // plan s'arrête et l'OST termine en solo instrumental (aucun recyclage des phrases précédentes).
  let lastVocalCursor = -1.0;
  let lastVocalEndSeconds = stanzas.length > 0 ? stanzas[stanzas.length - 1].end : -1.0;
  for (const rs of raw) {
    const len = Math.max(0, rs.end - rs.start);
    if (len <= 1e-6) continue;
    // Anti-stutter : on avance toujours, jamais en arrière (même défensivement sur une découpe).
    const fileStart = Math.max(rs.start, lastVocalCursor);
    const fileEnd = Math.max(rs.end, fileStart);
    if (fileEnd <= fileStart) continue;
    if (lastVocalEndSeconds > 0 && fileStart >= lastVocalEndSeconds) continue; // fin du chant → OST solo
    lastVocalCursor = fileEnd;
    const air = quantizeDownbeat(pending);
    const airEnd = Math.min(dur, air) + Math.max(0, fileEnd - fileStart);
    maxDrift = Math.max(maxDrift, (fileEnd - fileStart) * driftPerSec);
    const muted = windows.some((w) => air < w.endSeconds && airEnd > w.startSeconds);
    slices.push({
      airSeconds: air,
      vocalFileSeconds: fileStart,
      vocalEndSeconds: fileEnd,
      mutedWindow: muted,
    });
    pending = quantizeDownbeat(air + Math.max(0, fileEnd - fileStart));
  }
  return { ostRate: 1, vocalRate: 1, maxSliceDriftSeconds: maxDrift, slices, breathingWindows: windows };
}

/**
 * ALC-242 : suggestion automatique du profil OST — le genre de la porteuse l'évoque OU son ratio
 * d'énergie vocale est < 5 % (piste quasi purement instrumentale). Le DJ peut forcer manuellement.
 */
export function shouldSuggestOstCinema(carrierGenre: string | null | undefined, carrierVocalEnergyRatio: number): boolean {
  if (genreHintsOstCinema(carrierGenre)) return true;
  return Number.isFinite(carrierVocalEnergyRatio) && carrierVocalEnergyRatio < 0.05;
}

// ── ALC-246 : MASHUP OST CONTINU (Beatmatch verrouillé, zéro découpage haché) ──────────────

/** ALC-246-2 : macro-fenêtre de respiration de l'OST (≥ 8 mesures) — la voix s'efface en douceur. */
export interface ContinuousBreathingWindow {
  startSeconds: number;
  endSeconds: number;
  label: string;
}

/** ALC-246-2 : plan continu (standard DJ) — les deux platines tournent au MÊME BPM effectif,
 * la hauteur est préservée par `preservesPitch` natif ; aucun slice/re-seek. */
export interface ContinuousOstMashupPlan {
  targetBpm: number;
  ostPlaybackRate: number;
  vocalPlaybackRate: number;
  ostEntrySeconds: number;
  vocalStartSeconds: number;
  /** ALC-248-3 : ponts instrumentaux du vocal (vide ≥ 8 mesures) à sauter — le vocal avance au
   * downbeat (4 mesures) du couplet/refrain suivant au lieu de rester muet pendant le pont. */
  vocalBridgeSkips: { triggerOstSeconds: number; jumpToVocalSeconds: number }[];
  breathingWindows: ContinuousBreathingWindow[];
  /** ALC-320 : fenêtres de respiration EFFECTIVES (détectées + garantie) — la MÊME liste alimente la
   *  partition affichée (chapitres) et le fondeur de gain vocal (`startOstBreathingFader`). */
  respirationWindows: RespirationWindow[];
  /** Clause 7 — refrains/climax (blocs complets 8/16 mesures) où `drums+bass` de la platine vocale
   * s'ouvrent avec passe-haut 140 Hz sur l'OST — présent uniquement si le relais hybride est activé
   * (ost.drumsRms bas + voc.drumsRms élevé). */
  hybridGrooveWindows?: { startSeconds: number; endSeconds: number }[];
  /** Clause 10 — début de l'outro symphonique nue (4/8 dernières mesures, alignées sur la grille OST). */
  bareOutroStartSeconds?: number;
  /** ALC-320 : délai d'entrée de la voix en MESURES après le downbeat de A (≤ `OST_ENTRY_MAX_MEASURES`). */
  entryDelayMeasures: number;
  /** ALC-320 : instant (file-time du stem vocal) de la première phrase chantée significative retenue. */
  vocalPhraseSeconds: number;
}

/** ALC-320 : plafond d'attente avant l'entrée de la voix, en MESURES de la grille OST (~16 s à 120 BPM).
 *  Historique : `min(8, …)` était appliqué à un compteur de BLOCS de 4 mesures (32 mesures ≈ 64 s). */
export const OST_ENTRY_MAX_MEASURES = 8;
/** ALC-325 : profil OST × ROCK (la platine secondaire porte une voix PRINCIPALE) — l'intro purement
 *  instrumentale est plafonnée à 4 mesures (~8 s à 120 BPM) : la voix entre plus tôt et le phrasé ne
 *  décroche pas sur une longue nappe d'introduction. */
export const OST_INTRO_MAX_MEASURES_ROCK = 4;
/** ALC-320 : longueur minimale d'une phrase chantée retenue comme « entrée vocale significative ». */
export const VOCAL_PHRASE_MIN_SECONDS = 1.2;
/** ALC-320 : au-delà de cette durée de chant ininterrompu, une respiration instrumentale est garantie. */
export const VOCAL_CONTINUOUS_MAX_MEASURES = 32;
/** ALC-320 : longueur minimale d'une respiration instrumentale lisible (mesures). */
export const RESPIRATION_MIN_MEASURES = 4;

/** ALC-320 : fenêtre de respiration retenue par le plan — `synthetic` vrai quand elle a été
 *  FABRIQUÉE (le chant ne respirait jamais), faux quand elle vient d'une détection réelle. */
export interface RespirationWindow {
  startSeconds: number;
  endSeconds: number;
  synthetic: boolean;
}

/**
 * ALC-320 — fenêtres de respiration EFFECTIVES d'un plan OST × vocal (détectées + synthétisée si
 * le chant ne respire jamais). **SOURCE UNIQUE** : la partition affichée (Rouleau) ET le fondeur de
 * gain vocal lisent cette même liste — une respiration ANNONCÉE est toujours une respiration
 * ENTENDUE (voix fondue 180 ms sortie/entrée, jamais de coupure sèche). Une fenêtre détectée est
 * reprise telle quelle (jamais dupliquée) ; un chant plus court que `VOCAL_CONTINUOUS_MAX_MEASURES`
 * n'en fabrique aucune. Fonction PURE (aucune E/S).
 */
export function effectiveRespirationWindows(args: {
  ostBpm: number;
  ostFirstDownbeatSeconds?: number;
  ostEntrySeconds: number;
  vocalEndSeconds: number;
  breathingWindows?: { startSeconds: number; endSeconds: number }[];
}): RespirationWindow[] {
  const bpm = args.ostBpm > 0 ? args.ostBpm : 120;
  const measureSec = 4 * (60 / bpm);
  const fdbA = Math.max(0, Number.isFinite(args.ostFirstDownbeatSeconds) ? args.ostFirstDownbeatSeconds! : 0);
  const entry = Math.max(fdbA, args.ostEntrySeconds);
  const vocalEnd = Math.max(entry, args.vocalEndSeconds);
  const barOf = (t: number) => Math.max(1, Math.round((t - fdbA) / measureSec) + 1);
  const detected = (args.breathingWindows || []).filter((w) => w.endSeconds - w.startSeconds >= measureSec * 0.5);
  const out: RespirationWindow[] = detected.map((w) => ({
    startSeconds: w.startSeconds,
    endSeconds: w.endSeconds,
    synthetic: false,
  }));
  const covered = detected.some((w) => w.startSeconds >= entry && w.endSeconds <= vocalEnd);
  if (!covered && (vocalEnd - entry) / measureSec > VOCAL_CONTINUOUS_MAX_MEASURES) {
    // Milieu du bloc chanté, quantifié aux mesures, longueur `RESPIRATION_MIN_MEASURES`.
    const asked = entry + (vocalEnd - entry) / 2;
    const bar = Math.max(barOf(entry), barOf(asked));
    const s = fdbA + (bar - 1) * measureSec;
    const e = Math.min(vocalEnd, s + RESPIRATION_MIN_MEASURES * measureSec);
    if (e - s >= RESPIRATION_MIN_MEASURES * measureSec - 1e-6) {
      out.push({ startSeconds: Number(s.toFixed(3)), endSeconds: Number(e.toFixed(3)), synthetic: true });
    }
  }
  return out;
}

function detectContinuousBreathingWindows(args: {
  ostBpm: number;
  gridOffsetMs: number;
  ostEntrySeconds: number;
  ostDurationSeconds?: number;
  ostVocals?: Float32Array;
  ostOther?: Float32Array;
  ostDrums?: Float32Array;
  chorusEndSeconds?: number;
}): ContinuousBreathingWindow[] {
  const beat = 60 / (args.ostBpm > 0 ? args.ostBpm : 120);
  const measureSec = 4 * beat;
  const offset = (args.gridOffsetMs || 0) / 1000;
  const quantUp = (t: number): number => {
    if (!Number.isFinite(t)) return Math.max(0, offset);
    const k = Math.ceil((t - offset) / beat - 1e-9);
    return Math.max(0, offset + Math.max(0, k) * beat);
  };
  const base = Math.max(0, args.ostEntrySeconds || 0);
  const odur =
    Number.isFinite(args.ostDurationSeconds) && (args.ostDurationSeconds || 0) > 0 ? args.ostDurationSeconds! : null;
  type Raw = { s: number; e: number; label: string };
  let raw: Raw[] = [];
  // ① Intro orchestrale avant l'entrée du vocal.
  if (base > 0.02) raw.push({ s: 0, e: base, label: 'INTRO' });
  // ② Dialogues parlés résiduels (stem vocals > 0.12, ≥ 0.5 s, après l'entrée).
  if (odur != null && args.ostVocals && args.ostVocals.length >= 2) {
    const bins = args.ostVocals.length;
    const binSec = odur / bins;
    let s = -1;
    for (let i = 0; i <= bins; i++) {
      const on = i < bins && args.ostVocals[i] > OST_DIALOGUE_THRESHOLD;
      if (on && s < 0) s = i;
      else if (!on && s >= 0) {
        if ((i - s) * binSec >= 0.5 && s * binSec >= base) raw.push({ s: s * binSec, e: i * binSec, label: 'DIALOGUE' });
        s = -1;
      }
    }
  }
  // ③ Breaks cinématographiques : creux de batterie après l'entrée du 1er drop (drums < 0.20 × pic).
  if (odur != null && args.ostDrums && args.ostDrums.length >= 4) {
    const bins = args.ostDrums.length;
    const binSec = odur / bins;
    let drumPeak = 0;
    for (let i = 0; i < bins; i++) {
      const v = args.ostDrums[i] || 0;
      if (v > drumPeak) drumPeak = v;
    }
    let otherPeak = 0;
    for (let i = 0; args.ostOther && i < args.ostOther.length; i++) {
      const v = args.ostOther[i] || 0;
      if (v > otherPeak) otherPeak = v;
    }
    if (drumPeak > 0) {
      let dropEntry = -1;
      let run = 0;
      for (let i = 0; i <= bins && dropEntry < 0; i++) {
        run = i < bins && (args.ostDrums[i] || 0) > OST_DRUM_ENTRY_RATIO * drumPeak ? run + 1 : 0;
        if (run >= 2) dropEntry = i - run + 1;
      }
      if (dropEntry >= 0) {
        let s = -1;
        for (let i = dropEntry; i <= bins; i++) {
          const low = i < bins && (args.ostDrums[i] || 0) < OST_DRUM_BREAK_RATIO * drumPeak;
          // ALC-247-1 : un DROP ACTIF (drums ≥ 0.35 × pic) interdit un THÈME OST SOLO — la
          // grosse caisse/batterie doit toujours laisser chanter le vocal (pas de muting pendant le beat).
          const drumsActive = i < bins && (args.ostDrums[i] || 0) >= OST_DRUM_ACTIVE_RATIO * drumPeak;
          const activeOther = args.ostOther ? (args.ostOther[i] || 0) > OST_OTHER_BREAK_RATIO * otherPeak : false;
          const activeVoc = args.ostVocals ? (args.ostVocals[i] || 0) > OST_DIALOGUE_THRESHOLD : false;
          const inBreak = !drumsActive && low && (activeOther || activeVoc);
          if (inBreak && s < 0) s = i;
          else if (!inBreak && s >= 0) {
            if ((i - s) * binSec >= OST_BREAK_MERGE_MEASURES * measureSec) raw.push({ s: s * binSec, e: i * binSec, label: 'THÈME OST SOLO' });
            s = -1;
          }
        }
      }
    }
  }
  if (!raw.length) return [];
  // Marge ±1 mesure + fusion des fenêtres proches, puis minimum 8 mesures (fenêtre macro).
  raw = raw
    .map((w) => ({
      ...w,
      s: Math.max(0, w.s - measureSec),
      e: Math.min(odur ?? Number.MAX_SAFE_INTEGER, quantUp(w.e + measureSec)),
    }))
    .sort((a, b) => a.s - b.s);
  const merged: Raw[] = [];
  const maxBreath = OST_MAX_BREATHING_BARS * measureSec; // ALC-247-1 : 8 mesures max après fusion
  for (const w of raw) {
    const last = merged[merged.length - 1];
    if (last && w.s - last.e < OST_BREAK_MERGE_MEASURES * measureSec) {
      const candidateEnd = Math.max(last.e, w.e);
      // ALC-247-1 : ne fusionne QUE si le résultat reste ≤ 8 mesures — sinon nouvelle fenêtre.
      if (candidateEnd - last.s <= maxBreath + 1e-6) {
        last.e = candidateEnd;
        last.label = last.label === 'THÈME OST SOLO' || w.label === 'THÈME OST SOLO' ? 'THÈME OST SOLO' : 'DIALOGUE';
      } else {
        merged.push({ ...w });
      }
    } else {
      merged.push({ ...w });
    }
  }
  const minMacro = 8 * measureSec; // ≥ 8 mesures : macro-fenêtre (pas de hachage 2/4 mesures)
  return merged
    .filter((w) => w.e - w.s >= minMacro)
    .map((w) => ({
      startSeconds: w.s,
      endSeconds: Math.min(w.e, w.s + maxBreath), // plafond 8 mesures (fin de break garantie)
      label: w.label, // INTRO / DIALOGUE / THÈME OST SOLO préservés (jamais transformés)
    }));
}

/**
 * ALC-246-2 : plan de mashup OST CONTINU (standard DJ studio) — targetBpm aligné (octave
 * [0.75..1.35], deckA.effectiveBpm === deckB.effectiveBpm de bout en bout), ostEntrySeconds après
 * l'intro orchestrale (downbeat de 4 mesures), vocalStartSeconds premier mot chanté (downbeat) et
 * `breathingWindows` macro (≥ 8 mesures). AUCUNE découpe/re-seek — le gain seul est fondu 180 ms.
 */
export function computeContinuousOstMashupPlan(args: {
  ostBpm: number;
  vocalBpm: number;
  gridOffsetMs?: number;
  ostEntryHintSeconds?: number;
  vocalStartHintSeconds?: number;
  ostDurationSeconds?: number;
  vocalDurationSeconds?: number;
  /** Clause 7 — énergie percussive RMS des platines (déclencheur du relais rythmique hybride). */
  ostDrumsRms?: number;
  vocalDrumsRms?: number;
  ostVocals?: Float32Array;
  ostOther?: Float32Array;
  ostDrums?: Float32Array;
  vocals?: Float32Array;
  /** ALC-253-1/2 : downbeats percussifs (kick) des stems drums de A et B — ancrent le calage de phase. */
  ostFirstDownbeatSeconds?: number;
  vocalFirstDownbeatSeconds?: number;
  chorusEndSeconds?: number;
  /** ALC-325 : plafond d'intro instrumentale (mesures) — 8 par défaut, `OST_INTRO_MAX_MEASURES_ROCK`
   *  quand la platine secondaire porte une voix principale (profil OST × Rock). */
  introInstrumentalMaxMeasures?: number;
}): ContinuousOstMashupPlan {
  // Règle métier OST+Vocal (.clinerules/04-regle-mashup-ost-vocal.md) — invariants verrouillés ici :
  //  1) Beatmatch continu : octave [0.75..1.35] (1:1 / 2:1 / 1:2), ostPlaybackRate = 1, zéro re-seek
  //     en cours de phrase (ALC-246) — la dérive est absorbée par les breathingWindows + gain seul.
  //  2) Temps 1 réel : grilles ANCRÉES sur fdbA/fdbB (kick drums.wav), intro orchestrale ≤ 8 mesures.
  //  3) THÈME OST SOLO (lyrique `ostStems.vocals` ∪ cuivres `ostStems.other`) & vocalBridgeSkips :
  //     fenêtres macro ≥ 8 mesures (frontière 8/16) quantifiées aux downbeats, fondu 40–60 ms,
  //     vocalBridgeSkips STRICTEMENT croissants (jamais de retour en arrière / répétition de phrase).
  const ostBpm = args.ostBpm > 0 ? args.ostBpm : 120;
  const vocBpm = args.vocalBpm > 0 ? args.vocalBpm : ostBpm;
  // Beatmatch continu : l'OST reste à son tempo naturel, le vocal est plié à l'octave la plus proche
  // (ratio = target/voix ∈ [0.75..1.35]) ; la hauteur est préservée par `preservesPitch` natif.
  let r = ostBpm / vocBpm;
  while (r >= 2) r /= 2;
  while (r < 0.5) r *= 2;
  r = Math.min(1.35, Math.max(0.75, r));
  const targetBpm = Number(ostBpm.toFixed(1));
  const vocalPlaybackRate = Number(r.toFixed(4));
  const beat = 60 / ostBpm;
  const bar4 = 16 * beat; // 4 mesures = 16 temps
  const measureSec = 4 * beat; // 1 mesure = 4 temps
  const offset = (args.gridOffsetMs || 0) / 1000;
  const hint = Number.isFinite(args.ostEntryHintSeconds) ? args.ostEntryHintSeconds! : 0;
  // ALC-253-2 : les grilles sont ANCRÉES sur les downbeats percussifs (kick) des stems drums de A
  // et de B (firstDownbeatSeconds) — plus jamais sur 0.0 s. Un chanteur qui attaque en anacrouse
  // (levée avant le temps 1) tombe PILE dans le groove, jamais à contre-temps.
  const fdbA = Math.max(0, Number.isFinite(args.ostFirstDownbeatSeconds) ? args.ostFirstDownbeatSeconds! : 0);
  const fdbB = Math.max(0, Number.isFinite(args.vocalFirstDownbeatSeconds) ? args.vocalFirstDownbeatSeconds! : 0);
  // ALC-320 : entrée (voix) plafonnée à **8 MESURES** après le downbeat de A — soit ~16 s à 120 BPM.
  // ALC-253-2 écrivait `min(8, …)` sur un compteur de BLOCS de 4 mesures : le plafond réel valait donc
  // 8 blocs = 32 mesures ≈ 64 s, ce qui laissait l'auditeur attendre 30–45 s sur l'intro. Le plafond est
  // ici exprimé en mesures, la quantification restant alignée sur les blocs de 4 mesures (≤ 2 blocs).
  // ALC-325 : le plafond de mesure peut être resserré par le profil (OST × Rock → 4 mesures).
  const introMaxMeasures =
    Number.isFinite(args.introInstrumentalMaxMeasures) && (args.introInstrumentalMaxMeasures as number) > 0
      ? Math.min(OST_ENTRY_MAX_MEASURES, Math.max(1, args.introInstrumentalMaxMeasures as number))
      : OST_ENTRY_MAX_MEASURES;
  const kOstMeasures = Math.max(
    0,
    Math.min(introMaxMeasures, Math.round((Math.max(fdbA, hint) - fdbA) / measureSec))
  );
  const kOstBlocks = Math.max(0, Math.min(Math.floor(introMaxMeasures / 4), Math.floor(kOstMeasures / 4)));
  const ostEntrySeconds = fdbA + kOstBlocks * bar4;
  // Vocal calé RELATIVEMENT à son downbeat B, mappé sur la grille 4 mesures de A :
  // (vocalStart − fdbB)·vocalPlaybackRate ∈ ℕ×bar4A → la phrase arrive pile sur le temps 1 du bloc.
  // ALC-320 : on préfère la PREMIÈRE PHRASE CHANTÉE SIGNIFICATIVE (`extractVocalStanzas`) au repère
  // d'enveloppe quand celle-ci démarre plus tard — l'intro non chantée du stem vocal est ainsi sautée
  // au lieu d'être rejouée par-dessus l'OST.
  let vsHint = Number.isFinite(args.vocalStartHintSeconds) ? args.vocalStartHintSeconds! : 0;
  const vMeasureSec = 4 * (60 / vocBpm);
  if (args.vocals && args.vocals.length >= 3 && Number.isFinite(args.vocalDurationSeconds) && (args.vocalDurationSeconds || 0) > 0) {
    const stanzas = extractVocalStanzas(args.vocals, args.vocalDurationSeconds!, vocBpm, args.gridOffsetMs || 0);
    const firstPhrase = stanzas.find((s) => s.end - s.start >= VOCAL_PHRASE_MIN_SECONDS || s.end - s.start >= vMeasureSec * 0.5);
    // ALC-320-2 : la première phrase CHANTÉE significative est l'ancre du pré-cue — elle prime sur le
    // repère d'enveloppe fourni, qu'il la précède (repère plus tardif) OU qu'il tombe AVANT elle dans
    // la zone NON chantée du stem (micro-bribe Demucs / résidu d'intro). Sans phrase exploitable, le
    // repère fourni reste la référence (aucune régression).
    if (firstPhrase && Number.isFinite(firstPhrase.start) && firstPhrase.start > 0) {
      vsHint = firstPhrase.start;
    }
  }
  // ALC-320-2 : la quantification sur la grille de 4 mesures de A arrondit VERS LE HAUT quand
  // l'arrondi au plus proche reculerait avant l'entrée chantée (`vsHint`) : le vocal ne démarre
  // JAMAIS dans une portion non chantée de son propre stem (aucune superposition d'un silence/
  // intro instrumental au-dessus de l'OST). L'alignement sur le bloc de 4 mesures est conservé.
  const rawQ = ((vsHint - fdbB) * vocalPlaybackRate) / bar4;
  let qVoc = Math.round(rawQ);
  if (rawQ > 0 && qVoc < rawQ) qVoc += 1;
  qVoc = Math.max(0, qVoc);
  const vocalStartSeconds = fdbB + (qVoc * bar4) / vocalPlaybackRate;
  // Clause 7 — Relais rythmique hybride : OST basse énergie percussive + platine vocale avec groove marqué.
  const ba8 = 8 * measureSec; // bloc de 8 mesures
  const ostLowDrums = Number.isFinite(args.ostDrumsRms) && (args.ostDrumsRms ?? 0) < 0.25;
  const vocGroove = Number.isFinite(args.vocalDrumsRms) && (args.vocalDrumsRms ?? 0) >= 0.4;
  let hybridGrooveWindows: { startSeconds: number; endSeconds: number }[] | undefined;
  if (ostLowDrums && vocGroove) {
    const oDurHy =
      Number.isFinite(args.ostDurationSeconds) && (args.ostDurationSeconds || 0) > 0 ? args.ostDurationSeconds! : null;
    // Refrains/climax : du 1er bloc de 8 mesures suivant l'entrée vocale jusqu'à la fin (ou 2 blocs par défaut).
    const hyStart0 = fdbA + Math.ceil((vocalStartSeconds + ba8 - fdbA - 1e-6) / ba8) * ba8;
    const nHy = oDurHy != null ? Math.max(1, Math.floor((oDurHy - hyStart0) / ba8)) : 2;
    hybridGrooveWindows = [];
    for (let k = 0; k < nHy; k++) {
      const s = hyStart0 + k * ba8;
      const e = Math.min(oDurHy ?? Number.MAX_SAFE_INTEGER, s + ba8);
      if (e > s) hybridGrooveWindows.push({ startSeconds: s, endSeconds: e });
    }
  }
  // Clause 10 — Outro symphonique nue : 8 dernières mesures (4 si l'OST est courte), alignées sur la grille.
  let bareOutroStartSeconds: number | undefined;
  if (Number.isFinite(args.ostDurationSeconds) && (args.ostDurationSeconds || 0) > 0) {
    const oDurOut = args.ostDurationSeconds!;
    const outroBars = oDurOut - fdbA <= 16 * measureSec ? 4 : 8;
    const rawOut = oDurOut - outroBars * measureSec;
    const kOut = Math.max(0, Math.floor((rawOut - fdbA) / bar4 + 1e-9));
    bareOutroStartSeconds = fdbA + kOut * bar4;
    if (bareOutroStartSeconds < vocalStartSeconds + bar4) bareOutroStartSeconds = vocalStartSeconds + bar4;
    if (bareOutroStartSeconds >= oDurOut - 1e-6) bareOutroStartSeconds = Math.max(vocalStartSeconds, oDurOut - 8 * measureSec);
  }
  const breathingWindows = detectContinuousBreathingWindows({
    ostBpm,
    gridOffsetMs: args.gridOffsetMs || 0,
    ostEntrySeconds,
    ostDurationSeconds: args.ostDurationSeconds,
    ostVocals: args.ostVocals,
    ostOther: args.ostOther,
    ostDrums: args.ostDrums,
    chorusEndSeconds: args.chorusEndSeconds,
  });
  // ALC-320 : fenêtres de respiration EFFECTIVES (détectées + garantie) — calculées ici, consommées
  // par la partition affichée ET par le fondeur de gain : une respiration annoncée est entendue.
  const cEndPlan =
    Number.isFinite(args.chorusEndSeconds) && (args.chorusEndSeconds || 0) > 0 ? args.chorusEndSeconds! : null;
  const oDurPlan =
    Number.isFinite(args.ostDurationSeconds) && (args.ostDurationSeconds || 0) > 0 ? args.ostDurationSeconds! : null;
  const vocalEndPlan =
    bareOutroStartSeconds != null
      ? bareOutroStartSeconds
      : cEndPlan != null
        ? Math.max(cEndPlan, ostEntrySeconds + measureSec * 8)
        : oDurPlan != null
          ? oDurPlan
          : ostEntrySeconds + measureSec * 32;
  const respirationWindows = effectiveRespirationWindows({
    ostBpm,
    ostFirstDownbeatSeconds: fdbA,
    ostEntrySeconds,
    vocalEndSeconds: vocalEndPlan,
    breathingWindows,
  });
  // ALC-248-3 : sauts de ponts instrumentaux du vocal (vide ≥ 8 mesures après le début du chant),
  // quantifiés aux downbeats (4 mesures OST pour le déclencheur, 4 mesures vocaux pour le sauté).
  const vocalBridgeSkips: { triggerOstSeconds: number; jumpToVocalSeconds: number }[] = [];
  if (args.vocals && args.vocals.length >= 3 && args.vocalDurationSeconds && args.vocalDurationSeconds > 0) {
    const vBeat = 60 / vocBpm;
    const vMeasure = 4 * vBeat;
    const vOffset = (args.gridOffsetMs || 0) / 1000;
    const vBar4 = 16 * vBeat; // 4 mesures vocaux = 16 temps
    const vSt = extractVocalStanzas(args.vocals, args.vocalDurationSeconds, vocBpm, args.gridOffsetMs || 0);
    for (let i = 0; i + 1 < vSt.length; i++) {
      const gap = vSt[i + 1].start - vSt[i].end;
      if (gap >= 8 * vMeasure) {
        // Début du pont en temps vocal → instant OST (lecture à vocalPlaybackRate), quantifié à 4 mesures.
        const rawTrigger = ostEntrySeconds + (vSt[i].end - vocalStartSeconds) / vocalPlaybackRate;
        const kT = Math.ceil((rawTrigger - offset) / bar4 - 1e-9);
        const triggerOstSeconds = Math.max(0, offset + Math.max(0, kT) * bar4);
        const kT2 = Math.ceil((vSt[i + 1].start - vOffset) / vBar4 - 1e-9);
        const jumpToVocalSeconds = Math.max(0, vOffset + Math.max(0, kT2) * vBar4);
        vocalBridgeSkips.push({ triggerOstSeconds, jumpToVocalSeconds });
      }
    }
  }
  // ALC-253-2 : interdiction de tout vocalBridgeSkips qui reculerait ou répéterait une phrase déjà
  // chantée (curseur de saut STRICTEMENT croissant — zéro boucle, zéro retour en arrière).
  let lastJump = vocalStartSeconds - 1e-6;
  let lastTrig = -1e-6;
  const safeSkips = vocalBridgeSkips.filter((s) => {
    if (s.triggerOstSeconds < lastTrig || s.jumpToVocalSeconds <= lastJump) return false;
    lastTrig = s.triggerOstSeconds;
    lastJump = s.jumpToVocalSeconds;
    return true;
  });
  return {
    targetBpm,
    ostPlaybackRate: 1,
    vocalPlaybackRate,
    ostEntrySeconds,
    vocalStartSeconds,
    vocalBridgeSkips: safeSkips,
    breathingWindows,
    respirationWindows,
    hybridGrooveWindows,
    bareOutroStartSeconds,
    entryDelayMeasures: kOstMeasures,
    vocalPhraseSeconds: vocalStartSeconds,
  };
}

// ── ALC-320 : chapitres musicaux lisibles & respiration instrumentale garantie ────────────────────

/** ALC-320 : nature d'un chapitre de la partition (couleur + libellé humain). */
export type ArrangementChapterKind = 'intro' | 'vocal' | 'chorus' | 'respiration' | 'outro';

/** ALC-320 : chapitre musical lisible affiché par le Rouleau de Partition. */
export interface ArrangementChapter {
  id: string;
  kind: ArrangementChapterKind;
  /** Libellé humain (« Intro », « Entrée Voix », « Refrain / Montée », « Respiration Instru », « Final »). */
  label: string;
  /** Bornes en file-time OST (secondes). */
  startSeconds: number;
  endSeconds: number;
  /** Bornes en mesures de la grille OST (`bar 1` = downbeat percussif de A). */
  bar: number;
  endBar: number;
  /** Vrai si la voix est coupée pendant tout le chapitre (respiration / intro / final instrumental). */
  instrumental: boolean;
}

/** ALC-320 : libellés des chapitres (un seul endroit à modifier). */
export const ARRANGEMENT_CHAPTER_LABELS: Record<ArrangementChapterKind, string> = {
  intro: 'Intro',
  vocal: 'Entrée Voix',
  chorus: 'Refrain / Montée',
  respiration: 'Respiration Instru',
  outro: 'Final',
};

/**
 * ALC-320 — Construit les chapitres musicaux LISIBLES d'un plan continu OST × vocal :
 * `Intro` (jusqu'à l'entrée de la voix), `Entrée Voix`, `Refrain / Montée` (jusqu'au climax),
 * `Respiration Instru` (chaque fenêtre de respiration + une fenêtre SYNTHÉTISÉE si le chant
 * tournerait plus de `VOCAL_CONTINUOUS_MAX_MEASURES` d'affilée sans respiration) et `Final`
 * (outro nue). Fonction PURE : bornes quantifiées aux mesures de la grille OST, aucune E/S.
 */
export function buildArrangementChapters(args: {
  ostBpm: number;
  gridOffsetMs?: number;
  ostFirstDownbeatSeconds?: number;
  ostEntrySeconds: number;
  vocalStartSeconds: number;
  chorusEndSeconds?: number;
  bareOutroStartSeconds?: number;
  ostDurationSeconds?: number;
  breathingWindows?: { startSeconds: number; endSeconds: number }[];
}): ArrangementChapter[] {
  const bpm = args.ostBpm > 0 ? args.ostBpm : 120;
  const measureSec = 4 * (60 / bpm);
  const fdbA = Math.max(0, Number.isFinite(args.ostFirstDownbeatSeconds) ? args.ostFirstDownbeatSeconds! : 0);
  const barOf = (t: number) => Math.max(1, Math.round((t - fdbA) / measureSec) + 1);

  const end = Number.isFinite(args.ostDurationSeconds) && (args.ostDurationSeconds || 0) > 0 ? args.ostDurationSeconds! : null;
  const entry = Math.max(fdbA, args.ostEntrySeconds);
  const chorusEnd = Number.isFinite(args.chorusEndSeconds) && (args.chorusEndSeconds || 0) > 0 ? args.chorusEndSeconds! : null;
  const outro = Number.isFinite(args.bareOutroStartSeconds) && (args.bareOutroStartSeconds || 0) > 0 ? args.bareOutroStartSeconds! : null;

  const chapters: ArrangementChapter[] = [];
  const push = (kind: ArrangementChapterKind, start: number, stop: number, instrumental: boolean, id: string) => {
    if (!Number.isFinite(start) || !Number.isFinite(stop)) return;
    const s = Math.max(0, start);
    const e = end != null ? Math.min(end, stop) : stop;
    if (e - s < measureSec * 0.5) return; // moins d'une demi-mesure : bruit de quantification
    chapters.push({
      id,
      kind,
      label: ARRANGEMENT_CHAPTER_LABELS[kind],
      startSeconds: Number(s.toFixed(3)),
      endSeconds: Number(e.toFixed(3)),
      bar: barOf(s),
      endBar: barOf(e),
      instrumental,
    });
  };

  if (entry > fdbA + measureSec * 0.5) push('intro', fdbA, entry, true, 'intro');
  const vocalEnd = outro != null ? outro : chorusEnd != null ? Math.max(chorusEnd, entry + measureSec * 8) : end != null ? end : entry + measureSec * 32;
  const chorusStart = chorusEnd != null ? Math.max(entry, chorusEnd - measureSec * 16) : entry + measureSec * 16;
  push('vocal', entry, Math.min(chorusStart, vocalEnd), false, 'vocal-entry');
  if (chorusEnd != null && vocalEnd > chorusStart) push('chorus', chorusStart, vocalEnd, false, 'chorus');
  // ALC-320 : respiration instrumentale GARANTIE — même source unique que le fondeur de gain
  // (`effectiveRespirationWindows`) : fenêtres détectées reprises telles quelles + une fenêtre
  // synthétisée si le chant tourne plus de `VOCAL_CONTINUOUS_MAX_MEASURES` sans respirer.
  const respWindows = effectiveRespirationWindows({
    ostBpm: args.ostBpm,
    ostFirstDownbeatSeconds: args.ostFirstDownbeatSeconds,
    ostEntrySeconds: args.ostEntrySeconds,
    vocalEndSeconds: vocalEnd,
    breathingWindows: args.breathingWindows,
  });
  respWindows.forEach((w, i) =>
    push('respiration', w.startSeconds, w.endSeconds, true, w.synthetic ? 'resp-synth' : `resp-${i}`)
  );
  if (outro != null) push('outro', vocalEnd, end != null ? end : vocalEnd + measureSec * 8, true, 'outro');
  // ALC-323 : ordre, unicité, micro-chapitres et chevauchements résolus en un seul endroit.
  return normalizeArrangementChapters(chapters, { measureSec, firstDownbeatSeconds: fdbA });
}

// ── ALC-242 : choix intelligent de la recette Mashup (télémétrie HTDemucs) ────────────────

/** ALC-242 : télémétrie d'une platine exploitée par `recommendMashupRecipe`. */
export interface MashupStemsMeta {
  /** Proportion de trames vocales actives (0..1) — ≥ 0.25 = chant significatif. */
  vocalActivityRatio: number;
  /** Encombrement spectral du stem `other` dans 1–3 kHz (0..1) — élevé = mediums denses. */
  midCongestionScore: number;
  /** Genre de la platine porteuse (détection OST éventuelle). */
  genre?: string | null;
  /** Clé Camelot recalibrée stems (facultatif, informatif). */
  camelotKey?: string | null;
  /** BPM recalibré drums (facultatif, informatif). */
  bpm?: number | null;
  /** Énergie percussive RMS du stem `drums` (0..1) — désigne la Platine Rythmique d'un crossover. */
  drumsRms?: number;
}

/** ALC-242 : recette Mashup recommandée + profil. */
export interface MashupRecipeRecommendation {
  mode: 'instA_vocB' | 'vocA_instB' | 'crossover';
  profile: 'standard' | 'ost-cinema';
  reason: string;
  /** Crossover OST × OST : désignation Platine Rythmique (drums+bass+other) / Platine Thème (other seul). */
  crossover?: { rhythm: 'A' | 'B'; theme: 'A' | 'B' };
}

// ── ALC-282 : plan pur GENRE-FLIP (hymnes Rock/Pop × beat Hip-Hop / Boom-Bap) ────────────────

/** Constantes de la règle métier genre-flip (mesures — grille 4 temps). */
export const GENRE_FLIP_RULE = {
  /** Entrée vocale : temps 1 de la mesure 9 (8 mesures d'intro beat seul). */
  vocalEntryBar: 9,
  /** Climax hybride : réouverture du stem `other` de la piste vocale à partir de M47. */
  climaxOpenOtherBar: 47,
  /** Début d'outro beat seul (4 à 8 mesures après le climax) : mesure 55. */
  outroStartBar: 55,
  /** Outro beat seul bornée à 8 mesures. */
  outroBarsMax: 8,
  /** Vocal Pocket : passe-haut 115 Hz sur le stem `vocals`. */
  vocalHighpassHz: 115,
  /** Vocal Pocket : creux médium −3,5 dB @ 2 000 Hz. */
  midNotchHz: 2000,
  midNotchGainDb: -3.5,
  midNotchQ: 1.2,
} as const;

export interface GenreFlipPlan {
  /** Platine Socle Rythmique (Hip-Hop/Boom-Bap : drums + bass + other). */
  grooveDeck: 'A' | 'B';
  /** Platine Voix (Rock/Pop : vocals seul sur les 2 premiers tiers). */
  vocalDeck: 'A' | 'B';
  /** Tempo maître = pulsation binaire du groove, Key Lock `preservesPitch = true`. */
  bpmMaster: number;
  /** Facteur d'octave à appliquer au vocal (0.5 | 1 | 2) pour l'aligner sur l'octave du groove. */
  vocalPlaybackRate: number;
  /** Pitch ratio du deck vocal après octave (≈ battement fin). */
  vocalPitchRatio: number;
  measureSeconds: number;
  /** Temps 1 de la mesure 9 (après 8 mesures d'intro beat seul), ancré sur le downbeat drums réel. */
  vocalEntrySeconds: number;
  /** Temps 1 de la mesure 47 — réouverture du stem `other` de la piste vocale (climax hybride). */
  climaxSeconds: number;
  /** Temps 1 de la mesure 55 — début de l'outro beat seul. */
  outroStartSeconds: number;
  /** Fin de l'outro (4 à 8 mesures), bornée à la durée du groove. */
  outroEndSeconds: number;
  vocalHighpassHz: number;
  midNotchHz: number;
  midNotchGainDb: number;
  midNotchQ: number;
}

/**
 * ALC-282 — plan pur du Genre-Flip « Hymnes Rock/Pop × Beat Hip-Hop/Boom-Bap » :
 *  1. Rôles : `grooveDeck` = socle rythmique (drums + bass + other), `vocalDeck` = voix (vocals seul) ;
 *  2. Calage : tempo maître verrouillé sur la pulsation binaire du groove (Key Lock, octave [0.75..1.35])
 *     et entrée vocale sur le **temps 1 de la M9** — après 8 mesures d'intro beat seul — ancrée sur le
 *     premier downbeat percussif réel (`firstDownbeatSeconds` de `drums.wav`) ;
 *  3. Vocal Pocket : passe-haut 115 Hz sur `vocals` + creux −3,5 dB @ 2 000 Hz (Q = 1,2) sur le
 *     `other` rythmique pendant le chant ;
 *  4. Dramaturgie : refrain 1 épuré (voix + beat seul), réouverture du `other` vocal à M47 (climax
 *     hybride), outro beat seul de 4 à 8 mesures.
 * Repli garanti : jamais `null`, jamais `NaN`, toutes les secondes bornées à la durée du groove.
 */
export function computeGenreFlipPlan(input: {
  grooveDeck: 'A' | 'B';
  vocalDeck: 'A' | 'B';
  bpmGroove: number;
  bpmVocal: number;
  grooveFirstDownbeatSeconds?: number;
  grooveDurationSeconds: number;
  vocalDurationSeconds: number;
}): GenreFlipPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmGroove = safe(input.bpmGroove, 120);
  const bpmVocalRaw = safe(input.bpmVocal, 120);
  // Octave binaire la plus proche : valeurs m ∈ {-2..2} bornées à 1:2 / 2:1.
  const m = Math.max(-2, Math.min(2, Math.round(Math.log2(bpmGroove / bpmVocalRaw))));
  const vocalPlaybackRate = Math.pow(2, m);
  const bpmVocalEff = bpmVocalRaw * vocalPlaybackRate;
  const bpmMaster = bpmGroove;
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.grooveFirstDownbeatSeconds)
    ? Math.max(0, input.grooveFirstDownbeatSeconds ?? 0)
    : 0;
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const grooveDur = Math.max(0, input.grooveDurationSeconds || 0);
  const clampT = (t: number) => (grooveDur > 0 ? Math.min(grooveDur, Math.max(0, t)) : Math.max(0, t));
  const vocalEntrySeconds = clampT(barStart(GENRE_FLIP_RULE.vocalEntryBar));
  const climaxSeconds = clampT(barStart(GENRE_FLIP_RULE.climaxOpenOtherBar));
  const outroStartSeconds = clampT(barStart(GENRE_FLIP_RULE.outroStartBar));
  const outroEndSeconds = clampT(outroStartSeconds + GENRE_FLIP_RULE.outroBarsMax * measureSeconds);
  return {
    grooveDeck: input.grooveDeck,
    vocalDeck: input.vocalDeck,
    bpmMaster,
    vocalPlaybackRate,
    vocalPitchRatio: bpmGroove / (bpmVocalEff > 0 ? bpmVocalEff : 1),
    measureSeconds,
    vocalEntrySeconds,
    climaxSeconds,
    outroStartSeconds,
    outroEndSeconds,
    vocalHighpassHz: GENRE_FLIP_RULE.vocalHighpassHz,
    midNotchHz: GENRE_FLIP_RULE.midNotchHz,
    midNotchGainDb: GENRE_FLIP_RULE.midNotchGainDb,
    midNotchQ: GENRE_FLIP_RULE.midNotchQ,
  };
}

// ── ALC-393 : Genre-Flip mid-tempo × Pont caméo vocal (100–115 BPM) ─────────────────────────

/**
 * Constantes de la règle métier « GENRE-FLIP MID-TEMPO × PONT CAMÉO VOCAL » :
 *  - fenêtre de tempo 100–115 BPM, écart entre platines ≤ 4 % (Key Lock, `preservesPitch = true`) ;
 *  - compatibilité tonale : même clé Camelot (0 pas sur la roue) ou relative (A ↔ B) ;
 *  - dramaturgie (grille 4 temps, blocs de mesure) : intro 8 · 2 × (couplet 16 + refrain 8) ·
 *    transition 8 · pont caméo 16 (voix A) · double refrain climax 16 (voix B) · outro 8–10 ;
 *  - Vocal Pocket : passe-haut 115 Hz sur `vocals` + ducking −3,5 dB @ 1 850 Hz (Q = 1,2)
 *    sur `other` de la Platine A pendant les refrains denses en cordes/cuivres.
 */
export const VOCAL_CAMEO_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 100,
  bpmMax: 115,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Intro instrumentale : M1–M8 (socle A seul). */
  introBars: 8,
  /** Couplet (B.vocals) et refrain (B.vocals + ducking de A.other). */
  verseBars: 16,
  chorusBars: 8,
  /** Nombre de cycles couplet/refrain avant la transition : M9–M56. */
  cycles: 2,
  /** Transition M57–M64 : demi-couplet encore chanté par B.vocals, coupé net au pont. */
  transitionBars: 8,
  /** Pont caméo M65–M80 : A.vocals seule, zéro chevauchement avec B.vocals. */
  bridgeBars: 16,
  /** Double refrain climax M81–M96 : B.vocals revient. */
  climaxBars: 16,
  /** Outro instrumentale : 8 à 10 mesures. */
  outroBarsMin: 8,
  outroBarsMax: 10,
  /** Pont caméo : passe-haut sur le socle A (`filterA` de la partition de référence), rampe 2 temps. */
  bridgeBedHpfHz: 260,
  bridgeBedHpfRampBeats: 2,
  /** Climax : remise à plat du filtre du socle B (repère `none`). */
  climaxBedResetRampBeats: 1,
  /** Vocal Pocket : passe-haut sur `vocals`. */
  vocalHighpassHz: 115,
  /** Vocal Pocket : ducking médium de `A.other` pendant les refrains denses. */
  duckFreqHz: 1850,
  duckGainDb: -3.5,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « pont caméo vocal ». */
export interface VocalCameoCompatibility {
  /** Règle applicable : clé identique/relative ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (ex. 8A ↔ 8A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 8A ↔ 8B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente/illisible). */
  camelotRing: number | null;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle rythmique) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

const CAMELOT_CODE_RE = /^\s*(\d{1,2})\s*([AB])\s*$/i;

/** Clé Camelot STRICTE : `parseCamelot` retombe silencieusement sur 1B — ici `null` si illisible. */
function strictCamelotKey(code: string | null | undefined): string | null {
  if (typeof code !== 'string') return null;
  const m = code.match(CAMELOT_CODE_RE);
  if (!m) return null;
  const num = parseInt(m[1], 10);
  if (!Number.isFinite(num) || num < 1 || num > 12) return null;
  return `${num}${m[2].toUpperCase()}`;
}

/**
 * ALC-393 — verdict de compatibilité de la règle Genre-Flip mid-tempo × Pont caméo vocal :
 * même clé Camelot (0 pas) ou relative (A ↔ B), tempo des deux platines dans 100–115 BPM et
 * écart ≤ 4 % autour du tempo maître (Platine A, socle). Décision PURE, aucune dépendance audio.
 */
export function evaluateVocalCameoCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): VocalCameoCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const tonalOk = sameKey || relative;
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= VOCAL_CAMEO_RULE.bpmMin && v <= VOCAL_CAMEO_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= VOCAL_CAMEO_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = sameKey
    ? `même clé ${keyA}`
    : relative
      ? `clé relative ${keyA} ↔ ${keyB}`
      : keyA && keyB
        ? `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`
        : 'clé inconnue';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${VOCAL_CAMEO_RULE.bpmMin}–${VOCAL_CAMEO_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `PONT CAMÉO VOCAL — ${keyTxt}, ${tempoTxt} : règle applicable (Platine A socle, Platine B voix, pont par A.vocals).`
    : `PONT CAMÉO VOCAL — ${keyTxt}, ${tempoTxt} : règle non applicable.`;
  return { eligible, sameKey, relative, camelotRing: rel ? rel.ring : null, tempoDeltaPct, bpmMaster: bpmA, reason };
}

/** Chapitre de la dramaturgie « pont caméo vocal ». */
export type VocalCameoSectionKey =
  | 'intro'
  | 'verse'
  | 'chorus'
  | 'transition'
  | 'bridge'
  | 'climax'
  | 'outro';

/** Une section mesurée du plan caméo (voix unique ou instrumentale, jamais deux voix). */
export interface VocalCameoSection {
  key: VocalCameoSectionKey;
  /** Libellé lisible (« Couplet 1 (voix B) », « Pont caméo (voix A) »…). */
  label: string;
  /** Cycle couplet/refrain (1 ou 2), `null` hors cycles. */
  cycle: number | null;
  /** Première mesure de la section (1 = temps 1 de la première mesure du socle). */
  startBar: number;
  /** Dernière mesure INCLUSE de la section. */
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Platine qui chante : 'B' (couplets/refrains), 'A' (pont caméo) ou 'none'. */
  vocals: 'A' | 'B' | 'none';
  /** Ducking Vocal Pocket actif sur `A.other` (refrains denses en cordes/cuivres). */
  duckOther: boolean;
}

export interface VocalCameoPlan {
  /** Socle rythmique et harmonique complet (drums + bass + other). */
  bedDeck: 'A';
  /** Voix principale (vocals seul) sur les couplets/refrains. */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  /** Ratio de pitch résiduel de la platine vocale (≈ 1). */
  vocalPitchRatio: number;
  sections: VocalCameoSection[];
  /** Temps 1 de M9 — entrée de B.vocals (fin de l'intro instrumentale). */
  vocalEntrySeconds: number;
  /** Temps 1 de M57 — transition instrumentale. */
  transitionSeconds: number;
  /** Temps 1 de M65 — pont caméo : B.vocals coupée, A.vocals entre (zéro chevauchement). */
  bridgeSeconds: number;
  /** Temps 1 de M81 — retour de B.vocals sur le double refrain climax. */
  climaxResumeSeconds: number;
  /** Temps 1 de M97 — outro instrumentale. */
  outroStartSeconds: number;
  /** Fin de l'outro (8 à 10 mesures), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (refrains denses). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  /** Filtre du socle A pendant le pont caméo (passe-haut de la partition de référence). */
  bridgeBedFilter: { type: 'hpf'; freqHz: number; rampBeats: number };
  /** Remise à plat du filtre du socle A au climax. */
  climaxBedFilter: { type: 'none'; freqHz: number; rampBeats: number };
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-393 — plan pur du Genre-Flip mid-tempo × Pont caméo vocal :
 *  - Platine A = socle complet (drums + bass + other) sur toute la timeline, Platine B = voix
 *    principale exclusive sur les couplets/refrains ;
 *  - dramaturgie : intro instrumentale 8 mesures (M1–M8), deux cycles Couplet 16 / Refrain 8 avec
 *    B.vocals (M9–M56), transition (demi-couplet B) de 8 mesures (M57–M64), **pont caméo de 16 mesures
 *    (M65–M80) assuré par A.vocals seule** — B.vocals totalement coupée, zéro chevauchement —,
 *    double refrain climax de 16 mesures avec B.vocals (M81–M96), outro instrumentale 8–10 mesures ;
 *  - Vocal Pocket : HP 115 Hz sur `vocals`, ducking −3,5 dB @ 1 850 Hz (Q = 1,2) sur `A.other`
 *    pendant les refrains denses (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeVocalCameoPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): VocalCameoPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 110);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const spec: {
    key: VocalCameoSectionKey;
    label: string;
    cycle: number | null;
    bars: number;
    vocals: 'A' | 'B' | 'none';
    duckOther: boolean;
  }[] = [
    { key: 'intro', label: 'Intro instrumentale (socle A)', cycle: null, bars: VOCAL_CAMEO_RULE.introBars, vocals: 'none', duckOther: false },
  ];
  for (let c = 1; c <= VOCAL_CAMEO_RULE.cycles; c++) {
    spec.push({ key: 'verse', label: `Couplet ${c} (voix B)`, cycle: c, bars: VOCAL_CAMEO_RULE.verseBars, vocals: 'B', duckOther: false });
    spec.push({ key: 'chorus', label: `Refrain ${c} (voix B)`, cycle: c, bars: VOCAL_CAMEO_RULE.chorusBars, vocals: 'B', duckOther: true });
  }
  // Transition M57–M64 : la voix B tient encore un demi-couplet, puis se tait au pont (M65).
  spec.push({ key: 'transition', label: 'Transition — demi-couplet voix B', cycle: null, bars: VOCAL_CAMEO_RULE.transitionBars, vocals: 'B', duckOther: false });
  spec.push({ key: 'bridge', label: 'Pont caméo (voix A)', cycle: null, bars: VOCAL_CAMEO_RULE.bridgeBars, vocals: 'A', duckOther: false });
  spec.push({ key: 'climax', label: 'Double refrain climax (voix B)', cycle: null, bars: VOCAL_CAMEO_RULE.climaxBars, vocals: 'B', duckOther: true });
  spec.push({ key: 'outro', label: 'Outro instrumentale', cycle: null, bars: VOCAL_CAMEO_RULE.outroBarsMax, vocals: 'none', duckOther: false });

  const sections: VocalCameoSection[] = [];
  let bar = 1;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    sections.push({
      key: item.key,
      label: item.label,
      cycle: item.cycle,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      vocals: item.vocals,
      duckOther: item.duckOther,
    });
    bar = endBar + 1;
  }

  const first = (key: VocalCameoSectionKey) => sections.find((s) => s.key === key)!;
  const outro = sections[sections.length - 1];
  const vocalEntrySeconds = first('verse').startSeconds;
  const transitionSeconds = first('transition').startSeconds;
  const bridgeSeconds = first('bridge').startSeconds;
  const climaxResumeSeconds = first('climax').startSeconds;
  const outroStartSeconds = first('outro').startSeconds;
  const outroEndSeconds = outro.endSeconds;
  const duckWindows = sections
    .filter((s) => s.duckOther)
    .map((s) => ({ startSeconds: s.startSeconds, endSeconds: s.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    vocalPitchRatio: 1,
    sections,
    vocalEntrySeconds,
    transitionSeconds,
    bridgeSeconds,
    climaxResumeSeconds,
    outroStartSeconds,
    outroEndSeconds,
    duckWindows,
    bridgeBedFilter: {
      type: 'hpf',
      freqHz: VOCAL_CAMEO_RULE.bridgeBedHpfHz,
      rampBeats: VOCAL_CAMEO_RULE.bridgeBedHpfRampBeats,
    },
    climaxBedFilter: { type: 'none', freqHz: 16000, rampBeats: VOCAL_CAMEO_RULE.climaxBedResetRampBeats },
    vocalHighpassHz: VOCAL_CAMEO_RULE.vocalHighpassHz,
    duckFreqHz: VOCAL_CAMEO_RULE.duckFreqHz,
    duckGainDb: VOCAL_CAMEO_RULE.duckGainDb,
    duckQ: VOCAL_CAMEO_RULE.duckQ,
  };
}


// ── ALC-394 : Ambient-to-Drop & breaks instrumentaux sombres (98–108 BPM) ───────────────────

/**
 * Constantes de la règle métier « AMBIENT-TO-DROP & BREAKS INSTRUMENTAUX SOMBRES » :
 *  - fenêtre de tempo 98–108 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie mineure stricte** : même clé (0 pas sur la roue) ou relative (A ↔ B) ET socle en
 *    mode MINEUR (`*A` en Camelot) ;
 *  - dramaturgie : prologue filtré 8 mes sans batterie (M1–M8, LPF 1 200 Hz / 16 temps), drop
 *    simultané beat + voix à M9, couplets 12 mes séparés d'interludes de 8 mes (basse + batterie),
 *    grand break instrumental de 16 mes au milieu (M41–M56), outro filtrée de 16 mes maximum
 *    (jamais > 24, LPF 900 Hz / 32 temps) ;
 *  - Vocal Pocket & Espace : passe-haut 120 Hz sur `B.vocals` + creux −4,0 dB @ 2 100 Hz (Q = 1,3)
 *    sur `A.other` pendant les couplets.
 */
export const AMBIENT_DROP_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 98,
  bpmMax: 108,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`) : « harmonie mineure stricte ». */
  requireBedMinor: true,
  /** Prologue d'ambiance filtrée, sans batterie : M1–M8. */
  prologueBars: 8,
  /** Couplet chanté par B (12 mesures dans la partition de référence). */
  verseBars: 12,
  /** Interlude instrumental basse + batterie (8 mesures). */
  interludeBars: 8,
  /** Grand break instrumental de mi-parcours : M41–M56. */
  breakBars: 16,
  /** Outro instrumentale filtrée : 16 mesures (plafond dur 24). */
  outroBars: 16,
  outroBarsMax: 24,
  /** Prologue : LPF progressif sur le socle. */
  prologueLpfHz: 1200,
  prologueLpfRampBeats: 16,
  /** Outro : LPF progressif resserré — la rampe est bornée à 16 temps par le contrat de partition
   *  (`filterA.rampBeats` ∈ 0,25..16 : parseur TS `Math.min(16, …)` et validateur Rust). */
  outroLpfHz: 900,
  outroLpfRampBeats: 16,
  /** Vocal Pocket & Espace : passe-haut sur les voix. */
  vocalHighpassHz: 120,
  /** Vocal Pocket & Espace : creux médium sur `A.other` pendant les couplets. */
  duckFreqHz: 2100,
  duckGainDb: -4.0,
  duckQ: 1.3,
} as const;

/** Compatibilité de deux platines pour la règle « ambient-to-drop ». */
export interface AmbientDropCompatibility {
  /** Règle applicable : harmonie mineure stricte ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (8A ↔ 8A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 8A ↔ 8B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-394 — verdict de compatibilité de la règle Ambient-to-Drop : **harmonie mineure stricte**
 * (même clé 0 pas ou relative A ↔ B, socle en mode mineur `*A`) et tempo des deux platines dans
 * 98–108 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A). Décision PURE.
 */
export function evaluateAmbientDropCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): AmbientDropCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  const tonalOk = (sameKey || relative) && (!AMBIENT_DROP_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= AMBIENT_DROP_RULE.bpmMin && v <= AMBIENT_DROP_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= AMBIENT_DROP_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = AMBIENT_DROP_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${AMBIENT_DROP_RULE.bpmMin}–${AMBIENT_DROP_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `AMBIENT-TO-DROP — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (Platine A socle filtré, Platine B voix, breaks instrumentaux).`
    : `AMBIENT-TO-DROP — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « ambient-to-drop ». */
export type AmbientDropSectionKey = 'prologue' | 'verse' | 'interlude' | 'break' | 'outro';

/** Stems du socle A audibles dans une section (`drums` + `bass` + `other` par défaut). */
export type AmbientDropBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface AmbientDropFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan ambient-to-drop. */
export interface AmbientDropSection {
  key: AmbientDropSectionKey;
  /** Libellé lisible (« Prologue ambient filtré », « Grand break instrumental »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: AmbientDropBedStem[];
  /** Platine qui chante : 'B' (couplets) ou 'none' (prologue, interludes, break, outro). */
  vocals: 'B' | 'none';
  /** Ducking Vocal Pocket & Espace actif sur `A.other` (couplets). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: AmbientDropFilter;
}

export interface AmbientDropPlan {
  /** Socle Electro-Rock / Synthwave atmosphérique (drums + bass + other). */
  bedDeck: 'A';
  /** Voix éthérée / Dream-Pop / Indie (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: AmbientDropSection[];
  /** Temps 1 de M9 — drop simultané : batterie + basse + `other` et entrée de `B.vocals`. */
  dropSeconds: number;
  /** Temps 1 de M41 — grand break instrumental de 16 mesures. */
  breakSeconds: number;
  /** Temps 1 de M89 — outro instrumentale filtrée. */
  outroStartSeconds: number;
  /** Fin de l'outro (16 mesures, plafond dur 24), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (couplets). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-394 — plan pur du « Ambient-to-Drop & breaks instrumentaux sombres » :
 *  - Platine A = socle Electro-Rock / Synthwave atmosphérique (drums + bass + other, voix jamais
 *    ouverte), Platine B = voix seule (vocals) ;
 *  - dramaturgie : prologue d'ambiance filtrée de 8 mesures sans batterie (M1–M8, LPF 1 200 Hz /
 *    16 temps sur `A.other` seul), **drop simultané** beat + voix à **M9**, couplets de 12 mesures
 *    séparés d'**interludes instrumentaux de 8 mesures** (basse + batterie), **grand break
 *    instrumental de 16 mesures** (M41–M56) où `A.other` s'ouvre à pleine puissance sans texte,
 *    outro instrumentale filtrée de 16 mesures maximum (jamais > 24, LPF 900 Hz / 32 temps) ;
 *  - Vocal Pocket & Espace : HP 120 Hz sur `B.vocals`, creux −4,0 dB @ 2 100 Hz (Q = 1,3) sur
 *    `A.other` pendant les couplets (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeAmbientDropPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): AmbientDropPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 104);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: AmbientDropBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: AmbientDropSectionKey;
    label: string;
    bars: number;
    bed: AmbientDropBedStem[];
    vocals: 'B' | 'none';
    duckOther: boolean;
    filterA?: AmbientDropFilter;
  }[] = [
    {
      key: 'prologue',
      label: 'Prologue ambient filtré (socle seul, sans batterie)',
      bars: AMBIENT_DROP_RULE.prologueBars,
      bed: ['other'],
      vocals: 'none',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: AMBIENT_DROP_RULE.prologueLpfHz,
        rampBeats: AMBIENT_DROP_RULE.prologueLpfRampBeats,
      },
    },
    { key: 'verse', label: 'Couplet 1 — drop simultané, voix B', bars: AMBIENT_DROP_RULE.verseBars, bed: FULL_BED, vocals: 'B', duckOther: true, filterA: { type: 'none', freqHz: 16000, rampBeats: 2 } },
    { key: 'interlude', label: 'Interlude groove basse + batterie', bars: AMBIENT_DROP_RULE.interludeBars, bed: ['drums', 'bass'], vocals: 'none', duckOther: false },
    { key: 'verse', label: 'Couplet 2 — voix B sur tapis aéré', bars: AMBIENT_DROP_RULE.verseBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'break', label: 'Grand break instrumental (pleine puissance, sans texte)', bars: AMBIENT_DROP_RULE.breakBars, bed: FULL_BED, vocals: 'none', duckOther: false },
    { key: 'verse', label: 'Couplet 3 — retour intimiste, voix B', bars: AMBIENT_DROP_RULE.verseBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'interlude', label: 'Respiration rythmique', bars: AMBIENT_DROP_RULE.interludeBars, bed: ['drums', 'bass'], vocals: 'none', duckOther: false },
    { key: 'verse', label: 'Couplet final — apesanteur, voix B', bars: AMBIENT_DROP_RULE.verseBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    {
      key: 'outro',
      label: 'Outro dub progressive resserrée',
      bars: AMBIENT_DROP_RULE.outroBars,
      bed: FULL_BED,
      vocals: 'none',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: AMBIENT_DROP_RULE.outroLpfHz,
        rampBeats: AMBIENT_DROP_RULE.outroLpfRampBeats,
      },
    },
  ];

  const sections: AmbientDropSection[] = [];
  let bar = 1;
  let verseIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    const index = item.key === 'verse' ? ++verseIndex : 0;
    sections.push({
      key: item.key,
      label: item.key === 'verse' ? `Couplet ${index} — voix B` : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      vocals: item.vocals,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstVerse = sections.find((x) => x.key === 'verse')!;
  const breakSection = sections.find((x) => x.key === 'break')!;
  const outro = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    dropSeconds: firstVerse.startSeconds,
    breakSeconds: breakSection.startSeconds,
    outroStartSeconds: outro.startSeconds,
    outroEndSeconds: outro.endSeconds,
    duckWindows,
    vocalHighpassHz: AMBIENT_DROP_RULE.vocalHighpassHz,
    duckFreqHz: AMBIENT_DROP_RULE.duckFreqHz,
    duckGainDb: AMBIENT_DROP_RULE.duckGainDb,
    duckQ: AMBIENT_DROP_RULE.duckQ,
  };
}

// ── ALC-395 : Jazz-Funk cuivré × Pop-Rock 80s (100–108 BPM, mode majeur) ────────────────────

/**
 * Constantes de la règle métier « JAZZ-FUNK CUIVRÉ × POP-ROCK 80s » :
 *  - fenêtre de tempo 100–108 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie MAJEURE stricte** : même clé (0 pas sur la roue) ou relative (A ↔ B) ET socle en
 *    mode MAJEUR (`*B` en Camelot) ;
 *  - dramaturgie « Sparse Verse & Brass Breaks » : intro de groove progressif 8 mes (batterie +
 *    basse M1–M4, puis `other` M5–M8), deux cycles Couplet/Refrain de 16 mes (M9–M24, M33–M48)
 *    entrecoupés d'interludes cuivres/flûte purs de 8 mes sans voix (M25–M32, M49–M56), Couplet 3 +
 *    double refrain climax de 24 mes (M57–M80), outro jam cuivrée de 16 mes maximum (M81–M96) ;
 *  - Vocal Pocket Cuivres : passe-haut 120 Hz sur `B.vocals` + creux −3,5 dB @ 2 200 Hz (Q = 1,3)
 *    sur `A.other` pendant les couplets (dompter l'éclat des cuivres, laisser respirer les chœurs).
 */
export const JAZZFUNK_BRASS_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 100,
  bpmMax: 108,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MAJEUR (`*B`) : « mode majeur » privilégié. */
  requireBedMajor: true,
  /** Intro de groove progressif : M1–M8 (batterie + basse, puis `other` à M5). */
  introBars: 8,
  /** Demi-intro percussive (batterie + basse seules). */
  introPercussiveBars: 4,
  /** Cycle Couplet/Refrain chanté. */
  cycleBars: 16,
  /** Interlude cuivres/flûte pur, sans voix. */
  interludeBars: 8,
  /** Couplet 3 + double refrain climax. */
  climaxBars: 24,
  /** Outro jam cuivrée : 16 mesures maximum. */
  outroBars: 16,
  /** Outro : LPF sur le socle (rampe bornée au contrat de partition, ≤ 16 temps). */
  outroLpfHz: 1400,
  outroLpfRampBeats: 16,
  /** Vocal Pocket Cuivres : passe-haut sur les voix. */
  vocalHighpassHz: 120,
  /** Vocal Pocket Cuivres : creux médium sur `A.other` pendant les couplets. */
  duckFreqHz: 2200,
  duckGainDb: -3.5,
  duckQ: 1.3,
} as const;

/** Compatibilité de deux platines pour la règle « jazz-funk cuivré ». */
export interface JazzfunkBrassCompatibility {
  /** Règle applicable : harmonie majeure stricte ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (1B ↔ 1B). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 1B ↔ 1A). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode majeur ? */
  bedMajor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-395 — verdict de compatibilité de la règle Jazz-Funk cuivré × Pop-Rock 80s :
 * **harmonie majeure stricte** (même clé 0 pas ou relative A ↔ B, socle en mode majeur `*B`) et
 * tempo des deux platines dans 100–108 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A).
 * Décision PURE.
 */
export function evaluateJazzfunkBrassCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): JazzfunkBrassCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMajor = !!keyA && keyA.endsWith('B');
  const tonalOk = (sameKey || relative) && (!JAZZFUNK_BRASS_RULE.requireBedMajor || bedMajor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= JAZZFUNK_BRASS_RULE.bpmMin && v <= JAZZFUNK_BRASS_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= JAZZFUNK_BRASS_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = JAZZFUNK_BRASS_RULE.requireBedMajor
    ? bedMajor
      ? 'socle majeur'
      : 'socle NON majeur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${JAZZFUNK_BRASS_RULE.bpmMin}–${JAZZFUNK_BRASS_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `JAZZ-FUNK CUIVRÉ — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (Platine A socle jazz-funk, Platine B voix, breaks cuivres).`
    : `JAZZ-FUNK CUIVRÉ — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMajor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Stems du socle A (Jazz-Funk organique) audibles dans une section. */
export type JazzfunkBrassBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface JazzfunkBrassFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan jazz-funk cuivré. */
export interface JazzfunkBrassSection {
  key: 'intro-percussive' | 'intro-groove' | 'cycle' | 'interlude' | 'climax' | 'outro';
  /** Libellé lisible (« Intro percussive & basse funk », « Break saxophone & fanfare »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: JazzfunkBrassBedStem[];
  /** Platine qui chante : 'B' (cycles, climax) ou 'none' (intro, interludes, outro). */
  vocals: 'B' | 'none';
  /** Ducking Vocal Pocket Cuivres actif sur `A.other` (couplets/refrains chantés). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: JazzfunkBrassFilter;
}

export interface JazzfunkBrassPlan {
  /** Socle Jazz-Funk / Acid-Jazz organique (drums + bass + other). */
  bedDeck: 'A';
  /** Voix Pop-Rock rythmée et chorale (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: JazzfunkBrassSection[];
  /** Temps 1 de M9 — entrée de `B.vocals` (fin de l'intro de groove progressif). */
  vocalEntrySeconds: number;
  /** Temps 1 de M57 — Couplet 3 + double refrain climax. */
  climaxSeconds: number;
  /** Temps 1 de M81 — outro jam cuivrée filtrée. */
  outroStartSeconds: number;
  /** Fin de l'outro (16 mesures), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (sections chantées). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-395 — plan pur du « Jazz-Funk cuivré × Pop-Rock 80s » :
 *  - Platine A = socle Jazz-Funk / Acid-Jazz organique (drums + bass + other, `vocals` jamais
 *    ouverte), Platine B = voix Pop-Rock seule ;
 *  - dramaturgie : intro de groove progressif de 8 mesures (batterie + basse M1–M4, `other` à M5),
 *    deux cycles Couplet/Refrain de 16 mesures (M9–M24, M33–M48) entrecoupés d'**interludes
 *    cuivres/flûte purs de 8 mesures sans voix** (M25–M32, M49–M56), **Couplet 3 + double refrain
 *    climax de 24 mesures** (M57–M80), **outro jam cuivrée de 16 mesures** (M81–M96, LPF 1 400 Hz /
 *    16 temps) ;
 *  - Vocal Pocket Cuivres : HP 120 Hz sur `B.vocals`, creux −3,5 dB @ 2 200 Hz (Q = 1,3) sur
 *    `A.other` pendant les couplets (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeJazzfunkBrassPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): JazzfunkBrassPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 104);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: JazzfunkBrassBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: JazzfunkBrassSection['key'];
    label: string;
    bars: number;
    bed: JazzfunkBrassBedStem[];
    vocals: 'B' | 'none';
    duckOther: boolean;
    filterA?: JazzfunkBrassFilter;
  }[] = [
    {
      key: 'intro-percussive',
      label: 'Intro percussive & basse funk',
      bars: JAZZFUNK_BRASS_RULE.introPercussiveBars,
      bed: ['drums', 'bass'],
      vocals: 'none',
      duckOther: false,
    },
    {
      key: 'intro-groove',
      label: 'Entrée Rhodes & cuivres',
      bars: JAZZFUNK_BRASS_RULE.introBars - JAZZFUNK_BRASS_RULE.introPercussiveBars,
      bed: FULL_BED,
      vocals: 'none',
      duckOther: false,
    },
    { key: 'cycle', label: 'Couplet 1 & refrain 1 — voix B sur groove épuré', bars: JAZZFUNK_BRASS_RULE.cycleBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'interlude', label: 'Interlude flûte & cuivres sans voix', bars: JAZZFUNK_BRASS_RULE.interludeBars, bed: FULL_BED, vocals: 'none', duckOther: false },
    { key: 'cycle', label: 'Couplet 2 & refrain 2 — voix B & chœurs', bars: JAZZFUNK_BRASS_RULE.cycleBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'interlude', label: 'Break saxophone & fanfare cuivres', bars: JAZZFUNK_BRASS_RULE.interludeBars, bed: FULL_BED, vocals: 'none', duckOther: false },
    { key: 'climax', label: 'Couplet 3 & double refrain climax cuivré', bars: JAZZFUNK_BRASS_RULE.climaxBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    {
      key: 'outro',
      label: 'Outro jam cuivres resserrée',
      bars: JAZZFUNK_BRASS_RULE.outroBars,
      bed: FULL_BED,
      vocals: 'none',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: JAZZFUNK_BRASS_RULE.outroLpfHz,
        rampBeats: JAZZFUNK_BRASS_RULE.outroLpfRampBeats,
      },
    },
  ];

  const sections: JazzfunkBrassSection[] = [];
  let bar = 1;
  let cycleIndex = 0;
  let interludeIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    let index = 0;
    if (item.key === 'cycle') index = ++cycleIndex;
    else if (item.key === 'interlude') index = ++interludeIndex;
    sections.push({
      key: item.key,
      label:
        item.key === 'cycle'
          ? `Cycle ${index} — couplet/refrain, voix B (${item.bars} mes)`
          : item.key === 'interlude'
            ? `Interlude ${index} — ${item.label}`
            : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      vocals: item.vocals,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstCycle = sections.find((x) => x.key === 'cycle')!;
  const climax = sections.find((x) => x.key === 'climax')!;
  const outro = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    vocalEntrySeconds: firstCycle.startSeconds,
    climaxSeconds: climax.startSeconds,
    outroStartSeconds: outro.startSeconds,
    outroEndSeconds: outro.endSeconds,
    duckWindows,
    vocalHighpassHz: JAZZFUNK_BRASS_RULE.vocalHighpassHz,
    duckFreqHz: JAZZFUNK_BRASS_RULE.duckFreqHz,
    duckGainDb: JAZZFUNK_BRASS_RULE.duckGainDb,
    duckQ: JAZZFUNK_BRASS_RULE.duckQ,
  };
}

// ── ALC-396 : Post-Punk motorik × voix House / Pop mélancolique (126–134 BPM) ───────────────

/**
 * Constantes de la règle métier « POST-PUNK MOTORIK × VOIX HOUSE / POP MÉLANCOLIQUE » :
 *  - fenêtre de tempo 126–134 BPM, écart entre platines ≤ **5 %** (Key Lock `preservesPitch = true`) ;
 *  - **harmonie MINEURE stricte** : même clé (0 pas sur la roue) ou relative (A ↔ B) ET socle en
 *    mode MINEUR (`*A` en Camelot) ;
 *  - dramaturgie « Continuous Motorik & Bass Strip-Down » : prologue nappe/guitare filtrée 8 mes
 *    (`A.other` seul, LPF 1 400 Hz / 16 temps), mise en place rythmique 8 mes (M9–M16), couplets et
 *    refrains en continu **sans jamais couper la batterie** (M17–M96), puis outro par soustraction
 *    de 16 mesures : riff instrumental plein 8 mes (M97–M104) puis **basse seule** 8 mes (M105–M112) ;
 *  - Vocal Pocket : passe-haut 120 Hz sur `B.vocals` + creux léger −3,0 dB @ 2 000 Hz (Q = 1,2) sur
 *    `A.other` **pendant tout le chant** (garder le mordant de la guitare sans couvrir la voix).
 */
export const POSTPUNK_MOTORIK_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 126,
  bpmMax: 134,
  /** Écart de tempo maximal toléré entre les deux platines (%) — 5 % pour cette règle. */
  tempoTolerancePct: 5,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`). */
  requireBedMinor: true,
  /** Prologue nappe/guitare filtrée, sans batterie : M1–M8. */
  prologueBars: 8,
  /** Mise en place rythmique (batterie + basse + other), filtre rendu à plat : M9–M16. */
  installationBars: 8,
  /** Couplet & refrain continus (la batterie ne s'arrête jamais). */
  verseBars: 24,
  /** Troisième cycle, plus long : couplet 3, refrain 3 et climax vocal. */
  climaxBars: 32,
  /** Outro par soustraction — partie 1 : riff instrumental plein sans voix. */
  outroGuitarBars: 8,
  /** Outro par soustraction — partie 2 : ligne de basse seule. */
  outroBassBars: 8,
  /** Prologue : LPF progressif sur la nappe/guitare. */
  prologueLpfHz: 1400,
  prologueLpfRampBeats: 16,
  /** Vocal Pocket : passe-haut sur les voix. */
  vocalHighpassHz: 120,
  /** Vocal Pocket : creux léger sur `A.other` pendant tout le chant. */
  duckFreqHz: 2000,
  duckGainDb: -3.0,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « post-punk motorik ». */
export interface PostpunkMotorikCompatibility {
  /** Règle applicable : harmonie mineure stricte ET tempo dans la fenêtre avec écart ≤ 5 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (8A ↔ 8A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 8A ↔ 8B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-396 — verdict de compatibilité de la règle Post-Punk motorik × voix House / Pop mélancolique :
 * **harmonie mineure stricte** (même clé 0 pas ou relative A ↔ B, socle en mode mineur `*A`) et tempo
 * des deux platines dans 126–134 BPM avec un écart ≤ **5 %** autour du tempo maître (Platine A).
 * Décision PURE.
 */
export function evaluatePostpunkMotorikCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): PostpunkMotorikCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  const tonalOk = (sameKey || relative) && (!POSTPUNK_MOTORIK_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) =>
    v >= POSTPUNK_MOTORIK_RULE.bpmMin && v <= POSTPUNK_MOTORIK_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= POSTPUNK_MOTORIK_RULE.tempoTolerancePct + 1e-9; // borne 5 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = POSTPUNK_MOTORIK_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${POSTPUNK_MOTORIK_RULE.bpmMin}–${POSTPUNK_MOTORIK_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `POST-PUNK MOTORIK — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (Platine A socle coldwave, Platine B voix continue, outro par soustraction).`
    : `POST-PUNK MOTORIK — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « post-punk motorik ». */
export type PostpunkMotorikSectionKey =
  | 'prologue'
  | 'installation'
  | 'verse'
  | 'climax'
  | 'outro-guitar'
  | 'outro-bass';

/** Stems du socle A (Post-Punk / Coldwave) audibles dans une section. */
export type PostpunkMotorikBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface PostpunkMotorikFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan post-punk motorik. */
export interface PostpunkMotorikSection {
  key: PostpunkMotorikSectionKey;
  /** Libellé lisible (« Prologue drone & guitare coldwave », « Outro — strip-down basse seule »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: PostpunkMotorikBedStem[];
  /** Platine qui chante : 'B' (cycles continus) ou 'none' (prologue, installation, outro). */
  vocals: 'B' | 'none';
  /** Ducking Vocal Pocket actif sur `A.other` — **tout le chant** pour cette règle. */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: PostpunkMotorikFilter;
}

export interface PostpunkMotorikPlan {
  /** Socle Post-Punk / Coldwave hypnotique (drums + bass + other). */
  bedDeck: 'A';
  /** Voix House / Indie-Pop mélancolique continue (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 5 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: PostpunkMotorikSection[];
  /** Temps 1 de M17 — entrée de `B.vocals` (fin de la mise en place rythmique). */
  vocalEntrySeconds: number;
  /** Temps 1 de M97 — outro partie 1 (riff instrumental plein, sans voix). */
  outroGuitarSeconds: number;
  /** Temps 1 de M105 — outro partie 2 (basse seule). */
  outroBassSeconds: number;
  /** Fin de l'outro (8 mesures de basse seule), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (tout le chant : cycles + climax). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-396 — plan pur du « Post-Punk motorik × voix House / Pop mélancolique » :
 *  - Platine A = socle Post-Punk / Coldwave hypnotique (drums + bass + other, `vocals` jamais
 *    ouverte), Platine B = voix continue (vocals) ;
 *  - dramaturgie : prologue nappe/guitare filtrée de 8 mesures (`A.other` seul, LPF 1 400 Hz /
 *    16 temps), mise en place rythmique de 8 mesures (M9–M16), couplets et refrains **en continu
 *    sans jamais couper la batterie** (M17–M96 : 24 + 24 + 32 mesures), outro par soustraction de
 *    16 mesures (riff plein M97–M104 puis **basse seule** M105–M112) ;
 *  - Vocal Pocket : HP 120 Hz sur `B.vocals`, creux −3,0 dB @ 2 000 Hz (Q = 1,2) sur `A.other`
 *    pendant tout le chant (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computePostpunkMotorikPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): PostpunkMotorikPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 130);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: PostpunkMotorikBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: PostpunkMotorikSectionKey;
    label: string;
    bars: number;
    bed: PostpunkMotorikBedStem[];
    vocals: 'B' | 'none';
    duckOther: boolean;
    filterA?: PostpunkMotorikFilter;
  }[] = [
    {
      key: 'prologue',
      label: 'Prologue drone & guitare coldwave (socle seul, sans batterie)',
      bars: POSTPUNK_MOTORIK_RULE.prologueBars,
      bed: ['other'],
      vocals: 'none',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: POSTPUNK_MOTORIK_RULE.prologueLpfHz,
        rampBeats: POSTPUNK_MOTORIK_RULE.prologueLpfRampBeats,
      },
    },
    {
      key: 'installation',
      label: 'Installation ostinato post-punk',
      bars: POSTPUNK_MOTORIK_RULE.installationBars,
      bed: FULL_BED,
      vocals: 'none',
      duckOther: false,
      filterA: { type: 'none', freqHz: 16000, rampBeats: 4 },
    },
    { key: 'verse', label: 'Couplet 1 & refrain 1 — voix B continue', bars: POSTPUNK_MOTORIK_RULE.verseBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'verse', label: 'Couplet 2 & refrain 2 — tension hypnotique', bars: POSTPUNK_MOTORIK_RULE.verseBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'climax', label: 'Couplet 3, refrain 3 & climax vocal', bars: POSTPUNK_MOTORIK_RULE.climaxBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'outro-guitar', label: 'Outro 1 — riff guitare pleine puissance, sans voix', bars: POSTPUNK_MOTORIK_RULE.outroGuitarBars, bed: FULL_BED, vocals: 'none', duckOther: false },
    { key: 'outro-bass', label: 'Outro 2 — strip-down basse seule', bars: POSTPUNK_MOTORIK_RULE.outroBassBars, bed: ['bass'], vocals: 'none', duckOther: false },
  ];

  const sections: PostpunkMotorikSection[] = [];
  let bar = 1;
  let verseIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    let index = 0;
    if (item.key === 'verse') index = ++verseIndex;
    sections.push({
      key: item.key,
      label: item.key === 'verse' ? `Cycle ${index} — ${item.label} (${item.bars} mes)` : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      vocals: item.vocals,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstVerse = sections.find((x) => x.key === 'verse')!;
  const outroGuitar = sections.find((x) => x.key === 'outro-guitar')!;
  const outroBass = sections.find((x) => x.key === 'outro-bass')!;
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    vocalEntrySeconds: firstVerse.startSeconds,
    outroGuitarSeconds: outroGuitar.startSeconds,
    outroBassSeconds: outroBass.startSeconds,
    outroEndSeconds: outroBass.endSeconds,
    duckWindows,
    vocalHighpassHz: POSTPUNK_MOTORIK_RULE.vocalHighpassHz,
    duckFreqHz: POSTPUNK_MOTORIK_RULE.duckFreqHz,
    duckGainDb: POSTPUNK_MOTORIK_RULE.duckGainDb,
    duckQ: POSTPUNK_MOTORIK_RULE.duckQ,
  };
}

// ── ALC-397 : Ballade cinématique × hymne Electro-Rock (102–114 BPM, mineur) ────────────────

/**
 * Constantes de la règle métier « BALLADE CINÉMATIQUE × HYMNE ELECTRO-ROCK » :
 *  - fenêtre de tempo 102–114 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie MINEURE stricte** : même clé (0 pas) ou relative (A ↔ B) ET socle en mode mineur `*A` ;
 *  - dramaturgie « Ballad-to-Anthem Drop » : prologue thème piano/nappe sans batterie 8 mes
 *    (M1–M8, `A.other` seul, LPF 1 500 Hz), **Couplet 1 vocal en apesanteur sans batterie ni basse**
 *    (M9–M20, `A.other` + `B.vocals`), **explosion complète au Refrain 1** (M21–M32, drums + bass +
 *    other + vocals), respiration lyrique/instrumentale sans voix 8 mes (M33–M40), grooving couplet
 *    2 + refrain 2 + pont climax (M41–M88), puis **coupure nette de la batterie** et outro symétrique
 *    de 8 mes sur `A.other` filtré (M89–M96, LPF 950 Hz / 16 temps) ;
 *  - Vocal Pocket Cinématique : passe-haut 115 Hz sur `B.vocals` + creux −3,5 dB @ 1 950 Hz (Q = 1,2)
 *    sur `A.other` pendant les **refrains chargés** (préserver la clarté de la voix).
 */
export const CINEMATIC_BALLAD_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 102,
  bpmMax: 114,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`). */
  requireBedMinor: true,
  /** Prologue thème piano/nappe, sans batterie : M1–M8. */
  prologueBars: 8,
  /** Couplet 1 en apesanteur : `A.other` + voix, sans batterie ni basse (M9–M20). */
  verseBars: 12,
  /** Refrain 1 : explosion anthem complète (M21–M32). */
  refrainBars: 12,
  /** Post-refrain lyrique / instrumental, sans voix (M33–M40). */
  respiteBars: 8,
  /** Couplet 2 pulsé & refrain 2 (M41–M64). */
  cycleBars: 24,
  /** Pont climax & refrain final apothéose (M65–M88). */
  climaxBars: 24,
  /** Épilogue cinématique nu et extinction (M89–M96). */
  outroBars: 8,
  /** Prologue : LPF progressif sur le thème. */
  prologueLpfHz: 1500,
  prologueLpfRampBeats: 16,
  /** Épilogue : LPF resserré. */
  outroLpfHz: 950,
  outroLpfRampBeats: 16,
  /** Vocal Pocket Cinématique : passe-haut sur les voix. */
  vocalHighpassHz: 115,
  /** Vocal Pocket Cinématique : creux sur `A.other` pendant les refrains chargés. */
  duckFreqHz: 1950,
  duckGainDb: -3.5,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « ballade cinématique ». */
export interface CinematicBalladCompatibility {
  /** Règle applicable : harmonie mineure stricte ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (5A ↔ 5A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 5A ↔ 5B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-397 — verdict de compatibilité de la règle Ballade cinématique × hymne Electro-Rock :
 * **harmonie mineure stricte** (même clé 0 pas ou relative A ↔ B, socle en mode mineur `*A`) et tempo
 * des deux platines dans 102–114 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A).
 * Décision PURE.
 */
export function evaluateCinematicBalladCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): CinematicBalladCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  const tonalOk = (sameKey || relative) && (!CINEMATIC_BALLAD_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) =>
    v >= CINEMATIC_BALLAD_RULE.bpmMin && v <= CINEMATIC_BALLAD_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= CINEMATIC_BALLAD_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = CINEMATIC_BALLAD_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${CINEMATIC_BALLAD_RULE.bpmMin}–${CINEMATIC_BALLAD_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `BALLADE CINÉMATIQUE — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (Platine A socle cinématique, Platine B voix, drop anthem au refrain).`
    : `BALLADE CINÉMATIQUE — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « ballad-to-anthem drop ». */
export type CinematicBalladSectionKey =
  | 'prologue'
  | 'verse'
  | 'drop'
  | 'respite'
  | 'cycle'
  | 'climax'
  | 'outro';

/** Stems du socle A (Cinématique / Electro-Rock) audibles dans une section. */
export type CinematicBalladBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface CinematicBalladFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan ballade cinématique. */
export interface CinematicBalladSection {
  key: CinematicBalladSectionKey;
  /** Libellé lisible (« Prologue cinéma & thème piano », « Drop refrain — explosion anthem »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: CinematicBalladBedStem[];
  /** Platine qui chante : 'B' (couplets/refrains/pont) ou 'none' (prologue, respiration, épilogue). */
  vocals: 'B' | 'none';
  /** Ducking Vocal Pocket Cinématique actif sur `A.other` (refrains chargés). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: CinematicBalladFilter;
}

export interface CinematicBalladPlan {
  /** Socle Cinématique / Electro-Rock dramatique (drums + bass + other). */
  bedDeck: 'A';
  /** Voix intense / mélancolique (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: CinematicBalladSection[];
  /** Temps 1 de M9 — Couplet 1 vocal en apesanteur (sans batterie ni basse). */
  vocalEntrySeconds: number;
  /** Temps 1 de M21 — Drop refrain 1 : explosion anthem complète. */
  dropSeconds: number;
  /** Temps 1 de M89 — épilogue cinématique nu. */
  outroStartSeconds: number;
  /** Fin de l'épilogue (8 mesures), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (refrains chargés). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-397 — plan pur de la « Ballade cinématique × hymne Electro-Rock » :
 *  - Platine A = socle Cinématique / Electro-Rock dramatique (drums + bass + other, `vocals` jamais
 *    ouverte), Platine B = voix seule ;
 *  - dramaturgie : prologue thème piano/nappe sans batterie de 8 mesures (`A.other` seul, LPF
 *    1 500 Hz / 16 temps), **Couplet 1 vocal en apesanteur sans batterie ni basse** (M9–M20),
 *    **explosion complète au Refrain 1** (M21–M32), respiration lyrique sans voix de 8 mesures
 *    (M33–M40), grooving couplet 2 + refrain 2 (M41–M64) puis pont climax / refrain final
 *    (M65–M88), **coupure nette de la batterie** et épilogue nu de 8 mesures (M89–M96, LPF 950 Hz) ;
 *  - Vocal Pocket Cinématique : HP 115 Hz sur `B.vocals`, creux −3,5 dB @ 1 950 Hz (Q = 1,2) sur
 *    `A.other` pendant les refrains chargés (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeCinematicBalladPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): CinematicBalladPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 108);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: CinematicBalladBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: CinematicBalladSectionKey;
    label: string;
    bars: number;
    bed: CinematicBalladBedStem[];
    vocals: 'B' | 'none';
    duckOther: boolean;
    filterA?: CinematicBalladFilter;
  }[] = [
    {
      key: 'prologue',
      label: 'Prologue cinéma & thème piano (socle seul, sans batterie)',
      bars: CINEMATIC_BALLAD_RULE.prologueBars,
      bed: ['other'],
      vocals: 'none',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: CINEMATIC_BALLAD_RULE.prologueLpfHz,
        rampBeats: CINEMATIC_BALLAD_RULE.prologueLpfRampBeats,
      },
    },
    {
      key: 'verse',
      label: 'Couplet 1 en apesanteur — voix B sans batterie ni basse',
      bars: CINEMATIC_BALLAD_RULE.verseBars,
      bed: ['other'],
      vocals: 'B',
      duckOther: false,
      filterA: { type: 'none', freqHz: 16000, rampBeats: 4 },
    },
    { key: 'drop', label: 'Drop refrain 1 — explosion anthem', bars: CINEMATIC_BALLAD_RULE.refrainBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'respite', label: 'Post-refrain lyrique / instrumental, sans voix', bars: CINEMATIC_BALLAD_RULE.respiteBars, bed: FULL_BED, vocals: 'none', duckOther: false },
    { key: 'cycle', label: 'Couplet 2 pulsé & refrain 2', bars: CINEMATIC_BALLAD_RULE.cycleBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    { key: 'climax', label: 'Pont climax & refrain final apothéose', bars: CINEMATIC_BALLAD_RULE.climaxBars, bed: FULL_BED, vocals: 'B', duckOther: true },
    {
      key: 'outro',
      label: 'Épilogue cinéma nu & extinction (sans batterie)',
      bars: CINEMATIC_BALLAD_RULE.outroBars,
      bed: ['other'],
      vocals: 'none',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: CINEMATIC_BALLAD_RULE.outroLpfHz,
        rampBeats: CINEMATIC_BALLAD_RULE.outroLpfRampBeats,
      },
    },
  ];

  const sections: CinematicBalladSection[] = [];
  let bar = 1;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    sections.push({
      key: item.key,
      label: item.label,
      index: 0,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      vocals: item.vocals,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const verse = sections.find((x) => x.key === 'verse')!;
  const drop = sections.find((x) => x.key === 'drop')!;
  const outro = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    vocalEntrySeconds: verse.startSeconds,
    dropSeconds: drop.startSeconds,
    outroStartSeconds: outro.startSeconds,
    outroEndSeconds: outro.endSeconds,
    duckWindows,
    vocalHighpassHz: CINEMATIC_BALLAD_RULE.vocalHighpassHz,
    duckFreqHz: CINEMATIC_BALLAD_RULE.duckFreqHz,
    duckGainDb: CINEMATIC_BALLAD_RULE.duckGainDb,
    duckQ: CINEMATIC_BALLAD_RULE.duckQ,
  };
}

// ── ALC-398 : Big Room / Electro × Trance breakdown theme-swap (124–132 BPM) ────────────────

/**
 * Constantes de la règle métier « BIG ROOM / ELECTRO × TRANCE BREAKDOWN THEME-SWAP » :
 *  - **partition instrumentale** : Platine B = thème mélodique (`other` seul, `drums`/`bass`/
 *    `vocals` mutés) — aucun lead vocal de part et d'autre ;
 *  - fenêtre de tempo 124–132 BPM, écart entre platines ≤ **7 %** (Key Lock `preservesPitch = true`) ;
 *  - **harmonie MINEURE stricte** : socle en mode mineur (`*A`) et intervalle **0 pas ou ±1 quinte**
 *    (même clé, relatif `A ↔ B` ou quinte voisine) ;
 *  - dramaturgie « Breakdown Theme-Swap » : intro club 16 mes sur A (M1–M16), **Breakdown 1**
 *    (M17–M32) où `A.drums`/`A.bass` sont coupés pour injecter le thème `B.other` en montée (LPF
 *    progressif ≤ 16 temps), **Drop 1** (M33–M48) où A frappe seul à pleine puissance, **Breakdown 2**
 *    (M49–M64) puis **Drop 2** (M65–M80) idem, outro club 16 mes (M81–M96) ;
 *  - égalisation : passe-haut **140 Hz sur `B.other`** (éliminer tout grave résiduel pendant les
 *    breakdowns) + creux **−3,0 dB @ 1 800 Hz (Q = 1,2)** sur `A.other` **lorsque `B.other` est actif**.
 */
export const BIGROOM_TRANCE_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 124,
  bpmMax: 132,
  /** Écart de tempo maximal toléré entre les deux platines (%) — 7 % pour cette règle. */
  tempoTolerancePct: 7,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`). */
  requireBedMinor: true,
  /** Intervalle Camelot toléré autour du socle : 0 pas (même clé / relatif) ou ±1 quinte. */
  camelotInterval: 1,
  /** Intro club sur le socle complet : M1–M16. */
  introBars: 16,
  /** Breakdown : `A.other` seul + thème `B.other`, batterie et basse coupées. */
  breakdownBars: 16,
  /** Drop : le socle frappe seul à pleine puissance, thème coupé net. */
  dropBars: 16,
  /** Outro club : M81–M96. */
  outroBars: 16,
  /** Breakdown : LPF progressif sur le socle (rampe ≤ 16 temps, contrat de partition). */
  breakdownLpfHz: 1200,
  breakdownLpfRampBeats: 16,
  /** Drop : remise à plat du filtre du socle. */
  dropResetRampBeats: 1,
  /** Thème de breakdown : passe-haut sur `B.other`. */
  themeHighpassHz: 140,
  /** Creux sur `A.other` pendant que le thème est actif. */
  duckFreqHz: 1800,
  duckGainDb: -3.0,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « big room × trance breakdown ». */
export interface BigroomTranceCompatibility {
  /** Règle applicable : harmonie mineure stricte (≤ 1 pas) ET tempo dans la fenêtre avec écart ≤ 7 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (4A ↔ 4A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 4A ↔ 4B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-398 — verdict de compatibilité de la règle Big Room × Trance breakdown theme-swap :
 * **harmonie mineure stricte** (socle mineur `*A`, intervalle 0 pas — même clé ou relatif — ou ±1
 * quinte) et tempo des deux platines dans 124–132 BPM avec un écart ≤ **7 %** autour du tempo maître
 * (Platine A). Décision PURE.
 */
export function evaluateBigroomTranceCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): BigroomTranceCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  // Intervalle : 0 pas (même clé / relatif) ou ±1 quinte — « harmonie stricte » élargie d'un cran.
  const intervalOk =
    !!rel && (rel.ring === 0 || rel.ring === BIGROOM_TRANCE_RULE.camelotInterval);
  const tonalOk = intervalOk && (!BIGROOM_TRANCE_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= BIGROOM_TRANCE_RULE.bpmMin && v <= BIGROOM_TRANCE_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= BIGROOM_TRANCE_RULE.tempoTolerancePct + 1e-9; // borne 7 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `quinte voisine (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = BIGROOM_TRANCE_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${BIGROOM_TRANCE_RULE.bpmMin}–${BIGROOM_TRANCE_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `BIG ROOM × TRANCE BREAKDOWN — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (Platine A socle club, Platine B thème de breakdown, theme-swap aux drops).`
    : `BIG ROOM × TRANCE BREAKDOWN — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « breakdown theme-swap ». */
export type BigroomTranceSectionKey = 'intro' | 'breakdown' | 'drop' | 'outro';

/** Stems du socle A (Club / Big Room) audibles dans une section. */
export type BigroomTranceBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface BigroomTranceFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan big room × trance. */
export interface BigroomTranceSection {
  key: BigroomTranceSectionKey;
  /** Libellé lisible (« Breakdown 1 & build-up — thème piano B »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: BigroomTranceBedStem[];
  /** Thème mélodique `B.other` actif (breakdowns uniquement). */
  theme: boolean;
  /** Ducking actif sur `A.other` (le thème est actif). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: BigroomTranceFilter;
}

export interface BigroomTrancePlan {
  /** Socle Club / Big Room (drums + bass + other). */
  bedDeck: 'A';
  /** Thème mélodique de breakdown (`other` seul). */
  themeDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture du thème B (1 ± 7 %, `preservesPitch = true`). */
  themePlaybackRate: number;
  sections: BigroomTranceSection[];
  /** Temps 1 de M17 — Breakdown 1 : injection du thème `B.other`. */
  themeEntrySeconds: number;
  /** Temps 1 de M33 — Drop 1 : le socle frappe seul. */
  drop1Seconds: number;
  /** Temps 1 de M65 — Drop 2 (climax). */
  drop2Seconds: number;
  /** Temps 1 de M81 — outro club. */
  outroStartSeconds: number;
  /** Fin de l'outro (16 mesures), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres d'activité du thème `B.other` (breakdowns). */
  themeWindows: { startSeconds: number; endSeconds: number }[];
  /** Fenêtres de ducking de `A.other` (identiques aux fenêtres du thème). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  themeHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-398 — plan pur du « Big Room / Electro × Trance breakdown theme-swap » :
 *  - Platine A = socle Club / Big Room (drums + bass + other) ; Platine B = **thème mélodique**
 *    (`other` seul, aucun vocal) ;
 *  - dramaturgie : intro club 16 mesures (M1–M16), **Breakdown 1** (M17–M32) où `A.drums` et
 *    `A.bass` sont coupés pour injecter `B.other` en montée (LPF 1 200 Hz / 16 temps sur le socle),
 *    **Drop 1** (M33–M48) où A frappe seul à pleine puissance (filtre rendu à plat), **Breakdown 2**
 *    (M49–M64), **Drop 2** (M65–M80), outro club 16 mesures (M81–M96) ;
 *  - égalisation : HP 140 Hz sur `B.other`, creux −3,0 dB @ 1 800 Hz (Q = 1,2) sur `A.other` tant que
 *    le thème est actif (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeBigroomTrancePlan(input: {
  bpmMaster: number;
  bpmTheme: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): BigroomTrancePlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 128);
  const bpmTheme = safe(input.bpmTheme, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: BigroomTranceBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: BigroomTranceSectionKey;
    label: string;
    bars: number;
    bed: BigroomTranceBedStem[];
    theme: boolean;
    filterA?: BigroomTranceFilter;
  }[] = [
    { key: 'intro', label: 'Intro club Big Room', bars: BIGROOM_TRANCE_RULE.introBars, bed: FULL_BED, theme: false },
    {
      key: 'breakdown',
      label: 'Breakdown 1 & build-up — thème piano B',
      bars: BIGROOM_TRANCE_RULE.breakdownBars,
      bed: ['other'],
      theme: true,
      filterA: {
        type: 'lpf',
        freqHz: BIGROOM_TRANCE_RULE.breakdownLpfHz,
        rampBeats: BIGROOM_TRANCE_RULE.breakdownLpfRampBeats,
      },
    },
    {
      key: 'drop',
      label: 'Drop 1 Big Room — impact pur A',
      bars: BIGROOM_TRANCE_RULE.dropBars,
      bed: FULL_BED,
      theme: false,
      filterA: { type: 'none', freqHz: 16000, rampBeats: BIGROOM_TRANCE_RULE.dropResetRampBeats },
    },
    {
      key: 'breakdown',
      label: 'Breakdown 2 & build-up — retour du thème B',
      bars: BIGROOM_TRANCE_RULE.breakdownBars,
      bed: ['other'],
      theme: true,
      filterA: {
        type: 'lpf',
        freqHz: BIGROOM_TRANCE_RULE.breakdownLpfHz,
        rampBeats: BIGROOM_TRANCE_RULE.breakdownLpfRampBeats,
      },
    },
    {
      key: 'drop',
      label: 'Drop 2 Big Room — climax A',
      bars: BIGROOM_TRANCE_RULE.dropBars,
      bed: FULL_BED,
      theme: false,
      filterA: { type: 'none', freqHz: 16000, rampBeats: BIGROOM_TRANCE_RULE.dropResetRampBeats },
    },
    { key: 'outro', label: 'Outro club DJ', bars: BIGROOM_TRANCE_RULE.outroBars, bed: FULL_BED, theme: false },
  ];

  const sections: BigroomTranceSection[] = [];
  let bar = 1;
  let breakdownIndex = 0;
  let dropIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    let index = 0;
    if (item.key === 'breakdown') index = ++breakdownIndex;
    else if (item.key === 'drop') index = ++dropIndex;
    sections.push({
      key: item.key,
      label:
        item.key === 'breakdown'
          ? `Breakdown ${index} — ${item.label}`
          : item.key === 'drop'
            ? `Drop ${index} — ${item.label}`
            : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      theme: item.theme,
      duckOther: item.theme,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstBreakdown = sections.find((x) => x.key === 'breakdown')!;
  const drops = sections.filter((x) => x.key === 'drop');
  const outro = sections[sections.length - 1];
  const themeWindows = sections
    .filter((x) => x.theme)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    themeDeck: 'B',
    bpmMaster,
    measureSeconds,
    themePlaybackRate: bpmMaster / bpmTheme,
    sections,
    themeEntrySeconds: firstBreakdown.startSeconds,
    drop1Seconds: drops[0]?.startSeconds ?? 0,
    drop2Seconds: drops[1]?.startSeconds ?? 0,
    outroStartSeconds: outro.startSeconds,
    outroEndSeconds: outro.endSeconds,
    themeWindows,
    duckWindows: themeWindows.map((w) => ({ ...w })),
    themeHighpassHz: BIGROOM_TRANCE_RULE.themeHighpassHz,
    duckFreqHz: BIGROOM_TRANCE_RULE.duckFreqHz,
    duckGainDb: BIGROOM_TRANCE_RULE.duckGainDb,
    duckQ: BIGROOM_TRANCE_RULE.duckQ,
  };
}

// ── ALC-399 : Duo vocal alterné synth-pop cinématique (100–110 BPM, mineur) ─────────────────

/**
 * Constantes de la règle métier « DUO VOCAL ALTERNÉ SYNTH-POP CINÉMATIQUE » :
 *  - **deux platines à activité vocale FORTE** (`vocalActivityRatio ≥ 0,25` de chaque côté) :
 *    Platine A = socle Synth-Pop / Dark-Pop complet (drums + bass + other) **+ Voix 1** (`A.vocals`),
 *    Platine B = **Voix 2 exclusive** (`B.vocals` seul) ;
 *  - **interdiction absolue** d'activer `A.vocals` et `B.vocals` simultanément : une seule platine
 *    chante à la fois, et le changement de chanteur ferme l'ancienne voix avant d'ouvrir la nouvelle ;
 *  - fenêtre de tempo 100–110 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie MINEURE stricte** : socle en mode mineur (`*A`) et même clé (0 pas) ou relative
 *    (`A ↔ B`) ;
 *  - dramaturgie « Alternating Duet » (format compact 72 mesures) : intro nappe filtrée 8 mes sans
 *    batterie (M1–M8), alternance Couplet 1A (A, 4) → Couplet 1B (B, 8) → Refrain 1 (A, 8) →
 *    Couplet 2A (B, 8) → Couplet 2B (A, 4) → Refrain 2 (B, 8) → Refrain 3 (A, 8) → Pont climax (B, 8),
 *    puis batterie coupée pour un épilogue nu de 8 mes (`A.other` + `A.vocals`, M65–M72) ;
 *  - Vocal Pocket : passe-haut 120 Hz sur **les deux voix** + creux −3,5 dB @ 2 000 Hz (Q = 1,2) sur
 *    `A.other` pendant les **refrains denses** (R1, R2, R3).
 */
export const DUET_ALTERNATING_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 100,
  bpmMax: 110,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`). */
  requireBedMinor: true,
  /** Activité vocale minimale EXIGÉE sur les deux platines (duo). */
  vocalActivityBothLower: 0.25,
  /** Intro nappe filtrée, sans batterie : M1–M8. */
  introBars: 8,
  /** Couplet court (4 mesures). */
  shortVerseBars: 4,
  /** Couplet ou refrain long (8 mesures). */
  longBars: 8,
  /** Épilogue nu sans batterie : M65–M72. */
  epilogueBars: 8,
  /** Intro : LPF progressif sur la nappe. */
  introLpfHz: 1300,
  introLpfRampBeats: 16,
  /** Épilogue : LPF progressif resserré. */
  epilogueLpfHz: 1100,
  epilogueLpfRampBeats: 16,
  /** Vocal Pocket : passe-haut sur LES DEUX voix. */
  vocalHighpassHz: 120,
  /** Vocal Pocket : creux médium sur `A.other` pendant les refrains denses. */
  duckFreqHz: 2000,
  duckGainDb: -3.5,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « duo vocal alterné ». */
export interface DuetAlternatingCompatibility {
  /** Règle applicable : harmonie mineure stricte ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (11A ↔ 11A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 11A ↔ 11B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-399 — verdict de compatibilité de la règle Duo vocal alterné synth-pop cinématique :
 * **harmonie mineure stricte** (socle mineur `*A`, même clé 0 pas ou relative `A ↔ B`) et tempo des
 * deux platines dans 100–110 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A). Décision PURE
 * — l'activité vocale forte des deux côtés est vérifiée par le routeur (`vocalActivityRatio ≥ 0,25`).
 */
export function evaluateDuetAlternatingCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): DuetAlternatingCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  const tonalOk = (sameKey || relative) && (!DUET_ALTERNATING_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) =>
    v >= DUET_ALTERNATING_RULE.bpmMin && v <= DUET_ALTERNATING_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= DUET_ALTERNATING_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = DUET_ALTERNATING_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${DUET_ALTERNATING_RULE.bpmMin}–${DUET_ALTERNATING_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `DUO ALTERNÉ — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (socle synth-pop + Voix 1 de A, Voix 2 de B, jamais ensemble).`
    : `DUO ALTERNÉ — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « alternating duet » (format compact). */
export type DuetAlternatingSectionKey =
  | 'intro'
  | 'verse-a'
  | 'verse-b'
  | 'refrain-a'
  | 'refrain-b'
  | 'bridge-b'
  | 'epilogue';

/** Stems du socle A (Synth-Pop / Dark-Pop) audibles dans une section. */
export type DuetAlternatingBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface DuetAlternatingFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan duo alterné. */
export interface DuetAlternatingSection {
  key: DuetAlternatingSectionKey;
  /** Libellé lisible (« Couplet 1A — voix A intimiste »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: DuetAlternatingBedStem[];
  /** Platine qui chante : `A` (Voix 1) ou `B` (Voix 2) — jamais les deux, jamais `none` en duo. */
  singer: 'A' | 'B' | 'none';
  /** Creux sur `A.other` (refrains denses). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: DuetAlternatingFilter;
}

export interface DuetAlternatingPlan {
  /** Socle Synth-Pop / Dark-Pop complet + Voix 1 (drums + bass + other + `A.vocals`). */
  bedDeck: 'A';
  /** Voix 2 exclusive (`B.vocals` seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la Voix 2 (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: DuetAlternatingSection[];
  /** Temps 1 de M9 — première prise de parole : Voix 1 de A. */
  firstVoiceSeconds: number;
  /** Temps 1 de M13 — entrée/relais de la Voix 2 de B. */
  secondVoiceEntrySeconds: number;
  /** Temps 1 de M65 — épilogue nu (`A.other` + `A.vocals`, batterie coupée). */
  epilogueSeconds: number;
  /** Fin de l'épilogue (8 mesures), bornée à la durée du socle. */
  epilogueEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (refrains denses). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  /** Vrai si deux sections voisines font chanter deux platines différentes (toujours le cas ici). */
  alternates: boolean;
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-399 — plan pur du « Duo vocal alterné synth-pop cinématique » (format compact 72 mesures) :
 *  - Platine A = socle Synth-Pop / Dark-Pop complet **+ Voix 1** ; Platine B = Voix 2 seule ;
 *  - alternance stricte : intro nappe filtrée 8 mes (M1–M8, `A.other` seul), Couplet 1A (A, 4) →
 *    Couplet 1B (B, 8) → Refrain 1 (A, 8) → Couplet 2A (B, 8) → Couplet 2B (A, 4) → Refrain 2 (B, 8) →
 *    Refrain 3 (A, 8) → Pont climax (B, 8), puis épilogue nu 8 mes (`A.other` + `A.vocals`, M65–M72) ;
 *  - **une seule platine chante par section** : la liste de sections ne porte jamais deux voix ;
 *  - Vocal Pocket : HP 120 Hz sur les deux voix, creux −3,5 dB @ 2 000 Hz (Q = 1,2) sur `A.other`
 *    pendant les refrains denses (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeDuetAlternatingPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): DuetAlternatingPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 104);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const SHORT = DUET_ALTERNATING_RULE.shortVerseBars;
  const LONG = DUET_ALTERNATING_RULE.longBars;
  const FULL_BED: DuetAlternatingBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: DuetAlternatingSectionKey;
    label: string;
    bars: number;
    bed: DuetAlternatingBedStem[];
    singer: 'A' | 'B';
    duckOther: boolean;
    filterA?: DuetAlternatingFilter;
  }[] = [
    {
      key: 'intro',
      label: 'Intro nappe cinématique sombre (socle seul, sans batterie)',
      bars: DUET_ALTERNATING_RULE.introBars,
      bed: ['other'],
      singer: 'A', // personne ne chante : la voix A est refermée par le mute de section
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: DUET_ALTERNATING_RULE.introLpfHz,
        rampBeats: DUET_ALTERNATING_RULE.introLpfRampBeats,
      },
    },
    { key: 'verse-a', label: 'Couplet 1A — voix A intimiste', bars: SHORT, bed: FULL_BED, singer: 'A', duckOther: false, filterA: { type: 'none', freqHz: 16000, rampBeats: 2 } },
    { key: 'verse-b', label: 'Couplet 1B — relais voix B', bars: LONG, bed: FULL_BED, singer: 'B', duckOther: false },
    { key: 'refrain-a', label: 'Refrain 1 — explosion voix A', bars: LONG, bed: FULL_BED, singer: 'A', duckOther: true },
    { key: 'verse-b', label: 'Couplet 2A — retour aéré voix B', bars: LONG, bed: FULL_BED, singer: 'B', duckOther: false },
    { key: 'verse-a', label: 'Couplet 2B — pont rampe voix A', bars: SHORT, bed: FULL_BED, singer: 'A', duckOther: false },
    { key: 'refrain-b', label: 'Refrain 2 — hymne voix B', bars: LONG, bed: FULL_BED, singer: 'B', duckOther: true },
    { key: 'refrain-a', label: 'Refrain 3 — enchaînement voix A', bars: LONG, bed: FULL_BED, singer: 'A', duckOther: true },
    { key: 'bridge-b', label: 'Pont climax dramatique — voix B', bars: LONG, bed: FULL_BED, singer: 'B', duckOther: false },
    {
      key: 'epilogue',
      label: 'Épilogue nu sans batterie — voix A',
      bars: DUET_ALTERNATING_RULE.epilogueBars,
      bed: ['other'],
      singer: 'A',
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: DUET_ALTERNATING_RULE.epilogueLpfHz,
        rampBeats: DUET_ALTERNATING_RULE.epilogueLpfRampBeats,
      },
    },
  ];

  const sections: DuetAlternatingSection[] = [];
  let bar = 1;
  const seen: Partial<Record<DuetAlternatingSectionKey, number>> = {};
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    seen[item.key] = (seen[item.key] ?? 0) + 1;
    sections.push({
      key: item.key,
      label: item.label,
      index: seen[item.key] ?? 0,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      // L'intro ne chante pas : `A.vocals` reste fermée tant que la première prise de parole n'a pas lieu.
      singer: item.key === 'intro' ? 'none' : item.singer,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstVoice = sections.find((x) => x.singer !== 'none')!;
  const secondVoice = sections.find((x) => x.singer === 'B')!;
  const epilogue = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));
  // Alternance réelle : le chanteur change à chaque frontière de section chantée.
  const sung = sections.filter((x) => x.singer !== 'none');
  const alternates = sung.every((sec, i) => i === 0 || sec.singer !== sung[i - 1].singer);

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    firstVoiceSeconds: firstVoice.startSeconds,
    secondVoiceEntrySeconds: secondVoice.startSeconds,
    epilogueSeconds: epilogue.startSeconds,
    epilogueEndSeconds: epilogue.endSeconds,
    duckWindows,
    alternates,
    vocalHighpassHz: DUET_ALTERNATING_RULE.vocalHighpassHz,
    duckFreqHz: DUET_ALTERNATING_RULE.duckFreqHz,
    duckGainDb: DUET_ALTERNATING_RULE.duckGainDb,
    duckQ: DUET_ALTERNATING_RULE.duckQ,
  };
}

// ── ALC-400 : Deep / Progressive House hypnotique × vocalises éthérées (116–124 BPM) ───────

/**
 * Constantes de la règle métier « DEEP / PROGRESSIVE HOUSE HYPNOTIQUE × VOCALISES ÉTHÉRÉES » :
 *  - Platine A = socle Deep / Melodic Progressive House (drums + bass + other, `vocals` jamais
 *    ouverte) ; Platine B = couche vocale éthérée / chœurs sans paroles (`vocals` seul) ;
 *  - fenêtre de tempo 116–124 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie MINEURE stricte** : socle en mode mineur (`*A`) et intervalle **0 pas** (même clé,
 *    ou relative `A ↔ B`) **ou ±1 quinte** ;
 *  - dramaturgie « Slow-Burn Layering » (96 mesures) : intro nappes/orgue filtrés sans batterie 8 mes
 *    (M1–M8, LPF 1 200 Hz), groove Deep House complet sans voix sur 32 mesures (M9–M40), couche
 *    vocale éthérée sur 32 mesures en climax continu **sans couper la batterie** (M41–M72), retrait de
 *    la voix sur 16 mesures de descente instrumentale (M73–M88), outro filtrée nue 8 mes (M89–M96) ;
 *  - **Fusion Soyeuse** : passe-haut 130 Hz sur `B.vocals` + creux doux −2,5 dB @ 2 200 Hz (Q = 1,1)
 *    sur `A.other` **tant que les vocalises B sont actives** (fondre les deux couches sans coupure).
 */
export const DEEP_LAYERING_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 116,
  bpmMax: 124,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`). */
  requireBedMinor: true,
  /** Intervalle Camelot toléré autour du socle : 0 pas (même clé / relatif) ou ±1 quinte. */
  camelotInterval: 1,
  /** Intro nappes/orgue filtrés, sans batterie : M1–M8. */
  introBars: 8,
  /** Bloc d'entrée du groove Deep House, motif lead : M9–M24. */
  grooveRiseBars: 16,
  /** Développement hypnotique continu, sans voix : M25–M40. */
  grooveBars: 16,
  /** Climax éthéré : la couche vocale B s'installe sans couper la batterie (M41–M72). */
  vocalLayerBars: 32,
  /** Descente instrumentale après le retrait de la voix : M73–M88. */
  descentBars: 16,
  /** Outro strip-down : arpège filtré nu (M89–M96). */
  outroBars: 8,
  /** Intro : LPF progressif sur les nappes. */
  introLpfHz: 1200,
  introLpfRampBeats: 16,
  /** Entrée du groove : remise à plat progressive du filtre. */
  grooveResetRampBeats: 8,
  /** Outro : LPF resserré. */
  outroLpfHz: 900,
  outroLpfRampBeats: 16,
  /** Fusion Soyeuse : passe-haut sur les vocalises. */
  vocalHighpassHz: 130,
  /** Fusion Soyeuse : creux doux sur `A.other` pendant les vocalises. */
  duckFreqHz: 2200,
  duckGainDb: -2.5,
  duckQ: 1.1,
} as const;

/** Compatibilité de deux platines pour la règle « deep / progressive house hypnotique ». */
export interface DeepLayeringCompatibility {
  /** Règle applicable : harmonie mineure stricte (≤ 1 pas) ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (7A ↔ 7A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 7A ↔ 7B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-400 — verdict de compatibilité de la règle Deep / Progressive House hypnotique × vocalises
 * éthérées : **harmonie mineure stricte** (socle mineur `*A`, même clé / relative ou ±1 quinte) et
 * tempo des deux platines dans 116–124 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A).
 * Décision PURE.
 */
export function evaluateDeepLayeringCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): DeepLayeringCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  const intervalOk = !!rel && (rel.ring === 0 || rel.ring === DEEP_LAYERING_RULE.camelotInterval);
  const tonalOk = intervalOk && (!DEEP_LAYERING_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= DEEP_LAYERING_RULE.bpmMin && v <= DEEP_LAYERING_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= DEEP_LAYERING_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `quinte voisine (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = DEEP_LAYERING_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${DEEP_LAYERING_RULE.bpmMin}–${DEEP_LAYERING_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `DEEP LAYERING — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (Platine A socle deep house, Platine B vocalises éthérées, fusion soyeuse).`
    : `DEEP LAYERING — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « slow-burn layering ». */
export type DeepLayeringSectionKey = 'intro' | 'groove' | 'vocal-layer' | 'descent' | 'outro';

/** Stems du socle A (Deep / Melodic Progressive House) audibles dans une section. */
export type DeepLayeringBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface DeepLayeringFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan deep layering. */
export interface DeepLayeringSection {
  key: DeepLayeringSectionKey;
  /** Libellé lisible (« Climax éthéré — couche vocalises B »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: DeepLayeringBedStem[];
  /** Couche vocale `B.vocals` active (climax éthéré uniquement). */
  vocalLayer: boolean;
  /** Creux « Fusion Soyeuse » actif sur `A.other` (les vocalises sont actives). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: DeepLayeringFilter;
}

export interface DeepLayeringPlan {
  /** Socle Deep / Melodic Progressive House (drums + bass + other). */
  bedDeck: 'A';
  /** Couche vocale éthérée (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture des vocalises (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: DeepLayeringSection[];
  /** Temps 1 de M9 — entrée du groove Deep House. */
  grooveEntrySeconds: number;
  /** Temps 1 de M41 — entrée de la couche vocale éthérée (climax). */
  vocalLayerSeconds: number;
  /** Temps 1 de M73 — descente instrumentale (voix retirée). */
  descentSeconds: number;
  /** Temps 1 de M89 — outro strip-down filtrée. */
  outroStartSeconds: number;
  /** Fin de l'outro (8 mesures), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres d'activité des vocalises B. */
  vocalWindows: { startSeconds: number; endSeconds: number }[];
  /** Fenêtres de creux « Fusion Soyeuse » (identiques aux fenêtres vocales). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-400 — plan pur du « Deep / Progressive House hypnotique × vocalises éthérées » :
 *  - Platine A = socle Deep / Melodic Progressive House (drums + bass + other, `vocals` jamais
 *    ouverte) ; Platine B = couche vocale éthérée (`vocals` seul) ;
 *  - dramaturgie « Slow-Burn Layering » (96 mesures) : intro nappes/orgue filtrés sans batterie 8 mes
 *    (M1–M8), groove complet sans voix 32 mes (M9–M24 entrée + M25–M40 développement), couche vocale
 *    sur 32 mes **sans couper la batterie** (M41–M72), descente instrumentale 16 mes (M73–M88), outro
 *    filtrée nue 8 mes (M89–M96) ;
 *  - Fusion Soyeuse : HP 130 Hz sur `B.vocals`, creux doux −2,5 dB @ 2 200 Hz (Q = 1,1) sur `A.other`
 *    tant que les vocalises sont actives (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeDeepLayeringPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): DeepLayeringPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 120);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: DeepLayeringBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: DeepLayeringSectionKey;
    label: string;
    bars: number;
    bed: DeepLayeringBedStem[];
    vocalLayer: boolean;
    filterA?: DeepLayeringFilter;
  }[] = [
    {
      key: 'intro',
      label: 'Intro orgue & nappes analogiques (socle seul, sans batterie)',
      bars: DEEP_LAYERING_RULE.introBars,
      bed: ['other'],
      vocalLayer: false,
      filterA: {
        type: 'lpf',
        freqHz: DEEP_LAYERING_RULE.introLpfHz,
        rampBeats: DEEP_LAYERING_RULE.introLpfRampBeats,
      },
    },
    {
      key: 'groove',
      label: 'Entrée groove Deep House & motif lead',
      bars: DEEP_LAYERING_RULE.grooveRiseBars,
      bed: FULL_BED,
      vocalLayer: false,
      filterA: { type: 'none', freqHz: 16000, rampBeats: DEEP_LAYERING_RULE.grooveResetRampBeats },
    },
    {
      key: 'groove',
      label: 'Développement hypnotique continu',
      bars: DEEP_LAYERING_RULE.grooveBars,
      bed: FULL_BED,
      vocalLayer: false,
    },
    { key: 'vocal-layer', label: 'Climax éthéré — couche vocalises B', bars: DEEP_LAYERING_RULE.vocalLayerBars, bed: FULL_BED, vocalLayer: true },
    { key: 'descent', label: 'Descente instrumentale Deep House', bars: DEEP_LAYERING_RULE.descentBars, bed: FULL_BED, vocalLayer: false },
    {
      key: 'outro',
      label: 'Outro strip-down — arpège filtré nu',
      bars: DEEP_LAYERING_RULE.outroBars,
      bed: ['other'],
      vocalLayer: false,
      filterA: {
        type: 'lpf',
        freqHz: DEEP_LAYERING_RULE.outroLpfHz,
        rampBeats: DEEP_LAYERING_RULE.outroLpfRampBeats,
      },
    },
  ];

  const sections: DeepLayeringSection[] = [];
  let bar = 1;
  let grooveIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    let index = 0;
    if (item.key === 'groove') index = ++grooveIndex;
    sections.push({
      key: item.key,
      label: item.key === 'groove' ? `Groove ${index} — ${item.label}` : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      vocalLayer: item.vocalLayer,
      duckOther: item.vocalLayer, // Fusion Soyeuse : creux tant que les vocalises sonnent
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstGroove = sections.find((x) => x.key === 'groove')!;
  const vocalLayer = sections.find((x) => x.key === 'vocal-layer')!;
  const descent = sections.find((x) => x.key === 'descent')!;
  const outro = sections[sections.length - 1];
  const vocalWindows = sections
    .filter((x) => x.vocalLayer)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    grooveEntrySeconds: firstGroove.startSeconds,
    vocalLayerSeconds: vocalLayer.startSeconds,
    descentSeconds: descent.startSeconds,
    outroStartSeconds: outro.startSeconds,
    outroEndSeconds: outro.endSeconds,
    vocalWindows,
    duckWindows: vocalWindows.map((w) => ({ ...w })),
    vocalHighpassHz: DEEP_LAYERING_RULE.vocalHighpassHz,
    duckFreqHz: DEEP_LAYERING_RULE.duckFreqHz,
    duckGainDb: DEEP_LAYERING_RULE.duckGainDb,
    duckQ: DEEP_LAYERING_RULE.duckQ,
  };
}

// ── ALC-401 : Sophisti-pop / Soul 80s × Synth-pop dance radio groove (114–120 BPM) ──────────

/**
 * Constantes de la règle métier « SOPHISTI-POP / SOUL 80s × SYNTH-POP DANCE RADIO GROOVE » :
 *  - Platine A = socle Synth-Pop / Dance-Pop 80s **continu** (drums + bass + other, `vocals` jamais
 *    ouverte) ; Platine B = voix Soul / Sophisti-Pop veloutée (`vocals` seul) ;
 *  - fenêtre de tempo 114–120 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie privilégiée** : même clé (0 pas) **ou contraste relatif majeur/mineur** (`A ↔ B`) —
 *    aucune contrainte de mode sur le socle (le contraste est précisément ce que la règle recherche) ;
 *  - dramaturgie « Radio Pop-Dance » (104 mesures) : intro courte 8 mes (M1–M8), Couplet 1 +
 *    Pré-Refrain + Refrain 1 **sans couper la batterie** (M9–M48), **unique break synthé instrumental
 *    pur de 8 mes sans voix** à mi-parcours (M49–M56), Couplet 2 + Refrain 2 (M57–M80), Pont &
 *    relance vocale (M81–M88), **double refrain final et sortie douce** sur 16 mes (M89–M104) ;
 *  - Vocal Pocket : passe-haut 115 Hz sur `B.vocals` + creux modéré −3,0 dB @ 2 050 Hz (Q = 1,2) sur
 *    `A.other` **pendant les sections chantées** (garder la brillance des synthés, ne pas écraser la voix).
 */
export const SOPHISTIPOP_RADIO_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 114,
  bpmMax: 120,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Intervalle Camelot exigé : 0 pas (même clé) ou relatif majeur/mineur. */
  camelotInterval: 0,
  /** Intro courte : M1–M8. */
  introBars: 8,
  /** Couplet 1 + pré-refrain + refrain 1 (débit initial tendu). */
  firstCycleBars: 40,
  /** Unique break synthé instrumental, sans voix : M49–M56. */
  breakBars: 8,
  /** Couplet 2 & refrain 2 : M57–M80. */
  cycle2Bars: 24,
  /** Pont & relance vocale : M81–M88. */
  bridgeBars: 8,
  /** Double refrain final & sortie douce : M89–M104. */
  finaleBars: 16,
  /** Finale : LPF progressif sur le socle pour la sortie douce (rampe ≤ 16 temps). */
  finaleLpfHz: 1600,
  finaleLpfRampBeats: 16,
  /** Vocal Pocket : passe-haut sur la voix. */
  vocalHighpassHz: 115,
  /** Vocal Pocket : creux modéré sur `A.other` pendant les sections chantées. */
  duckFreqHz: 2050,
  duckGainDb: -3.0,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « sophisti-pop × synth-pop radio ». */
export interface SophistipopRadioCompatibility {
  /** Règle applicable : harmonie même clé / relatif ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (7A ↔ 7A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 7A ↔ 7B) — le contraste recherché. */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-401 — verdict de compatibilité de la règle Sophisti-pop × Synth-pop dance radio groove :
 * harmonie **même clé (0 pas) ou relative majeur/mineur** (aucune contrainte de mode sur le socle) et
 * tempo des deux platines dans 114–120 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A).
 * Décision PURE.
 */
export function evaluateSophistipopRadioCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): SophistipopRadioCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && !!rel.rel; // même numéro, mode opposé : le contraste majeur/mineur
  const tonalOk = sameKey || relative;
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) =>
    v >= SOPHISTIPOP_RADIO_RULE.bpmMin && v <= SOPHISTIPOP_RADIO_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= SOPHISTIPOP_RADIO_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `contraste relatif ${keyA} ↔ ${keyB} (majeur/mineur)`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${SOPHISTIPOP_RADIO_RULE.bpmMin}–${SOPHISTIPOP_RADIO_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `SOPHISTI-POP RADIO — ${keyTxt}, ${tempoTxt} : règle applicable (socle synth-pop continu, voix soul, break unique M49–M56).`
    : `SOPHISTI-POP RADIO — ${keyTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « radio pop-dance ». */
export type SophistipopRadioSectionKey = 'intro' | 'cycle' | 'break' | 'bridge' | 'finale';

/** Stems du socle A (Synth-Pop / Dance-Pop 80s) audibles dans une section. */
export type SophistipopRadioBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface SophistipopRadioFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan radio pop-dance. */
export interface SophistipopRadioSection {
  key: SophistipopRadioSectionKey;
  /** Libellé lisible (« Couplet 1 + pré-refrain + refrain 1 — voix B »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (tous, la batterie ne s'arrête jamais). */
  bed: SophistipopRadioBedStem[];
  /** Voix B audible dans la section (break mis à part). */
  vocals: boolean;
  /** Creux « Vocal Pocket » actif sur `A.other` (sections chantées). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: SophistipopRadioFilter;
}

export interface SophistipopRadioPlan {
  /** Socle Synth-Pop / Dance-Pop 80s continu (drums + bass + other). */
  bedDeck: 'A';
  /** Voix Soul / Sophisti-Pop veloutée (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: SophistipopRadioSection[];
  /** Temps 1 de M9 — entrée de la voix B (fin de l'intro courte). */
  vocalEntrySeconds: number;
  /** Temps 1 de M49 — unique break synthé instrumental sans voix. */
  breakSeconds: number;
  /** Temps 1 de M89 — double refrain final & sortie douce. */
  finaleSeconds: number;
  /** Fin de la finale (16 mesures), bornée à la durée du socle. */
  finaleEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (sections chantées). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-401 — plan pur du « Sophisti-pop / Soul 80s × Synth-pop dance radio groove » (104 mesures) :
 *  - Platine A = socle Synth-Pop / Dance-Pop 80s **continu** (la batterie ne s'arrête jamais, hormis
 *    aucune coupure : le break garde le socle complet, seule la voix se tait) ; Platine B = voix seule ;
 *  - dramaturgie : intro courte 8 mes (M1–M8), Couplet 1 + pré-refrain + refrain 1 sur 40 mes
 *    (M9–M48), **unique break synthé instrumental de 8 mes sans voix** (M49–M56), Couplet 2 +
 *    refrain 2 sur 24 mes (M57–M80), pont & relance vocale 8 mes (M81–M88), double refrain final et
 *    sortie douce 16 mes (M89–M104, LPF 1 600 Hz sur le socle) ;
 *  - Vocal Pocket : HP 115 Hz sur `B.vocals`, creux modéré −3,0 dB @ 2 050 Hz (Q = 1,2) sur `A.other`
 *    pendant les sections chantées (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeSophistipopRadioPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): SophistipopRadioPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 116);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: SophistipopRadioBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: SophistipopRadioSectionKey;
    label: string;
    bars: number;
    vocals: boolean;
    filterA?: SophistipopRadioFilter;
  }[] = [
    { key: 'intro', label: 'Intro synth-pop 80s (socle seul)', bars: SOPHISTIPOP_RADIO_RULE.introBars, vocals: false },
    { key: 'cycle', label: 'Couplet 1 + pré-refrain + refrain 1 — voix B continue', bars: SOPHISTIPOP_RADIO_RULE.firstCycleBars, vocals: true },
    { key: 'break', label: 'Break hook synthé 80s sans voix', bars: SOPHISTIPOP_RADIO_RULE.breakBars, vocals: false },
    { key: 'cycle', label: 'Couplet 2 & refrain 2 — voix B', bars: SOPHISTIPOP_RADIO_RULE.cycle2Bars, vocals: true },
    { key: 'bridge', label: 'Pont & relance vocale', bars: SOPHISTIPOP_RADIO_RULE.bridgeBars, vocals: true },
    {
      key: 'finale',
      label: 'Double refrain final & fondu doux',
      bars: SOPHISTIPOP_RADIO_RULE.finaleBars,
      vocals: true,
      filterA: {
        type: 'lpf',
        freqHz: SOPHISTIPOP_RADIO_RULE.finaleLpfHz,
        rampBeats: SOPHISTIPOP_RADIO_RULE.finaleLpfRampBeats,
      },
    },
  ];

  const sections: SophistipopRadioSection[] = [];
  let bar = 1;
  let cycleIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    let index = 0;
    if (item.key === 'cycle') index = ++cycleIndex;
    sections.push({
      key: item.key,
      label: item.key === 'cycle' ? `Cycle ${index} — ${item.label}` : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...FULL_BED], // ALC-401 : le groove est CONTINU — aucun retrait de stem du socle
      vocals: item.vocals,
      duckOther: item.vocals,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstCycle = sections.find((x) => x.key === 'cycle')!;
  const breakSection = sections.find((x) => x.key === 'break')!;
  const finale = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    vocalEntrySeconds: firstCycle.startSeconds,
    breakSeconds: breakSection.startSeconds,
    finaleSeconds: finale.startSeconds,
    finaleEndSeconds: finale.endSeconds,
    duckWindows,
    vocalHighpassHz: SOPHISTIPOP_RADIO_RULE.vocalHighpassHz,
    duckFreqHz: SOPHISTIPOP_RADIO_RULE.duckFreqHz,
    duckGainDb: SOPHISTIPOP_RADIO_RULE.duckGainDb,
    duckQ: SOPHISTIPOP_RADIO_RULE.duckQ,
  };
}

// ── ALC-402 : Breakbeat / Trip-Hop × voix Funk-Soul rythmique (92–102 BPM) ──────────────────

/**
 * Constantes de la règle métier « BREAKBEAT / TRIP-HOP × VOIX FUNK-SOUL RYTHMIQUE » :
 *  - Platine A = socle Breakbeat / Hip-Hop organique (drums + bass + other, `vocals` jamais ouverte) ;
 *    Platine B = voix Funk-Soul rythmique et expressive (`vocals` seul) ;
 *  - fenêtre de tempo 92–102 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie mineure privilégiée** : socle en mode mineur (`*A`) et même clé (0 pas) ou relative
 *    (`A ↔ B`) ;
 *  - dramaturgie « Micro-Breaks Percussifs & Pont Aéré » (96 mesures) : intro breakbeat/percussions
 *    8 mes (M1–M8), Couplet 1 + Refrain 1 (M9–M32), **micro-break percussif sec de 4 mes sans voix**
 *    (M33–M36, batterie + basse seules), Couplet 2 + Refrain 2 (M37–M56), **second micro-break de
 *    4 mes** (M57–M60), Couplet 3 + Refrain 3 (M61–M72), **pont aéré** 8 mes (M73–M80 : batterie +
 *    `other` filtré HPF 220 Hz, sans basse ni voix dense), Refrain final climax (M81–M88), outro
 *    groove/piano 8 mes (M89–M96, LPF 1 400 Hz) ;
 *  - **Vocal Pocket Funk** : passe-haut 115 Hz sur `B.vocals` + creux −3,0 dB @ 1 900 Hz (Q = 1,2)
 *    sur `A.other` **pendant les couplets et refrains** (préserver la clarté du phrasé syncopé).
 */
export const BREAKBEAT_FUNK_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 92,
  bpmMax: 102,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MINEUR (`*A`). */
  requireBedMinor: true,
  /** Intro breakbeat / percussions : M1–M8. */
  introBars: 8,
  /** Couplet 1 + refrain 1 : M9–M32. */
  cycle1Bars: 24,
  /** Couplet 2 + refrain 2 : M37–M56. */
  cycle2Bars: 20,
  /** Couplet 3 + refrain 3 (montée) : M61–M72. */
  cycle3Bars: 12,
  /** Micro-break percussif sec, sans voix : batterie + basse seules. */
  microBreakBars: 4,
  /** Pont aéré (batterie + `other` filtré, sans basse) : M73–M80. */
  bridgeBars: 8,
  /** Refrain final climax : M81–M88. */
  climaxBars: 8,
  /** Outro groove / piano : M89–M96. */
  outroBars: 8,
  /** Pont aéré : passe-haut sur le socle (retrait de la basse, groove léger). */
  bridgeHpfHz: 220,
  bridgeHpfRampBeats: 4,
  /** Climax : remise à plat du filtre du socle. */
  climaxResetRampBeats: 1,
  /** Outro : LPF progressif sur le socle. */
  outroLpfHz: 1400,
  outroLpfRampBeats: 16,
  /** Vocal Pocket Funk : passe-haut sur la voix. */
  vocalHighpassHz: 115,
  /** Vocal Pocket Funk : creux sur `A.other` pendant les couplets et refrains. */
  duckFreqHz: 1900,
  duckGainDb: -3.0,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « breakbeat × funk-soul». */
export interface BreakbeatFunkCompatibility {
  /** Règle applicable : harmonie mineure stricte ET tempo dans la fenêtre avec écart ≤ 4 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (9A ↔ 9A). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 9A ↔ 9B). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode mineur ? */
  bedMinor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-402 — verdict de compatibilité de la règle Breakbeat / Trip-Hop × voix Funk-Soul rythmique :
 * **harmonie mineure stricte** (socle mineur `*A`, même clé 0 pas ou relative `A ↔ B`) et tempo des
 * deux platines dans 92–102 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A). Décision PURE.
 */
export function evaluateBreakbeatFunkCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): BreakbeatFunkCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMinor = !!keyA && keyA.endsWith('A');
  const tonalOk = (sameKey || relative) && (!BREAKBEAT_FUNK_RULE.requireBedMinor || bedMinor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= BREAKBEAT_FUNK_RULE.bpmMin && v <= BREAKBEAT_FUNK_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= BREAKBEAT_FUNK_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = BREAKBEAT_FUNK_RULE.requireBedMinor
    ? bedMinor
      ? 'socle mineur'
      : 'socle NON mineur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${BREAKBEAT_FUNK_RULE.bpmMin}–${BREAKBEAT_FUNK_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `BREAKBEAT FUNK — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (socle breakbeat, voix funk-soul, micro-breaks percussifs).`
    : `BREAKBEAT FUNK — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMinor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « micro-breaks percussifs & pont aéré ». */
export type BreakbeatFunkSectionKey =
  | 'intro'
  | 'cycle'
  | 'micro-break'
  | 'bridge'
  | 'climax'
  | 'outro';

/** Stems du socle A (Breakbeat / Hip-Hop organique) audibles dans une section. */
export type BreakbeatFunkBedStem = 'drums' | 'bass' | 'other';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface BreakbeatFunkFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Une section mesurée du plan breakbeat funk. */
export interface BreakbeatFunkSection {
  key: BreakbeatFunkSectionKey;
  /** Libellé lisible (« Micro-break percussif sec 1 »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: BreakbeatFunkBedStem[];
  /** Voix B audible dans la section (micro-breaks, pont et outro exclus). */
  vocals: boolean;
  /** Creux « Vocal Pocket Funk » actif sur `A.other` (couplets et refrains). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: BreakbeatFunkFilter;
}

export interface BreakbeatFunkPlan {
  /** Socle Breakbeat / Hip-Hop organique (drums + bass + other). */
  bedDeck: 'A';
  /** Voix Funk-Soul rythmique (vocals seul). */
  vocalDeck: 'B';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: BreakbeatFunkSection[];
  /** Temps 1 de M9 — entrée de la voix B (fin de l'intro breakbeat). */
  vocalEntrySeconds: number;
  /** Temps 1 de M33 — premier micro-break percussif. */
  microBreak1Seconds: number;
  /** Temps 1 de M57 — second micro-break percussif. */
  microBreak2Seconds: number;
  /** Temps 1 de M73 — pont aéré (batterie + `other` filtré). */
  bridgeSeconds: number;
  /** Temps 1 de M81 — refrain final climax. */
  climaxSeconds: number;
  /** Temps 1 de M89 — outro groove / piano. */
  outroStartSeconds: number;
  /** Fin de l'outro (8 mesures), bornée à la durée du socle. */
  outroEndSeconds: number;
  /** Fenêtres de ducking de `A.other` (couplets et refrains). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-402 — plan pur du « Breakbeat / Trip-Hop × voix Funk-Soul rythmique » (96 mesures) :
 *  - Platine A = socle Breakbeat / Hip-Hop organique, Platine B = voix Funk-Soul seule ;
 *  - dramaturgie : intro breakbeat/percussions 8 mes (M1–M8), Couplet 1 + Refrain 1 sur 24 mes
 *    (M9–M32), **micro-break percussif sec de 4 mes sans voix** (M33–M36 : batterie + basse),
 *    Couplet 2 + Refrain 2 sur 20 mes (M37–M56), **second micro-break de 4 mes** (M57–M60),
 *    Couplet 3 + Refrain 3 sur 12 mes (M61–M72), **pont aéré** 8 mes (M73–M80 : batterie + `other`
 *    filtré HPF 220 Hz, sans basse), Refrain final climax 8 mes (M81–M88), outro groove/piano 8 mes
 *    (M89–M96, LPF 1 400 Hz) ;
 *  - Vocal Pocket Funk : HP 115 Hz sur `B.vocals`, creux −3,0 dB @ 1 900 Hz (Q = 1,2) sur `A.other`
 *    pendant les couplets et refrains (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeBreakbeatFunkPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): BreakbeatFunkPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 97);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const FULL_BED: BreakbeatFunkBedStem[] = ['drums', 'bass', 'other'];
  const spec: {
    key: BreakbeatFunkSectionKey;
    label: string;
    bars: number;
    bed: BreakbeatFunkBedStem[];
    vocals: boolean;
    duckOther: boolean;
    filterA?: BreakbeatFunkFilter;
  }[] = [
    { key: 'intro', label: 'Intro breakbeat, percussions & scratchs', bars: BREAKBEAT_FUNK_RULE.introBars, bed: FULL_BED, vocals: false, duckOther: false },
    { key: 'cycle', label: 'Couplet 1 & refrain 1 — voix funk B', bars: BREAKBEAT_FUNK_RULE.cycle1Bars, bed: FULL_BED, vocals: true, duckOther: true },
    { key: 'micro-break', label: 'Micro-break percussif sec', bars: BREAKBEAT_FUNK_RULE.microBreakBars, bed: ['drums', 'bass'], vocals: false, duckOther: false },
    { key: 'cycle', label: 'Couplet 2 & refrain 2 — voix B', bars: BREAKBEAT_FUNK_RULE.cycle2Bars, bed: FULL_BED, vocals: true, duckOther: true },
    { key: 'micro-break', label: 'Micro-break percussif sec', bars: BREAKBEAT_FUNK_RULE.microBreakBars, bed: ['drums', 'bass'], vocals: false, duckOther: false },
    { key: 'cycle', label: 'Couplet 3 & refrain 3 (montée)', bars: BREAKBEAT_FUNK_RULE.cycle3Bars, bed: FULL_BED, vocals: true, duckOther: true },
    {
      key: 'bridge',
      label: 'Pont aéré piano & groove léger (sans basse)',
      bars: BREAKBEAT_FUNK_RULE.bridgeBars,
      bed: ['drums', 'other'],
      vocals: false,
      duckOther: false,
      filterA: {
        type: 'hpf',
        freqHz: BREAKBEAT_FUNK_RULE.bridgeHpfHz,
        rampBeats: BREAKBEAT_FUNK_RULE.bridgeHpfRampBeats,
      },
    },
    {
      key: 'climax',
      label: 'Climax — refrain final scat & soul',
      bars: BREAKBEAT_FUNK_RULE.climaxBars,
      bed: FULL_BED,
      vocals: true,
      duckOther: true,
      filterA: { type: 'none', freqHz: 16000, rampBeats: BREAKBEAT_FUNK_RULE.climaxResetRampBeats },
    },
    {
      key: 'outro',
      label: 'Outro groove & piano',
      bars: BREAKBEAT_FUNK_RULE.outroBars,
      bed: FULL_BED,
      vocals: false,
      duckOther: false,
      filterA: {
        type: 'lpf',
        freqHz: BREAKBEAT_FUNK_RULE.outroLpfHz,
        rampBeats: BREAKBEAT_FUNK_RULE.outroLpfRampBeats,
      },
    },
  ];

  const sections: BreakbeatFunkSection[] = [];
  let bar = 1;
  let cycleIndex = 0;
  let breakIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    let index = 0;
    if (item.key === 'cycle') index = ++cycleIndex;
    else if (item.key === 'micro-break') index = ++breakIndex;
    sections.push({
      key: item.key,
      label:
        item.key === 'cycle'
          ? `Cycle ${index} — ${item.label}`
          : item.key === 'micro-break'
            ? `Micro-break ${index} — ${item.label} (batterie + basse, sans voix)`
            : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      vocals: item.vocals,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const firstCycle = sections.find((x) => x.key === 'cycle')!;
  const breaks = sections.filter((x) => x.key === 'micro-break');
  const bridge = sections.find((x) => x.key === 'bridge')!;
  const climax = sections.find((x) => x.key === 'climax')!;
  const outro = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    vocalEntrySeconds: firstCycle.startSeconds,
    microBreak1Seconds: breaks[0]?.startSeconds ?? 0,
    microBreak2Seconds: breaks[1]?.startSeconds ?? 0,
    bridgeSeconds: bridge.startSeconds,
    climaxSeconds: climax.startSeconds,
    outroStartSeconds: outro.startSeconds,
    outroEndSeconds: outro.endSeconds,
    duckWindows,
    vocalHighpassHz: BREAKBEAT_FUNK_RULE.vocalHighpassHz,
    duckFreqHz: BREAKBEAT_FUNK_RULE.duckFreqHz,
    duckGainDb: BREAKBEAT_FUNK_RULE.duckGainDb,
    duckQ: BREAKBEAT_FUNK_RULE.duckQ,
  };
}

// ── ALC-403 : Soft-Rock / Pop 80s wall-of-sound × passation finale (102–112 BPM) ─────────────

/**
 * Constantes de la règle métier « SOFT-ROCK / POP 80s WALL-OF-SOUND × PASSATION FINALE » :
 *  - Platine A = socle Soft-Rock / Pop-Rock 80s complet (drums + bass + other) **avec `vocals`
 *    réservée au grand final** ; Platine B = voix principale (`vocals` seul) sur les deux premiers
 *    tiers ;
 *  - fenêtre de tempo 102–112 BPM, écart entre platines ≤ 4 % (Key Lock `preservesPitch = true`) ;
 *  - **harmonie majeure privilégiée** : socle en mode majeur (`*B`), même clé (0 pas) ou relative
 *    (`A ↔ B`) ; les deux titres doivent porter un refrain chanté fort (`A.vocals` ≥ 0,25) ;
 *  - dramaturgie « Hook-First & Finale Handover » (104 mesures) : ouverture **in medias res** sur le
 *    refrain de B dès M1 (`entryBar = 1`), cycles voix B (M9–M40 puis M41–M64), **sas instrumental
 *    pur** de 8 mesures sans aucune voix (M65–M72), **passation définitive** à `A.vocals` pour le
 *    grand final hymne (M73–M96) et l'outro en fondu (M97–M104, LPF 1 500 Hz) ;
 *  - **Vocal Pocket Wall-of-Sound** : passe-haut 115 Hz sur **les deux voix** (`A.vocals` et
 *    `B.vocals`) + creux −3,0 dB @ 2 000 Hz (Q = 1,2) sur `A.other` pendant les sections chantées ;
 *    **zéro chevauchement** entre `A.vocals` et `B.vocals`.
 *
 * ⚠️ ARBITRAGE DE PRÉCÉDENCE (ALC-403) : cette règle et le **pont caméo vocal** (ALC-393, 100–115 BPM)
 * partagent quatre axes identiques (tempo, même clé ou relatif, deux platines chantées, écart ≤ 4 %) ;
 * elles ne se distinguent que par le **mode** (majeure ici, libre côté caméo) — insuffisant, les deux
 * partitions de référence étant en majeur et dans l'intersection des fenêtres. La passation finale est
 * donc évaluée **AVANT** le pont caméo, ce qui déplace le cas de référence du caméo (104 BPM, socle
 * majeur, deux voix fortes : instrumental × voix B) vers cette règle. À arbitrer par l'utilisateur.
 */
export const SOFTROCK_HANDOVER_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 102,
  bpmMax: 112,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 4,
  /** Le socle (Platine A) doit être en mode MAJEUR (`*B`). */
  requireBedMajor: true,
  /** Les deux titres doivent porter un refrain chanté fort (`A.vocals` ≥ 0,25). */
  requireBothVoices: true,
  /** Ouverture in medias res sur le refrain 1 de B : M1–M8 (entryBar = 1). */
  hookBars: 8,
  /** Couplet 1 & double refrain de B : M9–M40. */
  cycle1Bars: 32,
  /** Couplet 2 & refrain climax de B : M41–M64. */
  cycle2Bars: 24,
  /** Sas pivot instrumental pur, sans aucune voix : M65–M72. */
  pivotBars: 8,
  /** Passation finale — hymne voix A seule : M73–M96. */
  finaleBars: 24,
  /** Outro hymne A & fondu doux : M97–M104. */
  outroBars: 8,
  /** Outro : LPF progressif sur le socle (fondu doux). */
  outroLpfHz: 1500,
  outroLpfRampBeats: 16,
  /** Vocal Pocket Wall-of-Sound : passe-haut sur les DEUX voix. */
  vocalHighpassHz: 115,
  /** Vocal Pocket Wall-of-Sound : creux sur `A.other` pendant les sections chantées. */
  duckFreqHz: 2000,
  duckGainDb: -3.0,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « wall-of-sound × passation finale ». */
export interface SoftrockHandoverCompatibility {
  /** Règle applicable : harmonie MAJEURE stricte, tempo dans la fenêtre avec écart ≤ 4 %, et les deux
   *  titres porteurs d'un refrain chanté fort. */
  eligible: boolean;
  /** Même clé Camelot exacte (10B ↔ 10B). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 10B ↔ 10A). */
  relative: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Le socle (Platine A) est-il en mode majeur ? */
  bedMajor: boolean;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-403 — verdict de compatibilité de la règle Soft-Rock / Pop 80s wall-of-sound × passation
 * finale : **harmonie majeure stricte** (socle majeur `*B`, même clé 0 pas ou relative `A ↔ B`) et
 * tempo des deux platines dans 102–112 BPM avec un écart ≤ 4 % autour du tempo maître (Platine A).
 * Le contrôle d'activité vocale des deux titres vit dans le routeur de spécialité. Décision PURE.
 */
export function evaluateSoftrockHandoverCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): SoftrockHandoverCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const bedMajor = !!keyA && keyA.endsWith('B');
  const tonalOk = (sameKey || relative) && (!SOFTROCK_HANDOVER_RULE.requireBedMajor || bedMajor);
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= SOFTROCK_HANDOVER_RULE.bpmMin && v <= SOFTROCK_HANDOVER_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= SOFTROCK_HANDOVER_RULE.tempoTolerancePct + 1e-9; // borne 4 % EXACTE (flottants)
  const eligible = tonalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const modeTxt = SOFTROCK_HANDOVER_RULE.requireBedMajor
    ? bedMajor
      ? 'socle majeur'
      : 'socle NON majeur'
    : '';
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${SOFTROCK_HANDOVER_RULE.bpmMin}–${SOFTROCK_HANDOVER_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `WALL-OF-SOUND HANDOVER — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle applicable (socle soft-rock 80s, voix B sur deux tiers, passation finale à A.vocals).`
    : `WALL-OF-SOUND HANDOVER — ${keyTxt}, ${modeTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    camelotRing: rel ? rel.ring : null,
    bedMajor,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « hook-first & finale handover ». */
export type SoftrockHandoverSectionKey = 'hook' | 'cycle' | 'pivot' | 'finale' | 'outro';

/** Stems du socle A (Soft-Rock / Pop-Rock 80s) audibles dans une section. */
export type SoftrockHandoverBedStem = 'drums' | 'bass' | 'other' | 'vocals';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface SoftrockHandoverFilter {
  type: 'none' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Qui chante dans une section — jamais les deux à la fois. */
export type SoftrockHandoverVoice = 'A' | 'B' | 'none';

/** Une section mesurée du plan wall-of-sound handover. */
export interface SoftrockHandoverSection {
  key: SoftrockHandoverSectionKey;
  /** Libellé lisible (« Passation finale — hymne voix A »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: SoftrockHandoverBedStem[];
  /** Voix active dans la section (`none` pour le sas instrumental pur). */
  voice: SoftrockHandoverVoice;
  /** Creux « Vocal Pocket Wall-of-Sound » actif sur `A.other` (section chantée). */
  duckOther: boolean;
  /** Passe-haut appliqué à la voix active (115 Hz sur les deux voix). */
  vocalHighpassHz?: number;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: SoftrockHandoverFilter;
}

export interface SoftrockHandoverPlan {
  /** Socle Soft-Rock / Pop-Rock 80s complet (drums + bass + other, + `vocals` au final). */
  bedDeck: 'A';
  /** Voix principale des deux premiers tiers (vocals seul). */
  vocalDeck: 'B';
  /** Voix réservée au grand final (socle A). */
  finaleVoiceDeck: 'A';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 4 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: SoftrockHandoverSection[];
  /** Temps 1 de M1 — ouverture in medias res : la voix B attaque au premier temps. */
  hookSeconds: number;
  /** Temps 1 de M65 — sas pivot instrumental (aucune voix). */
  pivotSeconds: number;
  /** Temps 1 de M73 — passation finale : `A.vocals` prend le relais définitivement. */
  handoverSeconds: number;
  /** Temps 1 de M97 — outro hymne A & fondu doux. */
  outroStartSeconds: number;
  /** Fin de la partition (M104), bornée à la durée du socle. */
  endSeconds: number;
  /** Fenêtres de ducking de `A.other` (sections chantées : B puis A). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-403 — plan pur du « Soft-Rock / Pop 80s wall-of-sound × passation finale » (104 mesures) :
 *  - **hook-first** : ouverture in medias res sur le refrain 1 de B, `entryBar = 1` (M1–M8) ;
 *  - cycles voix B : Couplet 1 + double refrain 32 mes (M9–M40), Couplet 2 + refrain climax 24 mes
 *    (M41–M64) ;
 *  - **sas pivot** 8 mes (M65–M72) : socle complet, **aucune voix** (solo instrumental pur) ;
 *  - **passation finale** : `A.vocals` seule pour l'hymne 24 mes (M73–M96) puis l'outro en fondu
 *    (M97–M104, LPF 1 500 Hz) — **zéro chevauchement** avec `B.vocals` ;
 *  - Vocal Pocket Wall-of-Sound : HP 115 Hz sur la voix active, creux −3,0 dB @ 2 000 Hz (Q = 1,2)
 *    sur `A.other` pendant les sections chantées (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeSoftrockHandoverPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): SoftrockHandoverPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 107);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));
  const HP = SOFTROCK_HANDOVER_RULE.vocalHighpassHz;

  const BED_BASE: SoftrockHandoverBedStem[] = ['drums', 'bass', 'other'];
  const BED_FINALE: SoftrockHandoverBedStem[] = ['drums', 'bass', 'other', 'vocals'];
  const spec: {
    key: SoftrockHandoverSectionKey;
    label: string;
    bars: number;
    bed: SoftrockHandoverBedStem[];
    voice: SoftrockHandoverVoice;
    filterA?: SoftrockHandoverFilter;
  }[] = [
    { key: 'hook', label: 'Ouverture in medias res — refrain 1 voix B', bars: SOFTROCK_HANDOVER_RULE.hookBars, bed: BED_BASE, voice: 'B' },
    { key: 'cycle', label: 'Couplet 1 & double refrain — voix B', bars: SOFTROCK_HANDOVER_RULE.cycle1Bars, bed: BED_BASE, voice: 'B' },
    { key: 'cycle', label: 'Couplet 2 & refrain climax — voix B', bars: SOFTROCK_HANDOVER_RULE.cycle2Bars, bed: BED_BASE, voice: 'B' },
    { key: 'pivot', label: 'Sas pivot — solo instrumental A, sans aucune voix', bars: SOFTROCK_HANDOVER_RULE.pivotBars, bed: BED_BASE, voice: 'none' },
    { key: 'finale', label: 'Passation finale — hymne voix A seule', bars: SOFTROCK_HANDOVER_RULE.finaleBars, bed: BED_FINALE, voice: 'A' },
    {
      key: 'outro',
      label: 'Outro hymne A & fondu doux',
      bars: SOFTROCK_HANDOVER_RULE.outroBars,
      bed: BED_FINALE,
      voice: 'A',
      filterA: {
        type: 'lpf',
        freqHz: SOFTROCK_HANDOVER_RULE.outroLpfHz,
        rampBeats: SOFTROCK_HANDOVER_RULE.outroLpfRampBeats,
      },
    },
  ];

  const sections: SoftrockHandoverSection[] = [];
  let bar = 1;
  let cycleIndex = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    const index = item.key === 'cycle' ? ++cycleIndex : 0;
    sections.push({
      key: item.key,
      label: item.key === 'cycle' ? `Cycle ${index} — ${item.label}` : item.label,
      index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      voice: item.voice,
      duckOther: item.voice !== 'none',
      ...(item.voice !== 'none' ? { vocalHighpassHz: HP } : {}),
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const pivot = sections.find((x) => x.key === 'pivot')!;
  const finale = sections.find((x) => x.key === 'finale')!;
  const outro = sections[sections.length - 1];
  const duckWindows = sections
    .filter((x) => x.duckOther)
    .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds }));

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    finaleVoiceDeck: 'A',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    hookSeconds: sections[0].startSeconds,
    pivotSeconds: pivot.startSeconds,
    handoverSeconds: finale.startSeconds,
    outroStartSeconds: outro.startSeconds,
    endSeconds: outro.endSeconds,
    duckWindows,
    vocalHighpassHz: SOFTROCK_HANDOVER_RULE.vocalHighpassHz,
    duckFreqHz: SOFTROCK_HANDOVER_RULE.duckFreqHz,
    duckGainDb: SOFTROCK_HANDOVER_RULE.duckGainDb,
    duckQ: SOFTROCK_HANDOVER_RULE.duckQ,
  };
}

// ── ALC-404 : Funk-Pop 80s × Hip-Hop / Rap 90s (appel-réponse & dance break, 112–120 BPM) ────

/**
 * Constantes de la règle métier « FUNK-POP 80s × HIP-HOP / RAP 90s (APPEL-RÉPONSE & DANCE BREAK) » :
 *  - Platine A = socle Funk-Pop 80s binaire (drums + bass + other) **avec interventions ponctuelles
 *    de `A.vocals` en appel-réponse** sur les hooks/refrains ; Platine B = voix Rap/Hip-Hop + refrains
 *    chantés (`vocals` seul) ;
 *  - fenêtre de tempo 112–120 BPM, écart entre platines ≤ **7 %** (Key Lock `preservesPitch = true`) ;
 *  - **harmonie large** : même clé (0 pas), quinte voisine (±1 pas) ou relative (`A ↔ B`) ;
 *  - dramaturgie « Hook-Substitution & Dance Break » (104 mesures) : intro groove Funk-Pop 8 mes,
 *    bloc appel-réponse (A.vocals × B.vocals) puis refrain 1, couplets rap isolés sur groove sec,
 *    **dance break percussif allégé sans `A.other`**, climax 24 mes, outro appel-réponse en chute ;
 *  - **Vocal Pocket Rap/Funk** : passe-haut 115 Hz sur `B.vocals` + creux −3,5 dB @ 1 950 Hz
 *    (Q = 1,2) sur `A.other` **pendant les couplets rap** (intelligibilité du flow).
 *
 * ARCHÉTYPE : cette règle est une **appel-réponse** au sens de `call-response` — seule famille
 * d'archétype qui autorise `A.vocals` et `B.vocals` simultanées (cf. doctrine DANOE). L'alternance
 * fine à l'intérieur d'un bloc est portée par le relais 1 mesure/1 mesure existant (ALC-330) ; au
 * niveau du plan, les blocs d'appel-réponse portent donc `voice: 'both'`.
 */
export const FUNKPOP_HIPHOP_RULE = {
  /** Fenêtre de tempo de la règle (BPM). */
  bpmMin: 112,
  bpmMax: 120,
  /** Écart de tempo maximal toléré entre les deux platines (%). */
  tempoTolerancePct: 7,
  /** Écart harmonique maximal toléré sur la roue Camelot (0 = même clé, 1 = quinte voisine). */
  camelotIntervalMax: 1,
  /** Intro groove Funk-Pop 80s : M1–M8. */
  introBars: 8,
  /** Hook appel-réponse détourné & refrain 1 : M9–M24. */
  hookBars: 16,
  /** Couplet rap isolé sur groove sec : couplets de 16 mesures. */
  rapVerseBars: 16,
  /** Refrain contrapuntique : 8 mesures. */
  refrainBars: 8,
  /** Dance break percussif allégé : M65–M72 (drums + bass seuls). */
  danceBreakBars: 8,
  /** Dance break : passe-haut sur le socle (retrait des harmonies `other`). */
  danceBreakHpfHz: 200,
  danceBreakHpfRampBeats: 4,
  /** Climax : remise à plat du filtre du socle. */
  climaxResetRampBeats: 1,
  /** Climax — refrain 3, couplet 3 & refrain final : M73–M96. */
  climaxBars: 24,
  /** Outro appel-réponse & chute propre : M97–M104. */
  outroBars: 8,
  outroLpfHz: 1500,
  outroLpfRampBeats: 16,
  /** Vocal Pocket Rap/Funk : passe-haut sur la voix B. */
  vocalHighpassHz: 115,
  /** Vocal Pocket Rap/Funk : creux sur `A.other` pendant les couplets rap. */
  duckFreqHz: 1950,
  duckGainDb: -3.5,
  duckQ: 1.2,
} as const;

/** Compatibilité de deux platines pour la règle « Funk-Pop 80s × Rap 90s ». */
export interface FunkpopHiphopCompatibility {
  /** Règle applicable : harmonie dans ±1 pas (ou relative) ET tempo dans la fenêtre avec écart ≤ 7 %. */
  eligible: boolean;
  /** Même clé Camelot exacte (1B ↔ 1B). */
  sameKey: boolean;
  /** Clé relative (même numéro, mode opposé : 1B ↔ 1A). */
  relative: boolean;
  /** Clé à la quinte voisine (±1 pas, non relative). */
  neighbor: boolean;
  /** Écart en pas sur la roue Camelot (null si une clé est absente ou illisible). */
  camelotRing: number | null;
  /** Écart de tempo absolu (%) — `Infinity` si un BPM manque. */
  tempoDeltaPct: number;
  /** Tempo maître (Platine A, socle) en BPM, 0 s'il est inconnu. */
  bpmMaster: number;
  /** Justification lisible du verdict. */
  reason: string;
}

/**
 * ALC-404 — verdict de compatibilité de la règle Funk-Pop 80s × Hip-Hop / Rap 90s : harmonie **large**
 * (même clé, quinte voisine ±1 pas, ou relative `A ↔ B`) et tempo des deux platines dans 112–120 BPM
 * avec un écart ≤ **7 %** autour du tempo maître (Platine A). Aucune exigence de mode. Décision PURE.
 */
export function evaluateFunkpopHiphopCompatibility(input: {
  bpmA?: number | null;
  bpmB?: number | null;
  camelotA?: string | null;
  camelotB?: string | null;
}): FunkpopHiphopCompatibility {
  const safeBpm = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  const bpmA = safeBpm(input.bpmA);
  const bpmB = safeBpm(input.bpmB);
  const keyA = strictCamelotKey(input.camelotA);
  const keyB = strictCamelotKey(input.camelotB);
  const rel = keyA && keyB ? relationFrom(parseCamelot(keyA), parseCamelot(keyB)) : null;
  const sameKey = !!rel && rel.ring === 0 && !rel.rel;
  const relative = !!rel && rel.rel;
  const neighbor = !!rel && rel.ring === 1 && !rel.rel;
  const intervalOk = !!rel && rel.ring <= FUNKPOP_HIPHOP_RULE.camelotIntervalMax;
  const tempoDeltaPct =
    bpmA > 0 && bpmB > 0 ? Math.abs(((bpmB - bpmA) / bpmA) * 100) : Number.POSITIVE_INFINITY;
  const inWindow = (v: number) => v >= FUNKPOP_HIPHOP_RULE.bpmMin && v <= FUNKPOP_HIPHOP_RULE.bpmMax;
  const tempoOk =
    inWindow(bpmA) &&
    inWindow(bpmB) &&
    tempoDeltaPct <= FUNKPOP_HIPHOP_RULE.tempoTolerancePct + 1e-9; // borne 7 % EXACTE (flottants)
  const eligible = intervalOk && tempoOk;
  const deltaTxt = Number.isFinite(tempoDeltaPct) ? `${tempoDeltaPct.toFixed(2)} %` : '—';
  const keyTxt = !keyA || !keyB
    ? 'clé inconnue'
    : sameKey
      ? `même clé ${keyA}`
      : relative
        ? `clé relative ${keyA} ↔ ${keyB}`
        : neighbor
          ? `quinte voisine (${keyA} ↔ ${keyB}, 1 pas)`
          : `clés écartées (${keyA} ↔ ${keyB}, ${rel ? rel.ring : '?'} pas)`;
  const tempoTxt =
    bpmA > 0 && bpmB > 0
      ? `tempo ${bpmA.toFixed(1)} / ${bpmB.toFixed(1)} BPM (écart ${deltaTxt}, fenêtre ${FUNKPOP_HIPHOP_RULE.bpmMin}–${FUNKPOP_HIPHOP_RULE.bpmMax})`
      : 'tempo inconnu';
  const reason = eligible
    ? `FUNK-POP × RAP — ${keyTxt}, ${tempoTxt} : règle applicable (socle Funk-Pop 80s, flow rap en appel-réponse, dance break percussif).`
    : `FUNK-POP × RAP — ${keyTxt}, ${tempoTxt} : règle non applicable.`;
  return {
    eligible,
    sameKey,
    relative,
    neighbor,
    camelotRing: rel ? rel.ring : null,
    tempoDeltaPct,
    bpmMaster: bpmA,
    reason,
  };
}

/** Chapitre de la dramaturgie « hook-substitution & dance break ». */
export type FunkpopHiphopSectionKey =
  | 'intro'
  | 'hook'
  | 'rap-verse'
  | 'refrain'
  | 'dance-break'
  | 'climax'
  | 'outro';

/** Stems du socle A (Funk-Pop 80s binaire) audibles dans une section. */
export type FunkpopHiphopBedStem = 'drums' | 'bass' | 'other' | 'vocals';

/** Filtre de socle appliqué à une section (`filterA` de la partition). */
export interface FunkpopHiphopFilter {
  type: 'none' | 'hpf' | 'lpf';
  freqHz: number;
  rampBeats: number;
}

/** Qui chante dans une section — `both` uniquement pour les blocs d'appel-réponse. */
export type FunkpopHiphopVoice = 'A' | 'B' | 'both' | 'none';

/** Une section mesurée du plan Funk-Pop × Rap. */
export interface FunkpopHiphopSection {
  key: FunkpopHiphopSectionKey;
  /** Libellé lisible (« Couplet 1 rap isolé sur groove sec »…). */
  label: string;
  index: number;
  startBar: number;
  endBar: number;
  startSeconds: number;
  endSeconds: number;
  /** Stems du socle A ouverts (les autres sont muets). */
  bed: FunkpopHiphopBedStem[];
  /** Voix active(s) dans la section. */
  voice: FunkpopHiphopVoice;
  /** L'appel-réponse A.vocals × B.vocals est ouvert (archétype `call-response` requis). */
  callResponse: boolean;
  /** Creux « Vocal Pocket Rap/Funk » actif sur `A.other` (couplets rap). */
  duckOther: boolean;
  /** Filtre du socle A sur cette section (absent = bypass neutre). */
  filterA?: FunkpopHiphopFilter;
}

export interface FunkpopHiphopPlan {
  /** Socle Funk-Pop 80s binaire (drums + bass + other). */
  bedDeck: 'A';
  /** Voix Rap/Hip-Hop + refrains chantés (vocals seul). */
  vocalDeck: 'B';
  /** Platine qui double la voix B en appel-réponse sur les hooks/refrains. */
  responseDeck: 'A';
  bpmMaster: number;
  measureSeconds: number;
  /** Facteur de lecture de la voix B (1 ± 7 %, `preservesPitch = true`). */
  vocalPlaybackRate: number;
  sections: FunkpopHiphopSection[];
  /** Temps 1 de M9 — entrée de la voix B (hook appel-réponse). */
  hookSeconds: number;
  /** Temps 1 de M25 — premier couplet rap isolé. */
  rapVerse1Seconds: number;
  /** Temps 1 de M49 — second couplet rap isolé. */
  rapVerse2Seconds: number;
  /** Temps 1 de M65 — dance break percussif allégé. */
  danceBreakSeconds: number;
  /** Temps 1 de M73 — climax. */
  climaxSeconds: number;
  /** Temps 1 de M97 — outro appel-réponse. */
  outroStartSeconds: number;
  /** Fin de la partition (M104), bornée à la durée du socle. */
  endSeconds: number;
  /** Fenêtres de ducking de `A.other` (couplets rap). */
  duckWindows: { startSeconds: number; endSeconds: number }[];
  /** Fenêtres d'appel-réponse ouvert (A.vocals × B.vocals). */
  callResponseWindows: { startSeconds: number; endSeconds: number }[];
  vocalHighpassHz: number;
  duckFreqHz: number;
  duckGainDb: number;
  duckQ: number;
}

/**
 * ALC-404 — plan pur du « Funk-Pop 80s × Hip-Hop / Rap 90s » (104 mesures) :
 *  - intro groove Funk-Pop 8 mes (M1–M8) ;
 *  - **hook appel-réponse détourné & refrain 1** 16 mes (M9–M24) — `A.vocals` et `B.vocals` ouvertes
 *    (archétype `call-response`) ;
 *  - **couplet 1 rap isolé sur groove sec** 16 mes (M25–M40) — `A.vocals` coupée, creux actif ;
 *  - refrain 2 contrapuntique 8 mes (M41–M48) ; couplet 2 rap 16 mes (M49–M64, creux actif) ;
 *  - **dance break percussif allégé** 8 mes (M65–M72) — batterie + basse seules, HPF 200 Hz ;
 *  - climax refrain 3 + couplet 3 + refrain final 24 mes (M73–M96) ; outro appel-réponse 8 mes
 *    (M97–M104, LPF 1 500 Hz).
 *  - Vocal Pocket Rap/Funk : HP 115 Hz sur `B.vocals`, creux −3,5 dB @ 1 950 Hz (Q = 1,2) sur
 *    `A.other` **pendant les couplets rap** (`duckWindows`).
 * Repli garanti : jamais `null`, jamais `NaN`, secondes bornées à la durée du socle.
 */
export function computeFunkpopHiphopPlan(input: {
  bpmMaster: number;
  bpmVocal: number;
  bedFirstDownbeatSeconds?: number;
  bedDurationSeconds: number;
}): FunkpopHiphopPlan {
  const safe = (n: number, d: number) => (Number.isFinite(n) && n > 0 ? n : d);
  const bpmMaster = safe(input.bpmMaster, 115.5);
  const bpmVocal = safe(input.bpmVocal, bpmMaster);
  const measureSeconds = 4 * (60 / bpmMaster);
  const fdb = Number.isFinite(input.bedFirstDownbeatSeconds)
    ? Math.max(0, input.bedFirstDownbeatSeconds ?? 0)
    : 0;
  const dur = Math.max(0, input.bedDurationSeconds || 0);
  const barStart = (bar: number) => fdb + (bar - 1) * measureSeconds;
  const clampT = (t: number) => (dur > 0 ? Math.min(dur, Math.max(0, t)) : Math.max(0, t));

  const BED = FUNKPOP_HIPHOP_RULE;
  const FULL: FunkpopHiphopBedStem[] = ['drums', 'bass', 'other'];
  const WITH_A_VOCALS: FunkpopHiphopBedStem[] = ['drums', 'bass', 'other', 'vocals'];
  const spec: {
    key: FunkpopHiphopSectionKey;
    label: string;
    bars: number;
    bed: FunkpopHiphopBedStem[];
    voice: FunkpopHiphopVoice;
    callResponse: boolean;
    duckOther: boolean;
    filterA?: FunkpopHiphopFilter;
  }[] = [
    { key: 'intro', label: 'Intro groove Funk-Pop 80s', bars: BED.introBars, bed: FULL, voice: 'none', callResponse: false, duckOther: false },
    { key: 'hook', label: 'Hook appel-réponse détourné & refrain 1', bars: BED.hookBars, bed: WITH_A_VOCALS, voice: 'both', callResponse: true, duckOther: false },
    { key: 'rap-verse', label: 'Couplet 1 rap isolé sur groove sec', bars: BED.rapVerseBars, bed: FULL, voice: 'B', callResponse: false, duckOther: true },
    { key: 'refrain', label: 'Refrain 2 contrapuntique', bars: BED.refrainBars, bed: WITH_A_VOCALS, voice: 'both', callResponse: true, duckOther: false },
    { key: 'rap-verse', label: 'Couplet 2 rap continu', bars: BED.rapVerseBars, bed: FULL, voice: 'B', callResponse: false, duckOther: true },
    {
      key: 'dance-break',
      label: 'Dance break percussif allégé (drums + bass, sans harmonies)',
      bars: BED.danceBreakBars,
      bed: ['drums', 'bass'],
      voice: 'B',
      callResponse: false,
      duckOther: false,
      filterA: { type: 'hpf', freqHz: BED.danceBreakHpfHz, rampBeats: BED.danceBreakHpfRampBeats },
    },
    {
      key: 'climax',
      label: 'Climax — refrain 3, couplet 3 & refrain final',
      bars: BED.climaxBars,
      bed: WITH_A_VOCALS,
      voice: 'both',
      callResponse: true,
      duckOther: false,
      filterA: { type: 'none', freqHz: 16000, rampBeats: BED.climaxResetRampBeats },
    },
    {
      key: 'outro',
      label: 'Outro appel-réponse & chute propre',
      bars: BED.outroBars,
      bed: WITH_A_VOCALS,
      voice: 'both',
      callResponse: true,
      duckOther: false,
      filterA: { type: 'lpf', freqHz: BED.outroLpfHz, rampBeats: BED.outroLpfRampBeats },
    },
  ];

  const sections: FunkpopHiphopSection[] = [];
  let bar = 1;
  let index = 0;
  for (const item of spec) {
    const startBar = bar;
    const endBar = bar + item.bars - 1;
    sections.push({
      key: item.key,
      label: item.label,
      index: ++index,
      startBar,
      endBar,
      startSeconds: clampT(barStart(startBar)),
      endSeconds: clampT(barStart(endBar + 1)),
      bed: [...item.bed],
      voice: item.voice,
      callResponse: item.callResponse,
      duckOther: item.duckOther,
      ...(item.filterA ? { filterA: item.filterA } : {}),
    });
    bar = endBar + 1;
  }

  const first = (k: FunkpopHiphopSectionKey) => sections.find((x) => x.key === k)!;
  const rapVerses = sections.filter((x) => x.key === 'rap-verse');
  const outro = sections[sections.length - 1];

  return {
    bedDeck: 'A',
    vocalDeck: 'B',
    responseDeck: 'A',
    bpmMaster,
    measureSeconds,
    vocalPlaybackRate: bpmMaster / bpmVocal,
    sections,
    hookSeconds: first('hook').startSeconds,
    rapVerse1Seconds: rapVerses[0]?.startSeconds ?? 0,
    rapVerse2Seconds: rapVerses[1]?.startSeconds ?? 0,
    danceBreakSeconds: first('dance-break').startSeconds,
    climaxSeconds: first('climax').startSeconds,
    outroStartSeconds: outro.startSeconds,
    endSeconds: outro.endSeconds,
    duckWindows: sections.filter((x) => x.duckOther).map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds })),
    callResponseWindows: sections
      .filter((x) => x.callResponse)
      .map((x) => ({ startSeconds: x.startSeconds, endSeconds: x.endSeconds })),
    vocalHighpassHz: BED.vocalHighpassHz,
    duckFreqHz: BED.duckFreqHz,
    duckGainDb: BED.duckGainDb,
    duckQ: BED.duckQ,
  };
}

const VOCAL_SIGNIFICANT = 0.25;
const VOCAL_QUASI_NULL = 0.12;

/**
 * ALC-242 : recommande la recette `INST A + VOIX B` / `VOIX A + INST B` à partir de la télémétrie
 * HTDemucs des deux platines :
 *  - si une seule platine possède un chant significatif (`≥ 0.25` vs `< 0.12`) → recette orientée ;
 *  - sinon (deux voix, ou deux quasi-instrumentaux) → meilleur contraste
 *    `vocal_activity_ratio − 0.4 × mid_congestion_score` (voix la plus présente + instrumental au
 *    plus faible encombrement médium 1–3 kHz) ;
 *  - bascule automatique sur le profil `'ost-cinema'` si l'une des pistes est de genre OST.
 */
export function recommendMashupRecipe(
  a: MashupStemsMeta | null,
  b: MashupStemsMeta | null
): MashupRecipeRecommendation | null {
  if (!a || !b) return null;
  const aV = Math.max(0, Math.min(1, a.vocalActivityRatio));
  const bV = Math.max(0, Math.min(1, b.vocalActivityRatio));
  const pct = (v: number) => `${Math.round(v * 100)} %`;
  // Règle métier Crossover OST × OST : aucune voix dominante SUR LES DEUX platines ET au moins une
  // bande originale → routage complémentaire des stems (Platine Rythmique = drums+bass+other,
  // Platine Thème = other seul) + creux EQ −3 dB @ 1.5 kHz sur le other de la Platine Rythmique.
  if (
    aV < VOCAL_QUASI_NULL &&
    bV < VOCAL_QUASI_NULL &&
    (genreHintsOstCinema(a.genre) || genreHintsOstCinema(b.genre))
  ) {
    const aDr = Number.isFinite(a.drumsRms) ? a.drumsRms! : -1;
    const bDr = Number.isFinite(b.drumsRms) ? b.drumsRms! : -1;
    const rhythm: 'A' | 'B' = bDr > aDr ? 'B' : 'A';
    const theme: 'A' | 'B' = rhythm === 'A' ? 'B' : 'A';
    return {
      mode: 'crossover',
      profile: 'ost-cinema',
      crossover: { rhythm, theme },
      reason:
        `CROSSOVER OST × OST — aucune voix dominante (A ${pct(aV)} · B ${pct(bV)}) + bande originale : ` +
        `Platine ${rhythm} = Rythmique (drums + bass + other), Platine ${theme} = Thème (other seul) ; ` +
        `creux EQ -3 dB @ 1.5 kHz (Q=1.0) sur le other de la Platine ${rhythm}.`,
    };
  }
  // Règles métier Genres (ALC-282/283) : la platine « groove » (Hip-Hop électro/house) devient le
  // SOCLE RYTHMIQUE (drums + bass + other, Key Lock), l'autre (Rock/Pop/Funk/Disco) porte la voix.
  // ⑤-1 Funk/Pop 80s × Electro-House / Nu-Disco (ALC-283).
  {
    const aE = isElectroHouseGenreHint(a.genre);
    const bE = isElectroHouseGenreHint(b.genre);
    const aF = isFunk80sGenreHint(a.genre);
    const bF = isFunk80sGenreHint(b.genre);
    if ((aE && bF) || (bE && aF)) {
      return {
        mode: aE ? 'instA_vocB' : 'vocA_instB',
        profile: 'standard',
        reason:
          `FUNK/POP 80S × ELECTRO-HOUSE / NU-DISCO — platine ${aE ? 'A' : 'B'} = SOCLE electro (drums + bass + other), ` +
          `platine ${bE ? 'B' : 'A'} = VOIX (acapella) ; break harmonique other seul M17-M24, Drop 1, ` +
          `Pont, Drop 2 Climax (M57), outro electro 16 mes ; Vocal Pocket HPF 115 Hz + creux -3.5 dB @ 2 100 Hz (Q 1.2).`,
      };
    }
  }
  // ④-1 Genre-Flip Hymnes Rock/Pop × Beat Hip-Hop / Boom-Bap (ALC-282 moteur / ALC-283 archétype).
  {
    const aHip = isHipHopGenreHint(a.genre);
    const bHip = isHipHopGenreHint(b.genre);
    const aPR = isPopGenreHint(a.genre) || isRockGenreHint(a.genre);
    const bPR = isPopGenreHint(b.genre) || isRockGenreHint(b.genre);
    if ((aHip && bPR) || (bHip && aPR)) {
      return {
        mode: aHip ? 'instA_vocB' : 'vocA_instB',
        profile: 'standard',
        reason:
          `GENRE-FLIP ROCK/HIP-HOP — hymne ${bPR && aHip ? 'Rock/Pop' : 'Rock/Pop'} × beat Hip-Hop/Boom-Bap : ` +
          `platine ${aHip ? 'A' : 'B'} = SOCLE rythmique (drums + bass + other, Key Lock), platine ` +
          `${bHip ? 'B' : 'A'} = VOIX (acapella) ; intro 8 mesures beat seul, entrée voix M9, climaz ` +
          `other vocal M47, outro beat seul ; Vocal Pocket high-pass 115 Hz + creux -3.5 dB @ 2 kHz (Q 1.2).`,
      };
    }
  }
  let mode: 'instA_vocB' | 'vocA_instB';
  let reason: string;
  if (aV >= VOCAL_SIGNIFICANT && bV < VOCAL_QUASI_NULL) {
    mode = 'vocA_instB';
    reason = `Chant significatif sur A (${pct(aV)}) vs B quasi instrumental (${pct(bV)}) — recommandé : VOIX A + INST B`;
  } else if (bV >= VOCAL_SIGNIFICANT && aV < VOCAL_QUASI_NULL) {
    mode = 'instA_vocB';
    reason = `Chant significatif sur B (${pct(bV)}) vs A quasi instrumental (${pct(aV)}) — recommandé : INST A + VOIX B`;
  } else {
    // Les deux platines chantent (ou les deux sont quasi-instrumentales) → contraste optimal.
    const scoreInstA = aV - 0.4 * a.midCongestionScore; // A en instrumental
    const scoreInstB = bV - 0.4 * b.midCongestionScore; // B en instrumental
    mode = scoreInstB >= scoreInstA ? 'instA_vocB' : 'vocA_instB';
    const instCong = mode === 'instA_vocB' ? a.midCongestionScore : b.midCongestionScore;
    reason =
      `Les deux platines sont chantées — meilleur contraste (voix la plus présente + instrumental ` +
      `1–3 kHz le moins dense, congestion ${((instCong * 100) | 0)} %) — recommandé : ${
        mode === 'instA_vocB' ? 'INST A + VOIX B' : 'VOIX A + INST B'
      }`;
  }
  const profile: 'standard' | 'ost-cinema' =
    genreHintsOstCinema(a.genre) || genreHintsOstCinema(b.genre) ? 'ost-cinema' : 'standard';
  if (profile === 'ost-cinema') {
    reason += ' · Profil OST/Cinéma (bande originale détectée)';
  }
  return { mode, profile, reason };
}

/**
 * ALC-231 : plan de déclenchement du mashup « Profil OST / Cinéma ».
 * Associe une bande originale instrumentale (OST) et un vocal pop/ballade :
 *  1. Profil énergétique de l'OST (other + drums, fenêtres de 4 mesures) → zone calme + climax.
 *  2. Segmentation structurelle du vocal (couplet via detectFirstVocalEntrySeconds, refrain = fenêtre
 *     8 mesures de densité vocale maximale ≥ 0.80×pic).
 *  3. Rétro-calage par ancrage de climax : `ostEntrySeconds = max(calmStart, quantize(climax − ΔT_voc))`
 *     avec `ΔT_voc = max(0, chorus − verse)` — le refrain vocal tombe sur le climax orchestral.
 * Repli GARANTI (jamais null, jamais NaN/Infinity) même pour une OST 100 % instrumentale.
 */
export function computeOstVocalMashupPlan(
  ost: {
    other: Float32Array;
    drums: Float32Array;
    vocals: Float32Array;
    durationSeconds: number;
    bpm: number;
    gridOffsetMs: number;
  },
  vocal: {
    vocals: Float32Array;
    durationSeconds: number;
    bpm: number;
    gridOffsetMs: number;
  }
): OstVocalMashupPlan {
  const dur = Number.isFinite(ost.durationSeconds) && ost.durationSeconds > 0 ? ost.durationSeconds : 120;
  const vDur = Number.isFinite(vocal.durationSeconds) && vocal.durationSeconds > 0 ? vocal.durationSeconds : 120;
  const beat = 60 / (ost.bpm > 0 ? ost.bpm : 120);
  const offset = (ost.gridOffsetMs || 0) / 1000;
  const clampSec = (t: number, d: number) => (Number.isFinite(t) ? Math.min(d, Math.max(0, t)) : 0);

  // Quantification sur le temps fort (downbeat) de la grille OST.
  const quantize = (t: number): number => {
    if (!Number.isFinite(t)) return offset;
    const k = Math.round((t - offset) / beat);
    return Math.max(0, offset + k * beat);
  };

  // ── 1) Profilage énergétique de l'OST (other + drums), fenêtre [from, to) en secondes ──
  const em = (fromSec: number, toSec: number): number => {
    const bins = Math.min(ost.other.length, ost.drums.length);
    if (!bins || !(dur > 0)) return 0;
    const i0 = Math.max(0, Math.floor((fromSec / dur) * bins));
    const i1 = Math.min(bins, Math.max(i0 + 1, Math.ceil((toSec / dur) * bins)));
    let sum = 0;
    for (let i = i0; i < i1; i++) sum += ((ost.other[i] || 0) + (ost.drums[i] || 0)) * 0.5;
    return i1 - i0 > 0 ? sum / (i1 - i0) : 0;
  };

  const win4 = 4 * 4 * beat; // 4 mesures
  const win8 = 2 * win4; // 8 mesures

  // calmStartSeconds : première fenêtre de 8 mesures d'énergie moyenne ∈ [0.15, 0.45].
  let calmStartSeconds = 0;
  const nWin8 = Math.max(0, Math.floor(dur / win8));
  for (let w = 0; w <= nWin8; w++) {
    const s = w * win8;
    const e = em(s, Math.min(dur, s + win8));
    if (e >= 0.15 && e <= 0.45) {
      calmStartSeconds = quantize(s);
      break;
    }
  }

  // climaxSeconds : première fenêtre de 4 mesures Em ≥ 0.75, sinon pic global d'énergie.
  let climaxIdx = -1;
  let peakE = -1;
  let peakIdx = 0;
  const nWin4 = Math.max(0, Math.floor(dur / win4));
  for (let w = 0; w <= nWin4; w++) {
    const s = w * win4;
    const e = em(s, Math.min(dur, s + win4));
    if (e > peakE) {
      peakE = e;
      peakIdx = w;
    }
    if (climaxIdx < 0 && e >= 0.75) climaxIdx = w;
  }
  const climaxSeconds = quantize((climaxIdx >= 0 ? climaxIdx : peakIdx) * win4);

  // ── 2) Segmentation structurelle du Vocal ──
  const vocalVerseSeconds = detectFirstVocalEntrySeconds(
    vocal.vocals,
    vDur,
    vocal.bpm,
    vocal.gridOffsetMs
  );
  let peakV = 0;
  for (let i = 0; i < vocal.vocals.length; i++) if (vocal.vocals[i] > peakV) peakV = vocal.vocals[i];
  const vWin8 = 8 * 4 * (60 / (vocal.bpm > 0 ? vocal.bpm : 120));
  const vMean = (fromSec: number, toSec: number): number => {
    const bins = vocal.vocals.length;
    if (!bins || !(vDur > 0)) return 0;
    const i0 = Math.max(0, Math.floor((fromSec / vDur) * bins));
    const i1 = Math.min(bins, Math.max(i0 + 1, Math.ceil((toSec / vDur) * bins)));
    let sum = 0;
    for (let i = i0; i < i1; i++) sum += vocal.vocals[i] || 0;
    return i1 - i0 > 0 ? sum / (i1 - i0) : 0;
  };
  // Refrain : première fenêtre de 8 mesures de densité vocale ≥ 0.80×pic, après le couplet.
  let vocalChorusSeconds = vocalVerseSeconds;
  let bestChorusMean = -1;
  let bestChorusWindow = -1;
  const nVWin8 = Math.max(0, Math.floor(vDur / vWin8));
  for (let w = 0; w <= nVWin8; w++) {
    const s = w * vWin8;
    if (s < vocalVerseSeconds - 1e-6) continue;
    const m = vMean(s, Math.min(vDur, s + vWin8));
    if (m > bestChorusMean) {
      bestChorusMean = m;
      bestChorusWindow = w;
    }
    if (m >= peakV * 0.8) {
      vocalChorusSeconds = Math.max(0, offset + Math.round((s - offset) / beat) * beat);
      break;
    }
  }
  // Aucune fenêtre n'atteint 0.80×pic → repli sur la fenêtre la plus dense (toujours valide).
  if (bestChorusWindow >= 0 && (vocalChorusSeconds === vocalVerseSeconds || bestChorusMean < peakV * 0.8)) {
    vocalChorusSeconds = Math.max(0, offset + Math.round((bestChorusWindow * vWin8 - offset) / beat) * beat);
  }

  // ── 3) Rétro-calage structurel par ancrage de Climax ──
  const dT = Math.max(0, vocalChorusSeconds - vocalVerseSeconds);
  const ostEntrySeconds = Math.max(calmStartSeconds, quantize(climaxSeconds - dT));

  // ALC-235 : risque de dialogue résiduel de l'OST — énergie vocale résiduelle de la B.O.
  // (voix parlées de film, cuivres portés par le stem vocals) : 0 = purement instrumentale,
  // 1 = le stem vocals de l'OST est aussi présent que le stem « other ».
  const meanOfEnv = (a: Float32Array): number => {
    if (!a || a.length === 0) return 0;
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] || 0;
    return s / a.length;
  };
  const vocMean = meanOfEnv(ost.vocals);
  const otherMean = meanOfEnv(ost.other);
  const dialogueRisk = vocMean + otherMean > 0 ? Math.min(1, Math.max(0, vocMean / (vocMean + otherMean))) : 0;

  return {
    calmStartSeconds: clampSec(calmStartSeconds, dur),
    climaxSeconds: clampSec(climaxSeconds, dur),
    vocalVerseSeconds: clampSec(vocalVerseSeconds, vDur),
    vocalChorusSeconds: clampSec(vocalChorusSeconds, vDur),
    ostEntrySeconds: clampSec(ostEntrySeconds, dur),
    dialogueRisk,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ALC-269 : « Mode Chef d'Orchestre » — partitions d'arrangement JSON
// (`MashupArrangementScore`). Logique PURE (testable sous `node --test`) :
// schéma de partition, validation & moteur de résolution à la mesure courante.
// ─────────────────────────────────────────────────────────────────────────────
export type ArrangementStemName = 'vocals' | 'drums' | 'bass' | 'other';

export interface ArrangementTimelineCue {
  bar: number;
  deckA: ArrangementStemName[];
  deckB: ArrangementStemName[];
  crossfader?: number;
  /** ALC-294 : filtre de la platine A — `none` = bypass neutre ; `rampBeats` = durée de la rampe en temps. */
  filterA?: { type: 'none' | 'lpf' | 'hpf'; freqHz: number; rampBeats?: number };
  /** ALC-294 : filtre de la platine B — `none` = bypass neutre ; `rampBeats` = durée de la rampe en temps. */
  filterB?: { type: 'none' | 'lpf' | 'hpf'; freqHz: number; rampBeats?: number };
  /**
   * ALC-364 : DOSAGE de la platine pour ce repère, en dB (−24 à +6 ; 0 = neutre). C'est ce qui manquait
   * pour « doser le socle sous la voix » : sans lui, une partition ne pouvait que couper ou laisser
   * passer un stem, jamais l'accompagner. Absent = le défaut de la racine (s'il existe), sinon 0 dB.
   */
  gainA?: number;
  gainB?: number;
  label?: string;
}

/** Rôle de platine d'une partition (vocabulaire du Chef d'Orchestre, ALC-393 comprise). */
export type ArrangementDeckRole =
  | 'ost-instrumental'
  | 'instrumental'
  | 'vocal'
  | 'rhythm'
  | 'theme'
  | 'rhythmic-bed'
  | 'vocal-lead';

export interface MashupArrangementScore {
  version: '1.0';
  title: string;
  masterBpm?: number;
  /** ALC-364 : dosage PAR DÉFAUT des platines pour toute la partition (en dB, −24 à +6) — un repère peut
   *  le remplacer. Permet d'écrire un seul réglage global quand aucun dosage par repère n'est voulu. */
  gainA?: number;
  gainB?: number;
  crossfader?: number;
  /** ALC-298-8 : motif court du repli déterministe (`timeout OpenRouter`, `HTTP 429 (quota)`,
   *  `JSON invalide : …`, `mode offline`, `clé OpenRouter absente`) — absent quand l'appel
   *  OpenRouter a réussi. Affiché dans le Beatgrid à côté du badge de source. */
  fallbackReason?: string | null;
  /** ALC-294 : archétype DJ (racine, optionnel) — précède `creativeConcept` dans la réponse du Chef IA. */
  archetype?: string;
  /** ALC-294 : concept créatif (racine, optionnel) — 2 phrases FR décrivant l'intention musicale. */
  creativeConcept?: string;
  deckA?: {
    // ALC-393 : `rhythmic-bed` / `vocal-lead` sont le vocabulaire du Chef d'Orchestre pour les
    // spécialités genre-flip (`chef_llm.rs::deck_roles`) — le parseur doit les conserver.
    role?: ArrangementDeckRole;
    startBar?: number;
  };
  deckB?: {
    role?: ArrangementDeckRole;
    startBar?: number;
    entryBar?: number;
    sourceStartBar?: number;
  };
  eq?: {
    duckTarget?: 'A.other' | 'B.other' | 'none';
    duckFreqHz?: number;
    duckGainDb?: number;
    duckQ?: number;
    hpfHz?: { A?: number; B?: number };
  };
  timeline: ArrangementTimelineCue[];
}

export type ArrangementParseResult =
  | { ok: true; score: MashupArrangementScore }
  | { ok: false; error: string };

/**
 * ALC-364 : borne un dosage de platine. Retourne `undefined` si la valeur n'est pas un nombre fini, de
 * sorte que le champ reste ABSENT du score analysé (aucun 0 dB fabriqué à la place d'une valeur illisible).
 */
function clampGainDb(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const bounded = Math.max(-24, Math.min(6, v));
  return Number((Math.round(bounded * 2) / 2).toFixed(1));
}

const VALID_STEMS: ArrangementStemName[] = ['vocals', 'drums', 'bass', 'other'];
const VALID_VERSIONS = ['1.0'] as const;
const MAX_BAR = 1_000_000;

/** Retire d'éventuelles balises Markdown ```json / ``` entourant le JSON collé. */
function stripMarkdownFences(text: string): string {
  let t = (text || '').trim();
  const fence = /^```json\s*([\s\S]*?)```\s*$/i.exec(t);
  if (fence) return fence[1].trim();
  const fenceAny = /^```\s*([\s\S]*?)```\s*$/.exec(t);
  if (fenceAny) return fenceAny[1].trim();
  return t;
}

function isStemName(v: unknown): v is ArrangementStemName {
  return typeof v === 'string' && (VALID_STEMS as string[]).includes(v);
}

/** Valide la liste de stems d'un repère ; retourne un message d'erreur ou null. */
function validateStemList(v: unknown, field: string): string | null {
  if (!Array.isArray(v)) return `« ${field} » doit être un tableau de stems`;
  for (const s of v) {
    if (!isStemName(s)) return `« ${field} » contient un stem inconnu : ${JSON.stringify(s)}`;
  }
  return null;
}

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * ALC-344 — Filtre passe-haut d'une partition, accepté sous DEUX formes : l'objet canonique
 * `{ A, B }` (par platine) et le **nombre unique** employé par les règles métier embarquées
 * (`"hpfHz": 115`, appliqué alors aux deux platines). Toute autre valeur est ignorée.
 *
 * Correctif : ce filtre était jusqu'ici **étalé à la racine de `eq`** par le parseur, alors que le
 * moteur lit `eq.hpfHz.A` / `eq.hpfHz.B` — le passe-haut d'une partition collée était donc
 * silencieusement perdu (aucune erreur, aucun son filtré). La forme produite ici est celle que le
 * moteur consomme, et une valeur numérique est désormais réellement appliquée.
 */
function hpfObj(v: unknown): { A?: number; B?: number } {
  if (typeof v === 'number') {
    const n = clampNum(v, 20, 20, 20000);
    return { A: n, B: n };
  }
  if (typeof v !== 'object' || v === null) return {};
  const o = v as Record<string, unknown>;
  const out: { A?: number; B?: number } = {};
  if (typeof o.A === 'number') out.A = clampNum(o.A, 20, 20, 20000);
  if (typeof o.B === 'number') out.B = clampNum(o.B, 20, 20, 20000);
  return out;
}

/**
 * Parse & valide une partition d'arrangement JSON. Accepte un objet JSON direct,
 * avec ou sans balises Markdown ```json / ``` au collage. Valide la structure
 * (`version: '1.0'`, timeline >= 1 repère, bar >= 1, stems connus), trie la
 * timeline par mesure croissante et retourne `{ ok:true, score }` ou
 * `{ ok:false, error }` avec un message explicite.
 */
export function parseAndValidateArrangementScore(rawText: string): ArrangementParseResult {
  const cleaned = stripMarkdownFences(rawText);
  if (!cleaned) return { ok: false, error: 'Partition vide : collez un objet JSON' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      error: `JSON invalide : ${err instanceof Error ? err.message : 'erreur de syntaxe'}`,
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'La partition doit être un objet JSON' };
  }
  const raw = parsed as Record<string, unknown>;

  const version = raw.version;
  if (typeof version !== 'string' || (VALID_VERSIONS as readonly string[]).indexOf(version) === -1) {
    return {
      ok: false,
      error: `Version non reconnue : ${JSON.stringify(version)} (attendu '1.0')`,
    };
  }
  const title =
    typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Partition sans titre';

  if (!Array.isArray(raw.timeline)) {
    return { ok: false, error: 'La partition doit contenir un champ « timeline » (tableau)' };
  }
  if (raw.timeline.length < 1) {
    return { ok: false, error: 'La timeline doit contenir au moins 1 repère' };
  }

  const timeline: ArrangementTimelineCue[] = [];
  for (let i = 0; i < raw.timeline.length; i++) {
    const cue = raw.timeline[i] as Record<string, unknown>;
    if (typeof cue !== 'object' || cue === null) {
      return { ok: false, error: `Repère ${i + 1} : doit être un objet` };
    }
    const bar = cue.bar;
    if (typeof bar !== 'number' || !Number.isFinite(bar) || bar < 1) {
      return {
        ok: false,
        error: `Repère ${i + 1} : « bar » doit être une mesure >= 1 (obtenu ${JSON.stringify(bar)})`,
      };
    }
    const barInt = Math.max(1, Math.floor(Math.min(bar, MAX_BAR)));
    const errA = validateStemList(cue.deckA, `repère ${i + 1}.deckA`);
    if (errA) return { ok: false, error: errA };
    const errB = validateStemList(cue.deckB, `repère ${i + 1}.deckB`);
    if (errB) return { ok: false, error: errB };

    const out: ArrangementTimelineCue = {
      bar: barInt,
      deckA: (cue.deckA as unknown[]).filter(isStemName) as ArrangementStemName[],
      deckB: (cue.deckB as unknown[]).filter(isStemName) as ArrangementStemName[],
    };
    if (cue.crossfader !== undefined) out.crossfader = clampNum(cue.crossfader, 0.5, 0, 1);
    // ALC-364 : dosage du repère — borné à [−24 ; +6] dB et arrondi au demi-dB (au-delà, c'est une erreur
    // de frappe, pas une intention de mixage).
    if (cue.gainA !== undefined) out.gainA = clampGainDb(cue.gainA);
    if (cue.gainB !== undefined) out.gainB = clampGainDb(cue.gainB);
    // ALC-294 : conserve `none` (bypass neutre) et `rampBeats` (durée de rampe en temps) — champs
    // optionnels, rétrocompatibles (une partition sans filtre ou sans rampBeats reste inchangée).
    const filterFor = (
      f: unknown
    ): { type: 'none' | 'lpf' | 'hpf'; freqHz: number; rampBeats?: number } | undefined => {
      if (typeof f !== 'object' || f === null) return undefined;
      const fr = f as Record<string, unknown>;
      const type = fr.type;
      if (type !== 'lpf' && type !== 'hpf' && type !== 'none') return undefined;
      const out: { type: 'none' | 'lpf' | 'hpf'; freqHz: number; rampBeats?: number } = {
        type,
        freqHz: clampNum(fr.freqHz, 1000, 20, 20000),
      };
      if (typeof fr.rampBeats === 'number' && Number.isFinite(fr.rampBeats)) {
        out.rampBeats = Math.max(0.25, Math.min(16, fr.rampBeats));
      }
      return out;
    };
    const fA = filterFor(cue.filterA);
    if (fA) out.filterA = fA;
    const fB = filterFor(cue.filterB);
    if (fB) out.filterB = fB;
    if (typeof cue.label === 'string' && cue.label.trim()) out.label = cue.label.trim();

    timeline.push(out);
  }
  timeline.sort((a, b) => a.bar - b.bar);

  const VALID_ROLES = [
    'ost-instrumental',
    'instrumental',
    'vocal',
    'rhythm',
    'theme',
    // ALC-393 : rôles du Chef d'Orchestre pour les spécialités genre-flip (socle / voix).
    'rhythmic-bed',
    'vocal-lead',
  ];
  const parseRole = (v: unknown): NonNullable<MashupArrangementScore['deckA']>['role'] | undefined => {
    if (typeof v !== 'string' || VALID_ROLES.indexOf(v) === -1) return undefined;
    return v as NonNullable<MashupArrangementScore['deckA']>['role'];
  };
  const dA = raw.deckA as Record<string, unknown> | undefined;
  const deckA =
    dA && typeof dA === 'object'
      ? {
          ...(parseRole(dA.role) ? { role: parseRole(dA.role) } : {}),
          ...(typeof dA.startBar === 'number' && Number.isFinite(dA.startBar)
            ? { startBar: Math.max(1, Math.floor(dA.startBar)) }
            : {}),
        }
      : undefined;
  const dB = raw.deckB as Record<string, unknown> | undefined;
  const deckB =
    dB && typeof dB === 'object'
      ? {
          ...(parseRole(dB.role) ? { role: parseRole(dB.role) } : {}),
          ...(typeof dB.startBar === 'number' && Number.isFinite(dB.startBar)
            ? { startBar: Math.max(1, Math.floor(dB.startBar)) }
            : {}),
          ...(typeof dB.entryBar === 'number' && Number.isFinite(dB.entryBar)
            ? { entryBar: Math.max(1, Math.floor(dB.entryBar)) }
            : {}),
          ...(typeof dB.sourceStartBar === 'number' && Number.isFinite(dB.sourceStartBar)
            ? { sourceStartBar: Math.max(1, Math.floor(dB.sourceStartBar)) }
            : {}),
        }
      : undefined;

  const eqRaw = raw.eq as Record<string, unknown> | undefined;
  const eq =
    eqRaw && typeof eqRaw === 'object'
      ? {
          ...(typeof eqRaw.duckTarget === 'string' &&
          ['A.other', 'B.other', 'none'].includes(eqRaw.duckTarget)
            ? { duckTarget: eqRaw.duckTarget as 'A.other' | 'B.other' | 'none' }
            : {}),
          ...(typeof eqRaw.duckFreqHz === 'number'
            ? { duckFreqHz: clampNum(eqRaw.duckFreqHz, 1800, 20, 20000) }
            : {}),
          ...(typeof eqRaw.duckGainDb === 'number'
            ? { duckGainDb: clampNum(eqRaw.duckGainDb, -4.5, -6.5, 0) }
            : {}),
          ...(typeof eqRaw.duckQ === 'number'
            ? { duckQ: clampNum(eqRaw.duckQ, 1, 0.1, 12) }
            : {}),
          // ALC-344 : le passe-haut reste SOUS `hpfHz`, la seule clé que le moteur lit
          // (`eq.hpfHz.A` / `eq.hpfHz.B` côté mixer) — un étalement à la racine le perdait.
          ...(eqRaw.hpfHz !== undefined ? { hpfHz: hpfObj(eqRaw.hpfHz) } : {}),
        }
      : undefined;

  const crossfader =
    typeof raw.crossfader === 'number' ? clampNum(raw.crossfader, 0.5, 0, 1) : undefined;
  const masterBpm =
    typeof raw.masterBpm === 'number' && Number.isFinite(raw.masterBpm) && raw.masterBpm > 0
      ? raw.masterBpm
      : undefined;

  const score: MashupArrangementScore = { version: '1.0', title, timeline };
  // ALC-294 : champs racine enrichis (optionnels, rétrocompatibles) — préservés pour l'affichage UI.
  if (typeof raw.archetype === 'string' && raw.archetype.trim()) score.archetype = raw.archetype.trim();
  if (typeof raw.creativeConcept === 'string' && raw.creativeConcept.trim())
    score.creativeConcept = raw.creativeConcept.trim();
  if (masterBpm !== undefined) score.masterBpm = masterBpm;
  if (crossfader !== undefined) score.crossfader = crossfader;
  // ALC-364 : dosage par défaut de la partition (un repère peut le remplacer).
  const gainRootA = clampGainDb(raw.gainA);
  const gainRootB = clampGainDb(raw.gainB);
  if (gainRootA !== undefined) score.gainA = gainRootA;
  if (gainRootB !== undefined) score.gainB = gainRootB;
  if (deckA !== undefined) score.deckA = deckA;
  if (deckB !== undefined) score.deckB = deckB;
  if (eq !== undefined) score.eq = eq;

  return { ok: true, score };
}

export interface ArrangementResolvedState {
  cue: ArrangementTimelineCue | null;
  stemsA: ArrangementStemName[];
  stemsB: ArrangementStemName[];
  crossfader: number;
  nextCueIndex: number;
  nextCue: ArrangementTimelineCue | null;
}

// ── ALC-344 : construction visuelle de partitions — helpers PURS (blocs ↔ JSON) ──────────────────

/** Motifs proposés par l'éditeur visuel de partition. */
export type ArrangementPresetId = 'call-response' | 'inst-a-voc-b' | 'vocal-double-ab';

/** Contexte du duo, lu sur les deux platines chargées (aucune valeur inventée). */
export interface ArrangementPresetMeta {
  titleA: string;
  titleB: string;
  bpmA: number;
  bpmB: number;
  camelotA?: string;
  camelotB?: string;
}

/** Socle instrumental de la platine A (jamais la voix) et version complète avec la voix. */
const A_SOCLE: ArrangementStemName[] = ['drums', 'bass', 'other'];
const A_FULL: ArrangementStemName[] = ['drums', 'bass', 'other', 'vocals'];
const B_VOCAL: ArrangementStemName[] = ['vocals'];

/** Bornes de filtre par défaut de l'éditeur (usage courant du projet : tissage HPF / voile LPF). */
export const ARRANGEMENT_EDITOR_HPF_HZ = 280;
export const ARRANGEMENT_EDITOR_LPF_HZ = 3200;
/** Pas d'un bloc en mesures : un tour de parole dure 8 mesures, une respiration 4. */
export const ARRANGEMENT_EDITOR_TURN_BARS = 8;
export const ARRANGEMENT_EDITOR_BREATH_BARS = 4;

type CueFilterType = 'none' | 'hpf' | 'lpf';

/**
 * ALC-344 — Timeline d'un MOTIF prêt à l'emploi. Règle commune aux trois motifs : **aucune
 * superposition vocale continue** — quand une platine chante, l'autre ne porte jamais `vocals` en
 * même temps (l'alternance et les respirations instrumentales remplacent la fusion des voix).
 */
export function arrangementPresetTimeline(preset: ArrangementPresetId): ArrangementTimelineCue[] {
  const cue = (
    bar: number,
    deckA: ArrangementStemName[],
    deckB: ArrangementStemName[],
    label: string
  ): ArrangementTimelineCue => ({ bar, deckA, deckB, crossfader: 0.5, label });

  switch (preset) {
    case 'call-response':
      // Dialogue vocal alterné : tours de parole séparés par une respiration instrumentale.
      return [
        cue(1, A_FULL, [], 'Tour 1 — voix A sur socle'),
        cue(9, A_SOCLE, [], 'Respiration instrumentale A'),
        cue(13, A_SOCLE, B_VOCAL, 'Réponse — voix B sur socle A'),
        cue(21, A_SOCLE, [], 'Respiration instrumentale A'),
        cue(25, A_FULL, [], 'Tour 2 — voix A sur socle'),
        cue(33, A_SOCLE, [], 'Respiration instrumentale A'),
        cue(37, A_SOCLE, B_VOCAL, 'Réponse 2 — voix B sur socle A'),
        cue(45, A_FULL, [], 'Coda — voix A sur socle'),
        cue(53, A_SOCLE, [], 'Résolution instrumentale'),
        cue(61, [], [], 'Sortie propre — silence'),
      ];
    case 'inst-a-voc-b':
      // Socle A + voix B : A fournit le tissu instrumental, B apporte la voix (jamais les deux voix).
      return [
        cue(1, A_SOCLE, [], 'Intro instrumentale A'),
        cue(9, A_FULL, [], 'Tour chanté A'),
        cue(17, A_SOCLE, B_VOCAL, 'Entrée voix B sur le socle A'),
        cue(25, A_SOCLE, [], 'Respiration instrumentale A'),
        cue(29, A_SOCLE, B_VOCAL, 'Voix B — reprise sur socle A'),
        cue(37, A_FULL, [], 'Retour chanté A'),
        cue(45, A_SOCLE, [], 'Résolution instrumentale'),
        cue(53, [], [], 'Sortie propre — silence'),
      ];
    case 'vocal-double-ab':
      // Doublage alterné : 1re séquence par A, 2e séquence par B, sans chevauchement vocal.
      return [
        cue(1, A_FULL, [], 'Séquence 1 — voix A'),
        cue(9, A_SOCLE, [], 'Respiration instrumentale A'),
        cue(13, A_SOCLE, B_VOCAL, 'Séquence 2 — voix B'),
        cue(21, A_SOCLE, [], 'Respiration instrumentale A'),
        cue(25, A_FULL, [], 'Séquence 1 bis — voix A'),
        cue(33, A_SOCLE, B_VOCAL, 'Séquence 2 bis — voix B'),
        cue(41, A_SOCLE, [], 'Résolution instrumentale'),
        cue(49, [], [], 'Sortie propre — silence'),
      ];
  }
}

/** Titre lisible du motif, avec les deux morceaux réellement chargés. */
export function arrangementPresetTitle(preset: ArrangementPresetId, meta: ArrangementPresetMeta): string {
  const a = (meta.titleA || 'Platine A').trim();
  const b = (meta.titleB || 'Platine B').trim();
  const suffix =
    preset === 'call-response' ? 'Dialogue vocal alterné'
      : preset === 'inst-a-voc-b' ? 'Socle A + Voix B'
        : 'Doublage alterné A → B';
  const keys = meta.camelotA || meta.camelotB ? ` (${meta.camelotA ?? '—'} × ${meta.camelotB ?? '—'})` : '';
  return `${suffix} — ${a} × ${b}${keys}`;
}

/**
 * ALC-344 — Partition complète `MashupArrangementScore` v1.0 pour un motif. `masterBpm` est calé sur
 * la platine A (référence de la timeline), `entryBar` sur le premier repère où B chante réellement —
 * aucune valeur inventée : tout vient du motif et de la télémétrie du duo.
 */
export function buildPresetArrangementScore(
  preset: ArrangementPresetId,
  meta: ArrangementPresetMeta
): MashupArrangementScore {
  const timeline = arrangementPresetTimeline(preset);
  const bpmA = typeof meta.bpmA === 'number' && Number.isFinite(meta.bpmA) && meta.bpmA > 0 ? meta.bpmA : 120;
  const firstBVocals = timeline.find((c) => c.deckB.includes('vocals'));
  return {
    version: '1.0',
    title: arrangementPresetTitle(preset, meta),
    masterBpm: Math.round(bpmA * 10) / 10,
    crossfader: 0.5,
    deckA: { role: preset === 'vocal-double-ab' ? 'vocal' : 'rhythm', startBar: 1 },
    deckB: {
      role: 'vocal',
      startBar: 1,
      entryBar: firstBVocals?.bar ?? 1,
      sourceStartBar: 1,
    },
    // Vocal Pocket : creux médium sur le socle instrumental pendant les prises de parole.
    eq: { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 115, B: 115 } },
    timeline,
  };
}

/**
 * ALC-344 — Anti-chevauchement vocal : dès qu'une platine prioritaire chante sur un repère, `vocals`
 * est RETIRÉ de l'autre platine. Les autres stems ne sont jamais touchés (batterie, basse, instru
 * restent, c'est tout l'intérêt d'un socle commun), et l'ordre des repères est préservé.
 */
export function enforceNoVocalOverlap(
  timeline: ArrangementTimelineCue[],
  priorityDeck: 'A' | 'B'
): ArrangementTimelineCue[] {
  const other: 'A' | 'B' = priorityDeck === 'A' ? 'B' : 'A';
  const stripped = (stems: ArrangementStemName[]): ArrangementStemName[] =>
    stems.filter((s) => s !== 'vocals');
  return timeline.map((cue) => {
    const prioStems = priorityDeck === 'A' ? cue.deckA : cue.deckB;
    const otherStems = other === 'A' ? cue.deckA : cue.deckB;
    const overlap = prioStems.includes('vocals') && otherStems.includes('vocals');
    if (!overlap) return { ...cue };
    return other === 'A'
      ? { ...cue, deckA: stripped(cue.deckA) }
      : { ...cue, deckB: stripped(cue.deckB) };
  });
}

/** ALC-344 — JSON prêt à copier/coller (indenté, tel quel dans `parseAndValidateArrangementScore`). */
export function serializeArrangementScore(score: MashupArrangementScore): string {
  return JSON.stringify(score, null, 2);
}

/**
 * ALC-344 — Modèle visuel d'un bloc de l'éditeur : 4 pastilles par platine + un filtre par platine.
 * C'est la seule structure que manipule l'UI ; la conversion vers `ArrangementTimelineCue` est pure
 * et symétrique, donc les allers-retours blocs → JSON → blocs ne perdent rien.
 */
export interface ArrangementEditorBlock {
  bar: number;
  label: string;
  deckA: ArrangementStemName[];
  deckB: ArrangementStemName[];
  filterA: CueFilterType;
  filterB: CueFilterType;
  // ALC-419 : fréquence et rampe RÉELLES du filtre, conservées telles quelles quand le type ne change
  // pas. Sans elles, ouvrir puis appliquer la partition dans l'éditeur ramenait tout filtre aux valeurs
  // par défaut du projet (`lpf` 3200 Hz / rampe 4) — et la fermeture d'outro du Chef d'Orchestre
  // (`lpf` 1400 Hz / rampe 16, scellée côté Rust) était écrasée à l'affichage puis à l'application.
  filterAFreqHz?: number;
  filterARampBeats?: number;
  filterBFreqHz?: number;
  filterBRampBeats?: number;
}

/**
 * ALC-419 — Un passe-haut n'a plus de sens quand la platine ne porte AUCUN stem : sur un bloc sans voix
 * (`deckB: []`), un `filterB: hpf 280 Hz` résiduel restait affiché puis appliqué alors que la couche
 * vocale est inactive. Le filtre est neutralisé (`none`) dans ce seul cas — un passe-haut de nettoyage
 * sur une platine qui porte du contenu (`other` seul) reste légitime.
 */
export function isOrphanCueFilter(
  type: CueFilterType,
  stems: readonly ArrangementStemName[]
): boolean {
  return type === 'hpf' && stems.length === 0;
}

/** Filtre visuel → objet de repère. Le type impose les valeurs par défaut du projet ; `previous` (même
 *  type) conserve ses fréquence et rampe — c'est ce qui rend l'aller-retour blocs ↔ JSON fidèle. */
export function arrangementCueFilter(
  type: CueFilterType,
  previous?: { freqHz?: number; rampBeats?: number }
): { type: 'none' | 'hpf' | 'lpf'; freqHz: number; rampBeats: number } {
  if (type === 'hpf') {
    return {
      type: 'hpf',
      freqHz: previous?.freqHz ?? ARRANGEMENT_EDITOR_HPF_HZ,
      rampBeats: previous?.rampBeats ?? 4,
    };
  }
  if (type === 'lpf') {
    return {
      type: 'lpf',
      freqHz: previous?.freqHz ?? ARRANGEMENT_EDITOR_LPF_HZ,
      rampBeats: previous?.rampBeats ?? 4,
    };
  }
  return { type: 'none', freqHz: 1000, rampBeats: 4 };
}

/** Repères de partition → blocs d'édition (filtre `none` quand le repère n'en porte pas). Les valeurs
 *  réelles (fréquence, rampe) sont conservées, et un passe-haut orphelin est neutralisé (ALC-419). */
export function arrangementBlocksFromTimeline(timeline: ArrangementTimelineCue[]): ArrangementEditorBlock[] {
  const filterType = (
    cue: ArrangementTimelineCue,
    deck: 'A' | 'B'
  ): { type: CueFilterType; freqHz?: number; rampBeats?: number } => {
    const f = deck === 'A' ? cue.filterA : cue.filterB;
    const stems = deck === 'A' ? cue.deckA : cue.deckB;
    const type = f?.type ?? 'none';
    if (isOrphanCueFilter(type, stems)) return { type: 'none' };
    return { type, freqHz: f?.freqHz, rampBeats: f?.rampBeats };
  };
  return timeline.map((c) => {
    const a = filterType(c, 'A');
    const b = filterType(c, 'B');
    return {
      bar: c.bar,
      label: c.label ?? '',
      deckA: [...c.deckA],
      deckB: [...c.deckB],
      filterA: a.type,
      filterB: b.type,
      ...(a.freqHz !== undefined ? { filterAFreqHz: a.freqHz } : {}),
      ...(a.rampBeats !== undefined ? { filterARampBeats: a.rampBeats } : {}),
      ...(b.freqHz !== undefined ? { filterBFreqHz: b.freqHz } : {}),
      ...(b.rampBeats !== undefined ? { filterBRampBeats: b.rampBeats } : {}),
    };
  });
}

/** Blocs d'édition → repères de partition, triés par mesure croissante (jamais de mesure < 1). Les
 *  fréquences/rampes du bloc sont conservées quand son type est inchangé (ALC-419), et un passe-haut
 *  orphelin sur une platine vide est neutralisé. */
export function arrangementTimelineFromBlocks(blocks: ArrangementEditorBlock[]): ArrangementTimelineCue[] {
  return blocks
    .map((b) => {
      const deckA = [...b.deckA];
      const deckB = [...b.deckB];
      const typeA = isOrphanCueFilter(b.filterA, deckA) ? 'none' : b.filterA;
      const typeB = isOrphanCueFilter(b.filterB, deckB) ? 'none' : b.filterB;
      return {
        bar: Math.max(1, Math.floor(Number.isFinite(b.bar) ? b.bar : 1)),
        deckA,
        deckB,
        crossfader: 0.5,
        filterA: arrangementCueFilter(typeA, {
          freqHz: b.filterAFreqHz,
          rampBeats: b.filterARampBeats,
        }),
        filterB: arrangementCueFilter(typeB, {
          freqHz: b.filterBFreqHz,
          rampBeats: b.filterBRampBeats,
        }),
        label: b.label.trim() || `M${Math.max(1, Math.floor(Number.isFinite(b.bar) ? b.bar : 1))}`,
      };
    })
    .sort((x, y) => x.bar - y.bar);
}

/**
 * ALC-420 — Durée ANNONCÉE dans un libellé de partition (`(8 mes)`, `(16 mesures)`), ou `null` s'il n'en
 * annonce aucune. C'est la même forme que celle que le moteur Rust réécrit sur l'écart réel : cet
 * extracteur permet à l'affichage de SIGNALER une incohérence sans jamais réécrire un libellé saisi.
 */
export function labelAnnouncedBars(label: string | undefined | null): number | null {
  const text = (label ?? '').trim();
  if (!text) return null;
  const m = /\(\s*(\d+)\s*(mes|mesures)\s*\)/i.exec(text);
  if (!m) return null;
  const n = Number.parseInt(m[1] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * ALC-420 — Le libellé annonce-t-il une durée qui CONTREDIT l'écart réel du bloc ? Un libellé sans durée
 * (outro, improvisation, texte libre) n'est jamais en défaut : seule une annonce fausse l'est.
 */
export function labelDurationMismatch(
  label: string | undefined | null,
  realBars: number
): boolean {
  const announced = labelAnnouncedBars(label);
  if (announced === null) return false;
  const real = Number.isFinite(realBars) ? Math.max(0, Math.floor(realBars)) : 0;
  return announced !== real;
}

/**
 * ALC-420 — Rapport de cohérence des durées annoncées sur toute la partition : les blocs dont le libellé
 * promet une durée que la timeline ne tient pas. L'affichage s'en sert comme d'un indicateur (aucun
 * libellé n'est modifié ici : la réécriture appartient au moteur, à la génération).
 */
export function arrangementLabelMismatches(
  blocks: ArrangementEditorBlock[],
  lastBars: number = ARRANGEMENT_EDITOR_TURN_BARS
): Array<{ index: number; bar: number; label: string; announced: number; real: number }> {
  const out: Array<{ index: number; bar: number; label: string; announced: number; real: number }> = [];
  for (const span of arrangementBlockSpans(blocks, lastBars)) {
    // Le dernier bloc est « ouvert » : sa durée affichée est nominale, donc une annonce n'y est pas jugée.
    if (span.last) continue;
    if (!labelDurationMismatch(span.label, span.bars)) continue;
    const announced = labelAnnouncedBars(span.label);
    if (announced === null) continue;
    out.push({ index: span.index, bar: span.bar, label: span.label, announced, real: span.bars });
  }
  return out;
}

/**
 * ALC-346 — Durée RÉELLE de chaque bloc de l'éditeur, et lecture visuelle de son contenu.
 * La durée d'un bloc est sa mesure suivante moins la sienne ; le DERNIER bloc est « ouvert » (fin de
 * partition) et reçoit la durée nominale fournie — il est signalé comme tel dans l'aperçu, aucune
 * durée inventée n'est présentée comme mesurée.
 */
export interface ArrangementBlockSpan {
  index: number;
  bar: number;
  bars: number;
  label: string;
  /** Dernier bloc : la fin n'est pas connue, la largeur affichée est nominale. */
  last: boolean;
  vocalsA: boolean;
  vocalsB: boolean;
  /** Aucune voix sur les deux platines : respiration instrumentale. */
  breath: boolean;
  /** Deux voix en même temps sur ce bloc (l'anti-chevauchement le retire, l'aperçu le signale). */
  overlap: boolean;
  /** Couches instrumentales actives, par platine (batterie / basse / instru). */
  drumsA: boolean;
  bassA: boolean;
  otherA: boolean;
  drumsB: boolean;
  bassB: boolean;
  otherB: boolean;
  filterA: CueFilterType;
  filterB: CueFilterType;
}

/** Durées et contenu de chaque bloc, triés par mesure croissante (même ordre que la partition). */
export function arrangementBlockSpans(
  blocks: ArrangementEditorBlock[],
  lastBars: number = ARRANGEMENT_EDITOR_TURN_BARS
): ArrangementBlockSpan[] {
  const nominal = Number.isFinite(lastBars) && lastBars > 0 ? Math.floor(lastBars) : ARRANGEMENT_EDITOR_TURN_BARS;
  const sorted = blocks
    .map((b, index) => ({ b, index }))
    .sort((x, y) => x.b.bar - y.b.bar || x.index - y.index);
  return sorted.map(({ b, index }, i) => {
    const next = sorted[i + 1];
    const bar = Math.max(1, Math.floor(Number.isFinite(b.bar) ? b.bar : 1));
    const bars = next ? Math.max(1, next.b.bar - bar) : nominal;
    const va = b.deckA.includes('vocals');
    const vb = b.deckB.includes('vocals');
    return {
      index,
      bar,
      bars,
      label: b.label.trim() || `M${bar}`,
      last: !next,
      vocalsA: va,
      vocalsB: vb,
      breath: !va && !vb,
      overlap: va && vb,
      drumsA: b.deckA.includes('drums'),
      bassA: b.deckA.includes('bass'),
      otherA: b.deckA.includes('other'),
      drumsB: b.deckB.includes('drums'),
      bassB: b.deckB.includes('bass'),
      otherB: b.deckB.includes('other'),
      filterA: b.filterA,
      filterB: b.filterB,
    };
  });
}

/** Résumé chiffré du mix édité : durées, répartition de la parole et verdict de chevauchement. */
export interface ArrangementPreviewSummary {
  blocks: number;
  totalBars: number;
  /** Durée totale en secondes, au tempo maître (une mesure = 4 temps). */
  totalSeconds: number;
  /** Durée d'UNE mesure (4 temps) au tempo maître, en secondes — base des horloges cumulées. */
  barSeconds: number;
  vocalBarsA: number;
  vocalBarsB: number;
  breathBars: number;
  /** Mesures où deux voix se superposent (0 = sécurité respectée). */
  overlapBars: number;
  overlapAt: number[];
  /** Blocs où les deux platines chantent en même temps (index d'origine). */
  overlapBlocks: number[];
}

export function arrangementPreviewSummary(
  blocks: ArrangementEditorBlock[],
  masterBpm: number,
  lastBars?: number
): ArrangementPreviewSummary {
  // ALC-421 : la durée du DERNIER bloc suit la même loi que le Rouleau (`nominalChapterBars`) quand
  // l'appelant la fournit — les deux côtés de l'écran annoncent alors le même `M<n> / M<axe>`.
  const spans = lastBars === undefined ? arrangementBlockSpans(blocks) : arrangementBlockSpans(blocks, lastBars);
  // ALC-348 : une seule loi pour la durée d'une mesure (repli 120 BPM), partagée avec le Rouleau.
  const barSec = arrangementBarSeconds(masterBpm);
  let totalBars = 0;
  let vocalBarsA = 0;
  let vocalBarsB = 0;
  let breathBars = 0;
  let overlapBars = 0;
  const overlapAt: number[] = [];
  const overlapBlocks: number[] = [];
  for (const s of spans) {
    totalBars += s.bars;
    if (s.vocalsA) vocalBarsA += s.bars;
    if (s.vocalsB) vocalBarsB += s.bars;
    if (s.breath) breathBars += s.bars;
    if (s.overlap) {
      overlapBars += s.bars;
      overlapAt.push(s.bar);
      overlapBlocks.push(s.index);
    }
  }
  return {
    blocks: spans.length,
    totalBars,
    totalSeconds: Math.round(totalBars * barSec * 10) / 10,
    barSeconds: Math.round(barSec * 10000) / 10000,
    vocalBarsA,
    vocalBarsB,
    breathBars,
    overlapBars,
    overlapAt,
    overlapBlocks,
  };
}

/**
 * ALC-348 : durée d'UNE mesure (4 temps) au tempo maître, repli 120 BPM — même loi que
 * `arrangementPreviewSummary.barSeconds`, partagée avec le Rouleau (horloges des repères de partition).
 */
export function arrangementBarSeconds(masterBpm: number): number {
  const bpm = Number.isFinite(masterBpm) && masterBpm > 0 ? masterBpm : 120;
  const v = 4 * (60 / bpm);
  return Number.isFinite(v) && v > 0 ? v : 2;
}

/** Secondes → « m:ss » (compteur de durée de l'aperçu, `tabular-nums` côté vue). */
export function arrangementClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** Blocs → partition complète (mêmes en-têtes que les motifs, timeline fournie par l'éditeur). */
export function buildEditedArrangementScore(
  blocks: ArrangementEditorBlock[],
  meta: ArrangementPresetMeta & { masterBpm?: number; title?: string },
  base?: MashupArrangementScore | null
): MashupArrangementScore {
  const edited = arrangementTimelineFromBlocks(blocks);
  const bpm = typeof base?.masterBpm === 'number' && Number.isFinite(base.masterBpm) && base.masterBpm > 0
    ? base.masterBpm
    : typeof meta.masterBpm === 'number' && Number.isFinite(meta.masterBpm) && meta.masterBpm > 0
      ? meta.masterBpm
      : typeof meta.bpmA === 'number' && Number.isFinite(meta.bpmA) && meta.bpmA > 0 ? meta.bpmA : 120;
  const firstBVocals = edited.find((c) => c.deckB.includes('vocals'));
  // ALC-419 — L'EN-TÊTE DE LA PARTITION ACTIVE FAIT FOI : l'éditeur ne réécrit que la `timeline`. Sans
  // cette base, appliquer la partition depuis la modale écrasait les valeurs scellées par Rust
  // (`eq.duckGainDb` -4.5 ramené à -3.0, `deckB.sourceStartBar` 23 ramené à 1) et la fin de phrase
  // (`filterA` `lpf` 1400 Hz / rampe 16 ramenée aux valeurs du projet). Le rôle, `startBar`,
  // `sourceStartBar`, `masterBpm`, `crossfader`, les dosages racine et tout `eq` sont conservés ;
  // seuls `entryBar` (si l'édition a réellement déplacé la première voix de B) et la `timeline` suivent
  // le geste de l'utilisateur.
  const baseFirstBVocals = base?.timeline.find((c) => c.deckB.includes('vocals'));
  const entryMoved = (baseFirstBVocals?.bar ?? null) !== (firstBVocals?.bar ?? null);
  const deckA = base?.deckA
    ? { ...base.deckA, startBar: base.deckA.startBar ?? edited[0]?.bar ?? 1 }
    : { role: 'rhythm' as const, startBar: edited[0]?.bar ?? 1 };
  const deckB = base?.deckB
    ? {
        ...base.deckB,
        entryBar: entryMoved
          ? (firstBVocals?.bar ?? 1)
          : (base.deckB.entryBar ?? firstBVocals?.bar ?? 1),
      }
    : {
        role: 'vocal' as const,
        startBar: 1,
        entryBar: firstBVocals?.bar ?? 1,
        sourceStartBar: 1,
      };
  const eq = base?.eq
    ? { ...base.eq }
    : { duckTarget: 'A.other' as const, duckFreqHz: 2000, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 115, B: 115 } };
  // Dosages et fondu par repère : conservés quand la mesure est inchangée (l'éditeur ne les affiche pas,
  // donc il ne doit pas les perdre).
  const timeline = edited.map((cue) => {
    const previous = base?.timeline.find((p) => p.bar === cue.bar);
    if (!previous) return cue;
    return {
      ...cue,
      ...(previous.crossfader !== undefined ? { crossfader: previous.crossfader } : {}),
      ...(previous.gainA !== undefined ? { gainA: previous.gainA } : {}),
      ...(previous.gainB !== undefined ? { gainB: previous.gainB } : {}),
    };
  });
  const title =
    (meta.title ?? '').trim() ||
    base?.title ||
    `Partition éditée — ${(meta.titleA || 'Platine A').trim()} × ${(meta.titleB || 'Platine B').trim()}`;
  const score: MashupArrangementScore = {
    version: '1.0',
    title,
    masterBpm: Math.round(bpm * 10) / 10,
    crossfader: base?.crossfader ?? 0.5,
    deckA,
    deckB,
    eq,
    timeline,
  };
  if (base?.archetype !== undefined) score.archetype = base.archetype;
  if (base?.creativeConcept !== undefined) score.creativeConcept = base.creativeConcept;
  if (base?.gainA !== undefined) score.gainA = base.gainA;
  if (base?.gainB !== undefined) score.gainB = base.gainB;
  return score;
}

/**
 * ALC-340 — LOI PURE des mutes d'une platine pour un repère de partition : les QUATRE stems sont
 * traités à égalité (`vocals`, `drums`, `bass`, `other`), sans filtrage forcé. Une liste qui contient
 * `vocals` laisse donc la VOIX audible, sur A comme sur B ; une liste vide coupe tout.
 * Source unique partagée par le store (`applyDeckArrangementMutes`) et les tests.
 */
export function arrangementStemMutes(
  stems: readonly string[]
): Record<'vocals' | 'drums' | 'bass' | 'other', boolean> {
  const on = new Set(stems);
  return {
    vocals: !on.has('vocals'),
    drums: !on.has('drums'),
    bass: !on.has('bass'),
    other: !on.has('other'),
  };
}

/**
 * Résout l'état de la partition à une mesure donnée (1-indexée sur la grille
 * maître). Le repère actif est le dernier repère dont `bar <= currentBar` ;
 * retourne les stems actifs sur A/B, le crossfader cible et l'indice du
 * prochain repère à venir (`-1` si plus rien de prévu).
 */
export function resolveArrangementStateAtBar(
  score: MashupArrangementScore,
  currentBar: number
): ArrangementResolvedState {
  const bars = score.timeline.map((c) => c.bar);
  const bar = Math.max(1, Math.floor(Number.isFinite(currentBar) ? currentBar : 1));

  let activeIdx = 0;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i] <= bar) activeIdx = i;
  }
  const cue = score.timeline[activeIdx] ?? null;

  let nextIdx = -1;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i] > bar) {
      nextIdx = i;
      break;
    }
  }

  return {
    cue,
    stemsA: cue ? cue.deckA : [],
    stemsB: cue ? cue.deckB : [],
    crossfader: cue && cue.crossfader !== undefined ? cue.crossfader : score.crossfader ?? 0.5,
    nextCueIndex: nextIdx,
    nextCue: nextIdx >= 0 ? score.timeline[nextIdx] : null,
  };
}

// ── ALC-321 : ducking CONTEXTUEL des passages modulants / denses, rampes douces ───────────────────

/** ALC-321 : gain cible du stem `other` de la platine instrumentale sur une fenêtre critique —
 *  JAMAIS 0 : le groove (drums + bass) et une trace d'harmonie restent audibles. */
export const CONTEXTUAL_DUCK_TARGET_GAIN = 0.3;
/** ALC-321 : rampe douce d'application / de relâchement du ducking contextuel (90–140 ms). */
export const CONTEXTUAL_DUCK_RAMP_MS = 120;
/** ALC-321 : une fenêtre critique plus courte que cela (une demi-mesure à 120 BPM) est ignorée. */
export const CONTEXTUAL_DUCK_MIN_SECONDS = 1;
/** ALC-321 : pic d'énergie médium (`rmsMid`) considéré comme « dense » à partir de ce ratio sur la
 *  médiane du morceau. */
export const CONTEXTUAL_DUCK_MID_RATIO = 1.35;
/** ALC-321 : profondeur NOMINALE du Vocal Pocket (creux 2 kHz) — répliquée par `player.ts`
 *  (`VOCAL_POCKET_DB`) pour garder une source unique côté module pur. */
export const VOCAL_POCKET_DB_BASE = -3.5;
/** ALC-321 : profondeur du Vocal Pocket réduite quand `other` est DÉJÀ atténué (évite d'empiler deux
 *  atténuations dans les mêmes mediums : la voix reste intelligible sans creuser le mix). */
export const VOCAL_POCKET_DB_CONTEXTUAL = -2.0;

/** ALC-321 : raison d'une fenêtre de ducking contextuel. */
export type ContextualDuckReason = 'modulation' | 'density' | 'modulation+density';

/** ALC-321 : fenêtre où l'instrumental doit être adouci sous une voix active. */
export interface ContextualDuckWindow {
  startSeconds: number;
  endSeconds: number;
  /** Gain cible du stem `other` (0 < gain < 1 — jamais une coupure). */
  targetGain: number;
  reason: ContextualDuckReason;
  /** Clé locale du segment (diagnostic / infobulle). */
  localKey?: string;
}

/** ALC-321 : segment minimal exploité (compatible `TrackSegment` et `TeleSegment`). */
export interface ContextualDuckSegment {
  startSec: number;
  endSec: number;
  rmsMid?: number;
  localCamelot?: string;
}

/** Médiane d'une liste de nombres (utilisée pour le seuil de densité — robuste aux pics isolés). */
function median(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return 0;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * ALC-321 — Fenêtres où l'instrumental doit être ADOUCI (jamais coupé) parce qu'un frottement
 * harmonique y est probable :
 *  - **modulation** : la clé locale du segment est dissonante (≥ 3 quintes, hors relatif) avec la clé
 *    principale du morceau — `relationFrom` / `isDissonant` d'ALC-143, aucune formule dupliquée ;
 *  - **densité** : `rmsMid` du segment dépasse `midRatioThreshold` × la médiane du morceau (passage
 *    chargé en médiums, typiquement un refrain ou un pont orchestral).
 * Fonction PURE (aucune E/S) : segments bornés, médiane robuste, fenêtres plus courtes que
 * `minWindowSeconds` écartées, fusion des fenêtres qui se chevauchent.
 */
export function computeContextualDuckWindows(args: {
  segments?: ContextualDuckSegment[] | null;
  mainCamelot?: string | null;
  minWindowSeconds?: number;
  midRatioThreshold?: number;
  targetGain?: number;
}): ContextualDuckWindow[] {
  const segs = (args.segments || [])
    .filter((s) => Number.isFinite(s?.startSec) && Number.isFinite(s?.endSec) && s.endSec > s.startSec)
    .slice()
    .sort((a, b) => a.startSec - b.startSec);
  if (!segs.length) return [];
  const minWin = Number.isFinite(args.minWindowSeconds) ? Math.max(0, args.minWindowSeconds!) : CONTEXTUAL_DUCK_MIN_SECONDS;
  const ratio = Number.isFinite(args.midRatioThreshold) && (args.midRatioThreshold as number) > 0 ? args.midRatioThreshold! : CONTEXTUAL_DUCK_MID_RATIO;
  const gain = Number.isFinite(args.targetGain) ? Math.min(0.95, Math.max(0.01, args.targetGain!)) : CONTEXTUAL_DUCK_TARGET_GAIN;
  const main = (args.mainCamelot || '').trim();
  const mainKey = main ? parseCamelot(main) : null;
  const midMedian = median(segs.map((s) => s.rmsMid ?? Number.NaN));
  const midGate = midMedian > 0 ? midMedian * ratio : Number.POSITIVE_INFINITY;

  const raw: ContextualDuckWindow[] = [];
  for (const s of segs) {
    const local = (s.localCamelot || '').trim();
    const modulation =
      !!mainKey && !!local ? isDissonant(relationFrom(parseCamelot(local), mainKey)) : false;
    const dense = Number.isFinite(s.rmsMid) && (s.rmsMid as number) >= midGate && midMedian > 0;
    if (!modulation && !dense) continue;
    raw.push({
      startSeconds: Number(s.startSec.toFixed(3)),
      endSeconds: Number(s.endSec.toFixed(3)),
      targetGain: gain,
      reason: modulation && dense ? 'modulation+density' : modulation ? 'modulation' : 'density',
      localKey: local || undefined,
    });
  }
  // Fusion des fenêtres contiguës/chevauchantes (jamais deux rampes pour la même zone).
  const merged: ContextualDuckWindow[] = [];
  for (const w of raw) {
    const last = merged[merged.length - 1];
    if (last && w.startSeconds <= last.endSeconds + 1e-6) {
      last.endSeconds = Math.max(last.endSeconds, w.endSeconds);
      if (last.reason !== w.reason) last.reason = 'modulation+density';
      if (!last.localKey) last.localKey = w.localKey;
    } else {
      merged.push({ ...w });
    }
  }
  return merged.filter((w) => w.endSeconds - w.startSeconds >= minWin);
}

/** ALC-321 : fenêtre active à l'instant `t` (null sinon) — lecture directe, aucune allocation. */
export function contextualDuckWindowAt(
  windows: ContextualDuckWindow[] | null | undefined,
  t: number
): ContextualDuckWindow | null {
  const at = Number.isFinite(t) ? Math.max(0, t) : 0;
  for (const w of windows || []) {
    if (at >= w.startSeconds && at < w.endSeconds) return w;
  }
  return null;
}

/**
 * ALC-321 — Gain du stem `other` de la platine instrumentale : la fenêtre critique n'agit QUE si une
 * voix est réellement active (sinon le mix reste nominal — on ne creuse jamais l'instrumental pour
 * rien). Retourne toujours un gain > 0 : le ducking est un ADOUCISSEMENT, pas une coupure.
 */
export function contextualOtherGain(window: ContextualDuckWindow | null, vocalActive: boolean): number {
  if (!window || !vocalActive) return 1;
  return Math.min(0.95, Math.max(0.01, window.targetGain));
}

/** ALC-321 : profondeur du Vocal Pocket à appliquer selon l'état du ducking contextuel. */
export function vocalPocketDepthDb(contextualDuck: boolean): number {
  return contextualDuck ? VOCAL_POCKET_DB_CONTEXTUAL : VOCAL_POCKET_DB_BASE;
}

/**
 * ALC-321 — Gain effectif d'un stem : `(mute ? 0 : volume)` **×** le facteur de ducking contextuel,
 * appliqué AU SEUL stem `other` (drums et bass gardent leur groove, la voix n'est jamais atténuée).
 * Fonction PURE utilisée par `applyStemMutes` — c'est la loi testée sous `node --test`.
 */
export function contextualStemGain(
  stem: string,
  muted: boolean,
  volume: number,
  duckGain = 1
): number {
  // ALC-322 : la loi générale (`modifiedStemGain`) porte désormais la logique — API d'ALC-321 conservée.
  return modifiedStemGain(stem, muted, volume, { factor: duckGain });
}

// ── ALC-322 : jeu croisé des stems entre platines & dosages adaptatifs ───────────────────────────

/** ALC-322 : gain d'ouverture PONCTUELLE d'un élément complémentaire (autre platine) sur une
 *  respiration instrumentale — assez présent pour être entendu, assez discret pour rester un appui. */
export const RESPIRATION_COMPLEMENT_GAIN = 0.35;
/** ALC-322 : une respiration plus courte que cela (une demi-mesure à 120 BPM) n'ouvre rien. */
export const RESPIRATION_COMPLEMENT_MIN_SECONDS = 2;
/**
 * ALC-322-2 : le complément n'est pas posé à un gain ABSOLU — il se place `RESPIRATION_COMPLEMENT_OFFSET`
 * (−6 dB) SOUS le tissu `other` restant de l'OST, borné par le plafond nominal
 * `RESPIRATION_COMPLEMENT_GAIN`. C'est la traduction de « audible mais discrète, sans doublon avec
 * l'instrumental restant » : mesuré sur 30 fenêtres réelles de 14 paires, un gain fixe laissait le
 * complément à −2,6 dB (médiane) du thème de l'OST et 11/30 fenêtres AU-DESSUS de lui.
 */
export const RESPIRATION_COMPLEMENT_OFFSET = 0.5;
/**
 * ALC-322-2 : passe-haut du complément. Mesuré : 40 % (médiane) de l'énergie du `other` d'une piste
 * chantée vit sous 250 Hz — exactement la bande de la basse/batterie de l'OST. Le complément est donc
 * filtré pendant la respiration, et rendu transparent (`_RELEASE_HZ`) en dehors.
 */
export const RESPIRATION_COMPLEMENT_HIGH_PASS_HZ = 250;
/** ALC-322-2 : valeur de repos du passe-haut du complément (transparente, aucun timbre déplacé). */
export const RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ = 20;
/** ALC-322-2 : borne haute du passe-haut du complément (jamais un filtre téléphonique). */
export const RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ = 1200;
/** ALC-322 : plancher du dosage de la réverbération partagée (ne jamais assécher complètement). */
export const GLUE_REVERB_MIN_WET = 0.04;
/** ALC-322 : plafond du dosage (miroir de `GLUE_REVERB_MAX_WET` de `player.ts`, pour la fonction pure). */
export const GLUE_REVERB_WET_CEILING = 0.3;
/** ALC-322 : réduction maximale du dosage `wet` sur une piste déjà chargée en réverbération/médiums. */
export const GLUE_REVERB_DENSITY_TRIM = 0.4;

/** ALC-322 : modification appliquée au gain d'un stem par l'orchestration (jamais par le DJ). */
export interface StemGainModifier {
  /** Facteur d'adoucissement (0 < f ≤ 1) — ex. ducking contextuel de `other` à 0,30. */
  factor?: number;
  /** Gain d'OUVERTURE ponctuelle : force le gain du stem pendant la fenêtre, MÊME s'il est muet par un
   *  preset (jamais un stem que le DJ a coupé lui-même — cf. `djOverride`). `null`/absent = aucun
   *  complément (le stem reprend son état de mute/volume). */
  openGain?: number | null;
  /** ALC-322-2 : passe-haut appliqué au stem par l'orchestration (Hz) — absent = repos transparent.
   *  Domaine FILTRE, pas domaine gain : `modifiedStemGain` l'ignore, seul `applyStemMutes` le route. */
  highPassHz?: number;
}

/**
 * ALC-322 — Gain effectif d'un stem sous orchestration : généralise la loi d'ALC-321.
 * `base = mute ? 0 : volume` ; un `openGain` autorise l'ouverture d'un stem muet PAR UN PRESET, mais
 * `djOverride = true` (le DJ a coupé ce stem pendant la lecture) **prime toujours** : l'automate ne
 * rouvre jamais un stem que l'utilisateur vient de couper. Le facteur d'adoucissement s'applique dans
 * tous les cas et ne concerne que les stems réellement audibles.
 */
export function modifiedStemGain(
  stem: string,
  muted: boolean,
  volume: number,
  mod?: StemGainModifier | null,
  options?: { djOverride?: boolean }
): number {
  const vol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
  // Les facteurs d'orchestration ne s'appliquent qu'au stem `other` (harmonie/médiums) : drums, bass
  // et voix gardent leur gain nominal — le conflit de ducking est spectral, pas rythmique.
  const factor = mod?.factor == null || stem !== 'other' ? 1 : clampFactor(mod.factor);
  // Une ouverture ponctuelle s'applique MÊME si le stem est muet par un preset (acapella : `other`
  // muet, élément mélodique prêté) — sauf si le DJ l'a coupé lui-même (`djOverride`).
  const opening = !options?.djOverride && mod?.openGain != null
    ? Math.max(0, Math.min(1, Number.isFinite(mod.openGain) ? mod.openGain : 0))
    : null;
  const base = opening != null ? opening : muted ? 0 : vol;
  return Number((base * factor).toFixed(6));
}

/** Facteur borné à [0,01 ; 1] — un adoucissement n'éteint jamais (jamais 0, jamais > 1). */
function clampFactor(f?: number | null): number {
  if (f == null || !Number.isFinite(f)) return 1;
  return Math.min(1, Math.max(0.01, f));
}

/**
 * ALC-322-2 — Gain du complément RELATIF au tissu restant de l'OST : `offset × RMS_other(OST) /
 * RMS_other(vocal)`, borné par le plafond nominal. Sans mesure exploitable (niveau manquant, `other`
 * de la platine vocale muet), le gain nominal est conservé — aucune régression.
 */
export function respirationComplementGain(args: {
  ostOtherRms?: number | null;
  vocalOtherRms?: number | null;
  maxGain?: number;
  offset?: number;
}): number {
  const maxGain = Math.min(1, Math.max(0.01, Number.isFinite(args.maxGain) ? (args.maxGain as number) : RESPIRATION_COMPLEMENT_GAIN));
  const offset = Number.isFinite(args.offset)
    ? Math.max(0, Math.min(1, args.offset as number))
    : RESPIRATION_COMPLEMENT_OFFSET;
  const ost = Number.isFinite(args.ostOtherRms as number) ? Math.max(0, args.ostOtherRms as number) : 0;
  const voc = Number.isFinite(args.vocalOtherRms as number) ? Math.max(0, args.vocalOtherRms as number) : 0;
  if (!(ost > 0) || !(voc > 0)) return maxGain;
  return Number(Math.min(maxGain, Math.max(0.01, offset * (ost / voc))).toFixed(4));
}

/** ALC-322 : respiration instrumentale où la platine VOCALE prête un élément mélodique/rythmique. */
export interface RespirationComplement {
  startSeconds: number;
  endSeconds: number;
  /** Stem de la platine vocale ouvert pendant la respiration (`other` = instrumentation/mélodie). */
  stem: 'other';
  /** Gain d'ouverture (0 < gain < 1) — relatif au tissu restant de l'OST (ALC-322-2). */
  gain: number;
  /** ALC-322-2 : passe-haut appliqué au complément pendant la respiration (Hz). */
  highPassHz: number;
}

/**
 * ALC-322 — Jeu croisé : pendant chaque respiration instrumentale, la platine VOCALE ouvre son stem
 * `other` (élément mélodique/riff de la piste chantée) au gain `RESPIRATION_COMPLEMENT_GAIN`, puis se
 * referme en douceur à la sortie. C'est ce qui évite le « trou » d'une respiration purement
 * instrumentale : la voix se tait, un élément complémentaire prend le relais, puis la voix revient.
 * Fonction PURE : bornes bornées à la durée, respirations trop courtes écartées, gain borné [0,01 ; 1].
 *
 * ALC-322-2 : quand l'appelant fournit les NIVEAUX réels (sondeurs purs `ostOtherRmsAt` /
 * `vocalOtherRmsAt`), le gain devient relatif au tissu restant (`respirationComplementGain`) au lieu
 * du plafond nominal — le complément reste discret et ne double plus le thème de l'OST.
 */
export function computeRespirationComplements(
  windows: { startSeconds: number; endSeconds: number }[] | null | undefined,
  args?: {
    gain?: number;
    minSeconds?: number;
    /** Niveau RMS du `other` de l'OST sur la fenêtre (0..1), ou `null` si non mesurable. */
    ostOtherRmsAt?: (w: { startSeconds: number; endSeconds: number }) => number | null;
    /** Niveau RMS du `other` de la platine vocale sur la fenêtre (0..1), ou `null`. */
    vocalOtherRmsAt?: (w: { startSeconds: number; endSeconds: number }) => number | null;
  }
): RespirationComplement[] {
  const nominal = Math.min(1, Math.max(0.01, Number.isFinite(args?.gain) ? (args!.gain as number) : RESPIRATION_COMPLEMENT_GAIN));
  const minSec = Number.isFinite(args?.minSeconds) ? Math.max(0, args!.minSeconds!) : RESPIRATION_COMPLEMENT_MIN_SECONDS;
  const out: RespirationComplement[] = [];
  for (const w of windows || []) {
    if (!Number.isFinite(w?.startSeconds) || !Number.isFinite(w?.endSeconds)) continue;
    const s = Math.max(0, w.startSeconds);
    const e = Math.max(s, w.endSeconds);
    if (e - s < minSec) continue;
    const gain = args?.ostOtherRmsAt
      ? respirationComplementGain({
          ostOtherRms: args.ostOtherRmsAt(w),
          vocalOtherRms: args.vocalOtherRmsAt ? args.vocalOtherRmsAt(w) : null,
          maxGain: nominal,
        })
      : nominal;
    out.push({
      startSeconds: Number(s.toFixed(3)),
      endSeconds: Number(e.toFixed(3)),
      stem: 'other',
      gain,
      highPassHz: RESPIRATION_COMPLEMENT_HIGH_PASS_HZ,
    });
  }
  return out.sort((a, b) => a.startSeconds - b.startSeconds);
}

/** ALC-322 : complément actif à l'instant `t` (null sinon). */
export function respirationComplementAt(
  complements: RespirationComplement[] | null | undefined,
  t: number
): RespirationComplement | null {
  const at = Number.isFinite(t) ? Math.max(0, t) : 0;
  for (const c of complements || []) {
    if (at >= c.startSeconds && at < c.endSeconds) return c;
  }
  return null;
}

/**
 * ALC-322 — Dosage de la *Shared Glue Reverb* adapté à la piste : une source déjà très chargée en
 * médiums (donc souvent déjà réverbérée — nappes, cordes, voix doublées) supporte moins de queue
 * supplémentaire. Le `wet` de base est réduit proportionnellement à l'encombrement médium et à la
 * densité vocale, avec un plancher `GLUE_REVERB_MIN_WET` : jamais de saturation empilée ni d'assèchement.
 */
export function reverbWetForTrack(args: {
  baseWet: number;
  midCongestionScore?: number | null;
  vocalActivityRatio?: number | null;
}): number {
  const base = Number.isFinite(args.baseWet) ? Math.max(0, args.baseWet) : GLUE_REVERB_MIN_WET;
  const congestion = Math.max(0, Math.min(1, Number.isFinite(args.midCongestionScore as number) ? (args.midCongestionScore as number) : 0));
  const vocal = Math.max(0, Math.min(1, Number.isFinite(args.vocalActivityRatio as number) ? (args.vocalActivityRatio as number) : 0));
  const load = Math.min(1, 0.7 * congestion + 0.5 * vocal);
  const wet = base * (1 - GLUE_REVERB_DENSITY_TRIM * load);
  // Plancher = min(base, GLUE_REVERB_MIN_WET) : on n'AUGMENTE jamais un dosage volontairement sec, et
  // on ne descend jamais à 0 (une réverbération partagée éteinte = collage perdu).
  const floor = Math.min(base, GLUE_REVERB_MIN_WET);
  return Number(Math.max(floor, Math.min(GLUE_REVERB_WET_CEILING, wet)).toFixed(4));
}

// ── ALC-323 : cohérence des chapitres & nettoyage de fin de séquence ────────────────────────────

/** ALC-323 : longueur minimale d'un chapitre affiché (mesures) — en dessous, ce n'est pas un repère
 *  musical mais du bruit de quantification : il est supprimé (et son temps absorbé par le voisin). */
export const ARRANGEMENT_CHAPTER_MIN_MEASURES = 1;

/**
 * ALC-323 — Normalise une liste de chapitres pour l'affichage et la lecture : tri chronologique,
 * **suppression des doublons** (même nature, mêmes bornes), **élimination des micro-chapitres**
 * (< `ARRANGEMENT_CHAPTER_MIN_MEASURES` mesures), **résolution des chevauchements** (chaque chapitre
 * commence au plus tôt à la fin du précédent — la chronologie affichée est strictement croissante) et
 * recalcul des bornes en mesures. Fonction PURE : aucune E/S, entrées dégénérées ignorées.
 */
export function normalizeArrangementChapters(
  chapters: ArrangementChapter[] | null | undefined,
  args?: { measureSec?: number; minMeasures?: number; firstDownbeatSeconds?: number }
): ArrangementChapter[] {
  const measureSec = Number.isFinite(args?.measureSec) && (args!.measureSec as number) > 0 ? args!.measureSec! : 2;
  const minSec = measureSec * (Number.isFinite(args?.minMeasures) ? Math.max(0, args!.minMeasures!) : ARRANGEMENT_CHAPTER_MIN_MEASURES);
  const fdbA = Math.max(0, Number.isFinite(args?.firstDownbeatSeconds) ? args!.firstDownbeatSeconds! : 0);
  const barOf = (t: number) => Math.max(1, Math.round((t - fdbA) / measureSec) + 1);
  const sorted = (chapters || [])
    .filter((c) => c && Number.isFinite(c.startSeconds) && Number.isFinite(c.endSeconds) && c.endSeconds > c.startSeconds)
    .slice()
    .sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  const out: ArrangementChapter[] = [];
  const seen = new Set<string>();
  for (const c of sorted) {
    const start = Math.max(0, c.startSeconds);
    const end = c.endSeconds;
    // Micro-chapitre (ou borne invalide) : pas un repère musical, écarté.
    if (end - start < minSec) continue;
    const key = `${c.kind}|${c.id}|${start.toFixed(3)}|${end.toFixed(3)}`;
    if (seen.has(key)) continue; // doublon strict
    // ALC-323 : un chapitre ENTIÈREMENT contenu dans un chapitre de MÊME nature déjà retenu est un
    // doublon parasite — on le supprime. En revanche on ne « découpe » JAMAIS les chapitres : une
    // respiration instrumentale est par nature NICHÉE dans la section chantée (elle doit rester
    // visible et jouée telle quelle), et un Final peut chevaucher la fin d'un refrain.
    const contained = out.some((o) => o.kind === c.kind && start >= o.startSeconds - 1e-6 && end <= o.endSeconds + 1e-6);
    if (contained) continue;
    seen.add(key);
    out.push({
      ...c,
      // ALC-323 : le libellé est TOUJOURS le libellé canonique de la nature — aucun chapitre ne peut
      // afficher un libellé incohérent (ou vide) après une génération IA bavarde.
      label: ARRANGEMENT_CHAPTER_LABELS[c.kind] ?? c.label,
      startSeconds: Number(start.toFixed(3)),
      endSeconds: Number(end.toFixed(3)),
      bar: barOf(start),
      endBar: barOf(end),
    });
  }
  return out;
}

/** ALC-323 : instantané de l'état TEMPORAIRE d'une séquence (ducking, compléments, réverbération).
 *  Tous les champs doivent revenir à ces valeurs à la fin d'une séquence — c'est ce que vérifient les
 *  tests de « fin de séquence propre ». */
export interface SequenceTeardownState {
  contextualDuckActive: false;
  contextualDuckWindows: ContextualDuckWindow[];
  respirationComplements: RespirationComplement[];
  /** Modificateurs de gain par platine (facteurs + ouvertures) — vidés. */
  stemModifiers: Record<'A' | 'B', Partial<Record<string, StemGainModifier>>>;
  /** Stems coupés par le DJ (overrides) — oubliés à la fin de la séquence. */
  djStemOverride: Record<'A' | 'B', Partial<Record<string, boolean>>>;
  /** Dosage `wet` de la réverbération partagée à restaurer. */
  reverbWet: number;
  /** ALC-331 : l'alternance appel-réponse est désarmée. */
  callResponseEnabled: false;
  /** ALC-331 : plus aucun plan d'alternance affiché/exécuté. */
  vocalCallResponsePlan: null;
  /** ALC-336 : plus aucun plan d'écho vocal A → B affiché/exécuté. */
  vocalEchoPlan: null;
  /** ALC-336 : aucun créneau d'écho vocal A ouvert en fin de séquence. */
  vocalEchoActive: false;
  /** ALC-337 : le doublage alterné de refrains/séquences est désarmé. */
  sequenceVocalDoublePlan: null;
  /** ALC-337 : aucune occurrence de doublage n'est active. */
  sequenceVocalDoubleSpeaker: null;
  /** Lecture occupée ? */
  playing: false;
  /** Phase transitoire de démarrage ? */
  starting: false;
}

/** ALC-323 — État de fin de séquence : aucune modulation temporaire, réverbération au nominal. */
export function sequenceTeardownReset(args?: { reverbWet?: number }): SequenceTeardownState {
  const wet = Number.isFinite(args?.reverbWet) ? Math.max(0, args!.reverbWet as number) : GLUE_REVERB_MIN_WET;
  return {
    contextualDuckActive: false,
    contextualDuckWindows: [],
    respirationComplements: [],
    stemModifiers: { A: {}, B: {} },
    djStemOverride: { A: {}, B: {} },
    reverbWet: wet,
    callResponseEnabled: false,
    vocalCallResponsePlan: null,
    vocalEchoPlan: null,
    vocalEchoActive: false,
    sequenceVocalDoublePlan: null,
    sequenceVocalDoubleSpeaker: null,
    playing: false,
    starting: false,
  };
}

// ── ALC-324 : allègement harmonique / tempo quand l'écart est marqué ─────────────────────────────

/** ALC-324 : facteur appliqué à `other` (et aux couches mélodiques concurrentes) sur un mashup
 *  harmoniquement éloigné ou tempo très décalé — la voix et le thème principal restent clairs. */
export const HARMONIC_CLASH_FACTOR = 0.4;
/** ALC-324 : facteur intermédiaire (écart marqué mais encore voisin). */
export const HARMONIC_TENSION_FACTOR = 0.65;
/** ALC-324 : plancher commun des facteurs d'allègement (on ne réduit jamais à zéro). */
export const OTHER_COST_MIN_FACTOR = 0.25;
/** ALC-324 : écart de tempo (après normalisation d'octave) au-delà duquel on allège. */
export const TEMPO_TENSION_RATIO = 0.12;
export const TEMPO_CLASH_RATIO = 0.2;

/** ALC-324 : sévérité d'un écart harmonique / tempo pour un mashup. */
export type MashupClashSeverity = 'none' | 'tension' | 'clash';

/** ALC-324 : verdict d'écart et facteur d'allègement à appliquer au stem `other`. */
export interface MashupClashVerdict {
  severity: MashupClashSeverity;
  /** Facteur dans `[OTHER_COST_MIN_FACTOR ; 1]` — 1 = aucune raison d'alléger. */
  factor: number;
  /** Écart en quintes (chemin court) entre les deux clés, et écart de tempo normalisé constaté. */
  ring: number;
  tempoDelta: number;
  reason: string;
  /**
   * ALC-352 : la distance HUMAINE de l'écart (`un demi-ton`, `un triton`…), lue sur la roue — jamais
   * un compte de quintes seul, qui se lit comme deux octaves et demie alors que 5 pas valent un
   * demi-ton (8A → 1A : La mineur / Sol# mineur).
   */
  interval: string | null;
  /**
   * ALC-352 : vrai quand l'écart vaut UN DEMI-TON (5 pas de roue) ou un TRITON (6 pas) — les deux
   * frottements que l'oreille ne pardonne pas. Le moteur les signale et conseille une conduite ;
   * il ne « transpose » rien : le PITCH des platines est une CADENCE, jamais une transposition.
   */
  semitone: boolean;
  /** Conduite conseillée quand l'écart est un demi-ton / un triton ; `null` sinon. */
  advice: string | null;
}

/**
 * ALC-324 — Allègement harmonique & spectral : sur un mashup dont les clés sont éloignées (hors
 * voisinage et relatif : `isDissonant` d'ALC-143, écart ≥ 3 quintes) ou dont les tempos restent
 * décalés après normalisation d'octave (> 12 % → tension, > 20 % → conflit), la superposition DENSE
 * de `other` et des couches mélodiques concurrentes sous le chant est réduite — on privilégie la
 * clarté de la voix / du thème principal et des respirations aérées. Fonction PURE : deux clés et
 * deux tempos en entrée, aucun accès audio ni état.
 */
export function mashupClashVerdict(args: {
  camelotA?: string | null;
  camelotB?: string | null;
  bpmA?: number | null;
  bpmB?: number | null;
  effectiveBpmA?: number | null;
  effectiveBpmB?: number | null;
}): MashupClashVerdict {
  const a = (args.camelotA || '').trim();
  const b = (args.camelotB || '').trim();
  const rel = a && b ? relationFrom(parseCamelot(a), parseCamelot(b)) : null;
  const ring = rel ? rel.ring : 0;
  // Écart de tempo : on compare les tempos EFFECTIFS quand ils sont fournis (pitch appliqué), sinon
  // les tempos nominaux normalisés à l'octave la plus proche.
  const bpmA = Number(args.effectiveBpmA ?? args.bpmA ?? 0);
  const bpmB = Number(args.effectiveBpmB ?? args.bpmB ?? 0);
  let tempoDelta = 0;
  if (bpmA > 0 && bpmB > 0) {
    // ALC-325 : replier l'OCTAVE AVANT de mesurer l'écart — sinon un duo simplement à l'octave
    // (163,0 face à 96,2) était compté comme un « conflit de tempo » à 69 % et allégeait le mix à tort.
    const { ratio } = computeNormalizedTempoRatio(bpmB, bpmA);
    const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
    // Écart SYMÉTRIQUE : accélérer de ×1,2333 et ralentir de ÷1,2333 sont le même écart musical.
    tempoDelta = Math.abs(Math.max(r, 1 / r) - 1);
  }
  const harmonicClash = !!rel && isDissonant(rel);
  const harmonicTension = !!rel && !rel.rel && ring === 2;
  const tempoClash = tempoDelta > TEMPO_CLASH_RATIO;
  const tempoTension = tempoDelta > TEMPO_TENSION_RATIO;
  if (harmonicClash || tempoClash) {
    const factor = harmonicClash && tempoClash ? OTHER_COST_MIN_FACTOR : HARMONIC_CLASH_FACTOR;
    const interval = harmonicClash ? harmonicIntervalText(ring) : null;
    const semitone = harmonicClash && (ring === 5 || ring === 6);
    return {
      severity: 'clash',
      factor,
      ring,
      tempoDelta: Number(tempoDelta.toFixed(4)),
      reason: harmonicClash
        ? tempoClash
          ? `écart harmonique de ${ring} quintes (${interval}) + tempo décalé de ${(tempoDelta * 100).toFixed(1)} %`
          : `écart harmonique de ${ring} quintes (${interval}, hors voisinage et relatif)`
        : `tempo décalé de ${(tempoDelta * 100).toFixed(1)} % après normalisation d'octave`,
      interval,
      semitone,
      advice: semitone
        ? ring === 5
          ? 'Un demi-ton sépare les deux tonalités : aucun réglage de cadence ne les accorde (le PITCH ne transpose pas). Choisir une autre piste, ou passer par une mesure-pivot avant la superposition.'
          : 'Les deux tonalités sont séparées d’un triton : la superposition frontale frotte. Garder l’accompagnement sous la voix, ou passer par une mesure-pivot.'
        : null,
    };
  }
  if (harmonicTension || tempoTension) {
    return {
      severity: 'tension',
      factor: HARMONIC_TENSION_FACTOR,
      ring,
      tempoDelta: Number(tempoDelta.toFixed(4)),
      interval: harmonicTension ? harmonicIntervalText(ring) : null,
      semitone: false,
      advice: null,
      reason: harmonicTension
        ? 'transition énergétique (+2 quintes)'
        : `tempo décalé de ${(tempoDelta * 100).toFixed(1)} %`,
    };
  }
  return {
    severity: 'none',
    factor: 1,
    ring,
    tempoDelta: Number(tempoDelta.toFixed(4)),
    interval: null,
    semitone: false,
    advice: null,
    reason: 'clés voisines ou relatives, tempos alignés',
  };
}

/**
 * ALC-324 — Combine plusieurs raisons d'alléger le même stem : c'est le PLUS FORT allègement qui
 * s'applique (jamais la somme, qui creuserait le mix), borné par `OTHER_COST_MIN_FACTOR` et 1.
 * Utilisé pour faire cohabiter le ducking contextuel d'ALC-321 et l'allègement harmonique d'ALC-324.
 */
export function combineOtherFactors(...factors: (number | null | undefined)[]): number {
  let out = 1;
  for (const f of factors) {
    if (f == null || !Number.isFinite(f)) continue;
    out = Math.min(out, f);
  }
  return Math.min(1, Math.max(OTHER_COST_MIN_FACTOR, out));
}

// ── ALC-326 : allègement renforcé sur conflit harmonique FORT / montée finale ────────────────────

/** ALC-326 : approfondissement de l'allègement quand une VOIX est réellement active (place du chant). */
export const CLASH_VOCAL_DEEPEN = 0.8;
/** ALC-326 : à partir de cette fraction de la séquence, on est dans la MONTÉE FINALE. */
export const FINAL_BUILD_PROGRESS = 0.75;

/**
 * ALC-326 — Facteur appliqué à `other` au-delà du verdict d'écart : sur un conflit harmonique FRANC
 * (≥ 3 quintes hors relatif, ex. 8A vs 11B) ou un écart de tempo marqué, la concurrence spectrale sous
 * le chant est réduite davantage (`CLASH_VOCAL_DEEPEN`) et, dans la MONTÉE FINALE
 * (`sequenceProgress ≥ FINAL_BUILD_PROGRESS`), l'empilement est plafonné au plancher commun
 * `OTHER_COST_MIN_FACTOR` — c'est le facteur le plus sévère qui s'applique, jamais une somme.
 * Ne touche JAMAIS `drums`, `bass` ni `vocals` : seul `other` est concerné (le mix du DJ reste roi).
 * Fonction PURE.
 */
export function clashOtherFactor(args: {
  severity: MashupClashSeverity | 'none';
  vocalActive?: boolean;
  sequenceProgress?: number;
}): number {
  const base =
    args.severity === 'clash'
      ? HARMONIC_CLASH_FACTOR
      : args.severity === 'tension'
        ? HARMONIC_TENSION_FACTOR
        : 1;
  if (base >= 1) return 1; // aucun conflit : mix nominal, aucune modulation
  let factor = base;
  if (args.vocalActive) factor *= CLASH_VOCAL_DEEPEN;
  const progress = Number.isFinite(args.sequenceProgress) ? (args.sequenceProgress as number) : 0;
  if (progress >= FINAL_BUILD_PROGRESS) factor = Math.min(factor, OTHER_COST_MIN_FACTOR);
  return Math.max(OTHER_COST_MIN_FACTOR, Math.min(1, Math.round(factor * 10000) / 10000));
}

// ── ALC-331 : l'instrumental de la platine SECONDAIRE ne doit pas alourdir un mashup en conflit ──

/** ALC-331 : creusement supplémentaire appliqué à `other` de la platine SECONDAIRE (×0,7). */
export const SECONDARY_OTHER_DEEPEN = 0.7;

/** ALC-331 : facteur auquel `other` de la platine secondaire est ramené sur un conflit FRANC —
 *  l'accompagnement concurrent de la platine secondaire est COUPÉ de fait (≈ −12 dB), tandis que
 *  l'ancre du mashup garde le plancher commun (le mix ne s'effondre jamais). */
export const SECONDARY_OTHER_CUT_FACTOR = OTHER_COST_MIN_FACTOR;

export interface SecondaryInstrumentalPolicy {
  /** Faut-il COUPER `other` de la platine secondaire (accompagnement parasite retiré) ? */
  cutOther: boolean;
  /** Facteur d'allègement à poser sur `other` (1 = aucune modulation). */
  factor: number;
  /** Le geste du DJ prime : `other` coupé à la main → aucune automatisation. */
  blocked: boolean;
  reason: string;
}

/**
 * ALC-331 — Sur un duo harmoniquement éloigné (`≥ 3 quintes`, ex. **8A vs 11B**) ou un tempo franchement
 * décalé, l'accompagnement de la platine **SECONDAIRE** (l'instrumental qui vient s'empiler sous la voix
 * de l'autre) est non seulement atténué mais **coupé** : il « froisse » le mashup à la moindre note
 * étrangère. Sur une simple `tension`, il est seulement creusé. `drums`, `bass` et `vocals` de cette
 * platine restent **intacts** (le groove et la voix ne sont jamais touchés) et un `other` coupé À LA MAIN
 * par le DJ (`djOverride`) **bloque** toute automatisation. Fonction PURE.
 */
export function secondaryInstrumentalPolicy(args: {
  severity: MashupClashSeverity | 'none';
  djOverrideOther?: boolean;
  sequenceProgress?: number;
}): SecondaryInstrumentalPolicy {
  if (args.djOverrideOther) {
    return { cutOther: false, factor: 1, blocked: true, reason: '`other` coupé à la main par le DJ — aucune automatisation' };
  }
  if (args.severity === 'none') {
    return { cutOther: false, factor: 1, blocked: false, reason: 'duo sans conflit — accompagnement laissé tel quel' };
  }
  const progress = Number.isFinite(args.sequenceProgress) ? (args.sequenceProgress as number) : 0;
  if (args.severity === 'clash') {
    return {
      cutOther: true,
      factor: SECONDARY_OTHER_CUT_FACTOR,
      blocked: false,
      reason: 'conflit franc : l’instrumental de la platine secondaire est coupé sous la voix (drums/bass/vocals intacts)',
    };
  }
  const factor = Math.max(
    OTHER_COST_MIN_FACTOR,
    Math.min(1, Math.round(HARMONIC_TENSION_FACTOR * SECONDARY_OTHER_DEEPEN * 10000) / 10000)
  );
  void progress;
  return {
    cutOther: false,
    factor,
    blocked: false,
    reason: `tension : instrumental secondaire creusé (${factor})`,
  };
}

// ── ALC-326 : lisibilité des TRANSITIONS entre chapitres du Rouleau ─────────────────────────────

/** ALC-326 : nature de la transition qui AMÈNE le chapitre courant (repère du Rouleau). */
export type ChapterTransitionKind = 'open' | 'fade' | 'breath' | 'close';

/**
 * ALC-326 — Nature de la transition menant au chapitre courant, déduite des seuls chapitres voisins
 * (fonction PURE, aucune donnée inventée) :
 *   • premier chapitre → `open`  — entrée du programme (fondu d'ouverture) ;
 *   • le chapitre courant est instrumental/chant coupé → `breath` — respiration : la voix sort en fondu ;
 *   • dernier chapitre → `close` — sortie de programme (fondu de fermeture) ;
 *   • sinon → `fade`             — fondu doux de 180 ms entre deux sections chantées/instrumentales.
 * Sert à dessiner une fine réglette de transition entre les pastilles (aucune hauteur ajoutée) et à
 * l'annoncer au survol.
 */
export function chapterTransitionKind(
  chapters: { kind: string; instrumental?: boolean }[],
  index: number
): ChapterTransitionKind {
  if (!(index >= 0) || index >= chapters.length) return 'fade';
  if (index === 0) return 'open';
  if (index === chapters.length - 1) return 'close';
  const cur = chapters[index];
  if (cur?.instrumental || cur?.kind === 'respiration') return 'breath';
  return 'fade';
}

/** ALC-326 : libellé lisible d'une transition (survol de la réglette). */
export const CHAPTER_TRANSITION_LABELS: Record<ChapterTransitionKind, string> = {
  open: 'Ouverture — fondu d’entrée 60 ms',
  fade: 'Transition — fondu 180 ms, groove préservé',
  breath: 'Respiration — la voix sort en fondu 180 ms',
  close: 'Fermeture — fondu de sortie 180 ms',
};

// ── ALC-336 : Écho Vocal A → B (réponse rythmique différée / contre-chant spatialisé) ────────────

/** ALC-336 : atténuation de mise en retrait du vocal A en écho face au lead B (−5 dB, dans [−6 ; −4]). */
export const VOCAL_ECHO_ATTENUATION_DB = -5;
/** ALC-336 : gain linéaire correspondant à −5 dB (≈ 0,5623). */
export const VOCAL_ECHO_GAIN = Math.round(Math.pow(10, VOCAL_ECHO_ATTENUATION_DB / 20) * 10000) / 10000;
/** ALC-336 : filtrage bande passante léger (espace lointain / téléphone) sur le vocal A en écho. */
export const VOCAL_ECHO_HIGHPASS_HZ = 360;
export const VOCAL_ECHO_LOWPASS_HZ = 3800;
/** ALC-336 : fréquences nominales du canal `vocals` dans `player.ts` (restauration stricte au repos). */
export const VOCAL_ECHO_NOMINAL_HIGHPASS_HZ = 85;
export const VOCAL_ECHO_NOMINAL_LOWPASS_HZ = 11500;
/** ALC-336 : surcroît dosé d'envoi vers la *Shared Glue Reverb* (espace lointain sans noyer le mix). */
export const VOCAL_ECHO_REVERB_SEND_FACTOR = 1.55;
/** ALC-336 : rampes douces d'ouverture / fermeture (≥ 60–90 ms, sans clic ni coupure sèche). */
export const VOCAL_ECHO_RAMP_MS = 80;
export const VOCAL_ECHO_CLOSE_RAMP_MS = 65;
/** ALC-336 : respiration / fin de phrase minimale de B (en temps) pour insérer un écho vocal A. */
export const VOCAL_ECHO_MIN_BREATH_BEATS = 1;
/** ALC-336 : écart de tempo normalisé maximal toléré pour autoriser l'écho vocal (12 %). */
export const VOCAL_ECHO_MAX_TEMPO_DELTA = 0.12;
/** ALC-336 : activité vocale minimale sur A quand la télémétrie est connue. */
export const VOCAL_ECHO_MIN_ACTIVITY_A = 0.04;

export type VocalEchoOffsetBeats = 0.5 | 1 | 2;

export interface VocalEchoProfileSpec {
  enabled: boolean;
  gainLinear: number;
  attenuationDb: number;
  highPassHz: number;
  lowPassHz: number;
  reverbSendFactor: number;
  rampMs: number;
}

export interface VocalEchoSlot {
  startSeconds: number;
  endSeconds: number;
  startBar: number;
  endBar: number;
  offsetBeats: VocalEchoOffsetBeats;
  gain: number;
  reason: string;
}

export interface VocalEchoOpportunityInput {
  /** Les deux platines ont-elles leur stem `vocals` prêt ? */
  vocalsReadyA: boolean;
  vocalsReadyB: boolean;
  /** Le DJ a-t-il coupé manuellement `vocals` sur A ou B (`_djStemOverride`) ? */
  djCutVocalsA?: boolean;
  djCutVocalsB?: boolean;
  /** Activité vocale télémesurée sur A (optionnelle : si fournie et < 0,04, A n'a pas de voix). */
  vocalActivityA?: number | null;
  /** Clés Camelot des deux platines (ex. '8A', '8B', '9A'). */
  camelotA?: string | null;
  camelotB?: string | null;
  /** Tempos bruts ou effectifs (normalisés à l'octave la plus proche avant comparaison). */
  bpmA?: number | null;
  bpmB?: number | null;
  effectiveBpmA?: number | null;
  effectiveBpmB?: number | null;
  /** Tempo maître de quantification des créneaux (repli 120 BPM). */
  masterBpm?: number | null;
  /** Origine de la mesure 1 (secondes). */
  firstDownbeatSeconds?: number | null;
  /** Durée de la séquence (secondes, optionnelle). */
  durationSeconds?: number | null;
  /** Fenêtres de respiration / silence du vocal B. */
  bBreathWindows?: { startSeconds: number; endSeconds: number }[];
  /** Fins de phrase / strophe du vocal B (optionnel : complément aux respirations). */
  bPhraseEnds?: { endSeconds: number; nextStartSeconds?: number }[];
  /** Offset rythmique préféré si compatible avec la fenêtre (0.5, 1 ou 2 temps). */
  preferredOffsetBeats?: VocalEchoOffsetBeats;
}

export interface VocalEchoPlan {
  eligible: boolean;
  reason: string;
  offsetBeats: VocalEchoOffsetBeats;
  profile: VocalEchoProfileSpec;
  slots: VocalEchoSlot[];
}

/**
 * ALC-336 — Spec pure `nominal → cible` du traitement spatial d'écho vocal sur le Deck A :
 *   - actif : −5 dB (gain ≈ 0,5623), HP 360 Hz / LP 3800 Hz (espace lointain), envoi Glue Reverb ×1,55 ;
 *   - inactif : retour EXACT au nominal (gain 1, HP 85 Hz, LP 11 500 Hz, envoi ×1).
 */
export function vocalEchoProfileSpec(enabled: boolean): VocalEchoProfileSpec {
  if (!enabled) {
    return {
      enabled: false,
      gainLinear: 1,
      attenuationDb: 0,
      highPassHz: VOCAL_ECHO_NOMINAL_HIGHPASS_HZ,
      lowPassHz: VOCAL_ECHO_NOMINAL_LOWPASS_HZ,
      reverbSendFactor: 1,
      rampMs: VOCAL_ECHO_RAMP_MS,
    };
  }
  return {
    enabled: true,
    gainLinear: VOCAL_ECHO_GAIN,
    attenuationDb: VOCAL_ECHO_ATTENUATION_DB,
    highPassHz: VOCAL_ECHO_HIGHPASS_HZ,
    lowPassHz: VOCAL_ECHO_LOWPASS_HZ,
    reverbSendFactor: VOCAL_ECHO_REVERB_SEND_FACTOR,
    rampMs: VOCAL_ECHO_RAMP_MS,
  };
}

/**
 * ALC-336 — Décision pure et déterministe : évalue si le duo se prête à l'insertion du vocal A en
 * écho rythmique spatialisé face au vocal B.
 *   1. Disponibilité des stems `vocals` sur A et B + respect strict du mute manuel DJ (`_djStemOverride`).
 *   2. Compatibilité harmonique (même clé, relatif A↔B ou voisin ±1 quinte) et écart de tempo normalisé ≤ 12 %.
 *   3. Opportunité structurelle : respirations ou fins de phrase de B (≥ 1 temps) permettant une réponse
 *      quantifiée sur la grille (0,5 / 1 / 2 temps) sans collision frontale continue.
 */
export function evaluateVocalEchoOpportunity(input: VocalEchoOpportunityInput): VocalEchoPlan {
  const reject = (reason: string): VocalEchoPlan => ({
    eligible: false,
    reason,
    offsetBeats: 1,
    profile: vocalEchoProfileSpec(false),
    slots: [],
  });

  // 1. Disponibilité des stems & respect absolu du DJ
  if (!input.vocalsReadyA || !input.vocalsReadyB) {
    return reject('Stems vocaux A et B requis pour l’écho vocal');
  }
  if (input.djCutVocalsA || input.djCutVocalsB) {
    return reject('Stem vocals coupé manuellement par le DJ');
  }
  if (
    input.vocalActivityA != null &&
    Number.isFinite(input.vocalActivityA) &&
    input.vocalActivityA < VOCAL_ECHO_MIN_ACTIVITY_A
  ) {
    return reject('Activité vocale insuffisante sur Deck A');
  }

  // 2. Compatibilité harmonique (même clé, relatif A↔B ou voisin ±1 quinte) & rythmique (≤ 12 %)
  const keyA = (input.camelotA || '').trim();
  const keyB = (input.camelotB || '').trim();
  if (keyA && keyB) {
    const parsedA = parseCamelot(keyA);
    const parsedB = parseCamelot(keyB);
    const rel = parsedA && parsedB ? relationFrom(parsedA, parsedB) : null;
    const harmonicOk = !!rel && !isDissonant(rel) && (rel.rel || rel.ring <= 1);
    if (!harmonicOk) {
      return reject(`Écart harmonique incompatible (${keyA} vs ${keyB}) pour l’écho vocal`);
    }
  }
  const bpmA = Number(input.effectiveBpmA ?? input.bpmA ?? 0);
  const bpmB = Number(input.effectiveBpmB ?? input.bpmB ?? 0);
  if (bpmA > 0 && bpmB > 0) {
    const { ratio } = computeNormalizedTempoRatio(bpmB, bpmA);
    const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
    const tempoDelta = Math.abs(Math.max(r, 1 / r) - 1);
    if (tempoDelta > VOCAL_ECHO_MAX_TEMPO_DELTA) {
      return reject(`Écart de tempo normalisé trop marqué (${Math.round(tempoDelta * 100)} %)`);
    }
  }

  // 3. Opportunité structurelle : respirations et fins de phrase de B (≥ 1 temps)
  const masterBpm =
    Number.isFinite(input.masterBpm) && (input.masterBpm as number) > 0
      ? (input.masterBpm as number)
      : bpmA > 0
        ? bpmA
        : bpmB > 0
          ? bpmB
          : 120;
  const beatSec = 60 / masterBpm;
  const measureSec = 4 * beatSec;
  const fdb =
    Number.isFinite(input.firstDownbeatSeconds) && (input.firstDownbeatSeconds as number) >= 0
      ? (input.firstDownbeatSeconds as number)
      : 0;
  const maxDur =
    Number.isFinite(input.durationSeconds) && (input.durationSeconds as number) > 0
      ? (input.durationSeconds as number)
      : Number.POSITIVE_INFINITY;
  const minWindowSec = VOCAL_ECHO_MIN_BREATH_BEATS * beatSec;

  const rawWindows: { startSeconds: number; endSeconds: number; reason: string }[] = [];
  for (const w of input.bBreathWindows ?? []) {
    if (!Number.isFinite(w.startSeconds) || !Number.isFinite(w.endSeconds)) continue;
    const s = Math.max(fdb, w.startSeconds);
    const e = Math.min(maxDur, w.endSeconds);
    if (e - s >= minWindowSec - 1e-6) {
      rawWindows.push({ startSeconds: s, endSeconds: e, reason: 'Respiration vocale B' });
    }
  }
  for (const p of input.bPhraseEnds ?? []) {
    if (!Number.isFinite(p.endSeconds)) continue;
    const s = Math.max(fdb, p.endSeconds);
    const e = Math.min(
      maxDur,
      Number.isFinite(p.nextStartSeconds) ? (p.nextStartSeconds as number) : s + 2 * beatSec
    );
    if (e - s >= minWindowSec - 1e-6) {
      rawWindows.push({ startSeconds: s, endSeconds: e, reason: 'Fin de phrase vocale B' });
    }
  }

  if (!rawWindows.length) {
    return reject('Aucune respiration ou fin de phrase exploitable sur Deck B');
  }

  // Tri chronologique et fusion des fenêtres qui se chevauchent
  rawWindows.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  const merged: { startSeconds: number; endSeconds: number; reason: string }[] = [];
  for (const w of rawWindows) {
    const prev = merged[merged.length - 1];
    if (prev && w.startSeconds <= prev.endSeconds + 0.05) {
      prev.endSeconds = Math.max(prev.endSeconds, w.endSeconds);
    } else {
      merged.push({ ...w });
    }
  }

  const slots: VocalEchoSlot[] = [];
  const pref = input.preferredOffsetBeats;
  for (const w of merged) {
    const durBeats = (w.endSeconds - w.startSeconds) / beatSec;
    if (durBeats < VOCAL_ECHO_MIN_BREATH_BEATS - 1e-6) continue;
    // Choix de l'offset quantifié (0,5 / 1 / 2 temps) laissant au moins 0,5 temps d'écho audible
    let offsetBeats: VocalEchoOffsetBeats;
    if (pref && durBeats >= pref + 0.5) {
      offsetBeats = pref;
    } else if (durBeats >= 4) {
      offsetBeats = 1;
    } else if (durBeats >= 2.5) {
      offsetBeats = 1;
    } else {
      offsetBeats = 0.5;
    }
    // Quantification de l'entrée d'écho sur la demi-mesure / demi-temps de la grille
    const rawStart = w.startSeconds + offsetBeats * beatSec;
    const halfBeat = 0.5 * beatSec;
    const quantizedStart = fdb + Math.ceil(Math.max(0, rawStart - fdb) / halfBeat - 1e-6) * halfBeat;
    const startSeconds = Math.max(w.startSeconds, quantizedStart);
    const endSeconds = w.endSeconds;
    if (endSeconds - startSeconds < 0.45 * beatSec) continue;
    const startBar = Math.max(1, Math.floor(Math.max(0, startSeconds - fdb) / measureSec) + 1);
    const endBar = Math.max(startBar, Math.ceil(Math.max(0, endSeconds - fdb) / measureSec));
    slots.push({
      startSeconds: Math.round(startSeconds * 1000) / 1000,
      endSeconds: Math.round(endSeconds * 1000) / 1000,
      startBar,
      endBar,
      offsetBeats,
      gain: VOCAL_ECHO_GAIN,
      reason: w.reason,
    });
  }

  if (!slots.length) {
    return reject('Fenêtres de respiration trop courtes pour un écho quantifié');
  }

  const primaryOffset = slots[0].offsetBeats;
  const keyNote = keyA && keyB ? `${keyA}×${keyB}` : 'harmonie libre';
  return {
    eligible: true,
    reason: `Écho vocal A → B (${slots.length} créneau${slots.length > 1 ? 'x' : ''}, +${primaryOffset} tps, ${keyNote})`,
    offsetBeats: primaryOffset,
    profile: vocalEchoProfileSpec(true),
    slots,
  };
}

/**
 * ALC-336 — Retourne le créneau d'écho vocal A actif à l'instant `seconds`, ou `null`.
 * Referme IMMÉDIATEMENT si le DJ a coupé `vocals` sur A (`djCutVocalsA`) ou si B reprend une phrase
 * dense hors respiration (`bDenseVocalNow`). Fonction PURE.
 */
export function vocalEchoSlotAt(
  plan: VocalEchoPlan | null | undefined,
  seconds: number,
  bDenseVocalNow = false,
  djCutVocalsA = false
): VocalEchoSlot | null {
  if (!plan?.eligible || !plan.slots.length) return null;
  if (djCutVocalsA || bDenseVocalNow) return null;
  if (!Number.isFinite(seconds)) return null;
  for (const s of plan.slots) {
    if (seconds >= s.startSeconds && seconds < s.endSeconds) return s;
  }
  return null;
}

// ── ALC-337 : doublage alterné des séquences / refrains (Vocal A → Vocal B) ───────────────────

export type SequenceVocalSpeaker = 'A' | 'B';
export type SequenceVocalDoubleMode = 'cycle' | 'hold-second';

export interface RepeatedSequenceOccurrence {
  /** Clé explicite commune aux occurrences, prioritaire au titre (ex. `chorus-main`). */
  sequenceKey?: string | null;
  /** Libellé du repère ou du chapitre (`Refrain 1`, `Chorus 2`, `Hook`). */
  label?: string | null;
  /** Type structurel de la section. */
  kind?: string | null;
  /** Mesure d'entrée incluse, sur l'axe maître de la partition. */
  startBar: number;
  /** Dernière mesure incluse. Si absente, elle est bornée par le repère suivant. */
  endBar?: number;
}

export interface SequenceVocalDoubleWindow {
  sequenceKey: string;
  occurrence: number;
  totalOccurrences: number;
  startBar: number;
  endBar: number;
  speaker: SequenceVocalSpeaker;
  label: string;
}

export interface SequenceVocalDoublePlan {
  enabled: boolean;
  mode: SequenceVocalDoubleMode;
  reason: string;
  windows: SequenceVocalDoubleWindow[];
}

export interface BuildSequenceVocalDoublePlanInput {
  occurrences: RepeatedSequenceOccurrence[];
  vocalsReadyA: boolean;
  vocalsReadyB: boolean;
  vocalActivityA?: number | null;
  vocalActivityB?: number | null;
  djCutVocalsA?: boolean;
  djCutVocalsB?: boolean;
  /** `cycle`: A/B/A/B… ; `hold-second`: première A, puis B conservé sur les autres répétitions. */
  mode?: SequenceVocalDoubleMode;
  minActivity?: number;
}

function sequenceIdentity(o: RepeatedSequenceOccurrence): { key: string; label: string; eligible: boolean } {
  const label = (o.label ?? '').trim();
  const explicit = (o.sequenceKey ?? '').trim().toLowerCase();
  const text = `${o.kind ?? ''} ${label}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const eligible = !!explicit || /refrain|chorus|hook|sequence|sequence/.test(text);
  const identity = explicit || text
    .replace(/(^|[^a-z0-9])(?:refrain|chorus|hook|sequence)(?=$|[^a-z0-9])/g, ' ')
    .replace(/(^|[^a-z0-9])(?:partie|part|occurrence|repetition|repeat|n(?:o|°)?\s*)?\d+(?=$|[^a-z0-9])/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-') || (eligible ? 'refrain' : '');
  return { key: identity, label: label || o.kind || 'Séquence répétée', eligible };
}

/**
 * ALC-337 — Détecte les séquences/refrains explicitement répétés et distribue leurs occurrences :
 * 1re occurrence = Vocal A, 2e = Vocal B, puis A/B/A/B… (`cycle`) ou Vocal B conservé (`hold-second`).
 * Déterministe, pur, aucune fenêtre ne se chevauche : l'occurrence suivante borne la précédente.
 * Refuse si les voix/stems sont indisponibles, si l'activité est sous le seuil, ou si un mute manuel
 * `_djStemOverride` est posé sur l'une des deux voix.
 */
export function buildSequenceVocalDoublePlan(
  input: BuildSequenceVocalDoublePlanInput
): SequenceVocalDoublePlan {
  const mode = input.mode === 'hold-second' ? 'hold-second' : 'cycle';
  const reject = (reason: string): SequenceVocalDoublePlan => ({ enabled: false, mode, reason, windows: [] });
  if (!input.vocalsReadyA || !input.vocalsReadyB) return reject('Deux stems vocals prêts sont requis');
  if (input.djCutVocalsA || input.djCutVocalsB) return reject('Mute vocal manuel du DJ : doublage désarmé');
  const minActivity = Number.isFinite(input.minActivity) ? Math.max(0, input.minActivity as number) : 0.04;
  if (
    (input.vocalActivityA != null && Number.isFinite(input.vocalActivityA) && input.vocalActivityA < minActivity) ||
    (input.vocalActivityB != null && Number.isFinite(input.vocalActivityB) && input.vocalActivityB < minActivity)
  ) return reject('Activité vocale insuffisante sur l’une des platines');

  const allSorted = input.occurrences
    .filter((o) => Number.isFinite(o.startBar) && o.startBar >= 1)
    .map((o) => ({ occurrence: o, identity: sequenceIdentity(o) }))
    .sort((a, b) => a.occurrence.startBar - b.occurrence.startBar);
  const sorted = allSorted.filter((x) => x.identity.eligible && !!x.identity.key);
  const groups = new Map<string, typeof sorted>();
  for (const entry of sorted) {
    const group = groups.get(entry.identity.key) ?? [];
    group.push(entry);
    groups.set(entry.identity.key, group);
  }

  const windows: SequenceVocalDoubleWindow[] = [];
  for (const [sequenceKey, group] of groups) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      const current = group[i];
      const nextCue = allSorted.find((candidate) => candidate.occurrence.startBar > current.occurrence.startBar);
      const inferredEnd = nextCue ? nextCue.occurrence.startBar - 1 : Number.POSITIVE_INFINITY;
      const rawEnd = Number.isFinite(current.occurrence.endBar)
        ? Math.min(inferredEnd, current.occurrence.endBar as number)
        : inferredEnd;
      const endBar = Number.isFinite(rawEnd) ? Math.floor(rawEnd) : Math.floor(current.occurrence.startBar + 31);
      if (endBar < current.occurrence.startBar) continue;
      const speaker: SequenceVocalSpeaker = mode === 'hold-second' && i >= 1 ? 'B' : i % 2 === 0 ? 'A' : 'B';
      windows.push({
        sequenceKey,
        occurrence: i + 1,
        totalOccurrences: group.length,
        startBar: Math.floor(current.occurrence.startBar),
        endBar,
        speaker,
        label: current.identity.label,
      });
    }
  }
  windows.sort((a, b) => a.startBar - b.startBar || a.endBar - b.endBar);
  // Deux motifs différents peuvent annoncer la même mesure : garder un seul écrivain vocal par barre.
  const uniqueStarts = windows.filter((w, i) => i === 0 || w.startBar > windows[i - 1].startBar);
  windows.splice(0, windows.length, ...uniqueStarts);
  // Chevauchements : tronquer à la mesure précédente, ne jamais doubler deux voix principales.
  for (let i = 0; i < windows.length - 1; i++) {
    if (windows[i].endBar >= windows[i + 1].startBar) {
      windows[i].endBar = Math.max(windows[i].startBar, windows[i + 1].startBar - 1);
    }
  }
  if (!windows.length) return reject('Aucune séquence ou aucun refrain répété détecté');
  return {
    enabled: true,
    mode,
    reason: `${windows.length} occurrence(s) répétée(s) — première A, puis ${mode === 'cycle' ? 'alternance A/B' : 'voix B conservée'}`,
    windows,
  };
}

/** ALC-337 : voix assignée à la mesure courante, ou null hors d'une occurrence doublée / si DJ prioritaire. */
export function sequenceVocalDoubleAt(
  plan: SequenceVocalDoublePlan | null | undefined,
  bar: number,
  djCutVocalsA = false,
  djCutVocalsB = false
): SequenceVocalDoubleWindow | null {
  if (!plan?.enabled || !Number.isFinite(bar) || djCutVocalsA || djCutVocalsB) return null;
  return plan.windows.find((w) => bar >= w.startBar && bar <= w.endBar) ?? null;
}

/** ALC-337 : loi pure du fondu croisé vocal — une seule voix principale, DJ prioritaire. */
export function sequenceVocalDoubleGains(
  plan: SequenceVocalDoublePlan | null | undefined,
  bar: number,
  djCutVocalsA = false,
  djCutVocalsB = false,
  attenuatedGain = 0
): { speaker: SequenceVocalSpeaker; gainA: number; gainB: number; occurrence: number } | null {
  const slot = sequenceVocalDoubleAt(plan, bar, djCutVocalsA, djCutVocalsB);
  if (!slot) return null;
  const quiet = Number.isFinite(attenuatedGain) ? Math.min(1, Math.max(0, attenuatedGain)) : 0;
  return {
    speaker: slot.speaker,
    gainA: slot.speaker === 'A' ? 1 : quiet,
    gainB: slot.speaker === 'B' ? 1 : quiet,
    occurrence: slot.occurrence,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ALC-432 : ÉDITEUR D'ÉCHANTILLONS NON DESTRUCTIF — découpe, réordonnancement et
// compilation d'une séquence de clips de stems vers `MashupArrangementScore` v1.0.
//
// Logique PURE (aucun nœud WebAudio, aucun accès au store) : c'est elle qui décide,
// la vue ne fait que l'appeler. Un clip décrit UN extrait d'UN registre d'UNE platine,
// et la séquence est l'ensemble des clips : rien n'est jamais écrit dans les fichiers
// audio ni dans les stems séparés — seul l'ORDONNANCEMENT est compilé en partition.
// ─────────────────────────────────────────────────────────────────────────────

export type SampleClipDeck = 'A' | 'B';

/** Aimants proposés par la règle de mesures de l'éditeur (mesures ; `0` = aimant DÉSACTIVÉ). */
export const SAMPLE_CLIP_SNAPS = [0, 0.25, 0.5, 1, 4, 8] as const;
export type SampleClipSnap = (typeof SAMPLE_CLIP_SNAPS)[number];

/**
 * ALC-436 : libellés des aimants — l'éditeur n'écrit JAMAIS une variante de son cru (« OFF », « 1/4 »,
 * « 1/2 » sont les mêmes mots partout : rail, aide et infobulles).
 */
export const SAMPLE_CLIP_SNAP_LABELS: Record<SampleClipSnap, string> = {
  0: 'OFF',
  0.25: '1/4',
  0.5: '1/2',
  1: '1 MES',
  4: '4 MES',
  8: '8 MES',
};

/**
 * ALC-436 : zooms horizontaux de l'éditeur. `'global'` montre toute la séquence (l'axe tient dans la
 * largeur disponible) ; une valeur numérique est une FENÊTRE de N mesures, donc un grossissement :
 * plus la fenêtre est étroite, plus une mesure occupe de place, et la règle se gradue plus finement.
 */
export const SAMPLE_CLIP_ZOOMS = ['global', 32, 16, 8, 4, 2] as const;
export type SampleClipZoom = (typeof SAMPLE_CLIP_ZOOMS)[number];
export const SAMPLE_CLIP_ZOOM_LABELS: Record<SampleClipZoom, string> = {
  global: 'GLOBAL',
  32: '32 MES',
  16: '16 MES',
  8: '8 MES',
  4: '4 MES',
  2: '2 MES',
};

/** Zoom valide ; toute valeur inconnue retombe sur la vue d'ensemble. */
export function sampleClipZoom(v: unknown): SampleClipZoom {
  return (SAMPLE_CLIP_ZOOMS as readonly unknown[]).includes(v) ? (v as SampleClipZoom) : 'global';
}

/**
 * Bornes de l'éditeur. Exportées : les tests assertent les BORNES, jamais des littéraux recopiés.
 * `gain` est en dB et suit EXACTEMENT l'échelle du champ `gainA` / `gainB` de la partition
 * (`−24…+6 dB`, `0` = neutre, cf. ALC-364) : la compilation n'a donc aucune conversion à faire.
 */
export const SAMPLE_CLIP_LIMITS = {
  minBars: 1,
  maxBars: 512,
  maxBar: 4096,
  minGainDb: -24,
  maxGainDb: 6,
  minFreqHz: 20,
  maxFreqHz: 20000,
  /** Un fragment plus court que ce plancher n'est pas un clip : la coupe est refusée. */
  minSegmentBars: 0.25,
  /** Mesures d'un clip créé par défaut quand la durée de la source est inconnue. */
  defaultBars: 8,
  /**
   * ALC-436 : fondu d'entrée / de sortie d'un clip, en millisecondes. Borné des deux côtés : sous
   * `minFadeMs` le fondu ne protège plus du clic de coupure, au-delà de `maxFadeMs` il mange
   * l'attaque du son. `defaultFadeMs` reprend la valeur anti-clic déjà utilisée par le recalage
   * d'entrée vocale (`VOCAL_ENTRY_REALIGN.fadeMs`) : une seule convention dans le projet.
   */
  minFadeMs: 0,
  maxFadeMs: 250,
  defaultFadeMs: 60,
} as const;

/** Filtre discret posé sur un clip (passe-haut ou passe-bas), ou aucun. */
export interface SampleClipFilter {
  type: 'hpf' | 'lpf';
  freqHz: number;
}

/**
 * Un clip : un extrait d'un registre d'une platine, placé dans la séquence.
 * `sourceStartBar` est une mesure de la SOURCE (le morceau de la platine) ;
 * `targetStartBar` est une mesure de la SÉQUENCE compilée (1 = début de l'arrangement).
 */
export interface SampleClip {
  id: string;
  deck: SampleClipDeck;
  stem: ArrangementStemName;
  label: string;
  sourceStartBar: number;
  durationBars: number;
  targetStartBar: number;
  /** MUTÉ : le clip garde sa place dans la séquence mais n'écrit RIEN dans la partition. */
  muted: boolean;
  /** Dosage en dB (−24…+6, 0 = neutre) — la même échelle que `cue.gainA` / `cue.gainB`. */
  gain: number;
  /**
   * ALC-436 : fondu d'entrée / de sortie en millisecondes (0 = coupe franche). Borné par
   * `SAMPLE_CLIP_LIMITS` : c'est la protection anti-clic de l'écoute. Absent = 0 (les clips
   * enregistrés avant cette version restent valides).
   */
  fadeInMs?: number;
  fadeOutMs?: number;
  filter?: SampleClipFilter;
}

/** Fondu valide, borné ; `undefined` → `fallback` (0 = coupe franche). */
export function sampleClipFade(v: unknown, fallback = 0): number {
  if (v === undefined || v === null) return fallback;
  const n = finiteOr(v, fallback);
  return round2(Math.min(SAMPLE_CLIP_LIMITS.maxFadeMs, Math.max(SAMPLE_CLIP_LIMITS.minFadeMs, n)));
}

/** Clé de voie (platine + registre) : l'identité d'une piste dans l'éditeur. */
export function sampleClipLaneKey(clip: Pick<SampleClip, 'deck' | 'stem'>): string {
  return `${clip.deck}:${clip.stem}`;
}

/** Arrondit une mesure au millième : aucune mesure flottante ne part dans le JSON compilé. */
function roundBar(v: number): number {
  return Number((Math.round(v * 1000) / 1000).toFixed(3));
}

function round2(v: number): number {
  return Number((Math.round(v * 100) / 100).toFixed(2));
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Aimant valide le plus proche ; toute valeur inconnue retombe sur l'aimant strict (1 mesure). */
export function sampleClipSnap(v: unknown): SampleClipSnap {
  return (SAMPLE_CLIP_SNAPS as readonly number[]).includes(v as number) ? (v as SampleClipSnap) : 1;
}

/**
 * Aimant sur grille : ramène une mesure sur le multiple AU-DESSUS. Jamais en arrière — un clip
 * réordonné ne recule pas — et jamais sous la mesure 1.
 */
export function snapSampleBarToGrid(bar: number, snapBars: unknown = 1): number {
  const snap = sampleClipSnap(snapBars);
  const b = Math.max(1, finiteOr(bar, 1));
  // ALC-436 : aimant DÉSACTIVÉ (`OFF`) → la position est conservée telle quelle, au millième près.
  if (snap <= 0) return roundBar(b);
  // ALC-436 : grille FINE (1/4, 1/2 de mesure) — même règle que les aimants larges : on ramène au
  // multiple AU-DESSUS, jamais en arrière, et jamais avant M1. `1 MES` suit désormais la même loi
  // (auparavant il ne snappait pas du tout : le libellé mentait sur la loi) — c'est ce que mesure la
  // règle graduée, et c'est le sens même de l'aimant de mesure.
  return roundBar(Math.max(1, Math.ceil((b - 1e-6) / snap) * snap));
}

/** Durée en mesures d'une source de `seconds` secondes au tempo `bpm` (4 temps par mesure). */
export function sampleClipBarsFromSeconds(seconds: number, bpm: number): number {
  const s = finiteOr(seconds, 0);
  const tempo = finiteOr(bpm, 0);
  if (s <= 0 || tempo <= 0) return SAMPLE_CLIP_LIMITS.defaultBars;
  const bars = Math.floor((s * tempo) / 240);
  return Math.max(SAMPLE_CLIP_LIMITS.minBars, Math.min(SAMPLE_CLIP_LIMITS.maxBars, bars));
}

/** Mesure de fin (exclusive) du clip dans la séquence. */
export function sampleClipEndBar(clip: SampleClip): number {
  return roundBar(clip.targetStartBar + clip.durationBars);
}

/** Mesure de fin (exclusive) du clip dans la source. */
export function sampleClipSourceEndBar(clip: SampleClip): number {
  return roundBar(clip.sourceStartBar + clip.durationBars);
}

/**
 * ALC-437 : DÉCOUPE AUTOMATIQUE DES VOCAUX — chaque phrase détectée devient un CLIP de la voie voix,
 * posé À SA PLACE D'ORIGINE dans la séquence (`targetStartBar = sourceStartBar`) : la voie reproduit
 * donc le morceau tel qu'il est, silences compris, et le montage peut ensuite disposer des COPIES.
 *
 * Une phrase sans mesures quantifiées (`startBar = 0`, tempo inconnu) est convertie par sa durée en
 * secondes ; une phrase trop courte pour le plancher du modèle est écartée — jamais un clip vide.
 * Les clips existants de la même voie sont CONSERVÉS : la découpe ajoute les phrases et laisse
 * l'auteur retoucher son travail.
 */
export function sampleClipsFromVocalSegments(
  segments: readonly VocalSegment[],
  opts: { deck: SampleClipDeck; bpm: number; existing?: readonly SampleClip[]; labelPrefix?: string }
): { clips: SampleClip[]; added: number; skipped: number } {
  const deck: SampleClipDeck = opts.deck === 'B' ? 'B' : 'A';
  const bpm = Number.isFinite(opts.bpm) && opts.bpm > 0 ? opts.bpm : 120;
  const kept = (opts.existing ?? []).map((c) => normalizeSampleClip(c));
  const prefix = opts.labelPrefix ?? 'V';
  const added: SampleClip[] = [];
  let skipped = 0;
  let n = kept.filter((c) => c.deck === deck && c.stem === 'vocals').length;
  for (const seg of segments) {
    const startBar = seg.startBar > 0 ? seg.startBar : sampleClipBarsFromSeconds(seg.startSeconds, bpm) + 1;
    const endBar = seg.endBar > 0 ? seg.endBar : sampleClipBarsFromSeconds(seg.endSeconds, bpm) + 1;
    const bars = roundBar(Math.max(0, endBar - startBar));
    if (!(bars >= SAMPLE_CLIP_LIMITS.minSegmentBars)) {
      skipped += 1;
      continue;
    }
    n += 1;
    added.push(
      normalizeSampleClip({
        id: `${deck}-voc-${n}`,
        deck,
        stem: 'vocals',
        label: `${prefix}${n}`,
        sourceStartBar: roundBar(Math.max(1, startBar)),
        durationBars: bars,
        targetStartBar: roundBar(Math.max(1, startBar)),
        muted: false,
        gain: 0,
        fadeInMs: SAMPLE_CLIP_LIMITS.defaultFadeMs,
        fadeOutMs: SAMPLE_CLIP_LIMITS.defaultFadeMs,
      })
    );
  }
  return { clips: [...kept, ...added], added: added.length, skipped };
}

/**
 * ALC-448 : PLAGE DE TEMPS sur l'axe de la SÉQUENCE (bornes en mesures, fin EXCLUE) — le geste central
 * d'un éditeur de montage : on sélectionne une plage, puis on agit sur elle.
 */
export interface SampleRange {
  fromBar: number;
  toBar: number;
}

/** Ordonne les bornes et refuse une plage plus courte que le plancher du modèle (une plage nulle n'en est pas une). */
export function normalizeSampleRange(
  range: { fromBar: number; toBar: number },
  opts: { snapBars?: number } = {}
): SampleRange | null {
  const a = finiteOr(range?.fromBar, 0);
  const b = finiteOr(range?.toBar, 0);
  if (!(a > 1e-9) && !(b > 1e-9)) return null;
  let from = Math.max(1, Math.min(a, b));
  let to = Math.max(a, b);
  if (opts.snapBars && opts.snapBars > 0) {
    from = snapSampleBarToGrid(from, opts.snapBars);
    to = snapSampleBarToGrid(to, opts.snapBars);
  }
  if (to - from < SAMPLE_CLIP_LIMITS.minSegmentBars) return null;
  return { fromBar: roundBar(from), toBar: roundBar(to) };
}

/** Découpe un clip à une mesure de SÉQUENCE (même convention d'offset que la coupe au ciseau). */
function splitClipAtTargetBar(clip: SampleClip, bar: number): SampleClip[] {
  const target = normalizeSampleClip(clip);
  if (bar <= target.targetStartBar + 1e-9 || bar >= sampleClipEndBar(target) - 1e-9) return [target];
  const parts = splitSampleClipAtBar(target, target.sourceStartBar + (bar - target.targetStartBar));
  return parts.length === 2 ? parts.map((c) => normalizeSampleClip(c)) : [target];
}

/**
 * ALC-448 : découpe les clips qui CROISENT une plage, aux DEUX bornes, et rend la liste complète avec les
 * morceaux situés DEDANS. Aucun clip étranger à la plage n'est touché ; un clip qui la couvre entièrement
 * donne exactement trois morceaux (avant, dedans, après).
 */
export function splitClipsAtRange(
  clips: readonly SampleClip[],
  range: SampleRange
): { clips: SampleClip[]; insideIds: string[] } {
  const out: SampleClip[] = [];
  const insideIds: string[] = [];
  for (const raw of clips) {
    const clip = normalizeSampleClip(raw);
    if (sampleClipEndBar(clip) <= range.fromBar + 1e-9 || clip.targetStartBar >= range.toBar - 1e-9) {
      out.push(clip);
      continue;
    }
    const afterRight = splitClipAtTargetBar(clip, range.toBar);
    const right = afterRight.length === 2 ? afterRight[1] : null;
    const leftOrWhole = afterRight.length === 2 ? afterRight[0] : clip;
    const afterLeft = splitClipAtTargetBar(leftOrWhole, range.fromBar);
    const left = afterLeft.length === 2 ? afterLeft[0] : null;
    const middle = afterLeft.length === 2 ? afterLeft[1] : leftOrWhole;
    if (left) out.push(left);
    out.push(middle);
    insideIds.push(middle.id);
    if (right) out.push(right);
  }
  return { clips: out, insideIds };
}

/** Ce qu'une plage peut subir. `silence` est NON destructif (le clip reste, muet) ; `remove` le retire. */
export type SampleRangeOperation =
  | { kind: 'silence' }
  | { kind: 'remove' }
  | { kind: 'gain'; gainDb: number }
  | { kind: 'fade'; fadeMs: number }
  | { kind: 'filter'; filter: SampleClipFilter | null };

/**
 * ALC-448 : applique une opération à TOUTE la plage — les morceaux dedans sont transformés, ceux du dehors
 * sont rendus tels quels. Le dosage est RELATIF (il s'ajoute au dosage existant, borné) : « baisser cette
 * partie de 3 dB » est le geste utile, pas « mettre cette partie à −3 dB ».
 */
export function applyRangeOperation(
  clips: readonly SampleClip[],
  range: SampleRange,
  operation: SampleRangeOperation
): SampleClip[] {
  const { clips: split, insideIds } = splitClipsAtRange(clips, range);
  const inside = new Set(insideIds);
  const kept = operation.kind === 'remove' ? split.filter((c) => !inside.has(c.id)) : split;
  if (operation.kind === 'remove') return kept.map((c) => normalizeSampleClip(c));
  const ordered = kept.filter((c) => inside.has(c.id)).slice().sort((a, b) => a.targetStartBar - b.targetStartBar);
  const firstId = ordered.length ? ordered[0].id : null;
  const lastId = ordered.length ? ordered[ordered.length - 1].id : null;
  return kept.map((c) => {
    if (!inside.has(c.id)) return normalizeSampleClip(c);
    if (operation.kind === 'silence') return normalizeSampleClip({ ...c, muted: true });
    if (operation.kind === 'gain') {
      const g = Math.max(
        SAMPLE_CLIP_LIMITS.minGainDb,
        Math.min(SAMPLE_CLIP_LIMITS.maxGainDb, round2((c.gain || 0) + finiteOr(operation.gainDb, 0)))
      );
      return normalizeSampleClip({ ...c, gain: g });
    }
    if (operation.kind === 'fade') {
      const ms = Math.max(0, finiteOr(operation.fadeMs, 0));
      return normalizeSampleClip({
        ...c,
        fadeInMs: c.id === firstId ? ms : c.fadeInMs,
        fadeOutMs: c.id === lastId ? ms : c.fadeOutMs,
      });
    }
    return normalizeSampleClip({ ...c, filter: operation.filter ?? undefined });
  });
}

/**
 * ALC-448 : copie les morceaux contenus dans une plage — identifiants NEUFS (un même presse-papier se colle
 * plusieurs fois) et positions ramenées à zéro (le collage décide de l'endroit).
 */
export function copySampleRange(
  clips: readonly SampleClip[],
  range: SampleRange,
  opts: { idPrefix?: string } = {}
): SampleClip[] {
  const { clips: split, insideIds } = splitClipsAtRange(clips, range);
  const prefix = opts.idPrefix ?? 'copie';
  const inside = split
    .filter((c) => insideIds.includes(c.id))
    .slice()
    .sort((a, b) => a.targetStartBar - b.targetStartBar);
  const base = inside.length ? inside[0].targetStartBar : range.fromBar;
  return inside.map((c, i) =>
    normalizeSampleClip({
      ...c,
      id: `${prefix}-${i + 1}-${c.id}`,
      label: `${c.label}`,
      targetStartBar: roundBar(Math.max(1, c.targetStartBar - base + 1)),
    })
  );
}

/** Étendue d'un presse-papier, en mesures (0 si vide). */
export function sampleClipsSpan(clips: readonly SampleClip[]): number {
  if (!clips.length) return 0;
  const start = Math.min(...clips.map((c) => c.targetStartBar));
  const end = Math.max(...clips.map((c) => sampleClipEndBar(c)));
  return roundBar(Math.max(0, end - start));
}

/**
 * ALC-448 : colle un presse-papier à une mesure.
 *  · `overwrite` — la plage visée est ÉCRASÉE : les clips qui la croisent sont rognés à ses bornes et leur
 *    partie intérieure disparaît (c'est le mode d'Audacity quand on colle sans insérer) ;
 *  · `insert` — la suite se DÉCALE de l'étendue collée : rien n'est perdu.
 * Les clips collés reçoivent des identifiants neufs : coller deux fois ne fabrique pas de doublon d'identité.
 */
export function pasteSampleClips(
  clips: readonly SampleClip[],
  clipboard: readonly SampleClip[],
  atBar: number,
  mode: 'overwrite' | 'insert',
  opts: { idPrefix?: string } = {}
): SampleClip[] {
  const at = Math.max(1, roundBar(finiteOr(atBar, 1)));
  const span = sampleClipsSpan(clipboard);
  if (!clipboard.length || !(span > 0)) return clips.map((c) => normalizeSampleClip(c));
  const base = Math.min(...clipboard.map((c) => c.targetStartBar));
  const ranged = { fromBar: at, toBar: roundBar(at + span) };
  let list: SampleClip[];
  if (mode === 'insert') {
    list = clips.map((c) => {
      const clip = normalizeSampleClip(c);
      return clip.targetStartBar >= at - 1e-9
        ? normalizeSampleClip({ ...clip, targetStartBar: roundBar(clip.targetStartBar + span) })
        : clip;
    });
  } else {
    const { clips: split, insideIds } = splitClipsAtRange(clips, ranged);
    const inside = new Set(insideIds);
    list = split.filter((c) => !inside.has(c.id)).map((c) => normalizeSampleClip(c));
  }
  const prefix = opts.idPrefix ?? 'colle';
  // ALC-448 : coller DEUX FOIS le même presse-papier ne doit pas fabriquer deux clips de même identifiant —
  // un identifiant porté deux fois rendrait toute sélection et tout déplacement ambigus. On désambigue.
  const used = new Set(list.map((c) => c.id));
  const added = clipboard.map((c, i) => {
    const racine = `${prefix}-${i + 1}-${c.id}`;
    let id = racine;
    let n = 2;
    while (used.has(id)) {
      id = `${racine}#${n}`;
      n += 1;
    }
    used.add(id);
    return normalizeSampleClip({
      ...c,
      id,
      targetStartBar: roundBar(at + (c.targetStartBar - base)),
    });
  });
  return [...list, ...added];
}

/**
 * ALC-449 (lot 4 du programme) — LE MONTAGE LUI-MÊME. Quatre lois, toutes pures et testables seules :
 * l'alternance appel/réponse, la série, les raccords, et la garde des voix principales.
 */

/**
 * ALC-449 : l'alternance « B RÉPOND À A » — chaque phrase d'appel reçoit une réponse JUSTE APRÈS elle.
 * À ne pas confondre avec `planVocalCallResponse` (ALC-329), qui calcule des TOURS sur l'axe du score :
 * ici, c'est un plan d'ÉDITION des clips, avec la matière déplacée et recopiée.
 */
export interface VocalAnswerEdit {
  clips: SampleClip[];
  /** Nombre d'appels qui ont reçu une réponse. */
  pairs: number;
  /** Mesures ajoutées à la séquence par les réponses. */
  addedBars: number;
  /** Pourquoi la loi a refusé (ou n'a rien pu faire) — jamais un silence, toujours une raison. */
  reason?: string;
}

/**
 * Les phrases de la voix d'appel servent d'APPEL ; celles de la voix de réponse servent de MATIÈRE.
 * La matière quitte sa place et vient se poser après chaque appel, dans l'ordre ; s'il y a plus d'appels
 * que de réponses, la loi RECOPIE la matière (identifiants neufs) pour que chaque appel soit suivi d'une
 * réponse — c'est le geste d'un DJ : le hook répond autant de fois qu'on l'appelle.
 */
export function planVocalAnswer(
  clips: readonly SampleClip[],
  range: SampleRange,
  options: { call: SampleClipDeck; response: SampleClipDeck; stem?: ArrangementStemName; maxPairs?: number }
): VocalAnswerEdit {
  const stem: ArrangementStemName = options.stem ?? 'vocals';
  const maxPairs = Math.max(1, Math.min(64, Math.round(finiteOr(options.maxPairs, 16))));
  const { clips: split, insideIds } = splitClipsAtRange(clips, range);
  const inside = new Set(insideIds);
  const utile = split.filter((c) => inside.has(c.id) && !c.muted && c.stem === stem);
  const appels = utile.filter((c) => c.deck === options.call).sort((a, b) => a.targetStartBar - b.targetStartBar);
  const matiere = utile.filter((c) => c.deck === options.response).sort((a, b) => a.targetStartBar - b.targetStartBar);
  if (!appels.length) {
    return {
      clips: split.map((c) => normalizeSampleClip(c)),
      pairs: 0,
      addedBars: 0,
      reason: `Aucune phrase de la platine ${options.call} dans la plage M${range.fromBar} → M${range.toBar} : découpez d’abord ses vocaux (AUTO-DÉCOUPER LES VOCAUX).`,
    };
  }
  if (!matiere.length) {
    return {
      clips: split.map((c) => normalizeSampleClip(c)),
      pairs: 0,
      addedBars: 0,
      reason: `Aucune phrase de la platine ${options.response} dans la plage : il n’y a rien pour répondre. Découpez d’abord les vocaux de ${options.response}.`,
    };
  }
  const materialIds = new Set(matiere.map((c) => c.id));
  const reste = split.filter((c) => !materialIds.has(c.id)).sort((a, b) => a.targetStartBar - b.targetStartBar);
  const out: SampleClip[] = [];
  let offset = 0;
  let pairs = 0;
  let used = 0;
  const appelsSet = new Set(appels.map((c) => c.id));
  for (const clip of reste) {
    const pose = normalizeSampleClip({ ...clip, targetStartBar: roundBar(clip.targetStartBar + offset) });
    out.push(pose);
    if (!appelsSet.has(clip.id) || pairs >= maxPairs) continue;
    const source = matiere[used % matiere.length];
    // Une matière déjà posée est RECOPIÉE : un clip ne peut pas être à deux endroits à la fois.
    const reponse = normalizeSampleClip({
      ...source,
      id: used < matiere.length ? source.id : `${source.id}#rep${used - matiere.length + 2}`,
      targetStartBar: roundBar(sampleClipEndBar(clip) + offset),
    });
    out.push(reponse);
    offset = roundBar(offset + reponse.durationBars);
    used += 1;
    pairs += 1;
  }
  return { clips: out, pairs, addedBars: roundBar(offset) };
}

/** ALC-449 : la série — N copies d'une plage à intervalle régulier (« le hook toutes les 4 mesures, 8 fois »). */
export interface SeriesPlan {
  clips: SampleClip[];
  /** Nombre de copies RÉELLEMENT posées (l'originale ne compte pas). */
  copies: number;
  reason?: string;
}

export function planSeries(
  clips: readonly SampleClip[],
  range: SampleRange,
  options: { count: number; everyBars: number }
): SeriesPlan {
  const count = Math.max(0, Math.min(64, Math.round(finiteOr(options.count, 4))));
  const every = roundBar(Math.max(SAMPLE_CLIP_LIMITS.minSegmentBars, finiteOr(options.everyBars, 4)));
  const matiere = copySampleRange(clips, range, { idPrefix: 'serie' });
  if (!matiere.length) {
    return {
      clips: clips.map((c) => normalizeSampleClip(c)),
      copies: 0,
      reason: `Rien à répéter : la plage M${range.fromBar} → M${range.toBar} est vide.`,
    };
  }
  let list = clips.map((c) => normalizeSampleClip(c));
  let copies = 0;
  for (let i = 1; i <= count; i += 1) {
    const at = roundBar(range.fromBar + i * every);
    if (at > SAMPLE_CLIP_LIMITS.maxBar) break;
    list = pasteSampleClips(list, matiere, at, 'overwrite', { idPrefix: `serie${i}` });
    copies += 1;
  }
  return { clips: list, copies };
}

/** ALC-449 : les raccords — à chaque jointure, un fondu de sortie sur l'un et d'entrée sur l'autre. */
export interface CrossfadePlan {
  clips: SampleClip[];
  /** Nombre de jointures traitées. */
  joints: number;
}

export function planCrossfade(
  clips: readonly SampleClip[],
  options: { ms: number; range?: SampleRange; lane?: { deck: SampleClipDeck; stem: ArrangementStemName } }
): CrossfadePlan {
  const ms = sampleClipFade(options.ms, SAMPLE_CLIP_LIMITS.defaultFadeMs);
  const dans = (bar: number): boolean => !options.range || (bar >= options.range.fromBar - 1e-9 && bar <= options.range.toBar + 1e-9);
  const parVoie = new Map<string, SampleClip[]>();
  for (const raw of clips) {
    const clip = normalizeSampleClip(raw);
    const cle = `${clip.deck}:${clip.stem}`;
    parVoie.set(cle, [...(parVoie.get(cle) ?? []), clip]);
  }
  let joints = 0;
  const touched = new Set<string>();
  for (const [cle, list] of parVoie) {
    const [deck, stem] = cle.split(':') as [SampleClipDeck, ArrangementStemName];
    if (options.lane && (options.lane.deck !== deck || options.lane.stem !== stem)) continue;
    const tri = list.slice().sort((a, b) => a.targetStartBar - b.targetStartBar);
    for (let i = 0; i + 1 < tri.length; i += 1) {
      const gauche = tri[i];
      const droite = tri[i + 1];
      const joint = sampleClipEndBar(gauche);
      // Contigus : moins d'un quart de mesure d'écart (une jointure annoncée à l'oreille, pas au millième).
      if (Math.abs(droite.targetStartBar - joint) > SAMPLE_CLIP_LIMITS.minSegmentBars) continue;
      if (!dans(joint)) continue;
      touched.add(gauche.id);
      touched.add(droite.id);
      joints += 1;
    }
  }
  return {
    clips: clips.map((c) => {
      const clip = normalizeSampleClip(c);
      if (!touched.has(clip.id)) return clip;
      const tri = parVoie.get(`${clip.deck}:${clip.stem}`) ?? [];
      const rang = tri.findIndex((x) => x.id === clip.id);
      const gauche = rang > 0 ? tri[rang - 1] : null;
      const droite = rang >= 0 && rang + 1 < tri.length ? tri[rang + 1] : null;
      const jointGauche = gauche && Math.abs(clip.targetStartBar - sampleClipEndBar(gauche)) <= SAMPLE_CLIP_LIMITS.minSegmentBars;
      const jointDroite = droite && Math.abs(droite.targetStartBar - sampleClipEndBar(clip)) <= SAMPLE_CLIP_LIMITS.minSegmentBars;
      return normalizeSampleClip({
        ...clip,
        fadeInMs: jointGauche ? ms : clip.fadeInMs,
        fadeOutMs: jointDroite ? ms : clip.fadeOutMs,
      });
    }),
    joints,
  };
}

/** ALC-449 : la garde — où les voix de A et de B sont-elles audibles EN MÊME TEMPS ? */
export interface VoiceConflict {
  fromBar: number;
  toBar: number;
  bars: number;
  aId: string;
  bId: string;
}

export function findVoiceConflicts(clips: readonly SampleClip[], stem: ArrangementStemName = 'vocals'): VoiceConflict[] {
  const audibles = clips.map((c) => normalizeSampleClip(c)).filter((c) => !c.muted && c.stem === stem);
  const a = audibles.filter((c) => c.deck === 'A');
  const b = audibles.filter((c) => c.deck === 'B');
  const out: VoiceConflict[] = [];
  for (const ca of a) {
    for (const cb of b) {
      const from = Math.max(ca.targetStartBar, cb.targetStartBar);
      const to = Math.min(sampleClipEndBar(ca), sampleClipEndBar(cb));
      const bars = roundBar(to - from);
      if (bars >= SAMPLE_CLIP_LIMITS.minSegmentBars) out.push({ fromBar: roundBar(from), toBar: roundBar(to), bars, aId: ca.id, bId: cb.id });
    }
  }
  return out.sort((x, y) => x.fromBar - y.fromBar);
}

/**
 * ALC-450 (lot 3 du programme) — ALIGNEMENT FIN ET REPÈRES : l'aimant étendu, les repères de section
 * nommés, et le calage d'une entrée vocale sur la mesure. Trois lois pures, testables seules.
 */

/** ALC-450 : un point d'ancrage NOMMÉ — c'est le nom qui apprend à l'utilisateur pourquoi ça a collé. */
export interface SampleAnchor {
  bar: number;
  label: string;
  kind: 'bord' | 'curseur' | 'section';
}

/** Au-delà d'un quart de mesure, on n'« accroche » plus : un aimant qui tire de loin est un piège. */
export const SAMPLE_ANCHOR_TOLERANCE_BARS = 0.25;

/**
 * Les ancres d'une séquence : le DÉBUT et la FIN de chaque clip (toutes voies confondues) — c'est ce qui
 * rend l'alignement entre deux titres possible au lieu d'approximatif.
 */
export function sampleClipAnchors(
  clips: readonly SampleClip[],
  options: { excludeIds?: readonly string[] } = {}
): SampleAnchor[] {
  const exclus = new Set(options.excludeIds ?? []);
  const out: SampleAnchor[] = [];
  for (const raw of clips) {
    const clip = normalizeSampleClip(raw);
    if (exclus.has(clip.id)) continue;
    const nom = clip.label.trim() || clip.id;
    out.push({ bar: clip.targetStartBar, label: `${clip.deck} ${nom} (début)`, kind: 'bord' });
    out.push({ bar: sampleClipEndBar(clip), label: `${clip.deck} ${nom} (fin)`, kind: 'bord' });
  }
  return out.sort((a, b) => a.bar - b.bar);
}

/** L'ancre la PLUS PROCHE, si elle est dans la tolérance ; à égalité, la plus à gauche (déterminisme). */
export function snapBarToAnchors(
  bar: number,
  anchors: readonly SampleAnchor[],
  toleranceBars: number = SAMPLE_ANCHOR_TOLERANCE_BARS
): SampleAnchor | null {
  const cible = finiteOr(bar, Number.NaN);
  if (!Number.isFinite(cible)) return null;
  const tol = Math.max(0, finiteOr(toleranceBars, 0));
  let meilleure: SampleAnchor | null = null;
  let ecart = Number.POSITIVE_INFINITY;
  for (const a of anchors) {
    const d = Math.abs(a.bar - cible);
    if (d > tol) continue;
    if (d < ecart - 1e-9 || (Math.abs(d - ecart) <= 1e-9 && meilleure && a.bar < meilleure.bar)) {
      meilleure = a;
      ecart = d;
    }
  }
  return meilleure;
}

/** ALC-450 : les sections qu'un montage peut porter — ce sont elles qui nourrissent la partition. */
export type SampleSectionKind = 'intro' | 'couplet' | 'refrain' | 'break' | 'climax' | 'outro';
export interface SampleSection {
  /** Mesure de la SÉQUENCE où la section commence. */
  bar: number;
  kind: SampleSectionKind;
}
export const SAMPLE_SECTION_KINDS: readonly SampleSectionKind[] = ['intro', 'couplet', 'refrain', 'break', 'climax', 'outro'];
export const SAMPLE_SECTION_LABELS: Record<SampleSectionKind, string> = {
  intro: 'Intro',
  couplet: 'Couplet',
  refrain: 'Refrain',
  break: 'Break',
  climax: 'Climax',
  outro: 'Outro',
};

/**
 * Le libellé d'une section, NUMÉROTÉ quand elle se répète (« Couplet 2 ») — un repère sans numéro oblige à
 * compter les mesures pour savoir où l'on est, ce qui est exactement ce qu'on veut éviter.
 */
export function sectionLabelFor(section: SampleSection, all: readonly SampleSection[] = []): string {
  const base = SAMPLE_SECTION_LABELS[section.kind] ?? section.kind;
  const memeNature = all
    .filter((s) => s.kind === section.kind)
    .slice()
    .sort((a, b) => a.bar - b.bar);
  if (memeNature.length <= 1) return base;
  const rang = memeNature.findIndex((s) => s.bar === section.bar);
  return rang >= 0 ? `${base} ${rang + 1}` : base;
}

/** Les libellés de `timeline` que les sections écrivent — une seule conversion, faite ici. */
export function sectionsToTimelineLabels(sections: readonly SampleSection[]): { bar: number; label: string }[] {
  const propres = sections
    .map((s) => ({ bar: Math.round(finiteOr(s.bar, 0)), kind: s.kind }))
    .filter((s) => s.bar >= 1)
    .sort((a, b) => a.bar - b.bar);
  return propres.map((s) => ({ bar: s.bar, label: sectionLabelFor(s, propres) }));
}

/** ALC-450 : le calage d'une entrée vocale — la PREMIÈRE syllabe doit tomber sur une mesure. */
export interface EntryAlignment {
  clip: SampleClip;
  /** Décalage appliqué au clip, en mesures (négatif = vers la gauche). */
  deltaBars: number;
  /** Mesure de la séquence où tombe désormais la syllabe. */
  syllableBar: number;
}

/**
 * La première syllabe chantée DANS la fenêtre source du clip devient son point d'appui : on décale le clip
 * de la fraction nécessaire pour que cette syllabe tombe EXACTEMENT sur une mesure. Le clip peut alors
 * commencer en sous-mesure — c'est normal : ce qui doit être juste, c'est la syllabe, pas le bord du clip
 * (c'est tout le sens de la loi d'alignement d'entrée).
 */
export function planEntryAlignment(
  clip: SampleClip,
  segments: readonly VocalSegment[],
  options: { snapBars?: number } = {}
): EntryAlignment | { reason: string } {
  const src = normalizeSampleClip(clip);
  const chantables = segments
    .filter((s) => !s.muted && s.deck === src.deck && s.startBar > 0)
    .filter((s) => s.startBar >= src.sourceStartBar - 1e-9 && s.startBar < sampleClipSourceEndBar(src) + 1e-9)
    .sort((a, b) => a.startBar - b.startBar);
  if (!chantables.length) {
    return {
      reason: `Aucune syllabe détectée dans la fenêtre source de « ${src.label || src.id} » : découpez d’abord ses vocaux (AUTO-DÉCOUPER LES VOCAUX) pour que le calage ait un point d’appui.`,
    };
  }
  const offset = roundBar(chantables[0].startBar - src.sourceStartBar);
  if (offset <= 1e-9) {
    return { clip: src, deltaBars: 0, syllableBar: roundBar(src.targetStartBar) };
  }
  const actuelle = roundBar(src.targetStartBar + offset);
  // À ÉGALITÉ de distance entre deux mesures (une demi-mesure pile), on retient la PRÉCÉDENTE : une entrée
  // vocale ne se retarde jamais pour rien — mieux vaut la poser un peu tôt sur la mesure déjà sonnée.
  const cible = Math.round(actuelle - 1e-9);
  const delta = roundBar(cible - actuelle);
  let debut = roundBar(src.targetStartBar + delta);
  let barre = cible;
  if (debut < 1) {
    debut = 1;
    barre = Math.round(1 + offset);
  }
  const snapped = options.snapBars && options.snapBars > 0 ? roundBar(snapSampleBarToGrid(debut, options.snapBars)) : debut;
  return {
    clip: normalizeSampleClip({ ...src, targetStartBar: snapped }),
    deltaBars: roundBar(snapped - src.targetStartBar),
    syllableBar: roundBar(snapped + offset),
  };
}

/**
 * ALC-451 (lots 5.2-5.4 et 6 du programme) — ÉCOUTER, DOSER, VALIDER, LIVRER. Cinq lois pures :
 * l'égalisation des niveaux depuis les RMS mesurés, la garde de saturation, la conformité de la partition,
 * les versions du montage, et la fiche d'état.
 */

/** ALC-451 : le niveau MESURÉ d'une voie (RMS en dBFS), lu dans les enveloppes — jamais inventé. */
export interface LaneLevel {
  deck: SampleClipDeck;
  stem: ArrangementStemName;
  rmsDb: number;
}

export interface LevelMatchPlan {
  clips: SampleClip[];
  offsets: { clipId: string; deltaDb: number; from: number; to: number }[];
  /** Niveau visé (dBFS) : la MÉDIANE des niveaux actifs, ou celui qu'on impose. */
  targetDb: number;
  reason?: string;
}

/** Somme PHYSIQUE de plusieurs niveaux (dBFS) : les décibels s'additionnent en PUISSANCE, pas en linéaire. */
export function sumLevelsDb(levels: readonly number[]): number {
  const utile = levels.filter((v) => Number.isFinite(v));
  if (!utile.length) return Number.NEGATIVE_INFINITY;
  const power = utile.reduce((n, db) => n + Math.pow(10, db / 10), 0);
  return power > 0 ? 10 * Math.log10(power) : Number.NEGATIVE_INFINITY;
}

/**
 * ALC-451 : « ÉGALISER LES NIVEAUX » — déduire le dosage des RMS ACTIFS mesurés (ce que Danoe fait
 * aujourd'hui à la main). La cible est la MÉDIANE des niveaux : robuste, une voix criarde ne tire pas tout
 * le montage. Le décalage est borné par le modèle ET par `maxDeltaDb` : une seule passe ne doit pas
 * transformer un montage en mur de son.
 */
export function planLevelMatch(
  clips: readonly SampleClip[],
  levels: readonly LaneLevel[],
  options: { targetDb?: number; maxDeltaDb?: number } = {}
): LevelMatchPlan {
  const mesurees = levels.filter((l) => Number.isFinite(l.rmsDb));
  if (!mesurees.length) {
    return {
      clips: clips.map((c) => normalizeSampleClip(c)),
      offsets: [],
      targetDb: 0,
      reason: 'Aucun niveau mesuré : préparez les formes d’onde (FORMES D’ONDE) — sans RMS, un dosage serait une invention.',
    };
  }
  const parVoie = new Map<string, number>();
  for (const l of mesurees) parVoie.set(`${l.deck}:${l.stem}`, l.rmsDb);
  const triees = mesurees.map((l) => l.rmsDb).slice().sort((a, b) => a - b);
  const milieu = Math.floor(triees.length / 2);
  const median = triees.length % 2 ? triees[milieu] : (triees[milieu - 1] + triees[milieu]) / 2;
  const targetDb = Number.isFinite(options.targetDb) ? Number(options.targetDb) : round2(median);
  const pas = Math.max(0, finiteOr(options.maxDeltaDb, 6));
  const offsets: LevelMatchPlan['offsets'] = [];
  const out = clips.map((raw) => {
    const clip = normalizeSampleClip(raw);
    if (clip.muted) return clip;
    const niveau = parVoie.get(`${clip.deck}:${clip.stem}`);
    if (niveau === undefined) return clip;
    const delta = round2(Math.max(-pas, Math.min(pas, targetDb - niveau)));
    if (delta === 0) return clip;
    const to = round2(Math.max(SAMPLE_CLIP_LIMITS.minGainDb, Math.min(SAMPLE_CLIP_LIMITS.maxGainDb, clip.gain + delta)));
    offsets.push({ clipId: clip.id, deltaDb: round2(to - clip.gain), from: clip.gain, to });
    return normalizeSampleClip({ ...clip, gain: to });
  });
  return { clips: out, offsets, targetDb: round2(targetDb) };
}

/** ALC-451 : un dépassement de la somme des voix, à une mesure donnée. */
export interface HeadroomFinding {
  fromBar: number;
  toBar: number;
  ids: string[];
  sumDb: number;
  overDb: number;
}

/**
 * ALC-451 : la garde anti-saturation. Là où PLUSIEURS voies sont audibles ensemble, on additionne leurs
 * niveaux en puissance et on compare au plafond — une voix seule ne peut pas saturer, deux si.
 */
export function findHeadroomOverruns(
  clips: readonly SampleClip[],
  levels: readonly LaneLevel[],
  ceilingDb = -3
): HeadroomFinding[] {
  const parVoie = new Map<string, number>();
  for (const l of levels) if (Number.isFinite(l.rmsDb)) parVoie.set(`${l.deck}:${l.stem}`, l.rmsDb);
  const audibles = clips
    .map((c) => normalizeSampleClip(c))
    .filter((c) => !c.muted)
    .map((c) => ({ clip: c, niveau: parVoie.get(`${c.deck}:${c.stem}`) }))
    .filter((x): x is { clip: SampleClip; niveau: number } => x.niveau !== undefined);
  const bornes = [...new Set(audibles.flatMap((x) => [x.clip.targetStartBar, sampleClipEndBar(x.clip)]))].sort((a, b) => a - b);
  const out: HeadroomFinding[] = [];
  for (let i = 0; i + 1 < bornes.length; i += 1) {
    const from = bornes[i];
    const to = bornes[i + 1];
    if (to - from < SAMPLE_CLIP_LIMITS.minSegmentBars) continue;
    const actifs = audibles.filter((x) => x.clip.targetStartBar <= from + 1e-6 && from < sampleClipEndBar(x.clip) - 1e-6);
    if (actifs.length < 2) continue;
    const somme = sumLevelsDb(actifs.map((x) => x.niveau + x.clip.gain));
    if (somme <= ceilingDb + 1e-9) continue;
    out.push({
      fromBar: roundBar(from),
      toBar: roundBar(to),
      ids: actifs.map((x) => x.clip.id),
      sumDb: round2(somme),
      overDb: round2(somme - ceilingDb),
    });
  }
  return out;
}

/** ALC-451 : une constatation de conformité — la règle, la mesure fautive, et le CORRECTIF. */
export interface ConformityFinding {
  rule: string;
  bar: number;
  detail: string;
  fix: string;
}
export interface ConformityCheck {
  rule: string;
  ok: boolean;
  summary: string;
  /** `true` quand c'est un avertissement (le montage reste conforme, mais il faut le savoir). */
  warning?: boolean;
}
export interface ConformityReport {
  ok: boolean;
  findings: ConformityFinding[];
  checks: ConformityCheck[];
}

/** Les bornes de la loi du ducking : hors de là, ce n'est plus un ducking, c'est un défaut. */
export const DUCKING_BOUNDS_DB = { min: -6, max: -1 } as const;
/** La couverture minimale des mesures utiles. */
export const MIN_COVERAGE_RATIO = 0.8;
/** Le passe-haut exigé sous B quand `other` et `vocals` s'y superposent. */
export const VOCAL_HPF_HZ = 280;

/**
 * ALC-451 : « VALIDER LE MONTAGE » — les lois du mashup exécutées sur la partition COMPILÉE, comme une
 * vérification de conformité : chaque constatation cite la MESURE fautive et le CORRECTIF.
 */
export function validateArrangementScore(score: MashupArrangementScore | null | undefined): ConformityReport {
  const timeline = (score?.timeline ?? []).filter((c) => !!c && Number.isFinite(c.bar));
  const findings: ConformityFinding[] = [];
  const checks: ConformityCheck[] = [];
  const ajoute = (
    rule: string,
    bar: number,
    detail: string,
    fix: string
  ): void => {
    findings.push({ rule, bar, detail, fix });
  };

  // R1/R2 — jamais la même assise des deux côtés : ZÉRO double basse, ZÉRO double batterie.
  for (const stem of ['bass', 'drums'] as const) {
    const fautes = timeline.filter((c) => (c.deckA ?? []).includes(stem) && (c.deckB ?? []).includes(stem));
    const nom = stem === 'bass' ? 'basse' : 'batterie';
    checks.push({
      rule: `Double ${nom}`,
      ok: fautes.length === 0,
      summary: fautes.length ? `${fautes.length} mesure(s) avec la ${nom} des deux côtés` : `jamais deux ${nom}s simultanées`,
    });
    for (const c of fautes.slice(0, 5)) {
      ajoute(
        `Double ${nom}`,
        c.bar,
        `la ${nom} est active sur A ET sur B à la mesure ${c.bar}`,
        `retirer « ${stem} » d’une des deux platines à M${c.bar} — la ${nom} ne se double jamais`
      );
    }
  }

  // R3 — une entrée par platine : une platine qui se tait puis REVIENT crée une entrée de plus.
  for (const deck of ['A', 'B'] as const) {
    let etait = false;
    let entrees = 0;
    const bars: number[] = [];
    for (const c of timeline) {
      const actif = (deck === 'A' ? c.deckA : c.deckB).length > 0;
      if (actif && !etait) {
        entrees += 1;
        bars.push(c.bar);
      }
      etait = actif;
    }
    checks.push({
      rule: `Entrées de la platine ${deck}`,
      ok: entrees <= 1,
      warning: entrees > 1,
      summary: entrees <= 1 ? `${entrees} entrée` : `${entrees} entrées (M${bars.join(', M')})`,
    });
    if (entrees > 1) {
      ajoute(
        `Entrées de la platine ${deck}`,
        bars[1],
        `la platine ${deck} entre ${entrees} fois (M${bars.join(', M')})`,
        `si l’alternance est voulue, c’est une réponse ; sinon, gardez une seule entrée en prolongeant le premier passage`
      );
    }
  }

  // R4 — couverture ≥ 80 % des mesures utiles.
  if (timeline.length) {
    const premier = timeline[0].bar;
    // La couverture se compte en DURÉE de repère, jamais en nombre de repères : un repère vide n'a pas de
    // durée — c'est le suivant qui fait taire le son. Compter les repères sous-estimerait un montage plein.
    let utile = 0;
    let pleines = 0;
    for (let i = 0; i < timeline.length; i += 1) {
      const duree = Math.max(0, (i + 1 < timeline.length ? timeline[i + 1].bar : timeline[i].bar) - timeline[i].bar);
      utile += duree;
      if ((timeline[i].deckA ?? []).length + (timeline[i].deckB ?? []).length > 0) pleines += duree;
    }
    const ratio = utile > 0 ? pleines / utile : 1;
    checks.push({
      rule: 'Couverture',
      ok: ratio >= MIN_COVERAGE_RATIO,
      summary: `${Math.round(ratio * 100)} % de la durée porte du son (plancher ${Math.round(MIN_COVERAGE_RATIO * 100)} %)`,
    });
    if (ratio < MIN_COVERAGE_RATIO) {
      ajoute(
        'Couverture',
        premier,
        `seules ${pleines} mesures sur ${utile} portent du son (mesures de durée)`,
        `combler les vides : allongez un passage (Ctrl+D) ou posez une nappe rythmique sur les mesures vides`
      );
    }
  }

  // R5 — aucune seconde voix principale sans appel-réponse : deux voix ne se superposent JAMAIS.
  const doubles = timeline.filter((c) => (c.deckA ?? []).includes('vocals') && (c.deckB ?? []).includes('vocals'));
  checks.push({
    rule: 'Voix principale',
    ok: doubles.length === 0,
    summary: doubles.length ? `${doubles.length} mesure(s) avec les deux voix` : 'une seule voix principale à la fois',
  });
  for (const c of doubles.slice(0, 5)) {
    ajoute(
      'Voix principale',
      c.bar,
      `les voix de A et de B sont audibles ensemble à la mesure ${c.bar}`,
      `couper l’une des deux (SILENCE sur la plage) ou la décaler — l’alternance appel/réponse ne se superpose pas`
    );
  }

  // R6 — passe-haut 280 Hz sous B quand `other` et `vocals` s'y superposent.
  const sansFiltre = timeline.filter(
    (c) => (c.deckB ?? []).includes('other') && (c.deckB ?? []).includes('vocals') && (!c.filterB || c.filterB.type !== 'hpf' || c.filterB.freqHz < VOCAL_HPF_HZ)
  );
  checks.push({
    rule: 'Passe-haut sous B',
    ok: sansFiltre.length === 0,
    summary: sansFiltre.length ? `${sansFiltre.length} mesure(s) sans passe-haut sous la voix` : `passe-haut ${VOCAL_HPF_HZ} Hz respecté`,
  });
  for (const c of sansFiltre.slice(0, 5)) {
    ajoute(
      'Passe-haut sous B',
      c.bar,
      `à M${c.bar}, B porte « other » ET « vocals » sans passe-haut`,
      `appliquez un passe-haut ${VOCAL_HPF_HZ} Hz à la plage de B (FILTRE, puis la voix tient le dessus)`
    );
  }

  // R7 — le ducking reste dans ses bornes.
  const duck = score?.eq && typeof score.eq.duckGainDb === 'number' ? score.eq.duckGainDb : null;
  const duckOk = duck === null || (duck >= DUCKING_BOUNDS_DB.min && duck <= DUCKING_BOUNDS_DB.max);
  checks.push({
    rule: 'Ducking',
    ok: duckOk,
    summary: duck === null ? 'aucun ducking réglé (rien à vérifier)' : `ducking ${duck} dB (bornes ${DUCKING_BOUNDS_DB.min} … ${DUCKING_BOUNDS_DB.max})`,
  });
  if (duck !== null && !duckOk) {
    ajoute('Ducking', timeline[0]?.bar ?? 1, `le ducking vaut ${duck} dB, hors de ses bornes`, `ramener le ducking entre ${DUCKING_BOUNDS_DB.min} et ${DUCKING_BOUNDS_DB.max} dB`);
  }

  // R9 — CONTREPOINT DE SILENCES (ALC-454) : une entrée vocale de B sans deux mesures de socle en moins.
  // Ce n'est pas une faute — un montage peut être dense à dessein — mais c'est ce qui distingue un
  // empilement d'un contraste, et le correctif est un bouton de l'éditeur.
  const entreesB: number[] = [];
  let voixB = false;
  for (const c of timeline) {
    const porte = (c.deckB ?? []).includes('vocals');
    if (porte && !voixB) entreesB.push(c.bar);
    voixB = porte;
  }
  // Ce qui compte n'est pas le repère « dans les deux mesures » mais celui qui SONNE pendant ces deux
  // mesures : c'est le dernier repère ouvert avant l'entrée qui porte l'état du son. Un repère dure
  // jusqu'au suivant — l'ignorer ferait croire à un silence qui n'existe pas.
  const sansContrepoint = entreesB.filter((bar) => {
    const avant = timeline.filter((c) => c.bar <= bar - 1).slice(-1)[0];
    return !!avant && (avant.deckB ?? []).some((s) => s === 'drums' || s === 'bass' || s === 'other');
  });
  checks.push({
    rule: 'Contrepoint de silences',
    ok: !sansContrepoint.length,
    warning: true,
    summary: sansContrepoint.length
      ? `${sansContrepoint.length} entrée(s) de la voix B sur son propre accompagnement`
      : 'chaque entrée de la voix B est précédée de deux mesures sans socle',
  });
  for (const bar of sansContrepoint.slice(0, 5)) {
    ajoute(
      'Contrepoint de silences',
      bar,
      `l’entrée vocale de B à M${bar} arrive sur l’accompagnement de sa propre platine`,
      `posez deux mesures sans socle avant M${bar} (bouton ◌ CONTREPOINT DE SILENCES : il retire drums, bass et other de B, jamais sa voix) — un avertissement, pas une faute`
    );
  }

  // R8 — la partition joue quelque chose : une partition vide n'est pas conforme, elle est vide.
  const sonore = timeline.some((c) => (c.deckA ?? []).length + (c.deckB ?? []).length > 0);
  checks.push({ rule: 'Partition sonore', ok: sonore, summary: sonore ? 'la partition porte du son' : 'AUCUN repère ne porte de son' });
  if (!sonore) ajoute('Partition sonore', 1, 'aucun repère de la partition n’active de registre', 'posez au moins un clip audible avant d’appliquer (ou vérifiez les mutes)');

  const durs = findings.filter((f) => !checks.find((c) => c.rule === f.rule)?.warning);
  return { ok: durs.length === 0, findings, checks };
}

/** ALC-451 : une version enregistrée du montage — l'édition en cours ne doit jamais pouvoir être perdue. */
export interface MontageVersion {
  id: string;
  savedAt: string;
  title: string;
  clips: SampleClip[];
  sections: SampleSection[];
}
export const MONTAGE_VERSIONS_MAX = 3;

/** Empile une version en gardant les N DERNIÈRES (la plus récente en tête). */
export function pushMontageVersion(
  stack: readonly MontageVersion[],
  version: MontageVersion,
  max: number = MONTAGE_VERSIONS_MAX
): MontageVersion[] {
  const garde = Math.max(1, Math.round(finiteOr(max, MONTAGE_VERSIONS_MAX)));
  return [version, ...stack.filter((v) => v.id !== version.id)].slice(0, garde);
}

export function montageVersionSummary(version: MontageVersion): string {
  const clips = version.clips.length;
  const reperes = version.sections.length;
  return `${version.title || 'sans titre'} — ${clips} clip${clips > 1 ? 's' : ''}${reperes ? `, ${reperes} repère${reperes > 1 ? 's' : ''}` : ''}`;
}

/** ALC-451 : la FICHE « ÉTAT DU MASHUP » — le tableau de bord qui répond à « est-il prêt ? ». */
export interface MashupStateSheet {
  bars: number;
  durationSeconds: number;
  coveragePct: number;
  phrasesByDeck: { A: number; B: number };
  callsAnswers: number;
  conformity: { ok: boolean; failures: number; warnings: number };
  tempoDeltaPct: number | null;
  keyRelation: string | null;
}

export function mashupStateSheet(
  clips: readonly SampleClip[],
  score: MashupArrangementScore | null | undefined,
  options: { masterBpm?: number; effBpmA?: number; effBpmB?: number; keyRelation?: string | null } = {}
): MashupStateSheet {
  const propres = clips.map((c) => normalizeSampleClip(c));
  const bars = propres.length ? roundBar(Math.max(...propres.map((c) => sampleClipEndBar(c))) - 1) : 0;
  const bpm = finiteOr(options.masterBpm, 0);
  const durationSeconds = bpm > 0 ? round2(bars * arrangementBarSeconds(bpm)) : 0;

  // ALC-451 : la couverture vient de la MÊME mesure que la conformité (durée des repères qui portent du
  // son) — deux calculs parallèles finiraient par diverger, et la fiche contredirait le rapport.
  const cues = score?.timeline ?? [];
  let couvert = 0;
  let total = 0;
  for (let i = 0; i < cues.length; i += 1) {
    const duree = Math.max(0, (i + 1 < cues.length ? cues[i + 1].bar : cues[i].bar) - cues[i].bar);
    total += duree;
    if ((cues[i].deckA ?? []).length + (cues[i].deckB ?? []).length > 0) couvert += duree;
  }
  const coveragePct = total > 0 ? Math.round((couvert / total) * 100) : 0;

  const phrasesByDeck = {
    A: propres.filter((c) => c.deck === 'A' && c.stem === 'vocals' && !c.muted).length,
    B: propres.filter((c) => c.deck === 'B' && c.stem === 'vocals' && !c.muted).length,
  };
  // Un « appel-réponse » se compte : une voix qui démarre à MOINS d'un quart de mesure après la fin de
  // l'autre — deux voix qui se suivent de près, c'est l'alternance ; un trou, ce n'est pas une réponse.
  const voix = propres.filter((c) => c.stem === 'vocals' && !c.muted).sort((a, b) => a.targetStartBar - b.targetStartBar);
  let callsAnswers = 0;
  for (let i = 0; i + 1 < voix.length; i += 1) {
    if (voix[i].deck === voix[i + 1].deck) continue;
    if (Math.abs(voix[i + 1].targetStartBar - sampleClipEndBar(voix[i])) <= SAMPLE_CLIP_LIMITS.minSegmentBars) callsAnswers += 1;
  }

  const rapport = validateArrangementScore(score);
  const durs = rapport.checks.filter((c) => !c.warning).map((c) => c.rule);
  const failures = rapport.findings.filter((f) => durs.includes(f.rule)).length;
  const warnings = rapport.findings.length - failures;

  const delta =
    Number.isFinite(options.effBpmA) && Number.isFinite(options.effBpmB) && options.effBpmB
      ? round2(((Number(options.effBpmA) - Number(options.effBpmB)) / Number(options.effBpmB)) * 100)
      : null;

  return {
    bars,
    durationSeconds,
    coveragePct,
    phrasesByDeck,
    callsAnswers,
    conformity: { ok: failures === 0, failures, warnings },
    tempoDeltaPct: delta,
    keyRelation: options.keyRelation ?? null,
  };
}

/** ALC-451 : ce qu'on doit ANNONCER avant d'écrire un WAV — durée, niveau crête, nom de fichier. */
export interface WavPreflight {
  ok: boolean;
  filename: string;
  durationSeconds: number;
  bars: number;
  peakDb: number | null;
  reason?: string;
  notes: string[];
}

export function wavPreflight(
  clips: readonly SampleClip[],
  levels: readonly LaneLevel[],
  options: { filename: string; masterBpm?: number; stemsReady?: { A: boolean; B: boolean } }
): WavPreflight {
  const notes: string[] = [];
  const propres = clips.map((c) => normalizeSampleClip(c));
  const bpm = finiteOr(options.masterBpm, 0);
  const bars = propres.length ? roundBar(Math.max(...propres.map((c) => sampleClipEndBar(c))) - 1) : 0;
  const durationSeconds = bpm > 0 ? round2(bars * arrangementBarSeconds(bpm)) : 0;
  const base: WavPreflight = { ok: false, filename: options.filename, durationSeconds, bars, peakDb: null, notes };
  if (!propres.length) {
    return { ...base, reason: 'Rien à exporter : la séquence est vide. Posez au moins un clip audible.' };
  }
  if (bpm <= 0) {
    return { ...base, reason: 'Tempo inconnu : sans BPM de référence, la durée du fichier ne peut pas être annoncée. Chargez les deux platines.' };
  }
  const manquants = (['A', 'B'] as const).filter((d) => options.stemsReady && options.stemsReady[d] === false);
  if (manquants.length) {
    return {
      ...base,
      reason: `Stems de la platine ${manquants.join(' et ')} non prêts : lancez la préparation (FORMES D’ONDE), puis recommencez — un export partiel donnerait un fichier qui n’est pas le montage.`,
    };
  }
  const parVoie = new Map<string, number>();
  for (const l of levels) if (Number.isFinite(l.rmsDb)) parVoie.set(`${l.deck}:${l.stem}`, l.rmsDb);
  const mesures = propres
    .filter((c) => !c.muted)
    .map((c) => parVoie.get(`${c.deck}:${c.stem}`))
    .filter((v): v is number => v !== undefined);
  if (!mesures.length) {
    notes.push('aucun niveau mesuré : la crête sera celle du signal exporté, mesurée après écriture');
  } else {
    const voixMax = Math.max(...mesures);
    base.peakDb = round2(voixMax);
    if (voixMax > -1) notes.push(`crête estimée à ${round2(voixMax)} dBFS : au-dessus de −1 dB, l’export risque d’écrêter`);
    if (parVoie.get('A:vocals') !== undefined && parVoie.get('B:vocals') !== undefined) {
      notes.push('deux voix sont mesurées : vérifiez qu’elles ne sonnent jamais ensemble (VOIX PRINCIPALE : VÉRIFIER)');
    }
  }
  return { ...base, ok: true };
}

/** ALC-452 : une platine vue par le rendu hors-ligne — son ancrage, son tempo et son facteur de vitesse. */
export interface OfflineDeckClock {
  /** Secondes de FICHIER de son premier temps fort (l'ancrage de la grille). */
  anchorSec: number;
  /** Tempo EFFECTIF de la platine (BPM après pitch). */
  bpm: number;
}

/** ALC-452 : une tranche de son à écrire — ce que le rendu hors-ligne doit poser, sans WebAudio. */
export interface OfflineRenderEntry {
  deck: SampleClipDeck;
  stem: ArrangementStemName;
  /** Fenêtre dans le FICHIER de la platine (secondes). */
  fromSeconds: number;
  durationSeconds: number;
  /** Vitesse de lecture (le tempo de la partition divisé par celui de la platine). */
  rate: number;
  gainDb: number;
  filter?: SampleClipFilter;
  /** Départ dans la SÉQUENCE EXPORTÉE (secondes) — le premier repère de la partition est l'origine zéro. */
  atSeconds: number;
}

export interface OfflineRenderPlan {
  entries: OfflineRenderEntry[];
  durationSeconds: number;
  /** Les registres MANQUANTS, par platine : un export partiel ne serait pas le montage. */
  missing: string[];
  /** Ce qui est à SAVOIR avant d'écrire — jamais un blocage, mais jamais caché non plus. */
  warnings: string[];
}

/**
 * ALC-452 : le plan de RENDU HORS-LIGNE d'une partition. C'est la traduction exacte de ce que la partition
 * décrit — registres actifs, dosages, filtres, tempo — en tranches de son à poser. Aucune décision
 * d'audio ici : les lois décident, le rendu exécute.
 */
export function planOfflineRender(
  score: MashupArrangementScore | null | undefined,
  options: {
    masterBpm?: number;
    decks?: Partial<Record<SampleClipDeck, OfflineDeckClock>>;
    /** Registres réellement décodés, par platine (l'appelant les lit au moteur). */
    available?: Partial<Record<SampleClipDeck, readonly ArrangementStemName[]>>;
  } = {}
): OfflineRenderPlan {
  const cues = (score?.timeline ?? []).filter((c) => !!c && Number.isFinite(c.bar)).slice().sort((a, b) => a.bar - b.bar);
  const masterBpm = finiteOr(options.masterBpm, finiteOr(score?.masterBpm, 0));
  const entries: OfflineRenderEntry[] = [];
  const missing = new Set<string>();
  const warnings: string[] = [];
  let fin = 0;
  // Un repère n'a de durée que par son SUIVANT. Si le dernier repère porte encore du son, sa durée est
  // indéterminée : on le DIT au lieu de tronquer le fichier en silence.
  const dernier = cues[cues.length - 1];
  if (dernier && ((dernier.deckA ?? []).length > 0 || (dernier.deckB ?? []).length > 0)) {
    warnings.push(
      `le dernier repère (M${dernier.bar}) porte encore du son sans repère de fermeture : sa durée est indéterminée et il n'est pas exporté — ajoutez un repère vide à la fin (ou ÉCOUTER CE MONTAGE puis APPLIQUER réécrit la partition avec sa fermeture)`
    );
  }
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    const finBarre = i + 1 < cues.length ? cues[i + 1].bar : cue.bar;
    const bars = roundBar(finBarre - cue.bar);
    if (bars <= 0) continue;
    const barSec = masterBpm > 0 ? arrangementBarSeconds(masterBpm) : 2;
    const seconds = round2(bars * barSec);
    const atSeconds = round2((cue.bar - cues[0].bar) * barSec);
    fin = Math.max(fin, round2(atSeconds + seconds));
    for (const deck of ['A', 'B'] as const) {
      const stems = (deck === 'A' ? cue.deckA : cue.deckB) ?? [];
      if (!stems.length) continue;
      const clock = options.decks?.[deck];
      const dispo = options.available?.[deck];
      const gainDb = round2((deck === 'A' ? cue.gainA : cue.gainB) ?? (deck === 'A' ? score?.gainA : score?.gainB) ?? 0);
      const filter = deck === 'A' ? cue.filterA : cue.filterB;
      for (const stem of stems) {
        if (dispo && !dispo.includes(stem)) {
          missing.add(`${deck} ${stem}`);
          continue;
        }
        if (!clock || !(clock.bpm > 0)) {
          missing.add(`tempo de ${deck}`);
          continue;
        }
        const rate = masterBpm > 0 ? round2(masterBpm / clock.bpm * 1000) / 1000 : 1;
        const fromSeconds = round2(clock.anchorSec + (cue.bar - 1) * (4 * 60) / clock.bpm);
        entries.push({
          deck,
          stem,
          fromSeconds: Math.max(0, fromSeconds),
          durationSeconds: seconds,
          rate,
          gainDb,
          atSeconds,
          // Un filtre « none » n'est pas un filtre : on ne pose une tranche filtrée que quand il y en a un.
          ...(filter && (filter.type === 'hpf' || filter.type === 'lpf')
            ? { filter: { type: filter.type, freqHz: filter.freqHz } }
            : {}),
        });
      }
    }
  }
  return { entries, durationSeconds: Math.max(0, fin), missing: [...missing], warnings };
}

/** ALC-453 : un trou rythmique posé avant une entrée vocale — ce qu'on a retiré, et où. */
export interface NegativeSpaceHole {
  deck: SampleClipDeck;
  fromBar: number;
  toBar: number;
  /** Identifiants des morceaux RETIRÉS (le silence s'écrit en retirant la matière, pas en la mutant). */
  removedIds: string[];
}

export interface NegativeSpacePlan {
  clips: SampleClip[];
  holes: NegativeSpaceHole[];
  reason?: string;
}

/**
 * ALC-453 (ALC-427) — CONTREPOINT DE SILENCES : juste AVANT une entrée vocale, le socle rythmique de la
 * même platine se retire pendant `bars` mesures. Le silence devient un ÉVÉNEMENT — la voix qui arrive
 * s'entend d'autant plus — au lieu d'un empilement continu.
 *
 * Ce qu'on retire : les registres d'ACCOMPAGNEMENT de la platine qui va chanter (jamais sa voix : c'est
 * elle qu'on met en valeur, et jamais l'autre platine : le mashup continue de l'autre côté). Une voix qui
 * CONTINUE ne creuse rien : seul un vrai début est un contrepoint.
 */
export function planNegativeSpace(
  clips: readonly SampleClip[],
  options: { deck?: SampleClipDeck; bars?: number } = {}
): NegativeSpacePlan {
  const deck: SampleClipDeck = options.deck ?? 'B';
  const bars = Math.max(1, Math.min(8, Math.round(finiteOr(options.bars, 2))));
  const propres = clips.map((c) => normalizeSampleClip(c));
  const voix = propres
    .filter((c) => c.deck === deck && c.stem === 'vocals' && !c.muted)
    .sort((a, b) => a.targetStartBar - b.targetStartBar);
  if (!voix.length) {
    return {
      clips: propres,
      holes: [],
      reason: `Aucune phrase chantée de la platine ${deck} : découpez d’abord ses vocaux (AUTO-DÉCOUPER LES VOCAUX), sinon il n’y a pas d’entrée à mettre en valeur.`,
    };
  }
  const accompagnement: ArrangementStemName[] = ['drums', 'bass', 'other'];
  let list = propres;
  const holes: NegativeSpaceHole[] = [];
  for (const clip of voix) {
    // Un DÉBUT : la platine ne chantait pas dans les `bars` mesures qui précèdent l'entrée.
    const debut = roundBar(clip.targetStartBar);
    const chantaitAvant = voix.some((autre) => autre.id !== clip.id && sampleClipEndBar(autre) > debut - bars && autre.targetStartBar < debut);
    if (chantaitAvant) continue;
    const from = roundBar(Math.max(1, debut - bars));
    if (from >= debut) continue;
    const range: SampleRange = { fromBar: from, toBar: debut };
    const { clips: decoupes, insideIds } = splitClipsAtRange(list, range);
    const dedans = new Set(insideIds);
    const retires = decoupes.filter(
      (c) => dedans.has(c.id) && c.deck === deck && c.stem !== 'vocals' && accompagnement.includes(c.stem)
    );
    if (!retires.length) continue;
    const ids = new Set(retires.map((c) => c.id));
    list = decoupes.filter((c) => !ids.has(c.id));
    holes.push({ deck, fromBar: from, toBar: debut, removedIds: retires.map((c) => c.id) });
  }
  if (!holes.length) {
    return {
      clips: propres,
      holes: [],
      reason: `Aucun accompagnement à retirer avant les entrées de ${deck} : les vingt mesures qui précèdent sont déjà vides, ou la voix ne fait que continuer.`,
    };
  }
  return { clips: list, holes };
}

/**
 * ALC-442 : ORDRE D'AFFICHAGE des registres d'une voie — une seule table, partagée par la vue.
 */
export const SAMPLE_CLIP_STEM_ORDER = ['vocals', 'drums', 'bass', 'other'] as const;

/**
 * ALC-442 : muet / actif de TOUTE une voie (tous ses clips), rendu comme une NOUVELLE liste.
 * Loi pure : la vue ne filtre pas les clips elle-même, et le test peut la rejouer.
 */
export function setLaneMuted(
  clips: readonly SampleClip[],
  deck: SampleClipDeck,
  stem: SampleClip['stem'],
  muted: boolean
): SampleClip[] {
  return clips.map((c) =>
    c.deck === deck && c.stem === stem ? normalizeSampleClip({ ...c, muted: !!muted }) : normalizeSampleClip(c)
  );
}

/** ALC-442 : la voie ISOLÉE — tous les autres clips muets, ceux de la voie rendus tels quels. */
export function setLaneSoloed(
  clips: readonly SampleClip[],
  deck: SampleClipDeck,
  stem: SampleClip['stem']
): SampleClip[] {
  return clips.map((c) =>
    normalizeSampleClip({
      ...c,
      muted: !(c.deck === deck && c.stem === stem) ? true : c.muted,
    })
  );
}

/** ALC-442 : cibles de muet d'un solo, pour les QUATRE registres de chaque platine (le store suit). */
export function soloStemMuteTargets(
  deck: SampleClipDeck,
  stem: SampleClip['stem']
): { deck: SampleClipDeck; stem: SampleClip['stem']; muted: boolean }[] {
  const out: { deck: SampleClipDeck; stem: SampleClip['stem']; muted: boolean }[] = [];
  for (const d of ['A', 'B'] as const) {
    for (const s of SAMPLE_CLIP_STEM_ORDER) out.push({ deck: d, stem: s, muted: !(d === deck && s === stem) });
  }
  return out;
}

/**
 * ALC-442 : décale TOUTE une voie (tous ses clips) d'un delta en mesures, borné à la séquence.
 * Rend la MÊME liste (même référence) quand rien ne peut bouger — la vue peut alors le dire au lieu
 * d'annoncer un déplacement qui n'a pas eu lieu. Le pas est celui de la grille (`snapBars`), jamais un
 * déplacement libre au millième : une voie se cale, elle ne dérive pas.
 */
export function shiftLane(
  clips: readonly SampleClip[],
  deck: SampleClipDeck,
  stem: SampleClip['stem'],
  delta: number,
  opts: { snapBars?: number; minBar?: number; maxBar?: number } = {}
): SampleClip[] {
  const mine = clips.filter((c) => c.deck === deck && c.stem === stem);
  const asked = finiteOr(delta, 0);
  if (!mine.length || !asked) return clips as SampleClip[];
  const minBar = Math.max(1, finiteOr(opts.minBar, 1));
  const first = Math.min(...mine.map((c) => c.targetStartBar));
  const last = Math.max(...mine.map((c) => sampleClipEndBar(c)));
  // ALC-443 : la voie ne sort ni du début ni de la FIN de la séquence. Ce bornage haut existait de fait
  // par l'allongement automatique de l'axe ; depuis que l'axe est celui des SOURCES (donc stable), il
  // doit être dit ici — sinon une voie poussée à droite disparaîtrait au-delà de la règle.
  const maxBar = finiteOr(opts.maxBar, 0);
  const real =
    asked < 0
      ? Math.max(asked, minBar - first)
      : maxBar > 0
        ? Math.min(asked, Math.max(0, maxBar - last))
        : asked;
  if (!real) return clips as SampleClip[];
  return clips.map((c) =>
    c.deck === deck && c.stem === stem
      ? normalizeSampleClip({ ...c, targetStartBar: roundBar(c.targetStartBar + real) })
      : normalizeSampleClip(c)
  );
}

/**
 * ALC-438 : découpe un clip de stem en BLOCS réguliers de `blockBars` mesures, dans l'ordre du temps.
 * C'est le repli honnête quand la voix ne présente aucune respiration détectable : sans lui, un clip
 * « morceau entier » ne peut pas être monté, et la découpe automatique par phrases rend une seule phrase.
 * Le DERNIER bloc emporte le reste (il peut être plus court) ; aucun bloc n'est créé sous le plancher
 * du modèle — un reliquat plus court que `minSegmentBars` est FUSIONNÉ au bloc précédent, jamais perdu.
 */
export function sampleClipBlocksFrom(clip: SampleClip, blockBars: number): SampleClip[] {
  const size = Math.max(SAMPLE_CLIP_LIMITS.minSegmentBars, finiteOr(blockBars, 4));
  let rest = normalizeSampleClip(clip);
  const out: SampleClip[] = [];
  while (rest.durationBars > size + 1e-9) {
    const parts = splitSampleClipAtBar(rest, rest.sourceStartBar + size);
    if (parts.length < 2) break;
    out.push(parts[0]);
    rest = parts[1];
  }
  if (out.length && rest.durationBars < SAMPLE_CLIP_LIMITS.minSegmentBars) {
    const last = out.pop()!;
    const joined = mergeSampleClipWithNext([last, rest], last.id);
    const mergedClip = joined.mergedId ? joined.clips.find((c) => c.id === joined.mergedId) : null;
    if (mergedClip) out.push(mergedClip);
    else out.push(last, rest);
  } else {
    out.push(rest);
  }
  return out.map((c, i) => normalizeSampleClip({ ...c, id: `${clip.id}-b${i + 1}`, label: `${clip.label}.${i + 1}` }));
}

/**
 * ALC-437 : rang d'INSERTION d'un clip déposé sur une mesure — le clip atterrit AVANT le premier
 * clip dont le centre est à droite de la mesure visée. C'est ce qui rend le glisser-déposer
 * prévisible : la position annoncée par la ligne de dépose est celle qui sera obtenue.
 */
export function sampleClipInsertIndex(laneClips: readonly SampleClip[], bar: number): number {
  const target = finiteOr(bar, 1);
  const ordered = laneClips.map((c) => normalizeSampleClip(c)).slice().sort((a, b) => a.targetStartBar - b.targetStartBar);
  let i = 0;
  for (const c of ordered) {
    const center = c.targetStartBar + c.durationBars / 2;
    if (target < center) break;
    i += 1;
  }
  return i;
}

/**
 * ALC-436 : POSITION PRÉCISE sur l'axe des mesures de la séquence. `originBar` est la mesure qui
 * vaut 0 s (M1 d'une partition). Le temps est calculé avec la MÊME loi de mesure que l'exécution
 * (`arrangementBarSeconds`) : la position annoncée par la lame de coupe est donc celle qui sonnera.
 */
export function sampleClipSecondsAtBar(bar: number, bpm: number, originBar = 1): number {
  const b = finiteOr(bar, originBar);
  const o = finiteOr(originBar, 1);
  return Math.max(0, (b - o) * arrangementBarSeconds(bpm));
}

/** « m:ss.mmm » — chaîne à `tabular-nums`, jamais un arrondi d'affichage qui changerait la coupe. */
export function sampleClipSecondsText(seconds: number): string {
  const s = Math.max(0, finiteOr(seconds, 0));
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const ms = Math.round((rest - whole) * 1000);
  return `${m}:${String(whole).padStart(2, '0')}.${String(Math.min(999, ms)).padStart(3, '0')}`;
}

/**
 * ALC-436 : libellés d'une position de la lame — `Mxx.t` (mesure + temps décimal dans la mesure) et
 * `ss.ms`. Trois décimales de mesure suffisent au 1/1000 de mesure, la précision maximale de l'aimant.
 */
export function sampleClipPositionText(
  bar: number,
  bpm: number,
  originBar = 1
): { measure: string; seconds: string; bar: number; beat: number } {
  const b = Math.max(1, roundBar(finiteOr(bar, 1)));
  const o = finiteOr(originBar, 1);
  const measure = Math.max(1, Math.floor(b - o) + 1); // ALC-476 : « M0.00 » se lisait « MØ.00 » à côté de « M01.1 »
  const fraction = round2(b - (o + Math.floor(b - o))); // fraction de mesure : la grille du 1/4 se lit .00/.25/.50/.75
  const beat = round3(1 + fraction * 4);
  return {
    measure: `M${measure}.${String(Math.round(fraction * 100)).padStart(2, '0')}`,
    seconds: sampleClipSecondsText(sampleClipSecondsAtBar(b, bpm, originBar)),
    bar: b,
    beat,
  };
}

/** ALC-436 : bornes d'un clip en mesures ET en secondes (les deux lectures de l'inspecteur). */
export function sampleClipRange(
  clip: SampleClip,
  bpm: number,
  originBar = 1
): { startBar: number; endBar: number; startSeconds: number; endSeconds: number; durationSeconds: number } {
  const c = normalizeSampleClip(clip);
  const startBar = c.targetStartBar;
  const endBar = sampleClipEndBar(c);
  const startSeconds = sampleClipSecondsAtBar(startBar, bpm, originBar);
  const endSeconds = sampleClipSecondsAtBar(endBar, bpm, originBar);
  return {
    startBar,
    endBar,
    startSeconds,
    endSeconds,
    durationSeconds: Math.max(0, endSeconds - startSeconds),
  };
}

/**
 * ALC-436 : mesure de SÉQUENCE d'un repère de la SOURCE. Les phrases vocales sont détectées sur le
 * morceau (axe source) ; pour les afficher sur la règle des pistes (axe séquence) il faut le clip qui
 * fait entendre cette mesure-là de la source : c'est la seule correspondance vraie. Sans clip qui
 * couvre le repère, il n'y a rien à afficher (`null`) — aucune position inventée.
 */
export function sequenceBarForSourceBar(
  clips: readonly SampleClip[],
  deck: SampleClipDeck,
  sourceBar: number
): number | null {
  const bar = finiteOr(sourceBar, Number.NaN);
  if (!Number.isFinite(bar)) return null;
  for (const raw of clips) {
    const c = normalizeSampleClip(raw);
    if (c.deck !== deck) continue;
    const start = c.sourceStartBar;
    const end = sampleClipSourceEndBar(c);
    if (bar < start || bar >= end) continue;
    return roundBar(c.targetStartBar + (bar - start));
  }
  return null;
}

/**
 * ALC-436 : FUSION d'un clip avec le SUIVANT de la même voie. La fusion n'a de sens que si les deux
 * fragments se suivent DANS LA SÉQUENCE (aucun trou) : sinon elle déplacerait la musique, ce que
 * l'éditeur ne fait jamais sans le dire. Renvoie la liste inchangée et une raison lisible quand la
 * fusion est refusée — la vue affiche la raison au lieu d'un échec silencieux.
 */
export function mergeSampleClipWithNext(
  clips: readonly SampleClip[],
  id: string
): { clips: SampleClip[]; mergedId: string | null; reason: string } {
  const list = clips.map((c) => normalizeSampleClip(c));
  const at = list.findIndex((c) => c.id === id);
  if (at < 0) return { clips: list, mergedId: null, reason: 'Clip introuvable.' };
  const clip = list[at];
  const next = list.find(
    (c) => c.deck === clip.deck && c.stem === clip.stem && c.id !== clip.id && c.targetStartBar === sampleClipEndBar(clip)
  );
  if (!next) return { clips: list, mergedId: null, reason: 'Aucun fragment contigu à fusionner.' };
  const duration = roundBar(clip.durationBars + next.durationBars);
  if (duration > SAMPLE_CLIP_LIMITS.maxBars) {
    return { clips: list, mergedId: null, reason: `Fusion refusée : ${duration} mesures dépasse la limite de ${SAMPLE_CLIP_LIMITS.maxBars}.` };
  }
  const merged = normalizeSampleClip({
    ...clip,
    durationBars: duration,
    // La sortie du fragment fusionné est celle du SECOND fragment : c'est lui qui finit.
    fadeOutMs: next.fadeOutMs ?? clip.fadeOutMs,
    muted: clip.muted && next.muted,
  });
  const out = list.map((c) => (c.id === clip.id ? merged : c)).filter((c) => c.id !== next.id);
  return { clips: reorderSampleClips(out, out.map((c) => c.id)), mergedId: merged.id, reason: '' };
}

/**
 * ALC-436 : échantillons d'enveloppe d'un registre pour la FENÊTRE SOURCE d'un clip. L'enveloppe
 * couvre la durée du morceau ; le clip en occupe une plage de mesures, donc une plage de secondes.
 * Renvoie `samples` crêtes normalisées 0..1, ou un tableau VIDE quand l'enveloppe manque (le repli
 * appartient à la vue : elle dessine alors un trait discret, sans jamais inventer de signal).
 */
export function sampleClipEnvelopeSamples(
  envelope: ArrayLike<number> | null | undefined,
  clip: Pick<SampleClip, 'sourceStartBar' | 'durationBars'>,
  opts: { bpm: number; sourceSeconds: number; samples?: number }
): number[] {
  const env = envelope;
  const len = env ? Number(env.length) || 0 : 0;
  const total = finiteOr(opts.sourceSeconds, 0);
  const samples = Math.max(1, Math.min(256, Math.round(finiteOr(opts.samples, 48))));
  if (!env || len <= 0 || total <= 0) return [];
  const barSec = arrangementBarSeconds(opts.bpm);
  const startSec = Math.max(0, (finiteOr(clip.sourceStartBar, 1) - 1) * barSec);
  const endSec = Math.max(startSec, startSec + Math.max(0, finiteOr(clip.durationBars, 0)) * barSec);
  const from = Math.floor((Math.min(startSec, total) / total) * len);
  const to = Math.max(from + 1, Math.ceil((Math.min(endSec, total) / total) * len));
  const out: number[] = [];
  for (let i = 0; i < samples; i++) {
    const a = from + Math.floor(((to - from) * i) / samples);
    const b = Math.max(a + 1, from + Math.floor(((to - from) * (i + 1)) / samples));
    let peak = 0;
    for (let j = a; j < b && j < len; j++) {
      const v = Math.abs(Number(env[j]));
      if (Number.isFinite(v) && v > peak) peak = v;
    }
    out.push(Math.max(0, Math.min(1, peak)));
  }
  return out;
}

/**
 * Normalise un clip : identité conservée, bornes appliquées, aucune valeur non finie.
 * Toute écriture de l'éditeur passe par ici — c'est ce qui garantit qu'un JSON compilé est
 * toujours dans le domaine du parseur canonique.
 */
export function normalizeSampleClip(clip: SampleClip): SampleClip {
  const deck: SampleClipDeck = clip.deck === 'B' ? 'B' : 'A';
  const stem = isStemName(clip.stem) ? clip.stem : 'vocals';
  const duration = Math.max(
    SAMPLE_CLIP_LIMITS.minSegmentBars,
    Math.min(SAMPLE_CLIP_LIMITS.maxBars, finiteOr(clip.durationBars, SAMPLE_CLIP_LIMITS.defaultBars))
  );
  const out: SampleClip = {
    id: String(clip.id ?? ''),
    deck,
    stem,
    label: typeof clip.label === 'string' ? clip.label : '',
    sourceStartBar: Math.max(1, Math.min(SAMPLE_CLIP_LIMITS.maxBar, finiteOr(clip.sourceStartBar, 1))),
    durationBars: roundBar(duration),
    targetStartBar: Math.max(1, Math.min(SAMPLE_CLIP_LIMITS.maxBar, finiteOr(clip.targetStartBar, 1))),
    muted: clip.muted === true,
    gain: round2(Math.max(SAMPLE_CLIP_LIMITS.minGainDb, Math.min(SAMPLE_CLIP_LIMITS.maxGainDb, finiteOr(clip.gain, 0)))),
  };
  // ALC-436 : les fondus anti-clic sont normalisés ET bornés ici comme le reste du clip ; 0 = coupe
  // franche, et un clip enregistré avant cette version reste valide (champ absent = 0).
  const fadeIn = sampleClipFade(clip.fadeInMs, 0);
  const fadeOut = sampleClipFade(clip.fadeOutMs, 0);
  if (fadeIn > 0) out.fadeInMs = fadeIn;
  if (fadeOut > 0) out.fadeOutMs = fadeOut;
  const f = clip.filter;
  if (f && (f.type === 'hpf' || f.type === 'lpf')) {
    out.filter = {
      type: f.type,
      freqHz: Math.round(
        Math.max(SAMPLE_CLIP_LIMITS.minFreqHz, Math.min(SAMPLE_CLIP_LIMITS.maxFreqHz, finiteOr(f.freqHz, f.type === 'hpf' ? 120 : 8000)))
      ),
    };
  }
  return out;
}

/**
 * ALC-432 — Découpe un clip à la mesure `cutBar` de sa SOURCE. Rend un ou deux clips :
 * jamais un fragment vide, et la durée totale est conservée AU MILLIÈME près (le second
 * fragment reçoit la durée restante, il ne la recalcule pas — sinon les arrondis divergent).
 *
 * L'identifiant du fragment de droite dérive du clip ET de la mesure de coupe
 * (`<id>@<mesureSource>`) : recouper à une autre mesure ne peut pas fabriquer deux fois le même
 * identifiant. Le libellé reste celui du clip d'origine : c'est la même matière musicale, les
 * bornes suffisent à les distinguer — le DJ peut renommer chaque fragment.
 */
export function splitSampleClipAtBar(clip: SampleClip, cutBar: number): SampleClip[] {
  const src = normalizeSampleClip(clip);
  const start = src.sourceStartBar;
  const end = sampleClipSourceEndBar(src);
  const cut = roundBar(finiteOr(cutBar, Number.NaN));
  if (!Number.isFinite(cut)) return [src];
  if (cut < start + SAMPLE_CLIP_LIMITS.minSegmentBars) return [src];
  if (cut > end - SAMPLE_CLIP_LIMITS.minSegmentBars) return [src];
  const leftBars = roundBar(cut - start);
  const rightBars = roundBar(src.durationBars - leftBars);
  return [
    { ...src, durationBars: leftBars },
    {
      ...src,
      id: `${src.id}@${cut}`,
      sourceStartBar: cut,
      durationBars: rightBars,
      targetStartBar: roundBar(src.targetStartBar + leftBars),
    },
  ];
}

export interface ReorderSampleClipsOptions {
  /** Aimant : la mesure de départ de chaque clip est ramenée sur la grille AU-DESSUS (1 = contigu strict). */
  snapBars?: SampleClipSnap;
  /** Mesure de départ de la séquence réordonnée (défaut : la plus petite des clips visés). */
  startBar?: number;
}

/**
 * ALC-432 — Réordonne une séquence : les clips listés sont replacés dans l'ordre donné, à partir de
 * la mesure d'ancrage, et leur `targetStartBar` est recalculé en chaîne (contigu, ou aligné sur la
 * grille quand un aimant > 1 est demandé). Le PREMIER clip garde la mesure d'ancrage — c'est un
 * choix, on ne le décale pas — et les suivants partent du premier multiple de la grille qui ne
 * chevauche pas le précédent. Les clips non listés ne sont pas touchés (une voie voisine reste
 * intacte), et un identifiant inconnu ou dupliqué est simplement ignoré.
 */
export function reorderSampleClips(
  clips: SampleClip[],
  orderedIds: string[],
  options: ReorderSampleClipsOptions = {}
): SampleClip[] {
  // ALC-436 : dans un REPACKING, un aimant de 1 mesure ou moins signifie « collé au précédent » (aucun
  // trou dans la séquence) — la grille fine de l'aimant ne concerne que la POSITION de coupe, pas la
  // contiguïté du ré-ordonnancement. Le sens historique est donc conservé tel quel.
  const snapRaw = sampleClipSnap(options.snapBars);
  const snap = snapRaw <= 1 ? 0 : snapRaw;
  const seen = new Set<string>();
  const ids = (orderedIds ?? []).filter((id) => {
    if (typeof id !== 'string' || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const byId = new Map(clips.map((c) => [c.id, normalizeSampleClip(c)]));
  const sequence = ids.map((id) => byId.get(id)).filter((c): c is SampleClip => !!c);
  if (!sequence.length) return clips.map(normalizeSampleClip);
  const anchor = Number.isFinite(options.startBar as number)
    ? Math.max(1, Math.round(options.startBar as number))
    : Math.max(1, Math.round(Math.min(...sequence.map((c) => c.targetStartBar))));
  const placed = new Map<string, number>();
  let cursor: number | null = null;
  for (const clip of sequence) {
    const start = cursor === null ? anchor : sampleClipSnap(snap) === 0 ? roundBar(cursor) : snapSampleBarToGrid(cursor, snap);
    placed.set(clip.id, start);
    cursor = roundBar(start + clip.durationBars);
  }
  return clips.map((c) => {
    const start = placed.get(c.id);
    return start === undefined ? normalizeSampleClip(c) : { ...c, targetStartBar: start };
  });
}

export interface SampleClipCompileMeta {
  /** Titre de la partition compilée (défaut : celui de la partition de base, sinon un libellé neutre). */
  title?: string;
  /** BPM de référence (défaut : celui de la partition de base). */
  masterBpm?: number;
  /** Position du crossfader (défaut : celle de la partition de base, sinon 0,5). */
  crossfader?: number;
  /**
   * Partition de RÉFÉRENCE : ses champs scellés (rôles de platine, `eq.duckGainDb`,
   * `deckB.sourceStartBar`, `fallbackReason`, `archetype`, `creativeConcept`…) sont CONSERVÉS
   * tels quels — seul `timeline` est remplacé par la séquence. Sans référence, rien n'est inventé :
   * la partition compilée ne porte que `version`, `title`, `masterBpm`, `crossfader` et `timeline`.
   */
  base?: MashupArrangementScore | null;
}

/** Les stems d'une platine à ce repère, dans l'ordre canonique du format (jamais un ordre de saisie). */
function cueStemsForDeck(active: SampleClip[], deck: SampleClipDeck): ArrangementStemName[] {
  const present = active.filter((c) => c.deck === deck).map((c) => c.stem);
  return VALID_STEMS.filter((s) => present.includes(s));
}

/** Filtre porté par une platine à ce repère : le premier clip de la voie qui en déclare un. */
function cueFilterForDeck(active: SampleClip[], deck: SampleClipDeck): SampleClipFilter | null {
  const withFilter = active.find((c) => c.deck === deck && c.filter);
  return withFilter?.filter ?? null;
}

function sameCueState(a: ArrangementTimelineCue, b: ArrangementTimelineCue): boolean {
  return (
    a.gainA === b.gainA &&
    a.gainB === b.gainB &&
    a.deckA.join(',') === b.deckA.join(',') &&
    a.deckB.join(',') === b.deckB.join(',') &&
    JSON.stringify(a.filterA ?? null) === JSON.stringify(b.filterA ?? null) &&
    JSON.stringify(a.filterB ?? null) === JSON.stringify(b.filterB ?? null) &&
    // ALC-450 : le libellé fait partie de l'état du repère. Deux mesures au même son mais l'une nommée
    // « Refrain 1 » ne sont pas le même repère — sans quoi la section serait absorbée par la déduplication.
    (a.label ?? '') === (b.label ?? '')
  );
}

/**
 * ALC-432 — Compile la séquence en partition `MashupArrangementScore` v1.0, directement
 * exécutable par le moteur existant (`importArrangementScoreText` + `toggleArrangementPlayback`).
 *
 * Une mesure de changement est écrite à CHAQUE borne de clip (début et fin) : là où aucun clip
 * n'est actif, le repère est écrit avec les deux platines VIDES — c'est ainsi que le format
 * exprime une coupure, et c'est ce qui empêche un repère précédent de continuer à sonner dans
 * un trou de la séquence. Deux repères consécutifs identiques sont fusionnés (aucun repère en
 * double) ; un clip MUTÉ ne place rien : il laisse un silence.
 */
export function compileClipsToArrangementScore(
  clips: SampleClip[],
  meta: SampleClipCompileMeta & { sections?: readonly SampleSection[] } = {}
): MashupArrangementScore {
  const base = meta.base ?? null;
  const normalized = (clips ?? []).filter((c): c is SampleClip => !!c && typeof c === 'object').map(normalizeSampleClip);
  const audible = normalized.filter((c) => !c.muted && c.durationBars > 0);

  const boundaries = new Set<number>();
  for (const c of audible) {
    boundaries.add(c.targetStartBar);
    boundaries.add(sampleClipEndBar(c));
  }
  // ALC-450 : une SECTION ouvre toujours un repère, même si les registres ne changent pas à cette mesure —
  // sans quoi un « Couplet 2 » posé sur un accompagnement continu disparaîtrait de la partition.
  const sectionLabels = sectionsToTimelineLabels(meta.sections ?? []);
  for (const s of sectionLabels) boundaries.add(s.bar);
  const bars = [...boundaries].filter((b) => Number.isFinite(b) && b >= 1).sort((a, b) => a - b);

  const timeline: ArrangementTimelineCue[] = [];
  for (const bar of bars) {
    // Un clip est actif sur [targetStartBar, targetStartBar + durationBars[ — bornes au millième.
    const active = audible.filter(
      (c) => c.targetStartBar <= bar + 1e-6 && bar < sampleClipEndBar(c) - 1e-6
    );
    const cue: ArrangementTimelineCue = {
      bar: Math.round(bar),
      deckA: cueStemsForDeck(active, 'A'),
      deckB: cueStemsForDeck(active, 'B'),
    };
    const gainA = active.find((c) => c.deck === 'A')?.gain;
    const gainB = active.find((c) => c.deck === 'B')?.gain;
    if (typeof gainA === 'number' && gainA !== 0) cue.gainA = gainA;
    if (typeof gainB === 'number' && gainB !== 0) cue.gainB = gainB;
    const filterA = cueFilterForDeck(active, 'A');
    const filterB = cueFilterForDeck(active, 'B');
    if (filterA) cue.filterA = { type: filterA.type, freqHz: filterA.freqHz };
    if (filterB) cue.filterB = { type: filterB.type, freqHz: filterB.freqHz };
    const labels = active
      .filter((c) => c.targetStartBar === bar)
      .map((c) => c.label.trim())
      .filter(Boolean);
    // ALC-450 : le nom de la section passe EN TÊTE du libellé — c'est ce que lit le Rouleau et le Chef IA.
    for (const s of sectionLabels.filter((x) => x.bar === Math.round(bar))) labels.unshift(s.label);
    if (labels.length) cue.label = [...new Set(labels)].join(' · ');
    const prev = timeline[timeline.length - 1];
    if (prev && sameCueState(prev, cue)) continue;
    timeline.push(cue);
  }

  const masterBpm = finiteOr(meta.masterBpm, finiteOr(base?.masterBpm, 0));
  const score: MashupArrangementScore = {
    version: '1.0',
    title: (meta.title ?? '').trim() || base?.title || 'Séquence de samples',
    timeline,
  };
  if (masterBpm > 0) score.masterBpm = round2(masterBpm);
  if (base?.deckA) score.deckA = { ...base.deckA };
  if (base?.deckB) score.deckB = { ...base.deckB };
  if (base?.eq) score.eq = { ...base.eq };
  if (base?.archetype) score.archetype = base.archetype;
  if (base?.creativeConcept) score.creativeConcept = base.creativeConcept;
  if (base?.fallbackReason) score.fallbackReason = base.fallbackReason;
  score.crossfader = Math.max(
    0,
    Math.min(1, finiteOr(meta.crossfader, finiteOr(base?.crossfader, 0.5)))
  );
  return score;
}

/**
 * ALC-432 — Reconstruit une séquence éditable à partir d'une partition existante : une voie
 * (`deck:stem`) donne un clip par plage où le registre SONNE, avec le gain et le filtre du repère.
 * Les plages muettes deviennent des TROUS (l'éditeur les montre comme tels) — c'est la lecture
 * exacte du format, qui ne sait pas exprimer « un clip muté » autrement que par un silence.
 *
 * La source est identitaire (`sourceStartBar = targetStartBar`) : une partition ne porte pas de
 * décalage de source par registre. C'est vrai de la compilation de l'éditeur, et c'est ce que le
 * moteur applique — inventer autre chose donnerait un éditeur qui ment sur ce qu'il joue.
 */
export function sampleClipsFromArrangementScore(
  score: MashupArrangementScore | null | undefined,
  options: { idPrefix?: string } = {}
): SampleClip[] {
  const prefix = options.idPrefix ?? 'clip';
  const tl = (score?.timeline ?? [])
    .filter((c) => c && Number.isFinite(c.bar) && c.bar >= 1)
    .slice()
    .sort((a, b) => a.bar - b.bar);
  const clips: SampleClip[] = [];
  for (const deck of ['A', 'B'] as const) {
    for (const stem of VALID_STEMS) {
      let open: SampleClip | null = null;
      const closeOpen = (atBar: number): void => {
        if (!open) return;
        open.durationBars = roundBar(Math.max(SAMPLE_CLIP_LIMITS.minSegmentBars, atBar - open.targetStartBar));
        clips.push(open);
        open = null;
      };
      for (const cue of tl) {
        const stems = (deck === 'A' ? cue.deckA : cue.deckB) ?? [];
        const present = stems.includes(stem);
        const gain = ((deck === 'A' ? cue.gainA : cue.gainB) ?? 0) as number;
        const filter = (deck === 'A' ? cue.filterA : cue.filterB) ?? null;
        const filterKey = filter && filter.type !== 'none' ? `${filter.type}:${filter.freqHz}` : '';
        const openKey: string = open?.filter ? `${open.filter.type}:${open.filter.freqHz}` : '';
        if (present && open && open.gain === gain && openKey === filterKey) continue;
        closeOpen(cue.bar);
        if (!present) continue;
        open = {
          id: `${prefix}-${deck}-${stem}-${clips.length + 1}`,
          deck,
          stem,
          label: `${deck} ${stem}`,
          sourceStartBar: cue.bar,
          durationBars: SAMPLE_CLIP_LIMITS.defaultBars,
          targetStartBar: cue.bar,
          muted: false,
          gain: round2(gain),
          ...(filterKey && filter && filter.type !== 'none'
            ? { filter: { type: filter.type as 'hpf' | 'lpf', freqHz: filter.freqHz } }
            : {}),
        };
      }
      // Fin de partition alors qu'un registre sonnait encore : la partition n'a pas de repère de
      // fin, donc la plage est close au DERNIER repère connu (approximation assumée et documentée
      // dans l'en-tête du composant) — une partition compilée par l'éditeur, elle, écrit toujours
      // son repère de coupure final, et la plage est alors exacte.
      if (open && tl.length) closeOpen(Math.max(tl[tl.length - 1].bar, (open as SampleClip).targetStartBar));
    }
  }
  return clips.map(normalizeSampleClip);
}

// ─────────────────────────────────────────────────────────────────────────────
// ALC-433 : DÉTECTION AUTOMATIQUE DES SEGMENTS DE PAROLE (`VocalSegment`).
//
// Un segment est une PHRASE CHANTÉE : un bloc soutenu de voix, borné dans le temps, repéré sur
// l'enveloppe du stem `vocals` puis quantifié sur la grille musicale pour être éditable à la mesure.
// Logique PURE (aucun nœud WebAudio, aucun accès au store) : le store publie le résultat, la vue le
// déplace et le mute — la détection elle-même n'est décidée qu'ici, donc testable sous `node --test`.
//
// Garde-fous ALIGNÉS sur `detectFirstVocalEntrySeconds` / `detectFirstVocalPhraseEndSeconds` :
// seuil d'attaque adaptatif au pic réel (`max(0.08, pic × 0.25)`), créneau soutenu d'au moins
// 3 bins pour ouvrir une phrase, et plancher anti-résidus : un micro-reste de séparation (Demucs)
// n'est jamais une phrase.
// ─────────────────────────────────────────────────────────────────────────────

export interface VocalSegment {
  id: string;
  deck: 'A' | 'B';
  /** Bornes dans la SOURCE du stem, en secondes (`endSeconds` exclu). */
  startSeconds: number;
  endSeconds: number;
  /** Mesures couvertes (quantifiées sur `bpm` / `beatsPerBar`), `0` quand aucun tempo n'est connu. */
  startBar: number;
  endBar: number;
  /** Crête mesurée de l'enveloppe DANS la phrase (jamais une valeur inventée). */
  peakRms: number;
  /** Segment coupé : il garde sa place, il n'ouvre plus la voix. */
  muted: boolean;
}

/** Bornes et défauts de la détection. Exportés : les tests assertent les BORNES, pas des littéraux. */
export const VOCAL_SEGMENT_DEFAULTS = {
  /** Seuil d'attaque plancher et part du pic réel (mêmes valeurs que l'entrée vocale ALC-196-1). */
  attackFloor: 0.08,
  attackPeakRatio: 0.25,
  /** Hystérésis de relâchement : sortir d'une phrase demande de descendre SOUS `attaque × ratio`. */
  releaseRatio: 0.6,
  /** Plancher anti-résidus : sous ce niveau, un bin ne compte jamais comme parole. */
  noiseFloor: 0.03,
  /** Bins consécutifs exigés pour OUVRIR une phrase (3) — un pic isolé n'en est pas une. */
  minRunBins: 3,
  /**
   * Bins consécutifs sous le relâchement pour FERMER une phrase (1). C'est le NIVEAU qui referme ;
   * la durée de silence, elle, se rattrape par `mergeGapSeconds` — sans quoi un seuil de fermeture
   * exprimé en bins rendrait la fusion temporelle inopérante (3 bins valent 0,7 s à 512 bins).
   */
  minReleaseBins: 1,
  /** Pauses plus courtes que ce délai fusionnent (0,45 s ≈ une respiration). */
  mergeGapSeconds: 0.45,
  /** Phrases plus courtes que ce délai sont rejetées (bribes, artefacts de séparation). */
  minDurationSeconds: 0.35,
  beatsPerBar: 4,
  /** Plafond de sécurité : jamais plus de segments que cela (garde la vue et le store bornés). */
  maxSegments: 400,
} as const;

export interface VocalSegmentOptions {
  /** Durée de la source en secondes — sans elle, aucune borne temporelle n'a de sens. */
  durationSeconds?: number;
  /** Tempo pour la quantification en mesures (absent ou ≤ 0 : `startBar` / `endBar` restent à 0). */
  bpm?: number;
  beatsPerBar?: number;
  /** Décalage de grille de la platine (`deck.gridOffsetMs`), en millisecondes. */
  gridOffsetMs?: number;
  attackThreshold?: number;
  releaseThreshold?: number;
  releaseRatio?: number;
  noiseFloor?: number;
  minRunBins?: number;
  /** Bins consécutifs sous le relâchement qui ferment une phrase (défaut : 1). */
  minReleaseBins?: number;
  mergeGapSeconds?: number;
  minDurationSeconds?: number;
  deck?: 'A' | 'B';
  idPrefix?: string;
}

/** Secondes par mesure pour un tempo donné (`0` quand le tempo est inconnu). */
export function vocalSegmentBarSeconds(bpm: number, beatsPerBar: number = VOCAL_SEGMENT_DEFAULTS.beatsPerBar): number {
  const tempo = finiteOr(bpm, 0);
  if (tempo <= 0) return 0;
  return (Math.max(1, Math.round(beatsPerBar)) * 60) / tempo;
}

/**
 * ALC-433 — Quantifie les bornes d'un segment sur la grille musicale. La mesure d'ouverture est
 * celle qui CONTIENT le début de la phrase, la mesure de fermeture celle qui contient sa fin
 * (arrondie au-dessus : une phrase qui mord sur la mesure suivante la compte). Sans tempo connu,
 * `startBar` et `endBar` valent `0` : aucun barème n'est inventé.
 */
export function quantizeVocalSegments(
  segments: VocalSegment[],
  opts: { bpm?: number; beatsPerBar?: number; gridOffsetMs?: number } = {}
): VocalSegment[] {
  const barSeconds = vocalSegmentBarSeconds(opts.bpm ?? 0, opts.beatsPerBar ?? VOCAL_SEGMENT_DEFAULTS.beatsPerBar);
  const offset = Math.max(0, finiteOr((opts.gridOffsetMs ?? 0) / 1000, 0));
  return segments.map((s) => {
    if (barSeconds <= 0) return { ...s, startBar: 0, endBar: 0 };
    const startBar = Math.max(1, Math.floor((s.startSeconds - offset) / barSeconds) + 1);
    const endBar = Math.max(startBar, Math.ceil((s.endSeconds - offset) / barSeconds));
    return { ...s, startBar, endBar };
  });
}

/** Segment qui couvre cet instant (bornes de fin EXCLUES), ou `null`. */
export function vocalSegmentAt(
  segments: readonly VocalSegment[] | null | undefined,
  seconds: number
): VocalSegment | null {
  if (!segments?.length || !Number.isFinite(seconds)) return null;
  return segments.find((s) => seconds >= s.startSeconds && seconds < s.endSeconds) ?? null;
}

/** Le segment couvrant cet instant est-il MUTÉ ? C'est la vérité unique lue par le moteur. */
export function vocalSegmentMutedAt(
  segments: readonly VocalSegment[] | null | undefined,
  seconds: number
): boolean {
  return vocalSegmentAt(segments, seconds)?.muted === true;
}

/**
 * ALC-433 — Détecte les phrases chantées d'une enveloppe d'amplitude (0..1, bins égaux sur la durée).
 *
 * Hystérésis : on OUVRE une phrase au-dessus du seuil d'attaque (soutenu `minRunBins` bins), on la
 * REFERME en descendant sous `attaque × releaseRatio` — un vibrato ou une respiration ne coupe donc
 * pas une phrase en deux. Les pauses plus courtes que `mergeGapSeconds` sont ensuite fusionnées, et
 * tout ce qui reste plus bref que `minDurationSeconds` est rejeté (résidus de séparation).
 * `peakRms` est mesuré sur les bins RÉELS de la phrase, jamais estimé.
 */
export function detectVocalSegments(
  envelope: ArrayLike<number> | null | undefined,
  opts: VocalSegmentOptions = {}
): VocalSegment[] {
  const bins = envelope ? envelope.length : 0;
  const duration = finiteOr(opts.durationSeconds, 0);
  if (bins < 3 || duration <= 0) return [];
  const deck: 'A' | 'B' = opts.deck === 'B' ? 'B' : 'A';
  const prefix = opts.idPrefix ?? 'V';

  let peak = 0;
  for (let i = 0; i < bins; i++) {
    const v = envelope![i];
    if (Number.isFinite(v) && v > peak) peak = v;
  }
  const noiseFloor = Math.max(0, finiteOr(opts.noiseFloor, VOCAL_SEGMENT_DEFAULTS.noiseFloor));
  const attack = Math.max(
    noiseFloor,
    finiteOr(opts.attackThreshold, Math.max(VOCAL_SEGMENT_DEFAULTS.attackFloor, peak * VOCAL_SEGMENT_DEFAULTS.attackPeakRatio))
  );
  const release = finiteOr(
    opts.releaseThreshold,
    attack * Math.max(0.1, Math.min(0.95, finiteOr(opts.releaseRatio, VOCAL_SEGMENT_DEFAULTS.releaseRatio)))
  );
  const minRun = Math.max(1, Math.round(finiteOr(opts.minRunBins, VOCAL_SEGMENT_DEFAULTS.minRunBins)));
  const minRelease = Math.max(1, Math.round(finiteOr(opts.minReleaseBins, VOCAL_SEGMENT_DEFAULTS.minReleaseBins)));
  const mergeGap = Math.max(0, finiteOr(opts.mergeGapSeconds, VOCAL_SEGMENT_DEFAULTS.mergeGapSeconds));
  const minDuration = Math.max(0, finiteOr(opts.minDurationSeconds, VOCAL_SEGMENT_DEFAULTS.minDurationSeconds));

  // 1. Balayage à hystérésis sur les bins : bornes en indices.
  interface Span { from: number; to: number }
  const spans: Span[] = [];
  let open = false;
  let run = 0;
  let pause = 0;
  let start = 0;
  for (let i = 0; i < bins; i++) {
    const raw = envelope![i];
    const v = Number.isFinite(raw) ? raw : 0;
    if (!open) {
      // Ouverture : créneau SOUTENU au-dessus de l'attaque — un pic isolé ne suffit pas.
      if (v >= attack) {
        run += 1;
        if (run >= minRun) {
          start = i - (minRun - 1);
          open = true;
          pause = 0;
        }
      } else {
        run = 0;
      }
      continue;
    }
    if (v <= release) {
      pause += 1;
      if (pause >= minRelease) {
        spans.push({ from: start, to: i - pause });
        open = false;
        run = 1; // le bin courant peut déjà amorcer la phrase suivante
      }
    } else {
      pause = 0;
    }
  }
  if (open) spans.push({ from: start, to: bins - 1 });

  // 2. Bornes en secondes (fin EXCLUE), fusion des pauses courtes, rejet des bribes.
  const secondsPerBin = duration / bins;
  const raw = spans.map((s) => ({
    startSeconds: round3(Math.max(0, s.from * secondsPerBin)),
    endSeconds: round3(Math.min(duration, (s.to + 1) * secondsPerBin)),
    peakRms: 0,
  }));
  const merged: { startSeconds: number; endSeconds: number; peakRms: number }[] = [];
  for (const seg of raw) {
    const last = merged[merged.length - 1];
    if (last && seg.startSeconds - last.endSeconds < mergeGap) {
      last.endSeconds = Math.max(last.endSeconds, seg.endSeconds);
      continue;
    }
    merged.push({ ...seg });
  }
  const kept = merged.filter((s) => s.endSeconds - s.startSeconds >= minDuration);

  // 3. Crête réelle mesurée à l'intérieur de chaque phrase conservée.
  const segments: VocalSegment[] = kept.slice(0, VOCAL_SEGMENT_DEFAULTS.maxSegments).map((s, index) => {
    const from = Math.max(0, Math.floor((s.startSeconds / duration) * bins));
    const to = Math.min(bins - 1, Math.max(from, Math.ceil((s.endSeconds / duration) * bins) - 1));
    let segPeak = 0;
    for (let i = from; i <= to; i++) {
      const v = envelope![i];
      if (Number.isFinite(v) && v > segPeak) segPeak = v;
    }
    return {
      id: `${prefix}${index + 1}`,
      deck,
      startSeconds: s.startSeconds,
      endSeconds: s.endSeconds,
      startBar: 0,
      endBar: 0,
      peakRms: round3(segPeak),
      muted: false,
    };
  });
  return quantizeVocalSegments(segments, {
    bpm: opts.bpm ?? 0,
    beatsPerBar: opts.beatsPerBar ?? VOCAL_SEGMENT_DEFAULTS.beatsPerBar,
    gridOffsetMs: opts.gridOffsetMs ?? 0,
  });
}

/**
 * ALC-433 — Bascule le mute d'un segment. Rend une NOUVELLE liste : la liste d'entrée n'est jamais
 * modifiée sur place, et un identifiant inconnu ne change rien (aucun segment fabriqué).
 */
export function toggleVocalSegmentMute(segments: VocalSegment[], segmentId: string): VocalSegment[] {
  return (segments ?? []).map((s) => (s.id === segmentId ? { ...s, muted: !s.muted } : { ...s }));
}

/**
 * ALC-433 — Déplace une phrase à `targetStartSeconds` en conservant sa durée, bornée à `[0, ∞[`.
 * Aucune valeur non finie ne peut sortir d'ici (temps d'entrée `NaN` → segment inchangé), la durée
 * reste STRICTEMENT la même, et l'aimant optionnel (`snapSeconds`, par exemple la durée d'une
 * mesure) arrondit le DÉBUT au repère le plus proche — jamais sous zéro.
 */
export function moveVocalSegment(
  segments: VocalSegment[],
  segmentId: string,
  targetStartSeconds: number,
  snapSeconds?: number
): VocalSegment[] {
  const list = segments ?? [];
  const target = Number.isFinite(targetStartSeconds) ? Math.max(0, targetStartSeconds) : null;
  const snap = Number.isFinite(snapSeconds as number) && (snapSeconds as number) > 0 ? (snapSeconds as number) : 0;
  return list.map((s) => {
    if (s.id !== segmentId) return { ...s };
    if (target === null) return { ...s };
    const start = round3(Math.max(0, snap > 0 ? Math.round(target / snap) * snap : target));
    const duration = Math.max(0, s.endSeconds - s.startSeconds);
    return { ...s, startSeconds: start, endSeconds: round3(start + duration) };
  });
}

/**
 * ALC-505 — LA PRIORITÉ MANUELLE SUR LES AUTOMATES.
 *
 * Les automates de sections (`applySection`) écrivaient `stemMutes[stem] = !bed.includes(stem)`
 * en dur : un registre coupé À LA MAIN par le DJ était donc rouvert au changement de section, sans
 * qu'il ait rien demandé. Ici la règle est explicite et testable :
 *   · un registre coupé manuellement RESTE coupé, quelle que soit la section ;
 *   · les autres suivent la section, comme avant.
 * Un `manuels[stem] === false` (rouvert à la main) ne force rien : la section reprend la main —
 * seul le MUTE manuel est un veto, car c'est le seul geste qui protège ce qu'on écoute.
 */
export function appliquerBedSection<T extends Record<string, boolean>>(
  actuel: T,
  bed: readonly string[],
  manuels: Partial<Record<string, boolean>> = {},
): T {
  const out: Record<string, boolean> = { ...actuel };
  for (const stem of ['drums', 'bass', 'other', 'vocals'] as const) {
    if (manuels[stem] === true) { out[stem] = true; continue; }
    out[stem] = !bed.includes(stem);
  }
  return out as T;
}

/**
 * ALC-511 — POURQUOI UN REGISTRE EST MUET.
 *
 * Un stem coupé l'était sans que rien ne dise POURQUOI : solo en cours, veto manuel du DJ, phrase
 * vocale coupée, ou automate (section, preset, arrangement). Le DJ devait deviner — et deviner faux
 * mène à « rouvrir » un registre qu'un veto protège.
 *
 * Priorité (la plus autoritaire d'abord) : SOLO, puis MANUEL, puis PHRASE, puis AUTOMATE.
 * Pendant un solo, ALC-510 marque bien les trois autres comme vetos manuels — c'est pourquoi le solo
 * doit passer AVANT le manuel, sinon la cause affichée serait fausse.
 */
export type RaisonMute = 'aucune' | 'solo' | 'manuel' | 'phrase' | 'automate';

export function raisonMuteStem(e: {
  mute: boolean;
  soloArme?: boolean;
  manuel?: boolean;
  phraseCoupee?: boolean;
}): RaisonMute {
  if (!e.mute) return 'aucune';
  if (e.soloArme) return 'solo';
  if (e.manuel) return 'manuel';
  if (e.phraseCoupee) return 'phrase';
  return 'automate';
}

/** Code compact affiché devant le pourcentage (jamais une couleur seule : le texte porte le sens). */
export const RAISON_MUTE_CODE: Record<RaisonMute, string> = {
  aucune: '',
  solo: 'S·',
  manuel: 'M·',
  phrase: 'P·',
  automate: 'A·',
};

export const RAISON_MUTE_TEXTE: Record<RaisonMute, string> = {
  aucune: 'audible',
  solo: 'refermé par le SOLO en cours',
  manuel: 'veto manuel du DJ',
  phrase: 'phrase vocale coupée',
  automate: 'refermé par un automate (section, preset ou arrangement)',
};
