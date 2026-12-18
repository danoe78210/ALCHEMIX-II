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
  return Math.abs(r - 1) <= 0.08 || Math.abs(r - 2) <= 0.08 || Math.abs(r - 0.5) <= 0.08;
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
export function resolveStemsTelemetryBpm(
  telemetryBpm: number | null | undefined,
  knownBpm: number | null | undefined
): { bpm: number | null; recompute: boolean } {
  const ref = typeof knownBpm === 'number' && Number.isFinite(knownBpm) && knownBpm > 0 ? knownBpm : 0;
  if (telemetryBpm == null || !Number.isFinite(telemetryBpm) || telemetryBpm <= 0) {
    return { bpm: null, recompute: false };
  }
  if (!isStemsTelemetryBpmAcceptable(telemetryBpm, ref)) {
    return { bpm: null, recompute: ref > 0 }; // cache biaisé → recalcul (jamais appliqué)
  }
  return { bpm: Number(telemetryBpm.toFixed(1)), recompute: false };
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
    role?: 'ost-instrumental' | 'instrumental' | 'vocal' | 'rhythm' | 'theme';
    startBar?: number;
  };
  deckB?: {
    role?: 'ost-instrumental' | 'instrumental' | 'vocal' | 'rhythm' | 'theme';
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

  const VALID_ROLES = ['ost-instrumental', 'instrumental', 'vocal', 'rhythm', 'theme'];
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
}

/** Filtre visuel → objet de repère (fréquences par défaut du projet, `none` = bypass neutre). */
export function arrangementCueFilter(
  type: CueFilterType
): { type: 'none' | 'hpf' | 'lpf'; freqHz: number; rampBeats: number } {
  if (type === 'hpf') return { type: 'hpf', freqHz: ARRANGEMENT_EDITOR_HPF_HZ, rampBeats: 4 };
  if (type === 'lpf') return { type: 'lpf', freqHz: ARRANGEMENT_EDITOR_LPF_HZ, rampBeats: 4 };
  return { type: 'none', freqHz: 1000, rampBeats: 4 };
}

/** Repères de partition → blocs d'édition (filtre `none` quand le repère n'en porte pas). */
export function arrangementBlocksFromTimeline(timeline: ArrangementTimelineCue[]): ArrangementEditorBlock[] {
  return timeline.map((c) => ({
    bar: c.bar,
    label: c.label ?? '',
    deckA: [...c.deckA],
    deckB: [...c.deckB],
    filterA: c.filterA?.type ?? 'none',
    filterB: c.filterB?.type ?? 'none',
  }));
}

/** Blocs d'édition → repères de partition, triés par mesure croissante (jamais de mesure < 1). */
export function arrangementTimelineFromBlocks(blocks: ArrangementEditorBlock[]): ArrangementTimelineCue[] {
  return blocks
    .map((b) => ({
      bar: Math.max(1, Math.floor(Number.isFinite(b.bar) ? b.bar : 1)),
      deckA: [...b.deckA],
      deckB: [...b.deckB],
      crossfader: 0.5,
      filterA: arrangementCueFilter(b.filterA),
      filterB: arrangementCueFilter(b.filterB),
      label: b.label.trim() || `M${Math.max(1, Math.floor(Number.isFinite(b.bar) ? b.bar : 1))}`,
    }))
    .sort((x, y) => x.bar - y.bar);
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
  masterBpm: number
): ArrangementPreviewSummary {
  const spans = arrangementBlockSpans(blocks);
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
  meta: ArrangementPresetMeta & { masterBpm?: number; title?: string }
): MashupArrangementScore {
  const timeline = arrangementTimelineFromBlocks(blocks);
  const bpm = typeof meta.masterBpm === 'number' && Number.isFinite(meta.masterBpm) && meta.masterBpm > 0
    ? meta.masterBpm
    : typeof meta.bpmA === 'number' && Number.isFinite(meta.bpmA) && meta.bpmA > 0 ? meta.bpmA : 120;
  const firstBVocals = timeline.find((c) => c.deckB.includes('vocals'));
  return {
    version: '1.0',
    title: (meta.title ?? '').trim() || `Partition éditée — ${(meta.titleA || 'Platine A').trim()} × ${(meta.titleB || 'Platine B').trim()}`,
    masterBpm: Math.round(bpm * 10) / 10,
    crossfader: 0.5,
    deckA: { role: 'rhythm', startBar: timeline[0]?.bar ?? 1 },
    deckB: { role: 'vocal', startBar: 1, entryBar: firstBVocals?.bar ?? 1, sourceStartBar: 1 },
    eq: { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 115, B: 115 } },
    timeline,
  };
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

