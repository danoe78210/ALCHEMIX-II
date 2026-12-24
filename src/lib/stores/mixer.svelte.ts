import { mimeFromPath, Player, STEM_TRANSITION_RAMP_MS, type StemName, STEM_NAMES, GLUE_REVERB_DEFAULT_WET } from '$lib/audio/player';
import { computeEffectiveBpm } from '$lib/utils/tempo'; // ALC-444 : loi pure de tempo (testable hors bundler)
// ALC-444 : la loi reste exposée par le store pour ses appelants historiques (DeckA/DeckB/Télémétrie).
export { computeEffectiveBpm };
import { Channel } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  guideTransition,
  CENTER_MODULES,
  nextCenterModule as nextCenterModuleId,
  prevCenterModule as prevCenterModuleId,
  setCenterModule as setCenterModuleId,
  moduleStepDelta as computeModuleStepDelta,
  type CenterView,
  type CenterModuleId,
} from '$lib/utils/viewNav';
export { CENTER_MODULES };
import {
  alignArrangementLaunch,
  alignPhaseOnDownbeat,
  entryCatchUpPosition, // ALC-352 : rattrapage de phase de l'entrée différée de B
  deckFileBarSeconds, // ALC-425 : secondes de fichier par mesure, propres à chaque platine
  deckSourceAnchorForBar, // ALC-425 : ancre de la mesure 1 dans le fichier, mêmes unités que la conversion
  firstBeatSecOf,
  nudgePhaseSeconds,
  scoreBarAtPosition, // ALC-343 : mesure courante lue sur l'AXE DE LA PARTITION
  scorePositionBar, // ALC-360 : position fractionnaire de la tête (affichage seul)
} from '$lib/utils/arrangementPhase'; // ALC-303/318 : calage de phase réel sur le downbeat
import { taskProgressStore } from '$lib/stores/taskProgress.svelte'; // ALC-304 : tâche longue du pré-roulage ▶ EXÉCUTER
import { computeBoundedTempoRatio, computeNormalizedTempoRatio, octaveCoherence } from '$lib/utils/tempo'; // ALC-212/313/325 : ratio octave centralisé, borné et cohérence affichée
import {
  ARRANGEMENT_LAUNCH_CANCELLED,
  arrangementEngineMissingMessage,
  arrangementLaunchErrorMessage,
  arrangementLaunchFailure,
  arrangementLaunchPrecheck,
  arrangementLaunchSettled,
  arrangementStemsMissingMessage,
  arrangementDeckReady, // ALC-333 : disponibilité d'une platine selon ce qu'elle porte (VOIX seule admise)
  sanitizeArrangementPosition,
  arrangementRewindBar, // ALC-342 : mesure de retour « ARRÊT M1 »
  arrangementFirstSectionLabel, // ALC-343 : section active remise sur la 1re de la timeline
  arrangementIsAtStart, // ALC-342 : la tête est-elle encore sur le départ de la partition
  withTimeout,
} from '$lib/utils/arrangementLaunch'; // ALC-313/315/316 : pré-conditions, remontées d'erreur, garde-fou de temps et assainissement des offsets
// ALC-348 : verdict d'import d'une partition collée/éditée — loi pure, partagée avec la modale.
import { resolveArrangementImport } from '$lib/utils/arrangementImport';
import { resoudreCacheStems } from '$lib/utils/stemsCache'; // ALC-502 : repli de cache en loi pure
import { duckEnvelopeValue, duckStateText } from '$lib/utils/arrangementDuck'; // ALC-363 : ducking d'une voix audible
import { deckGateOpen, arrangementBlockStems, arrangementAnchorSec } from '$lib/utils/deckGate'; // ALC-370 : coupe-circuit absolu
import { vocalRouteDefect, vocalRouteTraceLine, type VocalRouteActual } from '$lib/utils/vocalRoute'; // ALC-421 : diagnostic & réparation du routage vocal
import { projectCueStemsForVocalOnly, barToSourceSeconds, secPerBarMaster } from '$lib/utils/rollWaveform'; // ALC-373 : projection vocal-only + loi bar→sourceSec
import { normalizePlaybackRate } from '$lib/utils/tempo'; // ALC-373 : ratio réellement appliqué au média
import {
  arrangementTraceLine,
  arrangementTraceLog,
  pushArrangementTrace,
} from '$lib/utils/arrangementTrace'; // ALC-317 : traçage du clic ▶ Écouter la partition (console + anneau visible)
import {
  defaultFxRackState,
  fxRecordingFileName,
  clampLivePadIndex,
  type FxRackState,
  type FxDeckTarget,
  type FxStemTarget,
} from '$lib/audio/fxRack'; // ALC-213 : Rack FX
import { audioIpc, libraryIpc, type StemPaths, type TrackData, type KeySeg, type TrackSegment, type LibraryTrack, type LibraryTrackTagPayload } from '$lib/ipc/client';
import { isSameTrack, scoreMatch } from '$lib/utils/mashupMatcher'; // ALC-232 : synchro platines A/B
import { webRadarIpc, type WebRadarCandidate, type WishlistTrack } from '$lib/ipc/client'; // ALC-277 : RADAR WEB
import { searchMusicBrainz, fetchCoverArtArchive, fetchAcousticBrainzKey } from '$lib/ipc/meta';
import { resolveHybridCamelotKey } from '$lib/audio/hybridKey';
import { camelotLabelFromKey, parseCamelot, relationFrom } from '$lib/audio/harmony';
import { effectiveBpmDelta } from '$lib/utils/tempo'; // ALC-222 : Δ BPM effectifs normalisés octave
import { stableTempoDisplay } from '$lib/utils/tempoDisplay'; // ALC-426 : verrou d'affichage du BPM de Deck B
import { swapDeckState } from '$lib/utils/deckSwap'; // ALC-225 : échange A <-> B
import { METER_REST_DB } from '$lib/utils/meterLevels'; // ALC-326 : repos du galvanomètre = butée GAUCHE de l'échelle
import { encodeWav16Stereo, mashupWavFilename } from '$lib/utils/wavEncoder'; // ALC-226 : REC mashup WAV
import {
  computeOracleAdvice,
  oracleAdviceSummary,
  captureOracleSnapshot,
  type OracleSnapshot,
} from '$lib/audio/oracleAdvice'; // ALC-221 : APPLIQUER LES CONSEILS
import { findNextStanzaStartAfter, findFirstVocalStanzaStart, extractVocalStanzas,
  vocalEntryRealignTargetSeconds, VOCAL_ENTRY_REALIGN, // ALC-414 : calage de B sur un vrai début de phrase
  type MashupClashSeverity,
  arrangementBarSeconds, // ALC-361 : durée de mesure de l'horloge d'affichage du rouleau
  type ArrangementTimelineCue, // ALC-364 : objet du repère courant (dosage des platines)

  appliquerBedSection, // ALC-505 : priorité manuelle sur les automates de sections
  raisonMuteStem, // ALC-511 : pourquoi un registre est muet (affichage live)
  RAISON_MUTE_CODE,
  RAISON_MUTE_TEXTE,
  type RaisonMute,
} from '$lib/audio/stemMix'; // ALC-227 : strophes · ALC-329 : strophes en mesures pour le plan d'alternance
// ALC-415 : « la platine produit-elle réellement du son ? » — loi PURE du halo lumineux des platines.
import { isDeckAudiblyPlaying, type DeckAudibilityInput } from '$lib/utils/deckAudibility';
// ALC-428 : clôture de partition — loi pure de fin + durée de fondu partagée (son, affichage, tests).
import { ARRANGEMENT_END_GRACE_BARS, ARRANGEMENT_FADE_OUT_SEC, arrangementHasReachedEnd } from '$lib/utils/arrangementLaunch';
// ALC-415 : MODE STUDIO — loi PURE de sélection de la qualité de séparation + mémoire du choix.
import {
  isStemQualityMode,
  readStoredStemQualityMode,
  resolveStemQualityMode,
  stemQualityNeedsModel as stemQualityNeedsModelLaw,
  stemsModelVersionIsStudio,
  storeStemQualityMode,
  STEM_QUALITY_AFTER_DOWNLOAD,
  type StemQualityMode,
} from '$lib/utils/stemQuality';
// ALC-332 : détection PURE du tag « (vocal only) » — court-circuite la séparation et n'affiche que VOIX.
import { detectVocalOnlyTag, shouldSkipStemSeparation } from '$lib/utils/trackTags';
import {
  clampStemVolume,
  computeVocalMatchProfile, // ALC-408 : profil Auto-Match Vocal (pur, testable sous node --test)
  type VocalMatchProfile, // ALC-408 : profil appliqué à la platine vocale
  applyStemPreset,
  freshStemMutes,
  planDeckAVocalOverDeckAInst,
  effectiveVocalMute,
  isDeckAVocalSoloActive,
  type ManualVocalLock,
  unitStemGains,
  resolveCrossDeckMashup,
  resolveCrossoverStems,
  resolveMashupSpecialty,
  computeOstMedleyPlan,
  VOCAL_DEHARSH,
  type OstMedleyPlan,
  resolveStemHit,
  isComplementaryMashup,
  resolveAutoMixTarget,
  detectFirstVocalEntrySeconds,
  detectActiveVocalZoneAt,
  // ALC-433 : segments de parole (détection, mute et déplacement par phrase).
  detectVocalSegments,
  toggleVocalSegmentMute,
  moveVocalSegment,
  quantizeVocalSegments,
  vocalSegmentAt,
  vocalSegmentMutedAt,
  vocalSegmentBarSeconds,
  VOCAL_SEGMENT_DEFAULTS,
  type VocalSegment,
  computeAutoVocalPlan,
  computeOstVocalMashupPlan,
  computeOstVocalEnergyRatio,
  genreHintsOstCinema,
  shouldSuggestOstCinema,
  resolveMashupRoles,
  vocalTriggerDue,
  buildArrangementChapters, // ALC-320 : chapitres musicaux lisibles (Intro / Entrée Voix / Refrain / Respiration / Final)
  OST_INTRO_MAX_MEASURES_ROCK, // ALC-325 : plafond d'intro instrumentale du profil OST × Rock
  computeContextualDuckWindows, // ALC-321 : fenêtres modulantes / denses où `other` est adouci
  contextualDuckWindowAt, // ALC-321 : fenêtre critique active à l'instant t
  contextualOtherGain, // ALC-321 : gain de `other` (jamais 0) selon fenêtre + voix active
  modifiedStemGain, // ALC-322 : loi générale (facteur d'adoucissement + ouverture ponctuelle)
  mashupClashVerdict,
  clashOtherFactor, // ALC-326 : allègement renforcé (voix active / montée finale) // ALC-324 : écart harmonique/tempo (allègement de `other`)
  combineOtherFactors, // ALC-324 : le plus fort allègement gagne, jamais la somme
  computeRespirationComplements, // ALC-322 : élément complémentaire de la platine vocale
  respirationComplementAt, // ALC-322 : complément actif à l'instant t
  reverbWetForTrack, // ALC-322 : dosage adaptatif de la réverbération partagée
  RESPIRATION_COMPLEMENT_HIGH_PASS_HZ, // ALC-322-2 : passe-haut du complément pendant la respiration
  RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, // ALC-322-2 : passe-haut de complément au repos
  RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ, // ALC-322-2 : borne haute du passe-haut de complément
  sequenceTeardownReset, // ALC-323 : état canonique de fin de séquence
  GLUE_REVERB_MIN_WET, // ALC-322 : plancher du dosage `wet`
  type StemGainModifier, // ALC-322 : modification de gain portée par l'orchestration
  CONTEXTUAL_DUCK_RAMP_MS, // ALC-321 : rampe douce 120 ms du ducking contextuel
  vocalPocketDepthDb, // ALC-321 : profondeur du Vocal Pocket (réduite si `other` est déjà adouci)
  computeContinuousOstMashupPlan,
  type PhraseSlice,
  type PhraseSyncedBreathingWindow,
  recommendMashupRecipe,
  type ArrangementChapter, // ALC-320 : chapitre lisible du plan OST × vocal
  type ContextualDuckWindow, // ALC-321 : fenêtre de ducking contextuel (modulation / densité)
  type RespirationComplement, // ALC-322 : complément joué pendant une respiration
  type MashupStemsMeta,
  type StemMixPreset,
  resolveStemsTelemetryBpm, // ALC-319 : décision pure du BPM de télémétrie stems (octaves binaires vs ~1,25/~0,80)
  arrangementStemMutes,
  resolveArrangementStateAtBar,
  type MashupArrangementScore,
  type ArrangementStemName,
  type ArrangementResolvedState,
  isHipHopGenreHint, // ALC-282 : socle Hip-Hop/Boom-Bap (genre-flip)
  isElectroHouseGenreHint, // ALC-283 : socle Electro-House / Nu-Disco (funk80s-electro-house)
  computeGenreFlipPlan, // ALC-282 : plan pur Genre-Flip Rock/Pop × Hip-Hop
  GENRE_FLIP_RULE, // ALC-282 : constantes (bars 9 / 47 / 55, Vocal Pocket 115 Hz + 2 kHz Q 1.2)
  type GenreFlipPlan, // ALC-282
  computeVocalCameoPlan, // ALC-393 : plan pur Genre-Flip mid-tempo × Pont caméo vocal
  evaluateVocalCameoCompatibility, // ALC-393 : compatibilité clé (0 pas / relative) + tempo ≤ 4 %
  VOCAL_CAMEO_RULE, // ALC-393 : constantes (100–115 BPM, HP 115 Hz, ducking 1 850 Hz Q 1.2, jalons M9/M57/M65/M81/M97)
  type VocalCameoPlan, // ALC-393
  computeAmbientDropPlan, // ALC-394 : plan pur Ambient-to-Drop & breaks instrumentaux sombres
  evaluateAmbientDropCompatibility, // ALC-394 : harmonie mineure stricte + tempo 98–108 BPM ≤ 4 %
  AMBIENT_DROP_RULE, // ALC-394 : constantes (prologue LPF 1 200 Hz, HPF 120 Hz, creux 2 100 Hz Q 1,3, outro 16 mes)
  type AmbientDropPlan, // ALC-394
  computeJazzfunkBrassPlan, // ALC-395 : plan pur Jazz-Funk cuivré × Pop-Rock 80s
  evaluateJazzfunkBrassCompatibility, // ALC-395 : harmonie majeure stricte + tempo 100–108 BPM ≤ 4 %
  JAZZFUNK_BRASS_RULE, // ALC-395 : constantes (HPF 120 Hz, creux 2 200 Hz Q 1,3, intro 8, cycles 16, interludes 8, climax 24, outro 16)
  type JazzfunkBrassPlan, // ALC-395
  computePostpunkMotorikPlan, // ALC-396 : plan pur Post-Punk motorik × voix House / Pop mélancolique
  evaluatePostpunkMotorikCompatibility, // ALC-396 : mineur strict + 126–134 BPM, écart ≤ 5 %
  POSTPUNK_MOTORIK_RULE, // ALC-396 : constantes (HPF 120 Hz, creux 2 000 Hz Q 1,2, prologue 8, cycles 24/24/32, outro 8+8)
  type PostpunkMotorikPlan, // ALC-396
  computeCinematicBalladPlan, // ALC-397 : plan pur Ballade cinématique × hymne Electro-Rock
  evaluateCinematicBalladCompatibility, // ALC-397 : mineur strict + 102–114 BPM, écart ≤ 4 %
  CINEMATIC_BALLAD_RULE, // ALC-397 : constantes (HPF 115 Hz, creux 1 950 Hz Q 1,2, prologue 8, couplet nu 12, drop 12, épilogue 8)
  type CinematicBalladPlan, // ALC-397
  computeBigroomTrancePlan, // ALC-398 : plan pur Big Room × Trance breakdown theme-swap (instrumental)
  evaluateBigroomTranceCompatibility, // ALC-398 : mineur strict, 0 ou ±1 quinte, 124–132 BPM ≤ 7 %
  BIGROOM_TRANCE_RULE, // ALC-398 : constantes (thème HPF 140 Hz, creux 1 800 Hz Q 1,2, intro 16, breakdown 16, drop 16, outro 16)
  type BigroomTrancePlan, // ALC-398
  computeDuetAlternatingPlan, // ALC-399 : plan pur Duo vocal alterné synth-pop cinématique
  evaluateDuetAlternatingCompatibility, // ALC-399 : mineur strict + 100–110 BPM, écart ≤ 4 %, deux voix fortes
  DUET_ALTERNATING_RULE, // ALC-399 : constantes (HPF 120 Hz sur les deux voix, creux 2 000 Hz Q 1,2, format 72 mes)
  type DuetAlternatingPlan, // ALC-399
  computeDeepLayeringPlan, // ALC-400 : plan pur Deep House hypnotique × vocalises éthérées
  evaluateDeepLayeringCompatibility, // ALC-400 : mineur strict, 0 ou ±1 quinte, 116–124 BPM ≤ 4 %
  DEEP_LAYERING_RULE, // ALC-400 : constantes (HPF 130 Hz, creux −2,5 dB @ 2 200 Hz Q 1,1, 96 mes)
  type DeepLayeringPlan, // ALC-400
  computeSophistipopRadioPlan, // ALC-401 : plan pur Sophisti-pop × Synth-pop dance radio groove
  evaluateSophistipopRadioCompatibility, // ALC-401 : même clé ou relatif majeur/mineur, 114–120 BPM ≤ 4 %
  SOPHISTIPOP_RADIO_RULE, // ALC-401 : constantes (HPF 115 Hz, creux −3,0 dB @ 2 050 Hz Q 1,2, format 104 mes)
  type SophistipopRadioPlan, // ALC-401
  computeBreakbeatFunkPlan, // ALC-402 : plan pur Breakbeat / Trip-Hop × voix Funk-Soul
  evaluateBreakbeatFunkCompatibility, // ALC-402 : mineur strict, 92–102 BPM, écart ≤ 4 %
  BREAKBEAT_FUNK_RULE, // ALC-402 : constantes (HPF 115 Hz, creux 1 900 Hz Q 1,2, micro-breaks 4 mes, format 96 mes)
  type BreakbeatFunkPlan, // ALC-402
  computeSoftrockHandoverPlan, // ALC-403 : plan pur Soft-Rock 80s wall-of-sound × passation finale
  evaluateSoftrockHandoverCompatibility, // ALC-403 : socle majeur, 102–112 BPM, écart ≤ 4 %
  SOFTROCK_HANDOVER_RULE, // ALC-403 : constantes (HPF 115 Hz, creux 2 000 Hz Q 1,2, hook 8 mes, sas 8 mes, finale 32 mes)
  type SoftrockHandoverPlan, // ALC-403
  computeFunkpopHiphopPlan, // ALC-404 : plan pur Funk-Pop 80s × Rap 90s (appel-réponse)
  evaluateFunkpopHiphopCompatibility, // ALC-404 : harmonie ≤ ±1 pas, 112–120 BPM, écart ≤ 7 %
  FUNKPOP_HIPHOP_RULE, // ALC-404 : constantes (HPF 115 Hz, creux 1 950 Hz Q 1,2, dance break 8 mes)
  type FunkpopHiphopPlan, // ALC-404
  resolveVocalFallback, // ALC-328 : politique de repli de la voix secondaire (respiration vs chant titulaire)
  vocalFallbackStemPlan, // ALC-328 : mutes de stems induits par le plan de repli
  type VocalFallbackMode, // ALC-328
  CALL_RESPONSE, // ALC-329 : rampes et bornes de l'alternance appel-réponse
  planVocalCallResponse, // ALC-329 : plan pur de l'alternance (tours + respirations + échanges)
  callResponseHandover, // ALC-329 : loi d'un échange (rampes, mute différé, geste DJ prioritaire)
  alignCallResponseToMarkers, // ALC-330 : cale les bornes du plan sur les repères du Rouleau
  callResponseFollowsRows, // ALC-330 : contrôle pur que chaque échange tombe sur un repère
  callResponseStep, // ALC-330 : pas d'exécution à une mesure (ce que l'automate doit faire maintenant)
  nextCallResponseEvent, // ALC-330 : prochain repère d'alternance
  canArmCallResponse, // ALC-331/335 : l'alternance peut-elle s'armer toute seule (séquence lancée, deux voix exploitables)
  callResponseFinalHold, // ALC-335 : dernière mesures de la séquence — le tour en cours est tenu
  buildSequenceVocalDoublePlan, // ALC-337 : plan pur des refrains/séquences répétées A → B
  sequenceVocalDoubleAt, // ALC-337 : voix assignée à la mesure courante
  sequenceVocalDoubleGains, // ALC-337 : loi pure du fondu croisé exclusif A/B
  SEQUENCE_SOFT_RAMP_MS, // ALC-331 : rampe minimale en lecture (90 ms)
  type RepeatedSequenceOccurrence, // ALC-337
  type SequenceVocalDoubleMode, // ALC-337 : cycle / hold-second
  type SequenceVocalDoublePlan, // ALC-337
  effectiveStemRampMs, // ALC-335 : jamais de bascule de stems sèche PENDANT la lecture
  secondaryInstrumentalPolicy, // ALC-331 : coupe/creuse l'instrumental de la platine SECONDAIRE en conflit
  vocalClarityGuard, // ALC-331 : garde-fou de clarté du lissage vocal (non assourdissant)
  vocalPolishSpec, // ALC-331 : spec de lissage (contrôle de clarté au lancement)
  type CallResponsePlan, // ALC-329
  type CallResponseStep, // ALC-330
  type RelaySpeaker, // ALC-329
  evaluateVocalEchoOpportunity, // ALC-336 : décision pure d'écho vocal A → B
  vocalEchoSlotAt, // ALC-336 : créneau d'écho actif à l'instant t (anti-collision B / DJ roi)
  VOCAL_ECHO_RAMP_MS, // ALC-336 : rampe douce d'ouverture (80 ms)
  VOCAL_ECHO_CLOSE_RAMP_MS, // ALC-336 : rampe douce de fermeture réactive (65 ms)
  type VocalEchoPlan, // ALC-336
} from '$lib/audio/stemMix';

export type DeckId = 'A' | 'B';
export type DeckTheme = 'emerald' | 'blue';
export type TransportMode = 'playing' | 'paused' | 'stopped';
/** ALC-290 : tri actif de la Librairie — `'recent'` = RÉCENTS (`addedAt` décroissant puis `id`). */
export type LibSortKey = 'affinity' | 'title' | 'key' | 'tempo' | 'recent';
export type MashupLaunchMode = 'idle' | 'simultaneous' | 'auto-vocal-wait' | 'manual-vocal-wait' | 'playing';
export interface MashupLaunchState {
  mode: MashupLaunchMode;
  instDeck: DeckId;
  vocalDeck: DeckId;
  targetEntrySeconds: number | null;
  /** ALC-203 : position de pré-cue du vocal B (début de sa propre voix) — pour le retour visuel Beatgrid. */
  vocalStartSeconds: number | null;
}

export interface DeckState {
  id: DeckId;
  theme: DeckTheme;
  channelTitle: string;
  /** ALC-364 : MOT DEVISE du canal (« TAPE A • CANAL VERT ÉMERAUDE ») — décoratif, il vit désormais en
   *  infobulle du titre : un seul titre s'affiche, la poésie reste accessible. */
  channelSub: string;
  perimeterLabel: string;
  sideLetter: 'A' | 'B';
  opusLabel: string;
  trackTitle: string;
  artist: string;
  /** ALC-157 : album extrait des tags (vide si absent). */
  album: string;
  genre: string;
  year: string;
  coverUrl: string;
  coverAlt: string;
  serialCode: string;
  camelotKey: string;
  camelotLabel: string;
  keyConfidence: number;
  keySource: string;
  externalKey: string;
  hotCues: number[];
  loopBeats: number | null;
  gridOffsetMs: number;
  gridOctave: number;
  waveformPeaks: number[];
  keyTimeline: KeySeg[];
  /** ALC-146 : segments sonores (RMS 3 bandes + tempo/clé locaux), $state.raw — sous-tableau hors proxy profond. */
  segments: TrackSegment[];
  baseBpm: number;
  /**
   * ALC-471 : divergence arbitrée entre la RÉFÉRENCE de tempo et la MESURE des drums (relation 3:2).
   * `null` = rien à dire. L'interface la montre, parce qu'elle a recalé la grille sur la mesure.
   */
  tempoConflict: { ratio: number; measured: number; reference: number; label: string } | null;
  pitchPercent: number;
  volumeDb: number;
  lowEqDb: number;
  highEqDb: number;
  elapsedSeconds: number;
  durationSeconds: number;
  transport: TransportMode;
  cueActive: boolean;
  codec: string;
  sampleRate: string;
  bitrate: string;
  stereoMode: string;
  freqResponse: string;
  peakVuDb: string;
  filePath: string | null;
  stems: StemPaths | null;
  /** ALC-242 : la piste bénéficie de la télémétrie HTDemucs (`stems_meta.json`). */
  stemsCalibrated: boolean;
  /** ALC-242 : ratios HTDemucs exploités pour le choix intelligent de la recette Mashup. */
  stemsMeta: { vocalActivityRatio: number; midCongestionScore: number } | null;
  /** ALC-253-1 : downbeat percussif (kick) du stem drums en secondes — ancre le calage de phase. */
  firstDownbeatSeconds: number | null;
  isExtractingStems: boolean;
  // ALC-174-3 : séparation 4 Stems IA (HTDemucs / ONNX local).
  stemsStatus: 'idle' | 'separating' | 'ready' | 'error';
  stemsProgress: number;
  stemGains: Record<StemName, number>;
  stemMutes: Record<StemName, boolean>;
  stemsExported: boolean; // ALC-177 : confirmation visuelle temporaire après export (3 s).
  isAnalyzing: boolean;
  lastError: string | null;
}

export function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}



/** Convertit un niveau en dB vers un gain linéaire (helper crossfader égal-puissance). */
export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/** ALC-137-5 : normalise les tirets des titres extraits (`--` → `—`). */
export function normalizeTitle(s: string): string {
  return (s || '')
    .replace(/\s*--\s*/g, ' — ')
    .replace(/\s*–\s*/g, ' — ')
    .replace(/--+/g, '—')
    .replace(/\s+/g, ' ')
    .trim();
}

class AlchemixMixerStore {
  // ── ALC-415 : MODE STUDIO (MDX-Net + ensembling) — état réactif, persisté et reflétant le disque ──

  /** Qualité de séparation DEMANDÉE : `standard` (HTDemucs) ou `studio` (MDX-Net + ensembling). */
  stemQualityMode = $state<StemQualityMode>(readStoredStemQualityMode() ?? 'standard');
  /** Modèle vocal MDX-Net présent sur disque (interrogé au démarrage, mis à jour après téléchargement). */
  mdxModelInstalled = $state(false);
  /** Marqueur de téléchargement du modèle : `idle` | `downloading` | `error`. */
  mdxDownloadStatus = $state<'idle' | 'downloading' | 'error'>('idle');
  /** Progression du téléchargement du modèle, en pourcentage ENTIER (`0..100`). */
  mdxDownloadProgress = $state(0);
  /** Dernière erreur de téléchargement (jamais de secret, jamais de pile d'appels). */
  mdxDownloadError = $state<string | null>(null);

  /**
   * ALC-415 : mode effectif — `studio` seulement si le modèle est réellement installé. Toute la
   * logique de séparation lit CETTE valeur, jamais le seul choix utilisateur : un mode Studio sans
   * modèle ferait tourner HTDemucs en le présentant comme du Studio.
   */
  get effectiveStemQualityMode(): StemQualityMode {
    return resolveStemQualityMode(this.stemQualityMode, this.mdxModelInstalled);
  }

  /** Le mode demandé réclame-t-il le modèle, absent ? (le panneau proposera le téléchargement 1-clic) */
  get stemQualityNeedsModel(): boolean {
    return stemQualityNeedsModelLaw(this.stemQualityMode, this.mdxModelInstalled);
  }

  constructor() {
    // ALC-415 : au démarrage, refléter l'état RÉEL du modèle sur disque. Hors WebView2 (tests
    // `node --test`, page servie sans backend), aucun appel n'est tenté : l'état reste « non installé ».
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      void this.refreshMdxModelStatus();
    }
  }

  /** ALC-415 : interroge le disque (au démarrage, après une installation ou une désinstallation). */
  async refreshMdxModelStatus(): Promise<boolean> {
    try {
      const st = await audioIpc.getMdxVocalStatus();
      this.mdxModelInstalled = st.installed && st.modelSizeBytes > 0;
    } catch (err) {
      // Un backend muet (build sans les commandes Studio) ne doit jamais bloquer l'application.
      this.mdxModelInstalled = false;
      this.mdxDownloadError = err instanceof Error ? err.message : 'Statut du modèle indisponible';
    }
    return this.mdxModelInstalled;
  }

  /** ALC-415 : choisit la qualité de séparation (mémorisée entre les sessions). */
  setStemQualityMode(mode: StemQualityMode) {
    if (!isStemQualityMode(mode)) return;
    this.stemQualityMode = mode;
    storeStemQualityMode(mode);
    this.traceArrangement(
      'stems',
      mode === 'studio'
        ? `Mode STUDIO demandé — ${this.effectiveStemQualityMode === 'studio' ? 'actif (MDX-Net + ensembling)' : 'modèle non installé, séparation en standard'}`
        : 'Mode STANDARD — HTDemucs local'
    );
  }

  /**
   * ALC-415 : **téléchargement 1-clic du modèle vocal** (~66,8 Mo, licence MIT) puis bascule
   * automatique en Studio. La progression réelle (`0..1` côté Rust) alimente `mdxDownloadProgress`.
   * Un échec laisse le mode sur `standard` — jamais de séparation Studio sur un modèle incomplet.
   */
  async installMdxVocalModel(): Promise<boolean> {
    if (this.mdxDownloadStatus === 'downloading') return false;
    this.mdxDownloadStatus = 'downloading';
    this.mdxDownloadProgress = 0;
    this.mdxDownloadError = null;
    const ch = new Channel<number>();
    ch.onmessage = (p: number) => {
      this.mdxDownloadProgress = Math.round(Math.max(0, Math.min(1, Number(p) || 0)) * 100);
    };
    try {
      const st = await audioIpc.downloadMdxVocalModel(ch);
      this.mdxModelInstalled = st.installed && st.modelSizeBytes > 0;
      this.mdxDownloadProgress = 100;
      this.mdxDownloadStatus = this.mdxModelInstalled ? 'idle' : 'error';
      if (!this.mdxModelInstalled) {
        this.mdxDownloadError = 'Modèle absent après téléchargement';
        return false;
      }
      this.setStemQualityMode(STEM_QUALITY_AFTER_DOWNLOAD);
      this.traceArrangement('stems', 'Modèle vocal MDX-Net installé — Mode STUDIO disponible');
      return true;
    } catch (err) {
      this.mdxDownloadStatus = 'error';
      this.mdxDownloadProgress = 0;
      this.mdxDownloadError = err instanceof Error ? err.message : 'Téléchargement du modèle échoué';
      return false;
    }
  }

  /** ALC-415 : désinstalle le modèle (fichier + session mémoire) et revient en Standard. */
  async uninstallMdxVocalModel(): Promise<boolean> {
    try {
      const st = await audioIpc.uninstallMdxVocalModel();
      this.mdxModelInstalled = st.installed && st.modelSizeBytes > 0;
      this.mdxDownloadStatus = 'idle';
      this.mdxDownloadProgress = 0;
      this.mdxDownloadError = null;
      if (!this.mdxModelInstalled) this.setStemQualityMode('standard');
      this.traceArrangement('stems', 'Modèle vocal MDX-Net désinstallé — retour en Standard');
      return true;
    } catch (err) {
      this.mdxDownloadError = err instanceof Error ? err.message : 'Désinstallation échouée';
      return false;
    }
  }

  deckA = $state<DeckState>({
    id: 'A',
    theme: 'emerald',
    channelTitle: 'PLATINE A',
    stemsExported: false,
    stemsStatus: 'idle',
    stemsProgress: 0,
    stemGains: { vocals: 1, drums: 1, bass: 1, other: 1 },
    stemMutes: { vocals: false, drums: false, bass: false, other: false },
    channelSub: 'TAPE A • CANAL VERT ÉMERAUDE',
    perimeterLabel: 'CHRONO-PÉRIMÈTRE 01',
    sideLetter: 'A',
    opusLabel: 'OPUS 89',
    trackTitle: '',
    artist: '',
    album: '',
    genre: '',
    year: '',
    coverUrl: '',
    coverAlt: 'Vide — aucune piste chargée',
    serialCode: 'SAN MARCO-89',
    camelotKey: '4B',
    camelotLabel: '4B (Mi Maj)',
    keyConfidence: 0,
    keySource: 'dsp',
    externalKey: '',
    hotCues: [-1, -1, -1, -1],
    loopBeats: null,
    gridOffsetMs: 0,
    gridOctave: 1,
    waveformPeaks: [],
    keyTimeline: [],
    segments: [],
    baseBpm: 122.5,
      tempoConflict: null,
    pitchPercent: 0.0,
    volumeDb: 0.0,
    lowEqDb: 0,
    highEqDb: 0,
    elapsedSeconds: 0,
    durationSeconds: 0,
    transport: 'stopped',
    cueActive: false,
    codec: '—',
    sampleRate: '—',
    bitrate: '—',
    stereoMode: '—',
    freqResponse: '—',
    peakVuDb: '—',
    filePath: null,
    stems: null,
    stemsCalibrated: false,
    stemsMeta: null,
firstDownbeatSeconds: null, // ALC-253-1
    isExtractingStems: false,
    isAnalyzing: false,
    lastError: null,
  });

  deckB = $state<DeckState>({
    id: 'B',
    theme: 'blue',
    channelTitle: 'PLATINE B',
    stemsExported: false,
    stemsStatus: 'idle',
    stemsProgress: 0,
    stemGains: { vocals: 1, drums: 1, bass: 1, other: 1 },
    stemMutes: { vocals: false, drums: false, bass: false, other: false },
    channelSub: 'TAPE B • CANAL BLEU ÉLECTRIQUE',
    perimeterLabel: 'CHRONO-PÉRIMÈTRE 02',
    sideLetter: 'B',
    opusLabel: 'OPUS 92',
    trackTitle: '',
    artist: '',
    album: '',
    genre: '',
    year: '',
    coverUrl: '',
    coverAlt: 'Vide — aucune piste chargée',
    serialCode: 'DORSODURO-1889',
    camelotKey: '8B',
    camelotLabel: '8B (Do Maj)',
    keyConfidence: 0,
    keySource: 'dsp',
    externalKey: '',
    hotCues: [-1, -1, -1, -1],
    loopBeats: null,
    gridOffsetMs: 0,
    gridOctave: 1,
    waveformPeaks: [],
    keyTimeline: [],
    segments: [],
    baseBpm: 126.0,
      tempoConflict: null,
    pitchPercent: 0.0,
    volumeDb: 0.0,
    lowEqDb: 0,
    highEqDb: 0,
    elapsedSeconds: 0,
    durationSeconds: 0,
    transport: 'stopped',
    cueActive: false,
    codec: '—',
    sampleRate: '—',
    bitrate: '—',
    stereoMode: '—',
    freqResponse: '—',
    peakVuDb: '—',
    filePath: null,
    stems: null,
    stemsCalibrated: false,
firstDownbeatSeconds: null, // ALC-253-1
    stemsMeta: null,
    isExtractingStems: false,
    isAnalyzing: false,
    lastError: null,
  });

  crossfader = $state<number>(50);
  // ALC-105-2 : position normalisée [0,1] + loi de puissance égale (gainA=cos, gainB=sin).
  crossfaderX = $derived(this.crossfader / 100);
  gainCrossA = $derived(Math.cos((this.crossfaderX * Math.PI) / 2));
  gainCrossB = $derived(Math.sin((this.crossfaderX * Math.PI) / 2));

  // ── ALC-269 : Mode Chef d'Orchestre — partition d'arrangement JSON ──────────
  activeArrangementScore = $state<MashupArrangementScore | null>(null);
  /**
   * ALC-433 : SEGMENTS DE PAROLE détectés sur le stem `vocals` de chaque platine (`V1`, `V2`…).
   * La vue les affiche, les mute et les déplace ; le moteur les lit par le veto de phrase de
   * `applyStemMutes` — jamais un second écrivain de gains.
   */
  vocalSegmentsA = $state<VocalSegment[]>([]);
  vocalSegmentsB = $state<VocalSegment[]>([]);
  arrangementScorePlaying = $state(false);
  /**
   * ALC-315 : état TRANSITOIRE du bouton de lecture (« Démarrage… ») — libéré par le `finally` de
   * `launchArrangementScore` et par toute annulation, jamais laissé à `true`.
   */
  startingArrangement = $state(false);
  /**
   * ALC-317 : anneau de diagnostic du lancement de partition (12 dernières lignes, la plus récente en
   * tête) — affiché DANS l'interface : dans une app Tauri la console du WebView n'est pas visible, une
   * trace qui ne vit qu'en console équivaut à un silence total.
   */
  arrangementTrace = $state<string[]>([]);
  arrangementCurrentCueLabel = $state<string | null>(null);
  /** ALC-367-10 : platines que la partition a VIDÉES au repère courant — publié par la MÊME trame que
   *  `arrangementCurrentCueLabel`, donc le galvanomètre ne peut pas contredire la puce de rôle. */
  private _arrangementDeckEmpty = $state<{ A: boolean; B: boolean }>({ A: false, B: false });
  arrangementError = $state<string | null>(null);
  /** ALC-313 : avertissement NON bloquant (écart de tempo natif > 25 %) — bandeau ambré, infobulle. */
  arrangementWarning = $state<string | null>(null);
  /** ALC-294 : archétype du Chef d'Orchestre IA (badge Beatgrid) — extrait du JSON de partition. */
  arrangementArchetype = $state<string | null>(null);
  /** ALC-294 : concept créatif (2 phrases FR) de la partition active — ligne compacte Beatgrid. */
  arrangementCreativeConcept = $state<string | null>(null);
  /**
   * ALC-342 : positions de DÉPART de la partition en cours (bar `startBar`, M1 par défaut) — elles
   * servent au bouton « ⏹ ARRÊT M1 » et au témoin « tête au départ ». Posées par
   * `launchArrangementScore` (offsets assainis), jamais recalculées à la volée.
   */
  arrangementStartPosA = $state(0);
  arrangementStartPosB = $state(0);
  /**
   * ALC-343 : MESURE COURANTE SUR L'AXE DE LA PARTITION (1-indexée, `null` = aucune partition).
   * Source unique du compteur `M<n> / M<axe>` du bandeau et de la section active du Rouleau : posée
   * par `arrangementTick`, remise à la mesure de retour (`M1`) au chargement d'une partition et à
   * chaque « ARRÊT M1 ». Sans partition, l'affichage retombe sur l'axe de la platine cible.
   */
  arrangementBarNow = $state<number | null>(null);
  /**
   * ALC-360 : position FRACTIONNAIRE de la tête sur le même axe (1,5 = milieu de la mesure 1) —
   * AFFICHAGE SEUL, posée par la boucle rAF `arrangementTick` à partir de la position RÉELLE du
   * moteur (`deckA.elapsedSeconds`), donc la tête de lecture du Rouleau n'a ni minuteur ni
   * interpolation propre : elle ne peut pas dériver du compteur `M<n>`.
   */
  arrangementPlayheadBar = $state<number | null>(null);
  /**
   * ALC-361 : HORLOGE D'AFFICHAGE DU ROULEAU (lecture seule). Elle rend l'origine et la durée de
   * mesure EXACTEMENT celles qu'utilisent le compteur `M<n>` et la tête de lecture
   * (`arrangementBarNow` / `arrangementPlayheadBar`), pour que la vue puisse convertir la position
   * RÉELLE du lecteur (`player.position`) en mesure à chaque trame SANS rejouer ce calcul.
   * Aucun décalage possible entre le défilement des notes et le compteur affiché ; `null` quand aucune
   * partition n'est chargée (la vue retombe alors sur la grille de la platine).
   */
  /**
   * Horloge du rouleau pour la platine MAÎTRE — délègue à `rollClockFor`, donc un seul relevé : la vue
   * n'a pas deux formes de temps à connaître (`deckBarSeconds` compris, ALC-425).
   */
  get rollClock() {
    return this.rollClockFor('A');
  }
  /**
   * ALC-372 : SOURCE DE VÉRITÉ UNIQUE du mapping `bar → sourceSec` d'UNE platine. C'est exactement
   * l'origine et la durée de mesure que le moteur utilise pour convertir la position réelle du lecteur
   * en mesure (`_arrDownbeatA/_arrDownbeatB`) : la courbe du rouleau et l'audio partagent donc une
   * seule loi, et ne peuvent plus diverger. `null` sans partition.
   */
  rollClockFor(id: DeckId): {
    deck: DeckId;
    downbeatSeconds: number;
    /** Secondes RÉELLES d'une mesure de l'axe (loi de la grille et du compteur `M<n>`) — commune. */
    barSeconds: number;
    /** ALC-425 : secondes de FICHIER par mesure de score, PROPRES à cette platine. */
    deckBarSeconds: number;
    /** ALC-425 : ratio réellement appliqué au média de CETTE platine (octave et bornes comprises). */
    playbackRate: number;
    masterBpm: number;
  } | null {
    if (!this.activeArrangementScore) return null;
    const rate = id === 'B' ? this._arrRateB : this._arrRateA;
    return {
      deck: id,
      downbeatSeconds: id === 'A' ? this._arrDownbeatA : this._arrDownbeatB,
      barSeconds: this._arrAxisBarSec,
      // ALC-425 : la conversion position → mesure d'une platine emploie SES secondes par mesure ; celle
      // de la platine A décalait la voix B de `(rate_B / rate_A − 1)` mesure par mesure.
      deckBarSeconds: deckFileBarSeconds(this._arrMasterBpm, rate),
      playbackRate: rate,
      masterBpm: this._arrMasterBpm,
    };
  }
  /** ALC-372 : position exacte (`sourceSec`) de la mesure `bar` du rouleau dans le fichier de la platine. */
  arrangementSourceSecAtBar(id: DeckId, bar: number): number | null {
    const clock = this.rollClockFor(id);
    if (!clock) return null;
    // ALC-373 : délègue à la loi PARTAGÉE — aucune arithmétique locale ne peut diverger de la courbe.
    return barToSourceSeconds(bar, { anchorSec: clock.downbeatSeconds, masterBpm: clock.masterBpm, effectivePlaybackRate: clock.playbackRate });
  }
  /** ALC-342 : mesure de retour de la partition chargée (M1 par défaut), lue par « ARRÊT M1 ». */
  arrangementReturnBar = $derived(arrangementRewindBar(this.activeArrangementScore));
  /** ALC-342 : alias lisible de l'état « partition en cours de lecture » (une seule vérité). */
  get isArrangementRunning(): boolean {
    return this.arrangementScorePlaying;
  }
  /** ALC-342 : la tête de lecture est-elle (encore) au début de la partition ? */
  get arrangementAtStart(): boolean {
    return arrangementIsAtStart(this.deckA.elapsedSeconds, this.arrangementStartPosA);
  }

  /** BPM maître effectif verrouillé par `launchArrangementScore` (durée de mesure). */
  private _arrMasterBpm = 120;

  /** Downbeat réel de la platine maître (drums.wav) pour `currentBar`. */
  private _arrDownbeatA = 0;
  /**
   * ALC-372 : downbeat de la Platine B. Il décrit la position de B à M1 **en lecture parallèle**,
   * c'est-à-dire SANS la mesure d'entrée. `entryBar` décide QUAND B s'entend (levée par `deckGate`),
   * jamais QUEL échantillon elle joue : l'inclure dans l'ancre décalait la courbe du rouleau de
   * `(entryBar - startBar)` mesures par rapport à l'audio réellement joué.
   */
  private _arrDownbeatB = 0;
  /**
   * ALC-372 : durée d'une mesure de l'AXE du rouleau. C'est `arrangementBarSeconds(masterBpm)` — la loi
   * exacte de `arrangementBarNow` / `arrangementPlayheadBar`, donc celle qui décide de la mesure
   * affichée. Utiliser le BPM EFFECTIF d'une platine ici (1,905 s contre 2 s) désalignait la courbe de
   * la grille de quelques secondes sur la longueur d'un morceau.
   */
  private _arrRateA = 1;
  /**
   * ALC-425 : ratio réel de la platine B. Même loi que A (`normalizePlaybackRate` du pitch posé par le
   * verrou de tempo) — les deux platines sont verrouillées au tempo maître, mais leurs BPM NATIFS
   * diffèrent, donc leurs ratios aussi.
   */
  private _arrRateB = 1;
  private get _arrAxisBarSec(): number {
    // ALC-373 : temps de FICHIER par mesure de score = mesure réelle × ratio de lecture. C'est la loi
    // de `barToSourceSeconds` (la courbe) ET celle du compteur : une seule arithmétique, donc l'identité
    // « tête dorée sur M<n> ⟺ elapsedSeconds = barToSourceSeconds(n) » est vraie par construction.
    return secPerBarMaster(this._arrMasterBpm) * (this._arrRateA > 0 ? this._arrRateA : 1);
  }
  /** Config ducking issue de `score.eq` (appliquée à chaque trame 60 fps). */
  private _arrDuck = {
    target: null as 'A.other' | 'B.other' | 'none' | null,
    freqHz: 1800,
    gainDb: -4.5,
    /** ALC-363 : état LISIBLE du ducking (l'interface peut dire pourquoi le socle est atténué). */
    state: '' as string,
  };

  // ── ALC-170 A/B : AUTO-MIX 8/16 mesures — moteur d'auto-transition & Bass-Swap automatique ──
  autoMixActive = $state(false);
  autoMixBars = $state<8 | 16>(16);
  autoMixDirection = $state<'A_TO_B' | 'B_TO_A'>('A_TO_B');
  /** Progression $p ∈ [0,1] de l'auto-mix courant (0 quand inactif). */
  autoMixProgress = $state(0);
  /** Réduction grave (dB) pilotée par l'AUTO-MIX sur chaque platine (0 = EQ neutre). */
  autoBassA = $state(0);
  autoBassB = $state(0);
  /** ALC-190-3 : vrai quand l'AUTO-MIX court en mode fusion mashup complémentaire (cible 50/50). */
  autoMashupActive = $state(false);
  /** ALC-196 : automate des 3 modes de déclenchement Mashup (simultané / entrée vocale auto / manuel). */
  mashupLaunchState = $state<MashupLaunchState>({
    mode: 'idle',
    instDeck: 'A',
    vocalDeck: 'B',
    targetEntrySeconds: null,
    vocalStartSeconds: null,
  });

  /**
   * ALC-231 : profil de style du mashup auto (« 1 clic »).
   * - `'standard'` : recette inst/acapella classique.
   * - `'ost-cinema'` : bande originale instrumentale + vocal pop — alignement par ancrage de climax
   *   (`computeOstVocalMashupPlan`) + Dynamic Orchestral Ducking à 1,8 kHz.
   */
  mashupStyleProfile = $state<'standard' | 'ost-cinema'>('standard');
  /** ALC-242 : l'utilisateur a verrouillé manuellement la recette Mashup (sélecteur Beatgrid). */
  mashupRecipeManual = $state(false);
  /** ALC-242 : raison de la recommandation automatique de recette (infobulle Beatgrid). */
  mashupRecipeReason = $state('');
  /** ALC-233 : le DJ a-t-il FORCÉ manuellement le profil via la bascule [CLUB | OST] ? Tant que vrai,
   *  la détection automatique par genre (ou par ratio d'énergie vocale) reste silencieuse. */
  ostProfileManual = $state(false);
  /** ALC-231 : dernier plan OST calculé (repère doré « CLIMAX OST » sur la waveform instrumentale). */
  ostPlan = $state<{
    ostDeckId: DeckId;
    climaxSeconds: number;
    ostEntrySeconds: number;
    vocalVerseSeconds: number;
    /** ALC-235 : risque de dialogue/résidu vocal de l'OST (0..1) — pilote le creux de ducking. */
    dialogueRisk: number;
  } | null>(null);

  /** ALC-320 : chapitres musicaux lisibles du dernier plan OST × vocal (Intro / Entrée Voix /
   *  Refrain / Respiration Instru / Final) — affichés en une ligne de structure sur le Rouleau. */
  ostChapters = $state<ArrangementChapter[]>([]);
  /** ALC-337 : plan d'alternance des refrains répétés (UI et moteur lisent le même objet). */
  sequenceVocalDoublePlan = $state<SequenceVocalDoublePlan | null>(null);
  /** ALC-337 : locuteur de l'occurrence actuellement jouée, null hors fenêtre. */
  sequenceVocalDoubleSpeaker = $state<DeckId | null>(null);
  /** ALC-337 : comportement des répétitions suivantes (alternance continue par défaut). */
  sequenceVocalDoubleMode = $state<SequenceVocalDoubleMode>('cycle');
  /** ALC-337 : index de la dernière occurrence appliquée (une seule rampe par passage). */
  private _sequenceVocalDoubleOccurrence = 0;

  /** ALC-321 : fenêtres où l'instrumental doit être ADOUCI (modulation / densité médium) pendant
   *  qu'une voix chante — dérivées des segments de la platine instrumentale, jamais d'une coupure. */
  contextualDuckWindows = $state<ContextualDuckWindow[]>([]);
  /** ALC-321 : vrai tant qu'au moins une platine applique le ducking contextuel (pocket réduit). */
  contextualDuckActive = $state(false);
  /** ALC-321/322 : modificateurs de gain par platine et par stem (facteur d'adoucissement, ouverture
   *  ponctuelle). Registre NON réactif relu par `applyStemMutes`, seul écrivain des gains de stems. */
  private _stemModifiers: Record<DeckId, Partial<Record<StemName, StemGainModifier>>> = { A: {}, B: {} };
  /** ALC-322 : stems que le DJ a coupés lui-même pendant la lecture — l'automate ne les rouvre JAMAIS
   *  (le geste utilisateur prime toujours sur l'orchestration). */
  private _djStemOverride: Record<DeckId, Partial<Record<StemName, boolean>>> = { A: {}, B: {} };
  /** ALC-322 : compléments de respiration en cours, par platine vocale. */
  private _respirationComplements: RespirationComplement[] = [];
  /** ALC-324 : facteur d'allègement harmonique/tempo par platine (1 = aucun écart marqué). */
  private _harmonicClash: Record<DeckId, number> = { A: 1, B: 1 };
  /** ALC-328 : lissage vocal actif par platine (stem `vocals` en rôle `'vocal'`). */
  private _vocalPolish: Record<DeckId, boolean> = { A: false, B: false };

  /**
   * ALC-234 : cache Store des enregistrements de la Librairie — applique les métadonnées éditées par
   * le DJ lors du chargement d'une piste (prioritaires sur les tags bruts du fichier, indispensable
   * pour les `.wav` qui ne stockent pas de tags ID3). Hydraté par LibraryView (`setLibraryTracks`) et
   * par `updateLibraryTrackTags` (remplacement immédiat de la ligne éditée).
   */
  libraryTracks = $state<LibraryTrack[]>([]);
  private _libraryTracksLoaded = false;

  // ── ALC-290 : tri de la LIBRAIRIE (source de vérité du sélecteur — auto RÉCENTS ⇄ AFFINITÉ) ──
  /** Tri actif de la Librairie : défaut `RÉCENTS` (desc) tant qu'aucune platine n'est chargée. */
  librarySort = $state<{ key: LibSortKey; dir: 'asc' | 'desc' }>({ key: 'recent', dir: 'desc' });
  /** `true` dès que le DJ choisit un tri manuellement → l'auto-bascule se tait (jamais d'écrasement). */
  librarySortManual = $state(false);

  /** ALC-290 : choix explicite du DJ (sélecteur/en-têtes) — mémorisé, l'auto-bascule s'arrête. */
  setLibrarySort(key: LibSortKey, dir: 'asc' | 'desc') {
    this.librarySort = { key, dir };
    this.librarySortManual = true;
  }

  /**
   * ALC-290 : bascule AUTOMATIQUE du tri de la Librairie selon les platines chargées :
   * - tant qu'aucune piste n'est chargée sur A ni B → `RÉCENTS` (les nouveaux imports en tête) ;
   * - dès qu'une piste est chargée sur A ou B → `AFFINITÉ` (les vrais partenaires mashup en tête).
   * Ne fait JAMAIS rien si le DJ a choisi un tri manuellement (`librarySortManual`), qui reste libre.
   * Appelée par LibraryView dans un `$effect` réactif aux `deckA.filePath` / `deckB.filePath`.
   */
  syncLibrarySortFromLoadedDecks() {
    if (this.librarySortManual) return;
    const deckLoaded = !!this.deckA.filePath || !!this.deckB.filePath;
    const target: LibSortKey = deckLoaded ? 'affinity' : 'recent';
    if (this.librarySort.key !== target) {
      this.librarySort = { key: target, dir: 'desc' };
    }
  }

  // ALC-277 / ALC-291 : RADAR WEB — découverte musicale externe multi-sources + Wishlist SQLite.
  webRadar = $state<{
    loading: boolean;
    candidates: WebRadarCandidate[];
    wishlist: WishlistTrack[];
    autoSuggested: boolean;
    /** ALC-291 : statut réel (« ok » / « empty » / « network_error » / « idle »). */
    status: string;
    /** ALC-291 : diagnostic réel des sources interrogées (plus jamais « catalogue déjà fourni »). */
    diagnostic: string;
    /** ALC-291 : sources effectivement interrogées (« Deezer », « ReccoBeats », « Audius », « iTunes »). */
    sourcesQueried: string[];
  }>({
    loading: false,
    candidates: [],
    wishlist: [],
    autoSuggested: false,
    status: 'idle',
    diagnostic: '',
    sourcesQueried: [],
  });

  /** ALC-234 : remplace le cache Librairie du Store (source = LibraryView, après chaque chargement). */
  setLibraryTracks(list: LibraryTrack[]) {
    this.libraryTracks = list || [];
    this._libraryTracksLoaded = true;
    // ALC-277 : le RADAR WEB est ré-évalué quand le catalogue local change (import / édition).
    void this.refreshWebRadarAuto();
  }

  /** ALC-277 : platine de référence RADAR WEB (A prioritaire, repli B) — `null` si aucune chargée. */
  private webRadarReference(): {
    title: string;
    artist: string;
    genre: string;
    bpm: number;
    camelot: string;
  } | null {
    const a = this.deckA;
    const b = this.deckB;
    if (a.filePath)
      return {
        title: a.trackTitle || '',
        artist: a.artist || '',
        genre: a.genre || '',
        bpm: this.effectiveBpmA || 0,
        camelot: a.camelotKey || '',
      };
    if (b.filePath)
      return {
        title: b.trackTitle || '',
        artist: b.artist || '',
        genre: b.genre || '',
        bpm: this.effectiveBpmB || 0,
        camelot: b.camelotKey || '',
      };
    return null;
  }

  /** ALC-277 / ALC-291 : lance la recherche RADAR WEB multi-sources et stocke candidats + diagnostic. */
  async runWebRadarSearch() {
    const ref = this.webRadarReference();
    if (!ref) return;
    this.webRadar.loading = true;
    try {
      const resp = await webRadarIpc.searchWebRadarMatches(
        ref.title,
        ref.artist,
        ref.genre,
        ref.bpm,
        ref.camelot
      );
      this.webRadar.candidates = resp.candidates ?? [];
      this.webRadar.status = resp.status ?? 'empty';
      this.webRadar.diagnostic = resp.diagnostic ?? '';
      this.webRadar.sourcesQueried = resp.sourcesQueried ?? [];
    } catch (err) {
      // Hors-ligne / erreur IPC → statut network_error, diagnostic explicite, liste vide.
      console.warn('[RADAR WEB] recherche indisponible :', err);
      this.webRadar.candidates = [];
      this.webRadar.status = 'network_error';
      this.webRadar.diagnostic = 'Aucune source joignable (hors-ligne) — vérifiez la connexion réseau.';
      this.webRadar.sourcesQueried = [];
    } finally {
      this.webRadar.loading = false;
    }
  }

  /** ALC-277 : déclenchement automatique quand le meilleur match local < 80 % (ou catalogue < 15). */
  async refreshWebRadarAuto() {
    const ref = this.webRadarReference();
    if (!ref) {
      this.webRadar.autoSuggested = false;
      return;
    }
    const best = this.bestLocalAffinity(ref);
    const needsReinforcement = best === null || best < 80 || this.libraryTracks.length < 15;
    this.webRadar.autoSuggested = needsReinforcement;
    if (needsReinforcement && !this.webRadar.loading) {
      await this.runWebRadarSearch();
    }
    void this.loadWebRadarWishlist();
  }

  /** Affinité locale maximale de `library.db` vs la platine de référence (pistes chargées exclues). */
  bestLocalAffinity(ref: { camelot: string; bpm: number }): number | null {
    let best = -1;
    for (const t of this.libraryTracks) {
      if (this.deckA.filePath && this.normFilePath(t.filePath) === this.normFilePath(this.deckA.filePath)) continue;
      if (this.deckB.filePath && this.normFilePath(t.filePath) === this.normFilePath(this.deckB.filePath)) continue;
      const s = scoreMatch({ camelotKey: ref.camelot, bpm: ref.bpm }, { camelotKey: t.camelotKey, bpm: t.bpm });
      if (s.affinity > best) best = s.affinity;
    }
    return best >= 0 ? best : null;
  }

  /** ALC-277 : recharge la Wishlist SQLite (après chaque bascule / liaison). */
  async loadWebRadarWishlist() {
    try {
      this.webRadar.wishlist = await webRadarIpc.wishlistListTracks();
    } catch (err) {
      console.warn('[RADAR WEB] wishlist indisponible :', err);
      this.webRadar.wishlist = [];
    }
  }

  /** ALC-277 : bascule un candidat RADAR dans la Wishlist (ajout / retrait) et rafraîchit l'état. */
  async toggleWebRadarWishlist(candidate: WebRadarCandidate) {
    await webRadarIpc.wishlistToggleTrack({
      externalId: candidate.externalId,
      title: candidate.title,
      artist: candidate.artist,
      genre: candidate.genre,
      camelotKey: candidate.camelotKey,
      bpm: candidate.bpm,
      previewUrl: candidate.previewUrl,
      coverUrl: candidate.coverUrl,
    });
    await this.loadWebRadarWishlist();
  }

  /** ALC-277 : lie un fichier local à une entrée Wishlist (import + analyse → `tracks`), renvoie la piste. */
  async linkWishlistToLibrary(wishlistId: number, filePath: string): Promise<LibraryTrack | null> {
    try {
      const linked = await webRadarIpc.wishlistLinkLocalFile(wishlistId, filePath, null);
      await this.reloadLibraryTracks();
      return linked;
    } catch (err) {
      console.warn('[RADAR WEB] liaison fichier impossible :', err);
      return null;
    }
  }

  /** ALC-234 : recharge le cache depuis SQLite (repli sûr si la Librairie n'a pas encore été ouverte). */
  async reloadLibraryTracks() {
    try {
      this.libraryTracks = await libraryIpc.listTracks();
    } catch {
      /* lecture du catalogue non bloquante */
    }
    this._libraryTracksLoaded = true;
  }

  /**
   * ALC-290 : purge groupée sécurisée de la Librairie (les ★ DUOS ne sont jamais supprimés côté Rust).
   * Recharge immédiatement le cache Store après l'opération. Renvoie le nombre de titres retirés.
   */
  async purgeLibraryTracks(
    mode: 'older_than_latest' | 'by_source',
    sourceFolder?: string | null
  ): Promise<number> {
    const removed = await libraryIpc.purgeLibraryTracks(mode, sourceFolder ?? null);
    await this.reloadLibraryTracks();
    return removed;
  }

  private async ensureLibraryTracks() {
    if (!this._libraryTracksLoaded) await this.reloadLibraryTracks();
  }

  /** Normalise un chemin audio (antislashs → '/', minuscules) — même règle que `isSameTrack`. */
  private normFilePath(p?: string | null): string {
    return (p || '').replace(/\\/g, '/').toLowerCase();
  }

  /** ALC-236 : applique un pitch (%) à une platine et synchronise immédiatement son Player. */
  setDeckPitch(id: DeckId, pitchPercent: number) {
    const d = this.getDeck(id);
    d.pitchPercent = pitchPercent;
    this.getPlayer(id)?.setPlaybackRate(pitchPercent);
  }

  setMashupStyleProfile(profile: 'standard' | 'ost-cinema') {
    this.mashupStyleProfile = profile;
    // ALC-233 : le DJ a FORCÉ le profil manuellement → prioritaire sur l'auto-détection par genre.
    this.ostProfileManual = true;
    if (profile === 'standard') this.ostPlan = null;
  }

  /**
   * ALC-233 : détection automatique du profil OST — bascule vers `'ost-cinema'` si le genre d'une
   * platine chargée évoque une bande originale / un film (`ost`, `cinéma`, `cinema`, `soundtrack`,
   * `score`, insensible à la casse). Jamais si le DJ a forcé manuellement (`ostProfileManual`).
   */
  refreshOstProfileSuggestion() {
    if (this.ostProfileManual) return;
    if (genreHintsOstCinema(this.deckA.genre) || genreHintsOstCinema(this.deckB.genre)) {
      this.mashupStyleProfile = 'ost-cinema';
    }
  }

  /** ALC-245-2 : activateur fiable de la bascule 🎬 OST — appelle `refreshOstProfileSuggestion()`
   * après chargement d'une piste, édition de tags ou bascule d'onglet vers le Beatgrid : si le genre
   * de deckA ou deckB évoque une bande originale (`ost`, `cinéma`, `cinema`, `soundtrack`, `score`,
   * insensible à la casse) et que le DJ n'a pas verrouillé manuellement le profil (« club » forcé),
   * `mashupStyleProfile` passe automatiquement à `'ost-cinema'`. */
  syncStyleProfileFromLoadedDecks() {
    this.refreshOstProfileSuggestion();
  }

  /**
   * ALC-232 : édition manuelle des tags d'une piste de la Librairie (SQLite + réécriture fichier
   * en option). Renvoie la piste mise à jour ; l'appelant (LibraryView) la remplace immédiatement
   * dans `tracks` (ce qui recalcule instantanément tous les $derived : scores d'affinité mashup,
   * filtres COMPATIBLE A/B, Oracle Acoustique, Pistes Ponts). Si la piste est actuellement chargée
   * sur la Platine A ou B (`isSameTrack` : filePath normalisé, repli titre+artiste), synchronise
   * aussi les métadonnées affichées sur la platine active.
   */
  async updateLibraryTrackTags(
    id: number,
    payload: LibraryTrackTagPayload
  ): Promise<LibraryTrack> {
    const updated = await libraryIpc.updateLibraryTrackTags(id, payload);
    // ALC-234 : met à jour le cache Librairie du Store (source pour le chargement prioritaire).
    this._libraryTracksLoaded = true;
    this.libraryTracks = this.libraryTracks.map((tr) => (tr.id === updated.id ? updated : tr));
    for (const side of ['A', 'B'] as DeckId[]) {
      const d = this.getDeck(side);
      if (!d.filePath) continue;
      if (!isSameTrack(updated, { filePath: d.filePath, title: d.trackTitle, artist: d.artist })) continue;
      if (payload.title !== undefined) d.trackTitle = updated.title;
      if (payload.artist !== undefined) d.artist = updated.artist;
      if (payload.genre !== undefined) d.genre = updated.genre;
      if (payload.camelotKey !== undefined) {
        d.camelotKey = updated.camelotKey;
        // ALC-234 : libellé lisible dérivé de la clé (table CAMELOT_LABELS, source unique).
        d.camelotLabel = camelotLabelFromKey(updated.camelotKey);
      }
      if (payload.bpm !== undefined && updated.bpm > 0) {
        // effectiveBpm est un $derived recalculé immédiatement avec le pitchPercent actuel.
        d.baseBpm = updated.bpm;
      }
    }
    // ALC-233/245 : le genre d'une platine a pu changer (édition des tags en Librairie) → on ré-évalue
    // la détection automatique du profil OST (le verrou manuel du DJ reste respecté).
    this.syncStyleProfileFromLoadedDecks();
    return updated;
  }

  private _autoRaf = 0;
  private _autoStart = 0;
  private _autoDur = 0;
  private _autoFromCross = 50;
  private _autoToCross = 100;
  private _autoOut: DeckId = 'A';
  private _autoIn: DeckId = 'B';
  private _autoInLowStart = 0;
  private _autoMashup = false;

  /** Durée exacte de l'auto-transition (s) : bars × 4 × 60 / BPM effectif de la platine maître, repli 120 BPM. */
  autoMixDuration = $derived(
    this.autoMixActive && this._autoDur > 0 ? this._autoDur : 0
  );

  setAutoMixBars(bars: 8 | 16) {
    if (!this.autoMixActive) this.autoMixBars = bars;
  }

  /** Lance l'AUTO-MIX : transition assistée du crossfader + Bass-Swap sur les LOW EQ + pitch glide. */
  startAutoMix(bars: 8 | 16, direction: 'A_TO_B' | 'B_TO_A') {
    this.cancelAutoMix();
    const outId: DeckId = direction === 'A_TO_B' ? 'A' : 'B';
    const inId: DeckId = direction === 'A_TO_B' ? 'B' : 'A';
    const outDeck = this.getDeck(outId);
    const inDeck = this.getDeck(inId);
    if (!outDeck.filePath || !inDeck.filePath || !this.getPlayer(outId) || !this.getPlayer(inId)) return;
    const masterBpm = outId === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const duration = bars * 4 * (60 / (masterBpm > 0 ? masterBpm : 120));
    this.autoMixBars = bars;
    this.autoMixDirection = direction;
    this.autoMixProgress = 0;
    this.autoBassA = 0;
    this.autoBassB = 0;
    this._autoOut = outId;
    this._autoIn = inId;
    this._autoFromCross = this.crossfader;
    // ALC-190-3 : mashup complémentaire (voix seule vs instrumentale) → cible 50/50, jamais mono,
    // jamais de mutation des stems du DJ ; sinon transition standard vers la platine entrante.
    this._autoMashup = isComplementaryMashup(this.deckA, this.deckB);
    this.autoMashupActive = this._autoMashup;
    this._autoToCross = resolveAutoMixTarget(this._autoMashup, direction);
    this._autoInLowStart = inDeck.lowEqDb;
    this._autoDur = duration;
    this._autoStart = performance.now();
    this.autoMixActive = true;
    const tick = (now: number) => {
      if (!this.autoMixActive) return;
      const p = Math.min(1, Math.max(0, (now - this._autoStart) / this._autoDur));
      this.stepAutoMix(p);
      if (p >= 1) { this.finishAutoMix(); return; }
      this._autoRaf = requestAnimationFrame(tick);
    };
    this._autoRaf = requestAnimationFrame(tick);
  }

  private stepAutoMix(p: number) {
    // 1) Crossfader Master : déplacement fluide vers la platine cible (0 pour A, 100 pour B).
    this.crossfader = this._autoFromCross + (this._autoToCross - this._autoFromCross) * p;
    // 2) Bass-Swap : coupe progressive du grave sortant, neutralisation du grave entrant, puis restauration.
    const inn = this.getDeck(this._autoIn);
    // ALC-190-3 : en mashup complémentaire, PAS de Bass-Swap → on garde le grave de la platine
    // instrumentale pour que l'acapella se pose dessus en continu (fusion 50/50).
    if (!this._autoMashup) {
      const OUT_CUT = -20; // atténuation profonde (évite annulation de phase / surcharge sub-bass)
      const ATTACK = 0.45; // pleine coupe atteinte à 45 % du parcours
      const RESTORE = 0.9; // restauration propre dès que le volume sortant est coupé
      const outCut = p < RESTORE ? Math.round(Math.min(1, p / ATTACK) * OUT_CUT * 10) / 10 : 0;
      const inTotalZero = Math.round(-this._autoInLowStart * Math.min(1, p / ATTACK) * 10) / 10; // grave entrant → 0.0 dB
      if (this._autoOut === 'A') { this.autoBassA = outCut; this.autoBassB = inTotalZero; }
      else { this.autoBassB = outCut; this.autoBassA = inTotalZero; }
    }
    // 3) Pitch glide : pendant la première moitié, glisse le pitch entrant vers le tempo maître si écart ≤ 6 %.
    const masterBpm = this._autoOut === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const targetPitch = Number((computeNormalizedTempoRatio(inn.baseBpm || 120, masterBpm).ratio - 1) * 100)
    if (Math.abs(targetPitch - inn.pitchPercent) <= 6) {
      inn.pitchPercent = Number((inn.pitchPercent + (targetPitch - inn.pitchPercent) * Math.min(1, p / 0.5)).toFixed(2));
    }
    this.autoMixProgress = p;
  }

  private finishAutoMix() {
    this.autoBassA = 0;
    this.autoBassB = 0;
    cancelAnimationFrame(this._autoRaf);
    this.autoMixActive = false;
    this.autoMashupActive = false;
    this.autoMixProgress = 0;
  }

  /** Arrêt immédiat : restaure l'EQ grave et stoppe l'automate (appelé sur intervention manuelle du DJ). */
  cancelAutoMix() {
    const wasActive = this.autoMixActive;
    if (this._autoRaf) cancelAnimationFrame(this._autoRaf);
    this.autoBassA = 0;
    this.autoBassB = 0;
    this.autoMixActive = false;
    this.autoMashupActive = false;
    this.autoMixProgress = 0;
    void wasActive;
  }

  // ── ALC-171 : pré-écoute audio locale UNIFIÉE — read_audio_file_bytes → Blob URL ──
  /** Chemin du fichier actuellement en pré-écoute (source de vérité pour l'icône ▶/❚❚). */
  previewPath = $state<string | null>(null);
  previewKey = $state<string | null>(null);
  private _previewAudio: HTMLAudioElement | null = null;
  private _previewUrl: string | null = null;

  isPreviewingFile(path: string): boolean {
    return this.previewPath === path && !!this._previewAudio;
  }

  stopFilePreview() {
    if (this._previewAudio) {
      this._previewAudio.pause();
      this._previewAudio = null;
    }
    if (this._previewUrl) {
      URL.revokeObjectURL(this._previewUrl);
      this._previewUrl = null;
    }
    this.previewPath = null;
    this.previewKey = null;
  }

  /**
   * Prée-écoute une piste locale via le pipeline éprouvé read_audio_file_bytes → Blob URL
   * (mimeFromPath), comme Player.ts — évite le blocage asset:// / CORS de WebView2.
   * Bascule (stop) si le même fichier est déjà en lecture ; révocation de l'ancienne URL blob.
   */
  async toggleFilePreview(filePath: string, key: string | null = null) {
    if (this.isPreviewingFile(filePath)) {
      this.stopFilePreview();
      return;
    }
    this.stopFilePreview();
    try {
      const bytes: number[] = await audioIpc.readAudioFileBytes(filePath);
      const mime = mimeFromPath(filePath);
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
      const audio = new Audio(url);
      audio.volume = 0.8;
      audio.addEventListener('ended', () => this.stopFilePreview());
      audio.addEventListener('error', () => {
        console.error('[Pré-écoute] décodage impossible :', filePath);
        this.stopFilePreview();
      });
      this._previewUrl = url;
      this._previewAudio = audio;
      this.previewPath = filePath;
      this.previewKey = key;
      try {
        await audio.play();
      } catch (err) {
        console.error('[Pré-écoute] lecture impossible :', filePath, err);
        this.stopFilePreview();
      }
    } catch (err) {
      console.error('[Pré-écoute] lecture des octets impossible :', filePath, err);
    }
  }
  /** ALC-480 : Wave Studio est la vue d'ouverture — le Beatgrid n'est plus proposé. */
  centerView = $state<CenterView>('wave_studio');
  /** ALC-191-1 : mémorise la vue centrale active AVANT l'ouverture du guide Mashup. */
  previousCenterView = $state<CenterView>('camelot');

  /**
   * ALC-489 : POINT DE PASSAGE UNIQUE de la vue centrale.
   * L'ancien Beatgrid n'est plus atteignable : toute demande de `beatgrid` devient `wave_studio`.
   * Un seul endroit à corriger, et aucune vue ne peut plus y retomber par un chemin oublié.
   */
  private _vueCentraleSure(v: CenterView): CenterView {
    return v === 'beatgrid' ? 'wave_studio' : v;
  }

  /** ALC-191-1 : ouvre/ferme le guide Mashup — la fermeture restaure exactement la vue précédente. */
  toggleMashupGuide() {
    const r = guideTransition(this.centerView, this.previousCenterView);
    // ALC-489 : la vue mémorisée AVANT le guide peut être l'ancien Beatgrid — on la filtre aussi.
    this.previousCenterView = this._vueCentraleSure(r.memorize);
    this.centerView = this._vueCentraleSure(r.view);
  }
  /** ALC-191-1 : ferme l'aide et bascule directement sur l'onglet demandé. */
  openTabFromGuide(tab: 'camelot' | 'wave_studio' | 'library' | 'stems') {
    // ALC-489 : plus d'appel à l'auto-profil du Beatgrid — l'atelier n'existe plus dans le parcours.
    this.centerView = this._vueCentraleSure(tab);
  }

  /** ALC-206-2 : écart signé du dernier pas de Barillet (+1 suivant / -1 précédent / écart court d'un rivet), source de la synchro roue ↔ chariot central. */
  moduleStepDelta = $state(0);

  /** ALC-206-2 : efface l'écart après la course mécanique (les roues/chariot ont déjà capturé la direction). */
  private _stepResetTimer: ReturnType<typeof setTimeout> | null = null;
  private _publishStepDelta(delta: number) {
    this.moduleStepDelta = delta;
    if (this._stepResetTimer) clearTimeout(this._stepResetTimer);
    this._stepResetTimer = setTimeout(() => {
      this.moduleStepDelta = 0;
    }, 430);
  }

  /** ALC-205-1 : Barillet Horloger — cran suivant (bouclage 06 → 01). */
  nextCenterModule() {
    const next = nextCenterModuleId(this.centerView);
    this._publishStepDelta(computeModuleStepDelta(this.centerView, next));
    this.centerView = this._vueCentraleSure(next);
  }
  /** ALC-205-1 : cran précédent (bouclage 01 → 06). */
  prevCenterModule() {
    const next = prevCenterModuleId(this.centerView);
    this._publishStepDelta(computeModuleStepDelta(this.centerView, next));
    this.centerView = this._vueCentraleSure(next);
  }
  /** ALC-205-1 : accès direct à un module précis (rivets / raccourcis clavier). */
  setCenterModule(id: CenterModuleId) {
    const next = setCenterModuleId(this.centerView, id);
    this._publishStepDelta(computeModuleStepDelta(this.centerView, next));
    this.centerView = this._vueCentraleSure(next);
  }

  // ── ALC-213 : RACK FX — état réactif + synchronisation immédiate vers le Player ──
  fxRack: FxRackState = $state(defaultFxRackState());

  private _fxTimer: ReturnType<typeof setInterval> | null = null;

  /** Applique l'état fxRack au(x) Player(s) ciblé(s) par le routage A / B / MASTER (chacun avec son BPM). */
  syncFxToPlayers() {
    const d = this.fxRack.deck;
    const bypass = defaultFxRackState();
    if (d === 'A') {
      this.getPlayer('A')?.applyFxRack(this.fxRack, this.effectiveBpmA);
      this.getPlayer('B')?.applyFxRack(bypass, this.effectiveBpmB);
    } else if (d === 'B') {
      this.getPlayer('B')?.applyFxRack(this.fxRack, this.effectiveBpmB);
      this.getPlayer('A')?.applyFxRack(bypass, this.effectiveBpmA);
    } else {
      this.getPlayer('A')?.applyFxRack(this.fxRack, this.effectiveBpmA);
      this.getPlayer('B')?.applyFxRack(this.fxRack, this.effectiveBpmB);
    }
  }

  /** Cible de routage DSP (deck + stem). */
  setFxTarget(deck: FxDeckTarget, stemTarget: FxStemTarget) {
    this.fxRack.deck = deck;
    this.fxRack.stemTarget = stemTarget;
    this.syncFxToPlayers();
  }

  /** Active / désactive un slot d'effet. */
  toggleFxSlot(slot: 'slot1' | 'slot2' | 'slot3') {
    const s = this.fxRack[slot] as { active: boolean };
    s.active = !s.active;
    this.syncFxToPlayers();
  }

  /** Met à jour les paramètres d'un slot (fusion partielle) et l'AUTO-ACTIVE si un réglage est touché. */
  setFxSlot(
    slot: 'slot1' | 'slot2' | 'slot3',
    partial: Record<string, number | string | boolean>
  ) {
    const s = this.fxRack[slot] as { active: boolean } & object;
    Object.assign(s as object, partial as object);
    // ALC-217 : régler un curseur dans un slot inactif l'enclenche automatiquement (jamais de curseur « mort »).
    s.active = true;
    this.syncFxToPlayers();
  }

  /** Lance / arrête l'enregistrement du flux traité et capture le blob URL + nom d'export. */
  setFxRecording(active: boolean) {
    const players = [this.getPlayer('A'), this.getPlayer('B')].filter((p): p is Player => !!p);
    if (active) {
      players.forEach((p) => p.startFxRecording());
      this.fxRack.isRecordingFx = true;
      this.fxRack.fxRecordingDurationSec = 0;
      if (this._fxTimer) clearInterval(this._fxTimer);
      this._fxTimer = setInterval(() => {
        this.fxRack.fxRecordingDurationSec += 0.1;
      }, 100);
    } else {
      players.forEach((p) => p.stopFxRecording());
      if (this._fxTimer) {
        clearInterval(this._fxTimer);
        this._fxTimer = null;
      }
      const url = players.find((p) => p.getLastFxRecordingUrl())?.getLastFxRecordingUrl() ?? null;
      this.fxRack.lastRecordedFxBlobUrl = url;
      this.fxRack.lastRecordedFxName = url ? fxRecordingFileName(this.fxRack.deck, this.fxRack.livePadIndex) : null;
      this.fxRack.isRecordingFx = false;
    }
  }

  /** Prépare l'envoi de la dernière capture vers un Pad du Mix Live (0..7). */
  sendLastFxRecordingToLivePad(padIndex?: number) {
    this.fxRack.livePadIndex = padIndex == null ? (this.fxRack.livePadIndex ?? 0) : clampLivePadIndex(padIndex);
    if (this.fxRack.lastRecordedFxBlobUrl) {
      this.fxRack.lastRecordedFxName = fxRecordingFileName(this.fxRack.deck, this.fxRack.livePadIndex);
    }
  }

  /** ALC-215 : réinitialise le Rack FX (3 slots en bypass / état par défaut) SANS toucher aux stems ni à la lecture. */
  resetFxRack() {
    this.fxRack = defaultFxRackState();
    this.syncFxToPlayers();
  }
  isAnalyzing = $state<boolean>(false);
  /** Indicateur d'analyse MIR en cours sur l'un des deux platines (Deck A ou B). */
  anyAnalyzing = $derived(this.deckA.isAnalyzing || this.deckB.isAnalyzing);

  // ALC-146 : segments sonores par platine en $state.raw<TrackSegment[]> — tableaux volumineux
  // (RMS 3 bandes + tempo/clé locaux) hors du proxy profond pour zéro overhead d'observation.
  deckSegmentsA = $state.raw<TrackSegment[]>([]);
  deckSegmentsB = $state.raw<TrackSegment[]>([]);
  /** ALC-146 : sélecteur de calque de la waveform — 'tempo' (dérive locale) ou 'camelot' (clés locales). */
  beatgridOverlayMode = $state<'tempo' | 'camelot'>('tempo');
  // ALC-224 : sélecteur des 2 espaces télémétriques dédiés sous les waveforms (COURBE TEMPO / CLÉ).
  beatgridTelemetryMode = $state<'tempo' | 'key'>('tempo');
  setBeatgridTelemetryMode(m: 'tempo' | 'key') {
    this.beatgridTelemetryMode = m;
  }
  toggleBeatgridTelemetryMode() {
    this.beatgridTelemetryMode = this.beatgridTelemetryMode === 'tempo' ? 'key' : 'tempo';
  }

  // ALC-102-1 : télémétrie VU temps réel (RMS / Peak en dBFS) par platine.
  rmsDbA = $state(-20);
  peakDbA = $state(-20);
  rmsDbB = $state(-20);
  peakDbB = $state(-20);
  isClipping = $state(false);
  /** ALC-324 : crête pleine échelle détectée sur le signal RÉEL de chaque platine (voyant matériel). */
  clippedA = $state(false);
  clippedB = $state(false);

  setLevels(id: DeckId, rmsDb: number, peakDb: number, clipped = false) {
    // ALC-324 : le niveau vient du signal RÉELLEMENT joué (`Player.read()` — analyseur post-fader) ;
    // la saturation est celle de la crête vraie, pas une déduction sur le niveau moyen.
    if (id === 'A') {
      this.rmsDbA = rmsDb;
      this.peakDbA = peakDb;
      this.clippedA = !!clipped;
    } else {
      this.rmsDbB = rmsDb;
      this.peakDbB = peakDb;
      this.clippedB = !!clipped;
    }
    this.isClipping = this.clippedA || this.clippedB || this.peakDbA >= 0 || this.peakDbB >= 0;
  }

  resetLevels(id: DeckId) {
    // Retour au repos : aiguilles en butée gauche, aucun voyant figé (fin de lecture / de séquence).
    // ALC-326 : le repos est la BUTÉE GAUCHE DE L'ÉCHELLE (`METER_REST_DB`), pas une valeur arbitraire
    // (-20 servait aussi de plancher d'affichage et écrasait la musique écoutée à niveau modéré).
    this.setLevels(id, METER_REST_DB, METER_REST_DB, false);
    this.isClipping = this.clippedA || this.clippedB || this.peakDbA >= 0 || this.peakDbB >= 0;
  }

  /**
   * ALC-328 : mode de REPLI de la voix secondaire (exposé à l'UI/télémétrie). `aligned` = voix
   * calée ; `instrumental-breath` = respiration instrumentale ménagée (le chant de la titulaire
   * n'est PAS prolongé) ; `owner-fill` = comblement borné, dernier recours.
   */
  vocalFallbackMode = $state<VocalFallbackMode>('aligned');

  /**
   * ALC-328 : lissage/enrobage du vocal d'une platine — applique la spec PURE au `Player` (passe-bas
   * doux + léger surcroît de réverbération) et mémorise l'état. Idempotent, réversible, et TOUJOURS
   * relâché en fin de séquence (`releaseSequenceModulations`).
   */
  setVocalPolish(id: DeckId, on: boolean, reinforced = false, stretchRate = 1) {
    this._vocalPolish[id] = !!on;
    this.getPlayer(id)?.setVocalPolish(!!on, reinforced, stretchRate);
  }

  /** ALC-328 : le lissage vocal est-il actif sur cette platine ? (diagnostic / tests) */
  vocalPolishActive(id: DeckId): boolean {
    return this._vocalPolish[id] === true;
  }

  /** ALC-328 : retire le lissage vocal des deux platines (retour au nominal strict). */
  releaseVocalPolish() {
    for (const id of ['A', 'B'] as DeckId[]) {
      if (this._vocalPolish[id]) this.setVocalPolish(id, false);
    }
  }

  effectiveBpmA = $derived(computeEffectiveBpm(this.deckA.baseBpm, this.deckA.pitchPercent));
  effectiveBpmB = $derived(computeEffectiveBpm(this.deckB.baseBpm, this.deckB.pitchPercent));
  /**
   * ALC-479 (v3) — L'HORLOGE MAÎTRE, UNE SEULE.
   *
   * La grille, le compteur M01.1, la tête de lecture et le CLIC doivent battre le MÊME tempo. Jusqu'ici
   * le CLIC lisait `effectiveBpmA` (le tempo de la platine) pendant que la grille lisait le tempo maître
   * du montage : deux horloges pour un seul écran, et un métronome qui pouvait battre à côté de la règle.
   * Cette valeur est la seule source : partition écrite d'abord, sinon la mesure de la platine A.
   */
  masterBpmNow = $derived(
    this.activeArrangementScore?.masterBpm && this.activeArrangementScore.masterBpm > 0
      ? this.activeArrangementScore.masterBpm
      : this.effectiveBpmA > 0
        ? this.effectiveBpmA
        : 120
  );

  /**
   * ALC-428 — CLÔTURE DE PARTITION : la portée est finie ou plus rien ne joue. On ne coupe plus le son
   * d'un coup : la clôture APPLIQUE LE FONDU (`ARRANGEMENT_FADE_OUT_SEC`), arrête l'enregistrement
   * APRÈS ce fondu (le fichier se termine en musique) et ne rend la main qu'ensuite. `partitionEnded`
   * reste levé pour que la console propose de rejouer.
   */
  arrangementEnding = $state(false);
  partitionEnded = $state(false);
  private _arrEndTimer: number | undefined;

  /**
   * ALC-426 — BPM RÉELLEMENT JOUÉ par la partition, figé au lancement. Le BPM EFFECTIF d'une platine est
   * une donnée vivante (l'analyseur de grille peut réécrire `baseBpm` en cours de lecture) : l'afficheur
   * sautait alors de 163,0 à 172,4 BPM sans qu'une seconde d'audio ait changé. Ces valeurs sont ce qui
   * sonne ; elles ne servent QUE l'affichage.
   */
  private _arrLockedBpmA = 0;
  private _arrLockedBpmB = 0;
  private _arrLockedOctaveB = 1;

  /**
   * La partition est-elle en SESSION (lecture, démarrage en vol ou pause) ? Critère du verrou
   * d'affichage. ALC-428 : une PAUSE ne rouvre plus la porte au saut — la valeur affichée reste celle
   * qui sonnera à la reprise, et le verrou ne tombe qu'à l'arrêt ou au retour au départ.
   */
  get arrangementDisplayActive(): boolean {
    return this.arrangementScorePlaying || this.startingArrangement || this._pausedScore !== null;
  }

  /** BPM verrouillé d'une platine (`null` hors partition : rien à tenir). */
  lockedBpmFor(id: DeckId): number | null {
    if (!this.arrangementDisplayActive) return null;
    const locked = id === 'B' ? this._arrLockedBpmB : this._arrLockedBpmA;
    return locked > 0 ? locked : null;
  }

  /**
   * BPM AFFICHÉ d'une platine : la mesure tant qu'elle ne contredit pas ce qui sonne, la valeur
   * verrouillée pendant la lecture — loi pure `stableTempoDisplay`, donc testable sans store.
   */
  bpmDisplayFor(id: DeckId): number {
    const incoming = id === 'B' ? this.effectiveBpmB : this.effectiveBpmA;
    return stableTempoDisplay({
      incoming,
      held: this.lockedBpmFor(id),
      playing: this.arrangementDisplayActive,
    });
  }

  /** Origine du BPM affiché — l'infobulle la nomme, jamais une couleur seule. */
  get bpmDisplaySourceA(): 'mesure' | 'verrouille' {
    return this.bpmDisplayFor('A') === this.effectiveBpmA ? 'mesure' : 'verrouille';
  }

  get bpmDisplaySourceB(): 'mesure' | 'verrouille' {
    return this.bpmDisplayFor('B') === this.effectiveBpmB ? 'mesure' : 'verrouille';
  }

  /** ALC-426 : facteur d'octave AFFICHÉ de B — même verrou que le tempo pendant la lecture. */
  get octaveFactorDisplayB(): number {
    if (!this.arrangementDisplayActive) return this.bpmOctaveB?.octaveFactor ?? 1;
    return this._arrLockedOctaveB > 0 ? this._arrLockedOctaveB : this.bpmOctaveB?.octaveFactor ?? 1;
  }

  /** Écart de BPM calculé réactivement entre Deck B et Deck A — sur les BPM EFFECTIFS, normalisé octave. */
  bpmDelta = $derived(effectiveBpmDelta(this.effectiveBpmA, this.effectiveBpmB));
  isBpmLocked = $derived(Math.abs(this.bpmDelta) <= 0.15);

  /**
   * ALC-325 : cohérence d'octave du Deck B face au Deck A — le BPM brut du titre peut être hors
   * octave (×1,5 / ×2 / ÷2, ex. 163,0 face à 96,2) : cette dérivée porte le BPM RÉELLEMENT utilisé
   * après repli, le facteur appliqué et le rapport croisé lisible, pour que la télémétrie, le Beatgrid
   * et le moteur lisent la MÊME valeur (aucun écart artificiel de 2× à l'écran).
   */
  bpmOctaveB = $derived(
    this.deckA.filePath && this.deckB.filePath && this.deckB.baseBpm > 0
      ? octaveCoherence({ referenceBpm: this.effectiveBpmA, candidateBpm: this.deckB.baseBpm })
      : null
  );

  // ALC-143 : conflit harmonique réactif (source unique harmony.ts) + mode Smart Filter.
  private harmonyRel = $derived(
    relationFrom(
      this.deckA.filePath ? parseCamelot(this.deckA.camelotKey) : null,
      this.deckB.filePath ? parseCamelot(this.deckB.camelotKey) : null
    )
  );
  isHarmonyDissonant = $derived(!!this.harmonyRel && !this.harmonyRel.rel && this.harmonyRel.ring >= 3);
  smartFilterActive = $state(false);
  /** Réduction auto (dB) appliquée aux graves & médiums tant que Smart Filter actif + clés incompatibles. */
  smartFilterDb = $derived(this.smartFilterActive && this.isHarmonyDissonant ? -6 : 0);
  toggleSmartFilter() {
    this.smartFilterActive = !this.smartFilterActive;
  }

  getDeck(id: DeckId): DeckState {
    return id === 'A' ? this.deckA : this.deckB;
  }

  // ALC-142 : registre des lecteurs (BeatgridView accède aux Player pour hot cues / loops / phase).
  private _players: Record<DeckId, Player | null> = { A: null, B: null };
  /** ALC-193-1 : verrou anti-réentrance du chargement stems (évite 2 décodages de 250 Mo simultanés). */
  private _loadingStems: Record<DeckId, Promise<void> | null> = { A: null, B: null };
  /** ALC-196 : handle requestAnimationFrame de l'automate « entrée vocale auto ». */
  private _mashupRaf = 0;
  /** ALC-231 : handle requestAnimationFrame (60 fps) du Dynamic Orchestral Ducking. */
  private _ostDuckRaf = 0;
  /** ALC-237 : handle requestAnimationFrame du Phrase-Synced Vocal Slicing (seek aux frontières). */
  private _sliceRaf = 0;
  /** ALC-246-2 : handle requestAnimationFrame du fondeur de respiration OST (THÈME OST SOLO). */
  private _breathRaf = 0;
  private _lastBreathIn = false;
  /** ALC-269 : handle requestAnimationFrame (60 fps) de l'exécution de partition. */
  private _arrangementRaf = 0;
  /** ALC-368 : mutes DICTÉS par le repère courant du Rouleau — l'autorité finale des gains. */
  private _arrangementMutes: Record<DeckId, Partial<Record<StemName, boolean>>> = { A: {}, B: {} };
  /**
   * ALC-472 — L'ÉTAT QUI SONNE, par registre. Incident du 22 déc. 10h07 : la voix B portait un badge
   * MUET alors qu'elle s'entendait. Le badge lisait le mute MANUEL (`deck.stemMutes`), l'audio obéissait
   * à la couche EFFICACE (mute manuel, verrou vocal, veto de la partition, veto de phrase, override DJ).
   * Deux vérités pour un même bouton : celle qui compte est celle du gain réellement appliqué, et c'est
   * elle qu'on mémorise ici — le seul écrivain des gains de stems est `applyStemMutes`.
   */
  soundingMutes = $state<Record<DeckId, Partial<Record<StemName, boolean>>>>({ A: {}, B: {} });
  /** Vrai si le registre est RÉELLEMENT silencieux en ce moment (gain effectif nul). */
  soundingStemMute(id: DeckId, stem: StemName): boolean {
    return this.soundingMutes[id]?.[stem] === true;
  }
  /** ALC-433 : derniers segments de parole publiés — VÉRITÉ NON RÉACTIVE relue par `applyStemMutes`,
   *  exactement comme `_arrangementMutes` l'est pour les repères du Rouleau. */
  private _vocalSegments: Record<DeckId, VocalSegment[]> = { A: [], B: [] };
  /** ALC-433 : automate 60 fps du franchissement de phrase — handle, et clé du dernier état observé
   *  par platine (l'idempotence par clé évite de relancer une rampe à chaque trame). */
  private _vocalSegRaf = 0;
  private _vocalSegFrameKey: Record<DeckId, string> = { A: '', B: '' };
  /** ALC-315 : jeton de lancement — incrémenté à chaque démarrage ET à chaque annulation, de sorte
   *  qu'une préparation en vol ne puisse jamais terminer un lancement déjà annulé. */
  private _arrLaunchGen = 0;
  private _pausedScore: { score: MashupArrangementScore; pathA: string | null; pathB: string | null; a: number; b: number; waitingB: boolean } | null = null;
  /** ALC-311 : entrée différée de la platine B (mesures d'intro de A avant son `entryBar`). */
  private _arrBEntryTimer: number | undefined;
  /** ALC-269 : dernier état résolu appliqué (évite de re-muter les mêmes stems à chaque trame). */
  private _arrAppliedKey = '';
  /**
   * ALC-317 : branche la trace du moteur d'un Player sur l'anneau de diagnostic du store. Indispensable
   * ici (et pas seulement dans `ensureDeckPlayer`) parce que les platines créent leur Player de leur
   * côté (`DeckA/DeckB.svelte` → `registerPlayer`) : sans ce branchement, les traces `play`/`playStems`
   * n'existeraient qu'en console — invisible dans une application Tauri.
   */
  private wirePlayerTrace(p: Player) {
    p.onTrace = (line: string, isError = false) => {
      this.arrangementTrace = pushArrangementTrace(this.arrangementTrace, isError ? `⚠ ${line}` : line);
      arrangementTraceLog(line, isError);
    };
  }
  registerPlayer(id: DeckId, p: Player | null) {
    this._players[id] = p;
    if (p) this.wirePlayerTrace(p);
  }
  /**
   * ALC-505 — les mutes DÉCIDÉS À LA MAIN, par platine. Alimenté par les seuls gestes utilisateur
   * (toggleStemMute, consoleState) ; lu par les automates de sections via `appliquerBedSection`.
   */
  private _mutesManuels: Record<DeckId, Partial<Record<string, boolean>>> = { A: {}, B: {} };

  /** Enregistre (ou efface) un mute manuel — point d'entrée unique des gestes utilisateur. */
  noterMuteManuel(id: DeckId, stem: StemName, muted: boolean): void {
    if (muted) this._mutesManuels[id][stem] = true;
    else delete this._mutesManuels[id][stem];
  }

  /** Les mutes manuels courants d'une platine (lecture seule pour les automates). */
  get mutesManuels(): Record<DeckId, Partial<Record<string, boolean>>> { return this._mutesManuels; }

  /** ALC-511 : le registre armé en solo sur chaque platine (null si aucun solo). Écrit par la console. */
  private _soloArme: Record<DeckId, StemName | null> = { A: null, B: null };

  get soloArme(): Record<DeckId, StemName | null> { return this._soloArme; }

  setSoloArme(id: DeckId, stem: StemName | null): void { this._soloArme[id] = stem; }

  /**
   * ALC-511 — LA CAUSE D'UN MUTE, pour l'affichage live. Lecture seule, aucune écriture d'état :
   * l'appeler à chaque trame ne relance ni rampe ni seek.
   */
  raisonMute(id: DeckId, stem: StemName): RaisonMute {
    const d = this.getDeck(id);
    const solo = this._soloArme[id];
    const segs = this._vocalSegments[id] ?? [];
    const seg = segs.length ? vocalSegmentAt(segs, d.elapsedSeconds || 0) : null;
    return raisonMuteStem({
      mute: !!d.stemMutes[stem],
      soloArme: solo !== null && solo !== stem,
      manuel: this._mutesManuels[id][stem] === true,
      phraseCoupee: stem === 'vocals' && seg?.muted === true,
    });
  }

  /** ALC-511 : code compact (« S· », « M· », « P· », « A· ») et phrase de cause pour l'infobulle. */
  raisonMuteCode(id: DeckId, stem: StemName): string { return RAISON_MUTE_CODE[this.raisonMute(id, stem)]; }
  raisonMuteTexte(id: DeckId, stem: StemName): string { return RAISON_MUTE_TEXTE[this.raisonMute(id, stem)]; }

  getPlayer(id: DeckId): Player | null { return this._players[id]; }

  /** ALC-193-1 : crée/adopte le Player d'une platine (sans lecture) — utilisé pour le pré-chauffage. */
  ensureDeckPlayer(id: DeckId): Player {
    let p = this.getPlayer(id);
    if (!p) {
      p = new Player(id);
      // ALC-317 : les traces du MOTEUR (play/playStems : chemin choisi, stems démarrés, rejets)
      //    remontent dans le même anneau que celles du store — donc visibles dans l'interface.
      this.wirePlayerTrace(p);
      p.onTime = (c) => this.syncPlayback(id, c, 0);
      p.onDuration = (d) => this.syncPlayback(id, 0, d);
      this.registerPlayer(id, p);
    }
    return p;
  }

  // ALC-142 : hot cues (4) — poser / rappeler des positions temporelles.
  setHotCue(id: DeckId, idx: number) {
    this.getDeck(id).hotCues[idx] = Number(this.getDeck(id).elapsedSeconds.toFixed(2));
  }
  clearHotCue(id: DeckId, idx: number) { this.getDeck(id).hotCues[idx] = -1; }
  recallHotCue(id: DeckId, idx: number) {
    const d = this.getDeck(id);
    if (d.hotCues[idx] >= 0) this.getPlayer(id)?.seek(d.hotCues[idx]);
  }
  // ALC-142 : auto-loop quantifié (T_beat = 60 / BPM effectif) via le Player.
  setLoop(id: DeckId, beats: number | null) {
    const d = this.getDeck(id);
    d.loopBeats = beats;
    const p = this.getPlayer(id);
    if (!p) return;
    if (beats) p.setQuantizedLoop(beats, id === 'A' ? this.effectiveBpmA : this.effectiveBpmB);
    else p.clearLoop();
  }
  // ALC-142 : édition de grille.
  nudgeGrid(id: DeckId, ms: number) {
    const d = this.getDeck(id);
    d.gridOffsetMs = Math.round((d.gridOffsetMs || 0) + ms);
  }
  anchorGrid(id: DeckId) {
    this.getDeck(id).gridOffsetMs = Math.round(this.getDeck(id).elapsedSeconds * 1000);
  }
  // ALC-142 : correcteur d'octave de grille (÷2 / ×2) — double/halve la résolution rythmique de la grille.
  octaveGrid(id: DeckId, factor: 0.5 | 2) {
    const d = this.getDeck(id);
    const v = Math.max(0.25, Math.min(4, (d.gridOctave || 1) * factor));
    d.gridOctave = v === 1 ? 1 : Math.round(v * 100) / 100;
  }
  // ALC-142/ALC-212 : ALIGNER TEMPO & PHASE — deck B calé sur deck A (pitch + position),
  // via le helper unique de normalisation d'octave BPM (×2 / ÷2) avant de poser le playbackRate.
  alignTempoAndPhase() {
    const bpmA = this.effectiveBpmA;
    const baseB = this.deckB.baseBpm || 120;
    const norm = computeNormalizedTempoRatio(baseB, bpmA);
    this.deckB.pitchPercent = Number(((norm.ratio - 1) * 100).toFixed(2));
    // ALC-248-3 : pendant un AUTO-MASHUP OST actif, conserver l'offset d'alignement vocal
    // (vocalStartSeconds − ostEntrySeconds) au lieu de remettre deckB sur deckA (00:00).
    const mls = this.mashupLaunchState;
    if ((mls.mode === 'playing' || mls.mode === 'auto-vocal-wait') && this.ostPlan) {
      const off = mls.vocalStartSeconds ?? this.ostPlan.vocalVerseSeconds;
      const base = Math.max(0, this.deckA.elapsedSeconds - this.ostPlan.ostEntrySeconds + off);
      // ALC-251-3 : phasage rythmique fin (±0.5 temps sur la grille de A) — l'offset STRUCTUREL
      // est préservé, deckB n'est JAMAIS ramené à 00:00 pendant un automate Auto-Mashup actif.
      const beatA = 60 / Math.max(1, bpmA > 0 ? bpmA : 120);
      this.deckB.elapsedSeconds = Math.round(base / beatA) * beatA;
    } else {
      // ALC-318 : ancrage sur le DOWNBEAT RÉEL — le Temps 1 de B tombe PILE sur celui de A, en
      // partant du premier transitoire percussif de chaque platine (`firstDownbeatSeconds`, à défaut
      // l'ancrage de grille) et non de 0,000 s : le silence d'encodage initial (60–80 ms) décalait
      // sinon tout le duo d'une fraction de temps.
      const beatB = 60 / Math.max(1, (this.effectiveBpmB > 0 ? this.effectiveBpmB : bpmA > 0 ? bpmA : 120));
      const aligned = alignPhaseOnDownbeat({
        positionA: this.deckA.elapsedSeconds,
        firstBeatA: firstBeatSecOf(this.deckA),
        firstBeatB: firstBeatSecOf(this.deckB),
        beatSecB: beatB,
      });
      this.deckB.elapsedSeconds = aligned;
      // Déplacement sans couper le son (mêmes fonctions que les hot cues / Retour Calage).
      this.getPlayer('B')?.seek(aligned);
    }
  }

  /**
   * ALC-318 : Beat Nudge de la **Platine B** — décale sa phase de `beats` temps (±1 temps = 60/BPM
   * secondes) sans interrompre la lecture. Sert à rattraper en un clic une entrée vocale en levée
   * (anacrouse) : le tempo maître sert de référence pendant une partition, sinon le tempo effectif
   * de B.
   */
  nudgeDeckBPhaseBeats(beats: number) {
    if (!Number.isFinite(beats) || beats === 0) return;
    const bpm =
      this.arrangementScorePlaying && this._arrMasterBpm > 0 ? this._arrMasterBpm : this.effectiveBpmB;
    const beatSec = 60 / Math.max(1, bpm > 0 ? bpm : 120);
    const d = this.deckB;
    const target = nudgePhaseSeconds(d.elapsedSeconds || 0, beats, beatSec, d.durationSeconds || 0);
    d.elapsedSeconds = target;
    this.getPlayer('B')?.seek(target); // seek échantillon-près : transport conservé, aucun son coupé
    this.traceArrangement('beat nudge', (beats > 0 ? '+1' : '-1') + ' temps → B @ ' + target.toFixed(3) + 's');
  }

  /** ALC-253-3 : Beat Nudge ±1 temps — décale INSTANTANÉMENT la position de la platine vocale
   * (±1 beat = 60/BPM s) sans interrompre la lecture (seek échantillon-près : les 4 stems
   * redémarrent au même instant futur, aucun bouton pause/appui nécessaire). Combat les voix à
   * contre-temps en direct (grande sœur du calage de phase downbeat d'ALC-253-2). */
  nudgeVocalPhaseBeats(beats: number) {
    if (!Number.isFinite(beats) || beats === 0) return;
    const mls = this.mashupLaunchState;
    const voc =
      mls.mode === 'playing' || mls.mode === 'auto-vocal-wait' ? mls.vocalDeck : 'B';
    const d = this.getDeck(voc);
    const bpm = voc === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const beatDur = 60 / Math.max(1, bpm > 0 ? bpm : 120);
    const target = Math.max(
      0,
      Math.min(d.durationSeconds || Number.MAX_SAFE_INTEGER, (d.elapsedSeconds || 0) + beats * beatDur)
    );
    d.elapsedSeconds = target;
    this.getPlayer(voc)?.seek(target); // déplacement sans couper le son (transport conservé)
  }

  // ALC-221 : APPLIQUER LES CONSEILS de l'Oracle — état réactif (appliqué / summary / snapshot) + revert.
  oracleApplyState = $state<{ applied: boolean; summary: string; snapshot: OracleSnapshot | null }>({
    applied: false,
    summary: '',
    snapshot: null,
  });

  /** Applique en un clic les conseils de l'Oracle (pitch B cadencé sur A, LOW EQ B, durée Auto-Mix). */
  applyOracleAdvice() {
    if (!this.deckA.filePath || !this.deckB.filePath) return; // exige les deux platines chargées.
    const rel = relationFrom(
      parseCamelot(this.deckA.camelotKey),
      parseCamelot(this.deckB.camelotKey)
    );
    const advice = computeOracleAdvice({
      baseBpmB: this.deckB.baseBpm || 120,
      masterBpmA: this.effectiveBpmA,
      ring: rel?.ring ?? 99,
      rel: !!rel?.rel,
    });
    // Snapshot de l'état PRÉCÉDENT (pour revert exact).
    const snapshot = captureOracleSnapshot(
      this.deckB.pitchPercent,
      this.deckA.lowEqDb,
      this.deckB.lowEqDb,
      this.autoMixBars
    );
    // 1) Ajustement de cadence : pitch B calé sur le tempo effectif de A (normalisé octave).
    this.deckB.pitchPercent = advice.targetPitchB;
    if (this.deckA.transport === 'playing' && this.deckB.transport === 'playing') {
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds; // synchronise la phase en lecture.
    }
    // 2) Préparation des fréquences basses (LOW EQ 120 Hz).
    this.deckA.lowEqDb = advice.lowEqA;
    this.deckB.lowEqDb = advice.lowEqB;
    // 3) Calibrage de la durée Auto-Mix.
    this.autoMixBars = advice.autoMixBars;
    this.oracleApplyState.applied = true;
    this.oracleApplyState.summary = oracleAdviceSummary(advice);
    this.oracleApplyState.snapshot = snapshot;
  }

  /** Restaure immédiatement les valeurs EXACTES du snapshot et remet `applied = false`. */
  revertOracleAdvice() {
    const s = this.oracleApplyState.snapshot;
    if (!s) return;
    const restored = captureOracleSnapshot(s.pitchB, s.lowEqA, s.lowEqB, s.autoMixBars);
    this.deckB.pitchPercent = restored.pitchB;
    this.deckA.lowEqDb = restored.lowEqA;
    this.deckB.lowEqDb = restored.lowEqB;
    this.autoMixBars = restored.autoMixBars;
    this.oracleApplyState.applied = false;
    this.oracleApplyState.summary = '';
    this.oracleApplyState.snapshot = null;
  }

  setTransport(id: DeckId, mode: TransportMode) {
    const deck = this.getDeck(id);
    deck.transport = mode;
    if (mode === 'playing') this.ensureMixClock(); // ALC-226 : démarre le chrono global dès qu'une platine joue
    if (mode !== 'paused') deck.cueActive = false;
    if (mode === 'stopped') {
      deck.elapsedSeconds = 0;
      this.resetVocalRelay(); // ALC-223 : STOP → relais vocal désarmé
      // ALC-294 : STOP → la platine revient en bypass neutre (filtre d'arrangement levé).
      this.getPlayer(id)?.setArrangementFilter('none', 1000, 0, this._arrMasterBpm);
    }
  }

  /** ALC-184 : coupure audio DIRECTE (récupère l'unique Player enregistré) puis transport 'stopped'. */
  stopDeck(id: DeckId) {
    this.getPlayer(id)?.stop(); // coupure matérielle : stems + mono + AudioContext.suspend().
    this.setTransport(id, 'stopped');
    // ALC-323 : si aucune platine ne joue plus, la séquence est terminée → TOUTES les modulations
    // temporaires sont relâchées (sinon `other` resterait adouci, un complément ouvert, la
    // réverbération réduite et la structure affichée : écran résiduel).
    const other: DeckId = id === 'A' ? 'B' : 'A';
    if (this.getDeck(other).transport !== 'playing') this.releaseSequenceModulations();
  }

  /** Navigation rapide ±20 s (REW / FFWD) — renvoie la nouvelle position pour synchroniser le Player. */
  seek(id: DeckId, delta: number) {
    const deck = this.getDeck(id);
    deck.elapsedSeconds = Math.max(0, Math.min(deck.durationSeconds, deck.elapsedSeconds + delta));
    // ALC-368 : pendant une partition, un seek change le bloc SOUS la tête dorée — les mutes du
    // repère sont réappliqués dans le MÊME geste (le seek est la seule écriture de position hors
    // trame), donc aucune fenêtre de 16 ms où le stem du bloc précédent s'entend encore.
    const score = this.activeArrangementScore;
    if (this.arrangementScorePlaying && score && id === 'A') {
      this.applyArrangementStateAtPosition(
        score,
        deck.elapsedSeconds,
        arrangementBarSeconds(this._arrMasterBpm)
      );
    }
    return deck.elapsedSeconds;
  }

  /** ALC-136-3 : synchronise position/durée du ROLL depuis l'élément <audio> (source de vérité lecture). */
  syncPlayback(id: DeckId, current: number, duration: number) {
    const deck = this.getDeck(id);
    // ALC-330 : l'alternance appel-réponse ARMÉE est exécutée à chaque nouvelle mesure — c'est ce
    // tick qui rend les tours de parole effectifs à l'écoute (et non seulement affichés).
    this.tickCallResponse();
    // ALC-223 : relais vocal — déclenchement AUTO dès que A franchit la fin de sa 1re phrase vocale.
    if (
      this.vocalRelayState.pendingTarget !== null &&
      id === 'A' &&
      deck.transport === 'playing' &&
      Number.isFinite(current) &&
      current >= (this.vocalRelayState.triggerAtSeconds ?? Number.POSITIVE_INFINITY)
    ) {
      void this.advancePendingTarget();
    }
    if (duration > 0) deck.durationSeconds = duration;
    if (!this.arrangementScorePlaying && duration <= 0 && deck.transport === 'playing' && Number.isFinite(current)) deck.elapsedSeconds = current;
  }

  triggerCue(id: DeckId) {
    const deck = this.getDeck(id);
    deck.cueActive = !deck.cueActive;
    if (deck.cueActive) {
      deck.transport = 'paused';
    }
  }

  async loadTrackFromPath(id: DeckId, path: string) {
    this.oracleApplyState.applied = false; // ALC-221 : nouvelle piste → conseils réinitialisés
    const deck = this.getDeck(id);
    let loadedPath: string | null = null; // ALC-234 : chemin réellement chargé (pour la priorité Librairie)
    deck.lastError = null;
    // ALC-124 : active l'indicateur d'analyse MIR en cours pour ce platine.
    deck.isAnalyzing = true;
    try {
      const data: TrackData = await audioIpc.loadAudioFile(path);
      loadedPath = data.path;
      deck.filePath = data.path;
      deck.trackTitle = normalizeTitle(data.title);
      // ALC-157 : métadonnées réelles extraites des tags (aucune valeur de test).
      deck.album = data.album || '';
      deck.genre = data.genre || '';
      deck.artist = data.artist || '';
      deck.year = data.year || '';
      deck.serialCode = data.serialCode;
      deck.baseBpm = data.bpm;
      deck.pitchPercent = 0;
      deck.camelotKey = data.camelotKey;
      deck.camelotLabel = data.camelotKey;
      deck.keyConfidence = data.keyConfidence || 0;
      deck.keySource = 'dsp';
      deck.externalKey = '';
      deck.waveformPeaks = data.waveformPeaks || [];
      deck.keyTimeline = data.keyTimeline || [];
      deck.segments = data.segments || [];
      // ALC-146 : segments ultra-légers en $state.raw, remplacés par référence (pas de mutation profonde).
      if (id === 'A') this.deckSegmentsA = data.segments || [];
      else this.deckSegmentsB = data.segments || [];
      deck.durationSeconds = data.durationSeconds;
      deck.elapsedSeconds = 0;
      // ALC-122-1 : réinitialise explicitement l'état de lecture (isPlaying=false) au chargement
      // afin que PLAY ne reste pas « enfoncé » et puisse lancer la lecture dès le premier clic.
      deck.transport = 'stopped';
      deck.cueActive = false;
      deck.codec = data.codec;
      // ALC-255 WP16 : formats avec perte (MP3/AAC/OGG) → profondeur de bits hors spec (PCM décodé) ;
      // on l'affiche uniquement pour les formats sans perte (FLAC/WAV/AIFF). Débit réel via lofty, sinon —.
      const lossy = /^(MP3|AAC|M4A|OGG|OPUS|VORBIS)$/i.test(data.codec);
      deck.sampleRate = `${(data.sampleRate / 1000).toFixed(1)} kHz${lossy ? '' : ` / ${data.bitDepth}-bit`}`;
      deck.bitrate = data.bitrateKbps != null ? `${data.bitrateKbps} kbps` : '—';
      // ALC-127-2 : pochette embarquée (extraction Rust) → coverUrl
      deck.coverUrl = data.coverData || '';
      // ALC-134 : enrichissement MusicBrainz / Cover Art Archive si les tags lofty sont génériques.
      await this.enrichMetadataFromExternal(id, data);
      // Actualise immédiatement le BPM effectif & la clé Camelot via le pont IPC (ALC-006-3)
      await this.refreshTempoCamelot(id);
      // ALC-174-3 : active instantanément les 4 stems déjà séparés (cache disque) si présents.
      // ALC-175 : remise à zéro du mode stems avant (re)chargement — source mono réactivée.
      this.getPlayer(id)?.setStemMode(false);
      this.getPlayer(id)?.disposeStems();
      await this.applyCachedStems(id, data.path);
    } catch (err) {
      deck.lastError = err instanceof Error ? err.message : 'Échec de chargement audio';
    } finally {
      deck.isAnalyzing = false; // ALC-124 : libère l'indicateur dès que le backend a répondu.
    }
    // ALC-234 : métadonnées éditées par le DJ dans la Librairie → prioritaires sur les tags bruts du
    // fichier (indispensable pour les `.wav` qui ne stockent pas de tags ID3 — Artiste/Genre vides).
    if (loadedPath) {
      await this.ensureLibraryTracks();
      const libTrack = this.libraryTracks.find(
        (l) => this.normFilePath(l.filePath) === this.normFilePath(loadedPath)
      );
      if (libTrack) {
        if (libTrack.title) deck.trackTitle = libTrack.title;
        if (libTrack.artist) deck.artist = libTrack.artist;
        if (libTrack.genre) deck.genre = libTrack.genre;
        if (Number.isFinite(libTrack.bpm) && libTrack.bpm > 0) {
          deck.baseBpm = libTrack.bpm; // effectiveBpm recalculé ($derived) avec le pitchPercent actuel
        }
        if (libTrack.camelotKey) {
          deck.camelotKey = libTrack.camelotKey;
          deck.camelotLabel = camelotLabelFromKey(libTrack.camelotKey);
        }
      }
    }
    // ALC-233 : nouveau contexte audio → la détection automatique du profil OST est ré-évaluée
    // (un choix manuel précédent est libéré, sans jamais toucher aux profils forcés juste après).
    this.ostProfileManual = false;
    this.syncStyleProfileFromLoadedDecks();
    // ALC-277 : platine changée → ré-évaluation du renfort RADAR WEB (meilleur local < 80 %).
    void this.refreshWebRadarAuto();
  }

  async extractStems(id: DeckId) {
    const deck = this.getDeck(id);
    const targetPath = deck.filePath ?? `/audio/${deck.serialCode.toLowerCase()}.flac`;
    deck.isExtractingStems = true;
    deck.lastError = null;
    try {
      deck.stems = await audioIpc.extractStemsOnnx(targetPath);
    } catch (err) {
      deck.lastError = err instanceof Error ? err.message : 'Échec extraction ONNX';
    } finally {
      deck.isExtractingStems = false;
    }
  }

  // ── ALC-174-3 : séparation 4 Stems IA (cache + Mute / Solo / Presets) ──

  /** Au chargement d'une piste : active instantanément les stems déjà séparés (cache disque). */
  async applyCachedStems(id: DeckId, path: string) {
    const deck = this.getDeck(id);
    try {
      // ALC-415 : en MODE STUDIO (modèle installé), on regarde d'abord le cache Studio
      // (`stems-studio\<sha256>`) ; s'il n'existe pas encore pour ce morceau, repli sur le cache
      // standard — la piste reste jouable immédiatement et « AFFINER VOIX » lancera la passe à la
      // demande. En mode standard, un seul aller-retour, comme avant.
      // ALC-501 — LA RECHERCHE DE CACHE ÉTAIT À SENS UNIQUE.
      //
      // En mode STUDIO : studio puis repli standard ✔. En mode STANDARD : le seul cache `stems-v7`
      // était interrogé — jamais `stems-studio`. Des stems extraits en Studio (cache FRÈRE
      // `stems-studio\<sha256>`) étaient donc invisibles dès que le mode retombait en standard
      // (modèle non installé, bascule de mode, démarrage à froid) : `stemsStatus` restait `idle`,
      // `stems` restait null, `ensureDeckPlayer` n'était jamais appelé → `getPlayer('A')` null →
      // `stemsRate: null` au relevé. « Stems absents » alors que l'extraction avait bien eu lieu.
      //
      // Le repli est désormais SYMÉTRIQUE : chaque mode interroge son cache, puis l'autre.
      // Aucune re-séparation n'est déclenchée : on ne fait que LIRE un cache existant.
      // ALC-502 — la décision d'ordre est une LOI PURE (`$lib/utils/stemsCache`) : chaque mode
      // interroge son cache, puis l'autre. Ici on ne fait que brancher les deux sondes en lecture —
      // aucune séparation n'est atteignable depuis ce chemin.
      const sonde = async (cache: 'standard' | 'studio'): Promise<StemPaths | null> =>
        cache === 'studio'
          ? await audioIpc.checkCachedStemsStudio(path)
          : await audioIpc.checkCachedStems(path);
      const { chemins: cached } = await resoudreCacheStems<StemPaths>(
        this.effectiveStemQualityMode as 'standard' | 'studio',
        sonde,
      );
      if (cached) {
        deck.stemsStatus = 'ready';
        deck.stems = cached;
        deck.stemsProgress = 100;
        // ALC-193-1 : pré-chauffe en arrière-plan — les 4 AudioBuffer sont décodés dès le cache trouvé,
        // pour un démarrage ▶ PLAY / ▶ LANCER A + B instantané (< 50 ms).
        this.ensureDeckPlayer(id);
        void this.ensureStemsLoaded(id);
        void this.applyStemsTelemetry(id); // ALC-242 : recalibration BPM/clé via stems_meta.json
      } else {
        deck.stemsStatus = 'idle';
      }
    } catch (err) {
      deck.stemsStatus = 'idle';
      deck.lastError = err instanceof Error ? err.message : 'Vérification du cache stems échouée';
    }
  }

  /** ALC-242 : applique la télémétrie HTDemucs (`stems_meta.json`) au deck + rétro-alimentation. */
  async applyStemsTelemetry(id: DeckId) {
    const deck = this.getDeck(id);
    const path = deck.filePath;
    if (!path || deck.stemsStatus !== 'ready') return;
    try {
      const knownBpm = Number.isFinite(deck.baseBpm) && deck.baseBpm > 0 ? deck.baseBpm : null;
      // ALC-243 : le BPM référence borne les sauts non-binaires (×1,25/×1,33) du stem drums.
      let tel = await audioIpc.stemsTelemetry(path, knownBpm, false);
      // ALC-251-2/319 : garde-fou universel (helper pur `resolveStemsTelemetryBpm`) — un cache biaisé
      // ~1,25 / ~0,80 (anciens stems_meta ×5/4) est REJETÉ puis purgé+recalculé ; seuls le tempo analysé
      // ou ses octaves binaires (±8 %) passent, et le bpm biaisé n'est JAMAIS appliqué au deck.
      let decided = resolveStemsTelemetryBpm(tel?.bpm, knownBpm);
      if (decided.recompute) {
        tel = await audioIpc.stemsTelemetry(path, knownBpm, true); // purge + recalcul propre (réf. écrite)
        // ALC-471 : le second passage CONFIRME la mesure — un désaccord de ratio musical (×1,5) est
        // adopté ici, au lieu d'être rejeté au profit d'une référence d'étiquette peut-être fausse.
        decided = resolveStemsTelemetryBpm(tel?.bpm, knownBpm, { afterRecompute: true });
      }
      deck.tempoConflict = decided.conflict;
      if (!tel) return;
      deck.stemsCalibrated = true;
      deck.stemsMeta = {
        vocalActivityRatio: tel.vocalActivityRatio,
        midCongestionScore: tel.midCongestionScore,
      };
      deck.firstDownbeatSeconds =
        tel.firstDownbeatSeconds != null && Number.isFinite(tel.firstDownbeatSeconds)
          ? Math.max(0, tel.firstDownbeatSeconds)
          : null; // ALC-253-1
      // BPM recalibré sur `drums` (validé par la référence binaire) et clé sur `other+bass`.
      // ALC-251-2 : garde finale — un bpm biaisé ~1,25 / ~0,80 n'est jamais appliqué au deck.
      if (decided.bpm != null) {
        deck.baseBpm = decided.bpm;
      }
      if (tel.camelotKey) {
        deck.camelotKey = tel.camelotKey;
        deck.camelotLabel = camelotLabelFromKey(tel.camelotKey);
        if (Number.isFinite(tel.camelotConfidence)) deck.keyConfidence = tel.camelotConfidence;
        deck.keySource = 'stems';
      }
      // Rétro-alimentation Librairie (ignorée si le DJ a verrouillé ses tags via ALC-232).
      const upd = await libraryIpc.applyStemsTelemetry(path, tel.bpm, tel.camelotKey).catch(() => null);
      if (upd) {
        const idx = this.libraryTracks.findIndex((t) => isSameTrack(t, deck));
        if (idx >= 0) {
          this.libraryTracks[idx] = { ...this.libraryTracks[idx], bpm: upd.bpm, camelotKey: upd.camelotKey };
        }
      }
    } catch (err) {
      deck.lastError = err instanceof Error ? err.message : 'Télémétrie stems indisponible';
    }
  }

  /** ALC-242 : métadonnées stems d'une platine pour `recommendMashupRecipe`. */
  private toStemsMeta(id: DeckId): MashupStemsMeta | null {
    const d = this.getDeck(id);
    if (!d.stemsMeta || !d.filePath) return null;
    return {
      vocalActivityRatio: d.stemsMeta.vocalActivityRatio,
      midCongestionScore: d.stemsMeta.midCongestionScore,
      genre: d.genre || null,
      camelotKey: d.camelotKey || null,
      bpm: d.baseBpm,
      // Crossover OST × OST : énergie percussive RMS du stem drums → désigne la Platine Rythmique.
      drumsRms: (() => {
        const env = this.getPlayer(id)?.getStemEnvelopes()?.drums;
        if (!env || env.length === 0) return undefined;
        let sum = 0;
        for (let i = 0; i < env.length; i++) sum += env[i] * env[i];
        return Math.sqrt(sum / env.length);
      })(),
    };
  }

  /**
   * ALC-332 — La piste de cette platine est-elle marquée « (vocal only) » ? Décision PURE
   * (`detectVocalOnlyTag`) appliquée aux tags réellement chargés : titre, album, genre et, à défaut,
   * nom de fichier. Sert de garde unique au court-circuit de séparation et à l'affichage `VOIX`.
   */
  deckVocalOnlyVerdict(id: DeckId) {
    const d = this.getDeck(id);
    return detectVocalOnlyTag({
      title: d.trackTitle,
      album: d.album,
      genre: d.genre,
      filePath: d.filePath,
    });
  }

  /** ALC-332 : raccourci booléen (affichage + garde du pré-roulage). */
  deckIsVocalOnly(id: DeckId): boolean {
    return this.deckVocalOnlyVerdict(id).vocalOnly;
  }

  /** Lance la séparation 4 Stems (HTDemucs / ONNX local) avec progression en direct. */
  async extractDeckStems(id: DeckId, opts: { forceStudio?: boolean } = {}) {
    const deck = this.getDeck(id);
    const path = deck.filePath;
    if (!path) return;
    // ALC-332 : COURT-CIRCUIT — un titre « (vocal only) » ne lance AUCUNE séparation : les trois
    // autres stems seraient vides et le calcul HTDemucs coûteux. On sort AVANT de poser
    // `stemsStatus = 'separating'` : la piste reste lisible en mono (le fichier EST la voix) et
    // l'interface n'attend jamais 4 stems qui n'existeront pas. Décision prise par la LOI PURE.
    const skip = shouldSkipStemSeparation({
      title: deck.trackTitle,
      album: deck.album,
      genre: deck.genre,
      filePath: deck.filePath,
    });
    if (skip.skip) {
      deck.stemsStatus = 'idle';
      deck.stemsProgress = 0;
      this.traceArrangement('stems', skip.reason, false);
      return;
    }
    deck.stemsStatus = 'separating';
    deck.stemsProgress = 0;
    const ch = new Channel<number>();
    ch.onmessage = (p: number) => {
      deck.stemsProgress = Math.round(Math.max(0, Math.min(1, p)) * 100);
    };
    try {
      // ALC-415 : MODE STUDIO (modèle installé) → `separate_stems_studio` (HTDemucs puis affinage
      // vocal MDX-Net + ensembling, cache isolé `stems-studio\<sha256>`) ; sinon séparation standard.
      // `forceStudio` sert au bouton « AFFINER VOIX », qui ré-extrait en Studio une piste déjà en cache
      // standard sans changer le mode global.
      const useStudio = opts.forceStudio === true || this.effectiveStemQualityMode === 'studio';
      if (useStudio) this.traceArrangement('stems', 'Séparation en Mode STUDIO (MDX-Net + ensembling)');
      const r = useStudio ? await audioIpc.separateStemsStudio(path, ch) : await audioIpc.separateStems(path, ch);
      deck.stemsStatus = 'ready';
      deck.stems = r;
      deck.stemsProgress = 100;
      // ALC-193-1 : pré-chauffe silencieuse (sans lecture) — décodage immédiat des 4 stems en arrière-plan.
      this.ensureDeckPlayer(id);
      void this.ensureStemsLoaded(id);
      void this.applyStemsTelemetry(id); // ALC-242 : recalibration BPM/clé via stems_meta.json
    } catch (err) {
      deck.stemsStatus = 'error';
      deck.lastError = err instanceof Error ? err.message : 'Séparation des stems échouée';
    }
  }

  /**
   * ALC-415 : les stems de cette platine viennent-ils déjà du cache STUDIO (MDX-Net + ensembling) ?
   * Loi pure `stemsModelVersionIsStudio` sur la version de modèle inscrite par le backend.
   */
  deckStemsAreStudio(id: DeckId): boolean {
    return stemsModelVersionIsStudio(this.getDeck(id).stems?.modelVersion);
  }

  /**
   * ALC-415 : **AFFINER VOIX** — ré-extrait en Mode STUDIO une piste déjà en cache standard, sans
   * changer le mode global. Sans effet si le modèle n'est pas installé (la séparation serait identique
   * au standard) ou si la piste est déjà issue du cache Studio.
   */
  async reextractDeckStemsStudio(id: DeckId): Promise<boolean> {
    const deck = this.getDeck(id);
    if (!deck.filePath || deck.stemsStatus === 'separating') return false;
    if (!this.mdxModelInstalled) return false;
    // Déjà issus du cache Studio : il n'y a rien à affiner (le statut transitoire de la platine —
    // télémétrie en cours, par exemple — ne doit jamais déclencher un recalcul inutile).
    if (this.deckStemsAreStudio(id)) return false;
    await this.extractDeckStems(id, { forceStudio: true });
    return deck.stemsStatus === 'ready';
  }

  /**
   * ALC-175 : active le mode stems EXCLUSIF (mono déconnecté) après chargement des 4 buffers ;
   * si le deck jouait déjà, reprend instantanément via les stems à la position courante.
   */
  activateStems(id: DeckId) {
    const p = this.getPlayer(id);
    const d = this.getDeck(id);
    if (!p) return;
    p.setStemMode(true);
    this.applyStemMutes(id);
    if (d.transport === 'playing') void p.play();
  }

  /**
   * Applique les gains EFFECTIFS dérivés des mutismes ET des volumes utilisateur
   * (ALC-187-1) : `effectiveGain = muted ? 0 : volume`. `stemGains` devient la source
   * unique de vérité des volumes (0..1) ; la rampe 15 ms (`setStemVolume`) évite tout clic.
   */
  applyStemMutes(id: DeckId, rampMs = 15) {
    const d = this.getDeck(id);
    const p = this.getPlayer(id);
    // ALC-321 : le ducking contextuel est un FACTEUR appliqué au seul stem `other` — jamais une
    // coupure (drums/bass gardent leur groove) et jamais un second écrivain de gains : la loi de
    // mute/volume reste la seule source de vérité.
    const mods = this._stemModifiers[id] ?? {};
    const dj = this._djStemOverride[id] ?? {};
    // ALC-338 : verrou manuel « VOIX A + INST A (couper B) » — seul écrivain des mutes : il prime sur
    // l'arrangement, l'appel-réponse et le doublage (la voix verrouillée n'est jamais réécrite).
    const lockAudible = this.manualVocalLock ? this.manualVocalLock[id] : undefined;
    d.stemMutes.vocals = effectiveVocalMute(lockAudible, !!d.stemMutes.vocals);
    for (const s of STEM_NAMES) {
      // ALC-324 : deux raisons d'alléger `other` peuvent cohabiter (fenêtre critique d'ALC-321 et
      // écart harmonique/tempo d'ALC-324) — c'est la PLUS FORTE qui s'applique, jamais la somme.
      const mod =
        s === 'other'
          ? { ...(mods[s] ?? {}), factor: combineOtherFactors(mods[s]?.factor, this._harmonicClash[id]) }
          : mods[s];
      // ALC-368 : AUTORITÉ FINALE du repère du Rouleau. Un stem absent du bloc courant est SILENCIEUX
      // quoi qu'en décident l'alternance, le relais vocal, un preset ou un override DJ — et le veto
      // court-circuite aussi l'ouverture de complément (`openGain`). Il ne fait que couper : il ne
      // peut donc jamais contredire un geste de mute du DJ, seulement une réouverture d'automate.
      const veto = this.arrangementScorePlaying === true && this._arrangementMutes[id]?.[s] === true;
      // ALC-433 : VETO DE PHRASE VOCALE — une phrase coupée dans l'éditeur de segments coupe la voix
      // tant que la tête de lecture est DANS cette phrase. Comme le veto du repère, il ne fait que
      // couper : il ne peut donc jamais contredire un geste de mute du DJ (ni le fader du registre).
      const phraseVeto = s === 'vocals' && vocalSegmentMutedAt(this._vocalSegments[id], d.elapsedSeconds || 0);
      const eff = veto || phraseVeto
        ? 0
        : modifiedStemGain(s, !!d.stemMutes[s], clampStemVolume(d.stemGains[s] ?? 1), mod, {
            djOverride: !!dj[s] || (s === 'vocals' && lockAudible !== undefined),
          });
      // ALC-312 : `rampMs === 0` = application NETTE (lancement de partition, avant le premier
      // échantillon) ; en lecture, la rampe douce (90 ms) évite bascules sèches et clics.
      // ALC-472 : mémorisé AVANT l'envoi — la valeur qui part au moteur est celle qu'on affiche.
      this.soundingMutes[id] = { ...this.soundingMutes[id], [s]: !(eff > 0.001) };
      if (rampMs > 0) p?.setStemVolume(s, eff, rampMs);
      else p?.setStemGain(s, eff);
      // ALC-322-2 : le passe-haut de complément suit le modificateur — posé pendant la respiration,
      // remis au repos (transparent) sans lui. C'est le SEUL écrivain de ce filtre, comme pour les gains.
      p?.setStemComplementHighPass(s, mods[s]?.highPassHz ?? RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, rampMs || 120);
    }
    // ALC-370 : COUPE-CIRCUIT ABSOLU de la platine. Le veto ci-dessus coupe des GainNode de STEM —
    // inexistants en mode mono / « Vocal Only », où le bouton M s'allumait donc sans couper un seul
    // décibel. La porte, elle, est en aval de tout : elle coupe le flux réel dans LES DEUX modes.
    // Elle lit la même vérité que le veto (`_arrangementMutes`) : un bloc vide ferme la platine.
    p?.setDeckGate(
      deckGateOpen({
        inArrangement: this.arrangementScorePlaying === true,
        blockStems: arrangementBlockStems(this._arrangementMutes[id]),
        mutes: d.stemMutes,
      }),
      rampMs > 0 ? rampMs : 15
    );
    // ALC-312 : toute bascule de stems recalcule le *Vocal Pocket* (voix active sur A ou B).
    this.refreshVocalPocket();
    // ALC-408 : et le profil *Auto-Match Vocal* (voix calée sur le lit instrumental porteur).
    this.refreshVocalMatch();
    // ALC-178 : diagnostic console — Player réel + gains RÉELS des 4 GainNode stems.
    const diag = Object.fromEntries(
      STEM_NAMES.map((s) => [s, p ? p.stemGainValue(s) : null])
    ) as Record<StemName, number | null>;
    console.log(
      `[STEMS-DEBUG] MUTE deck=${id} player=${p ? `#${p.id}` : 'NULL'} stemModeActive=${p?.isStemModeActive() ?? false} mutes=${JSON.stringify(d.stemMutes)} vols=${JSON.stringify(d.stemGains)} gains=${JSON.stringify(diag)}`
    );
  }

  // ── ALC-433 : segments de parole (détection, mute et déplacement par phrase) ─────────────────

  /** Segments publiés d'une platine — la même vérité que celle lue par le veto de phrase. */
  vocalSegments(id: DeckId): VocalSegment[] {
    return this._vocalSegments[id] ?? [];
  }

  /** Publie une liste de segments : vérité NON réactive + état réactif + automate si nécessaire. */
  private publishVocalSegments(id: DeckId, list: VocalSegment[]): void {
    const clean = list.map((s) => ({ ...s }));
    this._vocalSegments[id] = clean;
    if (id === 'A') this.vocalSegmentsA = clean;
    else this.vocalSegmentsB = clean;
    this._vocalSegFrameKey[id] = '';
    if (clean.some((s) => s.muted)) this.startVocalSegmentLoop();
    // Le veto de phrase a pu changer : les gains de stems se remettent à jour tout de suite.
    this.applyStemMutes(id, this.getDeck(id).transport === 'playing' ? SEQUENCE_SOFT_RAMP_MS : 15);
  }

  /**
   * ALC-433 — Détecte (ou redétecte) les phrases vocales d'une platine sur l'enveloppe RÉELLE du stem
   * `vocals`. Un mute déjà posé est reporté sur la phrase qui RECOUVRE l'ancienne (jamais sur le rang
   * de la phrase : une redétection ne doit pas muter un passage que le DJ n'a jamais coupé). Rend le
   * nombre de segments publiés, sans rien inventer quand l'enveloppe ou la durée manquent.
   */
  deriveVocalSegments(id: DeckId): number {
    const deck = this.getDeck(id);
    const env = this.getPlayer(id)?.getStemEnvelopes()?.vocals ?? null;
    const bpm = id === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    if (!env || !(deck.durationSeconds > 0)) {
      this.publishVocalSegments(id, []);
      return 0;
    }
    const mutedBefore = (this._vocalSegments[id] ?? []).filter((s) => s.muted);
    const detected = detectVocalSegments(env, {
      durationSeconds: deck.durationSeconds,
      bpm,
      beatsPerBar: VOCAL_SEGMENT_DEFAULTS.beatsPerBar,
      gridOffsetMs: deck.gridOffsetMs || 0,
      deck: id,
      idPrefix: 'V',
    }).map((s) => ({
      ...s,
      muted: mutedBefore.some((m) => m.startSeconds < s.endSeconds && s.startSeconds < m.endSeconds),
    }));
    this.publishVocalSegments(id, detected);
    return detected.length;
  }

  /**
   * ALC-433 — Mute (ou rouvre) une phrase. Elle garde sa place : c'est le veto de phrase qui décide,
   * dans la même écriture de gains que tout le reste. Rend `false` si l'identifiant est inconnu.
   */
  setVocalSegmentMuted(id: DeckId, segmentId: string, muted: boolean): boolean {
    const current = (this._vocalSegments[id] ?? []).find((s) => s.id === segmentId);
    if (!current) return false;
    if (current.muted === muted) return true;
    this.publishVocalSegments(id, toggleVocalSegmentMute(this._vocalSegments[id] ?? [], segmentId));
    return true;
  }

  /**
   * ALC-433 — Décale une phrase de `deltaSeconds` en conservant sa durée. L'aimant est celui de la
   * mesure quand un tempo est connu (`snapSeconds` explicite pour l'imposer ou le retirer), et les
   * bornes restent toujours dans `[0, durée de la source]`.
   */
  shiftVocalSegment(id: DeckId, segmentId: string, deltaSeconds: number, snapSeconds?: number): boolean {
    const deck = this.getDeck(id);
    const list = this._vocalSegments[id] ?? [];
    const current = list.find((s) => s.id === segmentId);
    if (!current || !Number.isFinite(deltaSeconds) || deltaSeconds === 0) return false;
    const barSeconds = vocalSegmentBarSeconds(id === 'A' ? this.effectiveBpmA : this.effectiveBpmB, VOCAL_SEGMENT_DEFAULTS.beatsPerBar);
    const snap = snapSeconds === undefined ? Math.max(0, barSeconds) : Math.max(0, snapSeconds);
    const target = Math.max(0, current.startSeconds + deltaSeconds);
    const moved = moveVocalSegment(list, segmentId, target, snap > 0 ? snap : undefined);
    const next = moved.find((s) => s.id === segmentId);
    if (!next || next.startSeconds === current.startSeconds) return false;
    const clamped = Math.max(0, Math.min(next.startSeconds, Math.max(0, (deck.durationSeconds || 0) - (current.endSeconds - current.startSeconds))));
    const fitted = moveVocalSegment(moved, segmentId, clamped, undefined);
    this.publishVocalSegments(
      id,
      quantizeVocalSegments(fitted, {
        bpm: id === 'A' ? this.effectiveBpmA : this.effectiveBpmB,
        beatsPerBar: VOCAL_SEGMENT_DEFAULTS.beatsPerBar,
        gridOffsetMs: deck.gridOffsetMs || 0,
      })
    );
    return true;
  }

  /** Le segment sous la tête de lecture est-il coupé ? (diagnostic + tests de câblage). */
  vocalSegmentCut(id: DeckId): boolean {
    return vocalSegmentMutedAt(this._vocalSegments[id], this.getDeck(id).elapsedSeconds || 0);
  }

  /** Segment sous la tête de lecture, ou `null` (même loi que le veto). */
  vocalSegmentNow(id: DeckId): VocalSegment | null {
    return vocalSegmentAt(this._vocalSegments[id], this.getDeck(id).elapsedSeconds || 0);
  }

  /**
   * ALC-433 — Automate 60 fps du FRANCHISSEMENT de phrase : il ne réécrit les gains que lorsque la
   * tête de lecture entre dans une phrase coupée ou en sort (clé d'état par platine), et il s'arrête
   * de lui-même dès qu'aucune phrase n'est coupée. Aucune rampe n'est donc relancée à chaque trame.
   */
  private tickVocalSegments(): void {
    let keep = false;
    for (const id of ['A', 'B'] as DeckId[]) {
      const list = this._vocalSegments[id] ?? [];
      if (!list.some((s) => s.muted)) {
        this._vocalSegFrameKey[id] = '';
        continue;
      }
      keep = true;
      const deck = this.getDeck(id);
      if (deck.transport !== 'playing') continue;
      const seg = vocalSegmentAt(list, deck.elapsedSeconds || 0);
      const key = `${seg?.id ?? 'hors-phrase'}:${seg?.muted === true ? 'coupee' : 'ouverte'}`;
      if (key === this._vocalSegFrameKey[id]) continue;
      this._vocalSegFrameKey[id] = key;
      this.applyStemMutes(id, SEQUENCE_SOFT_RAMP_MS);
    }
    this._vocalSegRaf = keep ? requestAnimationFrame(() => this.tickVocalSegments()) : 0;
  }

  private startVocalSegmentLoop(): void {
    if (this._vocalSegRaf) return;
    this._vocalSegRaf = requestAnimationFrame(() => this.tickVocalSegments());
  }

  /**
   * ALC-178 : re-synchronise les stems dans le Player RÉEL que s'ils n'y sont pas encore.
   * Cause racine du bug « ✓ STEMS PRÊTS mais voix audible » : à l'instant où applyCachedStems()
   * s'exécutait (au chargement d'une piste), getPlayer(id) était NULL (le Player n'est créé
   * que lazyment sur le 1er PLAY) → loadStems était un no-op, le store affichait 'ready' mais le
   * Player n'avait ni buffers ni GainNode → PLAY jouait le mix mono complet (voix incluse).
   */
  async ensureStemsLoaded(id: DeckId): Promise<void> {
    const d = this.getDeck(id);
    const p = this.getPlayer(id);
    const paths = d.stems;
    if (!p || d.stemsStatus !== 'ready' || !paths) return;
    if (p.isStemModeActive()) return; // déjà chargées sur CE Player — pas de re-décodage à chaque PLAY.
    // ALC-193-1 : verrou anti-réentrance — un appel concurrent réutilise la même promesse
    // (épargne 2 décodeurs de 250 Mo en parallèle sur la même platine).
    if (this._loadingStems[id]) return this._loadingStems[id]!;
    const job = (async () => {
      // ALC-176 : repartir du mode mono (reconnexion propre) avant de charger les stems.
      p.setStemMode(false);
      p.disposeStems();
      await p.loadStems(paths);
      // Verrou exclusif stems + application des mutes COURANTES (premier PLAY inclus, donc un
      // VOIX coupé avant PLAY est respecté). PAS d'auto-play ici : startPlayer() gère play().
      p.setStemMode(true);
      // ALC-433 : les enveloppes viennent d'être calculées → on détecte les phrases vocales de la
      // platine sans attendre un geste (la vue et le veto de phrase ont besoin de la même vérité).
      this.deriveVocalSegments(id);
      this.applyStemMutes(id);
      // ALC-334 : dès que les DEUX voix sont exploitables, l'alternance devient VISIBLE sur le
      // Rouleau (`Voix A` ↔ `Voix B` + respirations) sans exiger un armement manuel (⇄ RELAIS A ↔ B).
      this.maybeRebuildRollAlternation();
    })().finally(() => {
      this._loadingStems[id] = null;
    });
    this._loadingStems[id] = job;
    return job;
  }

  /**
   * ALC-439 : prépare une platine pour l'ÉDITION de ses stems, SANS lancer la lecture.
   *
   * Pourquoi cette porte existe : le Player n'est créé que paresseusement, au premier PLAY (cf. ALC-178),
   * et `getStemEnvelopes()` rend `null` tant que les stems n'y sont pas décodés. Ouvrir l'éditeur sur une
   * platine jamais jouée donnait donc une piste PLATE et zéro phrase détectée — « la voix B n'apparaît
   * pas ». Ici : on crée (ou adopte) le Player, on décode les stems, on détecte les phrases, et on rend
   * `true` seulement si une enveloppe existe VRAIMENT (sinon l'appelant peut le dire à l'utilisateur).
   */
  async prepareStemsForEdit(id: DeckId): Promise<boolean> {
    const d = this.getDeck(id);
    if (d.stemsStatus !== 'ready' || !d.stems) return false;
    this.ensureDeckPlayer(id);
    await this.ensureStemsLoaded(id);
    this.deriveVocalSegments(id);
    return !!this.getPlayer(id)?.getStemEnvelopes();
  }

  /**
   * ALC-334 : plan d'alternance pour l'AFFICHAGE du Rouleau. Ne reconstruit rien tant que les deux
   * platines n'ont pas leurs stems montés (`ready`) : sans voix exploitable des deux côtés, le
   * Rouleau ne doit annoncer aucun tour de parole (plutôt qu'une alternance impossible). La
   * reconstruction lit les strophes RÉELLEMENT jouées, comme `rebuildCallResponsePlan` (ALC-330).
   */
  private maybeRebuildRollAlternation() {
    if (this.deckA.stemsStatus !== 'ready' || this.deckB.stemsStatus !== 'ready') return;
    if (!this.deckA.stems || !this.deckB.stems) return;
    this.rebuildCallResponsePlan();
  }

  /**
   * ALC-192-2 : prépare le Player d'une platine pour un démarrage IMMÉDIAT (ex. Beatgrid
   * ▶ LANCER A + B) AVANT `setTransport('playing')` — crée/adopte le Player, réveille son
   * AudioContext (sortie de l'état 'suspended' après un STOP), charge les stems choisis par le DJ
   * et pose le pitch/la position. N'appelle PAS play() (laissé à l'appelant, dans le même geste).
   */
  async prepareDeckPlayback(id: DeckId): Promise<Player> {
    const p = this.ensureDeckPlayer(id);
    await p.resume();
    await this.ensureStemsLoaded(id);
    const d = this.getDeck(id);
    if (d.filePath && p.sourcePath !== d.filePath) {
      try {
        const bytes = await audioIpc.readAudioFileBytes(d.filePath);
        p.setSource(bytes, mimeFromPath(d.filePath), d.filePath);
      } catch (err) {
        console.error(`[Player] chargement de la source échoué (${id})`, err);
      }
    }
    p.setPlaybackRate(d.pitchPercent);
    p.seek(d.elapsedSeconds);
    return p;
  }

  /** ALC-225 : ⇄ INVERSER A ↔ B — échange intégral des platines (état + playback audio + réglages). */
  async swapDecks() {
    if (!this.deckA.filePath && !this.deckB.filePath) return; // au moins une platine chargée
    // Pause propre des deux lecteurs.
    this.getPlayer('A')?.pause();
    this.getPlayer('B')?.pause();
    // Échange intégral de l'état (toutes propriétés sauf id) — helper pur testable.
    const s = swapDeckState(this.deckA as any, this.deckB as any);
    Object.assign(this.deckA, s.a);
    Object.assign(this.deckB, s.b);
    // Cohérence des segments bruts hors-proxy (store-level) avec deck.segments échangés.
    const rawA = this.deckSegmentsA;
    this.deckSegmentsA = this.deckSegmentsB;
    this.deckSegmentsB = rawA;
    // Reset des conseils / relais vocaux devenus obsolètes.
    this.oracleApplyState.applied = false;
    this.resetVocalRelay();
    // Recharge chaque player sur sa nouvelle piste (mono + stems si prêts) avec pitch/position.
    await this.prepareDeckPlayback('A');
    await this.prepareDeckPlayback('B');
  }

  // ── ALC-196 : 3 modes de déclenchement Mashup ──

  /** ALC-196-2 : ▶ LANCER A + B — démarre les deux platines simultanément (stems respectés). */
  async launchSimultaneous() {
    // ALC-231 : reset des rôles WebAudio (aucun ducking résiduel) en lancement libre.
    this.getPlayer('A')?.setMashupRole('none');
    this.getPlayer('B')?.setMashupRole('none');
    this.ostPlan = null;
    this.ostChapters = []; // ALC-320 : la structure affichée suit le plan
    this.stopOstDucking();
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    pa.seek(this.getDeck('A').elapsedSeconds);
    pb.seek(this.getDeck('B').elapsedSeconds);
    this.setTransport('A', 'playing');
    this.setTransport('B', 'playing');
    await Promise.all([pa.play(), pb.play()]);
    this.mashupLaunchState = { ...this.mashupLaunchState, mode: 'playing' };
    this._mashupRaf = 0;
  }

  /** ALC-196-2 : ⚡ ENTRÉE VOCALE AUTO — lance l'instrumentale et démarre la vocale au repère. */
  async launchAutoVocalSync() {
    // ALC-231 : profil OST / Cinéma → plan à ancrage de climax + ducking orchestral dédié.
    if (this.mashupStyleProfile === 'ost-cinema') return this.launchAutoVocalSyncOst();
    // Reset des rôles WebAudio du profil OST éventuellement précédent (creux ramené à 0 dB).
    this.getPlayer('A')?.setMashupRole('none');
    this.getPlayer('B')?.setMashupRole('none');
    this.ostPlan = null;
    this.ostChapters = []; // ALC-320 : la structure affichée suit le plan
    // ALC-226 : auto-préparation — si les deux platines sont encore en MIXTE (4 stems actifs),
    // bascule automatiquement A -> INST (voix coupée) et B -> ACAPELLA (voix seule), aligne
    // tempo/phase et pose le crossfader 50/50 AVANT de calculer l'entrée vocale.
    if (this.deckA.stemsStatus === 'ready' && this.deckB.stemsStatus === 'ready') {
      const mixed = (d: typeof this.deckA) =>
        !d.stemMutes.vocals &&
        (['drums', 'bass', 'other'] as StemName[]).some((s) => !d.stemMutes[s]);
      if (mixed(this.deckA) && mixed(this.deckB)) {
        this.deckA.stemMutes = applyStemPreset(this.deckA.stemMutes, 'instrumental');
        this.deckB.stemMutes = applyStemPreset(this.deckB.stemMutes, 'acapella');
        this.applyStemMutes('A');
        this.applyStemMutes('B');
        this.crossfader = 50;
      }
    }
    const roles = resolveMashupRoles(this.deckA, this.deckB);
    const inst = roles.instDeck;
    const voc = roles.vocalDeck;
    const instDeck = this.getDeck(inst);
    const vocDeck = this.getDeck(voc);
    // ALC-214 : alignement de tempo/phase du vocal sur l'instrumentale (octave normalisée) AVANT play.
    const instBpm = inst === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const vocNorm = computeNormalizedTempoRatio(vocDeck.baseBpm || 120, instBpm);
    vocDeck.pitchPercent = Number(((vocNorm.ratio - 1) * 100).toFixed(2));
    const bpm = inst === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const pi0 = this.getPlayer(inst);
    const pv0 = this.getPlayer(voc);
    const instEnv = pi0?.getStemEnvelopes()?.vocals ?? null;
    const vocalEnv = pv0?.getStemEnvelopes()?.vocals ?? null;
    // ALC-203-1 : entrée vocale de l'instrumentale (repère de déclenchement) ✚ entrée vocale du
    // vocal (pré-cue B) — l'index exact `measureIndex=floor(t/(4*beat))+1` est rendu robuste via
    // detectFirstVocalEntrySeconds (ignorance des micro-résidus Demucs < 0.18 / < 4 bins).
    let entryA = instEnv
      ? detectFirstVocalEntrySeconds(instEnv, instDeck.durationSeconds, bpm, instDeck.gridOffsetMs)
      : instDeck.elapsedSeconds;
    let entryB = vocalEnv
      ? detectFirstVocalEntrySeconds(vocalEnv, vocDeck.durationSeconds, bpm, vocDeck.gridOffsetMs)
      : 0;
    if (!(entryA > 0)) entryA = Math.max(0, instDeck.elapsedSeconds || 0);
    const plan = computeAutoVocalPlan({
      entryA,
      entryB,
      instNow: instDeck.elapsedSeconds || 0,
      vocNow: vocDeck.elapsedSeconds || 0,
      userInActiveVocalZone: vocalEnv
        ? detectActiveVocalZoneAt(vocalEnv, vocDeck.durationSeconds, vocDeck.elapsedSeconds || 0)
        : false,
    });
    // État publié pour le retour visuel Beatgrid (ALC-203-2).
    this.mashupLaunchState = {
      mode: plan.triggerVocalImmediately ? 'playing' : 'auto-vocal-wait',
      instDeck: inst,
      vocalDeck: voc,
      targetEntrySeconds: plan.vocalTriggerTarget,
      vocalStartSeconds: plan.vocalStartSeconds,
    };
    this.setTransport(voc, 'stopped');
    const [pi, pv] = await Promise.all([this.prepareDeckPlayback(inst), this.prepareDeckPlayback(voc)]);
    // L'instrumentale ne repart que si elle était arrêtée (sinon on la laisse tourner telle quelle).
    const instAlreadyPlaying = instDeck.transport === 'playing';
    if (!instAlreadyPlaying) {
      pi.seek(plan.instStartSeconds);
      this.setTransport(inst, 'playing');
      await pi.play();
    }
    if (plan.triggerVocalImmediately) {
      // ALC-203-1 : inst déjà passée entryA → vocal IMMÉDIAT (déjà pré-cue sur son downbeat).
      vocDeck.elapsedSeconds = plan.vocalStartSeconds;
      pv.seek(plan.vocalStartSeconds);
      this.setTransport(voc, 'playing');
      await pv.play();
      this.mashupLaunchState = { ...this.mashupLaunchState, mode: 'playing' };
      this._mashupRaf = 0;
      return;
    }
    const check = () => {
      const st = this.mashupLaunchState;
      if (st.mode !== 'auto-vocal-wait' || st.instDeck !== inst) return;
      if (vocalTriggerDue(this.getDeck(inst).elapsedSeconds || 0, st.targetEntrySeconds ?? Number.MAX_SAFE_INTEGER)) {
        // ALC-203-1 : pré-cue — B part à sa PROPRE entrée vocale, synchrone avec la voix de A
        // (fini le départ à 00:00 qui subissait l'intro silencieuse de B).
        vocDeck.elapsedSeconds = plan.vocalStartSeconds;
        pv.seek(plan.vocalStartSeconds);
        this.setTransport(voc, 'playing');
        void pv.play();
        this.mashupLaunchState = { ...st, mode: 'playing' };
        this._mashupRaf = 0;
        return;
      }
      this._mashupRaf = requestAnimationFrame(check);
    };
    this._mashupRaf = requestAnimationFrame(check);
  }

  /**
   * ALC-231 : AUTO VOIX « Profil OST / Cinéma » — alignement par ancrage de climax orchestral +
   * Dynamic Orchestral Ducking. Normalise le tempo en octave (64 ↔ 128 BPM), calcule le plan
   * `computeOstVocalMashupPlan` (le refrain vocal tombe sur le climax), pré-cue le vocal sur SON
   * couplet (`vocalVerseSeconds`) et arme le déclenchement quand l'OST franchit `ostEntrySeconds`.
   */
  private async launchAutoVocalSyncOst(): Promise<void> {
    const roles = resolveMashupRoles(this.deckA, this.deckB);
    const inst = roles.instDeck;
    const voc = roles.vocalDeck;
    const instDeck = this.getDeck(inst);
    const vocDeck = this.getDeck(voc);
    // (1) ALIGNEMENT 1.0x + PHRASE-SYNCED VOCAL SLICING (ALC-237) : l'OST ET le vocal jouent à 1.0x —
    // aucun pitch-shift, timbre/clé 100 % préservés ; la dérive rythmique (122.6 vs 131.2 BPM) est
    // absorbée en découpant le vocal strophe par strophe et en le recalant sur les downbeats de l'OST.
    const ostBaseBpm = computeEffectiveBpm(instDeck.baseBpm || 120, 0);
    const vocBaseBpm = computeEffectiveBpm(vocDeck.baseBpm || 120, 0);
    this.setDeckPitch(inst, 0); // OST à 1.0x
    this.setDeckPitch(voc, 0); // vocal à 1.0x
    const bpm = ostBaseBpm; // grille file-time de l'OST pour le plan
    // (2) Plan OST / vocal — repli sûr si le calcul est impossible (stems absents).
    const pi0 = this.getPlayer(inst);
    const pv0 = this.getPlayer(voc);
    const oEnv = pi0?.getStemEnvelopes() ?? null;
    const vEnv = pv0?.getStemEnvelopes()?.vocals ?? null;
    if (!oEnv || !vEnv || !vEnv.length || !(instDeck.durationSeconds > 0) || !(vocDeck.durationSeconds > 0)) {
      // ALC-328 : voix secondaire NON calable (enveloppes/stems indisponibles) — on NE prolonge PAS
      // le chant de la titulaire pour combler : une respiration instrumentale est préférée (elle est
      // toujours ménageable, cf. ALC-320), la voix de la platine instrumentale restant coupée. Le
      // comblement `owner-fill` reste le dernier recours borné, jamais le défaut.
      const vfb = resolveVocalFallback({ vocalAligned: false, breathAvailable: true, ownerVocalUsable: true });
      const vsp = vocalFallbackStemPlan(vfb);
      this.vocalFallbackMode = vfb.mode;
      if (vsp.muteOwnerVocals) this.setStemPreset(inst, 'instrumental');
      this.setVocalPolish(voc, false);
      this.mashupStyleProfile = 'standard';
      this.ostPlan = null;
    this.ostChapters = []; // ALC-320 : la structure affichée suit le plan
      return this.launchAutoVocalSync();
    }
    const plan = computeOstVocalMashupPlan(
      {
        other: oEnv.other ?? new Float32Array(0),
        drums: oEnv.drums ?? new Float32Array(0),
        vocals: oEnv.vocals ?? new Float32Array(0),
        durationSeconds: instDeck.durationSeconds,
        bpm,
        gridOffsetMs: instDeck.gridOffsetMs,
      },
      {
        vocals: vEnv,
        durationSeconds: vocDeck.durationSeconds,
        bpm,
        gridOffsetMs: vocDeck.gridOffsetMs,
      }
    );
    // ALC-246-2 : plan CONTINU — Beatmatch verrouillé (octave [0.75..1.35]) : l'OST reste à 1.0x,
    // le vocal joue au playbackRate cont.vocalPlaybackRate avec `preservesPitch` natif (timbre et
    // clé 100 % intacts), deckA.effectiveBpm === deckB.effectiveBpm de bout en bout — AUCUN découpage
    // ni re-seek périodique. Le vocal démarre sur le downbeat et joue EN CONTINU d'un seul tenant.
    const vWin8 = 8 * 4 * (60 / (vocBaseBpm > 0 ? vocBaseBpm : 120));
    const cont = computeContinuousOstMashupPlan({
      ostBpm: ostBaseBpm,
      vocalBpm: vocBaseBpm,
      gridOffsetMs: instDeck.gridOffsetMs,
      ostEntryHintSeconds: plan.ostEntrySeconds,
      vocalStartHintSeconds: plan.vocalVerseSeconds,
      ostDurationSeconds: instDeck.durationSeconds,
      vocalDurationSeconds: vocDeck.durationSeconds,
      ostVocals: oEnv.vocals && oEnv.vocals.length ? oEnv.vocals : undefined,
      ostOther: oEnv.other && oEnv.other.length ? oEnv.other : undefined,
      ostDrums: oEnv.drums && oEnv.drums.length ? oEnv.drums : undefined,
      vocals: vEnv && vEnv.length ? vEnv : undefined,
      ostFirstDownbeatSeconds: instDeck.firstDownbeatSeconds ?? undefined, // ALC-253-1/2
      vocalFirstDownbeatSeconds: vocDeck.firstDownbeatSeconds ?? undefined, // ALC-253-1/2
      // ALC-325 : profil OST × ROCK — si la platine secondaire porte une VRAIE voix principale
      // (densité vocale télémesurée ≥ 0,25, seuil ALC-242), l'intro purement instrumentale est
      // plafonnée à 4 mesures au lieu de 8 : la voix entre plus tôt, le phrasé reste stable.
      introInstrumentalMaxMeasures: (this.toStemsMeta(voc)?.vocalActivityRatio ?? 0) >= 0.25
        ? OST_INTRO_MAX_MEASURES_ROCK
        : undefined,
      chorusEndSeconds: Number.isFinite(plan.vocalChorusSeconds) ? plan.vocalChorusSeconds + vWin8 : 0,
      ostDrumsRms: this.toStemsMeta(inst)?.drumsRms, // Clause 7 : relais rythmique hybride
      vocalDrumsRms: this.toStemsMeta(voc)?.drumsRms,
    });
    this.ostPlan = {
      ostDeckId: inst,
      climaxSeconds: plan.climaxSeconds,
      ostEntrySeconds: cont.ostEntrySeconds,
      vocalVerseSeconds: cont.vocalStartSeconds,
      dialogueRisk: plan.dialogueRisk,
    };
    // ALC-320 : chapitres lisibles du plan (Intro / Entrée Voix / Refrain-Montée / Respiration / Final).
    // `chorusEndSeconds` et `breathingWindows` sont passés à l'IDENTIQUE de `computeContinuousOstMashupPlan`
    // et la respiration vient de `cont.respirationWindows` (même liste que le fondeur de gain) : ce que
    // le Rouleau affiche « Respiration Instru » est exactement ce que l'audio joue.
    this.ostChapters = buildArrangementChapters({
      ostBpm: ostBaseBpm,
      gridOffsetMs: instDeck.gridOffsetMs,
      ostFirstDownbeatSeconds: instDeck.firstDownbeatSeconds ?? undefined,
      ostEntrySeconds: cont.ostEntrySeconds,
      vocalStartSeconds: cont.vocalStartSeconds,
      chorusEndSeconds: Number.isFinite(plan.vocalChorusSeconds) ? plan.vocalChorusSeconds + vWin8 : undefined,
      bareOutroStartSeconds: cont.bareOutroStartSeconds,
      ostDurationSeconds: instDeck.durationSeconds,
      breathingWindows: cont.respirationWindows,
    });
    // ALC-329 : le plan d'alternance appel-réponse est reconstruit sur la structure qui VIENT d'être
    // jouée (score + strophes réelles) — le Rouleau affiche exactement ces tours de parole et ces
    // mesures d'échange, donc l'affichage ne peut pas diverger de l'exécution audio.
    this.rebuildCallResponsePlan();
    // Applique le Beatmatch continu verrouillé : OST 1.0x, vocal au ratio plié à l'octave.
    this.setDeckPitch(inst, 0);
    this.setDeckPitch(voc, Number(((cont.vocalPlaybackRate - 1) * 100).toFixed(3)));
    // (3) Recette stems (OST instrumentale, vocal acapella) + rôles WebAudio (ducking 1,8 kHz).
    this.setStemPreset(inst, 'instrumental');
    this.setStemPreset(voc, 'acapella');
    pi0?.setMashupRole('ost-instrumental');
    pv0?.setMashupRole('vocal');
    pi0?.setKeyLock(true); // Key Lock natif (preservesPitch) — conservé par défaut
    pv0?.setKeyLock(true);
    // ALC-328 : la voix secondaire EST calée (plan OST × vocal construit) → aucun repli, et le vocal
    // de la platine secondaire est LISSÉ (passe-bas doux 9,5 kHz + léger surcroît d'envoi de
    // réverbération) pour gommer les artefacts HTDemucs ; la voix de la platine instrumentale reste
    // coupée par le preset `instrumental`.
    this.vocalFallbackMode = resolveVocalFallback({ vocalAligned: true }).mode;
    // ALC-329 : renfort « qualité » du vocal de la platine secondaire (profil Radiohead : creux nasal
    // + shelf d'air, bornés hors du corps de la voix) — le texte chanté reste sèche-dominant.
    // ALC-331 : le taux d'étirement RÉEL est transmis — un vocal joué loin de 1,0× (beatmatch) perd
    // de la netteté sur les consonnes, la présence est alors légèrement appuyée (plafonnée).
    this.setVocalPolish(voc, true, true, 1 + (this.getDeck(voc).pitchPercent || 0) / 100);
    // ALC-250-1 : démarrage des DEUX platines dans le MÊME geste utilisateur (clic AUTO-MASHUP) —
    // plus AUCUN `el.play()`/seek() différés au franchissement d'ENTRÉE VOIX (bloqués par la
    // politique d'autoplay de WebView2 → platine B muette / galvanomètre-mort pendant que le mute
    // stems de A coupe la sortie). La voix de B est simplement fermée (gain 0) pendant l'intro de
    // A puis remontée à 1.0 par le fondeur de respiration (gate vocalGateSeconds) AU franchissement.
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: inst,
      vocalDeck: voc,
      targetEntrySeconds: cont.ostEntrySeconds,
      vocalStartSeconds: cont.vocalStartSeconds,
    };
    this.setTransport(voc, 'stopped');
    const [piR, pvR] = await Promise.all([this.prepareDeckPlayback(inst), this.prepareDeckPlayback(voc)]);
    // ALC-251-1 : DÉMARRAGE SIMULTANÉ A+B dans le MÊME geste utilisateur (Promise.all) — les deux
    // `Player` sont joués immédiatement au clic AUTO-MASHUP (aucun play()/seek() différé au
    // franchissement d'ENTRÉE VOIX : l'autoplay WebView2 les bloquerait → platine muette).
    const aWasPlaying = instDeck.transport === 'playing';
    // B démarre IMMÉDIATEMENT à `vocalStart − (ostEntry − A.position)` : quand A franchit
    // ostEntrySeconds, B est pile sur son downbeat d'entrée (aucun re-seek, aucun re-play tardif).
    const aNow = Math.max(0, instDeck.elapsedSeconds || 0);
    const lead = Math.max(0, cont.ostEntrySeconds - aNow);
    const bStart = Math.max(0, cont.vocalStartSeconds - lead);
    vocDeck.elapsedSeconds = bStart;
    if (!aWasPlaying) piR.seek(instDeck.elapsedSeconds);
    pvR.seek(bStart);
    this.setTransport(inst, 'playing');
    this.setTransport(voc, 'playing');
    // Voix de B fermée pendant l'intro de A — le gate (vocalGateSeconds) l'ouvre en fondu 60 ms
    // EXACTEMENT au franchissement d'ostEntrySeconds, sans toucher A ni rejouer quoi que ce soit.
    pvR.setStemVolume('vocals', 0, 1);
    // ALC-251-1 : ré-affirmation — drums/bass/other (A) conservent leur gain nominal 1.0 et
    // el.muted=false à l'ENTRÉE VOIX (jamais de cut silencieux sur la platine porteuse).
    this.applyStemMutes(inst);
    const plays: Promise<unknown>[] = [];
    if (!aWasPlaying) plays.push(piR.play());
    plays.push(pvR.play());
    await Promise.all(plays); // A + B audibles dès la même trame (galvanomètres A et B actifs)
    this._mashupRaf = 0;
    this.startOstDucking(inst, voc);
    // ALC-321 : fenêtres critiques de la platine INSTRUMENTALE (clé locale dissonante vs clé
    // principale, ou pic d'énergie médium) — dérivées des segments analysés, jamais d'un script Rust.
    this.contextualDuckWindows = computeContextualDuckWindows({
      segments: instDeck.segments,
      mainCamelot: instDeck.camelotKey || null,
    });
    // ALC-322 : jeu croisé — la platine vocale prête son `other` pendant chaque respiration.
    // ALC-322-2 : le gain est RELATIF au tissu `other` restant de l'OST (RMS mesuré sur les buffers
    // réellement décodés), plus un 0,35 absolu — « audible mais discrète, sans doublon ». Mesuré sur
    // 30 fenêtres réelles : un gain fixe laissait le complément au niveau du thème de l'OST (11/30
    // fenêtres où il le DÉPASSE) ; la loi relative ramène ces cas à 2/30.
    const instP0 = this.getPlayer(inst);
    const vocP0 = this.getPlayer(voc);
    const rateV = cont.vocalPlaybackRate;
    this._respirationComplements = computeRespirationComplements(cont.respirationWindows, {
      ostOtherRmsAt: (w) => instP0?.stemRms('other', w.startSeconds, w.endSeconds) ?? null,
      vocalOtherRmsAt: (w) => {
        // La platine vocale avance au taux `rateV` : la fenêtre OST [s, e] correspond au temps FICHIER
        // [vocalStart + (s − ostEntry)·rateV, … + (e − s)·rateV].
        const s = cont.vocalStartSeconds + (w.startSeconds - cont.ostEntrySeconds) * rateV;
        return vocP0?.stemRms('other', s, s + (w.endSeconds - w.startSeconds) * rateV) ?? null;
      },
    });
    // ALC-324 : allègement harmonique/spectral — clés éloignées (≥ 3 quintes hors relatif) ou tempos
    // décalés ⇒ `other` et les couches mélodiques concurrentes sont réduits sous le chant, la voix et
    // le thème principal restant clairs (respirations aérées). Jamais sous le plancher commun.
    const clash = mashupClashVerdict({
      camelotA: instDeck.camelotKey,
      camelotB: vocDeck.camelotKey,
      effectiveBpmA: inst === 'A' ? this.effectiveBpmA : this.effectiveBpmB,
      effectiveBpmB: voc === 'A' ? this.effectiveBpmA : this.effectiveBpmB,
    });
    // ALC-326 : sur un conflit franc (≥ 3 quintes, ex. 8A vs 11B) ou un écart de tempo marqué, la
    // concurrence sous le chant est réduite davantage quand la platine secondaire porte une vraie voix
    // principale (densité vocale télémesurée ≥ 0,25, même signal qu'ALC-325). La montée finale est
    // affinée en cours de lecture (voir la boucle du fondeur de respiration).
    const clashVocalActive = (this.toStemsMeta(voc)?.vocalActivityRatio ?? 0) >= 0.25;
    this._clashSeverity = clash.severity;
    this._clashVocalActive = clashVocalActive;
    const clashFactor = clashOtherFactor({
      severity: clash.severity,
      vocalActive: clashVocalActive,
      sequenceProgress: 0,
    });
    if (this.setHarmonicClash(inst, clashFactor)) {
      this.traceArrangement(
        'allègement',
        `${clash.severity} — ${clash.reason} → other ${clashFactor}${clashVocalActive ? ' (voix active)' : ''}`
      );
    }
    // ALC-331 : l'instrumental de la platine SECONDAIRE ne doit pas « froisser » le mashup sur un
    // conflit franc (≥ 3 quintes, ex. 8A vs 11B) : son `other` est coupé (creusé sur une simple
    // tension) sous la voix, drums/bass/vocals intacts, et JAMAIS si le DJ l'a coupé lui-même.
    const secPolicy = secondaryInstrumentalPolicy({
      severity: clash.severity,
      djOverrideOther: this._djStemOverride[voc]?.other === true,
      sequenceProgress: 0,
    });
    if (secPolicy.cutOther) {
      this.setStemPreset(voc, 'acapella');
      this.traceArrangement(
        'allègement',
        `instrumental secondaire (${voc}) coupé — ${clash.reason}`
      );
    } else if (secPolicy.blocked) {
      this.traceArrangement('allègement', `instrumental secondaire (${voc}) laissé tel quel — ${secPolicy.reason}`);
    } else if (secPolicy.factor < 1) {
      this.setHarmonicClash(voc, secPolicy.factor);
      this.traceArrangement('allègement', `instrumental secondaire (${voc}) creusé ${secPolicy.factor} — ${secPolicy.reason}`);
    }
    // ALC-331 : garde-fou de clarté — un lissage qui atténue l'articulation rendrait la voix sourde.
    const claritySpec = vocalPolishSpec('vocal', true, true);
    if (claritySpec) {
      const clarity = vocalClarityGuard(claritySpec);
      if (clarity.dulling) this.traceArrangement('clarté', clarity.reason, true);
    }
    // ALC-322 : dosage de la réverbération partagée adapté à la PISTE instrumentale (source du tissu
    // sonore) — une piste déjà dense en médiums/voix supporte moins de queue supplémentaire.
    const instMeta = this.toStemsMeta(inst);
    const wet = reverbWetForTrack({
      baseWet: GLUE_REVERB_DEFAULT_WET,
      midCongestionScore: instMeta?.midCongestionScore,
      vocalActivityRatio: instMeta?.vocalActivityRatio,
    });
    for (const d2 of [inst, voc] as DeckId[]) this.getPlayer(d2)?.setGlueReverbWet(wet);
    if (wet < GLUE_REVERB_DEFAULT_WET) {
      this.traceArrangement('reverb wet', `adaptatif ${wet.toFixed(3)} (plancher ${GLUE_REVERB_MIN_WET})`);
    }
    // ALC-336 : évalue automatiquement l'opportunité d'insérer le vocal du Deck A en écho spatialisé
    // face au lead vocal du Deck B (stems prêts, harmonie compatible, respirations/fins de phrase B).
    if (inst === 'A' && voc === 'B') {
      this.evaluateAndArmVocalEcho(cont.respirationWindows);
    } else {
      this.vocalEchoPlan = null;
      this.vocalEchoActive = false;
      this.getPlayer('A')?.clearVocalEchoProfile();
    }
    this.startOstBreathingFader(
      inst,
      voc,
      cont.respirationWindows,
      cont.vocalBridgeSkips,
      cont.ostEntrySeconds,
      this.contextualDuckWindows
    );
    this.logAudioWatchdog('ENTREE-VOIX immediat-geste', inst, voc); // ALC-249-2
    return;
  }

  /**
   * ALC-231 : pilote à 60 fps le Dynamic Orchestral Ducking — le creux à 1 800 Hz de l'OST suit
   * l'amplitude instantanée (0..1) du stem vocal opposé, lu à la position courante du lecteur vocal.
   */
  private startOstDucking(ostDeck: DeckId, vocDeck: DeckId) {
    this.stopOstDucking();
    const tick = () => {
      const po = this.getPlayer(ostDeck);
      const pv = this.getPlayer(vocDeck);
      if (!po || !pv || po.getMashupRole() !== 'ost-instrumental') {
        this.stopOstDucking();
        return;
      }
      const stillPlaying =
        this.getDeck(ostDeck).transport === 'playing' || this.getDeck(vocDeck).transport === 'playing';
      if (!stillPlaying) {
        po.updateDynamicOrchestralDucking(0);
        this.stopOstDucking();
        return;
      }
      const env = pv.getStemEnvelopes()?.vocals;
      const dur = this.getDeck(vocDeck).durationSeconds || 0;
      let value = 0;
      if (env && env.length && dur > 0) {
        const idx = Math.max(0, Math.min(env.length - 1, Math.floor((pv.position / dur) * env.length)));
        value = env[idx] ?? 0;
      }
      po.updateDynamicOrchestralDucking(
        value,
        // ALC-248-2 : plafond −3.0 dB — la richesse des cuivres/cordes/guitares de l'instrumental
        // est toujours conservée (plus d'étouffement ∕ creux).
        -3.0
      );
      this._ostDuckRaf = requestAnimationFrame(tick);
    };
    this._ostDuckRaf = requestAnimationFrame(tick);
  }

  /** Arrête la boucle de ducking et remet les creux à 0 dB (rôles conservés, repli silencieux). */
  private stopOstDucking() {
    if (this._ostDuckRaf) cancelAnimationFrame(this._ostDuckRaf);
    this._ostDuckRaf = 0;
    for (const id of ['A', 'B'] as DeckId[]) {
      this.getPlayer(id)?.updateDynamicOrchestralDucking(0);
    }
  }

  /**
   * ALC-249-2 : [AUDIO-WATCHDOG] — au franchissement d'ENTRÉE VOIX, logge l'état RÉEL
   * (muted/paused des <audio> + gain des GainNode + mutes/volumes du store) des 4 stems de A et B :
   * A doit garder `drums`+`bass`+`other` actifs, B doit garder `vocals` actif. Confirme sur la
   * vidéo qu'aucun mute stale / ducking n'a coupé une platine au déclenchement EXACT.
   */
  private logAudioWatchdog(what: string, inst: DeckId, voc: DeckId) {
    const snap = (id: DeckId) => {
      const d = this.getDeck(id);
      const p = this.getPlayer(id);
      return {
        mutes: d.stemMutes,
        vols: d.stemGains,
        els: p?.getStemMediaState() ?? null,
        gains: p ? Object.fromEntries(STEM_NAMES.map((n) => [n, p.stemGainValue(n)])) : null,
      };
    };
    console.log(
      `[AUDIO-WATCHDOG] ${what} · ${inst}=${JSON.stringify(snap(inst))} · ${voc}=${JSON.stringify(snap(voc))}`
    );
  }

  /**
   * ALC-237 / ALC-238-2 : Phrase-Synced Vocal Slicing — re-cale le lecteur vocal (seek) sur chaque
   * downbeat de l'OST jouée à 1.0x. Aucun pitch-shift : timbre et clé du vocal restent intacts.
   * ALC-238-2 : exécution fluide des silences — anti-clic 15 ms avant chaque seek, et quand
   * `ostElapsed` entre dans une fenêtre de respiration orchestrale (`mutedWindow === true`) OU que
   * `vocElapsed` atteint `slice.vocalEndSeconds` avant le prochain airSeconds : fondu SORTIE 30 ms
   * jusqu'à la prochaine tranche chantée active, puis fondu ENTREE 15 ms pile au seek sur le temps fort.
   */
  private startPhraseSyncSlicing(
    ostDeck: DeckId,
    vocDeck: DeckId,
    slices: PhraseSlice[],
    airOriginSeconds: number,
    breathingWindows: PhraseSyncedBreathingWindow[] = []
  ) {
    this.stopPhraseSyncSlicing();
    if (slices.length < 2) return;
    const startReal = performance.now();
    let idx = 1; // la slice 0 est la position initiale (pré-cue sur le couplet)
    let muted = false; // ALC-238-2 : vrai quand le vocal est atténué (respiration / fin de strophe)
    const vocalTarget = () => {
      const vs = this.getDeck(vocDeck);
      return vs.stemMutes.vocals ? 0 : clampStemVolume(vs.stemGains.vocals ?? 1);
    };
    const isMw = (i: number) => (i >= 0 && i < slices.length ? slices[i].mutedWindow : false);
    const inBreathing = (t: number) =>
      breathingWindows.some((w) => t >= w.startSeconds && t < w.endSeconds);
    const tick = () => {
      const pv = this.getPlayer(vocDeck);
      if (!pv) {
        this.stopPhraseSyncSlicing();
        return;
      }
      const still =
        this.getDeck(ostDeck).transport === 'playing' || this.getDeck(vocDeck).transport === 'playing';
      if (!still) {
        this.stopPhraseSyncSlicing();
        return;
      }
      // Air courant = entrée vocale (temps fichier OST à 1.0x) + temps réel écoulé depuis le départ :
      // à 1.0x, `air` est aussi l'ostElapsed utilisé pour les fenêtres de respiration.
      const air = airOriginSeconds + (performance.now() - startReal) / 1000;
      // (i) Frontières de phrase : micro-fondu anti-clic 15 ms AVANT le seek ; on ne rouvre le
      //     vocal (fondu 15 ms) que si la tranche suivante est CHANTÉE et hors respiration.
      while (idx < slices.length && air >= slices[idx].airSeconds) {
        const nextMuted = isMw(idx) || inBreathing(air);
        pv.setStemVolume('vocals', 0.0001, 15); // fondu quasi-silence : plus aucun clic de seek
        pv.seek(slices[idx].vocalFileSeconds); // tranche recalée sur le temps fort (1.0x, pitch intact)
        const restore = vocalTarget();
        if (restore > 0 && !nextMuted) {
          setTimeout(() => this.getPlayer(vocDeck)?.setStemVolume('vocals', restore, 15), 25);
          muted = false;
        } else {
          muted = true; // restera muette pendant la respiration / la tranche mutedWindow
        }
        idx++;
      }
      // (ii) Respiration orchestrale / fin acoustique de tranche dépassée avant la frontière :
      //      fondu SORTIE 30 ms. La RÉOUVERTURE (fade 15 ms) n'est JAMAIS faite ici — elle a lieu
      //      exclusivement au franchissement EXACT du `airSeconds` de la prochaine tranche (ALC-239-2),
      //      dans la boucle de frontières ci-dessus (le `seek` = downbeat post-break).
      const current = slices[idx - 1];
      const vocPos = pv.position;
      const nextAir = idx < slices.length ? slices[idx].airSeconds : Number.POSITIVE_INFINITY;
      const atEnd =
        !!current && current.vocalEndSeconds > 0 && air < nextAir && vocPos > current.vocalEndSeconds + 0.02;
      const mustMute = inBreathing(air) || isMw(idx - 1) || atEnd;
      if (mustMute && !muted) {
        pv.setStemVolume('vocals', 0, 30); // gating 30 ms jusqu'à la prochaine tranche chantée
        muted = true;
      }
      this._sliceRaf = requestAnimationFrame(tick);
    };
    this._sliceRaf = requestAnimationFrame(tick);
  }

  private stopPhraseSyncSlicing() {
    if (this._sliceRaf) cancelAnimationFrame(this._sliceRaf);
    this._sliceRaf = 0;
  }

  /**
   * ALC-246-2 : respiration macro de l'OST — le vocal reste EN CONTINU (aucun seek), seul son gain
   * est fondu en douceur (fade 180 ms out/in) pendant les fenêtres `breathingWindows` (INTRO /
   * DIALOGUE / THÈME OST SOLO). Le lecteur vocal avance en phase en arrière-plan.
   */
  private startOstBreathingFader(
    ostDeck: DeckId,
    vocDeck: DeckId,
    windows: { startSeconds: number; endSeconds: number }[],
    skips: { triggerOstSeconds: number; jumpToVocalSeconds: number }[] = [],
    vocalGateSeconds = 0,
    duckWindows: ContextualDuckWindow[] = []
  ) {
    this.stopOstBreathingFader();
    if (!windows.length && !skips.length && !(vocalGateSeconds > 0)) return;
    const startReal = performance.now();
    const airOrigin = this.getDeck(ostDeck).elapsedSeconds || 0;
    this._lastBreathIn = false;
    // ALC-320 : la PREMIÈRE ouverture (gate ENTRÉE VOIX) se fait en 60 ms ; toute RÉOUVERTURE après
    // une respiration se fait en 180 ms, symétrique du fondu de sortie — la voix sort et revient en
    // fondu, jamais de coupure sèche (ni à l'aller ni au retour).
    let opened = false;
    let skipIdx = 0; // ALC-248-3 : ponts instrumentaux du vocal à sauter (fondu 40 ms + seek)
    const tick = () => {
      const pv = this.getPlayer(vocDeck);
      if (!pv) {
        this.stopOstBreathingFader();
        return;
      }
      const still =
        this.getDeck(ostDeck).transport === 'playing' || this.getDeck(vocDeck).transport === 'playing';
      if (!still) {
        this.stopOstBreathingFader();
        return;
      }
      // Air = temps OST réel (1.0x) depuis le déclenchement.
      const air = airOrigin + (performance.now() - startReal) / 1000;
      const vs = this.getDeck(vocDeck);
      // ALC-250-1 : gate d'entrée — la voix de B reste FERMÉE jusqu'au downbeat ENTRÉE VOIX
      // (vocalGateSeconds) même si aucune fenêtre de respiration ne couvre l'intro (aucune fuite).
      const gateOpen = air >= vocalGateSeconds;
      const target = vs.stemMutes.vocals ? 0 : clampStemVolume(vs.stemGains.vocals ?? 1);
      // ALC-248-3 : dès l'entrée d'un pont vocal vide (≥ 8 mesures), fondu 40 ms + avance du vocal
      // au downbeat (4 mesures) du couplet/refrain suivant — plus jamais 45 s de vide vocal.
      // ALC-249-2 : garde-fou de lancement — on ne saute JAMAIS un pont si la platine vocale est
      // déjà à/après la cible (démarrage de B à vocalStartSeconds == cible → pas de saut inutile
      // qui reprogrammerait un muting 40 ms sur une voix à peine lancée).
      if (
        gateOpen &&
        skipIdx < skips.length &&
        air >= skips[skipIdx].triggerOstSeconds &&
        this.getDeck(vocDeck).elapsedSeconds < skips[skipIdx].jumpToVocalSeconds - 0.01
      ) {
        pv.setStemVolume('vocals', 0, 40);
        pv.seek(skips[skipIdx].jumpToVocalSeconds);
        const restore = target;
        setTimeout(() => this.getPlayer(vocDeck)?.setStemVolume('vocals', restore, 40), 80);
        skipIdx++;
      }
      const inWindow = windows.some((w) => air >= w.startSeconds && air < w.endSeconds);
      const audible = gateOpen && !inWindow;
      // ALC-321 : ducking CONTEXTUEL — sur une fenêtre modulante ou dense pendant que la voix chante,
      // le stem `other` de l'instrumental est adouci (0,30) sans toucher drums/bass ; hors fenêtre ou
      // voix coupée, retour au mix nominal. Rampe douce 120 ms, valeur jamais nulle.
      if (duckWindows.length) {
        const duckWin = contextualDuckWindowAt(duckWindows, air);
        const voiceOn = audible && !vs.stemMutes.vocals;
        this.setContextualDuck(ostDeck, contextualOtherGain(duckWin, voiceOn));
      }
      // ALC-322 : jeu croisé — pendant une respiration instrumentale, la platine VOCALE prête son
      // `other` (riff/mélodie de la piste chantée) puis le referme à la sortie : la voix se tait, un
      // élément complémentaire prend le relais, la voix revient — jamais un trou instrumental sec.
      // ALC-322-2 : le complément est ouvert AVEC son passe-haut (250 Hz) — sa bande basse doublerait
      // la basse/batterie de l'OST ; ouverture et filtre sont relâchés ensemble.
      if (this._respirationComplements.length) {
        const comp = respirationComplementAt(this._respirationComplements, air);
        this.setStemComplement(vocDeck, 'other', comp ? comp.gain : null, CONTEXTUAL_DUCK_RAMP_MS, comp ? comp.highPassHz : null);
      }
      // ALC-336 : pilote temporel de l'écho vocal A → B — ouvre `A.vocals` uniquement sur les
      // créneaux d'écho planifiés (rampe douce 80 ms, profil spatial HP 360 / LP 3800 + Glue Send),
      // et referme immédiatement (65 ms) si B reprend une phrase dense hors respiration ou si le DJ
      // coupe manuellement `vocals` sur A (`_djStemOverride`).
      if (ostDeck === 'A' && vocDeck === 'B' && this.vocalEchoPlan?.eligible) {
        const bDenseVocalNow = audible && !vs.stemMutes.vocals && !inWindow;
        const echoSlot = vocalEchoSlotAt(
          this.vocalEchoPlan,
          air,
          bDenseVocalNow,
          !!this._djStemOverride.A?.vocals
        );
        const wantEcho = echoSlot != null;
        if (wantEcho !== this.vocalEchoActive) {
          this.vocalEchoActive = wantEcho;
        }
        this.setStemComplement(
          'A',
          'vocals',
          echoSlot ? echoSlot.gain : null,
          wantEcho ? VOCAL_ECHO_RAMP_MS : VOCAL_ECHO_CLOSE_RAMP_MS
        );
      }
      // ALC-326 : sur la MONTÉE FINALE (dernier quart de la séquence), l'empilement spectral est
      // plafonné — jamais de surcharge de `other` sous le chant pendant les builds ; en amont, on
      // revient au facteur du verdict (voix active ou non). Idempotent, une seule écriture de gain.
      if (this._clashSeverity !== 'none') {
        const dur = this.getDeck(ostDeck).durationSeconds;
        const progress = dur > 0 ? this.getDeck(ostDeck).elapsedSeconds / dur : 0;
        this.setHarmonicClash(
          ostDeck,
          clashOtherFactor({
            severity: this._clashSeverity,
            vocalActive: this._clashVocalActive,
            sequenceProgress: progress,
          })
        );
      }
      if (audible !== this._lastBreathIn || audible) {
        // ALC-251-1 : ouverture de la voix EXACTEMENT au franchissement d'ENTRÉE VOIX en fondu
        // **60 ms** (0 → 1) ; ALC-320 : respiration instrumentale fondue **180 ms** sortie ET retour
        // (la réouverture après respiration n'est plus un 60 ms asymétrique).
        const opening = audible && !this._lastBreathIn;
        const fadeMs = opening && !opened ? 60 : 180;
        pv.setStemVolume('vocals', audible ? target : 0, fadeMs);
        this._lastBreathIn = audible;
        if (audible) opened = true;
      }
      this._breathRaf = requestAnimationFrame(tick);
    };
    this._breathRaf = requestAnimationFrame(tick);
  }

  private stopOstBreathingFader() {
    if (this._breathRaf) cancelAnimationFrame(this._breathRaf);
    this._breathRaf = 0;
    this._lastBreathIn = false;
    // ALC-321/322 : la fin du mashup relâche ducking, compléments et overrides DJ (mix nominal), et
    // restaure le dosage nominal de la réverbération partagée.
    this.releaseContextualDuck();
    for (const id of ['A', 'B'] as DeckId[]) this.getPlayer(id)?.setGlueReverbWet(GLUE_REVERB_DEFAULT_WET);
  }

  /** ALC-196-2 : 🎛 INST SEUL — lance l'instrumentale et arme la vocale (déclenchement manuel). */
  async launchInstWaitManualVocal() {
    // ALC-231 : reset des rôles WebAudio du profil OST éventuellement précédent.
    this.getPlayer('A')?.setMashupRole('none');
    this.getPlayer('B')?.setMashupRole('none');
    this.ostPlan = null;
    this.ostChapters = []; // ALC-320 : la structure affichée suit le plan
    this.stopOstDucking();
    const roles = resolveMashupRoles(this.deckA, this.deckB);
    const inst = roles.instDeck;
    const voc = roles.vocalDeck;
    this.mashupLaunchState = { mode: 'manual-vocal-wait', instDeck: inst, vocalDeck: voc, targetEntrySeconds: null, vocalStartSeconds: null };
    const instDeck = this.getDeck(inst);
    const [pi] = await Promise.all([this.prepareDeckPlayback(inst), this.prepareDeckPlayback(voc)]);
    pi.seek(instDeck.elapsedSeconds);
    this.setTransport(inst, 'playing');
    await pi.play();
  }

  /** ALC-196-2 : 🎤 LANCER VOCAL MAINTENANT — démarre la platine vocale à la milliseconde du clic. */
  async triggerManualVocalNow() {
    const st = this.mashupLaunchState;
    if (st.mode !== 'manual-vocal-wait') return;
    const voc = st.vocalDeck;
    const pv = this.getPlayer(voc);
    if (!pv) return;
    pv.seek(this.getDeck(voc).elapsedSeconds);
    this.setTransport(voc, 'playing');
    await pv.play();
    this.mashupLaunchState = { ...st, mode: 'playing' };
  }

  /** ALC-196-2 : ⏸ PAUSE — coupe proprement les deux platines (pause + suspend) et remet à zéro. */
  pauseMashupLaunch() {
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    this._mashupRaf = 0;
    this.stopOstDucking(); // ALC-231 : coupure du ducking orchestral (creux ramené à 0 dB)
    this.stopPhraseSyncSlicing(); // ALC-237 : coupure du re-cale strophe par strophe
    this.stopOstBreathingFader(); // ALC-246-2 : coupure du fondeur de respiration (gain vocal restauré)
    const pa = this.getPlayer('A');
    const pb = this.getPlayer('B');
    pa?.pause();
    pb?.pause();
    this.setTransport('A', 'paused');
    this.setTransport('B', 'paused');
    this.mashupLaunchState = { mode: 'idle', instDeck: 'A', vocalDeck: 'B', targetEntrySeconds: null, vocalStartSeconds: null };
  }

  // ALC-227 : ⇄ RELAIS A ↔ B — relais vocal BIDIRECTIONNEL quantifié à la strophe suivante.
  vocalRelayState = $state<{
    activeSpeaker: 'A' | 'B';
    pendingTarget: 'A' | 'B' | null;
    triggerAtSeconds: number | null;
  }>({
    activeSpeaker: 'A',
    pendingTarget: null,
    triggerAtSeconds: null,
  });

  /**
   * ALC-329 : plan d'alternance appel-réponse en vigueur — construit par `rebuildCallResponsePlan()`
   * à partir de la MÊME structure que l'audio consomme et exposé tel quel au Rouleau : ce qui est
   * affiché (tours de parole, respirations, mesures d'échange) est exactement ce qui est joué.
   */
  vocalCallResponsePlan = $state<CallResponsePlan | null>(null);

  /**
   * ALC-336 : plan d'écho vocal A → B décidé par `evaluateVocalEchoOpportunity` — exposé tel quel
   * au Rouleau (badge `ÉCHO VOIX A` + créneaux sur piste A) afin que l'UI et l'audio lisent le MÊME
   * objet, sans divergence possible.
   */
  vocalEchoPlan = $state<VocalEchoPlan | null>(null);
  /** ALC-336 : vrai pendant qu'un créneau d'écho vocal A est effectivement ouvert en lecture. */
  vocalEchoActive = $state(false);

  /**
   * ALC-336 : évalue l'opportunité d'insérer le vocal du Deck A en écho rythmique spatialisé face
   * au vocal principal du Deck B, puis arme le profil spatial sur le Player A si le duo est éligible.
   */
  evaluateAndArmVocalEcho(
    bBreathWindows: { startSeconds: number; endSeconds: number }[] = [],
    bPhraseEnds: { endSeconds: number; nextStartSeconds?: number }[] = []
  ): VocalEchoPlan {
    const pA = this.getPlayer('A');
    const pB = this.getPlayer('B');
    const vocalsReadyA =
      this.deckA.stemsStatus === 'ready' || !!pA?.hasStemsLoaded();
    const vocalsReadyB =
      this.deckB.stemsStatus === 'ready' || !!pB?.hasStemsLoaded() || !!pB?.isPlaybackReady();

    // Complète les fins de phrases de B depuis l'enveloppe vocale si non fournies explicitement.
    let phraseEnds = bPhraseEnds;
    if (!phraseEnds.length) {
      const envB = this.stanzasOf('B');
      if (envB && (this.deckB.durationSeconds || 0) > 0) {
        const stanzas = extractVocalStanzas(
          envB,
          this.deckB.durationSeconds,
          this.effectiveBpmB || 120,
          this.deckB.gridOffsetMs || 0
        );
        const derived: { endSeconds: number; nextStartSeconds?: number }[] = [];
        for (let i = 0; i < stanzas.length; i++) {
          const cur = stanzas[i];
          const next = stanzas[i + 1];
          if (cur.end > cur.start) {
            derived.push({
              endSeconds: cur.end,
              nextStartSeconds: next ? next.start : undefined,
            });
          }
        }
        phraseEnds = derived;
      }
    }

    const plan = evaluateVocalEchoOpportunity({
      vocalsReadyA,
      vocalsReadyB,
      djCutVocalsA: !!this._djStemOverride.A?.vocals,
      djCutVocalsB: !!this._djStemOverride.B?.vocals,
      vocalActivityA: this.toStemsMeta('A')?.vocalActivityRatio ?? null,
      camelotA: this.deckA.camelotKey,
      camelotB: this.deckB.camelotKey,
      effectiveBpmA: this.effectiveBpmA,
      effectiveBpmB: this.effectiveBpmB,
      masterBpm: this.effectiveBpmA || this.effectiveBpmB || 120,
      firstDownbeatSeconds: this.deckA.firstDownbeatSeconds ?? 0,
      durationSeconds: Math.max(this.deckA.durationSeconds || 0, this.deckB.durationSeconds || 0),
      bBreathWindows,
      bPhraseEnds: phraseEnds,
    });

    this.vocalEchoPlan = plan;
    this.vocalEchoActive = false;
    if (plan.eligible) {
      pA?.setVocalEchoProfile(true);
      this.traceArrangement('écho voix A', plan.reason);
    } else {
      pA?.clearVocalEchoProfile();
    }
    return plan;
  }

  /**
   * ALC-330 : l'alternance appel-réponse est-elle ARMÉE ? Armée, elle s'exécute **toute seule** en
   * cours de lecture (le tick de `syncPlayback` applique chaque tour du plan) au lieu de n'exister
   * que sur le papier — c'est le correctif du « l'alternance ne se produit pas à l'écoute réelle ».
   */
  callResponseEnabled = $state(false);
  /** ALC-330 : platine qui tient la parole à cet instant (état d'exécution, non décoratif). */
  private _callResponseSpeaker: RelaySpeaker = 'A';
  /** ALC-330 : dernière mesure traitée — idempotence : un seul passage par mesure, jamais de re-rampe. */
  private _callResponseLastBar = 0;

  /**
   * ALC-335 : mutes de voix AVANT que l'alternance ne prenne la main. L'automate écrit `stemMutes.vocals`
   * sur les deux platines ; les rendre tels quels à la fin de séquence (ou à un désarmement) évite de
   * laisser une voix définitivement coupée par l'automatisme — un état résiduel qui s'entendait comme
   * une voix « perdue » en fin de morceau.
   */
  private _callResponseMutesBackup: { A: boolean; B: boolean } | null = null;
  /** ALC-331 : l'auto-armement a-t-il déjà été tenté pour la séquence en cours ? (jamais deux fois) */
  private _callResponseAutoArmed = false;

  /** Réinitialise l'état du relais (STOP / EJECT / swap) — plan affiché et alternance continues. */
  resetVocalRelay() {
    this.vocalRelayState = { activeSpeaker: 'A', pendingTarget: null, triggerAtSeconds: null };
    this.vocalCallResponsePlan = null; // ALC-329 : aucune structure affichée hors séquence
    this.callResponseEnabled = false; // ALC-330 : plus aucune alternance automatique hors séquence
    this._callResponseLastBar = 0;
    this._callResponseAutoArmed = false; // ALC-331 : la prochaine séquence peut s'armer d'elle-même
  }

  /**
   * ALC-329 : (re)construit le plan d'alternance appel-réponse depuis la structure RÉELLE — portée
   * du score (chapitres) et débuts de strophe des deux voix convertis en mesures par leur propre
   * grille. Fonction consommée par l'affichage du Rouleau ; l'audio suit le même objet.
   */
  rebuildCallResponsePlan(endBarOverride?: number) {
    const beatOf = (id: DeckId) => 60 / ((id === 'A' ? this.effectiveBpmA : this.effectiveBpmB) || 120);
    const barsOf = (id: DeckId) => {
      const d = this.getDeck(id);
      return Math.max(1, Math.floor((d.durationSeconds || 0) / (4 * beatOf(id))));
    };
    let endBar = endBarOverride && endBarOverride > 0 ? Math.round(endBarOverride) : Math.max(barsOf('A'), barsOf('B'));
    if (this.ostChapters.length) {
      endBar = Math.max(endBar, this.ostChapters[this.ostChapters.length - 1].endBar);
    }
    const stanzasInBars = (id: DeckId): number[] => {
      const d = this.getDeck(id);
      const env = this.stanzasOf(id);
      if (!env) return [];
      const beat = beatOf(id);
      const offset = (d.gridOffsetMs || 0) / 1000;
      return extractVocalStanzas(env, d.durationSeconds || 0, id === 'A' ? this.effectiveBpmA : this.effectiveBpmB, d.gridOffsetMs || 0)
        .map((st) => Math.max(1, Math.round((st.start - offset) / (4 * beat)) + 1));
    };
    this.vocalCallResponsePlan = planVocalCallResponse({
      startBar: 1,
      endBar,
      stanzaStarts: { A: stanzasInBars('A'), B: stanzasInBars('B') },
    });
    // ALC-330 : les bornes du plan sont CALÉES sur les repères réels du Rouleau (mesures de la
    // partition + chapitres de structure). L'exécution audio tombe donc exactement sur les
    // indicateurs affichés — et le verdict d'alignement est publié pour l'UI.
    const markers = [
      ...this.ostChapters.map((c) => c.bar),
      ...(this.activeArrangementScore?.timeline ?? []).map((t) => t.bar),
    ];
    const aligned = alignCallResponseToMarkers(this.vocalCallResponsePlan, markers, CALL_RESPONSE.markerToleranceMeasures);
    this.vocalCallResponsePlan = aligned;
    const verdict = callResponseFollowsRows(aligned, markers);
    this.callResponseAligned = markers.length === 0 ? true : verdict.aligned;
  }

  /** ALC-330 : chaque échange du plan tombe-t-il sur un repère du Rouleau ? (publié pour l'UI) */
  callResponseAligned = $state(true);

  /** ALC-330 : mesure courante de la platine maître (A si elle joue, sinon B) — axe du plan. */
  private masterBarNow(): number {
    const id: DeckId = this.deckA.transport === 'playing' ? 'A' : 'B';
    const d = this.getDeck(id);
    const bpm = id === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const beat = 60 / (bpm || 120);
    return Math.max(1, Math.round((d.elapsedSeconds || 0) / (4 * beat)) + 1);
  }

  /**
   * ALC-330 — EXÉCUTION DE L'ALTERNANCE EN COURS DE LECTURE. Appelé par le tick de position : à
   * chaque nouvelle mesure, si le créneau courant du plan ne correspond plus à la platine qui tient
   * la parole, l'échange est appliqué **par rampes** (la voix qui cède est fermée avec un mute
   * DIFFÉRÉ, celle qui prend la parole est ouverte par la même rampe) — jamais une coupure sèche.
   * Une **respiration** ne fait chanter personne : elle retire la voix courante et laisse
   * l'accompagnement, puis le tour suivant rouvre. Idempotent : une seule application par mesure.
   */
  private tickCallResponse() {
    // ALC-337 : sur une partition avec refrains doublés, le plan dédié possède seul les mutes vocals
    // des occurrences. Ne pas laisser l'alternance générique appel-réponse se battre avec lui.
    if (this.arrangementScorePlaying && this.sequenceVocalDoublePlan?.enabled) return;
    if (!this.callResponseEnabled) {
      // ALC-331/335 : ARMEMENT AUTOMATIQUE — dès qu'une SÉQUENCE est lancée (mashup ou partition) et
      // que les deux platines portent une voix exploitable, l'alternance s'arme d'elle-même. ALC-335 :
      // la condition « les deux voix actuellement audibles » a été RETIRÉE — la recette de mashup coupe
      // la voix de la platine instrumentale (ex. `instA_vocB` coupe `vocals` sur A), ce qui interdisait
      // toute alternance : seule la voix B s'entendait. Seule une voix coupée À LA MAIN par le DJ (geste
      // manuel, `_djStemOverride`) reste protégée.
      if (this._callResponseAutoArmed) return;
      const sequenceActive = this.arrangementScorePlaying || this.mashupLaunchState.mode !== 'idle';
      const arm = canArmCallResponse({
        plan: this.vocalCallResponsePlan,
        aVocalsAvailable: this.deckA.stemsStatus === 'ready',
        bVocalsAvailable: this.deckB.stemsStatus === 'ready',
        aVocalsDjCut: this._djStemOverride.A?.vocals === true,
        bVocalsDjCut: this._djStemOverride.B?.vocals === true,
        sequenceActive,
      });
      if (!arm.armed) return;
      this.rebuildCallResponsePlan();
      this.callResponseEnabled = true;
      this._callResponseAutoArmed = true;
      // ALC-335 : mémorise les mutes de voix AVANT que l'alternance ne prenne la main — ils seront
      // rendus tels quels à la fin de séquence (aucun mute résiduel laissé par l'automate).
      this._callResponseMutesBackup = { A: !!this.deckA.stemMutes.vocals, B: !!this.deckB.stemMutes.vocals };
      this._callResponseSpeaker = this.deckA.stemMutes.vocals ? 'A' : 'B';
      this._callResponseLastBar = 0;
      this.traceArrangement('alternance', `auto-armée — ${arm.reason}`);
    }
    const plan = this.vocalCallResponsePlan;
    if (!plan || !plan.windows.length) return;
    const bar = this.masterBarNow();
    if (bar === this._callResponseLastBar) return;
    // ALC-335 : un changement d'AXE n'est pas un changement de musique. Quand une platine s'arrête
    // (fin de son morceau), `masterBarNow()` repasse sur l'autre platine et sa mesure REPART BAS : le
    // créneau du plan changeait alors sans raison et l'alternance fermait la voix encore audible —
    // c'était l'une des « micro-coupures en fin de séquence ». Aucun relais sur une marche arrière d'axe.
    if (bar < this._callResponseLastBar) {
      this._callResponseLastBar = bar;
      return;
    }
    this._callResponseLastBar = bar;
    // ALC-335 : dans les dernières mesures de la séquence, le tour en cours est TENU (aucun échange).
    const finalHold = callResponseFinalHold({ plan, bar });
    const step: CallResponseStep = callResponseStep({
      plan,
      bar,
      currentSpeaker: this._callResponseSpeaker,
      djCut: {
        A: this._djStemOverride.A?.vocals === true,
        B: this._djStemOverride.B?.vocals === true,
      },
      finalHold,
    });
    if (!step.handover || !step.speaker) return;
    if (step.closeDeck) {
      this.getDeck(step.closeDeck).stemMutes.vocals = true;
      this.applyStemMutes(step.closeDeck, step.rampMs);
    }
    if (step.openVocals) {
      this.getDeck(step.speaker).stemMutes.vocals = false;
      this.applyStemMutes(step.speaker, step.rampMs);
    }
    this._callResponseSpeaker = step.speaker;
    this.vocalRelayState = { activeSpeaker: step.speaker, pendingTarget: null, triggerAtSeconds: null };
  }

  /** ALC-330 : désarme l'alternance automatique (le relais redevient manuel). */
  disarmCallResponse() {
    this.callResponseEnabled = false;
    this._callResponseLastBar = 0;
    // ALC-335 : le désarmement REND les mutes d'avant l'alternance par une rampe douce (≥ 100 ms →
    // mute matériel différé, cf. ALC-320) : l'automate ne laisse pas une voix fermée derrière lui.
    this.restoreCallResponseMutes(CONTEXTUAL_DUCK_RAMP_MS);
    this._callResponseAutoArmed = true; // ALC-331 : un désarmement manuel ne se ré-arme pas tout seul
  }

  /**
   * ALC-335 : rend aux deux platines les mutes de voix d'AVANT l'alternance (mémorisés à l'armement),
   * par une rampe douce. Sans sauvegarde, ne fait rien (rien à rendre). Idempotent.
   */
  private restoreCallResponseMutes(rampMs = CONTEXTUAL_DUCK_RAMP_MS) {
    const backup = this._callResponseMutesBackup;
    if (!backup) return;
    this._callResponseMutesBackup = null;
    for (const id of ['A', 'B'] as DeckId[]) {
      if (!!this.getDeck(id).stemMutes.vocals === backup[id]) continue; // déjà dans l'état voulu
      this.getDeck(id).stemMutes.vocals = backup[id];
      this.applyStemMutes(id, rampMs);
    }
  }

  /**
   * ALC-329 : ÉCHANGE DE PAROLE par rampes — la voix qui cède est fermée par une rampe assez LONGUE
   * pour que le mute matériel soit différé (ALC-320 : sans cela la rampe n'est jamais entendue et la
   * voix est bel et bien coupée sèche), la voix qui prend la parole est ouverte par la même rampe.
   * Jamais de coupure dure : c'est ce qui supprime les à-coups d'appel-réponse.
   */
  private handOverVoice(close: DeckId, open: DeckId, rampMs: number) {
    const rc = Math.max(100, rampMs || CALL_RESPONSE.handoverRampMs);
    // ALC-414 — VERROU DUR « ZÉRO CHEVAUCHEMENT VOCAL » : sur une partition, l'alternance ne prend la
    // parole sur une platine que si le repère courant la laisse chanter. Sinon elle n'écrit RIEN (ni
    // ouverture, ni fermeture) : le repère reste l'autorité et deux voix ne peuvent plus se superposer.
    if (this.arrangementCut(open, 'vocals')) return;
    this.getDeck(close).stemMutes.vocals = true;
    this.applyStemMutes(close, rc);
    this.getDeck(open).stemMutes.vocals = false;
    this.applyStemMutes(open, rc);
  }

  /**
   * ALC-414 — CALAGE DE B SUR UN VRAI DÉBUT DE PHRASE à chaque entrée vocale : à l'instant où la voix
   * d'une platine passe de muette à active sur une partition, sa tête de lecture ne doit tomber ni
   * dans un silence de plus d'une mesure, ni au milieu d'une phrase déjà entamée. Sinon on recale
   * proprement la lecture sur le début de la strophe suivante, quantifié au downbeat, avec un fondu
   * court anti-clic (la voix se ferme, la tête saute, le repère la rouvre).
   *
   * La décision est prise par la loi PURE `vocalEntryRealignTargetSeconds` (stemMix) ; cette méthode ne
   * fait que l'appliquer au lecteur. Rend `true` quand un recalage a eu lieu.
   */
  private realignVocalEntryOnPhrase(id: DeckId): boolean {
    const d = this.getDeck(id);
    const p = this.getPlayer(id);
    if (!p || d.transport !== 'playing') return false;
    const env = this.stanzasOf(id);
    if (!env || !env.length || !(d.durationSeconds > 0)) return false;
    const bpm = id === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
    const safeBpm = bpm > 0 ? bpm : 120;
    const stanzas = extractVocalStanzas(env, d.durationSeconds, safeBpm, d.gridOffsetMs || 0);
    if (!stanzas.length) return false;
    const target = vocalEntryRealignTargetSeconds({
      positionSeconds: d.elapsedSeconds,
      barSeconds: 4 * (60 / safeBpm),
      stanzas,
      gridOffsetSeconds: (d.gridOffsetMs || 0) / 1000,
    });
    if (target == null || target <= d.elapsedSeconds) return false;
    // Anti-clic : la voix se ferme AVANT le saut. ALC-421 — ELLE DOIT SE ROUVRIR ICI : le repère a été
    // appliqué AVANT ce recalage (`applyDeckArrangementMutes`), donc rien d'autre ne rejouerait la loi de
    // gains — la voix restait fermée (gain 0 + élément média muet) alors que le rouleau l'annonçait :
    // c'était la cause du « bloc vocal visible mais muet à l'écoute ». On rejoue la loi de gains de la
    // platine APRÈS le saut, avec la même rampe de fondu.
    p.setStemVolume('vocals', 0, VOCAL_ENTRY_REALIGN.fadeMs);
    p.seek(target);
    d.elapsedSeconds = target;
    this.applyStemMutes(id, VOCAL_ENTRY_REALIGN.fadeMs);
    this.traceVocalRoute(id, 'realign-apres-seek');
    this.traceArrangement(
      'phrasé',
      `entrée vocale recalée sur un vrai début de phrase — ${id} → ${target.toFixed(2)} s`
    );
    return true;
  }

  /**
   * ALC-421 — **ÉTAT RÉEL de la chaîne vocale d'une platine**, pour le diagnostic : mode stems, élément
   * média (`el.muted` / pause), gain du stem, dry/wet du rack FX et porte de platine. Aucune donnée de
   * session, aucun secret : uniquement des nombres et des booléens du graphe audio.
   */
  private vocalRouteActual(id: DeckId): VocalRouteActual | null {
    const p = this.getPlayer(id);
    if (!p) return null;
    // ALC-421 : le diagnostic est STRICTEMENT non intrusif — un lecteur partiel (doublure de test,
    // lecteur d'une version antérieure) ne doit jamais interrompre la boucle de partition. Toute lecture
    // manquante vaut `null`, et une exception est absorbée.
    try {
      const media = typeof p.getStemMediaState === 'function' ? p.getStemMediaState() : null;
      const buses = typeof p.fxBusGains === 'function' ? p.fxBusGains() : { dry: null, wet: null };
      return {
        stemModeActive: typeof p.isStemModeActive === 'function' ? p.isStemModeActive() : true,
        mediaMuted: media?.vocals?.muted ?? null,
        mediaPaused: media?.vocals?.paused ?? null,
        stemGain: typeof p.stemGainValue === 'function' ? p.stemGainValue('vocals') : null,
        dryGain: buses.dry,
        wetGain: buses.wet,
        deckGate: typeof p.deckGateValue === 'function' ? p.deckGateValue() : null,
        currentTime: typeof p.position === 'number' ? p.position : 0,
      };
    } catch {
      return null;
    }
  }

  /** ALC-421 — l'intention d'un repère pour une platine : porte-t-elle la voix, le DJ l'a-t-il coupée ? */
  private vocalRouteIntent(id: DeckId) {
    const d = this.getDeck(id);
    return {
      deck: id,
      blockAsksVocals: this.arrangementScorePlaying === true && this._arrangementMutes[id]?.vocals === false,
      djVocalMuted: !!d.stemMutes.vocals,
      inArrangement: this.arrangementScorePlaying === true,
    };
  }

  /**
   * ALC-421 — journal `[VOCAL-B-TRACE]` au franchissement d'un bloc vocal : ce que le rouleau annonce,
   * ce que le lecteur fait réellement, et le défaut éventuel. Une seule ligne, sur `console.log`.
   */
  traceVocalRoute(id: DeckId, cause: string): void {
    // ALC-421 : un journal ne casse JAMAIS la lecture — toute erreur de diagnostic est absorbée ici.
    try {
      const intent = this.vocalRouteIntent(id);
      const actual = this.vocalRouteActual(id);
      const defect = vocalRouteDefect(intent, actual);
      const existing = this._arrangementMutes[id]?.vocals;
      console.log(
        vocalRouteTraceLine({
          deck: id,
          cause,
          bar: existing === undefined ? null : this.arrangementBarNow ?? null,
          intent,
          actual,
          defect,
        })
      );
    } catch {
      /* diagnostic uniquement */
    }
  }

  /**
   * ALC-421 — **RÉPARATION** : le rouleau annonce la voix mais la chaîne est fermée (élément média muet,
   * gain réduit à zéro ou porte de platine fermée). On rejoue la loi de gains de la platine (le repère
   * reste l'autorité) et on rouvre la porte, avec la rampe de transition. Rend `true` si une réparation
   * a eu lieu.
   */
  repairVocalRoute(id: DeckId, cause: string): boolean {
    const intent = this.vocalRouteIntent(id);
    let before: ReturnType<typeof vocalRouteDefect>;
    try {
      before = vocalRouteDefect(intent, this.vocalRouteActual(id));
    } catch {
      return false; // diagnostic indisponible : on ne touche pas à la chaîne
    }
    if (!before) return false;
    const d = this.getDeck(id);
    this.applyStemMutes(id, effectiveStemRampMs(0, d.transport === 'playing'));
    const p = this.getPlayer(id);
    p?.setDeckGate(true, effectiveStemRampMs(0, d.transport === 'playing'));
    let after: ReturnType<typeof vocalRouteDefect> = null;
    try {
      after = vocalRouteDefect(intent, this.vocalRouteActual(id));
    } catch {
      /* le re-contrôle est un bonus de diagnostic */
    }
    this.traceArrangement(
      'routage vocal',
      `défaut « ${before} » détecté (${cause}) — chaîne rejouée, défaut résiduel : ${after ?? 'aucun'}`
    );
    console.warn(`[VOCAL-B-TRACE] réparation deck=${id} cause=${cause} avant=${before} apres=${after ?? 'aucun'}`);
    return true;
  }

  /**
   * ALC-414 — **cette platine produit-elle réellement du son ?** Transport en lecture ET gains ouverts
   * (volume × crossfader × dosage d'arrangement) ET au moins un stem audible selon les mutes
   * EFFECTIFS du DJ et le veto du repère courant. C'est la seule vérité que doivent lire le halo
   * lumineux et les voyants des platines : allumer une platine coupée était un mensonge d'interface.
   */
  isDeckAudiblyPlaying(id: DeckId): boolean {
    const d = this.getDeck(id);
    // Mutes EFFECTIFS : geste DJ + autorité du repère de partition (même vérité que `applyStemMutes`).
    const mutes: Partial<Record<StemName, boolean>> = { ...d.stemMutes };
    if (this.arrangementScorePlaying) {
      for (const s of STEM_NAMES) {
        if (this._arrangementMutes[id]?.[s] === true) mutes[s] = true;
      }
    }
    const vocalOnly = this.deckIsVocalOnly(id);
    return isDeckAudiblyPlaying({
      transport: d.transport,
      volumeDb: d.volumeDb,
      crossfaderGain: id === 'A' ? this.gainCrossA : this.gainCrossB,
      arrangementTrimDb: this.arrangementTrimDb(id),
      stemMutes: mutes,
      // Une platine non séparée joue son fichier complet ; une platine « vocal only » n'a que la voix.
      stemsReady: d.stemsStatus === 'ready' || vocalOnly,
      stems: vocalOnly ? (['vocals'] as const) : undefined,
    });
  }

  private stanzasOf(id: DeckId): Float32Array | null {
    const env = this.getPlayer(id)?.getStemEnvelopes()?.vocals ?? null;
    return env && env.length ? env : null;
  }

  private triggerStanzaFor(deckId: DeckId): number {
    const d = this.getDeck(deckId);
    const cur = d.elapsedSeconds || 0;
    const env = this.stanzasOf(deckId);
    if (env) {
      return findNextStanzaStartAfter(
        env,
        d.durationSeconds || 0,
        deckId === 'A' ? this.effectiveBpmA : this.effectiveBpmB,
        d.gridOffsetMs || 0,
        cur
      );
    }
    const beat = 60 / (deckId === 'A' ? this.effectiveBpmA || 120 : this.effectiveBpmB || 120);
    return cur + 8 * 4 * beat;
  }

  /** Un clic bascule : cède la voix active (par rampe) et arme la cible pour sa prochaine strophe. */
  toggleVocalRelayStep() {
    if (!this.deckA.filePath || !this.deckB.filePath) return;
    if (this.deckA.stemsStatus !== 'ready' || this.deckB.stemsStatus !== 'ready') return;
    const s = this.vocalRelayState;
    // Re-clic pendant l'attente → force maintenant (sécurité live).
    if (s.pendingTarget !== null) {
      void this.advancePendingTarget();
      return;
    }
    const aVoc = !this.deckA.stemMutes.vocals;
    const from: RelaySpeaker = aVoc ? 'A' : 'B';
    const to: RelaySpeaker = aVoc ? 'B' : 'A';
    // ALC-329 : le geste du DJ prime — une voix coupée manuellement n'est JAMAIS rouverte par
    // l'automate (`_djStemOverride`), l'échange est simplement abandonné.
    const ho = callResponseHandover({
      from,
      to,
      targetVocalsDjCut: this._djStemOverride[to]?.vocals === true,
    });
    if (ho.blocked) {
      this.vocalRelayState = { activeSpeaker: from, pendingTarget: null, triggerAtSeconds: null };
      return;
    }
    if (to === 'B') {
      this.deckB.stemMutes = applyStemPreset(this.deckB.stemMutes, 'acapella');
      // ALC-329 : ouverture par la MÊME rampe que la fermeture → l'échange est un CROSSFADE (la voix
      // qui arrive monte pendant que l'autre descend) : aucun trou, aucun à-coup.
      this.applyStemMutes('B', ho.rampMs);
    }
    // La voix cédée est fermée PAR RAMPES, la voix cible n'est ouverte qu'à sa strophe.
    this.getDeck(from).stemMutes.vocals = true;
    this.applyStemMutes(from, ho.rampMs);
    // ALC-330 : une seule arme suffit — l'alternance devient CONTINUE et se déroule toute seule en
    // suivant le plan (donc les repères du Rouleau) jusqu'au désarmement ou à la fin de séquence.
    this.rebuildCallResponsePlan();
    this.callResponseEnabled = true;
    this._callResponseSpeaker = to;
    this._callResponseLastBar = 0;
    this.vocalRelayState = { activeSpeaker: from, pendingTarget: to, triggerAtSeconds: this.triggerStanzaFor('A') };
  }

  /** Ouvre la voix cible en phase à sa strophe, pose activeSpeaker et annule pending. */
  private async advancePendingTarget() {
    const s = this.vocalRelayState;
    const target = s.pendingTarget;
    if (!target) return;
    // ALC-329 : le geste du DJ prime — si la voix cible a été coupée À LA MAIN entre-temps, le relais
    // est abandonné (jamais de réouverture forcée d'un stem que le DJ a fermé).
    if (this._djStemOverride[target]?.vocals === true) {
      this.vocalRelayState = { activeSpeaker: s.activeSpeaker, pendingTarget: null, triggerAtSeconds: null };
      return;
    }
    const other: DeckId = target === 'B' ? 'A' : 'B';
    void other; // la voix cédée a déjà été fermée par rampe au moment de l'armement
    // ALC-330 : l'état d'exécution de l'alternance suit l'ouverture réellement effectuée.
    this._callResponseSpeaker = target;
    this._callResponseLastBar = 0;
    if (target === 'B') {
      this.deckB.stemMutes.vocals = false;
      this.applyStemMutes('B', CALL_RESPONSE.handoverRampMs);
      const pb = this.getPlayer('B');
      if (pb && this.deckB.transport !== 'playing') {
        // Positionne B sur sa première strophe active puis le lance en phase.
        const env = this.stanzasOf('B');
        const start = env
          ? findFirstVocalStanzaStart(env, this.deckB.durationSeconds || 0, this.effectiveBpmB, this.deckB.gridOffsetMs || 0)
          : 0;
        this.deckB.elapsedSeconds = start;
        pb.seek(start);
        this.setTransport('B', 'playing');
        await pb.play();
      }
      this.vocalRelayState = { activeSpeaker: 'B', pendingTarget: null, triggerAtSeconds: null };
    } else {
      this.deckA.stemMutes.vocals = false;
      this.applyStemMutes('A', CALL_RESPONSE.handoverRampMs);
      this.vocalRelayState = { activeSpeaker: 'A', pendingTarget: null, triggerAtSeconds: null };
    }
  }

  // ALC-226 : Timer Global de Mix + Enregistrement WAV du mashup (Blob download fallback).
  globalMixElapsedSeconds = $state(0);
  isRecordingMashup = $state(false);
  lastMashupRecordingName: string | null = $state(null);
  private _mixClock: number | null = null;

  /** Démarre le chronomètre global de mix (tick 1 s, incrément que si lecture/env—), une seule fois. */
  ensureMixClock() {
    if (typeof window === 'undefined' || this._mixClock != null) return;
    this._mixClock = window.setInterval(() => {
      const playing =
        this.deckA.transport === 'playing' ||
        this.deckB.transport === 'playing' ||
        this.isRecordingMashup;
      if (playing) this.globalMixElapsedSeconds += 1;
    }, 1000);
  }
  resetGlobalMixClock() {
    this.globalMixElapsedSeconds = 0;
  }

  private activeDeckForCapture(): DeckId {
    if (this.deckA.transport === 'playing') return 'A';
    if (this.deckB.transport === 'playing') return 'B';
    return 'A';
  }

  /** Démarre l'enregistrement WAV du mix Master (platine active, post-crossfader). */
  startMashupRecording() {
    if (this.isRecordingMashup) return;
    this.ensureMixClock();
    this.getPlayer(this.activeDeckForCapture())?.startWavCapture();
    this.isRecordingMashup = true;
  }

  /** Arrête, encode en WAV 16-bit stéréo et sauvegarde (Blob download fallback + toast chemin). */
  async stopAndSaveMashupRecording() {
    if (!this.isRecordingMashup) return;
    const cap = this.getPlayer(this.activeDeckForCapture())?.stopWavCapture() ?? null;
    this.isRecordingMashup = false;
    if (!cap || !cap.samples.length) return;
    const name = mashupWavFilename(new Date());
    const blob = encodeWav16Stereo(cap.samples, cap.sampleRate);
    this.lastMashupRecordingName = name;
    this.saveBlobDownload(blob, name);
  }

  private saveBlobDownload(blob: Blob, name: string) {
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err) {
      console.error('[MashupRec] sauvegarde impossible', err);
    }
  }

  // ALC-228 : 🎛 Pilote Automatique de Mashup (AUTO-MASHUP STUDIO) — orchestrateur 5 étapes + progression.
  autoMashupPipelineState = $state<{
    running: boolean;
    stepLabel: string;
    stepIndex: number;
    totalSteps: number;
    readyToSaveDuo: boolean;
  }>({
    running: false,
    stepLabel: 'INACTIF',
    stepIndex: 0,
    totalSteps: 5,
    readyToSaveDuo: false,
  });

  /** Valide le duo courant (readyToSaveDuo) — sauvegarde dans les duos validés de la Librairie. */
  saveCurrentAutoMashupDuo() {
    const st = this.autoMashupPipelineState;
    if (!st.readyToSaveDuo) return;
    this.autoMashupPipelineState = { ...st, readyToSaveDuo: false, stepLabel: 'DUO VALIDÉ ✓' };
  }

  /** Interrompt proprement le pipeline à tout moment. */
  cancelFullAutoMashup() {
    this.autoMashupPipelineState = {
      running: false,
      stepLabel: 'ANNULÉ',
      stepIndex: 0,
      totalSteps: 5,
      readyToSaveDuo: false,
    };
  }

  /**
   * Pilote complet en 1 clic : alignement tempo, extraction/chargement stems A+B,
   * recette mashup (mode), crossfader 50/50, launchAutoVocalSync, éventuel enregistrement WAV.
   */
  async runFullAutoMashup(mode: 'instA_vocB' | 'vocA_instB' | 'crossover' = 'instA_vocB', recordWav = false) {
    if (!this.deckA.filePath || !this.deckB.filePath) return;
    // ALC-242 : choix intelligent de la recette via la télémétrie HTDemucs des deux platines
    // (sauf si l'utilisateur a verrouillé la recette dans le sélecteur Beatgrid).
    let crossoverRhythm: 'A' | 'B' = 'A';
    if (!this.mashupRecipeManual) {
      const rec = recommendMashupRecipe(this.toStemsMeta('A'), this.toStemsMeta('B'));
      if (rec) {
        mode = rec.mode;
        this.mashupRecipeReason = rec.reason;
        if (rec.mode === 'crossover' && rec.crossover) crossoverRhythm = rec.crossover.rhythm;
        if (rec.profile === 'ost-cinema' && !this.ostProfileManual) {
          this.mashupStyleProfile = 'ost-cinema';
        }
      }
    }
    // ALC-282 : spécialité Genre-Flip (Hymnes Rock/Pop × beat Hip-Hop/Boom-Bap) — le routeur reste
    // actif même en recette verrouillée (la bascule de stems ne touche jamais à un mode manuel).
    const specialty = resolveMashupSpecialty(this.toStemsMeta('A'), this.toStemsMeta('B'));
    const genreFlip =
      (specialty.specialty === 'genre-flip' || specialty.specialty === 'genre-flip-rock-hiphop') &&
      mode !== 'crossover';
    // ALC-393 : Genre-Flip mid-tempo × Pont caméo vocal — la règle IMPOSE les rôles (Platine A =
    // socle complet, Platine B = voix principale, pont par `A.vocals`) : la recette est forcée.
    const vocalCameo = specialty.specialty === 'vocal-cameo-midtempo' && mode !== 'crossover';
    // ALC-394 : Ambient-to-Drop & breaks instrumentaux sombres — la règle IMPOSE les rôles (Platine A
    // = socle filtré, Platine B = voix seule) : la recette est forcée de la même façon.
    const ambientDrop = specialty.specialty === 'ambient-downtempo-dub-breaks' && mode !== 'crossover';
    // ALC-395 : Jazz-Funk cuivré × Pop-Rock 80s — la règle IMPOSE les rôles (Platine A = socle
    // jazz-funk organique, Platine B = voix seule) : la recette est forcée de la même façon.
    const jazzfunkBrass = specialty.specialty === 'jazzfunk-brass-pop-groove' && mode !== 'crossover';
    // ALC-396 : Post-Punk motorik × voix House / Pop mélancolique — rôles imposés (Platine A = socle
    // coldwave, Platine B = voix continue) : recette forcée.
    const postpunkMotorik = specialty.specialty === 'postpunk-motorik-house-vocal' && mode !== 'crossover';
    // ALC-397 : Ballade cinématique × hymne Electro-Rock — rôles imposés (Platine A = socle
    // cinématique, Platine B = voix) : recette forcée.
    const cinematicBallad = specialty.specialty === 'cinematic-ballad-anthem-drop' && mode !== 'crossover';
    // ALC-398 : Big Room × Trance breakdown theme-swap — règle INSTRUMENTALE : la Platine B ne porte
    // pas de voix mais le thème (`other` seul), d'où une recette dédiée (presets instrumental/theme).
    const bigroomTrance =
      specialty.specialty === 'bigroom-trance-breakdown-theme-swap' && mode !== 'crossover';
    // ALC-399 : Duo vocal alterné — la Platine A porte AUSSI sa propre voix (`A.vocals`), en
    // alternance stricte avec `B.vocals` : recette dédiée (A = 'all', B = 'acapella').
    const duetAlternating =
      specialty.specialty === 'bilingual-duet-alternating-synthpop' && mode !== 'crossover';
    // ALC-400 : Deep House hypnotique × vocalises — rôles imposés (Platine A = socle, Platine B =
    // couche vocale seule) : recette forcée.
    const deepLayering = specialty.specialty === 'deep-progressive-hypnotic-layering' && mode !== 'crossover';
    // ALC-401 : Sophisti-pop × Synth-pop radio groove — rôles imposés (A = socle continu, B = voix) :
    // recette forcée, comme les autres spécialités à rôles fixes.
    const sophistipopRadio =
      specialty.specialty === 'sophistipop-synthpop80s-radio-groove' && mode !== 'crossover';
    // ALC-402 : Breakbeat / Trip-Hop × Funk-Soul — rôles imposés (A = socle organique, B = voix) :
    // recette forcée, comme les autres spécialités à rôles fixes.
    const breakbeatFunk =
      specialty.specialty === 'breakbeat-french-funk-soul-groove' && mode !== 'crossover';
    // ALC-403 : Soft-Rock 80s wall-of-sound × passation finale — rôles imposés (A = socle qui chante
    // le grand final, B = voix des deux premiers tiers) : recette forcée, comme les autres spécialités.
    const softrockHandover =
      specialty.specialty === 'softrock80s-wallofsound-finale-handover' && mode !== 'crossover';
    // ALC-404 : Funk-Pop 80s × Rap 90s — appel-réponse (deux voix) et dance break percussif.
    const funkpopHiphop =
      specialty.specialty === 'funkpop80s-hiphop90s-hook-duet' && mode !== 'crossover';
    if (
      vocalCameo ||
      ambientDrop ||
      jazzfunkBrass ||
      postpunkMotorik ||
      cinematicBallad ||
      deepLayering ||
      sophistipopRadio ||
      breakbeatFunk ||
      softrockHandover ||
      funkpopHiphop
    ) {
      mode = 'instA_vocB';
    }
    if (funkpopHiphop) {
      this.mashupRecipeReason = evaluateFunkpopHiphopCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (softrockHandover) {
      this.mashupRecipeReason = evaluateSoftrockHandoverCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (breakbeatFunk) {
      this.mashupRecipeReason = evaluateBreakbeatFunkCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (sophistipopRadio) {
      this.mashupRecipeReason = evaluateSophistipopRadioCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (deepLayering) {
      this.mashupRecipeReason = evaluateDeepLayeringCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (duetAlternating) {
      this.mashupRecipeReason = evaluateDuetAlternatingCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (bigroomTrance) {
      this.mashupRecipeReason = evaluateBigroomTranceCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (cinematicBallad) {
      this.mashupRecipeReason = evaluateCinematicBalladCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (postpunkMotorik) {
      this.mashupRecipeReason = evaluatePostpunkMotorikCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (jazzfunkBrass) {
      this.mashupRecipeReason = evaluateJazzfunkBrassCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (ambientDrop) {
      this.mashupRecipeReason = evaluateAmbientDropCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    if (vocalCameo) {
      this.mashupRecipeReason = evaluateVocalCameoCompatibility({
        bpmA: this.effectiveBpmA,
        bpmB: this.deckB.baseBpm,
        camelotA: this.deckA.camelotKey,
        camelotB: this.deckB.camelotKey,
      }).reason;
    }
    this.autoMashupPipelineState = {
      running: true,
      stepLabel: 'ALIGNEMENT HARMONIQUE & TEMPO',
      stepIndex: 1,
      totalSteps: 5,
      readyToSaveDuo: false,
    };
    // Étape 1/5 — alignement tempo & PROTECTION DU TIMBRE (ALC-237).
    if (mode === 'crossover') {
      // Crossover OST × OST : les deux platines instrumentales restent à 1.0x (Key Lock, timbre/clé intacts).
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', 0);
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (funkpopHiphop) {
      // ALC-404 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 7 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 115.5;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (softrockHandover) {
      // ALC-403 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 107;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (breakbeatFunk) {
      // ALC-402 : Platine A = tempo maître (1.0x, Key Lock) ; voix Funk-Soul pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 97;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (sophistipopRadio) {
      // ALC-401 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 116;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (deepLayering) {
      // ALC-400 : Platine A = tempo maître (1.0x, Key Lock) ; vocalises pliées de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 120;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (duetAlternating) {
      // ALC-399 : Platine A = tempo maître (1.0x, Key Lock) ; Voix 2 pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 104;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (bigroomTrance) {
      // ALC-398 : Platine A = tempo maître (1.0x, Key Lock) ; thème B plié de moins de 7 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 128;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (cinematicBallad) {
      // ALC-397 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 108;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (postpunkMotorik) {
      // ALC-396 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 5 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 130;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (jazzfunkBrass) {
      // ALC-395 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 104;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (ambientDrop) {
      // ALC-394 : Platine A = tempo maître (1.0x, Key Lock) ; voix B pliée de moins de 4 %.
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 104;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (vocalCameo) {
      // ALC-393 : Platine A = tempo maître (1.0x, Key Lock `preservesPitch`) ; voix B pliée de
      // moins de 4 % (écart garanti par `evaluateVocalCameoCompatibility`).
      const bpmA = this.effectiveBpmA || this.deckA.baseBpm || 112;
      const bpmB = this.deckB.baseBpm || bpmA;
      this.setDeckPitch('A', 0);
      this.setDeckPitch('B', Number(((bpmA / bpmB - 1) * 100).toFixed(2)));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    } else if (genreFlip) {
      // ALC-282 Genre-Flip : le TEMPO MAÎTRE = pulsation binaire du groove Hip-Hop (Key Lock,
      // preservesPitch) ; le vocal (Rock/Pop) est plié à l'octave la plus proche (1:1 / 2:1 / 1:2).
      const gId = this.genreFlipGrooveId();
      const vId = gId === 'A' ? 'B' : 'A';
      const gBpm = gId === 'A' ? this.effectiveBpmA : this.effectiveBpmB;
      const vBpm = this.getDeck(vId).baseBpm || 120;
      this.setDeckPitch(gId, 0); // groove à 1.0x
      const vNorm = computeNormalizedTempoRatio(vBpm, gBpm);
      this.setDeckPitch(vId, Number(((vNorm.ratio - 1) * 100).toFixed(2)));
      this.getDeck(vId).elapsedSeconds = this.getDeck(gId).elapsedSeconds;
    } else if (this.mashupStyleProfile === 'ost-cinema') {
      // ALC-237 : profil OST en 1.0x — l'OST ET le vocal restent à leur tempo naturel (aucun
      // pitch-shift, timbre/clé 100 % préservés) ; la dérive rythmique est absorbée strophe par
      // strophe par le Phrase-Synced Vocal Slicing (launchAutoVocalSyncOst → seek aux downbeats).
      const ostId: DeckId = mode === 'instA_vocB' ? 'A' : 'B';
      const vocId: DeckId = mode === 'instA_vocB' ? 'B' : 'A';
      this.setDeckPitch(ostId, 0); // OST à 1.0x
      this.setDeckPitch(vocId, 0); // vocal à 1.0x
      this.getDeck(vocId).elapsedSeconds = this.getDeck(ostId).elapsedSeconds;
    } else {
      // Standard : aligne le tempo effectif de B sur A (normalisation octave).
      const norm = computeNormalizedTempoRatio(this.deckB.baseBpm || 120, this.effectiveBpmA);
      this.deckB.pitchPercent = Number(((norm.ratio - 1) * 100).toFixed(2));
      this.deckB.elapsedSeconds = this.deckA.elapsedSeconds;
    }
    // Étape 2/5 — extraction / chargement des stems A et B (Promise.all, abandon si erreur).
    this.autoMashupPipelineState = {
      ...this.autoMashupPipelineState,
      stepLabel: 'EXTRACTION STEMS IA',
      stepIndex: 2,
    };
    const needs = (['A', 'B'] as DeckId[]).filter(
      // ALC-332 : une piste marquée « (vocal only) » n'a RIEN à séparer — elle est exclue du pré-roulage.
      (id) => this.getDeck(id).stemsStatus !== 'ready' && !this.deckIsVocalOnly(id)
    );
    try {
      if (needs.length) await Promise.all(needs.map((id) => this.extractDeckStems(id)));
    } catch (err) {
      console.error('[AutoMashup] extraction stems échouée', err);
      this.autoMashupPipelineState = {
        running: false,
        stepLabel: 'ÉCHEC EXTRACTION STEMS',
        stepIndex: 0,
        totalSteps: 5,
        readyToSaveDuo: false,
      };
      return;
    }
    // Étape 3/5 — recette mashup selon le mode + sculpture spectrale + crossfader 50/50.
    this.autoMashupPipelineState = {
      ...this.autoMashupPipelineState,
      stepLabel: 'RECETTE MASHUP & SCULPTURE SPECTRALE',
      stepIndex: 3,
    };
    if (duetAlternating) {
      // ALC-399 : la Platine A porte le socle complet ET sa propre voix ; B reste la Voix 2 seule.
      // Les mutes sont ensuite pilotés section par section (alternance stricte, jamais deux voix).
      this.setStemPreset('A', 'all');
      this.setStemPreset('B', 'acapella');
    } else if (bigroomTrance) {
      // ALC-398 : socle A complet (drums + bass + other), thème B = `other` seul (aucune voix).
      this.setStemPreset('A', 'instrumental');
      this.setStemPreset('B', 'theme');
    } else if (mode === 'crossover') {
      this.applyCrossoverMashup(crossoverRhythm);
    } else if (mode === 'instA_vocB') {
      this.setStemPreset('A', 'instrumental');
      this.setStemPreset('B', 'acapella');
    } else {
      this.setStemPreset('A', 'acapella');
      this.setStemPreset('B', 'instrumental');
    }
    // ALC-273-3 : adoucissement spectral du stem VOIX SEULE — dé-dureté (de-harsh -2,0 dB @ 2 800 Hz,
    // Q 1.4) en complément du passe-haut 115 Hz, pour les voix chargées en chœurs/réverb (HTDemucs).
    if (mode !== 'crossover') {
      const vocDeck: DeckId = mode === 'instA_vocB' ? 'B' : 'A';
      const voc = this.getPlayer(vocDeck);
      voc?.setStemBandFilter('vocals', 'highpass', VOCAL_DEHARSH.highpassHz);
      voc?.setStemMidNotch('vocals', VOCAL_DEHARSH.deHarshHz, VOCAL_DEHARSH.deHarshGainDb, VOCAL_DEHARSH.deHarshQ);
    }
    // Routeur unifié des spécialités (règles métier `.clinerules/04 • 05 • 06 • 08`) : creux médium
    // **Guitar Pocket** sur l'instrumentale Pop × Rock (2 200 Hz si Rock, 1 250 Hz si Pop) — n'altère
    // pas les modes OST/Cinéma (`ost-vocal` garde son ducking 1 800 Hz) ni crossover (1 500 Hz).
    if (specialty.specialty === 'pop-rock' && specialty.midNotchHz > 0 && mode !== 'crossover') {
      const instDeck: DeckId = mode === 'instA_vocB' ? 'A' : 'B';
      this.getPlayer(instDeck)?.setStemMidNotch('other', specialty.midNotchHz, -3);
    }
    // ALC-282/283 Genres « groove » (Genre-Flip Rock/Hip-Hop + Funk80s × Electro-House) — VOCAL POCKET :
    // passe-haut 115 Hz sur le stem `vocals` de la platine vocale + creux médium (−3,5 dB à la fréquence
    // de la spécialité : 2 000 Hz genre-flip / 2 100 Hz funk80s, Q = 1,2) sur le stem `other` du socle
    // rythmique (PENDANT le chant ; l'automate genre-flip relâche le creux à `outroStartSeconds`).
    if (funkpopHiphop) {
      // ALC-404 Vocal Pocket Rap/Funk : passe-haut 115 Hz sur `B.vocals` + creux −3,5 dB @ 1 950 Hz
      // (Q 1,2) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que sur les couplets rap.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', FUNKPOP_HIPHOP_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', FUNKPOP_HIPHOP_RULE.duckFreqHz, 0, FUNKPOP_HIPHOP_RULE.duckQ);
    }
    if (softrockHandover) {
      // ALC-403 Vocal Pocket Wall-of-Sound : passe-haut 115 Hz sur LES DEUX voix + creux −3,0 dB
      // @ 2 000 Hz (Q 1,2) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que sur les sections
      // chantées, et jamais pendant le sas instrumental.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', SOFTROCK_HANDOVER_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemBandFilter('vocals', 'highpass', SOFTROCK_HANDOVER_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', SOFTROCK_HANDOVER_RULE.duckFreqHz, 0, SOFTROCK_HANDOVER_RULE.duckQ);
    }
    if (breakbeatFunk) {
      // ALC-402 Vocal Pocket Funk : passe-haut 115 Hz sur `B.vocals` + creux −3,0 dB @ 1 900 Hz
      // (Q 1,2) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que sur couplets et refrains.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', BREAKBEAT_FUNK_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', BREAKBEAT_FUNK_RULE.duckFreqHz, 0, BREAKBEAT_FUNK_RULE.duckQ);
    }
    if (sophistipopRadio) {
      // ALC-401 Vocal Pocket : passe-haut 115 Hz sur `B.vocals` + creux modéré −3,0 dB @ 2 050 Hz
      // (Q 1,2) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que sur les sections chantées.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', SOPHISTIPOP_RADIO_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', SOPHISTIPOP_RADIO_RULE.duckFreqHz, 0, SOPHISTIPOP_RADIO_RULE.duckQ);
    }
    if (deepLayering) {
      // ALC-400 Fusion Soyeuse : passe-haut 130 Hz sur `B.vocals` + creux doux −2,5 dB @ 2 200 Hz
      // (Q 1,1) armé sur `A.other` à 0 dB — l'automate l'engage pendant les seules vocalises.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', DEEP_LAYERING_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', DEEP_LAYERING_RULE.duckFreqHz, 0, DEEP_LAYERING_RULE.duckQ);
    }
    if (duetAlternating) {
      // ALC-399 Vocal Pocket : passe-haut 120 Hz sur LES DEUX voix + creux −3,5 dB @ 2 000 Hz
      // (Q 1,2) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que sur les refrains denses.
      for (const id of ['A', 'B'] as DeckId[]) {
        this.getPlayer(id)?.setStemBandFilter('vocals', 'highpass', DUET_ALTERNATING_RULE.vocalHighpassHz);
      }
      this.getPlayer('A')?.setStemMidNotch('other', DUET_ALTERNATING_RULE.duckFreqHz, 0, DUET_ALTERNATING_RULE.duckQ);
    }
    if (bigroomTrance) {
      // ALC-398 : passe-haut 140 Hz sur `B.other` (thème) + creux −3,0 dB @ 1 800 Hz (Q 1,2) sur
      // `A.other`, armé à 0 dB — l'automate ne l'enfonce que pendant les breakdowns.
      this.getPlayer('B')?.setStemBandFilter('other', 'highpass', BIGROOM_TRANCE_RULE.themeHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', BIGROOM_TRANCE_RULE.duckFreqHz, 0, BIGROOM_TRANCE_RULE.duckQ);
    }
    if (cinematicBallad) {
      // ALC-397 Vocal Pocket Cinématique : passe-haut 115 Hz sur `B.vocals` + creux −3,5 dB
      // @ 1 950 Hz (Q 1,2) armé sur `A.other` à 0 dB — engagé sur les seuls refrains chargés.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', CINEMATIC_BALLAD_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', CINEMATIC_BALLAD_RULE.duckFreqHz, 0, CINEMATIC_BALLAD_RULE.duckQ);
    }
    if (postpunkMotorik) {
      // ALC-396 Vocal Pocket : passe-haut 120 Hz sur `B.vocals` + creux léger −3,0 dB @ 2 000 Hz
      // (Q 1,2) armé sur `A.other` à 0 dB — l'automate l'engage pendant tout le chant.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', POSTPUNK_MOTORIK_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', POSTPUNK_MOTORIK_RULE.duckFreqHz, 0, POSTPUNK_MOTORIK_RULE.duckQ);
    }
    if (jazzfunkBrass) {
      // ALC-395 Vocal Pocket Cuivres : passe-haut 120 Hz sur `B.vocals` + creux −3,5 dB @ 2 200 Hz
      // (Q 1,3) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que sur les sections chantées.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', JAZZFUNK_BRASS_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', JAZZFUNK_BRASS_RULE.duckFreqHz, 0, JAZZFUNK_BRASS_RULE.duckQ);
    }
    if (ambientDrop) {
      // ALC-394 Vocal Pocket & Espace : passe-haut 120 Hz sur `B.vocals` + creux −4,0 dB @ 2 100 Hz
      // (Q 1,3) armé sur `A.other` à 0 dB — l'automate ne l'enfonce que pendant les couplets.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', AMBIENT_DROP_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', AMBIENT_DROP_RULE.duckFreqHz, 0, AMBIENT_DROP_RULE.duckQ);
    }
    if (vocalCameo) {
      // ALC-393 Vocal Pocket : passe-haut 115 Hz sur `B.vocals` + creux −3,5 dB @ 1 850 Hz (Q 1,2)
      // armé sur `A.other` à 0 dB — l'automate du lancement ne l'enfonce que pendant les refrains.
      this.getPlayer('B')?.setStemBandFilter('vocals', 'highpass', VOCAL_CAMEO_RULE.vocalHighpassHz);
      this.getPlayer('A')?.setStemMidNotch('other', VOCAL_CAMEO_RULE.duckFreqHz, 0, VOCAL_CAMEO_RULE.duckQ);
    }
    if (genreFlip || specialty.specialty === 'funk80s-electro-house') {
      const gId =
        specialty.specialty === 'funk80s-electro-house'
          ? isElectroHouseGenreHint(this.deckA.genre)
            ? 'A'
            : 'B'
          : this.genreFlipGrooveId();
      const vId = gId === 'A' ? 'B' : 'A';
      this.getPlayer(vId)?.setStemBandFilter('vocals', 'highpass', GENRE_FLIP_RULE.vocalHighpassHz);
      this.getPlayer(gId)?.setStemMidNotch(
        'other',
        specialty.midNotchHz > 0 ? specialty.midNotchHz : GENRE_FLIP_RULE.midNotchHz,
        GENRE_FLIP_RULE.midNotchGainDb,
        GENRE_FLIP_RULE.midNotchQ
      );
    }
    this.crossfader = 50; // 50/50
    // ALC-233 : suggestion automatique du profil OST — genre de la platine porteuse du mode
    // (`ost`, `cinéma`, `cinema`, `soundtrack`, `score`) OU ratio d'énergie vocale < 5 %.
    // Jamais si le DJ a forcé manuellement la bascule [CLUB | OST].
    if (!this.ostProfileManual && this.mashupStyleProfile === 'standard') {
      const instId: DeckId = mode === 'instA_vocB' ? 'A' : 'B';
      const carrierGenre = this.getDeck(instId).genre;
      const iEnv = this.getPlayer(instId)?.getStemEnvelopes();
      const ratio = iEnv
        ? computeOstVocalEnergyRatio(
            iEnv.vocals ?? new Float32Array(0),
            iEnv.other ?? new Float32Array(0),
            iEnv.drums ?? new Float32Array(0)
          )
        : 1;
      if (shouldSuggestOstCinema(carrierGenre, ratio)) this.mashupStyleProfile = 'ost-cinema';
    }
    // Étape 4/5 — calage phrasé + lancement synchronisé (AUTO VOIX) + enregistrement optionnel.
    this.autoMashupPipelineState = {
      ...this.autoMashupPipelineState,
      stepLabel: 'CALAGE PHRASÉ & LANCEMENT SYNCHRONISÉ',
      stepIndex: 4,
    };
    if (recordWav) this.startMashupRecording();
    // ALC-243-1 : try/finally — le pipeline ne doit JAMAIS rester figé sur ÉTAPE 4/5 (si
    // launchAutoVocalSync rejette une promesse ou n'aboutit pas : accro affiché + remontée erreur).
    let launchError: unknown = null;
    if (mode === 'crossover') {
      // Crossover OST × OST : aucune voix à caler — les deux platines sont déjà synchronisées (étapes 1→3).
      this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
    } else if (funkpopHiphop) {
      // ALC-404 Appel-réponse : hook A/B, couplets rap isolés, dance break percussif, climax 24 mes.
      try {
        await this.startFunkpopHiphopMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Funk-Pop × Rap] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (softrockHandover) {
      // ALC-403 Wall-of-sound : hook-first sur le refrain de B, sas instrumental, passation à A.vocals.
      try {
        await this.startSoftrockHandoverMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Wall-of-Sound Handover] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (breakbeatFunk) {
      // ALC-402 Breakbeat funk : micro-breaks percussifs, pont aéré, refrain final scat.
      try {
        await this.startBreakbeatFunkMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Breakbeat Funk] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (sophistipopRadio) {
      // ALC-401 Radio pop-dance : intro courte, groove continu, break unique M49–M56, finale en fondu.
      try {
        await this.startSophistipopRadioMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Sophisti-Pop Radio] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (deepLayering) {
      // ALC-400 Slow-burn : intro filtrée, groove sans voix, climax éthéré, descente, outro nue.
      try {
        await this.startDeepLayeringMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Deep Layering] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (duetAlternating) {
      // ALC-399 Duo alterné : intro nu, huit prises de parole alternées, épilogue nu sans batterie.
      try {
        await this.startDuetAlternatingMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Duo Alterné] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (bigroomTrance) {
      // ALC-398 Breakdown theme-swap : intro club, breakdowns avec thème B, drops à pleine puissance.
      try {
        await this.startBigroomTranceMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Big Room × Trance] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (cinematicBallad) {
      // ALC-397 Ballade cinématique : prologue nu, couplet 1 sans batterie, drop anthem au refrain 1.
      try {
        await this.startCinematicBalladMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Ballade Cinématique] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (postpunkMotorik) {
      // ALC-396 Post-Punk motorik : prologue filtré, ostinato ininterrompu, outro par soustraction.
      try {
        await this.startPostpunkMotorikMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Post-Punk Motorik] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (jazzfunkBrass) {
      // ALC-395 Jazz-Funk cuivré : intro de groove progressif M1–M8, cycles chantés, breaks cuivres.
      try {
        await this.startJazzfunkBrassMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Jazz-Funk Cuivré] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (ambientDrop) {
      // ALC-394 Ambient-to-Drop : prologue filtré M1–M8, drop simultané M9, breaks instrumentaux.
      try {
        await this.startAmbientDropMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Ambient-Drop] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (vocalCameo) {
      // ALC-393 Pont caméo : B.vocals pré-cuée à M9, pont à M65 par A.vocals, climax à M81.
      try {
        await this.startVocalCameoMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Pont-Caméo] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else if (genreFlip) {
      // ALC-282 Genre-Flip : lancement dédié — vocal pré-cué au temps 1 de M9 + automate dramaturgique.
      try {
        await this.startGenreFlipMashup();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup][Genre-Flip] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    } else {
      try {
        await this.launchAutoVocalSync();
      } catch (err) {
        launchError = err;
        console.error('[AutoMashup] échec du lancement (étape 4/5)', err);
      } finally {
        this.autoMashupPipelineState = { ...this.autoMashupPipelineState, running: false };
      }
    }
    if (launchError) {
      const msg = launchError instanceof Error ? launchError.message : 'Échec du lancement automatique';
      this.deckA.lastError = msg;
      this.deckB.lastError = msg;
      this.autoMashupPipelineState = {
        running: false,
        stepLabel: `ÉCHEC LANCEMENT • ${msg}`,
        stepIndex: 0,
        totalSteps: 5,
        readyToSaveDuo: false,
      };
      return;
    }
    // Étape 5/5 — mashup actif, prêt à sauvegarder le duo.
    this.autoMashupPipelineState = {
      running: false,
      stepLabel: 'MASHUP EN COURS • PRÊT À SAUVEGARDER',
      stepIndex: 5,
      totalSteps: 5,
      readyToSaveDuo: true,
    };
  }

  /**
   * ALC-404 — FUNK-POP 80s × HIP-HOP / RAP 90s (APPEL-RÉPONSE & DANCE BREAK, 112–120 BPM).
   *  - Platine A = socle Funk-Pop 80s binaire, `A.vocals` ouverte **uniquement** sur les blocs
   *    d'appel-réponse (hooks, refrains, climax, outro) — archétype `call-response` ;
   *    Platine B = flow rap + refrains chantés (`vocals` seul), pré-cuée au **temps 1 de M9** ;
   *  - automate 60 fps sur `A.elapsedSeconds` :
   *     · M1–M8 intro groove ; M9–M24 hook appel-réponse & refrain 1 (deux voix) ;
   *     · M25–M40 & M49–M64 couplets rap isolés : `A.vocals` coupée, creux actif (flow) ;
   *     · M65–M72 **dance break percussif allégé** : batterie + basse, `other` retiré, HPF 200 Hz ;
   *     · M73–M96 climax (filtre à plat) ; M97–M104 outro appel-réponse LPF 1 500 Hz.
   */
  private async startFunkpopHiphopMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 115.5;
    const plan: FunkpopHiphopPlan = computeFunkpopHiphopPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Entrée du flow rap au temps 1 de M9 (fin de l'intro groove).
    v.elapsedSeconds = plan.hookSeconds;
    pb.seek(plan.hookSeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.hookSeconds,
      vocalStartSeconds: plan.hookSeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other', 'vocals'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      this.applyStemMutes('A');
      v.stemMutes.drums = true;
      v.stemMutes.bass = true;
      v.stemMutes.other = true;
      v.stemMutes.vocals = section.voice !== 'B' && section.voice !== 'both';
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.endSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // intro groove, voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-403 — SOFT-ROCK / POP 80s WALL-OF-SOUND × PASSATION FINALE (102–112 BPM, majeur).
   *  - Platine A = socle Soft-Rock / Pop-Rock 80s complet, `vocals` **réservée au grand final** ;
   *    Platine B = voix principale seule sur les deux premiers tiers ;
   *  - automate 60 fps sur `A.elapsedSeconds` :
   *     · M1–M8 **hook-first** : la voix B chante au premier temps (le socle tourne déjà) ;
   *     · M9–M40 & M41–M64 : cycles voix B, Vocal Pocket Wall-of-Sound actif ;
   *     · M65–M72 **sas pivot** : socle complet, aucune voix (solo instrumental pur) ;
   *     · M73–M96 **passation finale** : `B.vocals` coupée définitivement, `A.vocals` seule ;
   *     · M97–M104 : outro hymne A, LPF 1 500 Hz (fondu doux).
   *  - **Zéro chevauchement** : l'automate n'ouvre jamais `A.vocals` et `B.vocals` ensemble.
   */
  private async startSoftrockHandoverMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 107;
    const plan: SoftrockHandoverPlan = computeSoftrockHandoverPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Hook-first : la voix B attaque au premier temps (entryBar = 1), aucune intro instrumentale.
    v.elapsedSeconds = plan.hookSeconds;
    pb.seek(plan.hookSeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.hookSeconds,
      vocalStartSeconds: plan.hookSeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // Socle A : stems de base + `vocals` UNIQUEMENT quand la section est chantée par A.
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other', 'vocals'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      this.applyStemMutes('A');
      // Voix B : seule voix des deux premiers tiers, coupée définitivement à la passation.
      v.stemMutes.drums = true;
      v.stemMutes.bass = true;
      v.stemMutes.other = true;
      v.stemMutes.vocals = section.voice !== 'B';
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.endSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // hook-first : voix B dès M1
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-402 — BREAKBEAT / TRIP-HOP × VOIX FUNK-SOUL RYTHMIQUE (92–102 BPM, mineur).
   *  - Platine A = socle Breakbeat / Hip-Hop organique (vocals JAMAIS ouverte) ; Platine B = voix
   *    Funk-Soul seule, pré-cuée au **temps 1 de M9** ;
   *  - automate 60 fps sur `A.elapsedSeconds` : chaque section impose ses stems de socle, son filtre,
   *    la voix et le creux —
   *     · M1–M8 intro breakbeat ; M9–M32 cycle 1 chanté (Vocal Pocket Funk actif) ;
   *     · M33–M36 & M57–M60 **micro-breaks percussifs** : batterie + basse seules, sans voix ;
   *     · M37–M56 cycle 2, M61–M72 cycle 3 ; M73–M80 **pont aéré** (batterie + `other` filtré
   *       HPF 220 Hz, sans basse ni voix) ; M81–M88 refrain final climax ; M89–M96 outro LPF 1 400 Hz.
   */
  private async startBreakbeatFunkMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 97;
    const plan: BreakbeatFunkPlan = computeBreakbeatFunkPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix Funk-Soul à la fin de l'intro breakbeat (temps 1 de M9).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pb.seek(plan.vocalEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true; // ALC-402 : le socle de A ne chante jamais
      this.applyStemMutes('A');
      v.stemMutes.drums = true;
      v.stemMutes.bass = true;
      v.stemMutes.other = true;
      v.stemMutes.vocals = !section.vocals;
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : intro breakbeat, voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-401 — SOPHISTI-POP / SOUL 80s × SYNTH-POP DANCE RADIO GROOVE (114–120 BPM).
   *  - Platine A = socle Synth-Pop / Dance-Pop 80s **continu** (drums + bass + other, `vocals`
   *    jamais ouverte) ; Platine B = voix seule, pré-cuée au **temps 1 de M9** ;
   *  - automate 60 fps sur `A.elapsedSeconds` : le socle ne perd JAMAIS un stem (le groove radio ne
   *    s'interrompt pas, le break n'est qu'un retrait de voix) —
   *     · M1–M8 intro courte sans voix ; M9–M48 débit chanté continu ;
   *     · M49–M56 break hook synthé sans voix ; M57–M88 couplet 2 / refrain 2 / pont chantés ;
   *     · M89–M104 double refrain final + fondu doux (LPF 1 600 Hz / 16 temps sur le socle).
   */
  private async startSophistipopRadioMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 116;
    const plan: SophistipopRadioPlan = computeSophistipopRadioPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix B à la fin de l'intro courte (temps 1 de M9).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pb.seek(plan.vocalEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // Socle CONTINU : les stems de la section (toujours les trois) sont ouverts, `vocals` jamais.
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true;
      this.applyStemMutes('A');
      v.stemMutes.drums = true;
      v.stemMutes.bass = true;
      v.stemMutes.other = true;
      v.stemMutes.vocals = !section.vocals;
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.finaleEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : intro courte, socle complet, voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-400 — DEEP / PROGRESSIVE HOUSE HYPNOTIQUE × VOCALISES ÉTHÉRÉES (116–124 BPM, mineur).
   *  - Platine A = socle Deep / Melodic Progressive House (drums + bass + other, `vocals` JAMAIS
   *    ouverte) ; Platine B = couche vocale éthérée (`vocals` seul), pré-cuée au **temps 1 de M41** ;
   *  - automate 60 fps sur `A.elapsedSeconds` : la batterie du socle ne s'arrête jamais entre M9 et
   *    M88 (slow-burn) —
   *     · M1–M8 intro nappes/orgue filtrés sans batterie (LPF 1 200 Hz / 16 temps) ;
   *     · M9–M40 groove Deep House complet sans voix (entrée M9, développement M25) ;
   *     · M41–M72 climax éthéré : couche vocale B + creux « Fusion Soyeuse » sur `A.other` ;
   *     · M73–M88 descente instrumentale sans voix ; M89–M96 outro filtrée nue (LPF 900 Hz).
   */
  private async startDeepLayeringMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 120;
    const plan: DeepLayeringPlan = computeDeepLayeringPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Les vocalises entrent tardivement, au cœur du morceau (temps 1 de M41).
    v.elapsedSeconds = plan.vocalLayerSeconds;
    pb.seek(plan.vocalLayerSeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalLayerSeconds,
      vocalStartSeconds: plan.vocalLayerSeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true; // ALC-400 : le socle de A ne chante jamais
      this.applyStemMutes('A');
      // Platine B = couche vocale seule, ouverte pendant le seul climax éthéré.
      v.stemMutes.drums = true;
      v.stemMutes.bass = true;
      v.stemMutes.other = true;
      v.stemMutes.vocals = !section.vocalLayer;
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : intro filtrée sans batterie, vocalises en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-399 — DUO VOCAL ALTERNÉ SYNTH-POP CINÉMATIQUE (100–110 BPM, mineur).
   *  - Platine A = socle complet (drums + bass + other) **+ Voix 1** (`A.vocals`) ; Platine B = Voix 2
   *    (`B.vocals` seul) ;
   *  - **une seule voix à la fois** : à chaque changement de chanteur, l'ancienne voix est FERMÉE
   *    avant que la nouvelle ne s'ouvre (aucune trame ne peut superposer `A.vocals` et `B.vocals`) ;
   *  - automate 60 fps sur `A.elapsedSeconds` : chaque section impose ses stems de socle, son filtre,
   *    son chanteur et le creux — intro nue (M1–M8), huit prises alternées (M9→M64), épilogue nu
   *    `A.other` + `A.vocals` batterie coupée (M65–M72).
   */
  private async startDuetAlternatingMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 104;
    const plan: DuetAlternatingPlan = computeDuetAlternatingPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Les deux platines tournent dès M1 : seule l'ouverture des voix est pilotée par l'alternance.
    v.elapsedSeconds = plan.firstVoiceSeconds;
    pb.seek(plan.firstVoiceSeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.firstVoiceSeconds,
      vocalStartSeconds: plan.firstVoiceSeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      // ALTERNANCE STRICTE (ALC-399) : les DEUX voix sont refermées d'abord, puis une seule s'ouvre —
      // aucune trame ne peut faire chanter `A.vocals` et `B.vocals` ensemble.
      const aSings = section.singer === 'A';
      const bSings = section.singer === 'B';
      g.stemMutes.vocals = true;
      v.stemMutes.vocals = true;
      v.stemMutes.drums = true; // la Platine B ne porte jamais que sa voix
      v.stemMutes.bass = true;
      v.stemMutes.other = true;
      this.applyStemMutes('B');
      this.applyStemMutes('A');
      if (aSings) {
        g.stemMutes.vocals = false;
        g.stemGains.vocals = 1;
        this.applyStemMutes('A');
      }
      if (bSings) {
        v.stemMutes.vocals = false;
        v.stemGains.vocals = 1;
        this.applyStemMutes('B');
      }
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.epilogueEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : intro nue, aucune voix
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-398 — BIG ROOM / ELECTRO × TRANCE BREAKDOWN THEME-SWAP (124–132 BPM, instrumental).
   *  - Platine A = socle Club / Big Room (drums + bass + other) ; Platine B = **thème mélodique**
   *    (`other` seul — `drums`, `bass` et `vocals` de B restent fermés en permanence) ;
   *  - automate 60 fps sur `A.elapsedSeconds` : chaque section impose ses stems de socle, son filtre
   *    (`filterA`), l'ouverture du thème et le creux —
   *     · M1–M16 intro club (socle complet, sans thème) ;
   *     · M17–M32 / M49–M64 breakdowns : `drums` + `bass` coupés, `A.other` filtré LPF 1 200 Hz
   *       (rampe 16 temps), thème `B.other` ouvert, creux actif ;
   *     · M33–M48 / M65–M80 drops : thème coupé net, filtre rendu à plat, socle complet ;
   *     · M81–M96 outro club.
   */
  private async startBigroomTranceMashup(): Promise<void> {
    const g = this.deckA;
    const t = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 128;
    const plan: BigroomTrancePlan = computeBigroomTrancePlan({
      bpmMaster,
      bpmTheme: t.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.themePlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Le thème B démarre sur le premier breakdown (temps 1 de M17).
    t.elapsedSeconds = plan.themeEntrySeconds;
    pb.seek(plan.themeEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.themeEntrySeconds,
      vocalStartSeconds: plan.themeEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      this.applyStemMutes('A');
      // Platine B = thème seul : jamais de batterie, de basse ni de voix côté B (ALC-398).
      t.stemMutes.drums = true;
      t.stemMutes.bass = true;
      t.stemMutes.vocals = true;
      t.stemMutes.other = !section.theme;
      if (!t.stemMutes.other) t.stemGains.other = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const now = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || t.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (now >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (now < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : intro club, thème fermé et en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-397 — BALLADE CINÉMATIQUE × HYMNE ELECTRO-ROCK (102–114 BPM, mineur).
   *  - Platine A = socle Cinématique / Electro-Rock dramatique (drums + bass + other, `vocals`
   *    JAMAIS ouverte) ; Platine B = voix, pré-cuée au **temps 1 de M9** (couplet 1 en apesanteur) ;
   *  - automate 60 fps sur `A.elapsedSeconds` : chaque section impose ses stems de socle, son filtre
   *    (`filterA`) et sa voix —
   *     · M1–M8 prologue nu (`other` seul, LPF 1 500 Hz / 16 temps) ;
   *     · M9–M20 couplet 1 chanté **sans batterie ni basse** ; M21–M32 drop anthem complet ;
   *     · M33–M40 respiration instrumentale sans voix ;
   *     · M41–M64 couplet 2 + refrain 2, M65–M88 pont climax / refrain final ;
   *     · M89–M96 épilogue nu (`other` filtré LPF 950 Hz), batterie coupée net.
   */
  private async startCinematicBalladMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 108;
    const plan: CinematicBalladPlan = computeCinematicBalladPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix B au couplet 1 en apesanteur (temps 1 de M9).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pb.seek(plan.vocalEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true; // ALC-397 : le socle de A ne chante jamais
      this.applyStemMutes('A');
      v.stemMutes.vocals = section.vocals !== 'B';
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const t = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (t >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (t < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : prologue nu filtré, batterie et basse muettes, voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-396 — POST-PUNK MOTORIK × VOIX HOUSE / POP MÉLANCOLIQUE (126–134 BPM, mineur).
   *  - Platine A = socle Post-Punk / Coldwave hypnotique (drums + bass + other, `vocals` JAMAIS
   *    ouverte) ; Platine B = voix continue, pré-cuée au **temps 1 de M17** ;
   *  - automate 60 fps sur `A.elapsedSeconds` : la batterie n'est jamais coupée entre M17 et M96 ;
   *     · M1–M8 prologue nappe/guitare filtrée (`other` seul, LPF 1 400 Hz / 16 temps) ;
   *     · M9–M16 mise en place rythmique (filtre rendu à plat, batterie + basse + `other`) ;
   *     · M17–M96 couplets/refrains continus chantés (Vocal Pocket engagé sur tout le chant) ;
   *     · M97–M104 outro 1 riff plein sans voix, M105–M112 outro 2 **basse seule**.
   */
  private async startPostpunkMotorikMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 130;
    const plan: PostpunkMotorikPlan = computePostpunkMotorikPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix B à la fin de la mise en place rythmique (temps 1 de M17).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pb.seek(plan.vocalEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true; // ALC-396 : le socle de A ne chante jamais
      this.applyStemMutes('A');
      v.stemMutes.vocals = section.vocals !== 'B';
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const t = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (t >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (t < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : prologue filtré, batterie muette, voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-395 — JAZZ-FUNK CUIVRÉ × POP-ROCK 80s (100–108 BPM, mode majeur).
   *  - Platine A = socle Jazz-Funk / Acid-Jazz organique (drums + bass + other, `vocals` JAMAIS
   *    ouverte) ; Platine B = voix Pop-Rock seule, pré-cuée au **temps 1 de M9** ;
   *  - automate 60 fps sur `A.elapsedSeconds` : chaque section impose ses stems de socle, son filtre
   *    (`filterA`) et sa voix —
   *     · M1–M4 intro percussive (batterie + basse), M5–M8 entrée Rhodes & cuivres (`other`) ;
   *     · M9/M33 cycles couplet/refrain chantés (Vocal Pocket Cuivres actif) ;
   *     · M25–M32 et M49–M56 interludes cuivres/flûte purs **sans voix** ;
   *     · M57–M80 Couplet 3 + double refrain climax ; M81–M96 outro jam LPF 1 400 Hz / 16 temps.
   */
  private async startJazzfunkBrassMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 104;
    const plan: JazzfunkBrassPlan = computeJazzfunkBrassPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix B à la fin de l'intro de groove progressif (temps 1 de M9).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pb.seek(plan.vocalEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true; // ALC-395 : le socle de A ne chante jamais
      this.applyStemMutes('A');
      v.stemMutes.vocals = section.vocals !== 'B';
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const t = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (t >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (t < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : intro percussive (batterie + basse), voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-394 — AMBIENT-TO-DROP & BREAKS INSTRUMENTAUX SOMBRES (98–108 BPM).
   *  - Platine A = socle Electro-Rock / Synthwave (drums + bass + other, `vocals` JAMAIS ouverte) ;
   *  - Platine B = voix seule, pré-cuée au **temps 1 de M9** (drop simultané beat + voix) ;
   *  - automate 60 fps sur `A.elapsedSeconds` : chaque section du plan impose ses stems de socle,
   *    son filtre (`filterA`) et sa voix —
   *     · M1–M8 prologue : `other` seul avec LPF 1 200 Hz (rampe 16 temps), batterie muette ;
   *     · M9 drop : batterie + basse réouvertes, filtre à plat, `B.vocals` ouverte ;
   *     · interludes 8 mes : basse + batterie, aucune voix ; grand break M41–M56 sans texte ;
   *     · M89 outro : LPF 900 Hz (rampe 32 temps), voix coupée, arrêt propre à la fin de l'outro.
   */
  private async startAmbientDropMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 104;
    const plan: AmbientDropPlan = computeAmbientDropPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix B sur le drop (temps 1 de M9).
    v.elapsedSeconds = plan.dropSeconds;
    pb.seek(plan.dropSeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.dropSeconds,
      vocalStartSeconds: plan.dropSeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let current = -1;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const applySection = (i: number) => {
      if (i === current) return;
      current = i;
      const section = plan.sections[i];
      if (!section) return;
      // ALC-505 : la section ne rouvre JAMAIS un registre coupé à la main (loi pure).
      g.stemMutes = appliquerBedSection(g.stemMutes, section.bed, this._mutesManuels['A']);
      for (const stem of ['drums', 'bass', 'other'] as const) {
        if (!g.stemMutes[stem]) g.stemGains[stem] = 1;
      }
      g.stemMutes.vocals = true; // ALC-394 : le socle de A ne chante jamais
      this.applyStemMutes('A');
      v.stemMutes.vocals = section.vocals !== 'B';
      if (!v.stemMutes.vocals) v.stemGains.vocals = 1;
      this.applyStemMutes('B');
      this.applyDeckArrangementFilter('A', section.filterA);
      setDuck(section.duckOther);
    };
    const tick = () => {
      const t = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      let idx = 0;
      for (let i = 0; i < plan.sections.length; i++) {
        if (t >= plan.sections[i].startSeconds) idx = i;
      }
      applySection(idx);
      if (t < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    applySection(0); // état de départ : prologue filtré, batterie muette, voix en attente
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-393 — GENRE-FLIP MID-TEMPO × PONT CAMÉO VOCAL (100–115 BPM).
   *  - Platine A = socle rythmique et harmonique complet (drums + bass + other) ;
   *  - Platine B = voix principale (vocals seul), pré-cuée au **temps 1 de M9** (8 mesures d'intro) ;
   *  - automate 60 fps sur `A.elapsedSeconds` (arrêt propre si un transport s'arrête) :
   *     · refrains denses (`duckWindows`) → ducking −3,5 dB @ 1 850 Hz (Q 1,2) sur `A.other`,
   *       relâché à la sortie du refrain ;
   *     · M65 → `B.vocals` coupée PUIS `A.vocals` ouverte (pont caméo, zéro chevauchement) avec
   *       passe-haut 260 Hz / rampe 2 temps sur le socle A ;
   *     · M81 → filtre du socle rendu à plat, `A.vocals` refermée, `B.vocals` rouverte (climax) ;
   *     · M97 → `B.vocals` coupée et Vocal Pocket relâché (outro instrumentale bornée).
   */
  private async startVocalCameoMashup(): Promise<void> {
    const g = this.deckA;
    const v = this.deckB;
    const bpmMaster = this.effectiveBpmA || g.baseBpm || 112;
    const plan: VocalCameoPlan = computeVocalCameoPlan({
      bpmMaster,
      bpmVocal: v.baseBpm || bpmMaster,
      bedFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      bedDurationSeconds: g.durationSeconds || 0,
    });
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', Number(((plan.vocalPlaybackRate - 1) * 100).toFixed(2)));
    const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);
    const aAlreadyPlaying = g.transport === 'playing';
    if (!aAlreadyPlaying) {
      pa.seek(0);
      this.setTransport('A', 'playing');
      await pa.play();
    }
    // Pré-cue de la voix B au temps 1 de M9 (après 8 mesures d'intro instrumentale).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pb.seek(plan.vocalEntrySeconds);
    this.setTransport('B', 'playing');
    await pb.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let bridgeDone = false;
    let climaxDone = false;
    let outroDone = false;
    let ducked = false;
    const setDuck = (on: boolean) => {
      if (on === ducked) return;
      ducked = on;
      this.getPlayer('A')?.setStemMidNotch(
        'other',
        plan.duckFreqHz,
        on ? plan.duckGainDb : 0,
        plan.duckQ
      );
    };
    const tick = () => {
      const t = this.deckA.elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      setDuck(plan.duckWindows.some((w) => t >= w.startSeconds && t < w.endSeconds));
      if (!bridgeDone && t >= plan.bridgeSeconds) {
        bridgeDone = true;
        // Pont caméo : B se tait D'ABORD, A chante ENSUITE — zéro chevauchement de voix.
        v.stemMutes.vocals = true;
        this.applyStemMutes('B');
        g.stemMutes.vocals = false;
        g.stemGains.vocals = 1;
        this.applyStemMutes('A');
        // ALC-393 : le socle s'éclaircit sous la voix caméo (passe-haut 260 Hz, rampe 2 temps).
        this.applyDeckArrangementFilter('A', plan.bridgeBedFilter);
      }
      if (!climaxDone && t >= plan.climaxResumeSeconds) {
        climaxDone = true;
        this.applyDeckArrangementFilter('A', plan.climaxBedFilter);
        g.stemMutes.vocals = true;
        this.applyStemMutes('A');
        v.stemMutes.vocals = false;
        v.stemGains.vocals = 1;
        this.applyStemMutes('B');
      }
      if (!outroDone && t >= plan.outroStartSeconds) {
        outroDone = true;
        v.stemMutes.vocals = true; // outro instrumentale
        this.applyStemMutes('B');
        this.applyDeckArrangementFilter('A'); // socle rendu à plat
        setDuck(false);
      }
      if (t < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /** ALC-282 : désigne la platine SOCLE RYTHMIQUE d'un Genre-Flip (Hip-Hop/Boom-Bap). */
  private genreFlipGrooveId(): DeckId {
    return isHipHopGenreHint(this.deckA.genre) ? 'A' : isHipHopGenreHint(this.deckB.genre) ? 'B' : 'A';
  }

  /**
   * ALC-282 — GENRE-FLIP : hymne Rock/Pop × beat Hip-Hop/Boom-Bap.
   *  - le vocal (Rock/Pop) est pré-cué au **temps 1 de la M9** (8 mesures d'intro beat seul) sur la
   *    grille du groove, puis les deux platines démarrent dans le même geste (réveil WebAudio valide) ;
   *  - automate 60 fps sur `groove.elapsedSeconds` (arrêt propre si un transport s'arrête) :
   *     · à `climaxSeconds` (M47) → réouverture du stem `other` de la piste vocale (climax hybride) ;
   *     · à `outroStartSeconds` (M55) → sortie de la voix (outro beat seul) + relâchement du Vocal
   *       Pocket (creux 2 kHz ramené à 0 dB sur le `other` du groove).
   */
  private async startGenreFlipMashup(): Promise<void> {
    const gId = this.genreFlipGrooveId();
    const vId = gId === 'A' ? 'B' : 'A';
    const g = this.getDeck(gId);
    const v = this.getDeck(vId);
    const gBpm = (gId === 'A' ? this.effectiveBpmA : this.effectiveBpmB) || 120;
    const plan: GenreFlipPlan = computeGenreFlipPlan({
      grooveDeck: gId,
      vocalDeck: vId,
      bpmGroove: gBpm,
      bpmVocal: v.baseBpm || 120,
      grooveFirstDownbeatSeconds: g.firstDownbeatSeconds ?? undefined,
      grooveDurationSeconds: g.durationSeconds || 0,
      vocalDurationSeconds: v.durationSeconds || 0,
    });
    // Tempo maître = pulsation binaire du groove (Key Lock) ; pitch du vocal à l'octave la plus proche.
    this.setDeckPitch(gId, 0);
    const vNorm = computeNormalizedTempoRatio(v.baseBpm || 120, gBpm);
    this.setDeckPitch(vId, Number(((vNorm.ratio - 1) * 100).toFixed(2)));
    const [pg, pv] = await Promise.all([this.prepareDeckPlayback(gId), this.prepareDeckPlayback(vId)]);
    const gAlreadyPlaying = g.transport === 'playing';
    if (!gAlreadyPlaying) {
      pg.seek(0);
      this.setTransport(gId, 'playing');
      await pg.play();
    }
    // Pré-cue du vocal au temps 1 de M9 (après 8 mesures d'intro beat seul).
    v.elapsedSeconds = plan.vocalEntrySeconds;
    pv.seek(plan.vocalEntrySeconds);
    this.setTransport(vId, 'playing');
    await pv.play();
    this.mashupLaunchState = {
      mode: 'playing',
      instDeck: gId,
      vocalDeck: vId,
      targetEntrySeconds: plan.vocalEntrySeconds,
      vocalStartSeconds: plan.vocalEntrySeconds,
    };
    // Automate dramaturgique 60 fps.
    if (this._mashupRaf) cancelAnimationFrame(this._mashupRaf);
    let opened = false;
    let outro = false;
    const tick = () => {
      const t = this.getDeck(gId).elapsedSeconds ?? 0;
      if (g.transport !== 'playing' || v.transport !== 'playing') {
        this._mashupRaf = 0;
        return; // stop propre (pause/stop utilisateur)
      }
      if (!opened && t >= plan.climaxSeconds) {
        opened = true;
        const dv = this.getDeck(vId);
        dv.stemMutes.other = false; // réouverture du riff/other vocal — climax hybride à M47
        dv.stemGains.other = 1;
        this.applyStemMutes(vId);
      }
      if (!outro && t >= plan.outroStartSeconds) {
        outro = true;
        const dv = this.getDeck(vId);
        dv.stemMutes.vocals = true; // sortie chant — outro beat seul
        this.applyStemMutes(vId);
        this.getPlayer(gId)?.setStemMidNotch('other', plan.midNotchHz, 0); // relâchement du Vocal Pocket
      }
      if (t < plan.outroEndSeconds) {
        this._mashupRaf = requestAnimationFrame(tick);
      } else {
        this._mashupRaf = 0;
      }
    };
    this._mashupRaf = requestAnimationFrame(tick);
  }

  /**
   * ALC-322 : enregistre (ou lève) l'override DJ d'un stem coupé MANUELLEMENT pendant une lecture
   * orchestrée, et RELÂCHE immédiatement tout complément en cours sur ce stem — un stem que le DJ
   * vient de fermer n'est jamais rouvert par l'automate (respiration, ducking). Un mute posé par un
   * PRESET (acapella → `other` muet) ne passe pas par ici : seul le geste du DJ compte.
   * Retourne `true` si un complément a été relâché (la loi de gains a alors déjà été appliquée).
   */
  private recordDjStemCut(id: DeckId, stem: StemName, muted: boolean): boolean {
    if (!muted) {
      delete this._djStemOverride[id]?.[stem];
      return false;
    }
    this._djStemOverride[id] = { ...(this._djStemOverride[id] ?? {}), [stem]: true };
    // ALC-337 : le geste DJ sur l'une des voix interrompt le doublage entier immédiatement ; aucune
    // autre occurrence ne peut réouvrir l'autre voix pendant que l'override manuel subsiste.
    if (stem === 'vocals') {
      this.sequenceVocalDoublePlan = null;
      this.clearSequenceVocalDouble(SEQUENCE_SOFT_RAMP_MS);
    }
    // ALC-336 : si le DJ coupe manuellement `vocals` sur A ou B, l'écho vocal A → B est aussitôt
    // refermé et son profil spatial relâché (le geste manuel du DJ est absolu).
    if (stem === 'vocals') {
      this.vocalEchoActive = false;
      this.getPlayer('A')?.clearVocalEchoProfile();
    }
    if (this._stemModifiers[id]?.[stem]?.openGain != null) {
      this.setStemComplement(id, stem, null);
      return true; // setStemComplement a déjà appliqué la loi de gains
    }
    return false;
  }

  /** ALC-338 : verrou manuel voix A + instrumentaux A, voix B coupée (null = pas de verrou). */
  manualVocalLock = $state<ManualVocalLock | null>(null);
  /** ALC-338 : mutes d'avant la bascule, rendus au second clic (réversible). */
  private _vocalSoloPrior: { A: Record<StemName, boolean>; B: Record<StemName, boolean> } | null = null;

  /** ALC-338 : témoin réactif — A chante avec ses instruments, B est coupée. */
  get isDeckAVocalSoloActive(): boolean {
    return isDeckAVocalSoloActive(this.manualVocalLock);
  }

  /**
   * ALC-338 : bouton « 🎤 VOIX A + INST A (COUPER B) ». Premier clic : vocals A audible (instrumentaux A
   * conservés), B entièrement coupée, override DJ posé sur B.vocals, doublage/écho dédiés relâchés.
   * Second clic : restitue exactement les mutes d'avant (voix B revient). Ne stoppe PAS l'arrangement.
   */
  switchToFullDeckAVocalsCutB(): boolean {
    if (this.manualVocalLock) {
      const prior = this._vocalSoloPrior;
      this.releaseManualVocalLock();
      if (prior) {
        this.deckA.stemMutes = { ...prior.A };
        this.deckB.stemMutes = { ...prior.B };
      }
      this._vocalSoloPrior = null;
      this.applyStemMutes('A', SEQUENCE_SOFT_RAMP_MS);
      this.applyStemMutes('B', SEQUENCE_SOFT_RAMP_MS);
      return false;
    }
    this._vocalSoloPrior = { A: { ...this.deckA.stemMutes }, B: { ...this.deckB.stemMutes } };
    const plan = planDeckAVocalOverDeckAInst(this.deckA.stemMutes, this.deckB.stemMutes);
    this.deckA.stemMutes = { ...this.deckA.stemMutes, ...plan.mutesA };
    this.deckB.stemMutes = { ...this.deckB.stemMutes, ...plan.mutesB };
    this._djStemOverride.B = { ...(this._djStemOverride.B ?? {}), vocals: true };
    const ovA = this._djStemOverride.A;
    if (ovA) delete ovA.vocals;
    this.manualVocalLock = plan.lock;
    // Le geste DJ prime : doublage et écho vocal sont relâchés immédiatement.
    this.sequenceVocalDoublePlan = null;
    this.clearSequenceVocalDouble(SEQUENCE_SOFT_RAMP_MS);
    this.vocalEchoActive = false;
    this.getPlayer('A')?.clearVocalEchoProfile();
    this.applyStemMutes('A', SEQUENCE_SOFT_RAMP_MS);
    this.applyStemMutes('B', SEQUENCE_SOFT_RAMP_MS);
    console.log(`[VOCAL-SOLO] A.vocals ON (instrus conservés=${!plan.instrumentalsRestored}) · B coupée`);
    return true;
  }

  /** ALC-338 : lève le verrou sans restaurer les mutes (geste manuel sur un stem vocal). */
  releaseManualVocalLock() {
    this.manualVocalLock = null;
    this._vocalSoloPrior = null;
  }

  /**
   * ALC-475 — CORRIGER LE TEMPO D'UNE PARTITION QUI CONTREDIT LA MESURE.
   *
   * Une partition peut porter un tempo qui n'est pas celui du fichier qu'elle fait jouer : c'est l'état
   * relevé le 22 déc. 11h23, où `masterBpm` valait 82 (le tempo de la platine B) pendant que la platine A
   * joue 122,4 BPM. La grille, les durées de clip, les repères et la tête de lecture en découlaient tous
   * — d'où un décalage qui grandit à chaque mesure.
   *
   * Les MESURES de la partition ne changent pas (une mesure reste une mesure) : seul le tempo change, et
   * les secondes sont recalculées par les consommateurs à partir de lui. Aucune autre écriture ici.
   */
  corrigerTempoPartition(bpm: number): void {
    const s = this.activeArrangementScore;
    if (!s || !(bpm > 0) || Math.round(s.masterBpm ?? 0) === Math.round(bpm)) return;
    this.activeArrangementScore = { ...s, masterBpm: Math.round(bpm) };
  }

  toggleStemMute(id: DeckId, stem: StemName) {
    if (this.arrangementScorePlaying) this.stopArrangementScore(); // ALC-269 : le DJ reprend la main
    // ALC-505 : ce clic est un VETO manuel — les automates de sections ne le rouvriront plus.
    this.noterMuteManuel(id, stem, !(id === 'A' ? this.deckA : this.deckB).stemMutes[stem]);
    if (stem === 'vocals') this.releaseManualVocalLock(); // ALC-338 : geste manuel explicite sur la voix
    /**
     * ALC-473 : LE DERNIER GESTE GAGNE. Deux couches pouvaient rouvrir un registre que l'utilisateur
     * venait de couper — le verrou vocal (traité juste au-dessus) et l'override DJ posé par une
     * alternance/un relais. Un clic sur M est une décision explicite : elle les lève tous les deux.
     */
    if (this._djStemOverride[id]?.[stem]) {
      this._djStemOverride[id] = { ...this._djStemOverride[id], [stem]: false };
    }
    const d = this.getDeck(id);
    d.stemMutes[stem] = !d.stemMutes[stem];
    // ALC-322 : le geste du DJ PRIME sur l'orchestration — un stem qu'il vient de couper n'est jamais
    // rouvert par un complément, et le complément en cours sur ce stem est relâché.
    if (this.recordDjStemCut(id, stem, !!d.stemMutes[stem])) return;
    this.applyStemMutes(id);
  }

  /**
   * ALC-188-2 : clic sur un bouton de stem (tiroir latéral) — synchro avec l'état central.
   * Audible (etat effectif) → mute ; inactif/muet/fader à 0 % → lève le mute ET restaure volume 1.0.
   * ALC-322 : ce chemin de MUTE manuel (bouton AUTRE des platines, « Clic = Mute ») pose lui aussi
   * l'override DJ — sans quoi la respiration instrumentale rouvrirait le `other` vocal qu'il vient de
   * couper (le geste du DJ prime, quel que soit le bouton utilisé).
   */
  hitStem(id: DeckId, stem: StemName) {
    if (this.arrangementScorePlaying) this.stopArrangementScore(); // ALC-269
    if (stem === 'vocals') this.releaseManualVocalLock(); // ALC-338
    const d = this.getDeck(id);
    const hit = resolveStemHit(d.stemMutes, d.stemGains, stem);
    d.stemMutes[stem] = hit.muted;
    d.stemGains[stem] = hit.volume;
    if (this.recordDjStemCut(id, stem, hit.muted)) return;
    this.applyStemMutes(id);
  }

  /** ALC-177 : exporte les 4 WAV stems vers un dossier choisi via le sélecteur natif. */
  async exportDeckStems(id: DeckId) {
    const d = this.getDeck(id);
    if (!d.filePath || d.stemsStatus !== 'ready') return;
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Choisir le dossier d’export des 4 Stems',
      });
      if (typeof selected !== 'string' || !selected) return; // annulé par l'utilisateur
      const prefix = [d.artist, d.trackTitle].filter((x) => x && x.trim()).join(' - ');
      await audioIpc.exportStemsToFolder(d.filePath, selected, prefix || null);
      d.stemsExported = true;
      window.setTimeout(() => {
        d.stemsExported = false;
      }, 3000);
    } catch (err) {
      d.lastError = err instanceof Error ? err.message : 'Export des stems échoué';
    }
  }

  soloStem(id: DeckId, stem: StemName) {
    if (this.arrangementScorePlaying) this.stopArrangementScore(); // ALC-269
    this.releaseManualVocalLock(); // ALC-338 : un solo manuel reprend la main sur toutes les voix
    const d = this.getDeck(id);
    for (const s of STEM_NAMES) d.stemMutes[s] = s !== stem;
    this.applyStemMutes(id);
  }

  setStemPreset(id: DeckId, preset: StemMixPreset) {
    if (this.arrangementScorePlaying) this.stopArrangementScore(); // ALC-269
    const d = this.getDeck(id);
    d.stemMutes = applyStemPreset(d.stemMutes, preset);
    this.applyStemMutes(id);
  }

  /** ALC-187-1 : volume individuel d'un stem (0..1) — source unique `stemGains`, appliqué au Player. */
  setDeckStemVolume(id: DeckId, stem: StemName, value: number) {
    if (this.arrangementScorePlaying) this.stopArrangementScore(); // ALC-269 : le DJ reprend la main
    const d = this.getDeck(id);
    d.stemGains[stem] = clampStemVolume(value);
    this.applyStemMutes(id);
  }

  /** ALC-187-1 : Pont Mashup en un clic — la platine porteuse de la voix passe en ACAPELLA, l'autre en INST. */
  applyCrossDeckMashup(vocalDeck: DeckId) {
    const targets = resolveCrossDeckMashup(vocalDeck);
    this.setStemPreset('A', targets.A);
    this.setStemPreset('B', targets.B);
  }

  /** Crossover OST × OST : routage complémentaire des stems (Rythmique drums+bass+other / Thème other seul)
   * + creux médium −3 dB @ 1500 Hz (Q=1.0) sur le stem `other` de la Platine Rythmique. */
  applyCrossoverMashup(rhythm: 'A' | 'B') {
    const targets = resolveCrossoverStems(rhythm);
    this.setStemPreset('A', targets.A);
    this.setStemPreset('B', targets.B);
    this.getPlayer(rhythm)?.setStemMidNotch('other', 1500, -3);
  }

  /** Medley OST ↔ OST — applique une phase du plan thématique (gains stems + pitch A/B 1.0x + séparation grave/aigu). */
  applyOstMedleyPlan(plan: OstMedleyPlan | null, phaseIndex = 0) {
    if (!plan) return;
    const phase = plan.phases[Math.max(0, Math.min(phaseIndex, plan.phases.length - 1))];
    if (!phase) return;
    // Beatmatch continu : Key Lock 1.0x sur les deux platines + crossfader 50/50.
    this.setDeckPitch('A', 0);
    this.setDeckPitch('B', 0);
    this.crossfader = 50;
    (Object.entries(phase.A) as [StemName, number][]).forEach(([s, g]) => this.setDeckStemVolume('A', s, g));
    (Object.entries(phase.B) as [StemName, number][]).forEach(([s, g]) => this.setDeckStemVolume('B', s, g));
    if (phase.bandSplit) {
      this.getPlayer(phase.bandSplit.grave)?.setStemBandFilter('other', 'lowpass', phase.bandSplit.lowHz);
      this.getPlayer(phase.bandSplit.aigu)?.setStemBandFilter('other', 'highpass', phase.bandSplit.highHz);
    }
  }

  /** Medley OST ↔ OST — calcule le plan (grille 8 mesures, downbeat/200BPM des platines) et applique la phase demandée (0=intro). */
  startOstMedley(phaseIndex = 0, durationSeconds = 192) {
    const mA = this.toStemsMeta('A');
    const mB = this.toStemsMeta('B');
    const plan = computeOstMedleyPlan(
      { bpm: this.effectiveBpmA || 120, drumsRms: mA?.drumsRms },
      { bpm: this.effectiveBpmB || 120, drumsRms: mB?.drumsRms },
      durationSeconds,
      0
    );
    this.applyOstMedleyPlan(plan, phaseIndex);
  }

  // ── ALC-269 : Mode Chef d'Orchestre — exécution temps-réel des partitions ─────

  /**
   * Parse & valide le JSON collé puis renseigne `activeArrangementScore` SANS lancer la lecture.
   * ALC-340 : retourne le verdict (`{ ok, error }`) pour que la zone de collage affiche l'erreur de
   * syntaxe ou de schéma SOUS le champ, à l'endroit du geste, et pas seulement dans le bandeau.
   * ALC-348 : le verdict est décidé par la loi pure `resolveArrangementImport` — un texte invalide ou
   * vide est REFUSÉ sans toucher à la partition active (aucun écrasement, aucun score partiel), et un
   * texte valide REMPLACE intégralement la partition précédente, dont aucun résidu ne subsiste.
   */
  importArrangementScoreText(rawText: string): { ok: boolean; error: string | null } {
    const verdict = resolveArrangementImport(rawText, this.activeArrangementScore);
    if (!verdict.ok || !verdict.score) {
      this.arrangementError = verdict.error;
      return { ok: false, error: verdict.error };
    }
    if (this.arrangementScorePlaying) this.stopArrangementScore();
    // ALC-348 : une partition fraîchement appliquée ne garde RIEN de la précédente — plan d'alternance,
    // écho vocal, doublage, ducking contextuel, overrides DJ, structure OST affichée et niveaux sont
    // libérés avant de poser le nouveau score, sinon un plan résiduel masquerait ou contredirait les
    // stems explicitement écrits dans `cue.deckA` / `cue.deckB`.
    this.releaseSequenceModulations();
    this.clearArrangementFilters();
    this.activeArrangementScore = verdict.score;
    // ALC-294 : champs enrichis (`archetype` / `creativeConcept`) conservés par le parseur canonique
    // `stemMix` ; les filtres `none/hpf/lpf + rampBeats` vivent sur chaque repère de la timeline.
    this.arrangementArchetype = verdict.score.archetype ?? null;
    this.arrangementCreativeConcept = verdict.score.creativeConcept ?? null;
    this.arrangementError = null;
    // ALC-343 : une partition fraîchement chargée s'affiche à sa 1re section, avant même la lecture.
    this.arrangementBarNow = this.arrangementReturnBar;
    this.arrangementPlayheadBar = this.arrangementReturnBar;
    this.arrangementCurrentCueLabel = arrangementFirstSectionLabel(this.activeArrangementScore);
    // ALC-348 : chrono global remis à zéro et amorces de lancement oubliées (aucune position héritée
    // de la partition précédente) ; la clé d'application est invalidée pour que le prochain tick
    // réapplique les stems de la nouvelle partition.
    this.resetGlobalMixClock();
    this.arrangementStartPosA = 0;
    this.arrangementStartPosB = 0;
    this._arrAppliedKey = '';
    return { ok: true, error: null };
  }

  /**
   * ALC-414 — GARDE-FOU DE DERNIER RECOURS du verrou « zéro chevauchement vocal » : si un repère
   * demande `vocals` sur les DEUX platines (partition ancienne, partition éditée à la main, JSON
   * forgé), la voix est retirée de la platine qui ne chantait pas au repère précédent — elle reste sur
   * la platine qui tenait déjà la parole, à défaut sur la platine vocale historique (B). Le veto est
   * écrit dans `_arrangementMutes` (l'autorité du repère) pour que le ruban et le moteur lisent la
   * même vérité. Rend `true` quand une voix a été retirée.
   */
  private enforceSingleVocalDeck(
    state: ArrangementResolvedState,
    voiceDeckBefore: DeckId | null,
    rampMs = 0
  ): boolean {
    if (!state.stemsA.includes('vocals') || !state.stemsB.includes('vocals')) return false;
    const keep: DeckId = voiceDeckBefore === 'A' ? 'A' : 'B';
    const drop: DeckId = keep === 'A' ? 'B' : 'A';
    this._arrangementMutes[drop] = { ...(this._arrangementMutes[drop] ?? {}), vocals: true };
    this.getDeck(drop).stemMutes.vocals = true;
    this.applyStemMutes(drop, rampMs > 0 ? rampMs : 15);
    this.traceArrangement(
      'chevauchement vocal',
      `repère demandant les deux voix — voix retirée de ${drop}, tenue par ${keep}`
    );
    return true;
  }

  /** Applique les stems (mutes) d'un état résolu aux deux platines + filtres du repère. */
  private applyArrangementStems(state: ArrangementResolvedState, rampMs = 0) {
    // ALC-414 : platine qui chantait au repère PRÉCÉDENT — sert de continuité si un repère demande
    // les deux voix (partition ancienne ou éditée à la main). Lus AVANT l'écriture des repères.
    const voiceDeckBefore: DeckId | null =
      this._arrangementMutes.A?.vocals === false
        ? 'A'
        : this._arrangementMutes.B?.vocals === false
          ? 'B'
          : null;
    this.applyDeckArrangementMutes('A', state.stemsA, rampMs);
    this.applyDeckArrangementMutes('B', state.stemsB, rampMs);
    this.enforceSingleVocalDeck(state, voiceDeckBefore, rampMs);
    const c = state.cue;
    if (c) {
      // ALC-294 : filtres du repère — source canonique = parseur `stemMix` (none/hpf/lpf + rampBeats).
      this.applyDeckArrangementFilter('A', c.filterA);
      this.applyDeckArrangementFilter('B', c.filterB);
    }
  }

  /**
   * ALC-294 : applique (ou lève) le filtre d'arrangement d'une platine sur la rampe `rampBeats`.
   * `none` / absence de filtre → bypass neutre immédiat (`allpass`).
   */
  private applyDeckArrangementFilter(
    id: DeckId,
    f?: { type: 'none' | 'hpf' | 'lpf'; freqHz: number; rampBeats?: number }
  ) {
    const p = this.getPlayer(id);
    if (!p) return;
    if (!f || f.type === 'none') {
      p.setArrangementFilter('none', 1000, 0, this._arrMasterBpm);
      return;
    }
    p.setArrangementFilter(f.type, f.freqHz, f.rampBeats ?? 4, this._arrMasterBpm);
  }

  /** ALC-294 : remet les deux platines en bypass neutre (fin de partition / STOP). */
  private clearArrangementFilters() {
    for (const id of ['A', 'B'] as DeckId[]) {
      this.getPlayer(id)?.setArrangementFilter('none', 1000, 0, this._arrMasterBpm);
    }
  }

  /**
   * ALC-312 : *Vocal Pocket* dynamique — dégage ~2 kHz du tissu instrumental dès qu'une VOIX est
   * active. Piloté par l'état réel de la partition (voix non mutée sur A ou B) et uniquement pendant
   * l'exécution d'un arrangement : la lecture simple d'une piste n'est jamais altérée.
   */
  private refreshVocalPocket() {
    // ALC-321 : la pocket suit la voix RÉELLEMENT audible — partition IA (`arrangementScorePlaying`)
    // comme mashup AUTO-MASHUP (`mashupLaunchState.mode === 'playing'`) ; la lecture simple d'une
    // piste reste intacte. Quand `other` est déjà adouci par le ducking contextuel, la profondeur est
    // RÉDUITE (−2 dB au lieu de −3,5 dB) : deux atténuations empilées dans les mêmes mediums
    // creuseraient le mix pour rien.
    const inMashup = this.arrangementScorePlaying || this.mashupLaunchState.mode === 'playing';
    const vocalsActive = inMashup && (['A', 'B'] as DeckId[]).some((id) => !this.getDeck(id).stemMutes.vocals);
    const depth = vocalPocketDepthDb(this.contextualDuckActive);
    for (const id of ['A', 'B'] as DeckId[]) this.getPlayer(id)?.setVocalPocket(vocalsActive, depth);
  }

  /** ALC-408 : profil *Auto-Match Vocal* appliqué (télémétrie / tests) — `null` hors mashup. */
  vocalMatchProfile = $state<VocalMatchProfile | null>(null);
  /** ALC-408 : clé `inst>voc` du dernier profil calculé — les enveloppes d'une piste ne changent pas. */
  private _vocalMatchKey: string | null = null;

  /**
   * ALC-408 — *Auto-Match Vocal* (inspiré de Matchering / UVR6) : cale la voix secondaire sur
   * l'équilibre RÉEL du lit instrumental porteur (`drums + bass + other`) — trim de niveau borné,
   * brillance 3,2 kHz et chaleur 250 Hz, calculés par la loi pure `computeVocalMatchProfile`.
   *
   * Actif uniquement pendant l'exécution d'une partition ou d'un Auto-Mashup (jamais sur la simple
   * lecture d'une piste) ; la platine porteuse reste au neutre strict. Le profil ne touche NI au mute
   * NI au fader du DJ (nœuds dédiés du `Player`) et n'est recalculé que si la PAIRE change.
   */
  private refreshVocalMatch() {
    const inMashup = this.arrangementScorePlaying || this.mashupLaunchState.mode === 'playing';
    const bedStems: StemName[] = ['drums', 'bass', 'other'];
    const vocalDecks = (['A', 'B'] as DeckId[]).filter((id) => !this.getDeck(id).stemMutes.vocals);
    const instDecks = (['A', 'B'] as DeckId[]).filter((id) =>
      bedStems.some((s) => !this.getDeck(id).stemMutes[s])
    );
    if (!inMashup || vocalDecks.length !== 1 || instDecks.length !== 1 || vocalDecks[0] === instDecks[0]) {
      this.resetVocalMatch();
      return;
    }
    const voc = vocalDecks[0];
    const inst = instDecks[0];
    const pv = this.getPlayer(voc);
    const pi = this.getPlayer(inst);
    if (!pv || !pi) {
      this.resetVocalMatch();
      return;
    }
    pi.resetVocalMatch(); // la platine porteuse ne reçoit jamais le profil
    const key = `${inst}>${voc}`;
    if (this._vocalMatchKey === key) return; // paire inchangée → profil déjà posé
    const profile = computeVocalMatchProfile(
      bedStems.map((s) => pi.stemEnvelope(s)),
      pv.stemEnvelope('vocals')
    );
    pv.setVocalMatch(profile);
    this._vocalMatchKey = key;
    this.vocalMatchProfile = { ...profile };
  }

  /** ALC-408 : retrait du profil *Auto-Match Vocal* sur les DEUX platines (retour au neutre exact). */
  resetVocalMatch() {
    if (this._vocalMatchKey === null && this.vocalMatchProfile === null) return;
    for (const id of ['A', 'B'] as DeckId[]) this.getPlayer(id)?.resetVocalMatch();
    this._vocalMatchKey = null;
    this.vocalMatchProfile = null;
  }

  /**
   * ALC-321 : applique (ou relâche) le ducking contextuel du stem `other` d'une platine.
   * Adoucissement doux `rampMs` (120 ms par défaut) — `gain` est borné à [0,01 ; 1] et n'est JAMAIS 0.
   * Idempotent : aucune reprogrammation ni rampe relancée si la valeur ne change pas.
   */
  setContextualDuck(id: DeckId, gain: number, rampMs = CONTEXTUAL_DUCK_RAMP_MS) {
    const g = Number.isFinite(gain) ? Math.min(1, Math.max(0.01, gain)) : 1;
    const cur = this._stemModifiers[id]?.other;
    if (g === 1) {
      if (cur?.factor == null) return false;
      // ALC-322-2 : ne retirer QUE le facteur — un complément de respiration (`openGain` + passe-haut)
      // peut partager le même modificateur et ne doit pas être effacé par le relâchement du ducking.
      const rest: StemGainModifier = { ...(cur ?? {}) };
      delete rest.factor;
      if (Object.keys(rest).length) this._stemModifiers[id] = { ...(this._stemModifiers[id] ?? {}), other: rest };
      else delete this._stemModifiers[id]?.other;
    } else {
      if (cur?.factor === g) return false;
      this._stemModifiers[id] = { ...(this._stemModifiers[id] ?? {}), other: { ...(cur ?? {}), factor: g } };
    }
    this.contextualDuckActive = (['A', 'B'] as DeckId[]).some((d2) => (this._stemModifiers[d2]?.other?.factor ?? 1) < 1);
    this.applyStemMutes(id, rampMs); // applique le facteur + recalcule le Vocal Pocket (profondeur)
    return true;
  }

  /**
   * ALC-322 — Ouvre (ou referme) un élément COMPLÉMENTAIRE d'une platine : `gain` non nul autorise un
   * stem muet par un preset à sonner pendant la fenêtre, `null` le referme. Un stem coupé par le DJ
   * pendant la lecture n'est JAMAIS rouvert (`_djStemOverride`). Idempotent, rampe douce.
   *
   * ALC-322-2 : l'ouverture porte aussi son PASSE-HAUT (`highPassHz`, `RESPIRATION_COMPLEMENT_HIGH_PASS_HZ`
   * par défaut) — un `other` chanté porte 40 % de son énergie sous 250 Hz, dans la basse/batterie de
   * l'OST : sans ce filtre, le complément double l'instrumental restant au lieu de le compléter.
   * Ouverture et filtre sont relâchés ENSEMBLE (`applyStemMutes` reste le seul écrivain).
   */
  setStemComplement(
    id: DeckId,
    stem: StemName,
    gain: number | null,
    rampMs = CONTEXTUAL_DUCK_RAMP_MS,
    highPassHz: number | null = null,
    allowZero = false
  ) {
    // ALC-414 — VERROU DUR « ZÉRO CHEVAUCHEMENT VOCAL » : sur une partition, la VOIX d'une platine que
    // le repère courant montre coupée n'est JAMAIS rouverte par un automate — ni l'écho vocal, ni
    // l'alternance, ni un complément de respiration. C'était la porte par laquelle deux voix se
    // superposaient malgré `_arrangementMutes`. Le veto ne fait que couper : une ouverture refusée
    // laisse l'état du repère intact (aucune écriture, aucun retour d'état).
    if (gain != null && stem === 'vocals' && this.arrangementCut(id, 'vocals')) return false;
    const cur = this._stemModifiers[id]?.[stem];
    const want =
      gain == null
        ? null
        : Math.min(1, Math.max(allowZero ? 0 : 0.01, Number.isFinite(gain) ? gain : 0));
    const curOpen = cur?.openGain ?? null;
    const wantHpf =
      want == null
        ? null
        : Math.min(
            RESPIRATION_COMPLEMENT_HIGH_PASS_MAX_HZ,
            Math.max(
              RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ,
              Number.isFinite(highPassHz) ? (highPassHz as number) : RESPIRATION_COMPLEMENT_HIGH_PASS_HZ
            )
          );
    const curHpf = cur?.highPassHz ?? null;
    if (want === curOpen && wantHpf === curHpf) return false;
    // ALC-322-2 : édition PAR CHAMP — un facteur de ducking contextuel partageant ce modificateur
    // survit à l'ouverture comme à la fermeture du complément.
    const next: StemGainModifier = { ...(cur ?? {}) };
    if (want == null) delete next.openGain;
    else next.openGain = want;
    if (wantHpf == null) delete next.highPassHz;
    else next.highPassHz = wantHpf;
    if (Object.keys(next).length) this._stemModifiers[id] = { ...(this._stemModifiers[id] ?? {}), [stem]: next };
    else delete this._stemModifiers[id]?.[stem];
    this.applyStemMutes(id, rampMs);
    return true;
  }

  /**
   * ALC-322-2 — Remet les passe-haut de complément au repos sur les deux platines. Appelé par les
   * chemins d'arrêt qui vident le registre de modificateurs AVANT de libérer les filtres : sans lui,
   * un `other` resterait filtré à 250 Hz après la fin d'une séquence.
   */
  private releaseComplementHighPass(rampMs = CONTEXTUAL_DUCK_RAMP_MS) {
    for (const id of ['A', 'B'] as DeckId[]) {
      const p = this.getPlayer(id);
      for (const s of STEM_NAMES) p?.setStemComplementHighPass(s, RESPIRATION_COMPLEMENT_HIGH_PASS_RELEASE_HZ, rampMs);
    }
  }

  /**
   * ALC-324 — Allègement harmonique/spectral : sur un mashup aux clés éloignées (≥ 3 quintes hors
   * relatif) ou aux tempos décalés, `other` est réduit sous le chant (la voix et le thème restent
   * clairs, les respirations restent aérées). Idempotent, rampe douce, jamais sous le plancher commun.
   */
  /** ALC-326 : sévérité du conflit harmonique courant + voix active, pour l'affinage en cours de lecture. */
  private _clashSeverity: MashupClashSeverity | 'none' = 'none';
  private _clashVocalActive = false;

  setHarmonicClash(id: DeckId, factor: number, rampMs = CONTEXTUAL_DUCK_RAMP_MS) {
    const f = combineOtherFactors(factor);
    if ((this._harmonicClash[id] ?? 1) === f) return false;
    this._harmonicClash[id] = f;
    this.applyStemMutes(id, rampMs);
    return true;
  }

  /**
   * ALC-323 — Libère TOUTES les modulations temporaires d'une séquence : ducking contextuel,
   * compléments de respiration, overrides DJ, fondeurs (ducking OST, fondu de respiration, découpage
   * de phrases) et dosage adaptatif de la réverbération partagée. Appelée à l'arrêt d'une platine, à
   * la fin d'une partition et à l'arrêt du mashup : aucun état résiduel, aucun écran figé.
   */
  private releaseSequenceModulations(rampMs = CONTEXTUAL_DUCK_RAMP_MS) {
    const reset = sequenceTeardownReset({ reverbWet: GLUE_REVERB_DEFAULT_WET });
    this.stopOstDucking();
    this.stopPhraseSyncSlicing();
    this.stopOstBreathingFader(); // relâche ducking + compléments (via releaseContextualDuck)
    this._lastBreathIn = reset.playing;
    this.contextualDuckActive = reset.contextualDuckActive;
    this.contextualDuckWindows = reset.contextualDuckWindows;
    this._stemModifiers = { A: {}, B: {} };
    this._djStemOverride = { A: {}, B: {} };
    // ALC-322-2 : le registre est vidé AVANT la libération des fondeurs, donc `applyStemMutes` n'est
    // plus appelé — relâcher explicitement les passe-haut de complément (sinon `other` reste filtré).
    this.releaseComplementHighPass(rampMs);
    this.ostChapters = []; // ALC-323 : plus aucune structure affichée hors séquence
    // ALC-331 : l'état canonique de fin de séquence porte désormais AUSSI l'alternance appel-réponse
    // (désarmée, plan effacé) — « fin de séquence propre » devient une propriété de la loi pure.
    this.vocalCallResponsePlan = reset.vocalCallResponsePlan;
    this.callResponseEnabled = reset.callResponseEnabled;
    // ALC-336 : libération intégrale du plan d'écho vocal A → B et du profil spatial associé.
    this.vocalEchoPlan = reset.vocalEchoPlan;
    this.vocalEchoActive = reset.vocalEchoActive;
    this.sequenceVocalDoublePlan = reset.sequenceVocalDoublePlan;
    this.sequenceVocalDoubleSpeaker = reset.sequenceVocalDoubleSpeaker;
    this._sequenceVocalDoubleOccurrence = 0;
    this.clearSequenceVocalDouble(rampMs);
    // ALC-335 : l'alternance REND les mutes qu'elle avait modifiés (rampe du chemin de libération),
    // puis oublie sa sauvegarde — aucune voix ne reste coupée par l'automatisme en fin de séquence.
    this.restoreCallResponseMutes(rampMs);
    this._callResponseLastBar = 0;
    this._callResponseAutoArmed = false;
    this._harmonicClash = { A: 1, B: 1 }; // ALC-324 : aucun allègement résiduel
    // ALC-324 : aiguilles en butée gauche et voyants éteints (aucun niveau figé à l'arrêt).
    this.resetLevels('A');
    this.resetLevels('B');
    for (const id of ['A', 'B'] as DeckId[]) {
      this.getPlayer(id)?.setGlueReverbWet(reset.reverbWet);
      this.getPlayer(id)?.setVocalPocket(false);
      this.getPlayer(id)?.clearVocalEchoProfile();
      this.getPlayer(id)?.resetVocalMatch(); // ALC-408 : le profil Auto-Match ne survit pas à la séquence
    }
    // ALC-328 : le lissage vocal est relâché (retour au nominal strict) et le mode de repli remis à
    // `aligned` — aucune modulation de séquence ne survit à la fin de lecture.
    this.releaseVocalPolish();
    this.vocalFallbackMode = 'aligned';
    void rampMs; // la libération se fait sur les chemins doux déjà en place (120-180 ms)
  }

  /** ALC-321 : libère tout ducking contextuel (arrêt du mashup) — retour au mix nominal. */
  private releaseContextualDuck(rampMs = CONTEXTUAL_DUCK_RAMP_MS) {
    for (const id of ['A', 'B'] as DeckId[]) {
      const mods = this._stemModifiers[id] ?? {};
      if (mods.other?.factor != null) this.setContextualDuck(id, 1, rampMs);
      for (const stem of STEM_NAMES) {
        if (mods[stem]?.openGain != null) this.setStemComplement(id, stem, null, rampMs);
      }
    }
    this.contextualDuckWindows = [];
    this.contextualDuckActive = false;
    this._respirationComplements = [];
    this._djStemOverride = { A: {}, B: {} };
    // ALC-322-2 : aucun `other` ne reste filtré à 250 Hz après la fin du mashup.
    this.releaseComplementHighPass(rampMs);
  }

  private applyDeckArrangementMutes(id: DeckId, stems: ArrangementStemName[], rampMs = 0) {
    const d = this.getDeck(id);
    // ALC-340 : les mutes viennent d'une loi pure partagée (`arrangementStemMutes`, stemMix) — les
    // quatre stems sont pilotés à égalité, la voix de A comme celle de B, sans filtrage forcé.
    // ALC-373 : sur une platine « vocal only » / non séparée, le fichier EST la voix — un repère qui
    // demande `vocals` reste sur `vocals` (jamais `other`, qui affichait et jouait le bloc sur B INSTRU),
    // et une demande purement instrumentale n'a pas de stem à ouvrir : elle se réduit au silence.
    const effectiveStems = this.deckIsVocalOnly(id) || d.stemsStatus !== 'ready'
      ? projectCueStemsForVocalOnly(stems)
      : stems;
    const want = arrangementStemMutes(effectiveStems);
    // ALC-414 : l'entrée vocale est l'instant où le calage compte — mémorisé AVANT l'écriture.
    const vocalWasMuted = this._arrangementMutes[id]?.vocals !== false;
    for (const s of STEM_NAMES) d.stemMutes[s] = want[s];
    // ALC-368 : le repère devient l'AUTORITÉ des gains — mémorisé ici et appliqué EN DERNIER dans
    // `applyStemMutes`, pour qu'aucun automate (alternance, relais vocal, preset, override DJ) ne
    // puisse rendre audible un stem que le rouleau montre vide. Le veto ne fait que COUPER.
    this._arrangementMutes[id] = { vocals: want.vocals, drums: want.drums, bass: want.bass, other: want.other };
    // ALC-312 : au lancement (rampMs 0) la bascule est NETTE — rien ne joue encore ; en lecture,
    // l'appelant passe `STEM_TRANSITION_RAMP_MS` pour une transition douce sans clic.
    // ALC-335 : quel que soit l'appelant, une bascule de partition SURVENANT EN LECTURE ne peut plus
    // être sèche (`effectiveStemRampMs`) — c'était la porte par laquelle une rampe 0 arrivait en plein
    // morceau (fin de partition, reprise après auto-stop) et s'entendait comme une micro-coupure.
    this.applyStemMutes(id, effectiveStemRampMs(rampMs, d.transport === 'playing')); // + refreshVocalPocket (voix active → pocket 2 kHz)
    // ALC-414 : sur une entrée vocale (muette → active) en pleine lecture, la tête de lecture est
    // recalée sur un vrai début de phrase si elle tombait dans un silence ou au milieu d'une strophe.
    if (want.vocals === false && vocalWasMuted) {
      // ALC-421 : le diagnostic et la réparation encadrent le recalage — un bloc vocal annoncé par le
      // rouleau doit être AUDIBLE après l'entrée (mode stems, `el.muted`, gain, porte de platine).
      this.traceVocalRoute(id, 'entree-bloc-vocal');
      if (!this.realignVocalEntryOnPhrase(id)) this.repairVocalRoute(id, 'entree-bloc-vocal');
    }
  }

  /**
   * Arrête l'automatisation de partition SANS couper brusquement l'audio en cours.
   * ALC-342 : `rewind = true` enchaîne sur la remise à zéro (`rewindArrangementToStart`) — c'est la
   * seule porte, donc aucun appelant existant (gestes DJ, crossfader, fin de morceau) n'est modifié.
   */
  /**
   * ALC-428 — Clôture d'une partition : fondu de sortie sur les DEUX platines, fin d'enregistrement
   * APRÈS le fondu (jamais l'écran d'arrêt capturé), puis arrêt propre et état « terminée ». Idempotent :
   * un double appel (fin de portée + transport déjà arrêté) ne déclenche qu'une seule clôture.
   */
  private beginArrangementEnding() {
    if (this.arrangementEnding || !this.arrangementScorePlaying) return;
    this.arrangementEnding = true;
    for (const id of ['A', 'B'] as DeckId[]) this.getPlayer(id)?.fadeOutOutput(ARRANGEMENT_FADE_OUT_SEC);
    const ms = Math.round(ARRANGEMENT_FADE_OUT_SEC * 1000) + 80;
    if (this._arrEndTimer !== undefined) window.clearTimeout(this._arrEndTimer);
    this._arrEndTimer = window.setTimeout(() => {
      this._arrEndTimer = undefined;
      // 1) l'enregistrement s'arrête en dernier son audible, pas sur la coupure qui suit ;
      if (this.isRecordingMashup) void this.stopAndSaveMashupRecording();
      // 2) puis la partition se range (bypass neutre, veto relâché, EQ restauré).
      this.stopArrangementScore();
      this.arrangementEnding = false;
      this.partitionEnded = true;
    }, ms);
  }

  stopArrangementScore(rewind = false) {
    // ALC-315 : toute annulation invalide un lancement en vol (jeton) et relâche l'état transitoire —
    //    le clic d'annulation pendant « Démarrage… » est donc immédiat, jamais ignoré.
    this._arrLaunchGen++;
    if (this._arrEndTimer !== undefined) {
      window.clearTimeout(this._arrEndTimer);
      this._arrEndTimer = undefined;
    }
    this.arrangementEnding = false;
    this._pausedScore = null;
    if (this.startingArrangement) taskProgressStore.endTask('executer-partition');
    this.startingArrangement = false;
    if (this._arrangementRaf) {
      cancelAnimationFrame(this._arrangementRaf);
      this._arrangementRaf = 0;
    }
    // ALC-311 : une entrée différée de B ne doit jamais survivre à l'arrêt de la partition.
    if (this._arrBEntryTimer !== undefined) {
      window.clearTimeout(this._arrBEntryTimer);
      this._arrBEntryTimer = undefined;
    }
    // ALC-312 : fin de partition → le *Vocal Pocket* relâche (retour à 0 dB à 2 kHz).
    for (const id of ['A', 'B'] as DeckId[]) this.getPlayer(id)?.setVocalPocket(false);
    // ALC-408 : et le profil *Auto-Match Vocal* est retiré (neutre strict sur les deux platines).
    this.resetVocalMatch();
    this.arrangementScorePlaying = false;
    this._arrAppliedKey = '';
    // ALC-368 : fin de partition → le veto du repère est LÂCHÉ (le DJ retrouve ses quatre stems).
    this._arrangementMutes = { A: {}, B: {} };
    // ALC-294 : fin de partition → retour en bypass neutre sur les deux platines.
    this.clearArrangementFilters();
    // ALC-323 : fin de partition = fin de séquence → aucune modulation temporaire ne survit.
    this.releaseSequenceModulations();
    if (rewind) this.rewindArrangementToStart();
  }

  /**
   * ALC-342 — Remise à zéro de partition : pause propre des deux platines, retour des têtes de
   * lecture sur les positions de départ enregistrées au lancement (bar `startBar` / M1), compteur
   * global de mix à zéro et libellé de repère effacé. La partition RESTE chargée : le prochain clic
   * sur « ▶ ÉCOUTER LA PARTITION » repart de M1 sans rien recharger.
   *
   * Le `pause()` plutôt qu'un `stop()` matériel garde l'AudioContext chaud (aucun clic, relance
   * immédiate) ; `prepareDeckPlayback` repose les stems et le pitch au prochain départ.
   */
  private rewindArrangementToStart() {
    if (!this.activeArrangementScore) return;
    const targets: [DeckId, number][] = [
      ['A', this.arrangementStartPosA],
      ['B', this.arrangementStartPosB],
    ];
    for (const [id, pos] of targets) {
      this.getPlayer(id)?.pause();
      // `setTransport('stopped')` remet la tête à 00:00, désarme le relais et lève le filtre : la
      // position de départ — posée JUSTE APRÈS — reste donc la seule vérité.
      this.setTransport(id, 'stopped');
      const t = Number.isFinite(pos) && pos > 0 ? pos : 0;
      this.getDeck(id).elapsedSeconds = t;
      this.getPlayer(id)?.seek(t);
    }
    // ALC-343/345 : retour à l'ÉTAT de la PREMIÈRE SECTION, identique à celui posé au lancement —
    // mêmes stems, même crossfader, même libellé. Sans cette étape, les platines conservaient les
    // mutes de la DERNIÈRE mesure jouée : la partition revenait bien à M1 à l'écran, mais l'audio (et
    // les lignes de stems) restaient sur l'état quitté — le « zéro » n'était que partiel.
    const score = this.activeArrangementScore;
    const returnBar = this.arrangementReturnBar;
    const initState = resolveArrangementStateAtBar(score, returnBar);
    this._arrAppliedKey = '';
    // Rampes douces : si une platine jouait encore, la bascule ne claque pas.
    this.applyArrangementStems(initState, SEQUENCE_SOFT_RAMP_MS);
    this.crossfader =
      initState.cue && initState.cue.crossfader !== undefined
        ? Math.round(initState.cue.crossfader * 100)
        : score.crossfader != null
          ? Math.round(score.crossfader * 100)
          : 50;
    this.arrangementCurrentCueLabel = initState.cue?.label ?? arrangementFirstSectionLabel(score);
    this.arrangementBarNow = returnBar;
    this.arrangementPlayheadBar = returnBar;
    this.resetGlobalMixClock();
    this.traceArrangement(
      'ARRÊT M1',
      `têtes replacées à M${returnBar} (A ${this.arrangementStartPosA.toFixed(2)} s · B ${this.arrangementStartPosB.toFixed(2)} s) · stems de la 1re section rétablis (A ${initState.stemsA.join('+') || '—'} · B ${initState.stemsB.join('+') || '—'}) · chrono à 0 — partition conservée`
    );
  }

  /**
   * ALC-342/350 — Action du bouton « ⏹ ARRÊT M1 » : arrête le mashup, libère toutes les modulations de
   * séquence, replace les deux platines au point d'origine de la partition et remet compteur, libellé,
   * section et chrono à **M1 / 00:00** — la partition RESTE chargée, prête à relancer en un clic.
   *
   * Un seul chemin (`stopArrangementScore(true)`) : invalidation du lancement en vol, coupure de la
   * boucle d'arrangement et de l'entrée différée de B, filtres levés, modulations de séquence libérées,
   * puis remise à zéro complète. Aucun état intermédiaire ne peut survivre au clic.
   */
  stopAndRewindToM1() {
    if (!this.activeArrangementScore) return;
    this.stopArrangementScore(true);
  }

  /** Alias historique (ALC-342) de l'action `ARRÊT M1` — même action, même chemin unique. */
  stopAndRewindArrangementScore() {
    this.stopAndRewindToM1();
  }

  /**
   * ALC-435 : ÉTAT du transport Mashup — une seule autorité pour la barre de transport de la vue
   * Beatgrid / Mashup, donc une seule couleur d'état possible (charte Venezia 1889) :
   * `playing` (LED verte #3fb58a) dès qu'une platine joue, `paused` (LED ambre #c9a24a) si une platine
   * est en pause ou si une partition attend sa reprise, `stopped` (LED grise #6b6152) sinon.
   */
  mashupTransportState = $derived<'playing' | 'paused' | 'stopped'>(
    this.deckA.transport === 'playing' || this.deckB.transport === 'playing'
      ? 'playing'
      : this.deckA.transport === 'paused' || this.deckB.transport === 'paused' || this._pausedScore !== null
        ? 'paused'
        : 'stopped'
  );

  /**
   * ALC-435 : ▶ LECTURE / ❚❚ PAUSE — la touche UNIQUE de transport du mashup (vue Beatgrid / Mashup).
   *
   * - Partition chargée : le chemin unique de la partition (`toggleArrangementPlayback`) est emprunté
   *   tel quel — la reprise repart du repère mémorisé (`_pausedScore`), jamais de M1.
   * - Platines libres : au moins une platine joue → `pauseMashupLaunch()` coupe les deux flux et pose
   *   les transports à `'paused'` **sans toucher aux positions** (aucun `$effect` ne relance : rien
   *   n'est remis à zéro, la tête de lecture reste où le son s'est arrêté) ; sinon `launchSimultaneous()`
   *   pré-charge les stems des deux platines puis repart de `deck.elapsedSeconds` — donc de la position
   *   mise en pause, ou de M1 après un arrêt.
   *
   * Renvoie l'état atteint : `'playing'` ou `'paused'`.
   */
  async toggleMashupPlayPause(): Promise<'playing' | 'paused'> {
    if (
      this.activeArrangementScore &&
      (this.arrangementScorePlaying || this.startingArrangement || this._pausedScore !== null)
    ) {
      this.toggleArrangementPlayback();
      return this.arrangementScorePlaying ? 'playing' : 'paused';
    }
    if (this.mashupTransportState === 'playing') {
      this.pauseMashupLaunch();
      return 'paused';
    }
    await this.launchSimultaneous();
    return 'playing';
  }

  /**
   * ALC-435 : ■ ARRÊT — coupe TOUT le son et ramène le mashup sur M1 / 00:00.
   *
   * Partition chargée : `stopAndRewindToM1()` (chemin unique ALC-342) — la partition RESTE chargée,
   * les stems sélectionnés et les mutes du DJ sont conservés, seuls le veto du repère et les filtres
   * d'arrangement sont levés ; le prochain LECTURE réapplique l'état de la 1re section.
   * Platines libres : `stopDeck()` sur A et B (arrêt MATÉRIEL : sources WebAudio coupées, `_playGen`
   * incrémenté, stems déconnectés) puis têtes de lecture sur `0` — aucune partition, aucun stem et
   * aucun réglage n'est effacé.
   * Dans les deux cas le chrono global du mix repart de `0`.
   */
  stopMashupToZero() {
    if (this.activeArrangementScore) {
      this.stopAndRewindToM1();
      this.resetGlobalMixClock();
      return;
    }
    for (const id of ['A', 'B'] as DeckId[]) {
      this.stopDeck(id);
      this.getPlayer(id)?.seek(0);
    }
    this.resetGlobalMixClock();
    this.mashupLaunchState = {
      mode: 'idle',
      instDeck: 'A',
      vocalDeck: 'B',
      targetEntrySeconds: null,
      vocalStartSeconds: null,
    };
  }

  /**
   * ALC-317 : trace visible du chemin de lancement — pousse une ligne dans l'anneau réactif ET la
   * journalise (`[ARR-LAUNCH]` / `[ARR-LAUNCH-ERR]`). Un clic sur ▶ Écouter la partition produit donc
   * TOUJOURS au moins une ligne observable, même si le chemin s'arrête tout de suite.
   */
  traceArrangement(step: string, detail = '', isError = false) {
    const line = arrangementTraceLine(step, detail);
    this.arrangementTrace = pushArrangementTrace(this.arrangementTrace, isError ? `⚠ ${line}` : line);
    arrangementTraceLog(line, isError);
  }

  /**
   * ALC-317 : action UNIQUE du bouton de lecture principal — démarrer la partition, ou **annuler
   * immédiatement** si un démarrage est en cours ou si la partition joue déjà. Un clic pendant
   * l'état transitoire n'est jamais ignoré : c'est ce qui évite le bouton figé sur « Démarrage… ».
   */
  private pausePartitionPlayers() {
    for (const id of ['A', 'B'] as const) {
      this.getPlayer(id)?.pause();
      this.setTransport(id, 'paused');
    }
  }

  toggleArrangementPlayback() {
    this.traceArrangement(
      'toggle',
      `partition=${this.activeArrangementScore ? 'présente' : 'absente'} starting=${this.startingArrangement} playing=${this.arrangementScorePlaying}`
    );
    if (this.arrangementScorePlaying && this.activeArrangementScore) {
      this.syncArrangementClock();
      const mark = { score: this.activeArrangementScore, pathA: this.deckA.filePath, pathB: this.deckB.filePath,
        a: this.deckA.elapsedSeconds, b: this.deckB.elapsedSeconds, waitingB: this._arrBEntryTimer !== undefined };
      this.pausePartitionPlayers();
      this.stopArrangementScore();
      this._pausedScore = mark;
      return;
    }
    if (this.startingArrangement) {
      this.traceArrangement('toggle', 'annulation demandée par l’utilisateur');
      this.stopArrangementScore();
      return;
    }
    void this.launchArrangementScore();
  }

  /** Efface la partition chargée et son état de lecture (audio non coupé). */
  clearArrangementScore() {
    this.stopArrangementScore();
    this.activeArrangementScore = null;
    this.arrangementArchetype = null;
    this.arrangementCreativeConcept = null;
    this.arrangementCurrentCueLabel = null;
    this._arrangementDeckEmpty = { A: false, B: false };
    this.arrangementError = null;
    this.arrangementWarning = null; // ALC-313 : l'avertissement de tempo appartient à l'exécution courante
    this.arrangementBarNow = null; // ALC-343 : plus de partition → l'affichage retombe sur l'axe platine
    this.arrangementPlayheadBar = null; // ALC-360 : la tête de partition disparaît avec la partition
    this._arrDuck.target = null;
    this._arrangementMutes = { A: {}, B: {} }; // ALC-368 : plus de partition, plus de veto
  }

  /** Crossfader piloté par le DJ — toute intervention manuelle arrête l'orchestration. */
  /** ALC-452 : l'échantillon décodé d'un registre, pour le rendu hors-ligne. `null` = non décodé. */
  deckStemBuffer(deck: DeckId, stem: StemName): AudioBuffer | null {
    return this.getPlayer(deck)?.stemBuffer(stem) ?? null;
  }

  /**
   * ALC-451 : le RMS MESURÉ d'un stem, sur une fenêtre de la SOURCE — c'est la mesure du moteur (crête
   * réelle), pas une estimation. Rend `null` quand la platine n'est pas préparée : l'appelant doit alors
   * le DIRE, jamais combler le vide par un zéro.
   */
  stemRmsForEdit(deck: DeckId, stem: StemName, t0 = 0, t1 = 0): number | null {
    // La durée de référence est celle de la PLATINE (l'état du store), pas du lecteur : c'est la même
    // source que celle dont l'éditeur dispose, et elle ne dépend pas de l'existence d'un Player.
    const duree = (deck === 'A' ? this.deckA : this.deckB).durationSeconds || 0;
    const fin = t1 > t0 ? t1 : duree;
    if (!(fin > t0)) return null;
    return this.getPlayer(deck)?.stemRms(stem, t0, fin) ?? null;
  }

  setCrossfader(value: number) {
    if (this.arrangementScorePlaying) this.stopArrangementScore();
    this.crossfader = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 50));
  }

  /**
   * Lance l'exécution d'une partition chargée : stems prêts, tempo maître en octave
   * normalisée (effectiveBpmA === effectiveBpmB, preservesPitch), rôles EQ/ducking,
   * positions de départ quantifiées puis démarrage SIMULTANÉ des deux platines dans
   * le geste utilisateur (Promise.all — aucun play()/re-seek différé).
   */
  async launchArrangementScore() {
    // ALC-316 : l’état transitoire est posé AVANT toute instruction qui pourrait lever, et TOUT le
    //    corps (pré-conditions, arrêt préalable, tâche du Fil de Laiton, préparation puis démarrage)
    //    vit SOUS le garde-fou : plus une seule instruction ne peut sortir en silence sans message.
    let launchGen = this._arrLaunchGen;
    this.startingArrangement = true;
    this.traceArrangement('launch:entrée', 'partitions=' + (this.activeArrangementScore ? 'oui' : 'non') + ' A=' + (this.deckA.filePath ? 'chargée' : 'vide') + ' B=' + (this.deckB.filePath ? 'chargée' : 'vide') + ' stems=' + this.deckA.stemsStatus + '/' + this.deckB.stemsStatus);
    try {
      const score = this.activeArrangementScore;
      if (!score) {
        this.arrangementError = "Aucune partition chargée — collez d'abord une partition JSON";
          this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
        return;
      }
      // ALC-313 : pré-conditions AVANT toute préparation — motif exact fourni par le module pur (testé).
      const precheck = arrangementLaunchPrecheck({ hasA: !!this.deckA.filePath, hasB: !!this.deckB.filePath });
      if (precheck) {
        this.arrangementError = precheck;
          this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
        return;
      }
      this.arrangementError = null;
      // ALC-347 (suite) : trace de CONTRÔLE sur le chemin nominal — cette ligne copiait auparavant le
      // motif des gardes (`launch:échec`) alors que toutes les pré-conditions venaient de passer :
      // l'anneau de diagnostic affichait « ⚠ launch:échec » à CHAQUE lancement réussi, masquant la
      // vraie cause dès qu'une étape ultérieure échouait (extraction de stems, AudioContext…).
      this.traceArrangement('launch:pré-conditions', 'OK — A et B chargées, partition présente');
      this.arrangementWarning = null;
      const mark = this._pausedScore;
      const resume = mark?.score === score && mark.pathA === this.deckA.filePath && mark.pathB === this.deckB.filePath
        && this.deckA.transport === 'paused' && this.deckB.transport === 'paused' ? mark : null;
      this.stopArrangementScore();
      this.startingArrangement = true;
      // ALC-315 : jeton de lancement — toute annulation l'incrémente (cf. `stopArrangementScore`), donc
      //    une préparation en vol ne peut jamais aboutir après un clic d'annulation ; l'état
      //    transitoire, posé avant le garde-fou, est relâché par le `finally`.
      launchGen = ++this._arrLaunchGen;

      // ALC-304 : le pré-roulage de ▶ EXÉCUTER (extraction des stems manquants, normalisation du
      //    tempo et préparation des deux platines) est une tâche LONGUE : elle reste affichée dans le
      //    Fil de Laiton jusqu'au démarrage effectif de la lecture, même si l'utilisateur change de vue.
      taskProgressStore.startTask({ id: 'executer-partition', label: 'Calage & Lancement', progress: null, accent: 'gold' });
      // 1) Extraction / chargement des stems A et B (Promise.all, abandon si erreur).
      const needs = (['A', 'B'] as DeckId[]).filter(
      // ALC-332 : une piste marquée « (vocal only) » n'a RIEN à séparer — elle est exclue du pré-roulage.
      (id) => this.getDeck(id).stemsStatus !== 'ready' && !this.deckIsVocalOnly(id)
    );
      try {
        if (needs.length) await Promise.all(needs.map((id) => this.extractDeckStems(id)));
      } catch (err) {
        this.arrangementError = err instanceof Error ? err.message : 'Extraction des stems échouée';
          this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
        return;
      }
      if (launchGen !== this._arrLaunchGen) {
        // ALC-316 : même une annulation est NOMMÉE — plus aucun retour silencieux dans ce chemin.
        this.arrangementError = ARRANGEMENT_LAUNCH_CANCELLED;
          this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
        return;
      }

      // 2) Tempo maître (score.masterBpm ou BPM effectif de A) — octave normalisée PUIS ratio borné.
      //    ALC-313 : un écart natif aberrant (ex. 165 BPM vs 107 BPM) ne doit jamais produire un
      //    playbackRate dénaturé ni un échec muet : normalisation d'octave (÷2 → 82.5 BPM),
      //    bornage dur [0.75 ; 1.35] et avertissement explicite au-delà de ±25 % d'écart natif.
      const target = Number.isFinite(score.masterBpm) && (score.masterBpm ?? 0) > 0 ? score.masterBpm! : this.effectiveBpmA || 120;
      this._arrMasterBpm = target;
      const tempoWarnings: string[] = [];
      for (const id of ['A', 'B'] as DeckId[]) {
        const base = this.getDeck(id).baseBpm || target;
        const bounded = computeBoundedTempoRatio(base, target);
        this.setDeckPitch(id, Number(((bounded.playedRatio - 1) * 100).toFixed(2)));
        if (bounded.warning) tempoWarnings.push(`${id} : ${bounded.warning}`);
        if (bounded.clamped) {
          console.warn(`[ALC-313] ratio de lecture borné sur ${id} : ${bounded.ratio} → ${bounded.playedRatio}`);
        }
      }
      this.arrangementWarning = tempoWarnings.length ? tempoWarnings.join(' • ') : null;

      // 3) Rôles EQ / ducking + HPF (score.eq).
      const eq = score.eq;
      this._arrDuck.target = eq?.duckTarget ?? null;
      this._arrDuck.freqHz = eq?.duckFreqHz ?? 1800;
      this._arrDuck.gainDb = eq?.duckGainDb ?? -4.5;
      const dA = this.getDeck('A');
      const dB = this.getDeck('B');
      const barSecA = 4 * (60 / Math.max(1, this.effectiveBpmA || target));
      const barSecB = 4 * (60 / Math.max(1, this.effectiveBpmB || target));
      const startA = Math.max(1, score.deckA?.startBar ?? 1);
      const launch = alignArrangementLaunch({
        // ALC-370 : l'ancre de M1 suit le DÉBUT MUSICAL de la piste (`firstDownbeatSeconds`) et non
        // un offset de GRILLE résiduel : un reste de scrub ne fait plus démarrer la lecture à 01:15.
        firstBeatA: arrangementAnchorSec(dA),
        firstBeatB: arrangementAnchorSec(dB),
        barSecA,
        barSecB,
        startBar: startA,
        // ALC-311 : `sourceStartBar` (refrain de B sur refrain de A) et `entryBar` (entrée différée
        //    de B) sont désormais RÉELLEMENT appliqués à la position de départ, pas seulement exposés.
        sourceStartBar: score.deckB?.sourceStartBar ?? null,
        entryBar: score.deckB?.entryBar ?? null,
      });
      // ALC-316 : les offsets de départ sont ASSAINIS — un `NaN`/`Infinity` (tempo nul, calcul de phase
      //    dégénéré avec deux tempos très éloignés) figeait les compteurs et la tête de lecture à 00:00
      //    sans qu'aucune erreur ne soit levée.
      const posA = sanitizeArrangementPosition(launch.posA);
      // ALC-372 : `alignArrangementLaunch` inclut la mesure d'ENTRÉE dans `posB` (héritage ALC-311).
      // On la retire : B est pré-calée sur sa position PARALLÈLE (celle qu'elle aurait si elle jouait
      // depuis M1) et seule sa levée est différée. Sinon la VOIX B du rouleau affichait l'intro du
      // fichier pendant qu'elle chantait déjà — écart de `(entryBar - startBar)` mesures.
      const entryBars = Math.max(0, Math.max(1, Math.floor(Number(score.deckB?.entryBar) || 1)) - startA);
      const posB = sanitizeArrangementPosition(launch.posB - entryBars * barSecB);
      if (posA !== launch.posA || posB !== launch.posB) {
        console.warn('[ALC-316] offset de partition non fini assaini', { posA: launch.posA, posB: launch.posB });
      }
      // ALC-373 : ratio de lecture RÉEL de la platine maître (pitch compris) — il entre dans l'axe.
      // ALC-373 : ratio RÉELLEMENT appliqué au média (`Player.setPlaybackRate` reçoit ce même pitch) —
      // `effectiveBpm` porte d'autres notions (analyse, grille) et ne doit pas entrer dans ce calcul.
      // ALC-428 : une nouvelle partition n'est plus « terminée » — l'état de fin appartient au passé.
      this.partitionEnded = false;
      // ALC-426 : les valeurs AFFICHÉES se figent sur ce qui va sonner (tempo maître et facteur d'octave
      // de chaque platine) — l'analyseur peut encore bouger, l'afficheur ne saute plus.
      this._arrLockedBpmA = this.effectiveBpmA || target;
      this._arrLockedBpmB = this.effectiveBpmB || target;
      this._arrLockedOctaveB = this.bpmOctaveB?.octaveFactor ?? 1;
      this._arrRateA = normalizePlaybackRate(1 + (Number.isFinite(dA.pitchPercent) ? dA.pitchPercent : 0) / 100);
      // ALC-425 : même loi pour B — sans elle, la courbe, la couche « Phrase & Souffle » et le compteur
      // de B avançaient au rythme du fichier de la platine A.
      this._arrRateB = normalizePlaybackRate(1 + (Number.isFinite(dB.pitchPercent) ? dB.pitchPercent : 0) / 100);
      // Référence du bar 1 de la timeline pour la boucle de suivi (inchangée : bar 1 = origine du score).
      this._arrDownbeatA = posA - (startA - 1) * this._arrAxisBarSec;
      // ALC-372 : même référence pour B — c'est elle que lit la courbe du rouleau.
      // Même loi d'axe que `arrangementBarNow`, pour que la courbe et la grille coïncident.
      // ALC-425 : l'ancre de B se normalise avec les secondes par mesure de la PLATINE B — mêmes unités
      // que la conversion inverse (`deckScoreBarAtSourceSeconds`), donc un aller-retour exact.
      this._arrDownbeatB = deckSourceAnchorForBar(
        posB,
        startA,
        deckFileBarSeconds(this._arrMasterBpm, this._arrRateB)
      );
      // ALC-342 : ancres de retour « ARRÊT M1 » — les positions de départ réelles de CETTE partition.
      this.arrangementStartPosA = posA;
      this.arrangementStartPosB = posB;
      dA.elapsedSeconds = resume?.a ?? posA;
      dB.elapsedSeconds = resume?.b ?? posB;
      const resumeBar = resume ? scoreBarAtPosition(resume.a, this._arrDownbeatA, this._arrAxisBarSec) : startA;
      if (resume) launch.delayBSec = resume.waitingB ? Math.max(0, launch.delayBSec - (resume.a - posA)) : 0;

      // 5) Préparation (charge + pitch + seek) puis démarrage SIMULTANÉ dans le geste.
      const [pa, pb] = await Promise.all([this.prepareDeckPlayback('A'), this.prepareDeckPlayback('B')]);

      // 5b) ALC-316 : les stems des DEUX platines sont (re)montés AVANT tout verdict de
      //     disponibilité de lecture — `ensureStemsLoaded` est sans effet si le Player est déjà
      //     complet, et chaque échec est NOMMÉ (aucun `return` muet, aucune platine oubliée).
      for (const id of ['A', 'B'] as DeckId[]) {
        const p = this.getPlayer(id);
        if (!p) {
          this.arrangementError = arrangementEngineMissingMessage(id);
            this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
          return;
        }
        // ALC-333 : une piste « (vocal only) » ne porte QU'UNE voix (aucune séparation, ALC-332) :
        // on la déclare au Player (un seul stem attendu) et on ne monte RIEN — la piste joue en mono.
        // Exiger les 4 stems bloquait le lancement avec « ⚠ Stems non montés » et réclamait une
        // extraction impossible (il n'y a rien à extraire).
        const vocalOnly = this.deckIsVocalOnly(id);
        p.setVocalOnlyStems(vocalOnly);
        const readyNow = arrangementDeckReady({
          vocalOnly,
          stemsLoaded: p.hasStemsLoaded(),
          playbackReady: p.isPlaybackReady(),
        });
        if (vocalOnly) {
          p.setStemMode(false); // voix seule = mono strict, jamais le moteur 4 stems
          if (!readyNow) {
            this.arrangementError = arrangementStemsMissingMessage(id, true);
            this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
            return;
          }
          continue; // aucun montage de stems, aucune attente de décodage
        }
        if (!p.hasStemsLoaded()) {
          p.setStemMode(false); // repartir du mode mono (reconnexion propre) avant re-décodage
          p.disposeStems();
        }
        // ALC-315 : le montage/décodage des 4 stems est le point qui ne rendait jamais la main →
        //    garde-fou de 8 s : au-delà, erreur explicite au lieu d'un bouton figé sans message.
        await withTimeout(this.ensureStemsLoaded(id), `montage des stems de la platine ${id}`);
        if (launchGen !== this._arrLaunchGen) {
          this.arrangementError = ARRANGEMENT_LAUNCH_CANCELLED;
            this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
          return;
        }
        if (!p.hasStemsLoaded()) {
          this.arrangementError = arrangementStemsMissingMessage(id);
            this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
          return;
        }
      }

      // 5c) ALC-313 : reprise EXPLICITE des deux AudioContext juste avant le démarrage, avec verdict.
      //     Après un STOP la sortie est suspendue matériellement (ALC-184) : sans ce contrôle, un
      //     `play()` sur contexte encore suspendu laissait la partition avancer en silence.
      //     ALC-315 : reprise bornée à 8 s elle aussi, puis vérification que chaque platine a bien
      //     une source à jouer (`isPlaybackReady`) — un `play()` sans source résout sans avancer.
      const states = await withTimeout(
        Promise.all([pa.resumeContext(), pb.resumeContext()]),
        'reprise des AudioContext (A et B)'
      );
      if (launchGen !== this._arrLaunchGen) return; // annulé pendant la reprise
      const stillSuspended = states.findIndex((s) => s !== 'running');
      if (stillSuspended >= 0) {
        this.arrangementError = `AudioContext ${stillSuspended === 0 ? 'A' : 'B'} non repris (${states[stillSuspended]}) — recliquez sur ▶ Écouter la partition.`;
          this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
        return;
      }
      this.getPlayer('A')?.setMashupRole(this._arrDuck.target === 'A.other' ? 'ost-instrumental' : 'none');
      this.getPlayer('B')?.setMashupRole(this._arrDuck.target === 'B.other' ? 'ost-instrumental' : 'none');
      if (eq?.hpfHz?.A) this.getPlayer('A')?.setStemBandFilter('drums', 'highpass', eq.hpfHz.A);
      else this.getPlayer('A')?.setStemBandFilter('drums', 'lowpass', 20000);
      if (eq?.hpfHz?.B) this.getPlayer('B')?.setStemBandFilter('drums', 'highpass', eq.hpfHz.B);
      else this.getPlayer('B')?.setStemBandFilter('drums', 'lowpass', 20000);

      // 4) ALC-303 : positions de départ calées en PHASE sur le premier temps fort RÉEL de chaque
      //    platine (`firstBeatSec` = ancrage de grille ou downbeat percussif) — le Temps 1 de B tombe
      //    PILE sur celui de A au démarrage, et les deux platines lisent le même numéro de mesure du
      //    score. Calcul délégué au module pur `arrangementPhase.ts` (testé sous `node --test`).
      const notReady = (['A', 'B'] as DeckId[]).filter((id) => !this.getPlayer(id)?.isPlaybackReady());
      if (notReady.length) {
        this.arrangementError = `Platine ${notReady.join(' et ')} sans source audio — rechargez le morceau puis relancez.`;
          this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
        return;
      }

      // 6) État initial de stems / crossfader au premier repère.
      this.arrangementScorePlaying = true;
      const initState = resolveArrangementStateAtBar(score, resumeBar);
      this._arrAppliedKey = '';
      this.applyArrangementStems(initState);
      this.crossfader =
        initState.cue && initState.cue.crossfader !== undefined
          ? Math.round(initState.cue.crossfader * 100)
          : score.crossfader != null
            ? Math.round(score.crossfader * 100)
            : 50;
      this.arrangementCurrentCueLabel = initState.cue?.label ?? null;
      this._arrangementDeckEmpty = { A: initState.stemsA.length === 0, B: initState.stemsB.length === 0 };

      this.setTransport('A', 'playing');
      this.traceArrangement('launch:lecture', 'transports A/B posés — appel de play() sur les deux platines');
      this.startingArrangement = false;
      // ALC-370 : RECALAGE EXPLICITE des deux têtes juste avant `play()`. Le seek de préparation peut
      // être avalé par un chargement de source (`loadedmetadata` remet currentTime à 0) ; ce second
      // seek, exécuté après le montage des stems, garantit que la platine démarre sur la position
      // calculée pour M1 — jamais sur une position résiduelle.
      const seekA = resume?.a ?? posA;
      const seekB = resume?.b ?? posB;
      dA.elapsedSeconds = seekA;
      dB.elapsedSeconds = seekB;
      pa.seek(seekA);
      if (launch.delayBSec <= 0) pb.seek(seekB);
      this._arrangementRaf = requestAnimationFrame(() => this.arrangementTick());
      this.traceArrangement('launch:OK', 'lecture enclenchée — A=' + this.deckA.transport + ' B=' + this.deckB.transport + ' retardB=' + launch.delayBSec.toFixed(2) + 's');
      // ALC-311 : si B n'entre qu'à son `entryBar` (mesures d'intro de A avant sa voix), elle est
      //    préparée et positionnée MAIS démarre différée de `delayBSec` (temps de A) — sans jamais
      //    bloquer le geste utilisateur qui lance A tout de suite.
      if (launch.delayBSec > 0) {
        this.setTransport('B', 'paused');
        this._arrBEntryTimer = window.setTimeout(() => {
          this._arrBEntryTimer = undefined;
          if (!this.arrangementScorePlaying) return;
          // ALC-352 : RATTRAPAGE DE PHASE — le minuteur n'est pas échantillon-précis : sans cette
          // correction, B entrait en retard du jitter du `setTimeout` et gardait ce décalage pour
          // TOUT le reste de la partition (voix en retard sur l'accompagnement, audible et non
          // expliqué par la partition). La position d'entrée est recalculée sur l'horloge RÉELLE de
          // A, bornée à l'attente prévue + une mesure.
          const entryPos = entryCatchUpPosition({
            posA,
            posB,
            positionNow: pa.position,
            maxLeadSec: launch.delayBSec + barSecA,
          });
          dB.elapsedSeconds = entryPos;
          pb.seek(entryPos);
          this.traceArrangement(
            'launch:entrée-B',
            'rattrapage=' + (entryPos - posB).toFixed(3) + 's — B démarre à ' + entryPos.toFixed(3) + 's'
          );
          this.setTransport('B', 'playing');
          // ALC-316 : l'entrée différée de B est elle aussi surveillée — un `play()` refusé à ce
          //    moment-là ne doit pas disparaître en rejet non capturé (partition muette côté B).
          void pb.play().catch((err) => {
            if (launchGen !== this._arrLaunchGen) return;
            console.error('[ALC-316] entrée différée de B échouée', err);
            this.pausePartitionPlayers();
            this.stopArrangementScore();
            this.arrangementError = arrangementLaunchErrorMessage(err);
              this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
          });
        }, Math.round(launch.delayBSec * 1000));
        await pa.play();
      } else {
        this.setTransport('B', 'playing');
        await Promise.all([pa.play(), pb.play()]);
      }

    } catch (err) {
      // ALC-313 : un démarrage raté (play() refusé, stem absent, contexte suspendu…) ne doit JAMAIS
      // laisser la partition « en cours » à 00:00 en silence : motif affiché + état remis à l'arrêt
      // (boucle rAF annulée, pocket relâché) par `stopArrangementScore`.
      if (launchGen !== this._arrLaunchGen) return;
      if (this.arrangementScorePlaying) this.pausePartitionPlayers();
      console.error('[ALC-313] lancement de partition échoué', err);
      this.stopArrangementScore();
      this.arrangementError = arrangementLaunchFailure(err).arrangementError;
        this.traceArrangement('launch:échec', this.arrangementError ?? '', true);
    } finally {
      // ALC-315 : libération GARANTIE de l'état transitoire — c'est ce `finally` (contrat pur
      //    `arrangementLaunchSettled`) qui interdit définitivement un bouton figé sur « Démarrage… »,
      //    que le démarrage ait réussi, échoué, dépassé le garde-fou de temps ou été annulé.
      const settled = arrangementLaunchSettled(this.arrangementScorePlaying);
      if (launchGen === this._arrLaunchGen) {
        this.startingArrangement = settled.starting;
        taskProgressStore.endTask('executer-partition');
      } // ALC-304 : jamais de tâche fantôme, même si un stem échoue
    }
  }

  /**
   * ALC-364 : LE REPÈRE D'ARRANGEMENT COURANT, en objet — c'est lui qui porte le dosage des platines.
   * Lu par la MÊME loi que le compteur `M<n>` et le libellé de section (`resolveArrangementStateAtBar`),
   * donc le dosage affiché et le dosage appliqué ne peuvent pas diverger.
   */
  get arrangementCurrentCue(): ArrangementTimelineCue | null {
    const score = this.activeArrangementScore;
    if (!score) return null;
    return resolveArrangementStateAtBar(score, Math.max(1, this.arrangementBarNow ?? 1)).cue;
  }

  /**
   * ALC-364 : DOSAGE d'une platine en dB pour la partition en cours — le repère courant s'il en porte un,
   * sinon le défaut de la racine, sinon 0 dB. Lu par les effets de gain des platines (aucune écriture).
   */
  arrangementTrimDb(id: DeckId): number {
    const score = this.activeArrangementScore;
    if (!score) return 0;
    const cue = this.arrangementCurrentCue;
    const v = id === 'A' ? (cue?.gainA ?? score.gainA) : (cue?.gainB ?? score.gainB);
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }

  /**
   * ALC-367-10 : LA PARTITION LAISSE-T-ELLE PASSER CETTE PLATINE, à l'instant ? C'est la MÊME vérité que
   * les puces « PARTITION : … » (repère courant → `deckA`/`deckB` vides = platine coupée) et que le tick
   * qui pose les gains de stems. Sans partition en lecture, la platine joue librement (true).
   * Sert au galvanomètre : une platine coupée doit retomber au repos, pas afficher son RMS.
   */
  arrangementDeckIsAudible(id: DeckId): boolean {
    if (this.arrangementScorePlaying !== true) return true;
    // ALC-367-10 : en partition, une platine que le repère VIDE ne produit aucun son — la mesure du
    // galvanomètre porte, elle, le RMS de la SOURCE et resterait haute quand le bloc est muet. On lit
    // donc l'état publié par la trame (`_arrangementDeckEmpty`, écrit en même temps que le libellé de la
    // puce de rôle) : l'aiguille ne peut plus contredire ce que la puce annonce.
    return !this._arrangementDeckEmpty[id];
  }

  /**
   * ALC-364 : ÉTAT DU DUCKING, lisible par l'interface (« ducking actif — la voix opposée chante »,
   * « relâché — la voix opposée est coupée »). C'est la seule façon d'expliquer pourquoi le socle baisse
   * à un instant donné.
   */
  get arrangementDuckState(): string {
    return this._arrDuck.state ?? '';
  }

  /** ALC-337 : choisit le cycle A/B/A/B… ou conserve B après la première paire. */
  setSequenceVocalDoubleMode(mode: SequenceVocalDoubleMode) {
    if (mode !== 'cycle' && mode !== 'hold-second') return false;
    if (this.sequenceVocalDoubleMode === mode) return false;
    this.sequenceVocalDoubleMode = mode;
    this.sequenceVocalDoublePlan = null; // recalcul pur au prochain tick, même recette de gains
    this.clearSequenceVocalDouble(SEQUENCE_SOFT_RAMP_MS);
    return true;
  }

  /**
   * ALC-337 : construit le plan de doublage depuis les repères de la partition (mêmes labels/bars que
   * l'audio et le Rouleau), seulement si les deux voix sont réellement disponibles et le DJ n'a pas
   * posé de mute manuel. `sequenceVocalDoubleAt` est ensuite l'unique décision lue par le tick.
   */
  private ensureSequenceVocalDoublePlan(): SequenceVocalDoublePlan {
    if (this.sequenceVocalDoublePlan) return this.sequenceVocalDoublePlan;
    const timeline = this.activeArrangementScore?.timeline ?? [];
    const occurrences: RepeatedSequenceOccurrence[] = timeline.map((cue) => ({
      label: cue.label ?? '',
      startBar: cue.bar,
    }));
    const plan = buildSequenceVocalDoublePlan({
      occurrences,
      vocalsReadyA: this.deckA.stemsStatus === 'ready' || !!this.getPlayer('A')?.hasStemsLoaded(),
      vocalsReadyB: this.deckB.stemsStatus === 'ready' || !!this.getPlayer('B')?.hasStemsLoaded(),
      vocalActivityA: this.toStemsMeta('A')?.vocalActivityRatio ?? null,
      vocalActivityB: this.toStemsMeta('B')?.vocalActivityRatio ?? null,
      djCutVocalsA: this._djStemOverride.A?.vocals === true,
      djCutVocalsB: this._djStemOverride.B?.vocals === true,
      mode: this.sequenceVocalDoubleMode,
    });
    this.sequenceVocalDoublePlan = plan;
    if (plan.enabled) {
      // Le plan de doublage et l'alternance générique appel-réponse ne sont pas deux écrivains :
      // sur cette partition répétée, le premier prend la main, l'autre est désarmé/restauré.
      if (this.callResponseEnabled) this.disarmCallResponse();
      this.traceArrangement('doublage vocal', plan.reason);
    }
    return plan;
  }

  /** ALC-337 : libère les deux compléments de voix; le registre de gain unique reste `applyStemMutes`. */
  private clearSequenceVocalDouble(rampMs = SEQUENCE_SOFT_RAMP_MS) {
    for (const id of ['A', 'B'] as DeckId[]) this.setStemComplement(id, 'vocals', null, rampMs);
    this.sequenceVocalDoubleSpeaker = null;
    this._sequenceVocalDoubleOccurrence = 0;
  }

  /**
   * ALC-337 — Exécution à la mesure courante : 1re occurrence A, 2e B, puis cycle A/B. Les deux
   * voix sont pilotées ensemble sur la même frame par `setStemComplement` (rampe ≥ 90 ms), sans seek
   * destructif : les deux platines ont déjà été pré-calées sur l'axe de partition au lancement.
   * Un mute manuel sur A OU B désarme immédiatement le plan (aucune des deux voix n'est réouverte).
   */
  private tickSequenceVocalDouble(bar: number) {
    if (!this.arrangementScorePlaying) return;
    const plan = this.ensureSequenceVocalDoublePlan();
    if (!plan.enabled) return;
    if (this._djStemOverride.A?.vocals || this._djStemOverride.B?.vocals) {
      this.sequenceVocalDoublePlan = null;
      this.clearSequenceVocalDouble(SEQUENCE_SOFT_RAMP_MS);
      return;
    }
    const window = sequenceVocalDoubleAt(plan, bar);
    const gains = sequenceVocalDoubleGains(
      plan,
      bar,
      !!this._djStemOverride.A?.vocals,
      !!this._djStemOverride.B?.vocals
    );
    if (!window || !gains) {
      if (this.sequenceVocalDoubleSpeaker) this.clearSequenceVocalDouble(SEQUENCE_SOFT_RAMP_MS);
      return;
    }
    const target: DeckId = gains.speaker;
    if (this.sequenceVocalDoubleSpeaker === target && this._sequenceVocalDoubleOccurrence === gains.occurrence) return;
    this.setStemComplement('A', 'vocals', gains.gainA, SEQUENCE_SOFT_RAMP_MS, null, true);
    this.setStemComplement('B', 'vocals', gains.gainB, SEQUENCE_SOFT_RAMP_MS, null, true);
    this.sequenceVocalDoubleSpeaker = target;
    this._sequenceVocalDoubleOccurrence = gains.occurrence;
    this.traceArrangement('doublage vocal', `${window.label} · occurrence ${window.occurrence}/${window.totalOccurrences} → Vocal ${target}`);
  }

  /**
   * ALC-352 : HORLOGE DE LA PARTITION — la position de la platine maîtresse est lue sur le LECTEUR
   * à chaque trame, jamais sur `deck.elapsedSeconds` seul.
   *
   * Défaut constaté en exécution : `deck.elapsedSeconds` n'est écrit que par `syncPlayback`, lui-même
   * alimenté par `Player.onTime` (élément `<audio>` du mono, ou ticker de 200 ms du mode stems). Au
   * lancement d'une partition, le store pilote lui-même les platines : selon le chemin de lecture, ce
   * rappel pouvait manquer ou n'arriver que toutes les 200 ms — le compteur restait alors figé à
   * « 00:00 », la mesure à M1, la tête dorée immobile et le ducking asservi à une enveloppe elle
   * aussi figée. Le rAF du moteur (60 fps) est le seul cadencement garanti : il lit donc l'horloge
   * réelle du lecteur et la reverse dans la platine (même vérité, aucun second écrivain de position).
   */
  private syncArrangementClock(): number {
    const d = this.getDeck('A');
    const p = this.getPlayer('A');
    const live = p && d.transport === 'playing' ? p.position : Number.NaN;
    if (Number.isFinite(live) && live >= 0) d.elapsedSeconds = live;
    // ALC-352 : la platine B suit SA propre horloge (son entrée peut être différée) — son compteur
    // et son enveloppe de ducking lisent donc une position réelle, jamais une valeur figée.
    const dB = this.getDeck('B');
    const pB = this.getPlayer('B');
    const liveB = pB && dB.transport === 'playing' ? pB.position : Number.NaN;
    if (Number.isFinite(liveB) && liveB >= 0) dB.elapsedSeconds = liveB;
    return Number.isFinite(live) ? live : d.elapsedSeconds || 0;
  }

  /**
   * ALC-368 : SOURCE UNIQUE du passage repère → mutes / crossfader. Appelée par la TRAME et par le
   * SEEK : un stem absent du bloc courant est muté dans le même geste, sans attendre la trame suivante
   * (sinon le stem du bloc précédent s'entend ~16 ms de trop après un déplacement de la tête).
   */
  private applyArrangementStateAtPosition(
    score: MashupArrangementScore,
    posA: number,
    barDur: number
  ): ArrangementResolvedState {
    const bar = scoreBarAtPosition(posA, this._arrDownbeatA, barDur);
    const state = resolveArrangementStateAtBar(score, bar);
    const key = `${state.cue ? state.cue.bar : 0}|${state.stemsA.join(',')}|${state.stemsB.join(',')}|${state.crossfader}`;
    if (key !== this._arrAppliedKey) {
      this._arrAppliedKey = key;
      // ALC-312 : en lecture, chaque bascule de stems passe par une rampe douce (90 ms).
      this.applyArrangementStems(state, STEM_TRANSITION_RAMP_MS);
      if (state.cue && state.cue.crossfader !== undefined) {
        this.crossfader = Math.round(state.cue.crossfader * 100);
      }
    }
    return state;
  }

  /**
   * ALC-368 : vrai quand la PARTITION coupe cette piste sur le bloc courant — c'est l'AUTORITÉ du
   * repère (`_arrangementMutes`), la même que celle qui décide du gain dans `applyStemMutes`. Le
   * rouleau s'en sert pour poser son marqueur « COUPÉE PAR LA PARTITION » : le ruban et le moteur
   * lisent alors la MÊME vérité, jamais deux calculs parallèles.
   */
  arrangementCut(deck: DeckId, stem: StemName): boolean {
    return this.arrangementScorePlaying === true && this._arrangementMutes[deck]?.[stem] === true;
  }

  /**
   * ALC-489 : republie l'état du montage à la position courante.
   *
   * Appelé par l'atelier de Wave Studio sur APPLIQUER : le retour vers la vue de lecture ne doit pas
   * laisser un montage AFFICHÉ mais non APPLIQUÉ (c'est ce qui produisait `clipWindows.actives: 0`
   * après un aller-retour). Même chemin que le tick d'arrangement — donc aucune divergence possible.
   * Idempotent : un tick suivant recalcule exactement le même état.
   */
  republierMontage(): boolean {
    const score = this.activeArrangementScore;
    if (!score) return false;
    const barDur = this._arrAxisBarSec;
    const posA = this.syncArrangementClock();
    const state = this.applyArrangementStateAtPosition(score, posA, barDur);
    this._arrangementDeckEmpty = { A: state.stemsA.length === 0, B: state.stemsB.length === 0 };
    this._applyArrangementDuck();
    return true;
  }

  private arrangementTick() {
    if (!this.arrangementScorePlaying || !this.activeArrangementScore) {
      this.stopArrangementScore();
      return;
    }
    const score = this.activeArrangementScore;
    // ALC-373 : durée de mesure en temps de FICHIER (ratio de lecture compris) — la MÊME que
    // `barToSourceSeconds`, sinon l'identité tête dorée ⟺ courbe serait fausse dès que la platine est pitchée.
    const barDur = this._arrAxisBarSec;
    const posA = this.syncArrangementClock();
    // ALC-343 : la mesure affichée est celle de la PARTITION (loi pure `scoreBarAtPosition`), pas
    // celle de la platine cible — c'est ce qui fait passer le compteur de M31 à M1 au ARRÊT M1.
    const bar = scoreBarAtPosition(posA, this._arrDownbeatA, barDur);
    this.arrangementBarNow = bar;
    // ALC-360 : même position, non arrondie, pour la tête de lecture (tête continue, compteur entier).
    this.arrangementPlayheadBar = scorePositionBar(posA, this._arrDownbeatA, barDur);
    const state = this.applyArrangementStateAtPosition(score, posA, barDur);
    // ALC-337 : après l'état de la partition, le doublage est le seul écrivain d'ORCHESTRATION
    // des vocals sur les occurrences répétées (A puis B) ; la rampe garantit un fondu croisé.
    this.tickSequenceVocalDouble(bar);
    this.arrangementCurrentCueLabel = state.cue?.label ?? null;
    this._arrangementDeckEmpty = { A: state.stemsA.length === 0, B: state.stemsB.length === 0 };
    this._applyArrangementDuck();

    // ALC-428 : la fin ne coupe plus le son — elle OUVRE LA CLÔTURE (fondu puis arrêt rangé). La loi
    // pure décide du terme (portée dépassée ou plus aucune platine en lecture) ; la clôture est
    // idempotente, donc un tick suivant ne la redéclenche pas.
    const playingDecks = (this.deckA.transport === 'playing' ? 1 : 0) + (this.deckB.transport === 'playing' ? 1 : 0);
    const cues = score.timeline;
    const lastCueBar = cues.length ? Math.round(cues[cues.length - 1]!.bar) : 1;
    if (arrangementHasReachedEnd({ bar, axisBars: lastCueBar, playingDecks, graceBars: ARRANGEMENT_END_GRACE_BARS })) {
      this.beginArrangementEnding();
      return;
    }
    this._arrangementRaf = requestAnimationFrame(() => this.arrangementTick());
  }

  /**
   * Ducking du repère (`score.eq.duckTarget`), asservi à l'enveloppe vocale opposée — mais SEULEMENT
   * quand cette voix est réellement audible (ALC-363 : la décision est prise par la loi pure
   * `duckEnvelopeValue`, qui relâche l'atténuation dès que la voix opposée est coupée ou qu'il n'y a
   * rien à atténuer). Avant ce correctif, le socle restait assourdi de −4,5 dB pendant les reprises
   * instrumentales — la voix était coupée mais son enveloppe continuait de piloter le ducking, ce qui
   * creusait un trou de 7 dB aux cinq réponses mesurées.
   */
  private _applyArrangementDuck() {
    const t = this._arrDuck.target;
    if (!t || t === 'none') return;
    const duckDeck: DeckId = t === 'A.other' ? 'A' : 'B';
    const opp: DeckId = duckDeck === 'A' ? 'B' : 'A';
    const deck = this.getDeck(opp);
    const env = this.getPlayer(opp)?.getStemEnvelopes()?.vocals;
    let raw = 0;
    if (env && env.length && deck.durationSeconds > 0) {
      const idx = Math.max(
        0,
        Math.min(env.length - 1, Math.round(((deck.elapsedSeconds || 0) / Math.max(0.001, deck.durationSeconds)) * (env.length - 1)))
      );
      raw = env[idx] || 0;
    }
    const val = duckEnvelopeValue({
      envelopeValue: raw,
      oppositeVocalsMuted: !!this.getDeck(opp).stemMutes?.vocals,
      duckTargetMuted: !!this.getDeck(duckDeck).stemMutes?.other,
    });
    this._arrDuck.state = duckStateText({
      envelopeValue: raw,
      oppositeVocalsMuted: !!this.getDeck(opp).stemMutes?.vocals,
      duckTargetMuted: !!this.getDeck(duckDeck).stemMutes?.other,
    });
    this.getPlayer(duckDeck)?.updateDynamicOrchestralDucking(val, this._arrDuck.gainDb);
  }

  /** ALC-187-2 : RESET 8 PISTES — mixture complète sur les deux platines (délègue à resetDeckStems). */
  resetAllStemMutes() {
    this.resetDeckStems('BOTH');
  }

  /**
   * ALC-214 : remise à zéro des stems sur une platine précise (ou les deux) — mutes à false,
   * gains à 1.0, preset TOUT, synchronisation du moteur audio. N'relance JAMAIS l'extraction ONNX.
   */
  resetDeckStems(deck: 'A' | 'B' | 'BOTH') {
    this.releaseManualVocalLock(); // ALC-338 : une remise à zéro explicite lève le verrou
    const ids: DeckId[] = deck === 'BOTH' ? ['A', 'B'] : [deck];
    for (const id of ids) {
      const d = this.getDeck(id);
      d.stemMutes = freshStemMutes();
      d.stemGains = unitStemGains();
      this.applyStemMutes(id);
    }
  }

  /**
   * Interroge le pont IPC Rust (detect_tempo_camelot) pour actualiser en temps réel
   * le BPM effectif et la clé Camelot d'un deck, puis la Roue réagit (ALC-006-3).
   */
  /** Fallback API iTunes Search pour la pochette d'album (ALC-127-3). */
  async fetchCoverFallback(id: DeckId, title: string, artist: string) {
    try {
      const term = encodeURIComponent(`${artist} ${title}`.trim());
      const res = await fetch(`https://itunes.apple.com/search?term=${term}&media=music&limit=1`);
      const json = await res.json();
      const artwork: string | undefined = json?.results?.[0]?.artworkUrl100;
      if (artwork) {
        // Upgrade vers 600×600 (artworkUrl100 → remplacement du suffixe).
        this.getDeck(id).coverUrl = artwork
          .replace('100x100bb', '600x600bb')
          .replace('100x100', '600x600');
      }
    } catch { /* le réseau peut être indisponible — on garde l'absence de pochette */ }
  }

  /**
   * ALC-157 : si les tags lofty locaux sont absents ou réduits au nom de fichier, interroge
   * MusicBrainz (titre, artiste, année, genre, MBID) et ajoute la pochette Cover Art Archive.
   */
  async enrichMetadataFromExternal(id: DeckId, data: TrackData) {
    const deck = this.getDeck(id);
    const hasRealTags = !!(
      data.title &&
      (data.artist || data.genre || data.album) &&
      !/[_\[\(]/.test(data.title));

    if (hasRealTags) {
      // Tags réels : on conserve le fallback pochette iTunes historique (ALC-127-3).
      if (!deck.coverUrl && (data.title || data.artist)) this.fetchCoverFallback(id, data.title, data.artist);
      return;
    }

    const mb = await searchMusicBrainz(data.artist, data.title);
    if (mb) {
      deck.trackTitle = normalizeTitle(mb.title || deck.trackTitle);
      deck.artist = mb.artist || deck.artist;
      deck.genre = mb.genre || deck.genre;
      deck.year = mb.year || '';
      if (!deck.coverUrl) {
        const caa = fetchCoverArtArchive(mb.releaseMbid);
        if (mb.releaseMbid && caa) deck.coverUrl = caa;
        else if (mb.title || mb.artist) this.fetchCoverFallback(id, mb.title, mb.artist);
      }
      // ALC-141 : arbitrage harmonique hybride — croise la clé DSP locale avec AcousticBrainz.
      if (mb.recordingMbid) {
        const ext = await fetchAcousticBrainzKey(mb.recordingMbid);
        if (ext) {
          const res = resolveHybridCamelotKey({ camelotKey: deck.camelotKey, confidence: deck.keyConfidence }, ext);
          deck.camelotKey = res.camelotKey;
          deck.camelotLabel = res.camelotKey;
          deck.keySource = res.source;
          deck.externalKey = res.externalKey;
        }
      }
    } else if (!deck.coverUrl && (data.title || data.artist)) {
      this.fetchCoverFallback(id, data.title, data.artist);
    }
  }

  async refreshTempoCamelot(id: DeckId) {
    const deck = this.getDeck(id);
    deck.lastError = null;
    try {
      const res = await audioIpc.detectTempoCamelot({
        baseBpm: deck.baseBpm,
        pitchPercent: deck.pitchPercent,
        camelotKey: deck.camelotKey,
      });
      deck.baseBpm = res.bpm;
      deck.pitchPercent = res.pitchPercent;
      deck.camelotKey = res.camelotKey;
      deck.camelotLabel = res.camelotLabel;
    } catch (err) {
      deck.lastError = err instanceof Error ? err.message : 'Échec analyse tempo/clé';
    }
  }

  /** Décharge la piste d'un platine (ALC-129 / ALC-183) : arrêt AUDIO réel puis reset complet. */
  eject(id: DeckId) {
    this.oracleApplyState.applied = false; // ALC-221 : eject → conseils réinitialisés
    this.resetVocalRelay(); // ALC-223 : eject → relais vocal désarmé
    const deck = this.getDeck(id);
    // ALC-183 : le bouton EJECT doit COUPER le son et libérer le Player — pas seulement vider
    // l'état du store (sinon les stems/mono continuent de tourner et l'URL blob n'est pas révoquée).
    const p = this.getPlayer(id);
    p?.stop(); // coupe stems + mono, invalide toute lecture en vol (génération + verrou).
    p?.disposeStems(); // libère GainNode / EQ / buffers stems.
    // ALC-433 : plus d'enveloppe → plus de phrase. La détection republie une liste VIDE (aucun
    // segment périmé ne peut rester affiché, ni veto une voix sur une piste éjectée).
    this.deriveVocalSegments(id);
    p?.setStemMode(false); // retour propre au mono pur (unmute + reconnexion srcNode).
    p?.clearSource(); // révoque l'URL blob + vide src mono.
    deck.transport = 'stopped';
    deck.filePath = null;
    deck.trackTitle = '';
    deck.artist = '';
    deck.album = '';
    deck.genre = '';
    deck.year = '';
    deck.coverUrl = '';
    deck.lowEqDb = 0;
    deck.highEqDb = 0;
    deck.waveformPeaks = [];
    deck.keyTimeline = [];
    deck.segments = [];
    // ALC-146 : ne vide que le platine éjecté (l'autre conserve sa segmentation analytique).
    if (id === 'A') this.deckSegmentsA = [];
    else this.deckSegmentsB = [];
    deck.coverAlt = 'Vide — aucune piste chargée';
    deck.baseBpm = 0;
    deck.pitchPercent = 0;
    deck.elapsedSeconds = 0;
    deck.durationSeconds = 0;
    deck.codec = '—';
    deck.lastError = null;
    // ALC-183 : reset STEMS complet (pas seulement filePath) — jamais de « stems prêts » orphelins.
    deck.stems = null;
    deck.stemsStatus = 'idle';
    deck.stemsProgress = 0;
    deck.stemsCalibrated = false; // ALC-242 : télémétrie HTDemucs réinitialisée (nouvelle piste)
    deck.stemsMeta = null;
    deck.firstDownbeatSeconds = null; // ALC-253-1
    deck.isExtractingStems = false;
    deck.stemsExported = false;
    deck.stemGains = { vocals: 1, drums: 1, bass: 1, other: 1 };
    deck.stemMutes = { vocals: false, drums: false, bass: false, other: false };
    if (this.manualVocalLock) this.releaseManualVocalLock(); // ALC-338 : nouvelle piste, verrou levé
    // ALC-183 : métriques de télémétrie remises à leur place « vide ».
    deck.sampleRate = '—';
    deck.bitrate = '—';
    deck.stereoMode = '—';
    deck.freqResponse = '—';
    deck.peakVuDb = '—';
  }

  /** Déclenche l'analyse temps réel sur les deux decks (utilisé lors du chargement/analyse). */
  async analyzeAllTempoCamelot() {
    await Promise.all([
      this.refreshTempoCamelot('A'),
      this.refreshTempoCamelot('B'),
    ]);
  }

  // ALC-132-3 : horloge de lecture — avance elapsedSeconds (MM:SS) pour les decks en lecture.
  private _clockId: number | undefined;
  startClock() {
    if (this._clockId !== undefined) return;
    this._clockId = window.setInterval(() => this.advanceClock(), 250);
  }
  private advanceClock() {
    const dt = 0.25;
    [this.deckA, this.deckB].forEach((deck) => {
      if (deck.transport === 'playing' && deck.durationSeconds > 0) {
        deck.elapsedSeconds = Math.min(deck.durationSeconds, deck.elapsedSeconds + dt);
      }
    });
  }
}

export const mixerStore = new AlchemixMixerStore();
