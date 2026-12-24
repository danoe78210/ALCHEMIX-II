<script lang="ts">
  import { onDestroy } from 'svelte';
  import { mixerStore, type TransportMode } from '$lib/stores/mixer.svelte';
  import { STEM_CONFIG } from '$lib/utils/stemIcons';
  // ALC-437 : libellés de transport du dictionnaire unique + lois de la découpe automatique.
  import { UI_LABELS } from '$lib/utils/uiLabels';
  import { formatMixClock, mashupWavFilename } from '$lib/utils/wavEncoder';
  import CrossfaderBar from '$lib/components/CrossfaderBar.svelte';
  // ALC-452 : le rendu HORS-LIGNE (export du mashup) — exécution du plan de partition, aucune décision ici.
  import { renderOfflinePlan, wavBlobFromBuffer, peakDbOfBuffer, type OfflinePcm } from '$lib/audio/offlineRender';
  // ALC-443 : les formes d'onde se lisent dans les FICHIERS (aucun décodage audio, aucun gel).
  import { loadStemEnvelope } from '$lib/audio/stemEnvelope';
  // ALC-458 : les MÊMES enveloppes, mais servies en PICS **et** RMS par le même cache disque.
  import { loadStemWaves, type StemWaves } from '$lib/audio/stemEnvelope';
  // ALC-458 : métronome WebAudio — une horloge de travail, jamais un traitement du mashup.
  import { Metronome } from '$lib/audio/metronome';
  // ALC-458 : les lois de la playlist (rognage, slip, clonage, panoramique, grille, colonnes, clic).
  import {
    clipEdgeReadout,
    clipsCrossingBar,
    cloneTiles,
    gridStride,
    instBands,
    measureLabel,
    panStartForZoom,
    panStartFromDrag,
    panWindow,
    sourceBarsOf,
    slipClipWindow,
    trimClipWindow,
    waveColumns,
    zoomWindowForClip,
    panByPixels,
    envelopeSlice,
    planVoiceAlign,
    firstAudibleOffsetBars,
    playheadBarFromElapsed,
  } from '$lib/utils/editorPlaylist';
  // ALC-447 : historique d'édition (annuler / rétablir) — lois pures, testées à part.
  import { pushHistory, redoHistory, undoHistory, type HistoryEntry } from '$lib/utils/editHistory';
  // ALC-444 : gain de registre et tempo — les MÊMES lois que le Rouleau et les platines.
  import { consoleState } from '$lib/stores/consoleState.svelte';
  import { STEM_GAIN_DB_MIN, STEM_GAIN_DB_MAX, stemGainDbText } from '$lib/utils/consoleDisplay';
  import { computeEffectiveBpm } from '$lib/stores/mixer.svelte';
  // ALC-450 : le tableau d'alignement lit les MÊMES lois que le Rouleau et les platines.
  import { effectiveBpmDelta, tempoVerdict } from '$lib/utils/tempo';
  import { buildDiagnosticJson, type DiagnosticClipWindow } from '$lib/utils/diagnostic'; // ALC-476 / ALC-477
  import { camelotRingDistance } from '$lib/utils/musicalRisk';
  import { firstBeatSecOf } from '$lib/utils/arrangementPhase';
  import { arrangementBarSeconds } from '$lib/audio/stemMix'; // ALC-226/437 : chrono du mix dans la barre de transport
  import type { StemKey } from '$lib/utils/consoleDisplay';
  import {
    compileClipsToArrangementScore,
    normalizeSampleClip,
    reorderSampleClips,
    sampleClipSnap,
    sampleClipBarsFromSeconds,
    applyRangeOperation,
    copySampleRange,
    normalizeSampleRange,
    pasteSampleClips,
    sampleClipsSpan,
    type SampleRange,
    type SampleRangeOperation,
    planVocalAnswer,
    planSeries,
    planCrossfade,
    findVoiceConflicts,
    sampleClipAnchors,
    snapBarToAnchors,
    SAMPLE_ANCHOR_TOLERANCE_BARS,
    planEntryAlignment,
    sectionLabelFor,
    SAMPLE_SECTION_KINDS,
    SAMPLE_SECTION_LABELS,
    type SampleAnchor,
    type SampleSection,
    type SampleSectionKind,
    type VoiceConflict,
    planNegativeSpace,
    planLevelMatch,
    findHeadroomOverruns,
    validateArrangementScore,
    mashupStateSheet,
    wavPreflight,
    pushMontageVersion,
    montageVersionSummary,
    MONTAGE_VERSIONS_MAX,
    type LaneLevel,
    type MontageVersion,
    type ConformityReport,
    type MashupStateSheet,
    type WavPreflight,
    planOfflineRender,
    sampleClipEndBar,
    sampleClipSourceEndBar,
    sampleClipsFromArrangementScore,
    serializeArrangementScore,
    snapSampleBarToGrid,
    splitSampleClipAtBar,
    SAMPLE_CLIP_LIMITS,
    SAMPLE_CLIP_SNAPS,
    SAMPLE_CLIP_SNAP_LABELS,
    SAMPLE_CLIP_ZOOMS,
    SAMPLE_CLIP_ZOOM_LABELS,
    sampleClipZoom,
    sampleClipFade,
    sampleClipPositionText,
    sampleClipRange,
    sampleClipSecondsAtBar,
    sampleClipSecondsText,
    sequenceBarForSourceBar,
    mergeSampleClipWithNext,
    sampleClipsFromVocalSegments,
    sampleClipInsertIndex,
    sampleClipBlocksFrom,
    SAMPLE_CLIP_STEM_ORDER,
    setLaneMuted,
    setLaneSoloed,
    soloStemMuteTargets,
    shiftLane,
    sampleClipEnvelopeSamples,
    type SampleClipZoom,
    type SampleClip,
    type SampleClipDeck,
    type VocalSegment,
    type SampleClipSnap,
    type MashupArrangementScore,
  } from '$lib/audio/stemMix';
import {
} from '$lib/utils/sampleMarkers';

  let { open = $bindable(false) }: { open: boolean } = $props();

  /** Largeur d'une mesure dans la frise (px) — une seule constante, règle et clips s'y alignent. */
  /** Registres d'une platine, dans l'ordre de lecture (une seule table : ALC-356). */
  const STEM_KEYS: StemKey[] = STEM_CONFIG.map((c) => c.stem);

  let clips = $state<SampleClip[]>([]);
  let selectedId = $state<string | null>(null);
  /**
   * ALC-456 : l'état INITIAL des clips — celui que l'éditeur a construit en s'ouvrant (les 4 stems
   * de chaque platine prête, ou la partition active). Copie PROFONDE et figée : c'est le point de
   * retour du bouton RÉINITIALISER, il ne doit donc jamais partager une référence avec les clips
   * vivants (sinon la première retouche le modifierait en silence).
   */
  let initialClips = $state<SampleClip[] | null>(null);
  /** ALC-456 : `structuredClone` sur un tableau `$state` JETTE (`DataCloneError` : le proxy n'est pas
   * clonable) et faisait avorter l'effet de semis — l'état initial restait `null`, donc RÉINITIALISER
   * naissait DÉSACTIVÉ et le titre de partition n'était jamais posé. On clone un INSTANTANÉ
   * (`$state.snapshot`), comme le fait déjà l'historique (`snapshotState`). */
  /** ALC-456 : filtre d'affichage des voies — TOUS, ou seulement celles qui portent un clip. */
  let laneFilter = $state<'tous' | 'actifs'>('tous');
  let snap = $state<SampleClipSnap>(4);
  /**
   * Outil de la frise : `coupe` = un clic coupe le clip sous la lame ; `selection` = le clic choisit ;
   * `plage` (ALC-448) = GLISSER dessine une plage de temps sur toutes les voies. Maj+glisser dessine une
   * plage avec n'importe quel outil : c'est le geste d'un éditeur de montage, on ne le réserve pas à un mode.
   */
  let tool = $state<'coupe' | 'selection' | 'plage'>('coupe');
  /**
   * ALC-458 : QUATRE OUTILS DE PLAYLIST (Flèche · Ciseau · Cloner · Muet, raccourcis 1 à 4).
   * La déclaration ci-dessus est FIGÉE par le contrat ALC-448 (outil PLAGE, Maj+glisser) : Cloner et
   * Muet s'ajoutent donc sur un SECOND axe, et `chooseTool` maintient les deux cohérents — un seul
   * outil peut être actif, jamais deux.
   */
  let playlistTool = $state<'fleche' | 'ciseau' | 'cloner' | 'muet'>('fleche');
  /** ALC-458 : MÉTRONOME (CLIC) — muet par défaut : un éditeur qui s'ouvre en claquant n'est pas neutre. */
  let clic = $state(false);
  let clicNote = $state<string | null>(null);
  const metronome = new Metronome();
  /** ALC-458 : TIROIR PRÉCISION — fermé sans sélection (les formes d'onde prennent toute la largeur). */
  let precisionOpen = $state(false);
  /** ALC-458 : groupes de platine pliés — replié, BATT + BASSE + AUTRE forment une seule piste INST. */
  let collapsedDecks = $state<Record<'A' | 'B', boolean>>({ A: false, B: false });
  /** ALC-458 : le menu UNIQUE des assistants (il regroupe des gestes, pas des outils). */
  let aiOpen = $state(false);
  /**
   * ALC-459 : le panneau des assistants est rendu en `position: fixed`. Pourquoi : il vit dans
   * `.etools`, qui porte `overflow: hidden` (la rangée ne doit jamais rogner ses groupes) — un panneau
   * `position: absolute` y était donc COUPÉ à la hauteur de la barre, d'où le « bouton qui ne fait
   * rien ». On calcule sa position à partir du rectangle du bouton, et on la recalcule à l'ouverture,
   * au redimensionnement et au défilement.
   */
  let aiDetails = $state<HTMLDetailsElement | null>(null);
  let aiSummary = $state<HTMLElement | null>(null);
  let aiPanel = $state<HTMLElement | null>(null);
  let aiPos = $state<{ top: number; left: number; width: number; maxHeight: number }>({
    top: 0,
    left: 0,
    width: 960,
    maxHeight: 420,
  });
  /** ALC-459 : menu contextuel d'un clip (clic droit) — même mécanique `position: fixed`. */
  let clipMenu = $state<{ id: string; x: number; y: number } | null>(null);
  /**
   * ALC-461 : DENSITÉ DE L'ÉCRAN — un seul état à mémoriser, réversible, persisté.
   * - `essentiel` (défaut) : deux barres, les pistes, le tiroir de précision. La console de voie
   *   (◀ ▶ M S + gain) et les blocs de livraison (DOSER·VALIDER·LIVRER, ALIGNEMENT) sont rangés.
   * - `complet` : tout est là.
   * Mesuré sur la surface : 8 voies × 6 contrôles = 48 contrôles qui n'ont pas à être permanents.
   */
  const DENSITY_KEY = 'alchemix.editor.density';
  let density = $state<'essentiel' | 'complet'>('essentiel');
  /**
   * ALC-465 : ZOOM VERTICAL de la forme d'onde. Sans lui, un clip de 124 mesures reste un mur de vert
   * et une phrase de 2 mesures un trait : c'est le seul réglage qui manquait pour lire une attaque
   * comme dans la Playlist de FL Studio. `waveFit` ramène le maximum DU CLIP à la hauteur de la piste
   * (utile pour un stem faible), les deux se combinent.
   */
  /**
   * ALC-472 — RECALER LA GRILLE SUR LA PLATINE.
   *
   * Incident du 22 déc. 10h07 : l'audio jouait 122,4 BPM (pulsation mesurée à 0,490 s) pendant que la
   * grille, la règle, les durées de clip et la tête étaient construites sur 82 BPM — un rapport de 3:2.
   * L'éditeur ne peut pas deviner ce décalage : les deux nombres qu'il lit viennent de la MÊME référence
   * déclarée. Le seul moyen de connaître le tempo réel est de le MESURER sur le fichier — ce que fait le
   * moteur (`refreshTempoCamelot`), sans garde-fou d'octave.
   *
   * Cette commande mesure, puis reconstruit la grille sur la mesure. Elle dit toujours ce qu'elle a
   * trouvé, y compris quand elle CONFIRME la grille — un bouton qui ne dit rien laisse croire qu'il n'a
   * rien fait.
   */
  /**
   * ALC-476 — DIAGNOSTIC : vingt lignes qui remplacent une vidéo.
   * Lecture seule : ce geste ne touche ni au transport, ni aux gains, ni au cadrage.
   */
  async function copierDiagnostic(): Promise<void> {
    const fenetres: DiagnosticClipWindow[] = clips.map((c) => ({
      deck: c.deck,
      stem: c.stem,
      from: c.targetStartBar,
      to: sampleClipEndBar(c),
      sourceFrom: c.sourceStartBar,
      muted: !!c.muted,
      silentLane: mixerStore.soundingStemMute(c.deck, c.stem),
    }));
    const json = buildDiagnosticJson({
      masterBpm: seqBpm,
      partitionMasterBpm: baseScore?.masterBpm ?? null,
      effectiveBpmA: mixerStore.effectiveBpmA,
      effectiveBpmB: mixerStore.effectiveBpmB,
      ratioLabel: tempo.label,
      transport: mixerStore.mashupTransportState,
      counter: {
        bar: playheadBar ?? 1,
        measure: measureLabel(playheadBar ?? 1),
        elapsedSeconds: mixerStore.globalMixElapsedSeconds,
      },
      clipWindows: fenetres,
      decks: {
        A: {
          baseBpm: deckState('A').baseBpm,
          pitchPercent: deckState('A').pitchPercent,
          rate: mixerStore.getPlayer('A')?.rate ?? 1,
          stemsRate: mixerStore.getPlayer('A')?.stemsRate,
        },
        B: {
          baseBpm: deckState('B').baseBpm,
          pitchPercent: deckState('B').pitchPercent,
          rate: mixerStore.getPlayer('B')?.rate ?? 1,
          stemsRate: mixerStore.getPlayer('B')?.stemsRate,
        },
      },
    });
    try {
      await navigator.clipboard.writeText(json);
      notice = 'Diagnostic copié dans le presse-papiers (JSON) — aucune modification de l’audio ni de l’affichage.';
    } catch {
      notice = 'Diagnostic prêt, mais le presse-papiers a refusé l’écriture : le relevé part dans la console.';
    }
    console.info('[diagnostic editeur]\n' + json);
  }

  async function recalerGrilleSurLaPlatine(): Promise<void> {
    const avant = Math.round(seqBpm);
    const reference = mixerStore.deckA.baseBpm;
    await mixerStore.refreshTempoCamelot('A');
    const mesure = mixerStore.effectiveBpmA;
    if (!(mesure > 0)) {
      notice = 'Mesure de tempo indisponible pour la platine A — vérifiez qu’un morceau y est chargé.';
      return;
    }
    if (Math.abs(mesure - avant) < 1) {
      notice = `Mesure CONFIRMÉE : la platine A joue ${mesure.toFixed(1)} BPM — la grille (${avant} BPM) était juste, rien à recaler.`;
      return;
    }
    masterBpmDraft = Math.round(mesure);
    notice = `Grille RECALÉE : la mesure dit ${mesure.toFixed(1)} BPM, la grille était à ${avant} BPM (référence ${reference.toFixed(1)}). Règle, durées de clip et tête de lecture suivent désormais ce que vous entendez.`;
  }

  /** ALC-466 : la loi pure du verdict, lue sur les tempos EFFECTIFS des deux platines. */
  const tempo = $derived(tempoVerdict({
    bpmA: mixerStore.effectiveBpmA,
    bpmB: mixerStore.effectiveBpmB,
  }));
  let waveGain = $state(1);
  let waveFit = $state(false);
  const WAVE_GAINS = [0.5, 1, 2, 4] as const;
  /** Consoles de voie ouvertes, par clé de voie — une seule ou plusieurs, c'est l'utilisateur qui décide. */
  let openConsoles = $state<Record<string, boolean>>({});

  /** Relit la préférence (une seule clé, deux valeurs, jamais un troisième état). */
  function readDensity(): void {
    try {
      const v = localStorage.getItem(DENSITY_KEY);
      if (v === 'essentiel' || v === 'complet') density = v;
    } catch {
      // préférence locale indisponible (mode privé, quota) : on garde le défaut ESSENTIEL
    }
  }

  function setDensity(next: 'essentiel' | 'complet'): void {
    density = next;
    try {
      localStorage.setItem(DENSITY_KEY, next);
    } catch {
      // écrire la préférence a échoué : la session reste dans l'état choisi, rien d'autre
    }
    notice = next === 'essentiel'
      ? 'Mode ESSENTIEL : la console de voie et les blocs de livraison sont rangés — touche M / S sur la voie survolée, clic droit sur un clip pour le menu.'
      : 'Mode COMPLET : chaque voie retrouve son chevron de console (◀ ▶ M S et gain), et la livraison réapparaît dans le tiroir.';
  }

  /**
   * La console d'une voie est-elle déployée ? Jamais en ESSENTIEL. En COMPLET elle est OUVERTE PAR
   * DÉFAUT (l'état non renseigné vaut ouvert) : passer en COMPLET doit rendre l'écran d'avant, pas une
   * troisième variante où tout est encore replié.
   */
  function consoleOpenOf(lane: Lane): boolean {
    if (density !== 'complet') return false;
    return openConsoles[lane.key] !== false;
  }

  function toggleConsole(key: string): void {
    openConsoles = { ...openConsoles, [key]: !openConsoles[key] };
  }
  /** ALC-458 : début de la fenêtre de zoom panoramique (1 = la séquence part de M1). */
  let viewStartBar = $state(1);
  /** ALC-458 : infobulle de rognage en temps réel (« M09.1 → M17.1 • 8 mes. »). */
  let edgeTip = $state<string | null>(null);
  /** ALC-458 : RMS des stems par `platines:registre` — dessiné AVEC les pics, jamais deviné. */
  let fileRms = $state<Record<string, Float32Array | null>>({});

  /** Outil réellement actif : le second axe n'existe que pour Cloner et Muet. */
  function activeTool(): 'fleche' | 'ciseau' | 'plage' | 'cloner' | 'muet' {
    if (playlistTool === 'cloner' || playlistTool === 'muet') return playlistTool;
    if (tool === 'plage') return 'plage';
    return playlistTool === 'ciseau' ? 'ciseau' : 'fleche';
  }

  /** Choix d'outil : les deux axes bougent ensemble (aucun état impossible). */
  function chooseTool(next: 'fleche' | 'ciseau' | 'plage' | 'cloner' | 'muet'): void {
    if (next === 'plage') {
      playlistTool = 'fleche';
      tool = 'plage';
      notice = 'Outil PLAGE : glissez pour tracer une plage de temps (Maj+glisser fait la même chose avec n’importe quel outil).';
      return;
    }
    tool = next === 'ciseau' ? 'coupe' : 'selection';
    playlistTool = next;
    // ALC-478 (Cahier v2, Lot 1) : le 4e outil MUET revient — ALC-463 l'avait retiré par crainte du
    // piège « chaque clic coupe le son ». Le piège est levé par le geste lui-même : clic = BASCULE
    // réversible (snapshot), jamais une suppression, et l'état est dit aussitôt.
    notice = next === 'muet'
      ? 'Outil MUET : un clic sur un clip bascule son mute (annulable par ANNULER).'
      : null;
  }
  // ALC-448 — PLAGE DE TEMPS : bornes en mesures sur l'axe de la SÉQUENCE, fin exclue.
  let selection = $state<SampleRange | null>(null);
  let rangeAnchor = $state<number | null>(null);
  let rangeDragging = $state(false);
  let clipboard = $state<SampleClip[]>([]);
  let pasteMode = $state<'overwrite' | 'insert'>('overwrite');
  let hoverLaneKey = $state<string | null>(null);
  let rangeGainDb = $state(-3);
  let rangeFilterKind = $state<'hpf' | 'lpf'>('hpf');
  let rangeFilterHz = $state(280);
  // ALC-449 — MONTAGE : qui appelle, combien de copies, quel raccord, et les conflits de voix constatés.
  let answerCall = $state<SampleClipDeck>('A');
  let seriesCount = $state(8);
  let seriesEvery = $state(4);
  let raccordMs = $state(60);
  let conflicts = $state<VoiceConflict[]>([]);
  const answerResponse = $derived<SampleClipDeck>(answerCall === 'A' ? 'B' : 'A');
  // ALC-450 — ALIGNEMENT : repères de section (ils nourrissent la partition), aimant étendu, calage d'entrée.
  let sections = $state<SampleSection[]>([]);
  let sectionKind = $state<SampleSectionKind>('couplet');
  let magnetLabel = $state<string | null>(null);
  const sectionText = $derived(sections.length ? sections.map((s) => `M${s.bar} ${sectionLabelFor(s, sections)}`).join(' · ') : 'aucun repère');
  // ALC-451 — DOSER, VALIDER, LIVRER : niveaux mesurés, conformité, versions, fiche d'état, pré-vol d'export.
  const MONTAGE_VERSIONS_KEY = 'alchemix.montage.versions';
  let versions = $state<MontageVersion[]>([]);
  let conformity = $state<ConformityReport | null>(null);
  let stateSheet = $state<MashupStateSheet | null>(null);
  let exportPreflight = $state<WavPreflight | null>(null);
  let levels = $state<LaneLevel[]>([]);
  let levelsNote = $state<string | null>(null);
  let exporting = $state(false);
  let exportedPeakDb = $state<number | null>(null);
  let niveauxAvertissements = $state<string[]>([]);
  const vuDb = (db: number): number => Math.max(0, Math.min(100, ((db + 48) / 48) * 100));
  /**
   * ALC-448 : longueur EXPLICITE de la séquence. L'axe ne doit pas bouger quand un clip se déplace (c'était
   * le défaut ALC-443), mais une INSERTION l'allonge légitimement — d'où cette grandeur, que seule
   * « INSÉRER » fait croître, et qui ne rétrécit jamais toute seule.
   */
  let sequenceBars = $state(0);
  let cursors = $state<Record<string, number>>({});
  let dragId = $state<string | null>(null);
  /** Classe d'état de glissement : portée par la réactivité Svelte (une classe ajoutée par
   *  `classList` ne serait pas vue par le compilateur, et le sélecteur scoped serait mort). */
  let draggingId = $state<string | null>(null);
  let jsonOpen = $state(false);
  let copied = $state(false);
  let notice = $state<string | null>(null);
  let openError = $state<string | null>(null);
  let titleDraft = $state('');
  let seeded = $state(false);
  let copiedTimer: number | undefined;
  /** Pré-écoute : état à RENDRE tel quel à la fin (mutes du DJ + transport de la platine). */
  let previewTimer: number | undefined;
  let previewDeck: SampleClipDeck | null = null;
  let previewTouched: StemKey[] = [];
  let previewWasMode: TransportMode = 'stopped';
  let previewLabel = $state<string | null>(null);
  /** ALC-433 : geste en cours sur une phrase vocale (aperçu vivant, écriture au relâchement). */
  let segDrag = $state<{ deck: SampleClipDeck; id: string; rectWidth: number; deltaSeconds: number } | null>(null);
  /** ALC-433 : phrases détectées, lues à la MÊME source que le veto de phrase du moteur. */
  const segmentsA = $derived(mixerStore.vocalSegmentsA);
  const segmentsB = $derived(mixerStore.vocalSegmentsB);

  function deckState(deck: SampleClipDeck) {
    return deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
  }
  function segmentsFor(deck: SampleClipDeck): VocalSegment[] {
    return deck === 'A' ? segmentsA : segmentsB;
  }
  /** Durée d'une mesure de la platine (0 quand le tempo est inconnu : aucun aimant inventé). */
  function deckBarSeconds(deck: SampleClipDeck): number {
    const bpm = deck === 'A' ? meta.bpmA : meta.bpmB;
    return bpm > 0 ? (4 * 60) / bpm : 0;
  }
  /** Aimant du glissement de phrase : la mesure de la platine, multipliée par l'aimant du tiroir. */
  function segmentSnapSeconds(deck: SampleClipDeck): number {
    const bar = deckBarSeconds(deck);
    return bar > 0 ? bar * snap : 0;
  }
  function relativeStart(seg: VocalSegment, deck: SampleClipDeck): number {
    const duration = deckState(deck).durationSeconds || 0;
    const start = seg.startSeconds + (segDrag && segDrag.deck === deck && segDrag.id === seg.id ? segDrag.deltaSeconds : 0);
    return duration > 0 ? Math.max(0, Math.min(1, start / duration)) : 0;
  }
  function relativeWidth(seg: VocalSegment, deck: SampleClipDeck): number {
    const duration = deckState(deck).durationSeconds || 0;
    if (duration <= 0) return 0;
    return Math.max(0.8, Math.min(100, ((seg.endSeconds - seg.startSeconds) / duration) * 100));
  }

  /** Clic = mute / unmute de la phrase ; le moteur applique le veto par la même écriture de gains. */
  function toggleSegment(deck: SampleClipDeck, seg: VocalSegment): void {
    if (segClickGuard) {
      segClickGuard = false;
      return;
    }
    const muted = !seg.muted;
    if (!mixerStore.setVocalSegmentMuted(deck, seg.id, muted)) return;
    notice = `${seg.id} (${deck}) ${muted ? 'coupée' : 'rouverte'} — ${seg.startBar ? `M${seg.startBar} → M${seg.endBar}` : `${seg.startSeconds.toFixed(1)} s → ${seg.endSeconds.toFixed(1)} s`}.`;
  }

  function startSegDrag(e: PointerEvent, deck: SampleClipDeck, seg: VocalSegment): void {
    const host = (e.currentTarget as HTMLElement).parentElement;
    if (!host) return;
    segDragStartX = e.clientX;
    segDragRect.width = host.getBoundingClientRect().width;
    segDrag = { deck, id: seg.id, rectWidth: Math.max(1, segDragRect.width), deltaSeconds: 0 };
  }

  function moveSegDrag(e: PointerEvent, deck: SampleClipDeck, seg: VocalSegment): void {
    if (!segDrag || segDrag.deck !== deck || segDrag.id !== seg.id) return;
    const duration = deckState(deck).durationSeconds || 0;
    if (duration <= 0) return;
    const delta = ((e.clientX - segDragStartX) / (segDrag.rectWidth || 1)) * duration;
    const maxDelta = Math.max(0, duration - seg.endSeconds);
    segDrag.deltaSeconds = Math.max(-seg.startSeconds, Math.min(maxDelta, delta));
  }
  let segDragStartX = 0;
  const segDragRect = { width: 0 };
  /** Une fin de glissement consomme le clic qui suit (sinon un déplacement couperait aussi la phrase). */
  let segClickGuard = false;

  function endSegDrag(deck: SampleClipDeck, seg: VocalSegment): void {
    const drag = segDrag;
    segDrag = null;
    if (!drag || drag.deck !== deck || drag.id !== seg.id) return;
    segClickGuard = drag.deltaSeconds !== 0;
    if (!mixerStore.shiftVocalSegment(deck, drag.id, drag.deltaSeconds, segmentSnapSeconds(deck))) {
      notice = `${seg.id} : déplacement trop faible pour changer de mesure.`;
      return;
    }
    const next = mixerStore.vocalSegments(deck).find((s) => s.id === seg.id);
    notice = next
      ? `${next.id} déplacée en ${next.startBar ? `M${next.startBar}` : `${next.startSeconds.toFixed(2)} s`} (durée conservée : ${(next.endSeconds - next.startSeconds).toFixed(2)} s).`
      : `${seg.id} déplacée.`;
  }

  /** ALC-433 — AUTO-DÉCOUPER : redétecte les phrases des deux platines (le mute posé est reporté). */
  function autoCutSegments(): void {
    const counts = (['A', 'B'] as const).map((deck) => {
      const ready = deckState(deck).stemsStatus === 'ready';
      return ready ? mixerStore.deriveVocalSegments(deck) : 0;
    });
    const total = counts[0] + counts[1];
    notice = total
      ? `Auto-découpe : ${counts[0]} phrase(s) sur A, ${counts[1]} sur B — les mutes posés ont été reportés.`
      : 'Auto-découpe impossible : les stems vocaux ne sont pas séparés (STD / STUDIO).';
  }

  const meta = $derived({
    titleA: mixerStore.deckA.trackTitle || '',
    titleB: mixerStore.deckB.trackTitle || '',
    bpmA: mixerStore.effectiveBpmA || 0,
    bpmB: mixerStore.effectiveBpmB || 0,
  });

  /** Partition de référence : ses champs scellés (EQ, calage, rôles) traversent la compilation. */
  const baseScore = $derived<MashupArrangementScore | null>(mixerStore.activeArrangementScore);

  interface Lane {
    key: string;
    deck: SampleClipDeck;
    stem: StemKey;
    short: string;
    label: string;
    symbol: string;
    ready: boolean;
    clips: SampleClip[];
    /** ALC-458 : première voie de sa platine — c'est là que se pose l'en-tête de groupe. */
    firstOfDeck?: boolean;
    /** ALC-458 : piste INST du repli — elle ne porte aucun clip propre, elle PEINT les trois registres. */
    merged?: boolean;
    inst?: { stem: SampleClip['stem']; clip: SampleClip }[];
  }

  const lanes = $derived.by((): Lane[] =>
    (['A', 'B'] as const).flatMap((deck) => {
      const state = deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
      const ready = state.stemsStatus === 'ready';
      const rows: Lane[] = STEM_CONFIG.map((cfg) => ({
        key: `${deck}:${cfg.stem}`,
        deck,
        stem: cfg.stem,
        short: cfg.deckShort,
        label: cfg.label,
        symbol: cfg.symbol,
        ready,
        clips: clips
          .filter((c) => c.deck === deck && c.stem === cfg.stem)
          .slice()
          .sort((a, b) => a.targetStartBar - b.targetStartBar),
      }));
      /**
       * ALC-458 : PLATINE REPLIÉE — BATT + BASSE + AUTRE forment UNE piste INST. Le repli est une VUE :
       * aucun clip n'est fusionné, aucun geste n'est perdu (ils reviennent au dépliage). C'est ce qui
       * laisse VOIX + INST par platine et rend la hauteur aux formes d'onde.
       */
      const out: Lane[] = collapsedDecks[deck]
        ? [
            rows[0],
            {
              key: `${deck}:inst`,
              deck,
              stem: 'other',
              short: 'INST',
              label: 'Instrumental (BATT + BASSE + AUTRE)',
              symbol: 'layers',
              ready,
              // ALC-458 : `clips` porte les bandes du repli pour que le filtre ACTIFS le garde visible ;
              // le rendu de cette piste lit `inst` (les clips ne sont ni déplacés ni fusionnés).
              clips: instBands(clips, deck).map((b) => b.clip),
              merged: true,
              inst: instBands(clips, deck),
            },
          ]
        : rows;
      out[0] = { ...out[0], firstOfDeck: true };
      return out;
    })
  );

  /**
   * ALC-443 : longueur de la SÉQUENCE = celle des SOURCES, jamais celle des clips. Déduire l'axe de
   * l'étendue des clips faisait changer l'échelle à chaque déplacement (GLOBAL rééchelonne sur la longueur
   * totale) : pousser une voie vers la droite faisait GLISSER toutes les formes d'onde vers la gauche.
   * L'axe appartient aux morceaux ; les clips vivent dessus, et ne le débordent jamais (placement borné).
   */
  const totalBars = $derived.by(() => {
    let n = 8;
    // 1) L'étendue SOURCE des clips : elle ne bouge JAMAIS quand un clip se déplace (seule sa position de
    //    séquence change) — référence stable, disponible sans attendre un décodage ni un Player.
    for (const c of clips) n = Math.max(n, Math.ceil(c.sourceStartBar + c.durationBars));
    // 2) Et la durée des SOURCES quand elle est connue (fichier lu ou platine chargée) : elle couvre le
    //    cas d'une voie encore vide, sans jamais rétrécir l'axe.
    for (const deck of ['A', 'B'] as const) {
      const bpm = deck === 'A' ? meta.bpmA : meta.bpmB;
      const seconds = deckState(deck).durationSeconds || 0;
      if (seconds > 0 && bpm > 0) n = Math.max(n, Math.ceil(sampleClipBarsFromSeconds(seconds, bpm)));
    }
    // 3) Et l'allongement EXPLICITE (ALC-448) : seul « INSÉRER » le fait croître. Un déplacement, lui,
    //    ne change jamais l'axe — c'est ce qui rend la frise stable sous le geste.
    n = Math.max(n, sequenceBars);
    return Math.min(SAMPLE_CLIP_LIMITS.maxBar, n);
  });

  const clipCount = $derived(clips.length);
  // ALC-472 : le pied compte les REGISTRES qui ne s'entendent pas — la même vérité que les badges.
  /**
   * ALC-476 — UN SEUL VOCABULAIRE POUR LE MUTE, PARTOUT.
   *
   * Trois états, une seule vérité : la VOIE silencieuse côté moteur (`soundingMutes`) est le muet PLEIN
   * — badge, hachures et pied de page la comptent ; un clip muet dans le montage dont la VOIE SONNE
   * encore est « en attente d'application » et ne se compte jamais comme un silence. Avant : quatre
   * voies hachurées et « 1 muet(s) » au pied de page, dans la même image.
   */
  const mutedCount = $derived(lanes.filter((l) => mixerStore.soundingStemMute(l.deck, l.stem)).length);
  /** Clips muets au montage dont la voie sonne encore : la coupure n'est pas encore dans l'audio. */
  const pendingMutedClips = $derived(
    clips.filter((c) => c.muted && !mixerStore.soundingStemMute(c.deck, c.stem)).length,
  );

  const selected = $derived(clips.find((c) => c.id === selectedId) ?? null);

  /** Partition compilée : c'est ELLE que l'on copie et que l'on applique au Beatgrid. */
  /**
   * ALC-458 : TEMPO MAÎTRE DU MONTAGE — l'éditeur en est propriétaire jusqu'à APPLIQUER (c'est alors
   * le `masterBpm` de la partition écrite). `÷2` / `×2` agissent ICI, jamais en silence sur les
   * platines : le tempo des sources ne bouge pas, c'est la grille du montage qui change de division.
   */
  let masterBpmDraft = $state<number | null>(null);
  const masterBpm = $derived(masterBpmDraft ?? baseScore?.masterBpm ?? meta.bpmA ?? 120);
  const seqBpm = $derived(masterBpm > 0 ? masterBpm : 120);

  /**
   * ALC-474 — LA GRILLE ADOPTE LE TEMPO **MESURÉ** DE LA PLATINE QUI JOUE.
   *
   * Capture du 22 déc. 10h52 : la barre affichait « 82 » pendant que la règle, juste à côté, affichait
   * « 122 BPM · stems prêts », et le panneau de précision « 129,1 BPM ». Trois tempos pour une seule
   * musique — donc une grille 1,5× trop lente (RATIO 3:2, que l'appli déclarait elle-même IMPOSSIBLE)
   * que l'audio ne pouvait pas suivre : de là « pas de repère précis » et « pas de correspondance ».
   *
   * Le tempo mesuré EXISTAIT déjà à l'écran. Il ne manquait que de le brancher. Ici : quand aucune
   * partition n'est écrite et qu'aucun ÷2/×2 n'a été demandé, la grille prend la mesure de la platine de
   * référence et le DIT — au lieu d'attendre que l'utilisateur trouve la commande RECALER.
   */
  let tempoAdopte = $state(false);
  $effect(() => {
    if (tempoAdopte || masterBpmDraft !== null) return;
    if (deckState('A').stemsStatus !== 'ready') return; // aucune mesure disponible : on ne devine pas
    /**
     * ALC-475 — LA PARTITION APPLIQUÉE NE PROTÈGE PLUS UN TEMPO FAUX.
     *
     * ALC-474 s'arrêtait ici quand une partition était écrite (« une partition écrite fait foi »). C'est
     * ce garde-fou qui a laissé passer l'incident du 22 déc. 11h23 : la partition portait un `masterBpm`
     * de 82 — le tempo de la PLATINE B — pendant que la platine A joue 122,4 BPM et que la règle
     * l'affiche. Résultat : des mesures de 2,93 s pour une musique dont les mesures en font 1,96, un
     * décalage qui grandit à chaque mesure, et tous les repères posés à côté.
     *
     * Une partition ne peut pas avoir raison contre la mesure du fichier qu'elle fait jouer : si son
     * tempo s'écarte de ce qui sonne, c'est ELLE qui est fausse. Elle est donc corrigée, et l'écart est
     * dit à l'écran.
     */
    if (mixerStore.arrangementScorePlaying) return; // le DJ tient la barre
    const mesure = mixerStore.effectiveBpmA;
    if (!(mesure > 0)) return;
    tempoAdopte = true;
    const avant = Math.round(meta.bpmA ?? 0);
    if (Math.abs(mesure - avant) < 1) return; // la référence était juste : rien à dire
    masterBpmDraft = Math.round(mesure);
    const dOu = baseScore?.masterBpm ?? 0;
    if (dOu > 0 && Math.abs(dOu - mesure) > 1) {
      mixerStore.corrigerTempoPartition(Math.round(mesure));
      notice = `Partition CORRIGÉE : elle portait ${Math.round(dOu)} BPM (le tempo de l'autre platine), la platine A joue ${mesure.toFixed(1)} BPM. MESURES, durées de clip, repères et tête de lecture suivent maintenant ce que vous entendez.`;
    } else {
      notice = `Grille branchée sur la MESURE : la platine A joue ${mesure.toFixed(1)} BPM, l'ancienne référence disait ${avant}. Règle, durées de clip et tête de lecture suivent maintenant ce que vous entendez.`;
    }
  });

  const compiled = $derived(
    compileClipsToArrangementScore(clips, {
      title: titleDraft,
      masterBpm: masterBpm > 0 ? masterBpm : baseScore?.masterBpm ?? meta.bpmA,
      base: baseScore,
      // ALC-450 : les repères de SECTION entrent dans les libellés de `timeline` — ce sont eux qui
      // nourrissent la partition, donc le Rouleau et le Chef IA.
      sections,
    })
  );
  const compiledJson = $derived(serializeArrangementScore(compiled));

  // ── ALC-436 : PRÉCISION DE COUPE — zoom horizontal, règle graduée, lame de coupe, fondus ───────
  /** Mesure de référence de l'axe SÉQUENCE (celle de la partition compilée, sinon celle de A). */
  /** Mesure de référence de l'axe SÉQUENCE (celle de la partition compilée, sinon celle de A). */
  /** Divise (÷2) ou double (×2) le tempo maître, dans les bornes musicales 40 … 300 BPM. */
  function stretchTempo(factor: 2 | 0.5): void {
    const next = Math.round(seqBpm * factor);
    if (next < 40 || next > 300) {
      notice = `Tempo ${factor === 2 ? '×2' : '÷2'} refusé : ${next} BPM sort de la plage 40 … 300 BPM du moteur.`;
      return;
    }
    masterBpmDraft = next;
    notice = `Tempo maître ${factor === 2 ? 'doublé' : 'divisé'} : ${Math.round(seqBpm)} → ${next} BPM. La hauteur des platines ne change pas (Key Lock) — le tempo sera écrit avec la partition à APPLIQUER AU BEATGRID.`;
  }
  /** Largeur VISIBLE de la zone défilante : elle fixe les pixels par mesure (aucune largeur devinée). */
  /** Largeur de la colonne d’en-tête de piste — DOIT rester égale à `.ehcell` (feuille de style). */
  const LANE_HEAD_WIDTH = 268;
  let trackWidth = $state(0);
  let zoom = $state<SampleClipZoom>('global');
  /** GLOBAL montre toute la séquence ; une valeur numérique est une FENÊTRE de N mesures. */
  const zoomBars = $derived(zoom === 'global' ? Math.max(1, totalBars) : (zoom as number));
  // La largeur MESURÉE est celle de la zone défilante [en-tête | piste] : le pas de mesure se calcule
  // sur la PISTE seule, sinon le dernier repère et les derniers clips tombent hors du cadre.
  const pxPerBar = $derived(
    Math.max(3, ((trackWidth || 960 + LANE_HEAD_WIDTH) - LANE_HEAD_WIDTH) / zoomBars),
  );

  /**
   * Graduation de la règle : le ZOOM commande la finesse. Sous 22 px par mesure un repère numéroté par
   * mesure serait illisible (numérotation toutes les 4 mesures, ticks intermédiaires) ; au-delà de
   * 56 px la mesure se subdivise en quatre temps — c'est là que le quart de mesure devient lisible.
   */
  const rulerTicks = $derived.by(() => {
    const sub = pxPerBar >= 56 ? 0.25 : pxPerBar >= 22 ? 1 : 2;
    const every = pxPerBar >= 22 ? 4 : 8;
    const out: { bar: number; strong: boolean; label: string | null }[] = [];
    for (let b = 1; b <= totalBars + 1e-6 && out.length < 1200; b += sub) {
      const bar = Number(b.toFixed(3));
      const whole = Math.abs(bar - Math.round(bar)) < 1e-6;
      const strong = whole && (Math.round(bar) - 1) % every === 0;
      out.push({ bar, strong, label: strong ? `M${Math.round(bar)}` : null });
    }
    return out;
  });

  /**
   * Repères V1 / V2… sur la MÊME règle que les pistes : une phrase n'apparaît que si un clip de sa
   * platine fait entendre la mesure de source correspondante (`sequenceBarForSourceBar`). Sans clip
   * qui la joue, il n'y a rien à montrer — aucune position inventée.
   */
  const phraseMarkers = $derived.by(() => {
    const out: { id: string; deck: SampleClipDeck; bar: number }[] = [];
    for (const deck of ['A', 'B'] as const) {
      for (const seg of segmentsFor(deck)) {
        const srcBar = seg.startBar > 0 ? seg.startBar : seg.startSeconds / (deckBarSeconds(deck) || 2) + 1;
        const bar = sequenceBarForSourceBar(clips, deck, srcBar);
        if (bar !== null) out.push({ id: seg.id, deck, bar });
      }
    }
    return out.slice(0, 64);
  });

  /** Lame de coupe : la mesure sous le pointeur, à l'aimant courant (OFF compris). */
  let bladeBar = $state<number | null>(null);
  const bladePosition = $derived(bladeBar === null ? null : sampleClipPositionText(bladeBar, seqBpm));
  const bladeClip = $derived(
    bladeBar === null ? null : clips.find((c) => c.targetStartBar <= bladeBar! && bladeBar! < sampleClipEndBar(c)) ?? null
  );
  /** Cible de la coupe : le clip sous la lame, sinon le clip sélectionné (règle énoncée dans l'aide). */
  const bladeTarget = $derived(bladeClip ?? selected);
  const selectedRange = $derived(selected ? sampleClipRange(selected, seqBpm) : null);
  const selectedFadeIn = $derived(selected ? sampleClipFade(selected.fadeInMs) : 0);
  const selectedFadeOut = $derived(selected ? sampleClipFade(selected.fadeOutMs) : 0);

  /**
   * ALC-444 : TÊTE DE LECTURE de la séquence. Elle suit la partition jouée quand il y en a une
   * (`arrangementPlayheadBar` / `arrangementBarNow`, la même loi que le Rouleau) ; sans partition, le
   * chrono du mix donne la mesure à partir de la durée de mesure de la partition compilée. Arrêtée, elle
   * DISPARAÎT : une tête immobile au repos ferait croire à une lecture en cours.
   */
  const playheadBar = $derived.by<number | null>(() => {
    const bar = mixerStore.arrangementPlayheadBar ?? mixerStore.arrangementBarNow;
    /**
     * ALC-464 : `arrangementPlayheadBar` / `arrangementBarNow` ne sont PAS une tête mobile — le store
     * ne les écrit qu'au chargement d'une partition et à l'ARRÊT M1 : ce sont des POSITIONS DE REPRISE.
     * Les lire comme la position courante figeait l'affichage à M1 pendant toute la lecture (capture du
     * 21 déc. 21h20 : `M01.1` à `01:06` de lecture). En lecture, la position vient du CHRONO ; la
     * position de reprise ne sert qu'à l'arrêt sur pause.
     */
    const enLecture = mixerStore.mashupTransportState === 'playing';
    if (!enLecture && bar !== null && bar > 0) return bar;
    if (mixerStore.mashupTransportState === 'stopped') return null;
    /**
     * ALC-471 — LA MÊME HORLOGE QUE L'AUDIO (incident du 22 déc. 09h04 : l'audio jouait 122,4 BPM et
     * l'interface dessinait 82 ; ce qu'on entendait n'était pas ce qu'on voyait).
     *
     * Deux causes, corrigées ici :
     *  (1) la position venait de `globalMixElapsedSeconds`, un compteur `setInterval` d'UNE seconde —
     *      une horloge d'affichage qui n'a rien à voir avec le son, qui avance par sauts et que le
     *      navigateur peut étrangler ; elle est remplacée par la position du MOTEUR (temps fichier,
     *      facteur de vitesse compris) ;
     *  (2) la mesure se déduisait du tempo DÉCLARÉ (le montage, souvent une référence d'étiquette) au
     *      lieu du tempo qui SONNE (`effectiveBpmA`, mesure des drums incluse via le recalage ALC-471).
     *
     * Le tempo du montage reste le repli quand aucune platine ne donne de tempo effectif.
     */
    const bpmSonne = mixerStore.effectiveBpmA > 0
      ? mixerStore.effectiveBpmA
      : (mixerStore.activeArrangementScore?.masterBpm ?? seqBpm);
    const positionAudio = mixerStore.deckA.elapsedSeconds > 0
      ? mixerStore.deckA.elapsedSeconds
      : mixerStore.globalMixElapsedSeconds;
    return playheadBarFromElapsed(positionAudio, arrangementBarSeconds(bpmSonne));
  });

  /**
   * ALC-462 : SUIVI DE LA LECTURE — quand la tête sort de la fenêtre, la vue la rejoint (un quart de
   * fenêtre d'avance). Sans cela, on édite à l'aveugle dès la 33e mesure.
   */
  $effect(() => {
    const bar = playheadBar;
    if (bar === null || zoom === 'global') return;
    if (mixerStore.mashupTransportState !== 'playing') return;
    if (bar >= viewStart && bar <= viewStart + zoomBars - 1) return;
    viewStartBar = Math.max(1, Math.min(maxViewStart, Number((bar - zoomBars * 0.15).toFixed(3))));
  });

  /**
   * ALC-458 : FENÊTRE VISIBLE de l'axe. Le zoom choisit sa LARGEUR (`zoomBars`), le panoramique son
   * DÉBUT (`viewStartBar`) — borné pour que la fenêtre ne sorte jamais de la séquence. En zoom GLOBAL
   * la fenêtre couvre tout : le panoramique y est donc inerte par construction, sans test spécial.
   */
  const maxViewStart = $derived(Math.max(1, totalBars - zoomBars + 1));
  const viewStart = $derived(Math.min(maxViewStart, Math.max(1, viewStartBar)));

  function barToPx(bar: number): number {
    return (bar - viewStart) * pxPerBar;
  }

  function bladeFromEvent(e: MouseEvent, host: HTMLElement): number {
    const rect = host.getBoundingClientRect();
    const raw = (e.clientX - rect.left) / pxPerBar + viewStart;
    return snapSampleBarToGrid(Math.max(1, Math.min(totalBars, raw)), snap);
  }

  /** Coupe AU CURSEUR : le clip sous la lame, sinon le clip sélectionné (jamais un refus muet). */
  function cutAtBlade(): void {
    const target = bladeTarget;
    if (!target) {
      notice = 'Placez la lame sur un clip (ou sélectionnez-en un) pour couper.';
      return;
    }
    const wanted = bladeBar ?? cursorOf(sampleClipLane(target));
    const bar = snapSampleBarToGrid(Math.max(wanted, target.targetStartBar + SAMPLE_CLIP_LIMITS.minSegmentBars), snap);
    cutAt(target, bar);
  }

  /** ALC-436 : fusion avec le fragment CONTIGU de la même voie (refus expliqué, jamais silencieux). */
  function mergeSelected(): void {
    if (!selected) return;
    snapshot(`fusion de ${selected.label}`);
    const out = mergeSampleClipWithNext(clips, selected.id);
    if (!out.mergedId) {
      notice = out.reason || 'Fusion impossible.';
      return;
    }
    clips = out.clips;
    notice = 'Fragments fusionnés — durée totale conservée.';
  }

  /** ALC-436 : fondu d'entrée / de sortie du clip sélectionné, borné par la loi du modèle. */
  function setFade(field: 'fadeInMs' | 'fadeOutMs', value: number): void {
    if (!selected) return;
    const ms = sampleClipFade(value, 0);
    const next = normalizeSampleClip({ ...selected, [field]: ms });
    selected.fadeInMs = next.fadeInMs;
    selected.fadeOutMs = next.fadeOutMs;
    notice = ms > 0
      ? `Fondu ${field === 'fadeInMs' ? 'd’entrée' : 'de sortie'} : ${ms} ms (protection anti-clic).`
      : 'Coupe franche sur ce bord.';
  }

  /**
   * ALC-458 : PICS **et** RMS du registre sur la fenêtre SOURCE du clip. Les deux tracés viennent du
   * même fichier (un seul accès disque) ; `stemsTick` les redessine dès qu'une enveloppe arrive.
   * Aucun signal inventé : sans enveloppe, la fonction rend `null` et la vue montre son repli.
   */
  function clipWave(clip: SampleClip): { peaks: number[]; rms: number[] } | null {
    void stemsTick;
    const key = `${clip.deck}:${clip.stem}`;
    const fromFile = fileEnvelopes[`${clip.deck}:${clip.stem}`] ?? null;
    const player = mixerStore.getPlayer(clip.deck);
    const env = (fromFile ?? player?.getStemEnvelopes()?.[clip.stem]) as ArrayLike<number> | undefined | null;
    const rms = (fileRms[key] ?? null) as ArrayLike<number> | null;
    const bpm = clip.deck === 'A' ? meta.bpmA : meta.bpmB;
    const sourceSeconds = deckState(clip.deck).durationSeconds || 0;
    /**
     * ALC-460 : on découpe l'enveloppe du FICHIER à sa résolution réelle (8192 tranches) sur la fenêtre
     * SOURCE du clip, puis le Canvas la ré-échantillonne à la largeur en pixels. Ré-échantillonner
     * d'abord à 192 points, comme avant, plafonnait la finesse : une phrase de 4 mesures n'avait plus
     * que quelques marches visibles à l'écran.
     */
    const sourceBars = sourceBarsOf(sourceSeconds, bpm);
    const win = envelopeSlice(env ? env.length : 0, clip.sourceStartBar, clip.durationBars, sourceBars);
    let peaks: ArrayLike<number> = env && win.to > win.from ? sliceLike(env, win.from, win.to) : [];
    if (!peaks.length) {
      // Repli : la loi du modèle, quand la fenêtre n'est pas calculable (durée de source inconnue).
      peaks = sampleClipEnvelopeSamples(env, clip, { bpm, sourceSeconds, samples: 192 });
      if (!peaks.length) return null;
    }
    const winRms = envelopeSlice(rms ? rms.length : 0, clip.sourceStartBar, clip.durationBars, sourceBars);
    return {
      peaks: Array.from(peaks as ArrayLike<number>),
      rms: rms && winRms.to > winRms.from ? Array.from(sliceLike(rms, winRms.from, winRms.to)) : [],
    };
  }

  /**
   * ALC-460 : tranche d'enveloppe, quel que soit son type concret (le `Float32Array` du fichier ou le
   * tableau du moteur) — une seule conversion, au bon endroit.
   */
  function sliceLike(src: ArrayLike<number>, from: number, to: number): ArrayLike<number> {
    if (src instanceof Float32Array) return src.subarray(from, to);
    const out: number[] = [];
    for (let i = from; i < to; i++) out.push(Number(src[i]));
    return out;
  }

  /** ALC-458 : le paquet de tracés d'un clip, prêt pour le Canvas (deck inclus) — `null` = repli. */
  function waveOf(clip: SampleClip): WavePaint | null {
    const w = clipWave(clip);
    if (!w) return null;
    const rms = w.rms.length === w.peaks.length ? w.rms : w.peaks.map(() => 0);
    return { peaks: w.peaks, rms, deck: clip.deck, gain: waveGain, fit: waveFit };
  }

  /**
   * ALC-458 : LE MOTEUR DE TRACÉ — un Canvas 2D par clip, en `devicePixelRatio`, deux couches :
   * le CORPS RMS translucide (ce qu'on entend durer) et les PICS crête en traits fins (le transitoire :
   * kick, caisse claire, attaque de syllabe). C'est le seul tracé qui laisse voir une attaque.
   */
  type WavePaint = {
    peaks: number[];
    rms: number[];
    deck: SampleClipDeck;
    /** ALC-465 : facteur de zoom vertical (0,5 · 1 · 2 · 4). */
    gain: number;
    /** ALC-465 : ramener le maximum DU CLIP à la hauteur de la piste. */
    fit: boolean;
  };

  function paintWave(
    canvas: HTMLCanvasElement,
    params: WavePaint
  ): { update(next: WavePaint): void; destroy(): void } {
    let current = params;
    const draw = (): void => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!(w > 0 && h > 0)) return;
      const dpr = Math.min(3, Math.max(1, (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)));
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cols = Math.max(2, Math.min(2048, Math.round(w)));
      const { peaks, rms } = waveColumns(current.peaks, current.rms, cols);
      const mid = h / 2;
      // ALC-465 : l'échelle verticale. `fit` rapporte le maximum du clip à la piste, `gain` amplifie
      // au-delà — le tracé est borné à la piste, comme un zoom vertical de Playlist qui écrête.
      let maxPeak = 0;
      if (current.fit) for (let i = 0; i < peaks.length; i++) if (peaks[i] > maxPeak) maxPeak = peaks[i];
      const ref = current.fit ? Math.max(0.06, maxPeak) : 1;
      const gain = (Number.isFinite(current.gain) && current.gain > 0 ? current.gain : 1) / ref;
      const amp = (h / 2) * 0.94;
      const scale = (v: number): number => Math.min(1, Math.max(0, v * gain));
      const a = current.deck === 'A';
      // 1. CORPS RMS — une surface continue, translucide, qui laisse lire la densité du son.
      ctx.beginPath();
      ctx.moveTo(0, mid);
      for (let i = 0; i < cols; i++) ctx.lineTo(i, mid - scale(rms[i]) * amp);
      for (let i = cols - 1; i >= 0; i--) ctx.lineTo(i, mid + scale(rms[i]) * amp);
      ctx.closePath();
      ctx.fillStyle = a ? 'rgba(16,185,129,.42)' : 'rgba(59,130,246,.42)';
      ctx.fill();
      // 2. PICS crête — un trait vertical par colonne, symétrique : l'attaque reste ACÉRÉE au zoom.
      ctx.fillStyle = a ? 'rgba(52,211,153,.92)' : 'rgba(147,197,253,.92)';
      const bar = 1;
      for (let i = 0; i < cols; i++) {
        if (!(peaks[i] > 0)) continue;
        // ALC-465 : plancher de 1 px. Avant, tout pic sous ~0,35 px disparaissait : à 118 mesures dans
        // 900 px, les attaques les plus faibles s'effaçaient et la piste semblait vide par endroits.
        const v = Math.max(0.5, scale(peaks[i]) * amp);
        ctx.fillRect(i, mid - v, bar, Math.max(1, v * 2));
      }
      // 3. Ligne médiane — le silence a un axe, sinon une piste vide paraît cassée.
      ctx.fillStyle = a ? 'rgba(52,211,153,.22)' : 'rgba(147,197,253,.22)';
      ctx.fillRect(0, Math.round(mid), w, 1);
    };
    let frame = 0;
    const schedule = (): void => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(canvas);
    schedule();
    return {
      update(next) {
        current = next;
        schedule();
      },
      destroy() {
        ro.disconnect();
        if (frame) cancelAnimationFrame(frame);
      },
    };
  }

  /** Voie d'un clip (identité de piste) — sert au curseur quand la lame n'est pas posée. */
  function sampleClipLane(clip: SampleClip): string {
    return `${clip.deck}:${clip.stem}`;
  }

  function setZoom(v: unknown): void {
    zoom = sampleClipZoom(v);
  }
  function setBlade(v: number): void {
    bladeBar = Math.max(1, Math.min(totalBars, v));
  }

  onDestroy(() => {
    stopPreview();
    window.clearTimeout(copiedTimer);
    // ALC-458 : le clic ne doit pas survivre à l'éditeur (ni son contexte audio).
    metronome.dispose();
  });

  /**
   * ALC-458 : le métronome SUIT la pré-écoute. Il démarre avec elle, se recale sur la mesure quand le
   * tempo change, et s'arrête dès que le transport s'arrête — jamais un clic qui continue tout seul.
   */
  $effect(() => {
    if (!open || !clic) return;
    const playing = mixerStore.mashupTransportState === 'playing';
    const bar = arrangementBarSeconds(seqBpm);
    const pos = mixerStore.globalMixElapsedSeconds;
    if (!playing || !(bar > 0)) {
      metronome.stop();
      return;
    }
    if (!metronome.running) metronome.start(bar, pos);
    else metronome.sync(bar, pos);
  });

  /** Aimant choisi (1 / 4 / 8 mesures) — toute coupe et tout réordonnancement le respectent. */
  function setSnap(v: number): void {
    snap = sampleClipSnap(v);
  }

  /**
   * ALC-460 : FENÊTRE DE TRAVAIL À L'OUVERTURE. GLOBAL sur 132 mesures donne 15 px par mesure — on ne
   * peut ni viser un bord, ni lire un transitoire. On ouvre donc sur 32 mesures, posées sur le premier
   * contenu ; l'utilisateur reprend la main ensuite (une seule fois par ouverture).
   */
  let autoZoomed = false;
  function autoZoomOnce(): void {
    if (autoZoomed) return;
    autoZoomed = true;
    if (!clips.length || totalBars <= 40) return;
    zoom = 32;
    viewStartBar = Math.max(1, Math.min(totalBars - 31, Math.min(...clips.map((c) => c.targetStartBar)) - 1));
  }

  function seedClips(only?: readonly SampleClipDeck[]): SampleClip[] {
    const out: SampleClip[] = [];
    let n = 0;
    for (const deck of (only ?? (['A', 'B'] as const)).slice() as SampleClipDeck[]) {
      const state = deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
      if (state.stemsStatus !== 'ready') continue;
      const bpm = deck === 'A' ? meta.bpmA : meta.bpmB;
      const bars = sampleClipBarsFromSeconds(state.durationSeconds, bpm);
      for (const cfg of STEM_CONFIG) {
        n += 1;
        out.push(
          normalizeSampleClip({
            id: `seed-${deck}-${cfg.stem}`,
            deck,
            stem: cfg.stem,
            label: `${cfg.deckShort} ${deck}`,
            sourceStartBar: 1,
            durationBars: bars,
            targetStartBar: 1,
            muted: false,
            gain: 0,
          })
        );
      }
    }
    return out;
  }

  $effect(() => {
    if (!open) {
      seeded = false;
      autoZoomed = false;
      loadVersions();
      stopPreview();
      return;
    }
    if (seeded) return;
    seeded = true;
    copied = false;
    notice = null;
    openError = null;
    jsonOpen = false;
    selectedId = null;
    cursors = {};
    // La partition ACTIVE est la source de vérité : si elle existe, la séquence en est dérivée
    // (aucune seconde vérité) ; sinon on propose les sources réellement séparées des deux platines.
    const existing = mixerStore.activeArrangementScore;
    clips = existing ? sampleClipsFromArrangementScore(existing) : seedClips();
    initialClips = structuredClone($state.snapshot(clips));
    readDensity(); // ALC-461 : ESSENTIEL par défaut, COMPLET si l'utilisateur l'a choisi
    // ALC-460 : on n'ouvre plus en vue GLOBAL sur un morceau de 132 mesures (15 px par mesure : une
    // phrase de 2 mesures fait 30 px, impossible à viser à la souris).
    autoZoomOnce();
    titleDraft = existing?.title ?? `Séquence ${meta.titleA || 'A'} × ${meta.titleB || 'B'}`.trim();
    if (!clips.length) {
      notice =
        'Aucun stem séparé : lancez l’extraction (STD ou STUDIO) sur une platine, puis rouvrez cet éditeur.';
    }
    // ALC-433 : une platine dont les stems sont prêts mais dont les phrases n'ont jamais été détectées
    // (aucun passage par l'éditeur depuis l'extraction) les reçoit ici — la bande n'est jamais vide.
    for (const deck of ['A', 'B'] as const) {
      if (deckState(deck).stemsStatus === 'ready' && !mixerStore.vocalSegments(deck).length) {
        mixerStore.deriveVocalSegments(deck);
      }
    }
  });

  /**
   * ALC-441 : l'éditeur ne se fige plus sur l'état de l'ouverture. Ouvert PENDANT l'extraction (ou avant
   * que le cache des stems soit appliqué), il attendait des heures une platine qui devenait prête ensuite :
   * zéro clip, zéro forme d'onde, et le message parlait de « stem non séparé ». Dès qu'une platine passe à
   * `ready`, ses clips sont semés et ses tracés redessinés — sans rouvrir l'éditeur.
   */
  let seededSig = '';
  $effect(() => {
    const sig = `${deckState('A').stemsStatus}|${deckState('B').stemsStatus}`;
    if (!open) {
      seededSig = '';
      return;
    }
    if (sig === seededSig) return;
    seededSig = sig;
    const pretes = (['A', 'B'] as const).filter((id) => deckState(id).stemsStatus === 'ready');
    if (!pretes.length) return;
    const sans = pretes.filter((id) => !clips.some((c) => c.deck === id));
    if (sans.length) {
      clips = [...clips, ...seedClips(sans)];
      initialClips = structuredClone($state.snapshot(clips));
    readDensity(); // ALC-461 : ESSENTIEL par défaut, COMPLET si l'utilisateur l'a choisi
    // ALC-460 : on n'ouvre plus en vue GLOBAL sur un morceau de 132 mesures (15 px par mesure : une
    // phrase de 2 mesures fait 30 px, impossible à viser à la souris).
    autoZoomOnce();
      notice = `Stems prêts : platine ${sans.join(' et ')} posée sur ses voies — les formes d’onde se calculent (⌁ FORMES D’ONDE).`;
    }
    stemsTick += 1;
  });

  /**
   * ALC-441 : garantit qu'une platine est PRÊTE À LIRE avant un geste qui a besoin de son enveloppe.
   * Le coût est annoncé AVANT d'être payé (4 stems ≈ 250 Mo à lire et décoder).
   */
  async function ensurePrepared(deck: SampleClipDeck): Promise<boolean> {
    if (deckState(deck).stemsStatus !== 'ready') return false;
    if (mixerStore.getPlayer(deck)?.getStemEnvelopes()) return true;
    stemsPreparing = true;
    notice = `PRÉPARATION PLATINE ${deck} — lecture et décodage des 4 stems (plusieurs dizaines de secondes)…`;
    let ok = false;
    try {
      ok = await mixerStore.prepareStemsForEdit(deck);
    } catch {
      ok = false;
    }
    stemsPreparing = false;
    stemsTick += 1;
    phraseCounts = { ...phraseCounts, [deck]: mixerStore.vocalSegments(deck).length };
    if (!ok) {
      notice = `Formes d’onde indisponibles sur la platine ${deck} : relancez l’extraction des stems (STD / STUDIO) pour ce titre.`;
    }
    return ok;
  }

  /** ALC-441 : commande EXPLICITE — l'utilisateur décide quand payer le calcul des formes d'onde. */
  async function prepareWaveforms(): Promise<void> {
    let n = 0;
    for (const id of ['A', 'B'] as const) {
      if (deckState(id).stemsStatus !== 'ready') continue;
      if (await ensurePrepared(id)) n += 1;
    }
    notice = n
      ? `Formes d’onde prêtes pour ${n} platine${n > 1 ? 's' : ''} — les tracés sont redessinés.`
      : 'Aucune platine prête à dessiner : séparez d’abord les stems (STD / STUDIO).';
  }

  /** ALC-444 : marge d'accord d'une platine, en pourcent (au-delà, la voix change de nature). */
  const TEMPO_MATCH_MAX_PCT = 16;

  /** BPM effectif d'une platine (loi du moteur : base × (1 + pitch/100)). */
  function bpmOf(deck: SampleClipDeck): number {
    return deck === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB;
  }

  function pitchPctOf(deck: SampleClipDeck): number {
    return Number(deckState(deck).pitchPercent || 0);
  }

  function setPitch(deck: SampleClipDeck, pct: number): void {
    const v = Math.max(-TEMPO_MATCH_MAX_PCT, Math.min(TEMPO_MATCH_MAX_PCT, Number(pct) || 0));
    mixerStore.setDeckPitch(deck, Number(v.toFixed(2)));
    notice = `Platine ${deck} : ${pitchPctOf(deck) >= 0 ? '+' : ''}${pitchPctOf(deck).toFixed(2)} % → ${bpmOf(deck).toFixed(1)} BPM effectifs.`;
  }

  /** ALC-444 : accorder TOUTE une platine sur le tempo de l'autre, puis le dire. */
  function matchTempo(deck: SampleClipDeck): void {
    const other: SampleClipDeck = deck === 'A' ? 'B' : 'A';
    const base = Number(deckState(deck).baseBpm) || 0;
    const target = bpmOf(other);
    if (!(base > 0) || !(target > 0)) {
      notice = `Tempo inconnu : analysez d'abord les deux titres (Analyse MIR) pour accorder la platine ${deck}.`;
      return;
    }
    const raw = (target / base - 1) * 100;
    const pct = Math.max(-TEMPO_MATCH_MAX_PCT, Math.min(TEMPO_MATCH_MAX_PCT, raw));
    mixerStore.setDeckPitch(deck, Number(pct.toFixed(2)));
    notice =
      raw > TEMPO_MATCH_MAX_PCT || raw < -TEMPO_MATCH_MAX_PCT
        ? `Accord limité à ±${TEMPO_MATCH_MAX_PCT} % : la platine ${deck} passe de ${base.toFixed(1)} à ${computeEffectiveBpm(base, pct).toFixed(1)} BPM, il manque ${(Math.abs(raw) - TEMPO_MATCH_MAX_PCT).toFixed(1)} % pour rejoindre ${target.toFixed(1)} — changez de tempo de référence.`
        : `Platine ${deck} accordée sur ${other} : ${base.toFixed(1)} → ${computeEffectiveBpm(base, pct).toFixed(1)} BPM (${pct >= 0 ? '+' : ''}${pct.toFixed(2)} %).`;
  }

  function laneAnchor(lane: Lane): number {
    return lane.clips.length ? Math.max(1, Math.round(Math.min(...lane.clips.map((c) => c.targetStartBar)))) : 1;
  }


  function barFromEvent(e: MouseEvent, host: HTMLElement): number {
    const rect = host.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    // ALC-458 : la mesure se lit DANS LA FENÊTRE visible (panoramique compris), pas depuis M1.
    return Math.max(1, Math.min(totalBars, Math.floor(x / pxPerBar) + viewStart));
  }

  function cursorOf(key: string): number {
    return cursors[key] ?? 1;
  }

  function moveCursor(key: string, bar: number): void {
    // ALC-436 : le curseur accepte la SOUS-MESURE (aimant 1/4, 1/2 ou OFF). L'arrondir à la mesure
    // ferait perdre à l'affichage la précision que la coupe vient de gagner.
    cursors[key] = Math.max(1, Math.min(totalBars, Number(bar.toFixed(3))));
  }

  /**
   * Un clic sur une mesure : sélection (ou coupe, selon l'outil). La coupe se fait en coordonnées
   * de SOURCE — le clip ne connaît que sa mesure de source et sa durée — et la mesure visée est
   * d'abord ramenée sur la grille de l'aimant.
   */
  function hitLane(e: MouseEvent, lane: Lane, host: HTMLElement): void {
    const raw = barFromEvent(e, host);
    const bar = snapSampleBarToGrid(raw, snap);
    moveCursor(lane.key, bar);
    const under = lane.clips.find((c) => c.targetStartBar <= bar && bar < sampleClipEndBar(c));
    if (tool === 'selection' || !under) {
      selectedId = under?.id ?? null;
      notice = under ? null : 'Aucun clip sur cette mesure dans cette voie.';
      return;
    }
    cutAt(under, bar);
  }

  // ═══ ALC-448 : PLAGE DE TEMPS — la dessiner, lire ses bornes, agir dessus ═══
  const rangeSelected = $derived(!!selection && selection.toBar - selection.fromBar >= SAMPLE_CLIP_LIMITS.minSegmentBars);
  const rangeSpanBars = $derived(selection ? Math.round((selection.toBar - selection.fromBar) * 1000) / 1000 : 0);
  const rangeClockText = $derived.by(() => {
    if (!selection) return '';
    const bpm = mixerStore.activeArrangementScore?.masterBpm ?? meta.bpmA ?? 120;
    return formatMixClock((selection.toBar - selection.fromBar) * arrangementBarSeconds(bpm));
  });
  /** Bornes en MESURES et en m:ss.ms — les deux lectures dont on a besoin pour caler un montage. */
  const rangeText = $derived(
    selection ? `M${selection.fromBar} → M${selection.toBar} · ${rangeSpanBars} mesures · ${rangeClockText}` : 'aucune'
  );

  /** Un geste de plage commence : outil PLAGE, ou Maj enfoncée (le geste ne dépend pas du mode). */
  function startRange(e: PointerEvent, host: HTMLElement): boolean {
    if (!(tool === 'plage' || e.shiftKey)) return false;
    rangeAnchor = snapSampleBarToGrid(barFromEvent(e, host), snap);
    selection = null;
    rangeDragging = true;
    selectedId = null;
    return true;
  }

  function dragRange(e: PointerEvent, host: HTMLElement): boolean {
    if (!rangeDragging || rangeAnchor === null) return false;
    selection = normalizeSampleRange({ fromBar: rangeAnchor, toBar: snapSampleBarToGrid(barFromEvent(e, host), snap) });
    moveCursor(hoverLaneKey ?? '', snapSampleBarToGrid(barFromEvent(e, host), snap));
    return true;
  }

  function endRange(): void {
    if (!rangeDragging) return;
    rangeDragging = false;
    if (!selection) {
      notice = 'Plage trop courte : glissez au moins un quart de mesure. Un clic seul pose la lame sans sélectionner.';
      return;
    }
    rangeAnchor = null;
    notice = `Plage tracée : ${rangeText}.`;
  }

  function clearRange(): void {
    selection = null;
    rangeAnchor = null;
    rangeDragging = false;
    notice = 'Plage effacée.';
  }

  /** Ctrl+A : toute la séquence d'un coup — le point de départ du montage. */
  function selectWholeSequence(): void {
    selection = normalizeSampleRange({ fromBar: 1, toBar: totalBars });
    rangeAnchor = null;
    notice = selection ? `Toute la séquence sélectionnée : M1 → M${selection.toBar}.` : 'Séquence trop courte pour être sélectionnée.';
  }

  // ═══ ALC-449 : LE MONTAGE — alternance, série, raccords, garde des voix ═══
  /** « B RÉPOND À A » : chaque appel de la platine choisie reçoit, juste après lui, une réponse de l'autre. */
  function answerInRange(): void {
    const range = needRange();
    if (!range) return;
    const plan = planVocalAnswer(clips, range, { call: answerCall, response: answerResponse, stem: 'vocals' });
    if (plan.reason) {
      notice = plan.reason;
      return;
    }
    snapshot(`alternance ${answerCall} → ${answerResponse} sur M${range.fromBar} → M${range.toBar}`);
    clips = plan.clips;
    selectedId = null;
    notice = `Alternance écrite : ${plan.pairs} appel${plan.pairs > 1 ? 's' : ''} de ${answerCall} reçoit${plan.pairs > 1 ? 'vent' : ''} une réponse de ${answerResponse} — la séquence s’allonge de ${plan.addedBars} mesures.`;
  }

  /** « DUPLIQUER EN SÉRIE » : N copies de la plage, toutes les M mesures — le hook qui revient. */
  function seriesInRange(): void {
    const range = needRange();
    if (!range) return;
    const plan = planSeries(clips, range, { count: seriesCount, everyBars: seriesEvery });
    if (plan.reason) {
      notice = plan.reason;
      return;
    }
    snapshot(`série de ${plan.copies} copies de M${range.fromBar} → M${range.toBar}`);
    clips = plan.clips;
    if (plan.copies > 0) sequenceBars = Math.max(sequenceBars, Math.ceil(range.fromBar + plan.copies * seriesEvery + (range.toBar - range.fromBar)));
    selectedId = null;
    notice = `Série écrite : ${plan.copies} copie${plan.copies > 1 ? 's' : ''} de la plage, toutes les ${seriesEvery} mesures.`;
  }

  /** Le RACCORD : fondus croisés sur chaque jointure — de la plage, ou de la voie si aucune plage. */
  function raccordInRange(laneOnly: boolean): void {
    const range = rangeSelected ? selection : null;
    const lane = laneOnly ? hoverLane() : null;
    if (laneOnly && !lane) {
      notice = 'Survolez d’abord la voie à égaliser : M et S agissent sur la voie sous le pointeur.';
      return;
    }
    const plan = planCrossfade(clips, { ms: raccordMs, range: range ?? undefined, lane: lane ? { deck: lane.deck, stem: lane.stem } : undefined });
    if (!plan.joints) {
      notice = lane
        ? `Aucun raccord à égaliser sur ${lane.label} : il faut deux clips JOINTIFS (moins d’un quart de mesure d’écart).`
        : `Aucun raccord jointif${range ? ` dans la plage M${range.fromBar} → M${range.toBar}` : ''} : un raccord se prend entre deux clips qui se touchent.`;
      return;
    }
    snapshot(`raccords par fondus croisés (${plan.joints})`);
    clips = plan.clips;
    notice = `${plan.joints} raccord${plan.joints > 1 ? 's' : ''} par fondus croisés de ${raccordMs} ms — la sortie de l’un sur l’entrée de l’autre.`;
  }

  /** ALC-427 : CONTREPOINT DE SILENCES — retirer l'accompagnement juste avant une entrée de la voix B. */
  function negativeSpace(): void {
    const plan = planNegativeSpace(clips, { deck: 'B', bars: 2 });
    if (plan.reason) {
      notice = plan.reason;
      return;
    }
    snapshot(`contrepoint de silences (${plan.holes.length})`);
    clips = plan.clips;
    selectedId = null;
    const premier = plan.holes[0];
    notice = `Contrepoint de silences : ${plan.holes.length} entrée${plan.holes.length > 1 ? 's' : ''} de la voix B précédée${plan.holes.length > 1 ? 's' : ''} de 2 mesures sans socle — d’abord M${premier.fromBar} → M${premier.toBar}.`;
  }

  /**
   * La GARDE : « une seule voix principale à la fois ». Elle CONSTATE (elle n'écrit rien) — et elle cite
   * la plage ET les deux clips, pour qu'on sache quoi corriger.
   */
  function checkMainVoice(): void {
    conflicts = findVoiceConflicts(clips);
    if (!conflicts.length) {
      notice = 'Voix principales : aucune superposition — A et B ne chantent jamais ensemble.';
      return;
    }
    const detail = conflicts
      .slice(0, 3)
      .map((c) => `M${c.fromBar} → M${c.toBar} (${c.bars} mes.)`)
      .join(', ');
    notice = `Voix principales superposées : ${conflicts.length} passage${conflicts.length > 1 ? 's' : ''} — ${detail}${conflicts.length > 3 ? ', …' : ''}. C’est la règle « une seule voix principale à la fois » qui est en défaut.`;
  }

  // ═══ ALC-450 : ALIGNEMENT FIN — l'aimant étendu, les repères de section, et le calage d'entrée ═══
  /** Toutes les ancres disponibles : les bords des AUTRES clips, le curseur, et les repères de section. */
  function anchorsFor(excludeId: string): SampleAnchor[] {
    // ALC-468 : pour une VOIX, le bord du clip n'est pas le début de la voix. On retire les voix de la
    // loi générique des bords et on pose NOUS-MÊMES l'ancre « (voix) » sur la première syllabe audible —
    // l'aimant dit alors ce qu'il attrape (« A VOIX A (voix) · M5 » et non « (début) · M1 »).
    const estVoix = (c: SampleClip): boolean => c.stem === 'vocals';
    const bords = sampleClipAnchors(clips.filter((c) => !estVoix(c)), { excludeIds: [excludeId] });
    const voix: SampleAnchor[] = clips
      .filter((c) => estVoix(c) && c.id !== excludeId)
      .flatMap((c) => {
        const nom = c.label.trim() || c.id;
        return [
          { bar: audibleStartBarOf(c), label: `${c.deck} ${nom} (voix)`, kind: 'bord' as const },
          { bar: sampleClipEndBar(c), label: `${c.deck} ${nom} (fin)`, kind: 'bord' as const },
        ];
      });
    const curseur: SampleAnchor[] = bladeBar !== null ? [{ bar: bladeBar, label: 'curseur', kind: 'curseur' }] : [];
    const reperes: SampleAnchor[] = sections.map((s) => ({ bar: s.bar, label: `repère ${sectionLabelFor(s, sections)}`, kind: 'section' }));
    return [...bords, ...voix, ...curseur, ...reperes];
  }

  /** L'aimant étendu : une ancre NOMMÉE si elle est à portée, rien sinon (aucun aimant qui tire de loin). */
  function snapMagnet(bar: number, excludeId: string, maxBar: number): { bar: number; anchor: SampleAnchor | null } {
    const anchor = snapBarToAnchors(bar, anchorsFor(excludeId), SAMPLE_ANCHOR_TOLERANCE_BARS);
    return anchor ? { bar: Math.max(1, Math.min(maxBar, anchor.bar)), anchor } : { bar, anchor: null };
  }

  /**
   * ALC-456 — RÉINITIALISER : revenir, en UN clic, aux clips construits à l'ouverture de l'éditeur
   * (les 4 stems initiaux de chaque platine prête). L'action est EMPILÉE dans l'historique avant
   * d'écrire, donc un clic accidentel se défait par ANNULER comme n'importe quel autre geste.
   *
   * Ce qui revient : les clips d'origine — découpes, déplacements, mutes, gains, filtres et dosages
   * de l'éditeur sont effacés avec eux (ce sont des champs du clip, restaurés par la copie du modèle).
   * Ce qui est remis à zéro en plus : la sélection, la plage, les repères de calage et le curseur,
   * ramené au début de la séquence. La partition ACTIVE n'est pas touchée : elle ne change qu'avec
   * « APPLIQUER AU BEATGRID », et un montage remis à zéro n'est pas encore une partition écrite.
   */
  function resetToInitialStems(): void {
    const base = initialClips;
    if (!base || !base.length) {
      notice = 'Rien à réinitialiser : cet éditeur n’a pas trouvé de stems séparés à l’ouverture.';
      return;
    }
    snapshot(`réinitialisation aux ${base.length} clips d’origine`);
    clips = structuredClone($state.snapshot(base));
    selectedId = null;
    selection = null;
    cursors = {};
    bladeBar = 1;
    laneFilter = 'tous';
    notice = 'Montage réinitialisé aux 4 stems initiaux (annulable avec ANNULER).';
  }

  /**
   * ALC-455 — REPÈRES DE CALAGE VOCAL.
   * Un repère appartient à UNE voie et vit à une MESURE (jamais en secondes : les clips raisonnent en
   * mesures et une seconde formule de temps désynchroniserait le geste du rendu). Posés au curseur sur
   * la Voix A, ils servent deux gestes : caler le DÉBUT de la Voix B sur le repère DÉBUT, ou la CADRER
   * dans la fenêtre [DÉBUT, FIN] en annonçant si elle y tient. Les déplacements passent par `shiftLane`
   * et par `snapshot` : ils sont défaits par ANNULER comme n'importe quel autre geste de montage.
   */
  /**
   * ALC-468 : le repérage MANUEL de calage (poser un repère DÉBUT à la main, puis « ALIGNER B SUR
   * A-DÉBUT ») a été RETIRÉ. Il faisait le même travail que « CALER SUR LA VOIX A » en demandant un
   * geste de plus, et les deux commandes se contredisaient dès que le repère n'était pas posé. Un seul
   * geste demeure : il lit le début AUDIBLE de la voix, plus personne n'a à le désigner à la main.
   */

  /** ALC-456 : les voies réellement affichées (filtre TOUS / ACTIFS) — les lois, elles, voient tout. */
  const visibleLanes = $derived(laneFilter === 'actifs' ? lanes.filter((l) => l.clips.length > 0) : lanes);

  /** Mesure du curseur : la même source que les repères de section (lame, sinon curseur de la 1ʳᵉ voie). */
  function cursorBarNow(): number {
    return Math.round(bladeBar ?? cursorOf(lanes[0]?.key ?? ''));
  }

  /** Déplace une voie par la primitive d'édition existante (aimant, bornes, annulation rangée). */


  /** Poser / retirer un repère de section au CURSEUR — c'est lui qui nommera le repère de la partition. */
  function placeSection(): void {
    const bar = Math.round(bladeBar ?? cursorOf(lanes[0]?.key ?? ''));
    if (!(bar >= 1)) {
      notice = 'Posez d’abord le curseur sur la règle : un repère de section se pose à une mesure précise.';
      return;
    }
    snapshot(`repère ${SAMPLE_SECTION_LABELS[sectionKind]} en M${bar}`);
    sections = [...sections.filter((s) => s.bar !== bar), { bar, kind: sectionKind }].sort((a, b) => a.bar - b.bar);
    notice = `Repère « ${sectionLabelFor({ bar, kind: sectionKind }, sections)} » posé en M${bar} — il entrera dans les libellés de la partition.`;
  }

  function removeSection(): void {
    const bar = Math.round(bladeBar ?? cursorOf(lanes[0]?.key ?? ''));
    const cible = sections.find((s) => s.bar === bar);
    if (!cible) {
      notice = `Aucun repère en M${bar} : ${sectionText}.`;
      return;
    }
    snapshot(`retrait du repère M${bar}`);
    sections = sections.filter((s) => s.bar !== bar);
    notice = `Repère « ${sectionLabelFor(cible, sections)} » retiré de M${bar}.`;
  }

  /** « POSER LA PREMIÈRE SYLLABE SUR LA MESURE » : le geste que la loi d'entrée attendait. */
  function alignFirstSyllable(): void {
    const clip = selected;
    if (!clip) {
      notice = 'Sélectionnez d’abord un clip vocal (outil FLÈCHE, un clic sur le clip), puis « POSER LA PREMIÈRE SYLLABE ».';
      return;
    }
    const plan = planEntryAlignment(clip, segmentsFor(clip.deck), { snapBars: snap });
    if ('reason' in plan) {
      notice = plan.reason;
      return;
    }
    if (plan.deltaBars === 0) {
      notice = `« ${clip.label || clip.id} » : la première syllabe tombe déjà sur M${plan.syllableBar} — rien à corriger.`;
      return;
    }
    snapshot(`calage de la première syllabe de ${clip.label || clip.id}`);
    clips = clips.map((c) => (c.id === clip.id ? plan.clip : c));
    notice = `Première syllabe posée sur M${plan.syllableBar} : le clip ${plan.deltaBars < 0 ? 'recule' : 'avance'} de ${Math.abs(plan.deltaBars)} mesure${Math.abs(plan.deltaBars) > 1 ? 's' : ''}.`;
  }

  /** Le tableau d'alignement — les données existent dans le store, on les donne à lire d'un seul regard. */
  const alignRows = $derived.by(() =>
    (['A', 'B'] as const).map((deck) => {
      const st = deckState(deck);
      const baseBpm = deck === 'A' ? meta.bpmA : meta.bpmB;
      const pct = Number.isFinite(st.pitchPercent) ? st.pitchPercent : 0;
      const eff = computeEffectiveBpm(baseBpm, pct);
      const firstBeat = firstBeatSecOf(st);
      return {
        deck,
        baseBpm: baseBpm > 0 ? baseBpm.toFixed(1) : '—',
        effBpm: baseBpm > 0 ? eff.toFixed(1) : '—',
        speed: baseBpm > 0 ? `${eff / baseBpm >= 1 ? '+' : ''}${(100 * (eff / baseBpm) - 100).toFixed(2)} %` : '—',
        camelot: st.camelotKey || '—',
        firstBeat: Number.isFinite(firstBeat) && firstBeat > 0 ? formatMixClock(firstBeat) : '—',
        gridOffset: Number.isFinite(st.gridOffsetMs) ? `${Math.round(st.gridOffsetMs)} ms` : '—',
      };
    })
  );
  const bpmEcartText = $derived.by(() => {
    const [a, b] = alignRows;
    if (a.effBpm === '—' || b.effBpm === '—') return 'écart inconnu (tempo manquant)';
    const d = effectiveBpmDelta(Number(a.effBpm), Number(b.effBpm));
    return `${d >= 0 ? '+' : ''}${d.toFixed(2)} %`;
  });
  const camelotRelationText = $derived.by(() => {
    const [a, b] = alignRows;
    const d = camelotRingDistance(a.camelot === '—' ? null : a.camelot, b.camelot === '—' ? null : b.camelot);
    if (d === null) return 'relation inconnue (clé manquante)';
    const dit =
      d === 0 ? 'même tonalité' : d === 1 ? 'voisines au cercle (Δ1)' : d === 2 ? 'relatives (Δ2)' : d === 7 ? 'opposées (Δ7)' : `Δ${d} au cercle`;
    return `A ${a.camelot} ↔ B ${b.camelot} — ${dit}`;
  });

  // ═══ ALC-451 : DOSER (5.3), VALIDER (5.4), LIVRER (6.2, 6.3, 6.1) ═══
  /** Les niveaux MESURÉS de chaque voie : le RMS du moteur sur la source entière de la platine. */
  function measureLevels(): LaneLevel[] {
    const out: LaneLevel[] = [];
    const manquants: string[] = [];
    for (const deck of ['A', 'B'] as const) {
      const secondes = deckState(deck).durationSeconds || 0;
      for (const stem of SAMPLE_CLIP_STEM_ORDER) {
        const rms = mixerStore.stemRmsForEdit(deck, stem, 0, secondes);
        if (rms === null || !Number.isFinite(rms)) manquants.push(`${deck} ${stem}`);
        else out.push({ deck, stem, rmsDb: rms });
      }
    }
    levelsNote = manquants.length ? `voies sans mesure : ${manquants.join(', ')} — lancez FORMES D’ONDE` : null;
    levels = out;
    return out;
  }

  /** « ÉGALISER LES NIVEAUX » : la loi déduit le dosage des RMS mesurés — rien n'est deviné. */
  function equalizeLevels(): void {
    const mesures = measureLevels();
    const plan = planLevelMatch(clips, mesures);
    if (plan.reason) {
      notice = plan.reason;
      return;
    }
    if (!plan.offsets.length) {
      notice = `Niveaux déjà alignés sur ${plan.targetDb} dBFS : aucune voie à bouger.`;
      return;
    }
    snapshot('égalisation des niveaux');
    clips = plan.clips;
    const bougees = plan.offsets.length;
    notice = `Niveaux égalisés sur ${plan.targetDb} dBFS (médiane des voies mesurées) : ${bougees} clip${bougees > 1 ? 's' : ''} dosé${bougees > 1 ? 's' : ''}.`;
    const saturations = findHeadroomOverruns(clips, mesures);
    if (saturations.length) {
      notice += ` Attention : ${saturations.length} passage${saturations.length > 1 ? 's' : ''} où la somme des voix dépasse le plafond (M${saturations[0].fromBar} → M${saturations[0].toBar}, +${saturations[0].overDb} dB).`;
    }
  }

  /** « VALIDER LE MONTAGE » : les lois du mashup exécutées sur la partition COMPILÉE. */
  function validateMontage(): void {
    conformity = validateArrangementScore(compiled);
    if (conformity.ok) {
      notice = `Montage CONFORME : ${conformity.checks.length} lois vérifiées, aucune faute${conformity.findings.length ? ` (${conformity.findings.length} avertissement${conformity.findings.length > 1 ? 's' : ''})` : ''}.`;
      return;
    }
    const premier = conformity.findings[0];
    notice = `Montage NON CONFORME : ${conformity.findings.length} constatation${conformity.findings.length > 1 ? 's' : ''} — d’abord « ${premier.rule} » à M${premier.bar} : ${premier.fix}.`;
  }

  /** La FICHE D'ÉTAT : le tableau de bord qui répond à « est-il prêt ? ». */
  function computeSheet(): void {
    stateSheet = mashupStateSheet(clips, compiled, {
      masterBpm: masterBpm > 0 ? masterBpm : baseScore?.masterBpm ?? meta.bpmA,
      effBpmA: Number(alignRows[0].effBpm === '—' ? NaN : alignRows[0].effBpm),
      effBpmB: Number(alignRows[1].effBpm === '—' ? NaN : alignRows[1].effBpm),
      keyRelation: camelotRelationText,
    });
    notice = stateSheet.conformity.ok
      ? `Fiche d’état : ${stateSheet.bars} mesures, ${stateSheet.coveragePct} % de couverture, ${stateSheet.callsAnswers} appel-réponse${stateSheet.callsAnswers > 1 ? 's' : ''} — conforme.`
      : `Fiche d’état : ${stateSheet.bars} mesures, ${stateSheet.coveragePct} % de couverture — ${stateSheet.conformity.failures} manquement${stateSheet.conformity.failures > 1 ? 's' : ''} à corriger (VALIDER LE MONTAGE pour le détail).`;
  }

  // ── Les VERSIONS du montage : l'édition en cours ne doit jamais pouvoir être perdue.
  function loadVersions(): void {
    try {
      const brut = localStorage.getItem(MONTAGE_VERSIONS_KEY);
      const lues = brut ? (JSON.parse(brut) as MontageVersion[]) : [];
      versions = Array.isArray(lues) ? lues.filter((v) => v && Array.isArray(v.clips)) : [];
    } catch {
      versions = [];
    }
  }

  function persistVersions(next: MontageVersion[]): void {
    versions = next;
    try {
      localStorage.setItem(MONTAGE_VERSIONS_KEY, JSON.stringify(next));
    } catch {
      notice = 'Versions gardées en mémoire pour cette session : le stockage local est indisponible.';
    }
  }

  function sequenceBarsFromClips(): void {
    let n = 0;
    for (const c of clips) n = Math.max(n, Math.ceil(sampleClipEndBar(c)));
    sequenceBars = Math.max(sequenceBars, n);
  }

  function saveVersion(): void {
    const v: MontageVersion = {
      id: `v${Date.now()}`,
      savedAt: new Date().toISOString(),
      title: titleDraft || compiled.title,
      clips: clips.map((c) => normalizeSampleClip(c)),
      sections: sections.map((s) => ({ ...s })),
    };
    persistVersions(pushMontageVersion(versions, v, MONTAGE_VERSIONS_MAX));
    notice = `Montage enregistré (${montageVersionSummary(v)}) — ${versions.length} version${versions.length > 1 ? 's' : ''} conservée${versions.length > 1 ? 's' : ''} sur ${MONTAGE_VERSIONS_MAX}.`;
  }

  function loadVersion(version: MontageVersion): void {
    snapshot(`chargement de la version ${montageVersionSummary(version)}`);
    clips = version.clips.map((c) => normalizeSampleClip(c));
    sections = version.sections.map((s) => ({ ...s }));
    titleDraft = version.title;
    selectedId = null;
    sequenceBarsFromClips();
    notice = `Version chargée : ${montageVersionSummary(version)} (enregistrée le ${version.savedAt.slice(0, 16).replace('T', ' ')}). L’état précédent reste annulable.`;
  }

  /** Le PRÉ-VOL d'export : on annonce durée, crête et nom — ou on refuse en expliquant. */
  function preflightExport(): WavPreflight {
    const mesures = levels.length ? levels : measureLevels();
    const verdict = wavPreflight(clips, mesures, {
      filename: mashupWavFilename(new Date()),
      masterBpm: masterBpm > 0 ? masterBpm : baseScore?.masterBpm ?? meta.bpmA,
      stemsReady: { A: deckState('A').stemsStatus === 'ready', B: deckState('B').stemsStatus === 'ready' },
    });
    exportPreflight = verdict;
    return verdict;
  }

  /**
   * ALC-452 — EXPORTER LE MASHUP (WAV). Le fichier est rendu HORS-LIGNE à partir de la PARTITION : registres
   * actifs par repère, dosages, filtres et tempo. Ce qui n'est PAS rejoué — les traitements d'écoute du
   * moteur (réverbération de colle, Vocal Pocket, ducking d'écoute) — est dit avant d'écrire.
   */
  async function exportMashup(): Promise<void> {
    if (exporting) return;
    const verdict = preflightExport();
    if (!verdict.ok) {
      notice = verdict.reason ?? 'Export impossible.';
      return;
    }
    exporting = true;
    try {
      // Les platines doivent porter leurs stems décodés : sans eux il n'y a rien à rendre, et un fichier
      // partiel ne serait pas le montage.
      await mixerStore.prepareStemsForEdit('A');
      await mixerStore.prepareStemsForEdit('B');
      const pcm: OfflinePcm = {};
      const dispoA: SampleClip['stem'][] = [];
      const dispoB: SampleClip['stem'][] = [];
      for (const deck of ['A', 'B'] as const) {
        const cibles: SampleClip['stem'][] = deck === 'A' ? dispoA : dispoB;
        for (const stem of SAMPLE_CLIP_STEM_ORDER) {
          const buffer = mixerStore.deckStemBuffer(deck, stem);
          if (!buffer) continue;
          const parDeck = pcm[deck] ?? (pcm[deck] = {});
          parDeck[stem] = buffer;
          cibles.push(stem);
        }
      }
      const available: Partial<Record<SampleClipDeck, SampleClip['stem'][]>> = { A: dispoA, B: dispoB };
      const masterBpm = baseScore?.masterBpm ?? meta.bpmA;
      const plan = planOfflineRender(compiled, {
        masterBpm,
        decks: {
          A: { anchorSec: firstBeatSecOf(deckState('A')) || 0, bpm: Number(alignRows[0].effBpm === '—' ? 0 : alignRows[0].effBpm) },
          B: { anchorSec: firstBeatSecOf(deckState('B')) || 0, bpm: Number(alignRows[1].effBpm === '—' ? 0 : alignRows[1].effBpm) },
        },
        available,
      });
      if (plan.missing.length) {
        notice = `Export refusé : ${plan.missing.join(', ')} indisponible(s) pour le rendu. Lancez FORMES D’ONDE (les stems doivent être décodés) — un export partiel ne serait pas le montage.`;
        return;
      }
      // Une limite de la partition se dit AVANT d'écrire, jamais après.
      if (plan.warnings.length) niveauxAvertissements = plan.warnings;
      else niveauxAvertissements = [];
      if (!plan.entries.length) {
        notice = 'Export refusé : la partition ne porte aucun registre audible. Vérifiez qu’aucun clip n’est muet.';
        return;
      }
      const buffer = await renderOfflinePlan(plan, pcm);
      exportedPeakDb = peakDbOfBuffer(buffer);
      const blob = wavBlobFromBuffer(buffer);
      const url = URL.createObjectURL(blob);
      const lien = document.createElement('a');
      lien.href = url;
      lien.download = verdict.filename;
      document.body.appendChild(lien);
      lien.click();
      lien.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      const avert = plan.warnings.length ? ` ⚠ ${plan.warnings.join(' ')}` : '';
      notice = `${verdict.filename} écrit : ${verdict.bars} mesures, ${formatMixClock(verdict.durationSeconds)}, crête MESURÉE ${exportedPeakDb} dBFS. Le rendu suit la partition (registres, dosages, filtres, tempo) — les traitements d’écoute du moteur (réverbération de colle, Vocal Pocket, ducking d’écoute) ne sont pas rejoués.${avert}`;
    } catch (err) {
      notice = `Export interrompu : ${err instanceof Error ? err.message : String(err)}. Aucun fichier n’a été écrit.`;
    } finally {
      exporting = false;
    }
  }

  /** Sans plage, un refus PORTE LE MODE D'EMPLOI (une cible muette serait un défaut d'ergonomie). */
  function needRange(): SampleRange | null {
    if (!rangeSelected || !selection) {
      notice = 'Tracez d’abord une plage : choisissez l’outil PLAGE (ou Maj+glisser sur une piste), puis glissez sur la règle.';
      return null;
    }
    return selection;
  }

  function runRange(operation: SampleRangeOperation, label: string): void {
    const range = needRange();
    if (!range) return;
    const avant = clips.length;
    snapshot(label);
    clips = applyRangeOperation(clips, range, operation);
    selectedId = null;
    const delta = clips.length - avant;
    noticesForRange(label, range, delta);
  }

  function noticesForRange(label: string, range: SampleRange, delta: number): void {
    if (delta === 0 && label.startsWith('suppression')) {
      notice = `Rien à retirer : aucune matière entre M${range.fromBar} et M${range.toBar}.`;
      return;
    }
    const suite = delta ? ` (${delta > 0 ? '+' : ''}${delta} morceau${Math.abs(delta) > 1 ? 'x' : ''})` : '';
    notice = `${label} sur M${range.fromBar} → M${range.toBar}${suite}.`;
  }

  /** COPIER : les morceaux de la plage, identifiants neufs, ramenés à zéro — prêts à être collés ailleurs. */
  function copySelection(): void {
    const range = needRange();
    if (!range) return;
    const presse = copySampleRange(clips, range);
    if (!presse.length) {
      notice = `Rien à copier : aucune matière entre M${range.fromBar} et M${range.toBar}.`;
      return;
    }
    clipboard = presse;
    notice = `Copié : ${presse.length} morceau${presse.length > 1 ? 'x' : ''}, ${sampleClipsSpan(presse)} mesures — Ctrl+V pour coller.`;
  }

  /** COUPER : copier, puis retirer la matière — le presse-papier garde ce qu'on vient d'enlever. */
  function cutSelection(): void {
    const range = needRange();
    if (!range) return;
    const presse = copySampleRange(clips, range);
    if (!presse.length) {
      notice = `Rien à couper : aucune matière entre M${range.fromBar} et M${range.toBar}.`;
      return;
    }
    clipboard = presse;
    runRange({ kind: 'remove' }, 'coupe');
  }

  /** Où COLLER : la borne d'entrée de la plage si elle existe, sinon le curseur, sinon M1. */
  function pasteTargetBar(): number {
    const at = selection?.fromBar ?? bladeBar ?? 1;
    return snap > 0 ? snapSampleBarToGrid(at, snap) : Math.max(1, Math.round(at * 1000) / 1000);
  }

  function pasteSelection(): void {
    if (!clipboard.length) {
      notice = 'Presse-papier vide : copiez d’abord une plage (Ctrl+C) ou un passage à la souris.';
      return;
    }
    const at = pasteTargetBar();
    const span = sampleClipsSpan(clipboard);
    snapshot(pasteMode === 'insert' ? `insertion à M${at}` : `collage à M${at}`);
    clips = pasteSampleClips(clips, clipboard, at, pasteMode);
    if (pasteMode === 'insert') sequenceBars = Math.max(sequenceBars, Math.ceil(at + span));
    selectedId = null;
    notice = `${pasteMode === 'insert' ? 'Inséré' : 'Collé (écrasé)'} à M${at} : ${clipboard.length} morceau${clipboard.length > 1 ? 'x' : ''} sur ${span} mesures.`;
  }

  /** Ctrl+D : dupliquer la plage JUSTE APRÈS elle-même, en insérant — le geste qui répète un hook. */
  function duplicateSelection(): void {
    // ALC-458 : sans plage, `Ctrl + D` BOUCLE le clip sélectionné (dupliquer une tranche sur la grille)
    // au lieu de refuser — c'est le geste attendu d'une playlist.
    if (!selection && selected) {
      loopClipOnce(selected);
      return;
    }
    const range = needRange();
    if (!range) return;
    const presse = copySampleRange(clips, range);
    if (!presse.length) {
      notice = `Rien à dupliquer entre M${range.fromBar} et M${range.toBar}.`;
      return;
    }
    const span = sampleClipsSpan(presse);
    const at = range.toBar;
    snapshot(`duplication de la plage à M${at}`);
    clips = pasteSampleClips(clips, presse, at, 'insert');
    sequenceBars = Math.max(sequenceBars, Math.ceil(at + span));
    selection = normalizeSampleRange({ fromBar: at, toBar: at + span });
    notice = `Plage dupliquée à M${at} (insertion) : ${presse.length} morceau${presse.length > 1 ? 'x' : ''} sur ${span} mesures.`;
  }

  /** M / S sur la voie SOUS LE POINTEUR — le geste demandé par la feuille de route. */
  function hoverLane(): Lane | null {
    return hoverLaneKey ? lanes.find((l) => l.key === hoverLaneKey) ?? null : null;
  }

  function cutAt(clip: SampleClip, targetBar: number): void {
    snapshot(`coupe de ${clip.label}`);
    const parts = applyCut(clip, targetBar, clip.label);
    if (parts.length < 2) {
      notice = `Coupe refusée : elle laisserait un fragment sous ${SAMPLE_CLIP_LIMITS.minSegmentBars} mesure.`;
      return;
    }
    clips = clips.flatMap((c) => (c.id === clip.id ? parts : [c]));
    selectedId = parts[1].id;
    notice = `Clip « ${clip.label} » coupé à M${targetBar} — ${parts[0].durationBars} + ${parts[1].durationBars} mesures, fondus anti-clic de ${ANTI_CLICK_MS} ms.`;
  }

  function cutSelectedAtCursor(): void {
    const clip = selected;
    if (!clip) {
      notice = 'Sélectionnez d’abord un clip (ou cliquez une mesure dans une voie).';
      return;
    }
    const lane = lanes.find((l) => l.key === `${clip.deck}:${clip.stem}`);
    const bar = snapSampleBarToGrid(Math.max(cursorOf(lane?.key ?? ''), clip.targetStartBar + SAMPLE_CLIP_LIMITS.minSegmentBars), snap);
    cutAt(clip, bar);
  }

  function selectClip(clip: SampleClip): void {
    selectedId = clip.id;
    precisionOpen = true; // ALC-458 : la précision se demande en CHOISISSANT un clip
    notice = null;
  }

  // ── ALC-459 : PANNEAUX FLOTTANTS (assistants, menu d'un clip) ────────────────────────────────
  /**
   * Place le panneau des assistants sous son bouton, en coordonnées VUE (`position: fixed`) : c'est la
   * seule façon d'échapper à l'`overflow: hidden` de `.etools`. Borné aux quatre bords de la fenêtre.
   */
  function placeAssistants(): void {
    const el = aiSummary;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Le panneau s'ouvre VERS LA DROITE du bouton, quitte à se rétrécir ; s'il n'y a plus de place à
    // droite, il se cale sur le bord droit de la fenêtre. Jamais de panneau hors cadre.
    const room = window.innerWidth - r.left - 8;
    const width = Math.max(360, Math.min(1000, room > 360 ? room : window.innerWidth - 16));
    const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 140));
    aiPos = { top, left, width, maxHeight: Math.max(160, window.innerHeight - top - 12) };
  }

  /**
   * Fermeture commune des panneaux : `Échap` et clic extérieur, en phase de CAPTURE — sans cela la
   * touche Échap fermerait l'éditeur entier avant d'avoir refermé le menu qu'on venait d'ouvrir.
   */
  $effect(() => {
    if (!aiOpen && !clipMenu) return;
    if (aiOpen) placeAssistants();
    const onDown = (ev: PointerEvent): void => {
      const t = ev.target as Node | null;
      if (!t) return;
      if (aiOpen && !(aiPanel?.contains(t) || aiSummary?.contains(t))) aiOpen = false;
      if (clipMenu && !(t as HTMLElement).closest?.('.eclipmenu')) clipMenu = null;
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      aiOpen = false;
      clipMenu = null;
    };
    const onReflow = (): void => {
      if (aiOpen) placeAssistants();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onReflow, true);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onReflow, true);
      window.removeEventListener('scroll', onReflow, true);
    };
  });

  /**
   * ALC-459 : un assistant qui a travaillé REFERME le menu. Le geste passe par une action (délégation
   * d'événement sur le panneau) plutôt que par un `onclick` de `<div>` : un conteneur non interactif
   * ne doit pas porter d'écouteur de clic, et la règle d'accessibilité le dit à juste titre.
   */
  function closeAssistantsOnAction(node: HTMLElement): { destroy(): void } {
    const onClick = (ev: MouseEvent): void => {
      if ((ev.target as HTMLElement).closest('button')) aiOpen = false;
    };
    node.addEventListener('click', onClick);
    return {
      destroy() {
        node.removeEventListener('click', onClick);
      },
    };
  }

  /** ALC-459 : menu contextuel d'un clip — le même ancrage `position: fixed`, borné à la fenêtre. */
  function openClipMenu(e: MouseEvent, clip: SampleClip): void {
    e.preventDefault();
    e.stopPropagation();
    selectedId = clip.id;
    const x = Math.min(Math.max(8, e.clientX), Math.max(8, window.innerWidth - 236));
    const y = Math.min(Math.max(8, e.clientY), Math.max(8, window.innerHeight - 200));
    clipMenu = { id: clip.id, x, y };
  }

  /** ALC-459 : actions du menu d'un clip — chacune referme le menu, aucune ne laisse un état ouvert. */
  function clipMenuAction(action: 'cut' | 'mute' | 'loop' | 'zoom' | 'preview' | 'align'): void {
    const id = clipMenu?.id ?? null;
    clipMenu = null;
    const clip = clips.find((c) => c.id === id) ?? null;
    if (!clip) return;
    if (action === 'cut') {
      const bar = snapSampleBarToGrid(bladeBar ?? clip.targetStartBar + clip.durationBars / 2, snap);
      cutAt(clip, Math.round(bar * 1000) / 1000);
      return;
    }
    if (action === 'mute') {
      toggleMute(clip);
      return;
    }
    if (action === 'loop') {
      loopClipOnce(clip);
      return;
    }
    if (action === 'preview') {
      previewClip(clip, null);
      return;
    }
    if (action === 'align') {
      alignOnVoice();
      return;
    }
    zoomOnClip(clip);
  }

  /**
   * ALC-468 : LES PICS D'UN CLIP, la même source que le Canvas (`clipWave`), donc la même vérité que
   * ce que l'utilisateur voit à l'écran. Aucune analyse plus lourde qu'un affichage (doctrine ALC-443).
   */
  function clipPeaks(clip: SampleClip): number[] {
    return clipWave(clip)?.peaks ?? [];
  }

  /** ALC-468 : première mesure AUDIBLE d'un clip — son bord quand aucun son n'y est détecté. */
  function audibleStartBarOf(clip: SampleClip): number {
    return clip.targetStartBar + (firstAudibleOffsetBars(clipPeaks(clip), clip.durationBars) ?? 0);
  }

  const deux = (v: number): number => Number(v.toFixed(2));

  /**
   * ALC-468 : CALER SUR LA VOIX VOISINE, corrigé.
   *
   * Ce que faisait la version ALC-460 : elle alignait des BORDS de clips. Or la voix A de la capture du
   * 22 déc. commence par ~4 mesures de silence — le clip démarre en M1, la chanson en M5. La commande
   * répondait donc `« VOIX B » calé sur le début de la VOIX A : M1`, et rien ne s'entendait.
   *
   * Ce qu'elle fait maintenant : elle lit le premier instant AUDIBLE de chaque tracé (loi
   * `firstAudibleOffsetBars`, deux tranches au-dessus du seuil pour ignorer un pic de bruit), choisit la
   * phrase de la platine de référence dont la voix est la plus proche de la voix à caler, puis pose le
   * clip pour que SA voix tombe sur CELLE de la référence — silences d'entrée des deux côtés ignorés.
   * C'est le geste que l'utilisateur demandait : « il faut que le début de la voix s'ajuste au début de
   * la voix A ».
   */
  function alignOnVoice(deckCible?: SampleClipDeck): void {
    const clip = selected;
    if (!clip) {
      notice = 'Sélectionnez d’abord un clip : le calage se fait sur la première voix de l’autre platine.';
      return;
    }
    const refDeck: SampleClipDeck = deckCible ?? (clip.deck === 'A' ? 'B' : 'A');
    const refs = clips.filter((c) => c.deck === refDeck && c.stem === 'vocals');
    if (!refs.length) {
      notice = `Aucune phrase de la VOIX ${refDeck} : découpez-la d’abord (ASSISTANTS IA → AUTO-DÉCOUPER LES VOCAUX, ou DÉCOUPER LA VOIX en blocs).`;
      return;
    }
    const movPeaks = clipPeaks(clip);
    const movStart = {
      startBar: clip.targetStartBar,
      durationBars: clip.durationBars,
      peaks: movPeaks,
    };
    const movAudible = clip.targetStartBar + (firstAudibleOffsetBars(movPeaks, clip.durationBars) ?? 0);
    // La bonne phrase de référence se choisit sur les débuts AUDIBLES, pas sur les bords.
    let bestClip: SampleClip | null = null;
    let bestPlan: ReturnType<typeof planVoiceAlign> | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const ref of refs) {
      const plan = planVoiceAlign({
        ref: { startBar: ref.targetStartBar, durationBars: ref.durationBars, peaks: clipPeaks(ref) },
        mov: movStart,
      });
      const dist = Math.abs(plan.refAudibleBar - movAudible);
      if (dist < bestDist) {
        bestDist = dist;
        bestClip = ref;
        bestPlan = plan;
      }
    }
    if (!bestClip || !bestPlan) return;
    const lane = lanes.find((l) => l.key === `${clip.deck}:${clip.stem}`);
    if (!lane) return;
    // `true` = placement EXACT : le calage des voix ne passe ni par l'aimant ni par la grille.
    placeClip(clip.id, lane, bestPlan.targetStartBar, `calage sur la voix ${refDeck}`, true);
    notice = bestPlan.audible
      ? `« ${clip.label} » calé sur la voix ${refDeck} : sa voix tombe en M${deux(bestPlan.refAudibleBar)}, sur celle de « ${bestClip.label} » — les silences d’entrée (${deux(bestPlan.refLeadBars)} et ${deux(bestPlan.movLeadBars)} mesure) ne comptent pas.`
      : `« ${clip.label} » calé sur « ${bestClip.label} » au bord du clip (M${deux(bestPlan.targetStartBar)}) : aucune attaque détectée d’un côté — vérifiez que la voix est séparée et que la forme d’onde n’est pas vide.`;
    // Aucun aimant, aucune grille : le calage des voix se pose au millième de mesure.
  }

  /** ALC-459 : ZOOM SUR UN CLIP (double-clic, menu) — la fenêtre qui le contient, centrée sur lui. */
  function zoomOnClip(clip: SampleClip): void {
    const w = zoomWindowForClip(clip.targetStartBar, clip.durationBars, totalBars);
    zoom = w.zoom;
    viewStartBar = w.viewStartBar;
    notice = `Zoom sur « ${clip.label} » : ${w.zoom === 'global' ? 'vue d’ensemble' : `${w.zoom} mesures`} à partir de M${w.viewStartBar}.`;
  }

  // ══ ALC-458 : GESTES DIRECTS DE LA PLAYLIST ══════════════════════════════════════════════════════

  /** Protection anti-clic par défaut de toute coupe (ms) — 25 ms : inaudible, jamais un « clac ». */
  const ANTI_CLICK_MS = 25;

  /** Fondu d'un bord : le fondu existant s'il est plus long, sinon l'anti-clic de coupe. */
  function cutFade(existing: unknown): number {
    return Math.max(sampleClipFade(existing), ANTI_CLICK_MS);
  }

  /**
   * ALC-458 : COUPE en appliquant l'anti-clic — le fragment de GAUCHE reçoit son fondu de sortie, celui
   * de DROITE son fondu d'entrée. Un fondu déjà réglé plus long est CONSERVÉ (on n'écrase pas un choix).
   */
  function applyCut(clip: SampleClip, targetBar: number, label: string): SampleClip[] {
    const offset = targetBar - clip.targetStartBar;
    const parts = splitSampleClipAtBar(clip, clip.sourceStartBar + offset);
    if (parts.length < 2) return parts;
    return parts.map((p, i) =>
      normalizeSampleClip(
        i === 0
          ? { ...p, fadeOutMs: cutFade(p.fadeOutMs) }
          : { ...p, fadeInMs: cutFade(p.fadeInMs) }
      )
    );
  }

  /**
   * ALC-458 : COUPE SYNCHRONISÉE 4-STEMS (`Maj + clic` au ciseau) — la voix ET son socle sont coupés à
   * la même mesure, sur la même platine : c'est le geste qui garde un mashup en phase. Seuls les clips
   * qui COUVRENT réellement la mesure sont coupés ; les autres ne sont pas touchés.
   */
  function cutDeckAt(clip: SampleClip, targetBar: number): void {
    const bar = snapSampleBarToGrid(targetBar, snap);
    const targets = clipsCrossingBar(clips, clip.deck, bar, SAMPLE_CLIP_LIMITS.minSegmentBars);
    if (!targets.length) {
      notice = `Platine ${clip.deck} : aucun clip ne couvre M${bar} — rien à couper.`;
      return;
    }
    const cuts = new Map<string, SampleClip[]>();
    let refused = 0;
    for (const c of targets) {
      const parts = applyCut(c, bar, c.label);
      if (parts.length < 2) refused += 1;
      else cuts.set(c.id, parts);
    }
    if (!cuts.size) {
      notice = `Coupe refusée : elle laisserait un fragment sous ${SAMPLE_CLIP_LIMITS.minSegmentBars} mesure sur les 4 registres.`;
      return;
    }
    snapshot(`coupe 4 stems de la platine ${clip.deck} à M${bar}`);
    clips = clips.flatMap((c) => cuts.get(c.id) ?? [c]);
    const right = clips.filter((c) => c.deck === clip.deck && Math.abs(c.targetStartBar - bar) < 1e-6);
    if (right.length) selectedId = right[0].id;
    notice = `Coupe synchronisée à M${bar} sur la platine ${clip.deck} : ${cuts.size} registre${cuts.size > 1 ? 's' : ''} coupé${cuts.size > 1 ? 's' : ''}${refused ? `, ${refused} refusé${refused > 1 ? 's' : ''} (fragment trop court)` : ''} — fondus anti-clic de ${ANTI_CLICK_MS} ms.`;
  }

  /**
   * ALC-458 : CLONER / BOUCLER une tranche instrumentale. Chaque clic pose la copie SUIVANTE juste
   * après la dernière tuile de la chaîne : le geste s'appelle « boucler », il ne demande pas de saisir
   * un nombre de copies.
   */
  function loopClipOnce(clip: SampleClip): void {
    const tiles = clips.filter((c) => c.id.startsWith(`${clip.id}•boucle`));
    const all = cloneTiles(clip, tiles.length + 1, clip.durationBars, totalBars);
    const next = all[all.length - 1];
    if (!next) {
      notice = `Boucle impossible : la tranche ferait dépasser la fin de la séquence (M${totalBars}).`;
      return;
    }
    snapshot(`boucle de ${clip.label}`);
    clips = [...clips, normalizeSampleClip(next)];
    selectedId = next.id;
    notice = `Tranche bouclée : copie ${tiles.length + 1} posée à M${Number(next.targetStartBar.toFixed(2))} — même source, mêmes fondus, même dosage.`;
  }

  /**
   * ALC-458 : ROGNAGE à la souris avec INFOBULLE TEMPS RÉEL. La fenêtre SOURCE est recalculée par la
   * loi pure (`trimClipWindow`) ; la vue lit « M09.1 → M17.1 • 8 mes. » pendant le geste.
   */
  function startTrim(e: PointerEvent, clip: SampleClip, side: 'l' | 'r'): void {
    e.preventDefault();
    e.stopPropagation();
    const host = (e.currentTarget as HTMLElement).closest('.elane') as HTMLElement | null;
    if (!host) return;
    const startX = e.clientX;
    const base = { sourceStartBar: clip.sourceStartBar, durationBars: clip.durationBars };
    snapshot(`rognage de ${clip.label}`);
    const move = (ev: PointerEvent): void => {
      const delta = (ev.clientX - startX) / pxPerBar;
      const next = trimClipWindow(base, side === 'l' ? 'left' : 'right', delta, {
        minSegmentBars: SAMPLE_CLIP_LIMITS.minSegmentBars,
      });
      const duration = next.durationBars;
      // Bord GAUCHE : la borne de SÉQUENCE avance de ce que la fenêtre source a cédé — c'est le geste
      // d'une playlist (le bord suit la main). Bord DROIT : la borne de séquence ne bouge pas.
      const start = side === 'l'
        ? Number((clip.targetStartBar + (base.durationBars - duration)).toFixed(3))
        : clip.targetStartBar;
      clips = clips.map((c) =>
        c.id === clip.id
          ? normalizeSampleClip({ ...c, durationBars: duration, sourceStartBar: next.sourceStartBar, targetStartBar: start })
          : c
      );
      edgeTip = clipEdgeReadout({ sourceStartBar: next.sourceStartBar, durationBars: duration }, start);
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const c = clips.find((x) => x.id === clip.id);
      edgeTip = null;
      if (c) notice = `Rognage : ${c.sourceStartBar} → ${sampleClipSourceEndBar(c)} (${c.durationBars} mes), fondus conservés.`;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /**
   * ALC-458 : SLIP (`Alt + glisser` dans le clip) — on décale la LECTURE dans la source ; les bornes du
   * clip sur la séquence ne bougent pas. Le déplacement est borné à la matière disponible : jamais de
   * silence inventé au-delà du morceau.
   */
  function startSlip(e: PointerEvent, clip: SampleClip): void {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const base = clip.sourceStartBar;
    const state = clip.deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
    const bpm = clip.deck === 'A' ? meta.bpmA : meta.bpmB;
    const sourceBars = sourceBarsOf(state.durationSeconds, bpm);
    snapshot(`glissement interne de ${clip.label}`);
    const move = (ev: PointerEvent): void => {
      const next = slipClipWindow({ sourceStartBar: base, durationBars: clip.durationBars }, (ev.clientX - startX) / pxPerBar, sourceBars);
      clips = clips.map((c) => (c.id === clip.id ? { ...c, sourceStartBar: next.sourceStartBar } : c));
      edgeTip = `SLIP · SRC ${measureLabel(next.sourceStartBar)} → ${measureLabel(next.sourceStartBar + next.durationBars)}`;
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      edgeTip = null;
      const c = clips.find((x) => x.id === clip.id);
      if (c) notice = `Glissement interne : la source commence à ${measureLabel(c.sourceStartBar)} — les bornes du clip n’ont pas bougé.`;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /**
   * ALC-458 : POIGNÉES DE FONDU (coins supérieurs) — on tire vers l'intérieur du clip pour allonger le
   * fondu. La durée est bornée par la loi du modèle (`sampleClipFade`) et la vue annonce les ms.
   */
  function startFade(e: PointerEvent, clip: SampleClip, side: 'in' | 'out'): void {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const base = side === 'in' ? sampleClipFade(clip.fadeInMs) : sampleClipFade(clip.fadeOutMs);
    const msPerPx = barSecondsOf(clip.deck) > 0 ? (barSecondsOf(clip.deck) * 1000) / pxPerBar : 100;
    snapshot(`fondu de ${clip.label}`);
    const move = (ev: PointerEvent): void => {
      const raw = side === 'in' ? base + (ev.clientX - startX) * msPerPx : base + (startX - ev.clientX) * msPerPx;
      const ms = sampleClipFade(raw, 0);
      clips = clips.map((c) => {
        if (c.id !== clip.id) return c;
        return normalizeSampleClip(side === 'in' ? { ...c, fadeInMs: ms } : { ...c, fadeOutMs: ms });
      });
      edgeTip = `FONDU ${side === 'in' ? 'ENTRÉE' : 'SORTIE'} · ${ms} ms`;
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      edgeTip = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Durée d'une mesure de la platine du clip (s) — pour convertir un geste en millisecondes. */
  function barSecondsOf(deck: SampleClipDeck): number {
    return arrangementBarSeconds(deck === 'A' ? meta.bpmA : meta.bpmB);
  }

  /** ALC-458 : clic sur un clip — le MÊME point d'entrée pour les quatre outils. */
  function clipPointerAction(
    e: (PointerEvent | MouseEvent) & { currentTarget: HTMLElement },
    clip: SampleClip
  ): void {
    const mode = activeTool();
    // ALC-463 : plus d'outil MUET — le mute d'un clip passe par le clic droit, la touche M (voie) et
    // le menu du clip. Un mode qui transforme chaque clic en suppression de son est un piège.
    if (mode === 'muet') {
      // ALC-478 : le 4e outil — bascule réversible, jamais une suppression.
      selectClip(clip);
      toggleMute(clip);
      return;
    }
    if (mode === 'cloner') {
      loopClipOnce(clip);
      return;
    }
    if (mode === 'fleche') {
      // ALC-459 : outil PAR DÉFAUT — un clic choisit le clip (et ouvre sa précision) sans rien couper.
      selectClip(clip);
      return;
    }
    if (mode === 'ciseau' && !e.altKey) {
      const at = snapSampleBarToGrid(
        barFromEvent(e, e.currentTarget.parentElement as HTMLElement),
        snap,
      );
      selectClip(clip);
      if (e.shiftKey) cutDeckAt(clip, at);
      else if (tool === 'coupe') cutAt(clip, Math.round(at * 1000) / 1000);
    }
  }

  // ── ALC-458 : MÉTRONOME ───────────────────────────────────────────────────────────────────────
  /** Bascule le CLIC. L'état affiché est l'état RÉEL : si WebAudio manque, le bouton reste éteint. */
  function toggleClic(): void {
    if (clic) {
      clic = false;
      metronome.stop();
      clicNote = 'CLIC arrêté.';
      return;
    }
    const bar = arrangementBarSeconds(seqBpm);
    const ok = metronome.start(bar, mixerStore.globalMixElapsedSeconds);
    clic = ok;
    clicNote = ok
      ? `CLIC en marche — mesure de ${bar.toFixed(2)} s à ${Math.round(seqBpm)} BPM (1000 Hz sur le temps 1, 750 Hz sur les 2 à 4).`
      : 'CLIC indisponible : ce moteur n’expose pas WebAudio.';
  }

  // ── ALC-458 : PANORAMIQUE DE ZOOM ────────────────────────────────────────────────────────────
  const panRect = $derived(panWindow(viewStart, zoomBars, totalBars));

  /** Mesure sous le pointeur dans la barre panoramique (toute la séquence y tient). */
  function panBarFromEvent(e: PointerEvent, host: HTMLElement): number {
    const rect = host.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    return 1 + f * totalBars;
  }

  /**
   * Glisser la fenêtre (ou l'un de ses bords) : la vue suit en direct. Les bords changent la LARGEUR
   * (donc le zoom), le centre DÉPLACE la fenêtre. Aucun geste ne sort de la séquence.
   */
  function startPanDrag(e: PointerEvent, mode: 'move' | 'left' | 'right'): void {
    if (e.button !== 0) return;
    if (zoom === 'global') {
      notice = 'Vue GLOBAL : toute la séquence tient déjà dans la largeur — choisissez un zoom pour vous déplacer.';
      return;
    }
    e.preventDefault();
    const host = (e.currentTarget as HTMLElement).closest('.epan') as HTMLElement | null;
    if (!host) return;
    const grab = panBarFromEvent(e, host);
    const baseStart = viewStart;
    const baseZoom = zoomBars;
    const move = (ev: PointerEvent): void => {
      const at = panBarFromEvent(ev, host);
      if (mode === 'move') {
        viewStartBar = panStartFromDrag(baseStart, at - grab, baseZoom, totalBars);
        return;
      }
      // Bords : on redimensionne la fenêtre autour du bord OPPOSÉ, immobile.
      const fixed = mode === 'left' ? baseStart + baseZoom : baseStart;
      const span = mode === 'left' ? fixed - at : at - fixed;
      const minSpan = 0.5;
      if (span < minSpan) return;
      const snapped = SAMPLE_CLIP_ZOOMS.filter((z) => z !== 'global' && Math.abs(z - span) < 1e-9);
      const nextZoom: SampleClipZoom = snapped.length ? snapped[0] : zoom;
      if (nextZoom === 'global') return;
      const wanted = mode === 'left' ? fixed - nextZoom : fixed;
      zoom = nextZoom;
      viewStartBar = Math.max(1, Math.min(maxViewStart, wanted));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }


  /** Réordonnancement par boutons : un cran vers le haut / vers le bas, sans changer de voie. */
  /** ALC-440 : la copie se pose JUSTE APRÈS l'original — aucun voisin n'est déplacé. */
  function duplicateClip(clip: SampleClip): void {
    snapshot(`duplication de ${clip.label}`);
    const copy = normalizeSampleClip({
      ...clip,
      id: `${clip.id}•copie${clips.length + 1}`,
      targetStartBar: sampleClipEndBar(clip),
      label: `${clip.label} (2)`,
    });
    clips = [...clips, copy];
    selectedId = copy.id;
    notice = `Copie posée à M${Number(copy.targetStartBar.toFixed(2))} — les autres clips n’ont pas bougé.`;
  }

  /** ALC-440 : supprimer laisse un TROU (un silence). La voie n'est plus « recollée ». */
  function removeClip(clip: SampleClip): void {
    snapshot(`suppression de ${clip.label}`);
    clips = clips.filter((c) => c.id !== clip.id);
    if (selectedId === clip.id) selectedId = null;
    notice = `Clip « ${clip.label} » supprimé : sa place devient un silence (les autres clips ne bougent pas).`;
  }

  /**
   * ALC-473 — LE MUET D'UN CLIP DOIT S'ENTENDRE QUAND IL COUPE TOUTE LA VOIE.
   *
   * Incident du 22 déc. 10h36 : l'utilisateur coupe VOIX A et les instruments de B au CLIP (bouton
   * MUET du panneau), l'écran hache les voies, et le son ne change pas. Cause : `clip.muted` est un fait
   * de MONTAGE — il ne coupe le son qu'à travers la partition APPLIQUÉE et EN LECTURE. ALC-440 avait
   * corrigé exactement ce défaut pour la touche M de la voie (elle écrit DEUX plans) ; le MUET du clip,
   * lui, n'en écrivait qu'un.
   *
   * Règle : si TOUS les clips de la voie sont muets, la voie ne sonne plus dans le montage — le moteur
   * doit le savoir TOUT DE SUITE, et le compte rendu le dit. Si le mute ne couvre qu'une partie de la
   * voie, la coupure reste un fait de partition : on le dit aussi, au lieu de laisser croire que le son
   * a changé.
   */
  function toggleMute(clip: SampleClip): void {
    snapshot(`muet de ${clip.label}`);
    clip.muted = !clip.muted;
    const voie = clips.filter((c) => c.deck === clip.deck && c.stem === clip.stem);
    const voieEntierementMuette = voie.length > 0 && voie.every((c) => c.muted);
    const moteurMuet = !!deckState(clip.deck).stemMutes[clip.stem];
    if (voieEntierementMuette !== moteurMuet) mixerStore.toggleStemMute(clip.deck, clip.stem);
    notice = clip.muted
      ? voieEntierementMuette
        ? 'Clip muté — la voie entière étant muette, le SON est coupé tout de suite et rien ne sera écrit dans la partition.'
        : 'Clip muté : il n’écrira rien dans la partition. Le RESTE de la voie continue de sonner — cette coupure s’entendra à l’application de la partition.'
      : voieEntierementMuette
        ? 'Clip réactivé.'
        : 'Clip réactivé — la voie reste partiellement coupée dans la partition tant qu’elle n’est pas réappliquée.';
  }

  function setFilterType(clip: SampleClip, type: 'none' | 'hpf' | 'lpf'): void {
    if (type === 'none') {
      clip.filter = undefined;
      return;
    }
    clip.filter = { type, freqHz: type === 'hpf' ? 120 : 8000 };
  }

  function applyField(clip: SampleClip, field: 'sourceStartBar' | 'durationBars' | 'targetStartBar' | 'gain', value: number): void {
    const next = normalizeSampleClip({ ...clip, [field]: value });
    clip.sourceStartBar = next.sourceStartBar;
    clip.durationBars = next.durationBars;
    clip.targetStartBar = next.targetStartBar;
    clip.gain = next.gain;
  }

  function setFilterFreq(clip: SampleClip, value: number): void {
    const next = normalizeSampleClip({ ...clip, filter: { type: clip.filter?.type ?? 'hpf', freqHz: value } });
    clip.filter = next.filter;
  }

  /** Pré-écoute NON DESTRUCTIVE : la platine se cale sur le début de la SOURCE du clip, seuls ses
   *  registres du clip jouent, puis mutes et transport sont rendus EXACTEMENT comme avant. */

  /**
   * ALC-458 : PRÉ-ÉCOUTER LE RACCORD — on entend 2 secondes AVANT le bord du clip sélectionné, dans sa
   * propre source : c'est le geste qui dit si le collage tombe juste. Aucune écriture, aucun mute touché.
   */
  function previewJoin(): void {
    if (!selected) {
      notice = 'Sélectionnez un clip : le raccord s’écoute dans sa propre source.';
      return;
    }
    const barSec = barSecondsOf(selected.deck);
    const lead = barSec > 0 ? 2 / barSec : 1;
    previewClip(selected, Math.max(1, selected.targetStartBar - lead));
    notice = `ÉCOUTER AUTOUR — « ${selected.label} » : 2 secondes avant son bord puis le clip, dans la source de la platine ${selected.deck}.`;
  }

  function previewClip(clip: SampleClip | null, fromSequenceBar: number | null = null): void {
    if (!clip) {
      notice = 'Sélectionnez un clip à pré-écouter.';
      return;
    }
    stopPreview();
    const deck = clip.deck;
    const state = deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
    const bpm = deck === 'A' ? meta.bpmA : meta.bpmB;
    // ALC-436 : depuis la LAME, la mesure de source est décalée de l'écart séquence, sans jamais
    // sortir du clip (borné à sa fenêtre).
    const offsetBar = fromSequenceBar === null ? 0 : Math.max(0, Math.min(clip.durationBars, fromSequenceBar - clip.targetStartBar));
    const targetSec = mixerStore.arrangementSourceSecAtBar(deck, clip.sourceStartBar + offsetBar);
    if (targetSec === null) {
      notice = 'Pré-écoute impossible : les stems de cette platine ne sont pas montés.';
      return;
    }
    previewDeck = deck;
    previewTouched = [];
    previewWasMode = state.transport;
    for (const stem of STEM_KEYS) {
      if (stem === clip.stem) continue;
      if (!state.stemMutes[stem]) {
        mixerStore.toggleStemMute(deck, stem);
        previewTouched.push(stem);
      }
    }
    mixerStore.seek(deck, targetSec - (state.elapsedSeconds || 0));
    mixerStore.setTransport(deck, 'playing');
    const barSec = bpm > 0 ? 4 * (60 / bpm) : 2;
    const remainingBars = Math.max(0.25, clip.durationBars - offsetBar);
    const holdMs = Math.max(600, remainingBars * barSec * 1000);
    previewLabel =
      fromSequenceBar === null
        ? `${clip.deck} ${clip.label} · ${clip.durationBars} mes`
        : `${clip.deck} ${clip.label} · depuis ${sampleClipPositionText(fromSequenceBar, seqBpm).measure} (${sampleClipSecondsText(
            sampleClipSecondsAtBar(fromSequenceBar, seqBpm)
          )})`;
    previewTimer = window.setTimeout(stopPreview, holdMs);
  }

  function stopPreview(): void {
    window.clearTimeout(previewTimer);
    previewTimer = undefined;
    previewLabel = null;
    if (previewDeck) {
      const deck = previewDeck;
      const state = deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
      for (const stem of previewTouched) {
        if (!state.stemMutes[stem]) continue;
        mixerStore.toggleStemMute(deck, stem);
      }
      // Le transport est rendu TEL QUEL (playing / paused / stopped) : la pré-écoute ne laisse
      // jamais une platine qui jouait s'arrêter, ni l'inverse.
      if (state.transport !== previewWasMode) mixerStore.setTransport(deck, previewWasMode);
    }
    previewDeck = null;
    previewTouched = [];
  }

  async function copyJson(): Promise<void> {
    try {
      await navigator.clipboard.writeText(compiledJson);
      copied = true;
      window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => (copied = false), 1600);
      notice = 'Partition copiée dans le presse-papiers.';
    } catch {
      jsonOpen = true;
      notice = 'Copie refusée par le presse-papiers : le JSON est affiché, sélectionnez-le à la main.';
    }
  }

  function applyToBeatgrid(): void {
    if (!clips.length) {
      openError = 'Séquence vide : aucun clip à exporter vers le Beatgrid.';
      return;
    }
    const verdict = mixerStore.importArrangementScoreText(compiledJson);
    if (!verdict.ok) {
      openError = verdict.error ?? 'Partition refusée par le moteur.';
      return;
    }
    openError = null;
    open = false;
  }

  function closeModal(): void {
    stopPreview();
    open = false;
  }
  /**
   * ALC-447 : ANNULER / RÉTABLIR. Chaque opération de montage dépose un point de retour AVANT de modifier
   * les clips ; une rafale de gestes identiques (flèches maintenues, curseur tiré) n'en crée qu'un, et il
   * porte l'état d'avant la rafale. Toute nouvelle opération invalide la pile de rétablissement.
   */
  interface EditState {
    clips: SampleClip[];
    selectedId: string | null;
  }
  let undoStack = $state<HistoryEntry<EditState>[]>([]);
  let redoStack = $state<HistoryEntry<EditState>[]>([]);
  const snapshotState = (): EditState => ({
    clips: clips.map((c) => structuredClone($state.snapshot(c)) as SampleClip),
    selectedId,
  });

  function snapshot(label: string): void {
    undoStack = pushHistory(undoStack, label, snapshotState());
    redoStack = [];
  }

  function applyState(state: EditState): void {
    clips = state.clips.map((c) => normalizeSampleClip(c));
    selectedId = state.selectedId;
    stemsTick += 1;
  }

  function undoLast(): void {
    const step = undoHistory(undoStack, snapshotState());
    if (!step) {
      notice = 'Rien à annuler : aucune opération depuis l’ouverture.';
      return;
    }
    undoStack = step.stack;
    redoStack = [...redoStack, ...step.peer];
    applyState(step.state);
    notice = `Annulé : ${step.label}.`;
  }

  function redoLast(): void {
    const step = redoHistory(redoStack, snapshotState());
    if (!step) {
      notice = 'Rien à rétablir.';
      return;
    }
    redoStack = step.peer;
    undoStack = [...undoStack, ...step.stack];
    applyState(step.state);
    notice = `Rétabli : ${step.label}.`;
  }

  const undoLabel = $derived(undoStack.length ? undoStack[undoStack.length - 1].label : null);
  const redoLabel = $derived(redoStack.length ? redoStack[redoStack.length - 1].label : null);

  /**
   * ALC-447 : « ÉCOUTER CE MONTAGE » — compiler, appliquer et LANCER sans quitter l'éditeur. C'est ce qui
   * ferme la boucle de travail : l'ancien chemin obligeait à appliquer, fermer l'écran et lancer le Beatgrid.
   */
  /**
   * ALC-463 : LE transport de l'éditeur, un seul. À l'arrêt il compose, applique et lance le montage ;
   * en lecture il met en pause. Plus de bouton « LECTURE » qui joue une partition vide sans le dire.
   */
  function playOrPauseMontage(): void {
    if (mixerStore.mashupTransportState === 'playing') {
      void mixerStore.toggleMashupPlayPause();
      return;
    }
    listenToMontage();
  }

  function listenToMontage(): void {
    if (!clips.length) {
      openError = 'Séquence vide : rien à écouter.';
      return;
    }
    const verdict = mixerStore.importArrangementScoreText(compiledJson);
    if (!verdict.ok) {
      openError = verdict.error ?? 'Partition refusée par le moteur.';
      return;
    }
    openError = null;
    if (mixerStore.mashupTransportState !== 'playing') void mixerStore.toggleMashupPlayPause();
    notice = 'Montage appliqué et lancé — la tête de lecture suit la partition, ici même.';
  }

  /** ALC-437 : une frappe dans un champ de saisie n'est jamais un raccourci de transport. */
  function isTypingTarget(node: EventTarget | null): boolean {
    const el = node as HTMLElement | null;
    if (!el) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true;
  }

  /** ALC-437 : ÉCHAP ferme l'éditeur, ESPACE écoute (jamais dans un champ de saisie). */
  function onWindowKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && !isTypingTarget(e.target)) {
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undoLast();
        return;
      }
      if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        redoLast();
        return;
      }
      // ALC-448 : le jeu de raccourcis d'un éditeur de montage, sur la PLAGE.
      if (key === 'x') { e.preventDefault(); cutSelection(); return; }
      if (key === 'c') { e.preventDefault(); copySelection(); return; }
      if (key === 'v') { e.preventDefault(); pasteSelection(); return; }
      if (key === 'a') { e.preventDefault(); selectWholeSequence(); return; }
      if (key === 'd') { e.preventDefault(); duplicateSelection(); return; }
      // ALC-459 : couper SANS changer d'outil — le raccourci d'un éditeur de playlist.
      if (key === 'b') { e.preventDefault(); cutAtBlade(); return; }
    }
    // ALC-458 : les quatre outils de la playlist, au clavier — 1 Flèche, 2 Ciseau, 3 Cloner, 4 Muet.
    if (!isTypingTarget(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tools: Record<string, 'fleche' | 'ciseau' | 'cloner' | 'muet'> = {
        '1': 'fleche',
        '2': 'ciseau',
        '3': 'cloner',
        '4': 'muet',
      };
      const wanted = tools[e.key];
      if (wanted) {
        e.preventDefault();
        chooseTool(wanted);
        return;
      }
    }
    // ALC-459 : `C` coupe sous la lame, quel que soit l'outil choisi (aucune alternance d'outil).
    if (!isTypingTarget(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      cutAtBlade();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      runRange({ kind: 'remove' }, 'suppression');
      return;
    }
    // M / S : la voie SOUS LE POINTEUR, sans quitter le clavier.
    if (!isTypingTarget(e.target) && (e.key === 'm' || e.key === 's') && !e.ctrlKey && !e.metaKey) {
      const lane = hoverLane();
      if (lane) {
        e.preventDefault();
        if (e.key === 'm') toggleLaneMute(lane);
        else toggleLaneSolo(lane);
        return;
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    if ((e.key === ' ' || e.key === 'Spacebar') && !isTypingTarget(e.target)) {
      // ALC-463 : Espace pilote LE transport de l'éditeur (jouer le montage / pause), pas un autre.
      e.preventDefault();
      playOrPauseMontage();
    }
  }

  /** ALC-437 : phrases détectées par platine — renseigné à l'ouverture, pour que la voie voix VIDE dise POURQUOI. */
  let phraseCounts = $state<Record<'A' | 'B', number>>({ A: 0, B: 0 });
  /** ALC-439 : jeton d'affichage — le tracé se redessine quand une enveloppe arrive. */
  let stemsTick = $state(0);
  /** ALC-443 : enveloppes luES DANS LES FICHIERS, par `platines:registre` — la source d'affichage. */
  let fileEnvelopes = $state<Record<string, Float32Array | null>>({});
  let wavesSig = '';

  /**
   * ALC-443 : l'éditeur tire ses formes d'onde des FICHIERS de stems, pas du moteur audio. Un seul
   * accès disque par stem, en séquence, et l'affichage n'attend plus le décodage (≈ 250 Mo par platine) :
   * c'est ce qui faisait « plus d'une minute » et des clics sans effet.
   */
  $effect(() => {
    if (!open) {
      wavesSig = '';
      return;
    }
    const sig = (['A', 'B'] as const)
      .map((id) => `${deckState(id).stemsStatus}:${deckState(id).stems ? 1 : 0}`)
      .join('|');
    if (sig === wavesSig) return;
    wavesSig = sig;
    void (async () => {
      for (const id of ['A', 'B'] as const) {
        if (deckState(id).stemsStatus !== 'ready') continue;
        const paths = deckState(id).stems;
        if (!paths) continue;
        for (const stem of SAMPLE_CLIP_STEM_ORDER) {
          const path = paths[stem];
          if (!path) continue;
          const key = `${id}:${stem}`;
          if (fileEnvelopes[key] !== undefined) continue;
          const env = await loadStemEnvelope(path);
          fileEnvelopes = { ...fileEnvelopes, [key]: env };
          // ALC-458 : le MÊME cache sert les pics et le RMS — la seconde lecture ne touche pas le disque.
          const waves = await loadStemWaves(path);
          if (waves) fileRms = { ...fileRms, [key]: waves.rms };
          stemsTick += 1; // chaque forme d'onde s'affiche dès qu'elle est prête
        }
      }
    })();
  });
  let stemsPreparing = $state(false);
  let stemsPrepared = false;

  /**
   * ALC-458 : le paquet de tracés d'un registre (pics + RMS), s'il a été lu. Sert au compte rendu du
   * ruban — « formes d'onde prêtes : 6 / 8 » — pour qu'une platine sans tracé ne passe pas inaperçue.
   */
  function wavePackOf(deck: SampleClipDeck, stem: SampleClip['stem']): StemWaves | null {
    const key = `${deck}:${stem}`;
    const peaks = fileEnvelopes[key];
    const rms = fileRms[key];
    return peaks && rms ? { peaks, rms } : null;
  }

  const wavesReady = $derived.by(() => {
    void stemsTick;
    let n = 0;
    for (const deck of ['A', 'B'] as const) {
      for (const stem of SAMPLE_CLIP_STEM_ORDER) if (wavePackOf(deck, stem)) n += 1;
    }
    return n;
  });

  /**
   * ALC-439 : à l'ouverture, on PRÉPARE les deux platines (Player + stems décodés) avant de compter les
   * phrases. Sans cela, une platine jamais jouée s'affichait à plat et annonçait « 0 phrase » — non pas
   * parce que sa voix est muette, mais parce que son enveloppe n'avait jamais été calculée.
   */
  $effect(() => {
    if (!open || stemsPrepared) return;
    stemsPrepared = true;
    let cancelled = false;
    // ALC-441 : on ne paie le décodage QUE pour une platine réellement dessinée dans l'éditeur
    // (elle porte des clips) et seulement si son enveloppe manque — jamais pour une platine vide.
    // Séquentiel : la première forme d'onde arrive deux fois plus vite que si l'on chargeait les deux.
    // ALC-443 : plus RIEN de lourd à l'ouverture — les formes d'onde viennent des fichiers. La préparation
    // du moteur (décodage) ne sert plus qu'à la DÉTECTION DES PHRASES, et elle se déclenche depuis les
    // gestes qui en ont besoin (`ensurePrepared`).
    const cibles: ('A' | 'B')[] = [];
    if (!cibles.length) return;
    void (async () => {
      stemsPreparing = true;
      const counts: Record<'A' | 'B', number> = { A: 0, B: 0 };
      const missing: string[] = [];
      for (const id of cibles) {
        if (cancelled) return;
        notice = `PRÉPARATION PLATINE ${id} — lecture et décodage des 4 stems (plusieurs dizaines de secondes)…`;
        try {
          const ok = await mixerStore.prepareStemsForEdit(id);
          if (!ok) missing.push(id);
        } catch {
          missing.push(id);
        }
        counts[id] = mixerStore.vocalSegments(id).length;
        stemsTick += 1; // la première platine est dessinée SANS attendre la seconde
        phraseCounts = { ...phraseCounts, ...counts };
      }
      if (cancelled) return;
      stemsPreparing = false;
      stemsTick += 1;
      if (missing.length) {
        notice = `Enveloppe indisponible sur la platine ${missing.join(' et ')} : la piste s’affiche à plat et aucune phrase ne peut être détectée — relancez l’extraction des stems (STD / STUDIO) pour ce titre.`;
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // ══ ALC-437 : DÉCOUPE AUTOMATIQUE, GLISSER-DÉPOSER ET ROGNAGE ══════════════════════════════════

  /** Découpe automatique : les phrases détectées de CHAQUE platine deviennent des clips de la voie voix. */
  async function autoCutToClips(): Promise<void> {
    snapshot('découpe automatique des vocaux');
    let added = 0;
    let skipped = 0;
    let wholeFile = 0;
    let next = clips;
    for (const deck of ['A', 'B'] as const) {
      if (!deckState(deck).stems || deckState(deck).stemsStatus !== 'ready') continue;
      if (!(await ensurePrepared(deck))) continue; // ALC-441 : la platine se prépare ICI si besoin
      mixerStore.deriveVocalSegments(deck); // recalcule les phrases de cette platine
      const segs = mixerStore.vocalSegments(deck);
      if (!segs.length) continue;
      // ALC-438 : relancer la découpe REMPLACE les phrases de cette platine. Sans cela, chaque clic
      // ajoutait une génération de clips au même endroit — 71 clips pour 8 voies, tous invisibles
      // les uns sous les autres.
      const withoutPrevious = next.filter(
        (c) => !(c.deck === deck && c.stem === 'vocals' && /^V\d/.test(c.label)),
      );
      const out = sampleClipsFromVocalSegments(segs, {
        deck,
        bpm: deck === 'A' ? meta.bpmA : meta.bpmB,
        existing: withoutPrevious,
      });
      next = out.clips;
      added += out.added;
      skipped += out.skipped;
      // Une « phrase » qui couvre le morceau n'est pas une phrase : on le dit au lieu de le peindre.
      const mine = out.clips.filter(
        (c) => c.deck === deck && c.stem === 'vocals' && /^V\d/.test(c.label),
      );
      if (out.added === 1 && mine.length === 1 && mine[0].durationBars >= totalBars * 0.9) wholeFile += 1;
    }
    if (!added) {
      notice = 'Aucune phrase à découper : lancez d’abord l’extraction des stems (STD / STUDIO).';
      selectedId = selectedId;
      return;
    }
    if (wholeFile) {
      clips = next;
      notice = `La voix ne présente aucune respiration détectable sur ${wholeFile} platine${wholeFile > 1 ? 's' : ''} : découpez-la en BLOCS de 8 mesures (MONTAGE) — la coupe au ciseau marche aussi.`;
      return;
    }
    // Aucune place n'est laissée à l'ambiguïté : on retire les gros clips « morceau entier » des voix
    // que la découpe vient de remplacer, sinon la voix serait jouée deux fois.
    clips = dropUnsplitVocalClips(next);
    notice = `${added} phrase(s) découpée(s) en clips${skipped ? ` · ${skipped} trop courte(s) écartée(s)` : ''}.`;
  }

  /** ALC-438 : taille de bloc de la découpe manuelle (mesures). */
  let blockBars = $state(8);

  /**
   * ALC-438 : découpe la VOIX de chaque platine en blocs réguliers de `blockBars` mesures, sur la grille.
   * C'est le repli quand la voix est legato (aucune respiration détectable) : sans blocs, un clip
   * « morceau entier » ne peut pas être monté, et la découpe automatique rend une phrase inutile.
   */
  async function splitVocalIntoBlocks(): Promise<void> {
    snapshot('découpe de la voix en blocs');
    let cut = 0;
    let list = clips;
    for (const deck of ['A', 'B'] as const) {
      if (deckState(deck).stemsStatus === 'ready' && clips.some((c) => c.deck === deck)) await ensurePrepared(deck);
      const mine = list.filter((c) => c.deck === deck && c.stem === 'vocals');
      for (const clip of mine) {
        if (clip.durationBars <= blockBars + 1e-9) continue;
        const blocks = sampleClipBlocksFrom(clip, blockBars);
        if (blocks.length < 2) continue;
        list = list.flatMap((c) => (c.id === clip.id ? blocks : [c]));
        cut += 1;
      }
    }
    if (!cut) {
      notice = `Aucune voix plus longue que ${blockBars} mesures à découper.`;
      return;
    }
    clips = list;
    notice = `Voix découpée en blocs de ${blockBars} mesures (${cut} morceau${cut > 1 ? 'x' : ''}) — positionnez-les par glisser-déposer, ou coupez plus fin au ciseau.`;
  }

  /**
   * ALC-438 : LE GESTE DU BUT — la voix du clip sélectionné remplace celle de l'autre platine sur son
   * étendue. On rogne la voix remplacée aux deux bornes et on la rend MUETTE là : la partition compilée
   * ne retient alors que la voix choisie. C'est « jouer la voix B à la place de la voix A ».
   */
  function replaceOtherVocal(): void {
    const clip = selected;
    if (!clip || clip.stem !== 'vocals') {
      notice = 'Sélectionnez un clip de VOIX : il remplacera la voix de l’autre platine sur son étendue.';
      return;
    }
    const other: SampleClipDeck = clip.deck === 'A' ? 'B' : 'A';
    const from = clip.targetStartBar;
    const to = sampleClipEndBar(clip);
    const targets = clips.filter(
      (c) => c.deck === other && c.stem === 'vocals' && c.targetStartBar < to - 1e-9 && sampleClipEndBar(c) > from + 1e-9,
    );
    if (!targets.length) {
      notice = `Aucune voix ${other} sur M${from} → M${to} : rien à remplacer.`;
      return;
    }
    snapshot(`remplacement de la voix ${other}`);
    let list = clips;
    for (const target of targets) {
      const left = splitSampleClipAtBar(target, target.sourceStartBar + (from - target.targetStartBar));
      let rightId: string | null = null;
      if (left.length === 2) {
        rightId = left[1].id;
        list = list.flatMap((c) => (c.id === target.id ? left : [c]));
      }
      if (rightId) {
        const right = list.find((c) => c.id === rightId)!;
        const second = splitSampleClipAtBar(right, right.sourceStartBar + (to - right.targetStartBar));
        if (second.length === 2) list = list.flatMap((c) => (c.id === rightId ? second : [c]));
      }
    }
    list = list.map((c) =>
      c.deck === other && c.stem === 'vocals' && c.targetStartBar < to - 1e-9 && sampleClipEndBar(c) > from + 1e-9
        ? { ...c, muted: true }
        : c,
    );
    clips = list;
    notice = `Voix ${other} muette de M${from} à M${to} — c’est la voix ${clip.deck} qu’on entend.`;
  }

  /** Un clip de voix qui couvre tout le morceau est remplacé par ses phrases : jamais deux fois la voix. */
  function dropUnsplitVocalClips(list: SampleClip[]): SampleClip[] {
    const phrases = list.filter((c) => c.stem === 'vocals' && c.label.startsWith('V'));
    const decks = new Set(phrases.map((c) => c.deck));
    return list.filter((c) => {
      if (c.stem !== 'vocals' || !decks.has(c.deck) || c.label.startsWith('V')) return true;
      return !(phrases.some((ph) => ph.deck === c.deck)); // un clip entier de voix → écarté au profit des phrases
    });
  }


  /** Recale une voie sur l'aimant courant, à partir de son ancre. */

  // Glisser-déposer : la voie visée et la mesure d'atterrissage sont calculées au survol, affichées
  // (ligne de dépose), puis appliquées au dépôt. Le dépôt dans une AUTRE voie déplace le clip.
  let dropLane = $state<string | null>(null);
  let dropBar = $state<number | null>(null);

  function onLaneDragOver(e: DragEvent, lane: Lane): void {
    if (!dragId) return;
    e.preventDefault();
    dropLane = lane.key;
    dropBar = bladeFromEvent(e as unknown as MouseEvent, e.currentTarget as HTMLElement);
  }

  function onLaneDragLeave(): void {
    dropLane = null;
    dropBar = null;
  }

  function onLaneDrop(e: DragEvent, lane: Lane): void {
    e.preventDefault();
    const id = dragId;
    dragId = null;
    draggingId = null;
    dropLane = null;
    const bar = dropBar;
    dropBar = null;
    if (!id || bar === null) return;
    placeClip(id, lane, bar);
  }

  /**
   * Déplace un clip : retrait de sa voie, insertion à la place annoncée par la ligne de dépose, puis
   * recalage de la voie d'origine ET de la voie d'accueil (un vrai déplacement laisse deux voies justes).
   */
  /**
   * ALC-445 : DÉPLACEMENT À LA SOURIS — on attrape la forme d'onde et elle suit le pointeur (le geste de
   * l'outil Time Shift d'Audacity). Le glisser HTML natif ne répondait pas dans l'app, ne montrait ni
   * destination ni mesure : ici capture du pointeur, ligne d'atterrissage en direct, changement de voie
   * si le pointeur passe sur une autre piste, et dépôt au relâchement.
   */
  /**
   * ALC-459 : `snapOff` mémorise l'état de `Maj` AU MOMENT DE LA PRISE — c'est ce que demande un
   * éditeur : Maj enfoncée pendant le geste désactive l'aimant pour tout le geste, sans à-coups.
   */
  let dragging: { id: string; grabOffset: number; snapOff?: boolean } | null = $state(null);

  function beginClipDrag(e: PointerEvent, clip: SampleClip): void {
    if (e.button !== 0) return;
    const laneEl = (e.currentTarget as HTMLElement).parentElement as HTMLElement | null;
    if (!laneEl) return;
    // ALC-458 : ALT + glisser = SLIP (on décale la lecture dans la source, pas le clip dans la séquence).
    if (e.altKey) {
      startSlip(e, clip);
      return;
    }
    dragging = { id: clip.id, grabOffset: barFromEvent(e, laneEl) - clip.targetStartBar };
    // ALC-459 : l'aimant se désactive pour TOUT le geste si Ctrl est tenue à la prise. Maj, elle,
    // reste le geste de PLAGE (contrat ALC-448 : Maj+glisser trace une plage, même sur un clip).
    dragging.snapOff = e.ctrlKey || e.metaKey;
    dragId = clip.id;
    selectedId = clip.id;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }

  function dragTo(e: PointerEvent): void {
    if (!dragging) return;
    const row = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('[data-lane]') as HTMLElement | null;
    const laneEl = row?.querySelector('.elane') as HTMLElement | null;
    if (!row || !laneEl) return;
    const key = row.dataset.lane ?? null;
    const step = dragging.snapOff ? 0 : snap;
    const bar = dragging.snapOff
      ? Math.max(1, Math.round((barFromEvent(e, laneEl) - dragging.grabOffset) * 1000) / 1000)
      : snapToGuide(snapSampleBarToGrid(Math.max(1, barFromEvent(e, laneEl) - dragging.grabOffset), step), key);
    dropLane = key;
    dropBar = bar;
  }

  function endClipDrag(e: PointerEvent): void {
    if (!dragging) return;
    const id = dragging.id;
    const laneKey = dropLane;
    const bar = dropBar;
    dragging = null;
    dragId = null;
    dropLane = null;
    dropBar = null;
    if (!laneKey || bar === null) return;
    const lane = lanes.find((l) => l.key === laneKey);
    if (!lane) return;
    if (memePose(id, lane, bar)) {
      selectedId = id;
      return;
    }
    placeClip(id, lane, bar);
    selectedId = id;
    void e;
  }

  /**
   * ALC-440 : un clip se place LIBREMENT sur l'axe — à la mesure demandée (aimant appliqué), sans
   * recaler les voisins. C'est ce qui permet de « caler chaque forme d'onde sur le référentiel qu'on
   * choisit » : la position est une décision de l'auteur, pas une conséquence de l'ordre des clips.
   * La fenêtre SOURCE ne bouge pas : on déplace le clip dans la séquence, pas le morceau.
   */
  /**
   * ALC-459 : un clic SANS déplacement ne place rien. Sans cette garde, chaque clic de sélection
   * créait un point d'annulation fantôme (« déplacement de V1 » alors que rien n'avait bougé).
   */
  function memePose(id: string, lane: Lane, bar: number): boolean {
    const actuel = clips.find((c) => c.id === id) ?? null;
    if (!actuel) return false;
    return (
      actuel.deck === lane.deck &&
      actuel.stem === lane.stem &&
      Math.abs(bar - actuel.targetStartBar) < 1e-6
    );
  }

  /**
   * `exact` (ALC-468) : poser le clip AU MILLIÈME DE MESURE, sans aimant ni grille. C'est indispensable au
   * calage des voix : une mesure vaut 2,93 s à 82 BPM, donc arrondir à la mesure entière déplacerait la
   * syllabe d'un temps et demi — exactement ce qu'on vient de corriger. Le geste à la souris, lui, garde
   * l'aimant : lui seul a besoin d'attraper des bords.
   */
  function placeClip(id: string, lane: Lane, bar: number, label = 'déplacement', exact = false): void {
    const clip = clips.find((c) => c.id === id);
    if (!clip) return;
    snapshot(`${label} de ${clip.label}`);
    /**
     * ALC-460 : LA SÉQUENCE S'ALLONGE au lieu de buter. Avant, la borne était `totalBars - durée + 1` :
     * pour un clip de la longueur de la séquence, elle valait 1 — le clip ne pouvait PAS bouger d'un
     * pixel, sans un mot d'explication. C'est exactement ce que l'utilisateur a rencontré sur VOIX B
     * (une seule prise de 132 mesures par registre). Comme dans une playlist, pousser un clip plus loin
     * ALLONGE l'axe ; l'axe ne rétrécit jamais tout seul.
     */
    const wantedEnd = Math.max(1, Math.ceil(bar)) + clip.durationBars - 1;
    const axisBars = Math.max(totalBars, Math.min(SAMPLE_CLIP_LIMITS.maxBar, Math.ceil(wantedEnd)));
    const maxBar = Math.max(1, axisBars - clip.durationBars + 1);
    // ALC-450 : l'aimant étendu passe AVANT la grille — les bords des autres clips, le curseur et les
    // repères de section attirent d'abord ; la mesure reste le repli, jamais l'inverse.
    const magnet = exact ? { bar, anchor: null } : snapMagnet(bar, clip.id, maxBar);
    const target = exact
      ? Math.max(1, Math.min(maxBar, Math.round(bar * 1000) / 1000))
      : magnet.anchor
        ? magnet.bar
        : snapSampleBarToGrid(Math.max(1, Math.min(maxBar, bar)), snap);
    magnetLabel = !exact && magnet.anchor ? `${magnet.anchor.label} · M${magnet.anchor.bar}` : null;
    const moved = normalizeSampleClip({ ...clip, deck: lane.deck, stem: lane.stem, targetStartBar: target });
    clips = clips.map((c) => (c.id === id ? moved : c));
    if (axisBars > totalBars) sequenceBars = axisBars; // l'axe grandit AVEC le geste
    selectedId = id;
    notice = `${clip.label} placé à M${Number(target.toFixed(2))} de la séquence (source M${clip.sourceStartBar}, ${clip.durationBars} mes).`;
  }

  /**
   * ALC-442 : décaler TOUTE UNE VOIE vers la gauche ou la droite, d'un pas d'aimant. C'est le geste de
   * la console de voie : on déplace le CANAL, pas un seul clip. Rend la liste identique si la voie bute
   * au début — et le dit, au lieu d'annoncer un déplacement qui n'a pas eu lieu.
   */
  function nudgeLane(lane: Lane, steps: number): void {
    if (!lane.clips.length) {
      notice = `${lane.label} n’a aucun clip à décaler.`;
      return;
    }
    const step = snap > 0 ? snap : 0.25;
    const delta = steps * step;
    snapshot(`décalage de ${lane.label}`);
    const next = shiftLane(clips, lane.deck, lane.stem, delta, { snapBars: snap, maxBar: totalBars });
    if (next === clips) {
      notice =
        delta < 0
          ? `${lane.label} est déjà au début de la séquence (M1) : elle ne peut pas reculer.`
          : `${lane.label} touche déjà la fin de la séquence (M${totalBars}) : elle ne peut pas avancer — si un seul clip couvre la source entière, DÉCOUPEZ-LE d'abord en phrases (AUTO-DÉCOUPER LES VOCAUX ou DÉCOUPER LA VOIX), puis déplacez les phrases.`;
      return;
    }
    clips = next;
    notice = `${lane.label} décalée de ${delta > 0 ? '+' : ''}${Number(delta.toFixed(2))} mesure(s) — ${lane.clips.length} clip${lane.clips.length > 1 ? 's' : ''} suivi${lane.clips.length > 1 ? 's' : ''}.`;
  }

  /** ALC-440 : décalage horizontal au clavier ou aux boutons — un pas = l'aimant (1/4 de mesure s'il est OFF). */
  function nudgeClip(clip: SampleClip, steps: number): void {
    const lane = lanes.find((l) => l.key === `${clip.deck}:${clip.stem}`);
    if (!lane) return;
    const step = snap > 0 ? snap : 0.25;
    placeClip(clip.id, lane, clip.targetStartBar + steps * step, 'décalage');
  }


  // Rognage : les poignées de bord changent la fenêtre SOURCE (et la durée), sans jamais descendre
  // sous le plancher du modèle ; la voie est recalée dans le même geste.
  // ALC-458 : le rognage est défini plus haut (infobulle temps réel + loi pure `trimClipWindow`).

  // Muet / solo d'une VOIE entière : l'action porte sur tous les clips de la voie (l'objet du montage),
  // et le solo se souvient de l'état d'avant pour se défaire proprement.
  let soloSnapshot = $state<{
    lane: string;
    clips: Record<string, boolean>;
    stems: Record<'A' | 'B', Record<SampleClip['stem'], boolean>>;
  } | null>(null);
  /**
   * ALC-440 : l'état du bouton M est la RÉUNION des deux plans — le mute de stem du store (ce qu'on
   * entend, y compris s'il a été posé depuis le panneau de la platine) et le mute des clips (le montage).
   * Un seul bouton pour une seule vérité visible.
   */
  /**
   * ALC-445 : REPÈRES DE LA VOIX A — une ligne verticale au DÉBUT et à la FIN de chaque vocal de la
   * platine A, qui descend jusqu'à la voie B pour y caler la voix. Les bornes viennent des CLIPS de la
   * voie voix de A (les phrases y sont déjà découpées, blocs compris) : aucun décodage, aucun délai.
   */
  /**
   * ALC-474 : VISIBLES D'OUVERTURE. La capture du 22 déc. 10h52 montre plus de soixante secondes de
   * recherche à l'aveugle : les repères existaient (ALC-445, début AUDIBLE depuis ALC-468) mais
   * restaient éteints derrière un bouton, et la voix B se posait « à peu près ». Un repère qu'il faut
   * trouver ne sert pas : on ne cache que ce qui encombre, jamais ce qui guide.
   */
  let showGuides = $state(true);
  const vocalGuides = $derived.by<{ bar: number; kind: 'start' | 'end'; label: string }[]>(() => {
    if (!showGuides) return [];
    const out: { bar: number; kind: 'start' | 'end'; label: string }[] = [];
    for (const c of clips.filter((x) => x.deck === 'A' && x.stem === 'vocals')) {
      // ALC-468 : le repère de DÉBUT d'une voix se pose sur sa première syllabe AUDIBLE — pas sur le
      // bord du clip, qui porte ~4 mesures de silence. C'est ce décalage qui faisait viser à côté.
      out.push({ bar: audibleStartBarOf(c), kind: 'start', label: c.label });
      out.push({ bar: sampleClipEndBar(c), kind: 'end', label: c.label });
    }
    return out.sort((a, b) => a.bar - b.bar);
  });

  /**
   * ALC-474 — LE REPÈRE CHIFFRÉ. Les lignes verticales disent OÙ viser ; elles ne disent pas de COMBIEN
   * on est à côté. Ici, l'écart entre la première syllabe AUDIBLE de la voix A et celle de la voix B,
   * en mesures, en direct — et un seul geste pour le ramener à zéro.
   */
  const voixA0 = $derived(
    clips.filter((c) => c.deck === 'A' && c.stem === 'vocals').sort((a, b) => audibleStartBarOf(a) - audibleStartBarOf(b))[0] ?? null,
  );
  const voixB0 = $derived(
    clips.filter((c) => c.deck === 'B' && c.stem === 'vocals').sort((a, b) => audibleStartBarOf(a) - audibleStartBarOf(b))[0] ?? null,
  );
  const ecartVoixB = $derived(voixA0 && voixB0 ? audibleStartBarOf(voixB0) - audibleStartBarOf(voixA0) : null);

  /** Ramène la voix B sur la voix A : les deux premières syllabes AUDIBLES coïncident. */
  function calerVoixBSurA(): void {
    if (!voixA0 || !voixB0 || ecartVoixB === null) return;
    if (Math.abs(ecartVoixB) < 0.05) {
      notice = 'La voix B commence déjà sur la voix A (premières syllabes audibles confondues) : rien à faire.';
      return;
    }
    const lane = lanes.find((l) => l.key === 'B:vocals');
    if (!lane) return;
    snapshot('caler la voix B sur la voix A (repère chiffré)');
    const avant = ecartVoixB;
    placeClip(voixB0.id, lane, voixB0.targetStartBar - avant);
    notice = `Voix B déplacée de ${avant > 0 ? '−' : '+'}${Math.abs(avant).toFixed(2)} mesure(s) : son premier son audible tombe maintenant sur celui de la voix A.`;
  }

  /** ALC-445 : à moins d'une demi-mesure d'un repère affiché, on s'y cale EXACTEMENT. */
  function snapToGuide(bar: number, laneKey: string | null): number {
    if (!vocalGuides.length) return bar;
    if (laneKey === 'A:vocals') return bar; // on cale l'AUTRE voix sur les repères, pas celle qui les porte
    let best = bar;
    let dist = 0.5;
    for (const g of vocalGuides) {
      const d = Math.abs(g.bar - bar);
      if (d < dist) {
        dist = d;
        best = g.bar;
      }
    }
    return best;
  }

  /** ALC-443 : la platine a-t-elle été préparée pour la DÉTECTION des phrases ? (rien à voir avec l'affichage) */
  function deckPrepared(deck: SampleClipDeck): boolean {
    void stemsTick;
    return !!mixerStore.getPlayer(deck)?.getStemEnvelopes();
  }

  /**
   * ALC-472 — LE BADGE DIT CE QUI SONNE.
   *
   * Incident du 22 déc. 10h07 : la VOIX B portait un badge MUET alors qu'elle s'entendait. Le badge
   * lisait le mute MANUEL (`deck.stemMutes`), tandis que le gain réellement appliqué aux stems obéit à
   * une couche plus riche — mute manuel, verrou vocal, veto de la partition, veto de phrase, override
   * DJ. Deux vérités pour un même voyant : c'est la couche EFFICACE qui s'affiche désormais, et l'autre
   * est NOMMÉE quand elles divergent (le mot affiché change, la couleur suit).
   */
  function laneMutes(laneKey: string): boolean {
    const l = lanes.find((x) => x.key === laneKey);
    if (!l) return false;
    return mixerStore.soundingStemMute(l.deck, l.stem);
  }

  /** ALC-472 : le mute MANUEL de la voie — l'autre vérité, dite là où elle vit. */
  function laneManualMute(laneKey: string): boolean {
    const l = lanes.find((x) => x.key === laneKey);
    return l ? !!deckState(l.deck).stemMutes[l.stem] : false;
  }

  /** L'état que le badge doit ÉCRIRE : muet, rouvert, ou coupé par la partition. */
  function laneBadge(laneKey: string): 'muet' | 'rouvert' | 'partition' | null {
    const sonne = laneMutes(laneKey);
    const manuel = laneManualMute(laneKey);
    if (sonne && manuel) return 'muet';
    if (!sonne && manuel) return 'rouvert'; // le mute manuel est posé mais le son passe
    if (sonne && !manuel) return 'partition'; // la partition (ou l'alternance) le coupe
    return null;
  }
  /**
   * ALC-440 : le « M » d'une voie agit sur DEUX plans, et c'est ce qui le fait fonctionner :
   *  · le mute de stem du store (`toggleStemMute`) — c'est LUI qui coupe le son, tout de suite, par le
   *    même chemin que le clic sur les touches VOIX / BATT / BASSE / AUTRE des platines ;
   *  · le mute des clips de la voie — c'est lui qui ÉCRIT le silence dans le montage compilé.
   * Avant, seul le second était posé : l'état changeait, le son non, et rien ne s'entendait.
   */
  /**
   * ALC-458 : MUET DE PLATINE — le même geste que M sur une voie, appliqué aux QUATRE registres d'un
   * coup (l'en-tête de groupe). L'état affiché est la conjonction des quatre : il ne ment pas.
   */
  function deckMuted(deck: SampleClipDeck): boolean {
    return STEM_KEYS.every((stem) => laneMutes(`${deck}:${stem}`));
  }

  function toggleDeckMute(deck: SampleClipDeck): void {
    snapshot(`muet de la platine ${deck}`);
    const target = !deckMuted(deck);
    let next = clips;
    for (const stem of STEM_KEYS) {
      next = setLaneMuted(next, deck, stem, target);
      if (!!deckState(deck).stemMutes[stem] !== target) mixerStore.toggleStemMute(deck, stem);
    }
    clips = next;
    notice = `Platine ${deck} ${target ? 'muette' : 'réactivée'} — les quatre registres ensemble.`;
  }

  /** ALC-458 : plier/déplier une platine (le repli fusionne BATT + BASSE + AUTRE en une piste INST). */
  function toggleDeckFold(deck: SampleClipDeck): void {
    collapsedDecks = { ...collapsedDecks, [deck]: !collapsedDecks[deck] };
    const folded = collapsedDecks[deck];
    notice = folded
      ? `Platine ${deck} repliée : BATT + BASSE + AUTRE forment une seule piste INST — la hauteur revient aux formes d’onde.`
      : `Platine ${deck} dépliée : les quatre registres retrouvent leur fader, leur M et leur S.`;
  }

  /**
   * ALC-458 : MUET D'UN CLIP sans changer d'outil — clic droit. C'est le geste d'une playlist ; le
   * clip garde sa place et n'écrit plus rien dans la partition.
   */
  function onClipContextMenu(e: MouseEvent, clip: SampleClip): void {
    // ALC-459 : le clic droit ouvre le MENU du clip (Couper ici, Muet, Boucler, Zoom) — le mute
    // reste à un clic dans ce menu, et l'outil MUET (touche 4) le fait toujours directement.
    openClipMenu(e, clip);
  }

  /**
   * ALC-467 : alerte « les deux voix sont muettes ». Constat de la capture du 21 déc. : VOIX A ET VOIX B
   * portaient toutes deux MUET et rien ne le disait — un mashup sans voix n'est pas un état à laisser
   * passer silencieusement. L'alerte ne s'affiche QUE dans cet état, et un seul bouton le répare.
   */
  /**
   * ALC-471 — le recalage de tempo se DIT. Quand la référence contredisait la mesure des drums selon un
   * ratio musical (×1,5), le store a recalé la grille sur la mesure : l'utilisateur doit savoir
   * pourquoi, sinon il croira à un nouveau défaut.
   */
  /**
   * ALC-473 — LES MUTES DU MONTAGE QUI N'ARRIVENT PAS AU SON.
   *
   * Incident du 22 déc. 10h36 : l'utilisateur met VOIX A en mute, déplace la VOIX B, coupe les
   * instruments de B — l'écran l'affiche (4 voies hachurées), le son joue autre chose. Cause : le MUET
   * d'un CLIP n'agit que sur le MONTAGE ; il ne coupe le son qu'une fois la partition APPLIQUÉE **et
   * EN LECTURE** (les mutes du montage passent par la partition, jamais directement au moteur).
   * Le MUET d'une VOIE (touche M), lui, coupe tout de suite — c'est la leçon d'ALC-440.
   *
   * Ce dérivé dit exactement où l'écart se produit : des clips muets, dans une voie qui SONNE encore,
   * et pas de partition en cours.
   */
  const mutesPasAuSon = $derived.by<string[]>(() => {
    if (mixerStore.arrangementScorePlaying === true) return [];
    const muettesParClips = new Set(clips.filter((c) => c.muted).map((c) => `${c.deck}:${c.stem}`));
    return [...muettesParClips].filter((k) => {
      const l = lanes.find((x) => x.key === k);
      return !!l && !mixerStore.soundingStemMute(l.deck, l.stem);
    });
  });

  /**
   * ALC-479 (v3) — LA PRIORITÉ DES ÉTATS, ÉCRITE UNE FOIS.
   *
   * Ordre : (1) plus de mashup du tout (les deux voix muettes), (2) un mute qui n'atteint pas le son,
   * (3) un tempo recalé qu'on n'a pas encore acquitté. Un seul bandeau, jamais trois.
   */
  const etatMontage = $derived.by<
    | { info: boolean; icon: string; titre: string; texte: string; label: string; testid: string; title: string; action: () => void }
    | null
  >(() => {
    if (vocalMutedA && vocalMutedB) {
      return {
        info: false, icon: 'volume_off', titre: 'Les deux voix sont muettes',
        texte: 'A et B se réduisent à leurs instrumentaux : il n’y a plus de mashup.',
        label: 'RÉTABLIR LES DEUX VOIX', testid: 'sample-voices-unmute',
        title: 'Rétablir VOIX A et VOIX B d’un seul geste', action: unmuteBothVoices,
      };
    }
    if (mutesPasAuSon.length) {
      const n = mutesPasAuSon.length;
      return {
        info: true, icon: 'headphones',
        titre: `${n} voie${n > 1 ? 's' : ''} porte${n > 1 ? 'nt' : ''} des clips muets que le SON ne coupe pas encore`,
        texte: 'le MUET d’un clip n’agit que sur le montage : il ne coupe l’audio qu’une fois la partition APPLIQUÉE et EN LECTURE.',
        label: 'APPLIQUER ET ÉCOUTER', testid: 'mutes-not-heard-apply',
        title: 'Compiler, appliquer la partition et lancer la lecture : le montage s’entend alors exactement comme il est écrit, mutes compris.',
        action: () => void listenToMontage(),
      };
    }
    if (tempoConflict && !conflictAck) {
      return {
        info: true, icon: 'graphic_eq', titre: 'Tempo recalé sur ce qui sonne',
        texte: `la référence de ${tempoConflict.reference} BPM contredisait la mesure des drums (${tempoConflict.measured} BPM), relation ${tempoConflict.label}. Grille, règle, durées de clip et tête de lecture suivent la platine : ce que vous voyez est ce que vous entendez.`,
        label: 'COMPRIS', testid: 'tempo-recalibration-ack',
        title: 'Masquer ce message — la grille reste recalée', action: () => (conflictAck = true),
      };
    }
    return null;
  });

  const tempoConflict = $derived(mixerStore.deckA.tempoConflict ?? mixerStore.deckB.tempoConflict ?? null);
  let conflictAck = $state(false);

  const vocalMutedA = $derived(laneMutes('A:vocals'));
  const vocalMutedB = $derived(laneMutes('B:vocals'));

  function unmuteBothVoices(): void {
    snapshot('rétablir les deux voix');
    let next = clips;
    for (const deck of ['A', 'B'] as const) {
      next = setLaneMuted(next, deck, 'vocals', false);
      if (deckState(deck).stemMutes.vocals) mixerStore.toggleStemMute(deck, 'vocals');
    }
    clips = next;
    notice = 'Les deux voix sont rétablies — le mashup reprend.';
  }

  function toggleLaneMute(lane: Lane): void {
    snapshot(`muet de la voie ${lane.label}`);
    const storeMuted = !!deckState(lane.deck).stemMutes[lane.stem];
    const target = !laneMutes(lane.key); // la cible suit ce que le bouton MONTRE
    clips = setLaneMuted(clips, lane.deck, lane.stem, target); // loi pure : aucun filtre dans la vue
    if (storeMuted !== target) mixerStore.toggleStemMute(lane.deck, lane.stem);
    notice = target
      ? `${lane.label} MUETTE — le son est coupé tout de suite, et le silence est écrit dans le montage.`
      : `${lane.label} réactivée.`;
  }
  /**
   * ALC-440 : le « S » isole la voie pour de VRAI — les autres stems sont coupés dans le store (son
   * immédiat) et les autres clips marqués muets (montage). Le retour rend EXACTEMENT l'état d'avant,
   * des deux côtés, grâce à l'instantané.
   */
  function toggleLaneSolo(lane: Lane): void {
    snapshot(`solo de la voie ${lane.label}`);
    if (soloSnapshot) {
      const snap0 = soloSnapshot;
      clips = clips.map((c) =>
        snap0.clips[c.id] === undefined ? c : normalizeSampleClip({ ...c, muted: snap0.clips[c.id] }),
      );
      for (const deck of ['A', 'B'] as const) {
        for (const stem of SAMPLE_CLIP_STEM_ORDER) {
          const before = snap0.stems[deck][stem];
          if (!!deckState(deck).stemMutes[stem] !== before) mixerStore.toggleStemMute(deck, stem);
        }
      }
      soloSnapshot = null;
      notice = 'Solo retiré — son et montage rendus exactement à leur état d’avant.';
      return;
    }
    const vierge = (): Record<SampleClip['stem'], boolean> => ({
      vocals: false,
      drums: false,
      bass: false,
      other: false,
    });
    const stemsSnap: Record<'A' | 'B', Record<SampleClip['stem'], boolean>> = { A: vierge(), B: vierge() };
    for (const deck of ['A', 'B'] as const) {
      for (const stem of SAMPLE_CLIP_STEM_ORDER) stemsSnap[deck][stem] = !!deckState(deck).stemMutes[stem];
    }
    const clipSnap: Record<string, boolean> = {};
    for (const c of clips) clipSnap[c.id] = c.muted;
    soloSnapshot = { lane: lane.key, clips: clipSnap, stems: stemsSnap };
    clips = setLaneSoloed(clips, lane.deck, lane.stem);
    // Le plan de cibles vient de la loi (`soloStemMuteTargets`) : ce qui doit être muet le devient,
    // seule une platine qui n'est PAS déjà dans l'état visé reçoit une bascule.
    for (const cible of soloStemMuteTargets(lane.deck, lane.stem)) {
      if (!!deckState(cible.deck).stemMutes[cible.stem] !== cible.muted) {
        mixerStore.toggleStemMute(cible.deck, cible.stem);
      }
    }
    notice = `Solo : ${lane.label} — tout le reste est coupé, tout de suite.`;
  }
  
</script>

<!-- ══════════════════════════════════════════════════════════════════════════════════════════════════
     ALC-437 — ÉDITEUR VOCAL & MONTAGE : vue PLEIN ÉCRAN (remplace la modale d'édition des samples).
     Une seule zone défilante porte [en-tête de piste | piste] : l'alignement des colonnes est
     structurel, jamais recalculé. Les phrases détectées deviennent des clips (AUTO-DÉCOUPER LES
     VOCAUX), le glisser-déposer déplace un clip d'une voie à l'autre, les poignées de bord rognent.
     ══════════════════════════════════════════════════════════════════════════════════════════════════ -->
<svelte:window onkeydown={onWindowKeydown} />

{#if open}
  <div class="ed" role="dialog" aria-modal="true" aria-label="Éditeur vocal et montage">
<!-- ─── 1. TRANSPORT & HORLOGE MAÎTRE (h-10) ──────────────────────────────────────────── -->
    <header class="etransport">
      <span class="ebrand">◉ ALCHEMIX II<small>ÉDITEUR VOCAL &amp; MONTAGE</small></span>
      <button class="ek oxblood" data-testid="sample-stop" title="ARRÊT — coupe tout et revient à M1 / 00:00" onclick={() => mixerStore.stopMashupToZero()}>■ {UI_LABELS.transportStop}</button>
      <button
        class="ek"
        class:hero={clic}
        data-testid="sample-click"
        aria-pressed={clic}
        aria-label={clic ? 'Arrêter le métronome' : 'Lancer le métronome'}
        title={clicNote ?? 'CLIC — métronome de travail : 1000 Hz sur le temps 1, 750 Hz sur les temps 2 à 4. Il suit la pré-écoute et ne part JAMAIS dans la partition ni dans l’export.'}
        onclick={toggleClic}
      ><span class="material-symbols-outlined eico" aria-hidden="true">av_timer</span>CLIC</button>
      <span class="eclock etab" data-testid="sample-master-clock" title="Tête de lecture : mesure et temps · chrono du mix">{measureLabel(playheadBar ?? 1)} • {formatMixClock(mixerStore.globalMixElapsedSeconds)}</span>

      <div class="egrp" role="group" aria-label="Tempo maître du montage">
        <span class="ecap">BPM</span>
        <span class="ebpm etab" data-testid="sample-master-bpm" title="Tempo maître du montage — il sera écrit dans la partition à APPLIQUER AU BEATGRID. STRETCH verrouillé : les platines suivent ce tempo SANS changer de hauteur (Key Lock), ce n’est pas un réglage optionnel mais la loi du moteur.">{Math.round(seqBpm)}</span>
        <button class="ek tiny" data-testid="sample-half-tempo" title="÷2 — diviser le tempo maître (la hauteur des platines ne change pas : Key Lock)" onclick={() => stretchTempo(0.5)}>÷2</button>
        <button class="ek tiny" data-testid="sample-double-tempo" title="×2 — doubler le tempo maître (la hauteur des platines ne change pas : Key Lock)" onclick={() => stretchTempo(2)}>×2</button>
        <!-- ALC-478 (Cahier v2, Lot 1) : le badge STRETCH revient — en BADGE verrouillé, pas en bouton.
             ALC-463 l'avait retiré parce qu'il ressemblait à une commande sans en être une ; la règle
             est désormais écrite dans le dessin : cadenas, pas de survol pressable, et tout est dit. -->
        <span
          class="estretch"
          data-testid="sample-stretch-badge"
          role="img"
          aria-label="Stretch verrouillé : la hauteur est conservée"
          title="STRETCH 🔒 — le tempo maître change (÷2 / ×2), la hauteur des deux platines ne change pas : Key Lock. Ce n’est pas une commande, c’est l’état du verrou."
        ><span class="material-symbols-outlined eico" aria-hidden="true">lock</span>STRETCH</span>
        <!-- ALC-472 : MESURER plutôt que déduire. À utiliser dès que ce qui est dessiné ne coïncide pas
             avec ce qui s'entend : le moteur mesure le fichier, la grille se reconstruit sur la mesure. -->
        <button
          class="ek tiny"
          data-testid="sample-regrid"
          title="RECALER LA GRILLE SUR LA PLATINE — mesurer le tempo réel du morceau et reconstruire la règle, les durées de clip et la tête de lecture dessus (le moteur mesure, il ne déduit pas). À utiliser quand ce que vous voyez ne coïncide pas avec ce que vous entendez."
          onclick={() => void recalerGrilleSurLaPlatine()}
        ><span class="material-symbols-outlined eico" aria-hidden="true">speed</span>RECALER</button>
        <button
          class="ek icon"
          data-testid="sample-diagnostic"
          aria-label="Copier le diagnostic de l'éditeur"
          title="Copier dans le presse-papiers un relevé JSON de l’état : tempos (maître, partition, platines), libellé du rapport, compteur, fenêtres des clips. Lecture seule — n’altère ni l’audio ni l’affichage."
          onclick={() => void copierDiagnostic()}
        ><span class="material-symbols-outlined eico" aria-hidden="true">data_object</span></button>
        <!-- ALC-466 : le VERDICT de tempo, écrit en musique. « +67,80 % » ne dit rien ; « RATIO 3:2 ·
             ramener B à 122,6 BPM » dit quoi faire. La relation 3:2 / 4:3 n'est PAS appliquée
             d'office : elle transpose la voix, et c'est une décision musicale, pas un réglage. -->
        <span
          class="eratio"
          data-playable={tempo.playable ? 'true' : 'false'}
          data-testid="sample-tempo-verdict"
          title={tempo.detail}
        >
          <span class="material-symbols-outlined eico" aria-hidden="true">{tempo.playable ? 'check_circle' : 'sync_problem'}</span>
          {tempo.label}
        </span>
        {#if tempo.ratio === '1:1' && !tempo.playable && tempo.targetBpm > 0}
          <button
            class="ek tiny"
            data-testid="sample-tempo-align"
            title={`Ramener B sur le tempo de A (${tempo.targetDeltaPct > 0 ? '+' : ''}${String(tempo.targetDeltaPct).replace('.', ',')} %)`}
            onclick={() => {
              mixerStore.alignTempoAndPhase();
              notice = `Platine B ramenée sur A. ${tempo.detail}`;
            }}
          >ALIGNER B</button>
        {/if}
      </div>

      <span class="egrow"></span>

      <button
        class="ek"
        data-testid="sample-undo"
        disabled={!undoStack.length}
        title={undoLabel ? `Annuler : ${undoLabel} (Ctrl+Z)` : 'Rien à annuler'}
        onclick={undoLast}
      ><span class="material-symbols-outlined eico" aria-hidden="true">undo</span>ANNULER</button>
      <button
        class="ek"
        data-testid="sample-redo"
        disabled={!redoStack.length}
        title={redoLabel ? `Rétablir : ${redoLabel} (Ctrl+Maj+Z)` : 'Rien à rétablir'}
        onclick={redoLast}
      ><span class="material-symbols-outlined eico" aria-hidden="true">redo</span>RÉTABLIR</button>
      <button
        class="ek reset"
        data-testid="sample-reset-initial"
        disabled={!initialClips?.length}
        aria-label="Réinitialiser le montage aux quatre stems initiaux"
        title="Revenir aux 4 stems initiaux : efface découpes, déplacements, mutes, gains, filtres et repères de cet éditeur. L’action est annulable avec ANNULER."
        onclick={resetToInitialStems}
      ><span class="material-symbols-outlined eico" aria-hidden="true">restart_alt</span></button>
      <!-- ALC-463 : UN SEUL TRANSPORT. « LECTURE » jouait la partition APPLIQUÉE — souvent vide — et ne
           disait rien : c'est lui qui a rendu l'écoute muette. Ce bouton joue le montage EN COURS et
           sert aussi de pause. -->
      <button
        class="ek {mixerStore.mashupTransportState === 'playing' ? 'hero' : ''}"
        data-testid="sample-listen"
        aria-pressed={mixerStore.mashupTransportState === 'playing'}
        title={mixerStore.mashupTransportState === 'playing'
          ? 'Pause du montage — la tête de lecture reste où elle est (Espace)'
          : 'ÉCOUTER CE MONTAGE : compiler, appliquer et lancer depuis l’éditeur, sans le fermer (Espace)'}
        onclick={playOrPauseMontage}
      ><span class="material-symbols-outlined eico" aria-hidden="true">{mixerStore.mashupTransportState === 'playing' ? 'pause' : 'play_arrow'}</span>{mixerStore.mashupTransportState === 'playing' ? UI_LABELS.transportPause : 'ÉCOUTER CE MONTAGE'}</button>
      <button class="ek hero" data-testid="sample-apply" title="Écrire la partition compilée dans le moteur (remplace la partition active) et revenir au Beatgrid" onclick={applyToBeatgrid}><span class="material-symbols-outlined eico" aria-hidden="true">playlist_add_check</span>APPLIQUER AU BEATGRID</button>
      <button class="ex" aria-label="Fermer l’éditeur (Échap)" title="Fermer (Échap)" onclick={closeModal}>✕</button>
    </header>

    <!-- ─── 2. BOÎTE À OUTILS PLAYLIST (h-9) : quatre outils, un aimant, un menu d’assistants ────── -->
    <div class="etools" role="toolbar" aria-label="Boîte à outils de la playlist">
      <div class="eseg big" role="radiogroup" aria-label="Outil de la playlist (raccourcis 1 à 4)">
        <button
          role="radio"
          aria-checked={activeTool() === 'fleche' && tool !== 'plage'}
          class={activeTool() === 'fleche' && tool !== 'plage' ? 'on' : ''}
          data-testid="sample-tool-select"
          title="1 · FLÈCHE — glisser le corps d’un clip le déplace (Ctrl = sans aimant), rogner ses bords (poignées de 10 px), tirer les fondus, Alt+glisser = glissement interne, double-clic = zoom sur le clip"
          onclick={() => chooseTool('fleche')}
        ><span class="material-symbols-outlined eico" aria-hidden="true">arrow_selector_tool</span>FLÈCHE</button>
        <button
          role="radio"
          aria-checked={activeTool() === 'ciseau'}
          class={activeTool() === 'ciseau' ? 'on' : ''}
          data-testid="sample-tool-cut"
          title="2 · CISEAU — un clic coupe le clip sous le pointeur (fondus anti-clic de 25 ms). Maj+clic : coupe les 4 registres de la platine à la même mesure"
          onclick={() => chooseTool('ciseau')}
        ><span class="material-symbols-outlined eico" aria-hidden="true">content_cut</span>CISEAU</button>
        <button
          role="radio"
          aria-checked={activeTool() === 'muet'}
          class={activeTool() === 'muet' ? 'on' : ''}
          data-testid="sample-tool-mute"
          title="4 · MUET — un clic sur un clip bascule son mute (le clip reste en place, il n'écrira rien dans la partition). Clic droit et touche M de la voie font la même chose"
          onclick={() => chooseTool('muet')}
        ><span class="material-symbols-outlined eico" aria-hidden="true">volume_off</span>MUET</button>
        <button
          role="radio"
          aria-checked={activeTool() === 'cloner'}
          class={activeTool() === 'cloner' ? 'on' : ''}
          data-testid="sample-tool-clone"
          title="3 · CLONER — un clic pose la copie suivante de la tranche juste après la dernière (boucler un motif sur la grille). Ctrl+D fait la même chose"
          onclick={() => chooseTool('cloner')}
        ><span class="material-symbols-outlined eico" aria-hidden="true">library_add</span>CLONER</button>
        <button
          role="radio"
          aria-checked={tool === 'plage'}
          class={tool === 'plage' ? 'on' : ''}
          data-testid="sample-tool-range"
          aria-label="Plage — sélectionner un passage sur toutes les voies"
          title="PLAGE — glissez pour sélectionner un passage sur toutes les voies (Maj+glisser le fait avec n’importe quel outil)"
          onclick={() => chooseTool('plage')}
        ><span class="material-symbols-outlined eico" aria-hidden="true">select_all</span></button>
      </div>
      <span class="esep"></span>
      <div class="egrp">
        <span class="ecap">Aimant</span>
        <div class="eseg" role="radiogroup" aria-label="Aimant de la règle">
          {#each SAMPLE_CLIP_SNAPS as s (s)}
            <button role="radio" aria-checked={snap === s} class={snap === s ? 'on' : ''} data-testid={`sample-snap-${s}`} title={s === 0 ? 'Aucun aimant : la coupe se pose au millième de mesure' : s < 1 ? `Aimant du ${SAMPLE_CLIP_SNAP_LABELS[s]} de mesure` : `Aimant de ${s} mesure${s > 1 ? 's' : ''} (Ctrl désactive l’aimant pendant un geste)`} onclick={() => setSnap(s)}>{SAMPLE_CLIP_SNAP_LABELS[s]}</button>
          {/each}
        </div>
      </div>
      <span class="esep"></span>
      <details
        class="eai"
        data-testid="sample-assistants"
        bind:open={aiOpen}
        bind:this={aiDetails}
        ontoggle={() => {
          // ALC-459 : position calculée DANS l'événement d'ouverture — le panneau n'apparaît jamais
          // une image au mauvais endroit.
          if (aiOpen) placeAssistants();
        }}
      >
        <summary
          bind:this={aiSummary}
          title="Les gestes qui travaillent à ta place : découpe automatique des vocaux, repères, blocs, calage, JSON"
        >
          <span class="material-symbols-outlined eico" aria-hidden="true">auto_awesome</span>ASSISTANTS IA
          <span class="material-symbols-outlined eico eai-chev" aria-hidden="true">{aiOpen ? 'expand_less' : 'expand_more'}</span>
        </summary>
        <div
          class="eaibody"
          bind:this={aiPanel}
          style="top:{aiPos.top}px;left:{aiPos.left}px;width:{aiPos.width}px;max-height:{aiPos.maxHeight}px"
          role="group"
          aria-label="Assistants du montage"
          use:closeAssistantsOnAction
        >
          <div class="egrp">
            <span class="ecap">Montage</span>
            <button class="ek brass" data-testid="sample-auto-cut-vocals" title="Détecter les phrases vocales de chaque platine et les poser en CLIPS sur sa voie voix" onclick={autoCutToClips}>
              <span class="material-symbols-outlined eico" aria-hidden="true">graphic_eq</span>AUTO-DÉCOUPER LES VOCAUX</button>
            <button class="ek" data-testid="sample-check-voice" title="Vérifier la règle « une seule voix principale à la fois » : cite chaque passage où A et B chantent ensemble" onclick={checkMainVoice}><span class="material-symbols-outlined eico" aria-hidden="true">flag</span>VOIX PRINCIPALE : VÉRIFIER</button>
            <button class="ek" data-testid="sample-negative-space" title="Contrepoint de silences : retirer le socle rythmique de B pendant les 2 mesures qui précèdent chacune de ses entrées vocales (jamais sa voix, jamais l'autre platine)" onclick={negativeSpace}><span class="material-symbols-outlined eico" aria-hidden="true">blur_on</span>CONTREPOINT DE SILENCES</button>
            <span class="eans" data-testid="sample-conflicts" aria-live="polite">{conflicts.length ? `${conflicts.length} superposition${conflicts.length > 1 ? 's' : ''}` : 'aucune superposition'}</span>
            <button
              class="ek"
              data-testid="sample-raccord"
              title={rangeSelected
                ? `Fondus croisés sur chaque jointure de la PLAGE M${selection!.fromBar} → M${selection!.toBar} : la sortie de l’un sur l’entrée de l’autre`
                : `Égaliser tous les raccords de la VOIE SURVOLÉE (fondus croisés de chaque jointure) — sélectionnez une plage pour agir sur la plage`}
              onclick={() => raccordInRange(false)}
            ><span class="material-symbols-outlined eico" aria-hidden="true">join_inner</span>LE RACCORD</button>
          </div>
          <span class="esep"></span>
          <div class="egrp">
            <span class="ecap">Blocs de voix</span>
            <div class="eseg" role="radiogroup" aria-label="Taille des blocs de voix">
              {#each [4, 8, 16] as n (n)}
                <button role="radio" aria-checked={blockBars === n} class={blockBars === n ? 'on' : ''} data-testid={`sample-block-${n}`} title={`Découper la voix en blocs de ${n} mesures`} onclick={() => (blockBars = n)}>{n} MES</button>
              {/each}
            </div>
            <button class="ek brass" data-testid="sample-split-blocks" title="Découper la voix de chaque platine en blocs réguliers — le repli quand aucune respiration n’est détectable" onclick={splitVocalIntoBlocks}><span class="material-symbols-outlined eico" aria-hidden="true">splitscreen</span>DÉCOUPER LA VOIX</button>
          </div>
          <span class="esep"></span>
          <div class="egrp">
            <span class="ecap">Alignement</span>
            <select class="echselect" bind:value={sectionKind} aria-label="Nature du repère de section à poser" data-testid="sample-section-kind">
              {#each SAMPLE_SECTION_KINDS as k (k)}
                <option value={k}>{SAMPLE_SECTION_LABELS[k]}</option>
              {/each}
            </select>
            <button class="ek" data-testid="sample-section-place" title="Poser ce repère de section à la mesure du curseur : il sera écrit dans les libellés de la partition" onclick={placeSection}>◆ REPÈRE AU CURSEUR</button>
            <button class="ek" data-testid="sample-section-remove" title="Retirer le repère posé à la mesure du curseur" onclick={removeSection}>◇ RETIRER LE NOM</button>
            <span class="eans" data-testid="sample-sections" aria-live="polite">{sectionText}</span>
            <button class="ek hero" data-testid="sample-first-syllable" title="Décaler le clip sélectionné pour que sa PREMIÈRE syllabe chantée tombe exactement sur une mesure" onclick={alignFirstSyllable}><span class="material-symbols-outlined eico" aria-hidden="true">center_focus_strong</span>PREMIÈRE SYLLABE</button>
          </div>
          <span class="esep"></span>
          <div class="egrp">
            <span class="ecap">Partition</span>
            <button class="ek" data-testid="sample-json-toggle" aria-pressed={jsonOpen} onclick={() => (jsonOpen = !jsonOpen)}><span class="material-symbols-outlined eico" aria-hidden="true">data_object</span>JSON</button>
            <button class="ek" data-testid="sample-copy" onclick={() => void copyJson()}><span class="material-symbols-outlined eico" aria-hidden="true">{copied ? 'check_circle' : 'content_copy'}</span>{copied ? 'JSON COPIÉ' : 'COPIER LE JSON'}</button>
          </div>
        </div>
      </details>
      <span class="esep"></span>
      <div class="egrp">
        <div class="eseg" role="radiogroup" aria-label="Densité de l’éditeur">
          <button
            role="radio"
            aria-checked={density === 'essentiel'}
            class={density === 'essentiel' ? 'on' : ''}
            data-testid="sample-density-essential"
            title="ESSENTIEL — l’écran de montage seulement : deux barres, les pistes, le tiroir de précision. La console de voie (◀ ▶ M S + gain) et les blocs de livraison sont rangés ; M / S au clavier restent actifs sur la voie survolée."
            onclick={() => setDensity('essentiel')}
          >ESSENTIEL</button>
          <button
            role="radio"
            aria-checked={density === 'complet'}
            class={density === 'complet' ? 'on' : ''}
            data-testid="sample-density-full"
            title="COMPLET — tout est là : un chevron de console sur chaque voie (◀ ▶ M S et gain), DOSER·VALIDER·LIVRER et ALIGNEMENT DES PLATINES dans le tiroir."
            onclick={() => setDensity('complet')}
          >COMPLET</button>
        </div>
      </div>
      <span class="egrow"></span>
      <div class="egrp">
        <span class="ecap">Voies</span>
        <div class="eseg" role="radiogroup" aria-label="Voies affichées dans la frise">
          <button
            role="radio"
            aria-checked={laneFilter === 'tous'}
            class={laneFilter === 'tous' ? 'on' : ''}
            data-testid="sample-lanes-all"
            title="Montrer les huit voies, même celles qui n’ont aucun clip"
            onclick={() => (laneFilter = 'tous')}
          >TOUS ({lanes.length})</button>
          <button
            role="radio"
            aria-checked={laneFilter === 'actifs'}
            class={laneFilter === 'actifs' ? 'on' : ''}
            data-testid="sample-lanes-active"
            title="Ne garder que les voies qui portent au moins un clip"
            onclick={() => (laneFilter = 'actifs')}
          >ACTIFS</button>
        </div>
      </div>
      <button
        class="ek icon"
        class:hero={showGuides}
        data-testid="sample-guides-toggle"
        aria-pressed={showGuides}
        aria-label="REPÈRES VOIX A"
        disabled={!clips.some((c) => c.deck === 'A' && c.stem === 'vocals')}
        title={clips.some((c) => c.deck === 'A' && c.stem === 'vocals')
          ? 'Repères de la VOIX A : une ligne verticale au début et à la fin de chaque vocal, qui descend jusqu’à la voix B. Quand elles sont affichées, un clip déposé à moins d’une demi-mesure s’y cale exactement.'
          : 'Aucun clip de voix sur la platine A : découpez-la d’abord (AUTO-DÉCOUPER ou DÉCOUPER LA VOIX)'}
        onclick={() => {
          showGuides = !showGuides;
          notice = showGuides
            ? `${vocalGuides.length / 2} vocal${vocalGuides.length > 2 ? 'aux' : ''} repéré${vocalGuides.length > 2 ? 's' : ''} sur la platine A — la voix B s’y cale à moins d’une demi-mesure.`
            : 'Repères de la voix A masqués.';
        }}
      ><span class="material-symbols-outlined eico" aria-hidden="true">straighten</span></button>
      {#if ecartVoixB !== null}
        <button
          class="ek"
          class:on={Math.abs(ecartVoixB) < 0.05}
          data-testid="sample-voice-gap"
          aria-label="Écart entre le début audible de la voix A et celui de la voix B"
          title={Math.abs(ecartVoixB) < 0.05
            ? 'Les deux voix commencent au même instant (premières syllabes AUDIBLES confondues).'
            : `La voix B commence ${Math.abs(ecartVoixB).toFixed(2)} mesure(s) ${ecartVoixB > 0 ? 'APRÈS' : 'AVANT'} la voix A. Cliquez pour ramener son premier son audible exactement sur celui de la voix A.`}
          onclick={calerVoixBSurA}
        ><span class="material-symbols-outlined eico" aria-hidden="true">align_horizontal_left</span>{Math.abs(ecartVoixB) < 0.05 ? 'VOIX B CALÉE' : `VOIX B ${ecartVoixB > 0 ? '+' : ''}${ecartVoixB.toFixed(2)} MES`}</button>
      {/if}
      <button class="ek icon" data-testid="sample-prepare-waves" aria-label="Calculer les formes d’onde" title="Calculer les formes d’onde des platines prêtes (lecture et décodage des stems — plusieurs dizaines de secondes). À lancer quand tu en as besoin : l’éditeur ne le fait plus d’office." onclick={() => void prepareWaveforms()}><span class="material-symbols-outlined eico" aria-hidden="true">waves</span></button>
      <button class="ek icon" data-testid="sample-cut-blade" aria-label="Couper au curseur" title={bladeClip ? `Couper ${bladeClip.label} au curseur (${bladeBar === null ? '' : measureLabel(bladeBar)} · ${bladePosition?.seconds ?? ''})` : 'Couper le clip sélectionné au curseur de la lame'} onclick={cutAtBlade}><span class="material-symbols-outlined eico" aria-hidden="true">content_cut</span></button>
    </div>

    <!-- ─── 3. CORPS ───────────────────────────────────────────────────────────────────────────── -->
    <div class="ebody">
      <!-- ═══ ALC-479 (v3) : UN SEUL BANDEAU D'ÉTAT ═══════════════════════════════════════════════
           Trois bandeaux empilés disaient trois choses voisines (voix muettes, mutes non appliqués,
           tempo recalé) et pouvaient s'afficher ensemble : c'est exactement le mille-feuille que la v3
           supprime. Une seule zone, une seule priorité, un seul geste — le plus urgent d'abord. -->
      {#if etatMontage}
        <div class="ealert" class:einfo={etatMontage.info} role="status" data-testid="sample-state-banner">
          <span class="material-symbols-outlined eico" aria-hidden="true">{etatMontage.icon}</span>
          <span class="ealerttxt"><b>{etatMontage.titre}</b> — {etatMontage.texte}</span>
          <button class="ek tiny" data-testid={etatMontage.testid} title={etatMontage.title} onclick={etatMontage.action}>{etatMontage.label}</button>
        </div>
      {/if}
      <div class="eboard">
        <!-- ALC-458 : BARRE DE ZOOM PANORAMIQUE (style playlist) — la fenêtre visible se glisse et se
             redimensionne ici, au-dessus de la règle. `Ctrl + molette` zoome sous le curseur. -->
        <div class="epanrow">
          <span class="elead epanlead">
            <button
              class="ek icon tiny"
              data-testid="sample-precision-toggle"
              aria-expanded={precisionOpen}
              aria-controls="sample-inspector"
              aria-label={precisionOpen ? 'Fermer le panneau du montage' : 'Ouvrir le panneau du montage'}
              title={precisionOpen
                ? 'Fermer le panneau — les formes d’onde reprennent toute la largeur'
                : 'Ouvrir le panneau du montage : titre de la partition, niveau, précision du clip (début/fin, glissement interne, fondus, dosage, filtre) et ÉCOUTER AUTOUR'}
              onclick={() => (precisionOpen = !precisionOpen)}
            ><span class="material-symbols-outlined eico" aria-hidden="true">tune</span></button>
            Zoom · {zoom === 'global' ? 'GLOBAL' : `${zoom} mesures`}
          </span>
          <div class="epan" data-testid="sample-pan">
            <span class="epantrack" aria-hidden="true"></span>
            <span
              class="epanwin"
              data-testid="sample-pan-window"
              style="left:{panRect.leftPct}%;width:{panRect.widthPct}%"
              role="slider"
              tabindex="0"
              aria-label="Fenêtre visible de la séquence (glisser pour se déplacer, tirer les bords pour zoomer)"
              aria-valuemin={1}
              aria-valuemax={maxViewStart}
              aria-valuenow={viewStart}
              aria-valuetext={`M${viewStart} → M${Number((viewStart + zoomBars).toFixed(2))}`}
              onpointerdown={(e) => startPanDrag(e, 'move')}
              onkeydown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const step = Math.max(0.25, snap > 0 ? snap : 0.25);
                  viewStartBar = Math.max(1, Math.min(maxViewStart, viewStart + (e.key === 'ArrowRight' ? step : -step)));
                }
              }}
            >
              <span class="epanhandle l" role="presentation" onpointerdown={(e) => { e.stopPropagation(); startPanDrag(e, 'left'); }}></span>
              <span class="epanhandle r" role="presentation" onpointerdown={(e) => { e.stopPropagation(); startPanDrag(e, 'right'); }}></span>
            </span>
          </div>
          <!-- ALC-465 : le zoom VERTICAL de la forme d'onde, à côté du zoom horizontal. Trois crans et un
               ajustement : c'est la commande qui manquait pour lire une attaque sur un clip long. -->
          <span class="eseg evzoom" role="group" aria-label="Hauteur de la forme d’onde">
            <span class="ecap" aria-hidden="true">H</span>
            {#each WAVE_GAINS as g (g)}
              <button
                class={waveGain === g ? 'on' : ''}
                aria-pressed={waveGain === g}
                data-testid={`sample-wave-gain-${String(g).replace('.', '_')}`}
                title={`Hauteur du tracé ×${String(g).replace('.', ',')}${g > 1 ? ' — le tracé est écrêté à la piste, comme un zoom vertical de Playlist' : ''}`}
                onclick={() => (waveGain = g)}
              >×{String(g).replace('.', ',')}</button>
            {/each}
            <button
              class={waveFit ? 'on' : ''}
              aria-pressed={waveFit}
              data-testid="sample-wave-fit"
              title="Ajuster : le maximum du clip occupe toute la hauteur de la piste (pour un stem faible)"
              onclick={() => (waveFit = !waveFit)}
            ><span class="material-symbols-outlined eico" aria-hidden="true">fit_screen</span></button>
          </span>
        </div>
        <div class="erulerrow">
          <span class="elead">Règle · {zoom === 'global' ? 'vue d’ensemble' : `${zoom} mesures`}</span>
          <div
            class="eruler"
            role="slider"
            tabindex="0"
            aria-label="Règle graduée — position de la lame de coupe"
            aria-valuemin={1}
            aria-valuemax={totalBars}
            aria-valuenow={bladeBar ?? 1}
            aria-valuetext={bladePosition ? `${bladePosition.measure} — ${bladePosition.seconds}` : 'lame non posée'}
            onpointermove={(e) => {
              if (dragRange(e, e.currentTarget as HTMLElement)) return;
              setBlade(bladeFromEvent(e, e.currentTarget as HTMLElement));
            }}
            onpointerdown={(e) => {
              if (startRange(e, e.currentTarget as HTMLElement)) {
                (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                return;
              }
              setBlade(bladeFromEvent(e, e.currentTarget as HTMLElement));
            }}
            onpointerup={() => endRange()}
            onwheel={(e) => {
              e.preventDefault();
              const i = SAMPLE_CLIP_ZOOMS.indexOf(zoom);
              const next = SAMPLE_CLIP_ZOOMS[Math.max(0, Math.min(SAMPLE_CLIP_ZOOMS.length - 1, i + (e.deltaY < 0 ? 1 : -1)))];
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
              const cursorBar = viewStart + fraction * zoomBars;
              const nextBars = next === 'global' ? totalBars : next;
              if (next !== zoom) setZoom(next);
              // ALC-458 : le zoom reste CENTRÉ sous le curseur — la mesure visée ne bouge pas d'un pixel.
              viewStartBar = panStartForZoom(cursorBar, fraction, nextBars, totalBars);
            }}
            onkeydown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                const step = snap > 0 ? snap : 0.05;
                setBlade(Math.max(1, (bladeBar ?? 1) + (e.key === 'ArrowRight' ? step : -step)));
              }
              if (e.key === 'Enter') { e.preventDefault(); cutAtBlade(); }
            }}
          >
            {#each sections as sec (`sec${sec.bar}`)}
              <span class="esec" data-testid="sample-section-mark" style="left:{barToPx(sec.bar)}px" title={`Repère de section : ${sectionLabelFor(sec, sections)} en M${sec.bar} — il est écrit dans les libellés de la partition`}>{sectionLabelFor(sec, sections)}</span>
            {/each}
            {#if selection}
              <span
                class="esel"
                data-testid="sample-range-ruler"
                style="left:{barToPx(selection.fromBar)}px; width:{Math.max(2, (selection.toBar - selection.fromBar) * pxPerBar)}px"
                title={`Plage ${rangeText} — les opérations agissent sur TOUTES les voies`}
              ></span>
              <span class="eseltag start" style="left:{barToPx(selection.fromBar)}px">M{selection.fromBar}</span>
              <span class="eseltag end" style="left:{barToPx(selection.toBar)}px">M{selection.toBar}</span>
            {/if}
            {#each rulerTicks as tick (`t${tick.bar}`)}
              <span class="etick" data-strong={tick.strong ? 'true' : undefined} class:end={tick.bar + 1 > totalBars - 1} style="left:{barToPx(tick.bar)}px">
                {#if tick.label}<i>{tick.label}</i>{/if}
              </span>
            {/each}
            {#each rulerTicks.filter((x) => !x.strong) as tick (`b${tick.bar}`)}
              <span class="ebeat" style="left:{barToPx(tick.bar)}px"></span>
            {/each}
            <!-- ALC-460 : à 15 px par mesure, douze drapeaux V1…V12 se marchaient dessus et brouillaient
                 la règle : ils n'apparaissent qu'à partir de 24 px par mesure. -->
            {#if pxPerBar >= 24}
              {#each phraseMarkers as mark (`pm${mark.deck}${mark.id}`)}
              <span
                class="erphrase"
                data-d={mark.deck}
                data-testid={`sample-ruler-phrase-${mark.id}`}
                role="button"
                tabindex="0"
                style="left:{barToPx(mark.bar)}px"
                title={`${mark.id} — Platine ${mark.deck} : phrase audible à partir de M${Math.round(mark.bar * 100) / 100} de la séquence. Clic : la lame s’y pose (Maj : coupe au curseur).`}
                onclick={(e) => {
                  e.stopPropagation();
                  const bar = snapSampleBarToGrid(mark.bar, snap);
                  setBlade(bar);
                  if (e.shiftKey) cutAtBlade();
                  else notice = `Lame posée sur ${mark.id} (Platine ${mark.deck}) à M${Number(bar.toFixed(2))}${bladePosition ? ` · ${bladePosition.measure}` : ''}.`;
                }}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setBlade(snapSampleBarToGrid(mark.bar, snap));
                  }
                }}
                >{mark.id}</span>
              {/each}
            {/if}
            {#each conflicts as mal (`conf${mal.aId}-${mal.bId}`)}
              <span
                class="econf"
                data-testid="sample-conflict-band"
                style="left:{barToPx(mal.fromBar)}px; width:{Math.max(3, (mal.toBar - mal.fromBar) * pxPerBar)}px"
                title={`Une seule voix principale à la fois : ${mal.aId} (A) et ${mal.bId} (B) chantent ensemble de M${mal.fromBar} à M${mal.toBar} — ${mal.bars} mesures. Coupez l’une des deux, ou décalez-la.`}
              ></span>
            {/each}
            {#if playheadBar !== null}
              <span class="eplayline" style="left:{barToPx(playheadBar)}px" data-testid="sample-playhead">
                <span class="eplaytag" data-testid="sample-playhead-bar">M{Number(playheadBar.toFixed(2))}</span>
              </span>
            {/if}
            {#if bladeBar !== null}
              <span class="eblade" class:cut={activeTool() === 'ciseau'} style="left:{barToPx(bladeBar)}px" data-testid="sample-blade">
                {#if bladePosition}<span class="etip" data-testid="sample-blade-tip">{bladePosition.measure} · {bladePosition.seconds}</span>{/if}
              </span>
            {/if}
          </div>
        </div>

        <div class="eribbon">
          {#if stemsPreparing}
            <span class="eavis" data-testid="sample-stems-preparing">PRÉPARATION DES STEMS — les enveloppes se calculent…</span>
          {:else if notice}
            <span class="eavis" data-testid="sample-notice">{notice}</span>
          {/if}
          {#if magnetLabel}
            <span class="emagnet" data-testid="sample-magnet">Aimant : <b>{magnetLabel}</b></span>
          {/if}
          <span>
            Lame <b>{bladeBar === null ? '—' : `${measureLabel(bladeBar)} · ${bladePosition?.seconds}`}</b>
            · cible <b>{bladeTarget ? `${bladeTarget.deck} ${bladeTarget.label}` : '—'}</b>
            · {snap === 0 ? 'sans aimant' : `aimant ${SAMPLE_CLIP_SNAP_LABELS[snap]}`}
          </span>
          <span>
            {zoom === 'global' ? 'zoom GLOBAL' : `zoom ${zoom} mesures`} · pas {pxPerBar.toFixed(1)} px / mesure
            · {clipCount} clips · {totalBars} mesures · formes d’onde {wavesReady}/8
            {#if viewStart > 1} · fenêtre dès M{viewStart}{/if}
          </span>
          {#if edgeTip}
            <span class="etip live" data-testid="sample-edge-tip">{edgeTip}</span>
          {/if}
        </div>

        <!-- UNE seule zone défilante : chaque rangée porte SON en-tête -->
        <!-- ALC-459 : molette HORIZONTALE (ou Maj + molette) = défilement de la timeline, comme une
             playlist ; la molette verticale seule garde son rôle de défilement des voies. -->
        <div
          class="elanes"
          bind:clientWidth={trackWidth}
          style="--pm:{pxPerBar}px;--pa:{Math.max(2, pxPerBar * 4)}px;--pt:{Math.max(1, pxPerBar / 4)}px"
          data-testid="sample-lanes"
          onwheel={(e) => {
            if (!(e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) return;
            e.preventDefault();
            viewStartBar = panByPixels(viewStart, e.deltaX || e.deltaY, pxPerBar, zoomBars, totalBars);
          }}
        >
          {#each visibleLanes as lane (lane.key)}
{#if lane.firstOfDeck}
            <!-- ALC-458 : EN-TÊTE DE GROUPE — une seule ligne fine par platine : plier/déplier,
                 STRETCH verrouillé, ÷2 / ×2 du tempo maître et MUET des quatre registres. -->
            <div class="edeck" data-deck={lane.deck} data-testid={`sample-deck-${lane.deck}`}>
              <button
                class="edeckbtn"
                type="button"
                data-testid={`sample-deck-fold-${lane.deck}`}
                aria-expanded={!collapsedDecks[lane.deck]}
                title={collapsedDecks[lane.deck]
                  ? `Déplier la platine ${lane.deck} : les quatre registres retrouvent leur fader, leur M et leur S`
                  : `Plier la platine ${lane.deck} : BATT + BASSE + AUTRE se rangent en une seule piste INST, la hauteur revient aux formes d’onde`}
                onclick={() => toggleDeckFold(lane.deck)}
              ><span class="material-symbols-outlined eico" aria-hidden="true">{collapsedDecks[lane.deck] ? 'chevron_right' : 'expand_more'}</span>PLATINE {lane.deck}</button>
              <span class="edeckmeta">{collapsedDecks[lane.deck] ? 'VOIX + INST' : '4 REGISTRES'}</span>
              <button class="ek tiny" type="button" data-testid={`sample-deck-half-${lane.deck}`} aria-label={`Diviser le tempo maître par deux (platine ${lane.deck})`} title="÷2 — tempo maître divisé par deux (la hauteur est conservée)" onclick={() => stretchTempo(0.5)}>÷2</button>
              <button class="ek tiny" type="button" data-testid={`sample-deck-double-${lane.deck}`} aria-label={`Doubler le tempo maître (platine ${lane.deck})`} title="×2 — tempo maître doublé (la hauteur est conservée)" onclick={() => stretchTempo(2)}>×2</button>
              <button
                class="ek tiny"
                type="button"
                class:on={deckMuted(lane.deck)}
                data-testid={`sample-deck-mute-${lane.deck}`}
                aria-pressed={deckMuted(lane.deck)}
                aria-label={`Rendre la platine ${lane.deck} muette`}
                title={deckMuted(lane.deck) ? `Réactiver les quatre registres de la platine ${lane.deck}` : `Rendre la platine ${lane.deck} muette : les quatre registres s’arrêtent ensemble`}
                onclick={() => toggleDeckMute(lane.deck)}
              ><span class="material-symbols-outlined eico" aria-hidden="true">volume_off</span>{deckMuted(lane.deck) ? 'MUET' : 'M'}</button>
              <span class="egrow"></span>
              <span class="edeckbpm etab" data-bpm-deck={lane.deck} data-testid={`sample-deck-bpm-${lane.deck}`} title={`Tempo MESURÉ de la platine ${lane.deck} (${Math.round(bpmOf(lane.deck))} BPM) — toute décision de ratio et de stretch se lit sur ces deux chiffres`}>{Math.round(bpmOf(lane.deck))} BPM · {deckState(lane.deck).stemsStatus === 'ready' ? 'stems prêts' : 'stems indisponibles'}</span>
            </div>
          {/if}
          {#if lane.merged}
            <!-- ALC-458 : PISTE INST (platine repliée) — les trois registres instrumentaux sont PEINTS
                 ensemble, sur trois bandes, sans fusionner aucun clip : déplier rend les gestes. -->
            <div class="erow einst" data-lane={lane.key} data-testid={`sample-track-${lane.key}`}>
              <div class="ehcell">
                <span class="ehrow">
                  <span class="material-symbols-outlined eico" aria-hidden="true">layers</span>
                  <span class="echip" data-d={lane.deck}>{lane.deck}</span>
                  <span class="enm" title={`${lane.label} — Platine ${lane.deck}`}>INST</span>
                </span>
                <span class="ehint einshint">BATT + BASSE + AUTRE — dépliez pour éditer chaque registre</span>
              </div>
              <div class="elane">
                {#each lane.inst ?? [] as band (`${lane.key}${band.clip.id}`)}
                  <span
                    class="eband"
                    data-stem={band.stem}
                    data-d={band.clip.deck}
                    data-testid={`sample-band-${band.clip.id}`}
                    style="left:{barToPx(band.clip.targetStartBar)}px;width:{Math.max(pxPerBar / 2, band.clip.durationBars * pxPerBar - 2)}px"
                    title={`${band.clip.label} · ${band.stem} — SEQ M${band.clip.targetStartBar} → M${sampleClipEndBar(band.clip)} (lecture seule tant que la platine est pliée)`}
                  ></span>
                {/each}
                {#if !(lane.inst ?? []).length}
                  <span class="eempty" data-testid={`sample-empty-${lane.key}`}>Aucun clip instrumental sur la platine {lane.deck}</span>
                {/if}
              </div>
            </div>
          {:else}
            <div
              class="erow"
              class:evocal={lane.stem === 'vocals'}
              class:evide={!lane.clips.length}
              data-lane={lane.key}
              data-testid={`sample-track-${lane.key}`}
            >
              <div class="ehcell" class:ecompact={!consoleOpenOf(lane)}>
                <span class="ehrow">
                  <span class="material-symbols-outlined eico" aria-hidden="true">{lane.symbol}</span>
                  <span class="echip" data-d={lane.deck}>{lane.deck}</span>
                  <span class="enm" title={`${lane.label} — Platine ${lane.deck}`}>{lane.short}</span>
                  <!-- ALC-461 : l'ÉTAT reste visible sans ouvrir la console — une voie muette doit se lire
                       d'un coup d'œil, même rangée. -->
                  {#if laneBadge(lane.key) === 'muet'}
                    <span class="ebadge muet" data-testid={`sample-lane-state-${lane.key}`} title="Ce registre est muet ET il ne s'entend pas.">MUET</span>
                  {:else if laneBadge(lane.key) === 'rouvert'}
                    <span class="ebadge rouvert" data-testid={`sample-lane-state-${lane.key}`} title="Le mute manuel est posé, mais la partition (ou l'alternance vocale) le ROUVRE : ce registre S'ENTEND. Le voyant suit le son, pas le bouton.">MUET·ROUVERT</span>
                  {:else if laneBadge(lane.key) === 'partition'}
                    <span class="ebadge partition" data-testid={`sample-lane-state-${lane.key}`} title="La partition en cours coupe ce registre : il ne s'entend pas, sans que vous l'ayez mis en sourdine.">COUPÉ·PARTITION</span>
                  {/if}
                  {#if soloSnapshot?.lane === lane.key}<span class="ebadge sol" data-testid={`sample-lane-state-${lane.key}`}>SOLO</span>{/if}
                  {#if density === 'complet'}
                    <button
                      class="echev"
                      type="button"
                      data-testid={`sample-lane-console-${lane.key}`}
                      aria-expanded={consoleOpenOf(lane)}
                      aria-label={`Console de la voie ${lane.label} (Platine ${lane.deck}) : décalage, muet, solo, gain`}
                      title={consoleOpenOf(lane)
                        ? 'Refermer la console de la voie'
                        : 'Ouvrir la console de la voie : ◀ ▶ M S et gain. Sans elle, M / S au clavier s’appliquent à la voie sous le pointeur.'}
                      onclick={() => toggleConsole(lane.key)}
                    ><span class="material-symbols-outlined eico" aria-hidden="true">{consoleOpenOf(lane) ? 'expand_less' : 'tune'}</span></button>
                  {/if}
                </span>
                {#if consoleOpenOf(lane)}
                  <span class="echan" role="group" aria-label={`Console de la voie ${lane.label} (Platine ${lane.deck})`}>
                    <button
                      class="echanbtn nav"
                      type="button"
                      data-testid={`sample-lane-left-${lane.key}`}
                      disabled={!lane.clips.length}
                      title="Décaler toute la voie vers la gauche d’un pas d’aimant (Maj = 4 pas)"
                      onclick={() => nudgeLane(lane, -1)}
                    >◀</button>
                    <button
                      class="echanbtn nav"
                      type="button"
                      data-testid={`sample-lane-right-${lane.key}`}
                      disabled={!lane.clips.length}
                      title="Décaler toute la voie vers la droite d’un pas d’aimant (Maj = 4 pas)"
                      onclick={() => nudgeLane(lane, 1)}
                    >▶</button>
                    <button
                      class="echanbtn mute"
                      class:on={laneMutes(lane.key)}
                      type="button"
                      data-testid={`sample-lane-mute-${lane.key}`}
                      aria-pressed={laneMutes(lane.key)}
                      title={laneMutes(lane.key) ? `Réactiver ${lane.label}` : `Rendre ${lane.label} muette — le son est coupé tout de suite`}
                      onclick={() => toggleLaneMute(lane)}
                    ><span class="eled" aria-hidden="true"></span>M</button>
                    <button
                      class="echanbtn solo"
                      class:on={soloSnapshot?.lane === lane.key}
                      type="button"
                      data-testid={`sample-lane-solo-${lane.key}`}
                      aria-pressed={soloSnapshot?.lane === lane.key}
                      title={soloSnapshot?.lane === lane.key ? 'Retirer le solo et rendre l’état d’avant' : 'Solo : n’entendre que cette voie, tout le reste est coupé immédiatement'}
                      onclick={() => toggleLaneSolo(lane)}
                    ><span class="eled" aria-hidden="true"></span>S</button>
                  </span>
                  <span class="egain">
                    <input
                      class="egainfader"
                      type="range"
                      min={STEM_GAIN_DB_MIN}
                      max={STEM_GAIN_DB_MAX}
                      step="0.5"
                      value={consoleState.stemGainDb(lane.deck, lane.stem)}
                      data-testid={`sample-lane-gain-${lane.key}`}
                      aria-label={`Gain de la voie ${lane.label} (Platine ${lane.deck}), en décibels`}
                      title={`Gain de toute la voie — 0 dB = unité (${STEM_GAIN_DB_MIN} dB … +${STEM_GAIN_DB_MAX} dB)`}
                      oninput={(e) => consoleState.setStemGainDb(lane.deck, lane.stem, Number((e.currentTarget as HTMLInputElement).value))}
                    />
                    <span class="egaindb" data-testid={`sample-lane-gain-db-${lane.key}`}>{stemGainDbText(consoleState.stemGainDb(lane.deck, lane.stem))}</span>
                  </span>
                {/if}
              </div>
              <div
                class="elane"
                role="slider"
                tabindex="0"
                aria-label={`Piste ${lane.label} — Platine ${lane.deck}`}
                aria-valuemin={1}
                aria-valuemax={totalBars}
                aria-valuenow={cursorOf(lane.key)}
                aria-valuetext={`M${cursorOf(lane.key)}`}
                onpointermove={(e) => {
                  hoverLaneKey = lane.key;
                  if (dragRange(e, e.currentTarget as HTMLElement)) return;
                  if (dragging) {
                    dragTo(e);
                    return;
                  }
                  const bar = snapSampleBarToGrid(barFromEvent(e, e.currentTarget as HTMLElement), snap);
                  setBlade(bar);
                  moveCursor(lane.key, bar);
                }}
                onpointerdown={(e) => {
                  if (!startRange(e, e.currentTarget as HTMLElement)) return;
                  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                }}
                onpointerup={(e) => {
                  endRange();
                  endClipDrag(e);
                }}
                onkeydown={(e) => {
                  if (e.key === 'ArrowRight') { e.preventDefault(); moveCursor(lane.key, cursorOf(lane.key) + (snap > 0 ? snap : 0.25)); }
                  if (e.key === 'ArrowLeft') { e.preventDefault(); moveCursor(lane.key, Math.max(1, cursorOf(lane.key) - (snap > 0 ? snap : 0.25))); }
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    const under = lane.clips.find((c) => c.targetStartBar <= cursorOf(lane.key) && cursorOf(lane.key) < sampleClipEndBar(c));
                    if (under) { selectClip(under); cutAt(under, snapSampleBarToGrid(cursorOf(lane.key), snap)); }
                  }
                }}
                ondragover={(e) => onLaneDragOver(e, lane)}
                ondragleave={onLaneDragLeave}
                ondrop={(e) => onLaneDrop(e, lane)}
                onclick={(e) => {
                  if (rangeDragging || e.shiftKey || tool === 'plage') return;
                  if (!(e.target as HTMLElement).closest('.eclip') && tool === 'coupe') hitLane(e, lane, e.currentTarget as HTMLElement);
                }}
              >
                {#if selection}
                  <span
                    class="esel"
                    data-testid={`sample-range-${lane.key}`}
                    style="left:{barToPx(selection.fromBar)}px; width:{Math.max(2, (selection.toBar - selection.fromBar) * pxPerBar)}px"
                  ></span>
                {/if}

                {#if !lane.clips.length}
                  <span class="eempty" data-testid={`sample-empty-${lane.key}`}>
                    {#if !lane.ready && deckState(lane.deck).stemsStatus === 'separating'}
                      <span class="material-symbols-outlined eico" aria-hidden="true">hourglass_empty</span>
                      Extraction des stems en cours sur la platine {lane.deck} — {Math.round(deckState(lane.deck).stemsProgress)} % : les clips et les formes d’onde arrivent à la fin
                    {:else if !lane.ready}
                      <span class="material-symbols-outlined eico" aria-hidden="true">hourglass_empty</span>
                      Stems non séparés — lancer l’extraction sur la platine {lane.deck}
                    {:else if lane.stem === 'vocals'}
                      <span class="material-symbols-outlined eico" aria-hidden="true">graphic_eq</span>
                      {#if !deckPrepared(lane.deck)}
                        Voix {lane.deck} non encore analysée — AUTO-DÉCOUPER LES VOCAUX détecte ses phrases (cette détection lit et décode les stems : quelques dizaines de secondes)
                      {:else if !phraseCounts[lane.deck]}
                        Aucune respiration détectable sur la voix {lane.deck} (chant lié ou tenu) : découpez-la en blocs réguliers — les repères et le calage deviennent possibles aussitôt
                        <button class="ek brass" data-testid={`sample-lane-split-${lane.deck}`} title={`Découper la voix ${lane.deck} en blocs de ${blockBars} mesures : sans découpe, il n'y a ni clip, ni repère, ni rien à caler`} onclick={() => splitVocalIntoBlocks()}>DÉCOUPER EN BLOCS DE {blockBars} MES</button>
                      {:else}
                        {phraseCounts[lane.deck]} phrase{phraseCounts[lane.deck] > 1 ? 's' : ''} chantée{phraseCounts[lane.deck] > 1 ? 's' : ''} détectée{phraseCounts[lane.deck] > 1 ? 's' : ''} — posez-les ici, les repères de calage apparaîtront avec elles
                        <button class="ek brass" data-testid={`sample-lane-autocut-${lane.deck}`} title={`Détecter les phrases de la voix ${lane.deck} et les poser dans la voie : c'est ce qui installe les repères`} onclick={() => void autoCutToClips()}>AUTO-DÉCOUPER LES VOCAUX</button>
                      {/if}
                    {:else}
                      <span class="material-symbols-outlined eico" aria-hidden="true">add_box</span>
                      Aucun clip sur cette voie — glissez-y un clip, ou coupez-en un au ciseau
                    {/if}
                  </span>
                {/if}
                {#if playheadBar !== null}
                  <span class="eplaylane" style="left:{barToPx(playheadBar)}px" aria-hidden="true"></span>
                {/if}
                {#each vocalGuides as g (`g${g.kind}${g.label}${g.bar}`)}
                  <span class="eguide" class:end={g.kind === 'end'} data-guide={g.label} style="left:{barToPx(g.bar)}px" aria-hidden="true"></span>
                {/each}
                {#each lane.clips as clip (clip.id)}
                  <div
                    class="eclip"
                    class:sel={clip.id === selectedId}
                    class:muted={clip.muted}
                    class:attente={clip.muted && !mixerStore.soundingStemMute(clip.deck, clip.stem)}
                    data-d={clip.deck}
                    data-testid={`sample-clip-${clip.id}`}
                    role="button"
                    tabindex="0"
                    style="left:{barToPx(clip.targetStartBar)}px;width:{Math.max(pxPerBar / 2, clip.durationBars * pxPerBar - 2)}px"
                    aria-label={`${clip.label}, Platine ${clip.deck}, ${clip.durationBars} mesures à partir de M${clip.targetStartBar}`}
                    title={`${clip.label} — SEQ M${clip.targetStartBar} → M${sampleClipEndBar(clip)} · SRC M${clip.sourceStartBar} → M${sampleClipSourceEndBar(clip)} · ${clip.durationBars} mes · ${clip.gain} dB`}
                    onclick={(e) => {
                      e.stopPropagation();
                      // ALC-458 : un SEUL point d'entrée pour les quatre outils (Flèche, Ciseau,
                      // Cloner, Muet). La mesure se lit SOUS le pointeur — jamais une position mémorisée.
                      clipPointerAction(e, clip);
                    }}
                    oncontextmenu={(e) => onClipContextMenu(e, clip)}
                    ondblclick={(e) => { e.stopPropagation(); zoomOnClip(clip); }}
                    onpointerdown={(e) => { if (tool === 'plage' || e.shiftKey) return; beginClipDrag(e, clip); }}
                    onkeydown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectClip(clip);
                        return;
                      }
                      // ALC-440 : ← / → déplacent la FORME D'ONDE d'un pas d'aimant (Maj : 4 pas).
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        e.stopPropagation(); // sinon la voie déplacerait aussi son curseur
                        selectClip(clip);
                        nudgeClip(clip, (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 4 : 1));
                      }
                    }}
                  >
                    {#if waveOf(clip)}
                      <!-- ALC-458 : Canvas 2D double couche (pics crête + corps RMS), en devicePixelRatio. -->
                      <canvas class="eenv" data-d={clip.deck} data-testid={`sample-wave-${clip.id}`} use:paintWave={waveOf(clip)!} aria-hidden="true"></canvas>
                    {:else}
                      <span class="eflat" data-d={clip.deck} aria-hidden="true"></span>
                    {/if}
                    <span class="etag">{clip.label}</span>
                    <span class="esrc">SEQ M{clip.targetStartBar} → M{sampleClipEndBar(clip)} · SRC M{clip.sourceStartBar} → M{sampleClipSourceEndBar(clip)}</span>
                    {#if sampleClipFade(clip.fadeInMs) > 0 || sampleClipFade(clip.fadeOutMs) > 0}
                      <span class="efade">{sampleClipFade(clip.fadeInMs)}/{sampleClipFade(clip.fadeOutMs)} ms</span>
                    {/if}
                    {#if clip.muted}<span class="emute material-symbols-outlined" aria-hidden="true">volume_off</span>{/if}
                    <span class="egrip l" role="separator" aria-label="Rogner l’entrée" title="Rogner l’entrée — tirer la poignée (8 px) : l’infobulle donne les bornes et la durée" onpointerdown={(e) => startTrim(e, clip, 'l')}></span>
                    <span class="egrip r" role="separator" aria-label="Rogner la sortie" title="Rogner la sortie — tirer la poignée (8 px) : l’infobulle donne les bornes et la durée" onpointerdown={(e) => startTrim(e, clip, 'r')}></span>
                    <!-- ALC-458 : POIGNÉES DE FONDU (coins supérieurs) — tirer vers l’intérieur du clip. -->
                    <span class="efadegrip in" role="separator" aria-label="Fondu d’entrée" title="Fondu d’entrée — tirer vers la droite pour l’allonger" onpointerdown={(e) => startFade(e, clip, 'in')}></span>
                    <span class="efadegrip out" role="separator" aria-label="Fondu de sortie" title="Fondu de sortie — tirer vers la gauche pour l’allonger" onpointerdown={(e) => startFade(e, clip, 'out')}></span>
                    {#if sampleClipFade(clip.fadeInMs) > 0}
                      <span class="efadecurve in" style="width:{Math.min(50, (sampleClipFade(clip.fadeInMs) / 1000 / barSecondsOf(clip.deck)) * pxPerBar)}px" aria-hidden="true"></span>
                    {/if}
                    {#if sampleClipFade(clip.fadeOutMs) > 0}
                      <span class="efadecurve out" style="width:{Math.min(50, (sampleClipFade(clip.fadeOutMs) / 1000 / barSecondsOf(clip.deck)) * pxPerBar)}px" aria-hidden="true"></span>
                    {/if}
                  </div>
                {/each}
                {#if dropLane === lane.key && dropBar !== null}
                  <span class="edrop" style="left:{barToPx(dropBar)}px" data-at={`DÉPOSE ${sampleClipPositionText(dropBar, seqBpm).measure}`}></span>
                {/if}
              </div>
            </div>
          {/if}
          {/each}
        </div>
      </div>

      <!-- ALC-458 : TIROIR PRÉCISION — escamotable et FERMÉ sans sélection : les formes d'onde
           occupent alors toute la largeur. Il s'ouvre en choisissant un clip (ou d'un clic sur le
           bouton de la barre panoramique) et se referme d'un clic. -->
      <aside
        class="einsp"
        class:open={precisionOpen}
        id="sample-inspector"
        data-testid="sample-inspector"
        aria-label="Précision du montage — réglages fins de la sélection"
      >
        <div class="einsphead">
          <span data-testid="sample-precision" class="enote">PRÉCISION</span>
          <span class="einspstate">{selected ? 'CLIP SÉLECTIONNÉ' : selection ? 'PLAGE' : 'MONTAGE'}</span>
          <span class="egrow"></span>
          <button
            class="ex small"
            type="button"
            data-testid="sample-precision-close"
            aria-label="Refermer le tiroir PRÉCISION"
            title="Refermer le tiroir — les formes d’onde reprennent toute la largeur"
            onclick={() => (precisionOpen = false)}
          ><span class="material-symbols-outlined eico" aria-hidden="true">chevron_right</span></button>
        </div>
        <!-- ALC-463 : le titre de partition quitte la barre de transport (300 px pour un texte qu'on
             écrit une fois) et prend sa place dans le panneau du document. -->
        <div class="eblk epartition">
          <span class="ecap">Partition</span>
          <label class="efield">
            <span>Titre</span>
            <input class="ein ewide" bind:value={titleDraft} aria-label="Titre de la partition compilée" placeholder="Titre de la partition" data-testid="sample-title" />
          </label>
          <span class="ehint">Le titre part avec la partition à <b>APPLIQUER AU BEATGRID</b>.</span>
        </div>
        <div class="edoser" data-testid="sample-dosing">
          <span class="ecap">Niveau</span>
          <span class="evu" title={`Niveau RMS mesuré de la platine A : ${mixerStore.rmsDbA.toFixed(1)} dBFS`}>
            <b>A</b><span class="evubar"><i data-testid="sample-vu-a" style="width:{vuDb(mixerStore.rmsDbA)}%"></i></span><span class="evudb etab">{mixerStore.rmsDbA.toFixed(1)}</span>
          </span>
          <span class="evu" title={`Niveau RMS mesuré de la platine B : ${mixerStore.rmsDbB.toFixed(1)} dBFS`}>
            <b>B</b><span class="evubar"><i data-testid="sample-vu-b" style="width:{vuDb(mixerStore.rmsDbB)}%"></i></span><span class="evudb etab">{mixerStore.rmsDbB.toFixed(1)}</span>
          </span>
          <span class="evol">
            <span class="ecap">Volume A</span>
            <input type="range" min="-24" max="6" step="0.5" bind:value={mixerStore.deckA.volumeDb} aria-label="Volume de la platine A, en dB" data-testid="sample-volume-a" />
            <span class="etab">{mixerStore.deckA.volumeDb.toFixed(1)} dB</span>
          </span>
          <span class="evol">
            <span class="ecap">Volume B</span>
            <input type="range" min="-24" max="6" step="0.5" bind:value={mixerStore.deckB.volumeDb} aria-label="Volume de la platine B, en dB" data-testid="sample-volume-b" />
            <span class="etab">{mixerStore.deckB.volumeDb.toFixed(1)} dB</span>
          </span>
          <span class="exfade" title="Crossfader de la démonstration : la MÊME commande que le bandeau du mixage">
            <CrossfaderBar value={mixerStore.crossfader} onChange={(v) => mixerStore.setCrossfader(v)} />
          </span>
        </div>

        <!-- ALC-461 : la livraison (dosage, conformité, versions, export) et le tableau d'alignement
             sont des blocs de FIN de travail. En ESSENTIEL ils sont rangés ; le mode COMPLET les rend. -->
        {#if density === 'complet'}
        <details class="elivrer" data-testid="sample-deliver">
          <summary>DOSER · VALIDER · LIVRER — niveaux mesurés, conformité, versions, fiche, export</summary>
          <div class="eactions">
            <button class="ek" data-testid="sample-equalize" title="Égaliser les niveaux : la cible est la MÉDIANE des RMS mesurés, le déplacement est borné" onclick={equalizeLevels}>⇅ ÉGALISER LES NIVEAUX</button>
            <button class="ek hero" data-testid="sample-validate" title="Exécuter les lois du mashup sur la partition COMPILÉE et rendre un rapport de conformité" onclick={validateMontage}>✓ VALIDER LE MONTAGE</button>
            <button class="ek" data-testid="sample-sheet" title="Fiche d’état du montage : durée, couverture, phrases, appels-réponses, écarts, conformité" onclick={computeSheet}>▤ FICHE D’ÉTAT</button>
            <button class="ek" data-testid="sample-save-version" title="Enregistrer ce montage : les TROIS dernières versions sont conservées" onclick={saveVersion}>⭳ ENREGISTRER</button>
            <button class="ek hero" data-testid="sample-export" title="Annoncer durée, crête et nom, puis ÉCRIRE le WAV (rendu hors-ligne de la partition)" onclick={exportMashup} disabled={exporting}>{exporting ? 'RENDU EN COURS…' : '⤓ EXPORTER LE MASHUP (WAV)'}</button>
            <button class="ek" data-testid="sample-preflight" title="Annoncer seulement : durée, crête et nom de fichier, sans rien écrire" onclick={() => { const v = preflightExport(); if (!v.ok) notice = v.reason ?? 'Export impossible.'; else notice = `Export annoncé : ${v.filename} — ${v.bars} mesures, ${formatMixClock(v.durationSeconds)}${v.peakDb === null ? '' : `, crête estimée ${v.peakDb} dBFS`}.`; }}>⌕ PRÉ-VOL</button>
          </div>
          {#if levelsNote}
            <p class="enote2" data-testid="sample-levels-note">{levelsNote}</p>
          {/if}
          {#if versions.length}
            <div class="evers" data-testid="sample-versions">
              <span class="ecap">Versions</span>
              {#each versions as v (v.id)}
                <button class="ek" data-testid={`sample-version-${v.id}`} title={`Charger « ${montageVersionSummary(v)} » (${v.savedAt.slice(0, 16).replace('T', ' ')})`} onclick={() => loadVersion(v)}>{montageVersionSummary(v)}</button>
              {/each}
            </div>
          {/if}
          {#if conformity}
            <div class="econf2" data-testid="sample-conformity">
              <p class="ehead {conformity.ok ? 'ok' : 'ko'}" data-testid="sample-conformity-verdict">
                {conformity.ok ? 'MONTAGE CONFORME' : 'MONTAGE NON CONFORME'} — {conformity.checks.filter((c) => c.ok).length}/{conformity.checks.length} lois tenues
              </p>
              {#each conformity.checks as check (check.rule)}
                <p class="echeck" class:ko={!check.ok && !check.warning} class:warn={!check.ok && check.warning}>
                  {check.ok ? '✓' : check.warning ? '△' : '✗'} <b>{check.rule}</b> — {check.summary}
                </p>
              {/each}
              {#if conformity.findings.length}
                <ul class="efindings">
                  {#each conformity.findings as f (f.rule + f.bar)}
                    <li><b>M{f.bar}</b> · {f.rule} : {f.detail} <em>→ {f.fix}</em></li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}
          {#if stateSheet}
            <div class="esheet" data-testid="sample-sheet-body">
              <span>Durée <b class="etab">{stateSheet.bars}</b> mesures · <b class="etab">{formatMixClock(stateSheet.durationSeconds)}</b></span>
              <span>Couverture <b class="etab">{stateSheet.coveragePct} %</b></span>
              <span>Phrases <b class="etab">A {stateSheet.phrasesByDeck.A} / B {stateSheet.phrasesByDeck.B}</b></span>
              <span>Appels-réponses <b class="etab">{stateSheet.callsAnswers}</b></span>
              <span>Écart de tempo <b class="etab">{stateSheet.tempoDeltaPct === null ? '—' : `${stateSheet.tempoDeltaPct} %`}</b></span>
              <span>Tonalité <b>{stateSheet.keyRelation ?? '—'}</b></span>
              <span>Conformité <b class:ok={stateSheet.conformity.ok} class:ko={!stateSheet.conformity.ok}>{stateSheet.conformity.ok ? 'conforme' : `${stateSheet.conformity.failures} manquement(s)`}</b></span>
            </div>
          {/if}
          {#if exportPreflight}
            <div class="eexport" data-testid="sample-export-body">
              <span class="etab">{exportPreflight.filename}</span>
              <span><b class="etab">{exportPreflight.bars}</b> mesures · <b class="etab">{formatMixClock(exportPreflight.durationSeconds)}</b></span>
              <span>crête <b class="etab">{exportPreflight.peakDb === null ? '—' : `${exportPreflight.peakDb} dBFS`}</b></span>
              {#each exportPreflight.notes as n (n)}
                <span class="ewarn">△ {n}</span>
              {/each}
              {#if exportedPeakDb !== null}
                <span data-testid="sample-export-peak">crête mesurée <b class="etab">{exportedPeakDb} dBFS</b></span>
              {/if}
              {#each niveauxAvertissements as a (a)}
                <span class="ewarn" data-testid="sample-export-warning">⚠ {a}</span>
              {/each}
              <span class="ewarn" data-testid="sample-export-note">
                ⚠ Le fichier est rendu HORS-LIGNE à partir de la PARTITION (registres actifs par repère, dosages, filtres, tempo).
                Les traitements d’écoute du moteur (réverbération de colle, Vocal Pocket, ducking d’écoute) ne sont pas rejoués :
                le fichier est le montage tel que la partition le décrit, pas une capture de la lecture.
              </span>
            </div>
          {/if}
        </details>

        <details class="ealign" data-testid="sample-align-table">
          <summary>ALIGNEMENT DES PLATINES — BPM, vitesse, tonalité, grille</summary>
          <table>
            <thead>
              <tr><th>Platine</th><th>BPM base</th><th>BPM effectif</th><th>Vitesse</th><th>Camelot</th><th>Premier temps fort</th><th>Décalage de grille</th></tr>
            </thead>
            <tbody>
              {#each alignRows as row (row.deck)}
                <tr data-testid={`sample-align-${row.deck}`}>
                  <td><b>{row.deck}</b></td>
                  <td class="etab">{row.baseBpm}</td>
                  <td class="etab">{row.effBpm}</td>
                  <td class="etab">{row.speed}</td>
                  <td class="etab">{row.camelot}</td>
                  <td class="etab">{row.firstBeat}</td>
                  <td class="etab">{row.gridOffset}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          <p class="erisktext">
            <span>Écart de tempo A ↔ B : <b class="etab" data-testid="sample-align-bpm-delta">{bpmEcartText}</b></span>
            <span>Relation harmonique : <b data-testid="sample-align-camelot-relation">{camelotRelationText}</b></span>
          </p>
        </details>
        {/if}

        <!-- ALC-457 : la barre reste TOUJOURS montée (un `fieldset` désactivé sans plage) — son
             apparition/disparition déplaçait verticalement les huit voies à chaque sélection. Le
             libellé occupe sa propre ligne (`flex: 1 0 100%`) pour que la hauteur ne dépende jamais
             du texte : sélectionner une plage ne déplace plus rien. -->
        <!-- ALC-463 : la barre de PLAGE devient CONTEXTUELLE. Elle n'a de sens qu'avec une plage ; tant
             qu'il n'y en a pas, elle grisait un tiers du panneau pour rien. Le déplacement vertical
             qu'ALC-457 redoutait n'existe plus : elle vit dans le tiroir, qui défile. -->
        {#if selection}
        <fieldset
          class="erange"
          aria-label="Opérations sur la plage sélectionnée"
          data-testid="sample-range-bar"
        >
            <span class="erangelbl">
              {#if selection}
                PLAGE <b class="etab">M{selection.fromBar} → M{selection.toBar}</b>
                · <b class="etab">{rangeSpanBars}</b> mesures
                · <b class="etab">{rangeClockText}</b>
              {:else}
                AUCUNE PLAGE — tracez une zone à l’outil PLAGE (ou Maj+glisser) pour éditer un groupe de clips.
              {/if}
            </span>
            <button class="ek" data-testid="sample-range-cut" title="Couper la plage dans le presse-papier (Ctrl+X)" onclick={cutSelection}>✂ COUPER</button>
            <button class="ek" data-testid="sample-range-copy" title="Copier la plage (Ctrl+C)" onclick={copySelection}>⧉ COPIER</button>
            <button class="ek" data-testid="sample-range-delete" title="Retirer la matière de la plage — le trou reste un silence (Suppr)" onclick={() => runRange({ kind: 'remove' }, 'suppression')}>⌫ SUPPRIMER</button>
            <button class="ek" data-testid="sample-range-silence" title="Mettre la plage en silence SANS la retirer (réversible)" onclick={() => runRange({ kind: 'silence' }, 'silence')}>␀ SILENCE</button>
            <span class="egrp">
              <span class="ecap">Gain</span>
              <input class="enum" type="number" step="0.5" min={SAMPLE_CLIP_LIMITS.minGainDb} max={SAMPLE_CLIP_LIMITS.maxGainDb} bind:value={rangeGainDb} aria-label="Gain à AJOUTER à la plage, en dB" />
              <button class="ek" data-testid="sample-range-gain" title="Ajouter ce gain à toute la plage (relatif au dosage existant)" onclick={() => runRange({ kind: 'gain', gainDb: rangeGainDb }, `gain ${rangeGainDb > 0 ? '+' : ''}${rangeGainDb} dB`)}>APPLIQUER</button>
            </span>
            <span class="egrp">
              <span class="ecap">Fondu</span>
              <button class="ek" data-testid="sample-range-fade" title="Fondu d’entrée au début de la plage et fondu de sortie à la fin" onclick={() => runRange({ kind: 'fade', fadeMs: 60 }, 'fondus d’entrée et de sortie')}>60 ms</button>
            </span>
            <span class="egrp">
              <span class="ecap">Filtre</span>
              <select class="echselect" bind:value={rangeFilterKind} aria-label="Type de filtre à appliquer à la plage">
                <option value="hpf">Passe-haut</option>
                <option value="lpf">Passe-bas</option>
              </select>
              <input class="enum" type="number" step="10" min={SAMPLE_CLIP_LIMITS.minFreqHz} max={SAMPLE_CLIP_LIMITS.maxFreqHz} bind:value={rangeFilterHz} aria-label="Fréquence du filtre, en Hz" />
              <button class="ek" data-testid="sample-range-filter" title="Appliquer ce filtre à la plage" onclick={() => runRange({ kind: 'filter', filter: { type: rangeFilterKind, freqHz: rangeFilterHz } }, `filtre ${rangeFilterKind === 'hpf' ? 'passe-haut' : 'passe-bas'} ${rangeFilterHz} Hz`)}>FILTRER</button>
              <button class="ek" data-testid="sample-range-unfilter" title="Retirer le filtre de la plage" onclick={() => runRange({ kind: 'filter', filter: null }, 'filtre retiré')}>SANS FILTRE</button>
            </span>
            <span class="egrp">
              <span class="ecap">Coller</span>
              <button class="ek" role="radio" aria-checked={pasteMode === 'overwrite'} class:on={pasteMode === 'overwrite'} data-testid="sample-paste-overwrite" title="ÉCRASER : la plage visée est remplacée" onclick={() => (pasteMode = 'overwrite')}>ÉCRASER</button>
              <button class="ek" role="radio" aria-checked={pasteMode === 'insert'} class:on={pasteMode === 'insert'} data-testid="sample-paste-insert" title="INSÉRER : la suite se décale, rien n’est perdu" onclick={() => (pasteMode = 'insert')}>INSÉRER</button>
              <button class="ek hero" data-testid="sample-paste" title="Coller le presse-papier à l’entrée de la plage (Ctrl+V)" onclick={pasteSelection}>COLLER</button>
            </span>
            <span class="egrp">
              <span class="ecap">Montage</span>
              <button class="ek" role="radio" aria-checked={answerCall === 'A'} class:on={answerCall === 'A'} data-testid="sample-answer-call-a" title="L’appel vient de la platine A, la réponse de B" onclick={() => (answerCall = 'A')}>A → B</button>
              <button class="ek" role="radio" aria-checked={answerCall === 'B'} class:on={answerCall === 'B'} data-testid="sample-answer-call-b" title="L’appel vient de la platine B, la réponse de A" onclick={() => (answerCall = 'B')}>B → A</button>
              <button class="ek hero" data-testid="sample-answer" title="Poser la phrase de réponse JUSTE APRÈS chaque phrase d’appel de la plage — l’alternance appel/réponse" onclick={answerInRange}>↻ {answerResponse} RÉPOND</button>
              <input class="enum" type="number" min="0" max="64" step="1" bind:value={seriesCount} aria-label="Nombre de copies de la série" />
              <span class="ecap">toutes les</span>
              <input class="enum" type="number" min="0.25" max="64" step="0.25" bind:value={seriesEvery} aria-label="Intervalle de la série, en mesures" />
              <button class="ek" data-testid="sample-series" title="Copier la plage N fois, à intervalle régulier (le hook qui revient toutes les N mesures) — les copies s’enchaînent après la plage" onclick={seriesInRange}><span class="material-symbols-outlined eico" aria-hidden="true">content_copy</span>SÉRIE</button>
              <input class="enum" type="number" min={SAMPLE_CLIP_LIMITS.minFadeMs} max={SAMPLE_CLIP_LIMITS.maxFadeMs} step="5" bind:value={raccordMs} aria-label="Durée du fondu croisé de raccord, en millisecondes" />
            </span>
            <button class="ek" data-testid="sample-range-clear" title="Effacer la plage (elle ne gêne pas la coupe au ciseau, mais ce bouton la retire)" onclick={clearRange}>✕ EFFACER</button>
          </fieldset>
        {:else}
          <p class="erangeempty" data-testid="sample-range-empty">
            AUCUNE PLAGE — tracez une zone à l’outil <b>PLAGE</b> (ou <b>Maj+glisser</b>) pour couper,
            coller, doser ou filtrer un passage sur toutes les voies.
          </p>
        {/if}
        {#if selected}
          <h3>Clip sélectionné — {selected.deck} · {selected.label}</h3>
          <div class="eblk">
            <div class="efield"><span>Origine</span><span class="ev">PLATINE {selected.deck} · {lanes.find((l) => l.key === `${selected.deck}:${selected.stem}`)?.label ?? selected.stem}</span></div>
            <div class="efield" data-testid="sample-prec-source"><span>Dans la source</span><span class="ev">M{selected.sourceStartBar} → M{sampleClipSourceEndBar(selected)}</span></div>
            <div class="efield"><span>Durée</span><span class="ev">{sampleClipSecondsText(selectedRange?.durationSeconds ?? 0)} · {selected.durationBars} mes</span></div>
          </div>
          <div class="eblk">
            <div class="efield" data-testid="sample-prec-start"><span>Début</span><span class="ev">M{selectedRange?.startBar} · {sampleClipSecondsText(selectedRange?.startSeconds ?? 0)}</span></div>
            <div class="efield" data-testid="sample-prec-end"><span>Fin</span><span class="ev">M{selectedRange?.endBar} · {sampleClipSecondsText(selectedRange?.endSeconds ?? 0)}</span></div>
            <label class="efield"><span>Libellé</span><input class="ein ewide" bind:value={selected.label} aria-label="Libellé du clip" /></label>
            <label class="efield"><span>Source</span><input class="ein" type="number" min="1" step="1" value={selected.sourceStartBar} aria-label="Mesure de départ dans la source" oninput={(e) => applyField(selected, 'sourceStartBar', Number((e.currentTarget as HTMLInputElement).value))} /></label>
            <label class="efield"><span>Durée</span><span class="ev"><input class="ein" type="number" min={SAMPLE_CLIP_LIMITS.minSegmentBars} max={SAMPLE_CLIP_LIMITS.maxBars} step="0.25" value={selected.durationBars} aria-label="Durée du clip en mesures" oninput={(e) => applyField(selected, 'durationBars', Number((e.currentTarget as HTMLInputElement).value))} /> mes</span></label>
            <label class="efield"><span>Position (mes)</span><span class="ev"><input class="ein" type="number" min="1" max={totalBars} step="0.25" value={selected.targetStartBar} data-testid="sample-clip-position" aria-label="Position du clip sur la séquence, en mesures" oninput={(e) => { const lane = lanes.find((l) => l.key === `${selected.deck}:${selected.stem}`); if (lane) placeClip(selected.id, lane, Number((e.currentTarget as HTMLInputElement).value)); }} /> SEQ</span></label>
            <!-- ALC-463 : les deux touches DÉCALER ◀ ▶ doublonnaient les flèches du clavier sur le clip
                 sélectionné. On garde le clavier, et les deux gestes qui n'existent QUE là. -->
            <div class="eacts">
              <button class="ek hero" data-testid="sample-align-on-voice" title={`Poser le début de ce clip sur le début de phrase le plus proche de la VOIX ${selected.deck === 'A' ? 'B' : 'A'} — le calage en un clic, sans viser des clips de 130 mesures`} onclick={() => alignOnVoice()}><span class="material-symbols-outlined eico" aria-hidden="true">align_horizontal_left</span>CALER SUR LA VOIX {selected.deck === 'A' ? 'B' : 'A'}</button>
              <button class="ek" data-testid="sample-clip-align" title="Ramer le clip sur la grille de l’aimant" onclick={() => { const lane = lanes.find((l) => l.key === `${selected.deck}:${selected.stem}`); if (lane) placeClip(selected.id, lane, selected.targetStartBar); }}>⇥ CALER</button>
            </div>
          </div>
          <div class="eblk">
            <label class="efield"><span>Fondu entrée</span><span class="ev"><input class="ein" type="number" min={SAMPLE_CLIP_LIMITS.minFadeMs} max={SAMPLE_CLIP_LIMITS.maxFadeMs} step="5" value={selectedFadeIn} aria-label="Fondu d’entrée du clip en millisecondes" data-testid="sample-fade-in" oninput={(e) => setFade('fadeInMs', Number((e.currentTarget as HTMLInputElement).value))} /> ms</span></label>
            <label class="efield"><span>Fondu sortie</span><span class="ev"><input class="ein" type="number" min={SAMPLE_CLIP_LIMITS.minFadeMs} max={SAMPLE_CLIP_LIMITS.maxFadeMs} step="5" value={selectedFadeOut} aria-label="Fondu de sortie du clip en millisecondes" data-testid="sample-fade-out" oninput={(e) => setFade('fadeOutMs', Number((e.currentTarget as HTMLInputElement).value))} /> ms</span></label>
            <label class="efield"><span>Dosage</span><span class="ev"><input class="ein" type="range" min={SAMPLE_CLIP_LIMITS.minGainDb} max={SAMPLE_CLIP_LIMITS.maxGainDb} step="0.5" value={selected.gain} aria-label="Dosage du clip en dB" oninput={(e) => applyField(selected, 'gain', Number((e.currentTarget as HTMLInputElement).value))} /> {selected.gain > 0 ? '+' : ''}{selected.gain.toFixed(1)} dB</span></label>
            <div class="eacts">
              <!-- ALC-463 : UN SEUL geste d'écoute. Trois boutons (PRÉ-ÉCOUTER, LE RACCORD,
                   PRÉ-ÉCOUTER LE RACCORD) faisaient deux choses, avec deux libellés pour la même. -->
              <button class="ek hero" data-testid="sample-preview-join" title="ÉCOUTER AUTOUR : deux secondes avant le bord du clip sélectionné, puis tout le clip, dans sa propre source — on entend si le collage tombe juste" onclick={previewJoin}><span class="material-symbols-outlined eico" aria-hidden="true">headset</span>ÉCOUTER AUTOUR</button>
            </div>
            {#if selected.stem === 'vocals'}
              <div class="eacts">
                <button class="ek hero" data-testid="sample-replace-vocal" title={`Muer la voix ${selected.deck === 'A' ? 'B' : 'A'} sous ce clip : la voix ${selected.deck} prend sa place`} onclick={replaceOtherVocal}>
                  <span class="material-symbols-outlined eico" aria-hidden="true">swap_horiz</span>
                  LA VOIX {selected.deck === 'A' ? 'B' : 'A'} CÈDE LA PLACE
                </button>
              </div>
            {/if}
            <div class="eacts">
              <button class="ek" data-testid="sample-clip-dup" onclick={() => duplicateClip(selected)}><span class="material-symbols-outlined eico" aria-hidden="true">content_copy</span>DUPLIQUER</button>
              <button class="ek" data-testid="sample-clip-merge" title="Fusionner avec le fragment CONTIGU de la même voie" onclick={mergeSelected}><span class="material-symbols-outlined eico" aria-hidden="true">join</span>FUSIONNER</button>
              <button class="ek" data-testid="sample-clip-mute" aria-pressed={selected.muted} onclick={() => toggleMute(selected)}><span class="material-symbols-outlined eico" aria-hidden="true">{selected.muted ? 'volume_off' : 'volume_up'}</span>{selected.muted ? 'MUET' : 'ACTIF'}</button>
              <button class="ek oxblood" data-testid="sample-clip-del" onclick={() => removeClip(selected)}><span class="material-symbols-outlined eico" aria-hidden="true">delete</span>SUPPRIMER</button>
            </div>
            <div class="eacts">
              <span class="ecap">Filtre</span>
              {#each [['none', 'AUCUN'], ['hpf', 'HPF'], ['lpf', 'LPF']] as [kind, text] (kind)}
                <button class="ek" class:hero={(selected.filter?.type ?? 'none') === kind} aria-pressed={(selected.filter?.type ?? 'none') === kind} onclick={() => setFilterType(selected, kind as 'none' | 'hpf' | 'lpf')}>{text}</button>
              {/each}
              {#if selected.filter}
                <input class="ein" type="number" min={SAMPLE_CLIP_LIMITS.minFreqHz} max={SAMPLE_CLIP_LIMITS.maxFreqHz} step="10" value={selected.filter.freqHz} aria-label="Fréquence du filtre en Hz" oninput={(e) => setFilterFreq(selected, Number((e.currentTarget as HTMLInputElement).value))} />
                <span class="ev">Hz</span>
              {/if}
            </div>
          </div>
          <div class="eblk" data-testid="sample-calage">
            <span class="ecap">Calage de la forme d’onde · Platine {selected.deck}</span>
            <div class="efield"><span>Décalage grille</span><span class="ev">{deckState(selected.deck).gridOffsetMs} ms</span></div>
                        <span class="ehint">Décalage de grille réglé dans la vue <b>Beatgrid</b> (DÉCALER ±15 ms · CALER) : ici la mesure de la platine s’en sert telle quelle — pas de second réglage.</span>
<div class="efield">
              <span>Vitesse</span>
              <span class="ev">
                <input
                  class="ein"
                  type="range"
                  min={-TEMPO_MATCH_MAX_PCT}
                  max={TEMPO_MATCH_MAX_PCT}
                  step="0.1"
                  value={pitchPctOf(selected.deck)}
                  data-testid="sample-pitch"
                  aria-label={`Vitesse de la platine ${selected.deck}, en pourcent`}
                  title={`Vitesse de la platine ${selected.deck} : le tempo change, la hauteur est conservée (Key Lock). ±${TEMPO_MATCH_MAX_PCT} %.`}
                  oninput={(e) => setPitch(selected.deck, Number((e.currentTarget as HTMLInputElement).value))}
                />
                {pitchPctOf(selected.deck) >= 0 ? '+' : ''}{pitchPctOf(selected.deck).toFixed(2)} % · {bpmOf(selected.deck).toFixed(1)} BPM
              </span>
            </div>
            <div class="eacts">
              <button
                class="ek brass"
                data-testid="sample-match-tempo"
                title={`Accorder la platine ${selected.deck} sur le tempo effectif de l’autre platine (±${TEMPO_MATCH_MAX_PCT} %)`}
                onclick={() => matchTempo(selected.deck)}
              ><span class="material-symbols-outlined eico" aria-hidden="true">sync_alt</span>ACCORDER SUR L’AUTRE PLATINE</button>
            </div>
            {#if selected.deck === 'B'}
              <div class="eacts">
                <span class="ecap">Référentiel : Platine A</span>
                <button class="ek" data-testid="sample-phase-minus" title="Reculer la phase de B d’un temps — B se cale sur A" onclick={() => mixerStore.nudgeDeckBPhaseBeats(-1)}>◀ 1 TEMPS</button>
                <button class="ek" data-testid="sample-phase-plus" title="Avancer la phase de B d’un temps — B se cale sur A" onclick={() => mixerStore.nudgeDeckBPhaseBeats(1)}>1 TEMPS ▶</button>
              </div>
            {/if}
            <span class="ehint">Le décalage de grille décale l’<b>écoute</b> de la platine (ms) ; « ANCRER ICI » prend la position courante comme premier temps fort. La phase de B se corrige en <b>temps</b> entiers : c’est le calage sur la platine A, prise comme référentiel.</span>
          </div>
          <div class="eblk">
            <span class="ehint">
              <b>Glisser-déposer</b> — attrapez un clip pour le déplacer sur l’axe ET d’une voie à l’autre :
              la ligne claire annonce la mesure d’atterrissage, l’aimant la cale.<br />
              <b>Poignées</b> de bord — rogner l’entrée ou la sortie sans déplacer le clip.<br />
              <b>✂ CISEAU</b> — un clic coupe le clip sous la lame (<b>COUPER AU CURSEUR</b>).<br />
              <b>← →</b> sur un clip sélectionné — décaler la forme d’onde d’un pas d’aimant (<b>Maj</b> = 4 pas).<br />
              <b>M / S</b> d’une voie — muet et solo portent sur tous ses clips.<br />
              <b>ESC</b> ferme l’éditeur, <b>ESPACE</b> écoute.
            </span>
          </div>
        {:else}
          <h3>Aucun clip sélectionné</h3>
          <div class="eblk">
            <span class="ehint">
              <b>AUTO-DÉCOUPER LES VOCAUX</b> détecte les phrases chantées de chaque platine et les pose en
              clips sur la voie voix — c’est le point de départ du montage.<br /><br />
              Ensuite : <b>glissez</b> un clip pour le placer, <b>tirez</b> ses bords pour le rogner,
              <b>coupez</b> au ciseau sous la lame. Un clip sélectionné ouvre son inspecteur ici.
            </span>
          </div>
        {/if}
      </aside>
    </div>

    {#if clipMenu}
      <!-- ALC-459 : menu d'un clip (clic droit) — position fixe, bornée à la fenêtre, refermée par
           Échap, par un clic extérieur ou par l'action elle-même. -->
      <div
        class="eclipmenu"
        data-testid="sample-clip-menu"
        role="menu"
        aria-label="Clip sélectionné"
        style="top:{clipMenu.y}px;left:{clipMenu.x}px"
      >
        <button type="button" role="menuitem" data-testid="sample-clipmenu-cut" onclick={() => clipMenuAction('cut')}>
          <span class="material-symbols-outlined eico" aria-hidden="true">content_cut</span>Couper ici
          <kbd>C</kbd>
        </button>
        <button type="button" role="menuitem" data-testid="sample-clipmenu-mute" onclick={() => clipMenuAction('mute')}>
          <span class="material-symbols-outlined eico" aria-hidden="true">volume_off</span>{selected?.muted ? 'Réactiver' : 'Muet'}
        </button>
        <button type="button" role="menuitem" data-testid="sample-clipmenu-loop" onclick={() => clipMenuAction('loop')}>
          <span class="material-symbols-outlined eico" aria-hidden="true">library_add</span>Boucler une fois
        </button>
        <button type="button" role="menuitem" data-testid="sample-clipmenu-align" onclick={() => clipMenuAction('align')}>
          <span class="material-symbols-outlined eico" aria-hidden="true">align_horizontal_left</span>Caler sur la voix
        </button>
        <button type="button" role="menuitem" data-testid="sample-clipmenu-zoom" onclick={() => clipMenuAction('zoom')}>
          <span class="material-symbols-outlined eico" aria-hidden="true">zoom_in</span>Zoomer sur ce clip
        </button>
        <button type="button" role="menuitem" data-testid="sample-clipmenu-preview" onclick={() => clipMenuAction('preview')}>
          <span class="material-symbols-outlined eico" aria-hidden="true">headphones</span>Pré-écouter
        </button>
      </div>
    {/if}

    {#if jsonOpen}
      <div class="ejsonwrap">
        <textarea readonly class="ejson" aria-label="Partition compilée (JSON)" data-testid="sample-json">{compiledJson}</textarea>
      </div>
    {/if}

    <!-- ─── 4. PIED ───────────────────────────────────────────────────────────────────────────── -->
    <footer class="efoot">
      <span class="esum" data-testid="sample-summary-foot">{lanes.length} voies · {clipCount} clips · {mutedCount} muette{mutedCount > 1 ? 's' : ''} · {totalBars} mesures · {baseScore ? 'en-tête de partition conservé' : 'nouvelle partition'}{#if pendingMutedClips} · <b class="eatt" data-testid="sample-pending-mutes">{pendingMutedClips} clip{pendingMutedClips > 1 ? 's' : ''} muet{pendingMutedClips > 1 ? 's' : ''} en attente d’application</b>{/if}</span>
      <span class="enote" data-testid="sample-keys" title="Tous les gestes : 1 FLÈCHE · 2 CISEAU · 3 CLONER · 4 MUET · 4 MUET · ESPACE lecture/pause · Alt+glisser = glissement interne · Maj+Clic au ciseau = coupe 4 registres · Ctrl+molette = zoom sous le curseur · Ctrl+Z annuler · Ctrl+Maj+Z rétablir · Ctrl+X couper · Ctrl+C copier · Ctrl+V coller · Ctrl+A tout · Ctrl+B / C = couper au curseur · Ctrl+D boucler dupliquer · double-clic = zoom sur le clip · Suppr retirer · M/S muet/solo de la voie sous le pointeur · ← → décaler · Maj+glisser = plage · Maj+← → = 4 pas · Échap fermer">1 FLÈCHE · 2 CISEAU · 3 CLONER · 4 MUET · C couper au curseur · clic droit = menu du clip (muet, boucle, caler, zoom) · Alt+glisser = glissement interne · double-clic = zoom · molette = défilement, Ctrl+molette = zoom · Espace = écouter/pause · Ctrl+Z annuler · Échap fermer</span>
      <span class="egrow"></span>
      <span class="esum">{compiled.timeline.length} repères</span>
    </footer>
  </div>
{/if}


<style>
  /* ══ ALC-437 — ÉDITEUR VOCAL & MONTAGE : vue plein écran ═══════════════════════════════════════
     Une seule échelle de densité (4 px), une seule famille de touches, un seul accent par zone.
     Le corps se partage la hauteur : les pistes grandissent, jamais un blanc sous la dernière. */
  .ed {
    position: fixed; inset: 0; z-index: 60;
    /* ALC-458 : DEUX barres seulement (40 + 32 px) et un pied mince (22 px). Budget mesuré sur les
       rangées CSS : 156 px de chrome, donc 612 px pour les pistes à 1366×768 (79,7 % de l'écran) et
       924 px à 1920×1080 (85,6 %) — contre ~40 % perdus par les sept rangées empilées d'avant. */
    display: grid; grid-template-rows: 40px 32px minmax(0, 1fr) auto 22px;
    /* ALC-456 : le cadre plein écran ne laisse RIEN déborder. Sans `overflow: hidden`, un panneau
       plus haut que sa cellule poussait son contenu hors du viewport et les voies du bas devenaient
       inatteignables (le défilement interne de `.elanes` n'était jamais atteint). */
    overflow: hidden;
    background: var(--color-surface, #17120f); color: var(--color-on-surface, #ece0da);
    font-size: 12px;
  }
  .ek {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
    border: 1px solid var(--color-outline-variant, #4f4539); border-radius: 5px;
    background: linear-gradient(180deg, #2b2522, #1b1613); color: var(--color-on-surface, #ece0da);
    font: 600 11px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: 0.06em;
    text-transform: uppercase; white-space: nowrap; cursor: pointer;
  }
  .ek:hover:not(:disabled) { filter: brightness(1.15); }
  .ek:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .ek:disabled { opacity: 0.45; cursor: not-allowed; }
  .ek.brass { border-color: rgba(237,191,122,.5); color: #edbf7a; }
  /* ALC-456 : la réinitialisation est un geste LARGE (elle efface tout le montage de l'éditeur) —
     ambre plus sourd que le laiton, pour la distinguer des commandes de travail voisines. */
  .ek.reset { border-color: rgba(224,168,96,.35); color: #e0a860; background: linear-gradient(180deg, #241d17, #1b1512); }
  .ek.reset:hover:not(:disabled) { border-color: rgba(224,168,96,.7); }
  .ek.oxblood { border-color: rgba(255,180,171,.4); color: var(--color-error, #ffb4ab); }
  .ek.hero { background: linear-gradient(180deg, #3a3027, #241c16); border-color: #edbf7a; color: #ffe6b8; }
  .eico { font-size: 15px; }

  .etransport { display: flex; align-items: center; gap: 10px; padding: 0 12px;
    background: linear-gradient(180deg, #2f2925, #201a17); border-bottom: 1px solid var(--color-outline-variant, #4f4539); }
  .ebrand { display: flex; flex-direction: column; gap: 1px; font-weight: 700; letter-spacing: .08em;
    color: #edbf7a; white-space: nowrap; }
  .ebrand small { font-size: 9px; font-weight: 500; letter-spacing: .16em; color: #9b8f80; }
  .eled { width: 8px; height: 8px; border-radius: 50%; background: currentColor; box-shadow: 0 0 6px currentColor; }
  .eclock { font: 700 15px/1 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums;
    color: #ffe6b8; white-space: nowrap; }
  .ex { width: 28px; height: 28px; border-radius: 5px; border: 1px solid var(--color-outline-variant, #4f4539);
    background: var(--color-surface-container-lowest, #120d0a); color: var(--color-on-surface-variant, #d2c4b4);
    cursor: pointer; font-size: 13px; line-height: 1; }

  /* ALC-455-7 : la rangée `overflow: hidden` ROGNAIT en silence les groupes de fin de ligne —
     les touches ALIGNER B SUR A-DÉBUT et CADRER B DANS [A-DÉBUT, A-FIN] tombaient à x≈2146 pour
     1920 px visibles (4836 px de contenu). Elle se REPLIE au lieu de rogner : rien ne disparaît. */
  .etools { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 8px; padding: 3px 12px; overflow: hidden; flex: none;
    background: var(--color-surface-container-low, #201a17); border-bottom: 1px solid var(--color-outline-variant, #4f4539); }
  .egrp { display: flex; align-items: center; gap: 6px; flex: 0 1 auto; min-width: 0; flex-wrap: wrap; }
  .esep { width: 1px; height: 20px; background: var(--color-outline-variant, #4f4539); flex: none; margin: 0 2px; }
  .ecap { font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .16em;
    text-transform: uppercase; color: #9b8f80; }
  .eseg { display: flex; border: 1px solid var(--color-outline-variant, #4f4539); border-radius: 5px; overflow: hidden; }
  .eseg button { display: inline-flex; align-items: center; justify-content: center; height: 26px; padding: 0 9px;
    border: 0; border-right: 1px solid rgba(79,69,57,.6); background: transparent;
    color: var(--color-on-surface-variant, #d2c4b4); font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace);
    cursor: pointer; white-space: nowrap; }
  .eseg button:last-child { border-right: 0; }
  .eseg button.on { background: linear-gradient(180deg, rgba(237,191,122,.28), rgba(237,191,122,.12));
    color: #ffe6b8; box-shadow: inset 0 0 0 1px rgba(237,191,122,.5); }
  .egrow { flex: 1; }

  /* ALC-456 : la ligne de la grille était dimensionnée `auto` — le panneau central grandissait donc
     avec son contenu au lieu d'être borné, et `.elanes` (flex: 1 / min-height: 0 / overflow: auto)
     n'avait jamais de hauteur à occuper : ses voies basses étaient ROGNÉES par le viewport, pas
     défilables. `minmax(0, 1fr)` la borne exactement à la cellule. */
  .ebody { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: minmax(0, 1fr);
    min-height: 0; overflow: hidden; }
  .eboard { display: flex; flex-direction: column; min-width: 0; min-height: 0;
    background: var(--color-surface-container-lowest, #120d0a); }
  .erulerrow { display: flex; height: 28px; flex: none; background: var(--color-surface-container-low, #201a17);
    border-bottom: 1px solid var(--color-outline-variant, #4f4539); }
  .elead { width: 268px; flex: none; display: flex; align-items: center; padding: 0 10px;
    font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .16em; text-transform: uppercase;
    color: #9b8f80; border-right: 1px solid var(--color-outline-variant, #4f4539); white-space: nowrap; overflow: hidden; }
  .eruler { flex: 1; position: relative; overflow: hidden; cursor: crosshair; }
  /* ALC-448 — PLAGE : un bandeau sur la règle ET sur chaque piste, transparent au pointeur (il ne mange
     aucun geste) ; les deux bornes sont nommées sur la règle, pour qu'on lise la plage sans la mesurer. */
  .esel {
    position: absolute; top: 0; bottom: 0; z-index: 4; pointer-events: none;
    background: color-mix(in srgb, #edbf7a 22%, transparent);
    border-left: 1px solid #edbf7a; border-right: 1px solid #edbf7a;
  }
  /* ALC-455 : repère de calage vocal — un trait continu sur la voie qui le porte, un drapeau lisible
     (DÉBUT / FIN / REPÈRE) au-dessus. z-index posé SOUS celui de la lame (la coupe reste prioritaire)
     et au-dessus des clips, sans jamais couvrir une forme d'onde : le trait ne fait qu'un pixel. */

  .eseltag {
    position: absolute; top: 1px; z-index: 5; pointer-events: none;
    font-size: 9px; font-variant-numeric: tabular-nums; color: #17120f; background: #edbf7a;
    padding: 0 3px; border-radius: 2px; white-space: nowrap;
  }
  .eseltag.end { transform: translateX(calc(-100% - 1px)); }
  /* ALC-449 — la GARDE : un passage où les deux voix chantent ensemble se voit sur la règle, et son
     infobulle nomme la plage et les deux clips — sinon on sait qu'il y a un défaut sans savoir lequel. */
  .econf {
    position: absolute; top: 0; bottom: 0; z-index: 6; pointer-events: none;
    background: repeating-linear-gradient(45deg, rgba(0, 163, 255, .35) 0 4px, rgba(16, 185, 129, .35) 4px 8px);
    border-left: 1px solid #00a3ff; border-right: 1px solid #10b981;
  }
  /* ALC-450 — les repères de section sur la règle : nommés, et lisibles sans mesurer la frise. */
  .esec {
    position: absolute; top: 18px; z-index: 3; pointer-events: none; white-space: nowrap;
    font-size: 9px; color: #17120f; background: #10b981; padding: 0 3px; border-radius: 2px;
    box-shadow: 0 0 0 1px rgba(23, 18, 15, .35);
  }
  .emagnet { font-size: 10px; color: #edbf7a; white-space: nowrap; }
  /* ALC-451 — DOSAGE : VU-mètres, volumes de platine et crossfader — les MÊMES commandes que le bando du mix. */
  .edoser { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; flex: none; padding: 3px 8px; background: var(--color-surface-container-low, #201a17); border-bottom: 1px solid var(--color-outline-variant, #4f4539); }
  .evu { display: flex; align-items: center; gap: 4px; font-size: 10px; }
  .evubar { display: inline-block; width: 70px; height: 8px; background: #17120f; border: 1px solid var(--color-outline-variant, #4f4539); border-radius: 2px; overflow: hidden; }
  .evubar i { display: block; height: 100%; background: linear-gradient(90deg, #3fb58a 0 70%, #edbf7a 70% 88%, #c0392b 88% 100%); }
  .evudb { width: 40px; color: var(--color-on-surface-variant, #b9aea0); }
  .evol { display: flex; align-items: center; gap: 4px; font-size: 10px; }
  .evol input[type='range'] { width: 90px; }
  .exfade { flex: 1; min-width: 260px; }
  .elivrer { flex: none; padding: 4px 8px; background: var(--color-surface-container-low, #201a17); border-bottom: 1px solid var(--color-outline-variant, #4f4539); }
  .elivrer > summary { cursor: pointer; font-size: 10px; letter-spacing: .06em; color: #edbf7a; }
  .eactions { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
  .enote2 { margin: 2px 0; font-size: 10px; color: var(--color-on-surface-variant, #b9aea0); }
  .evers { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 3px 0; }
  .econf2 { margin: 3px 0; font-size: 10px; }
  .ehead { margin: 2px 0; font-weight: 600; }
  .ehead.ok, b.ok { color: #10b981; }
  .ehead.ko, b.ko { color: #e0a05a; }
  .echeck { margin: 1px 0; color: var(--color-on-surface, #f3ece2); }
  .echeck.ko { color: #e0a05a; }
  .echeck.warn { color: #edbf7a; }
  .efindings { margin: 3px 0 3px 16px; padding: 0; font-size: 10px; color: var(--color-on-surface-variant, #b9aea0); }
  .efindings em { color: #edbf7a; font-style: normal; }
  .esheet, .eexport { display: flex; flex-wrap: wrap; gap: 14px; margin: 3px 0; font-size: 10px; }
  .ewarn { color: #edbf7a; }
  .ealign { flex: none; padding: 4px 8px; background: var(--color-surface-container-low, #201a17); border-bottom: 1px solid var(--color-outline-variant, #4f4539); }
  .ealign > summary { cursor: pointer; font-size: 10px; letter-spacing: .06em; color: #edbf7a; }
  .ealign table { border-collapse: collapse; margin-top: 4px; font-size: 10px; }
  .ealign th, .ealign td { padding: 1px 8px 1px 0; text-align: left; color: var(--color-on-surface, #f3ece2); }
  .ealign th { font-weight: 500; color: var(--color-on-surface-variant, #b9aea0); }
  .erisktext { display: flex; gap: 16px; margin: 3px 0 0; font-size: 10px; color: var(--color-on-surface-variant, #b9aea0); }
  .eans { font-size: 10px; font-variant-numeric: tabular-nums; color: var(--color-on-surface-variant, #b9aea0); white-space: nowrap; }
  .erange {
    display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex: none; padding: 4px 8px;
    background: color-mix(in srgb, #edbf7a 12%, var(--color-surface-container-low, #201a17));
    border-top: 1px solid color-mix(in srgb, #edbf7a 40%, transparent);
    border-bottom: 1px solid color-mix(in srgb, #edbf7a 40%, transparent);
  }
  .erangelbl { font-size: 11px; color: var(--color-on-surface, #f3ece2); white-space: nowrap; }
  /* ALC-463 : l'état « aucune plage » — une ligne, pas une barre grisée. */
  .erangeempty { margin: 0; padding: 8px 12px; font-size: 11px; line-height: 1.5;
    color: var(--color-on-surface-variant, #b9aea0); border-top: 1px solid rgba(79,69,57,.4); }
  .erangeempty b { color: #edbf7a; }
  /* ALC-457 : `fieldset` au lieu de `div` — sans bord ni marge par défaut, et hauteur indépendante du
     texte (libellé sur sa propre ligne). La barre ne bouge donc plus quand la sélection change. */
  fieldset.erange { border: 0; margin: 0; padding: 3px 8px; min-height: 30px; }
  .erangelbl { flex: 1 0 100%; }
  .etab { font-variant-numeric: tabular-nums; color: #edbf7a; }
  .enum, .echselect {
    width: 62px; height: 24px; font-size: 11px; font-variant-numeric: tabular-nums;
    color: var(--color-on-surface, #f3ece2); background: #17120f;
    border: 1px solid var(--color-outline-variant, #4f4539); border-radius: 3px; padding: 0 4px;
  }
  .echselect { width: 92px; }
  .eruler:focus-visible { outline: 2px solid #edbf7a; outline-offset: -2px; }
  .etick { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(201,162,74,.6); }
  /* ALC-458 : le trait de 4 mesures est DORÉ — l'œil trouve la phrase sans compter. */
  .etick[data-strong='true'] { background: #edbf7a; box-shadow: 0 0 4px rgba(237,191,122,.45); }
  .etick[data-strong='true'] i { color: #ffe6b8; }
  .etick i { position: absolute; top: 4px; left: 4px; font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace);
    font-style: normal; color: #cbbfa9; white-space: nowrap; }
  .etick.end i { left: auto; right: 4px; }
  .ebeat { position: absolute; top: 12px; bottom: 0; width: 1px; background: rgba(79,69,57,.4); }
  .erphrase { position: absolute; bottom: 1px; transform: translateX(-50%); padding: 0 3px; border-radius: 3px;
    font: 700 9px/1.4 var(--font-label-sm, ui-monospace, monospace); white-space: nowrap; pointer-events: auto;
    cursor: pointer; z-index: 4;
    background: rgba(16,185,129,.18); color: #7fe3bd; border: 1px solid rgba(16,185,129,.45); }
  .erphrase[data-d='B'] { background: rgba(0,163,255,.18); color: #a9dcff; border-color: rgba(0,163,255,.45); }
  .eblade { position: absolute; top: 0; bottom: 0; width: 1px; background: #ffe6b8;
    box-shadow: 0 0 6px rgba(255,230,184,.85); pointer-events: none; z-index: 5; }
  /* ALC-459 : au ciseau, la lame s'affirme (2 px, dorée) : on voit EXACTEMENT où la coupe tombera
     avant de cliquer, sur la règle comme sur les pistes. */
  .eblade.cut { width: 2px; background: #edbf7a; box-shadow: 0 0 8px rgba(237,191,122,.95); }
  .eplayline { position: absolute; top: 0; bottom: 0; width: 2px; background: #7fe3ff;
    box-shadow: 0 0 8px rgba(127, 227, 255, .85); pointer-events: none; z-index: 6; }
  .eplaytag { position: absolute; top: 1px; left: 3px; padding: 0 4px; border-radius: 3px; background: #06202b;
    border: 1px solid rgba(127, 227, 255, .7); color: #cdf3ff; white-space: nowrap;
    font: 700 9px/1.5 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
  /* ALC-445 : repères de la voix A — trait continu traversant toutes les voies (on le voit tomber sur B). */
  /* ALC-457 : guide de calage — une ligne POINTILLÉE discrète qui prolonge le repère de la VOIX A sur
     toute la hauteur des voies (chaque voie en dessine son segment à la même abscisse, d'où un trait
     continu jusqu'à la VOIX B). Un trait plein se confondait avec la grille de mesures. */
  .eguide { position: absolute; top: 0; bottom: 0; width: 1px; pointer-events: none; z-index: 3;
    background-image: repeating-linear-gradient(180deg, rgba(214,200,184,.5) 0 3px, transparent 3px 7px); }
  .eguide.end { background-image: repeating-linear-gradient(180deg, rgba(255,180,171,.42) 0 3px, transparent 3px 7px); }
  /* ALC-457-5 : le nom du repère n'est peint QUE sur la voie qui le porte. Répété sur les huit voies,
     il écrivait « VOIX A » sur les voies de B et brouillait le coin supérieur de chaque clip. */
  .eguide::after { content: none; }
  .erow[data-lane='A:vocals'] .eguide::after { content: attr(data-guide); position: absolute; top: 0; left: 2px;
    font: 700 9px/1.4 var(--font-label-sm, ui-monospace, monospace); color: #fff; opacity: .85; }
  .eplaylane { position: absolute; top: 0; bottom: 0; width: 2px; background: rgba(127, 227, 255, .8);
    pointer-events: none; z-index: 4; }
  .etip { position: absolute; top: 14px; left: 4px; padding: 0 4px; border-radius: 3px; background: #17120f;
    border: 1px solid rgba(255,230,184,.65); color: #ffe6b8;
    font: 700 9px/1.5 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums; white-space: nowrap; }

  .eribbon { display: flex; justify-content: space-between; align-items: center; height: 18px; flex: none; padding: 0 12px;
    background: var(--color-surface-container-low, #201a17); border-bottom: 1px solid var(--color-outline-variant, #4f4539);
    font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums;
    color: var(--color-on-surface-variant, #d2c4b4); }
  .eribbon b { color: #ffe6b8; font-weight: 700; }

  .elanes { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column;
    background: var(--color-surface-container-lowest, #120d0a); }
  .erow { display: flex; flex: 1 1 86px; min-height: 86px; border-bottom: 1px solid rgba(79,69,57,.5); }
  /* ALC-456 : une voie SANS clip n'a rien à montrer — elle ne réclame plus 86 px extensibles (qui,
     multipliés par les voies vides de B, chassaient les voies utiles hors du cadre) mais une bande
     fixe et compacte. Dès qu'un clip arrive, la voie reprend sa hauteur pleine. */
  /* ALC-456-6 : la bande figée de 46 px était PLUS BASSE que l'en-tête d'une voie (identité + console
     de 34 px + fader de gain) : l'en-tête débordait de 12,5 px et poussait le libellé de la voie hors
     de sa rangée. La bande se dimensionne désormais sur son CONTENU — compacte (jamais les 86 px
     extensibles d'une voie qui travaille), mais sans rien rogner. */
  .erow.evide { flex: 0 0 auto; min-height: 0; }
  .erow.evide .ehcell { padding-top: 2px; padding-bottom: 2px; }
  .erow.evocal { flex-grow: 2.3; }
  .ehcell { width: 268px; flex: none; display: flex; flex-direction: column; justify-content: center; align-items: stretch; gap: 3px; padding: 4px 8px 4px 10px;
    background: var(--color-surface-container-low, #201a17); border-right: 1px solid var(--color-outline-variant, #4f4539);
    position: sticky; left: 0; z-index: 4; }
  .echip { width: 16px; height: 16px; border-radius: 3px; display: grid; place-items: center; flex: none;
    font: 700 9px/1 var(--font-label-sm, ui-monospace, monospace); }
  .echip[data-d='A'] { background: rgba(16,185,129,.22); color: #cdf3e2; border: 1px solid rgba(52,211,153,.5); }
  .echip[data-d='B'] { background: rgba(0,163,255,.22); color: #cfe9ff; border: 1px solid rgba(108,196,255,.5); }
  .enm { flex: 1; font: 600 11px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .06em;
    text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* ══ ALC-442 : LA CONSOLE DE VOIE — quatre touches de taille réelle, avec enfoncement, LED et état écrit.
     Un bouton de console dit trois choses sans qu'on le lise : ce qu'il fait (lettre), s'il est ACTIF (LED
     allumée + couleur de bande) et ce que ça produit (le pavé MUET / SOLO à côté). ══ */
  .ehrow { display: flex; align-items: center; gap: 6px; min-width: 0; }
  /* ALC-461 : chevron de console de voie — 24 × 24 px (cible WCAG 2.2), la seule affordance
     permanente de l'en-tête quand la console est rangée. */
  .echev {
    display: inline-grid; place-items: center; width: 24px; height: 24px; padding: 0; flex: none;
    border: 1px solid rgba(79,69,57,.9); border-radius: 4px; background: transparent;
    color: #cbbfa9; cursor: pointer;
  }
  .echev:hover { color: #ffe6b8; border-color: #edbf7a; background: rgba(237,191,122,.12); }
  .echev:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .echev .eico { font-size: 16px; }
  .ehcell.ecompact { gap: 0; }
  .ehrow .ebadge { flex: none; }
  .echan { display: flex; align-items: center; gap: 5px; }
  .echanbtn {
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    flex: none;
    width: 34px; height: 34px; padding: 0; border-radius: 6px;
    border: 1px solid var(--color-outline-variant, #4f4539);
    background: linear-gradient(180deg, #38312c, #201a17);
    color: var(--color-on-surface-variant, #d2c4b4);
    font: 700 15px/1 var(--font-label-sm, ui-monospace, monospace);
    cursor: pointer;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, .06), 0 1px 2px rgba(0, 0, 0, .6);
  }
  .echanbtn:hover:not(:disabled) { filter: brightness(1.18); }
  .echanbtn:active:not(:disabled) { transform: translateY(1px); box-shadow: inset 0 2px 4px rgba(0, 0, 0, .7); }
  .echanbtn:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .echanbtn:disabled { opacity: .32; cursor: not-allowed; }
  .echanbtn.nav { font-size: 14px; color: #cbbfa9; }
  .echanbtn .eled { width: 9px; height: 9px; border-radius: 50%; background: #2a2420;
    border: 1px solid rgba(0, 0, 0, .6); flex: none; }
  /* M — muet : rouge de sécurité, comme un coupe-circuit de console */
  .echanbtn.mute.on { border-color: #ff8a73; color: #ffe2dc; background: linear-gradient(180deg, #96402f, #5d241c); }
  .echanbtn.mute.on .eled { background: #ff5f45; box-shadow: 0 0 7px #ff5f45; border-color: #ffb4a4; }
  /* S — solo : ambre de console, la couleur que les pupitres réservent à l'isolement */
  .echanbtn.solo.on { border-color: #edbf7a; color: #3a2b12; background: linear-gradient(180deg, #edbf7a, #c1913f); }
  .echanbtn.solo.on .eled { background: #fff3d6; box-shadow: 0 0 7px #ffe6b8; }
  .ebadge { font: 700 10px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .1em;
    padding: 4px 5px; border-radius: 4px; white-space: nowrap; }
  .ebadge.muet { background: rgba(255, 95, 69, .18); color: #ffb4a4; border: 1px solid rgba(255, 138, 115, .5); }
  .ebadge.sol { background: rgba(237, 191, 122, .2); color: #ffe6b8; border: 1px solid rgba(237, 191, 122, .55); }
  /* ALC-444 : fader de gain de la voie — la course est en dB (−24 … +6), l'unité unique du projet. */
  .egain { display: flex; align-items: center; gap: 6px; }
  .egainfader { flex: 1; min-width: 60px; accent-color: #edbf7a; height: 16px; cursor: ew-resize; }
  .egaindb { font: 700 10px/1 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums;
    color: var(--color-on-surface-variant, #d2c4b4); white-space: nowrap; min-width: 54px; text-align: right; }

  /* ALC-458 : GRILLE HIÉRARCHISÉE — trait doré toutes les 4 mesures, trait de mesure, et le temps
     fin quand le zoom le permet (`--pt`). Trois niveaux, une seule lecture verticale. */
  .elane { flex: 1; position: relative; overflow: hidden;
    background-image:
      repeating-linear-gradient(90deg, rgba(237,191,122,.34) 0 1px, transparent 1px var(--pa, 56px)),
      repeating-linear-gradient(90deg, rgba(201,162,74,.20) 0 1px, transparent 1px var(--pm, 14px)),
      repeating-linear-gradient(90deg, rgba(79,69,57,.28) 0 1px, transparent 1px var(--pm, 14px)),
      repeating-linear-gradient(90deg, rgba(79,69,57,.16) 0 1px, transparent 1px var(--pt, 3.5px)); }
  .erow:nth-child(even) .elane { background-color: rgba(32,26,23,.45); }
  .eempty { position: absolute; inset: 0; display: flex; align-items: center; gap: 8px; padding-left: 12px;
    color: #9b8f80; font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .08em;
    text-transform: uppercase; }

  .eclip { position: absolute; top: 4px; bottom: 4px; border-radius: 4px; overflow: hidden; cursor: grab; touch-action: none;
    border: 1px solid rgba(52,211,153,.55); background: linear-gradient(180deg, #1f4a3a, #16362b); color: #cdf3e2; }
  .eclip[data-d='B'] { border-color: rgba(108,196,255,.55); background: linear-gradient(180deg, #1b3247, #14273a); color: #cfe9ff; }
  .eclip.sel { outline: 2px solid #ffeec4; z-index: 3; }
  .eclip.muted { filter: saturate(.3); opacity: .72; border-style: dashed; }
  /* ALC-476 : muet du MONTAGE qui n'a pas encore atteint le son — hachures d'attente, bordure OR
     (la charte, #edbf7a) : on voit tout de suite que ce silence n'est pas encore dans l'audio. */
  .eclip.attente { border: 1px dashed #edbf7a; }
  .eatt { color: #edbf7a; font-weight: 600; }
  /* ALC-478 : badge STRETCH verrouillé — or de la charte, jamais pressable. */
  .estretch { display: inline-flex; align-items: center; gap: 3px; padding: 0 6px; height: 20px; border-radius: 4px;
    border: 1px solid #edbf7a55; color: #edbf7a; background: #edbf7a14; font: 700 9px/1 var(--font-label-sm, ui-monospace, monospace);
    letter-spacing: .08em; white-space: nowrap; font-variant-numeric: tabular-nums; cursor: default; }
  .eclip.muted::after {
    content: 'MUET'; position: absolute; inset: 0; z-index: 1;
    display: grid; place-items: center; letter-spacing: .14em;
    font: 700 10px/1 var(--font-label-sm, ui-monospace, monospace); color: rgba(255, 180, 164, .92);
    background-image: repeating-linear-gradient(45deg, rgba(0, 0, 0, .34) 0 7px, transparent 7px 14px);
  }
  .etag, .esrc, .efade, .emute { z-index: 2; }
  .eclip:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .eenv { position: absolute; inset: 0; width: 100%; height: 100%; opacity: .85; pointer-events: none; }
  /* ALC-458 : le tracé est un Canvas (deux couches). Les règles de palette restent ÉCRITES ici — elles
     documentent la charte (émeraude A / bleu B) et restent applicables à toute surimpression SVG. */
  :global(.eclip[data-d='A'] .eenv path) { fill: #10b981; fill-opacity: .5; stroke: #34d399; stroke-opacity: .9; stroke-width: .4; }
  :global(.eclip[data-d='B'] .eenv path) { fill: #00A3FF; fill-opacity: .45; stroke: #6cc4ff; stroke-opacity: .9; stroke-width: .4; }
  .eflat { position: absolute; left: 2px; right: 2px; top: 50%; border-top: 1px dashed rgba(207,243,226,.45); }
  /* ALC-459 : le libellé vit dans une BANDE FIXE de 14 px en haut du clip — il ne recouvre plus jamais
     la zone centrale où l'on attrape la forme d'onde, et il est transparent au pointeur. */
  .etag {
    position: absolute; left: 0; right: 0; top: 0; height: 14px; padding: 0 6px;
    font: 700 9px/14px var(--font-label-sm, ui-monospace, monospace); letter-spacing: .05em;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;
    color: #ecf8f1; background: linear-gradient(180deg, rgba(9,20,15,.72), rgba(9,20,15,.18));
    border-bottom: 1px solid rgba(255,255,255,.08);
  }
  .eclip[data-d='B'] .etag {
    color: #e8f4ff; background: linear-gradient(180deg, rgba(8,18,28,.72), rgba(8,18,28,.18));
  }
  .esrc { position: absolute; left: 7px; bottom: 4px; font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace);
    font-variant-numeric: tabular-nums; color: rgba(255,255,255,.7); white-space: nowrap; pointer-events: none; }
  .efade { position: absolute; right: 7px; bottom: 4px; font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace);
    font-variant-numeric: tabular-nums; color: #edcf9a; white-space: nowrap; pointer-events: none; }
  .emute { position: absolute; right: 5px; top: 4px; font-size: 13px; color: #edcf9a; }
  /* ALC-459 : poignées de rognage ÉLARGIES à 10 px et rendues VISIBLES au survol — on ne cherche plus
     un liseré de 3 px sur un clip de 20 px de large. Elles priment sur le glissement du corps. */
  .egrip { position: absolute; top: 14px; bottom: 0; width: 10px; cursor: ew-resize; z-index: 4; }
  .egrip.l { left: 0; border-left: 3px solid rgba(255,238,196,.85); }
  .egrip.r { right: 0; border-right: 3px solid rgba(255,238,196,.85); }
  .eclip:not(.sel) .egrip { opacity: .45; }
  .eclip:hover .egrip, .eclip.sel .egrip { opacity: 1; background: linear-gradient(90deg, rgba(255,238,196,.22), transparent 70%); }
  .eclip:hover .egrip.r { background: linear-gradient(270deg, rgba(255,238,196,.22), transparent 70%); }
  .eclip { cursor: grab; }
  .eclip:active { cursor: grabbing; }
  .edrop { position: absolute; top: 0; bottom: 0; width: 2px; background: #ffe6b8;
    box-shadow: 0 0 8px rgba(255,230,184,.9); pointer-events: none; z-index: 6; }
  .edrop::after { content: attr(data-at); position: absolute; top: 3px; left: 5px; padding: 1px 5px; border-radius: 3px;
    background: #17120f; border: 1px solid rgba(255,230,184,.65);
    font: 700 9px/1.4 var(--font-label-sm, ui-monospace, monospace); color: #ffe6b8; white-space: nowrap; }

  /* ALC-458 : TIROIR PRÉCISION — largeur 0 quand il est fermé (les pistes gardent TOUTE la largeur),
     296 px quand il est ouvert. La transition est coupée sous `prefers-reduced-motion`. */
  .einsp { width: 0; background: var(--color-surface-container-low, #201a17);
    border-left: 0 solid var(--color-outline-variant, #4f4539); visibility: hidden;
    display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .einsp.open { width: 296px; border-left-width: 1px; visibility: visible; overflow: auto; }
  .einsphead { display: flex; align-items: center; gap: 6px; padding: 6px 8px 6px 12px;
    border-bottom: 1px solid rgba(79,69,57,.5); position: sticky; top: 0; z-index: 2;
    background: var(--color-surface-container-low, #201a17); }
  .einspstate { font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .12em;
    color: #9b8f80; white-space: nowrap; }
  .ex.small { width: 22px; height: 22px; font-size: 11px; display: inline-grid; place-items: center; }
  .ex.small .eico { font-size: 16px; }
  .einsp h3 { margin: 0; padding: 10px 12px 8px; font: 700 10px/1 var(--font-label-sm, ui-monospace, monospace);
    letter-spacing: .16em; text-transform: uppercase; color: #edbf7a; }
  .eblk { border-top: 1px solid rgba(79,69,57,.5); padding: 9px 12px 11px; display: flex; flex-direction: column; gap: 7px; }
  .efield { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .efield > span:first-child { font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .1em;
    text-transform: uppercase; color: #9b8f80; white-space: nowrap; }
  .ev { display: inline-flex; align-items: center; gap: 4px; font: 700 11px/1 var(--font-label-sm, ui-monospace, monospace);
    font-variant-numeric: tabular-nums; color: var(--color-on-surface, #ece0da); white-space: nowrap; }
  .ein { height: 26px; width: 74px; padding: 0 8px; border-radius: 4px; border: 1px solid var(--color-outline-variant, #4f4539);
    background: var(--color-surface-container-lowest, #120d0a); color: var(--color-on-surface, #ece0da);
    font: 600 11px/1 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums; text-align: right; }
  .ein.ewide { width: 150px; text-align: left; }
  .eacts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .ehint { font-size: 11px; line-height: 1.5; color: var(--color-on-surface-variant, #d2c4b4); }
  .ehint b { color: #edbf7a; }

  .ejsonwrap { border-top: 1px solid var(--color-outline-variant, #4f4539); background: var(--color-surface-container-lowest, #120d0a); }
  .ejson { width: 100%; height: 132px; resize: vertical; border: 0; padding: 8px 12px; background: transparent;
    color: var(--color-on-surface-variant, #d2c4b4); font: 600 10px/1.5 var(--font-label-sm, ui-monospace, monospace); }

  /* ALC-455-7 : les libellés `white-space: nowrap` du pied (`min-content` = 1814 px) ÉLARGISSAIENT la
     colonne de la grille : à 1366×768 tout l'éditeur débordait de 448 px (inspecteur et fin de la barre
     d'outils hors écran, sans ascenseur). Le pied se REPLIE : la colonne tient dans la fenêtre. */
  .efoot { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; padding: 0 12px; border-top: 1px solid var(--color-outline-variant, #4f4539);
    background: linear-gradient(180deg, #201a17, #17120f); }
  .esum { font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums;
    color: var(--color-on-surface-variant, #d2c4b4); white-space: nowrap; }
  .enote { font-size: 11px; color: #9b8f80; white-space: nowrap; }
  .eavis { color: #ffe6b8; font-weight: 700; max-width: 46%; overflow: hidden; text-overflow: ellipsis;
    border-left: 2px solid #edbf7a; padding-left: 6px; white-space: nowrap; }
  /* ══ ALC-458 : PLAYLIST — barres, tiroir, groupes de platine, panoramique, poignées ═══════════════
     Une seule échelle : 22 px pour une commande de barre, 12 px pour une poignée, 296 px pour le
     tiroir. Aucun élément ne prend la hauteur des pistes. */
  .etip.live { position: static; display: inline-block; border-color: #edbf7a; background: #241d19; }
  .ebpm { font: 700 14px/1 var(--font-label-sm, ui-monospace, monospace); font-variant-numeric: tabular-nums;
    color: #ffe6b8; white-space: nowrap; }
  .ek.tiny { height: 22px; padding: 0 7px; font-size: 10px; }
  .ek.icon { padding: 0 7px; }
  .ek.on { background: linear-gradient(180deg, rgba(237,191,122,.3), rgba(237,191,122,.14));
    color: #ffe6b8; border-color: #edbf7a; }
  .eseg.big button { height: 26px; padding: 0 10px; gap: 5px; }
  .eseg.big .eico { font-size: 14px; }

  /* Menu unique des assistants : un panneau flottant, jamais une rangée de plus au-dessus des pistes. */
  .eai { position: relative; }
  .eai > summary {
    display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 10px; cursor: pointer;
    border: 1px solid rgba(237,191,122,.5); border-radius: 5px; color: #edbf7a;
    font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .1em; white-space: nowrap;
    list-style: none;
  }
  .eai > summary::-webkit-details-marker { display: none; }
  .eai[open] > summary { background: rgba(237,191,122,.16); }
  /* ALC-459 : le panneau est FIXÉ à la vue (coordonnées calculées depuis le rectangle du bouton) :
     `position: absolute` le faisait rogner par l'`overflow: hidden` de `.etools` — il ne restait que
     la hauteur de la barre, donc « le bouton ne fait rien ». */
  .eaibody {
    position: fixed; z-index: 2000; overflow-y: auto;
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 8px 10px;
    background: #241d19; border: 1px solid var(--color-outline-variant, #4f4539); border-radius: 6px;
    box-shadow: 0 18px 40px rgba(0,0,0,.72), 0 0 0 1px rgba(237,191,122,.18);
  }
  .eai > summary .eai-chev { margin-left: 2px; color: #9b8f80; }

  /* Barre de zoom panoramique : 20 px, au-dessus de la règle. */
  .epanrow { display: flex; align-items: center; height: 16px; flex: none; gap: 8px; padding-right: 8px;
    background: var(--color-surface-container-low, #201a17); border-bottom: 1px solid rgba(79,69,57,.6); }
  .epanlead { width: 268px; gap: 6px; height: 100%; padding: 0 8px; }
  .ealert {
    flex: 0 0 auto; display: flex; align-items: center; gap: 8px; height: 24px; padding: 0 10px;
    border-bottom: 1px solid rgba(248,113,113,.45); background: rgba(248,113,113,.12);
    color: #fecaca; font-size: 10px; white-space: nowrap; min-width: 0;
  }
  .ealert .eico { font-size: 14px; color: #f87171; }
  .ealerttxt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .ebadge.rouvert { border-color: rgba(237,191,122,.7); background: rgba(237,191,122,.14); color: #edbf7a; }
  .ebadge.partition { border-color: rgba(147,197,253,.6); background: rgba(59,130,246,.14); color: #93c5fd; }
  .ealert b { color: #fca5a5; font-weight: 700; }
  /* ALC-471 : un recalage n'est pas une alerte rouge — la charte, ton ambre. */
  .ealert.einfo { border-bottom-color: rgba(237,191,122,.45); background: rgba(237,191,122,.10); color: #f0d9b0; }
  .ealert.einfo .eico { color: #edbf7a; }
  .ealert.einfo b { color: #edbf7a; }
  .eratio {
    display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 6px; border-radius: 4px;
    border: 1px solid rgba(16,185,129,.5); background: rgba(16,185,129,.12); color: #6ee7b7;
    font: 700 9px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .08em; white-space: nowrap;
  }
  .eratio[data-playable='false'] { border-color: rgba(248,113,113,.55); background: rgba(248,113,113,.12); color: #fca5a5; }
  .eratio .eico { font-size: 13px; }
  .evzoom { flex: 0 0 auto; height: 18px; margin-right: 6px; }
  .evzoom button { min-width: 22px; height: 18px; padding: 0 4px; font-size: 9px; font-variant-numeric: tabular-nums; }
  .evzoom .ecap { font-size: 9px; color: var(--color-on-surface-variant, #a99a8c); }
  .evzoom button .eico { font-size: 12px; }
  .epan { flex: 1; position: relative; height: 14px; margin: 0 4px; border-radius: 3px;
    background: linear-gradient(180deg, #120d0a, #1b1512); border: 1px solid rgba(79,69,57,.7); }
  .epantrack { position: absolute; inset: 2px 0; pointer-events: none;
    background: repeating-linear-gradient(90deg, rgba(237,191,122,.16) 0 1px, transparent 1px 12px); }
  .epanwin { position: absolute; top: 1px; bottom: 1px; min-width: 10px; border-radius: 2px; cursor: grab;
    touch-action: none; background: linear-gradient(180deg, rgba(237,191,122,.34), rgba(237,191,122,.14));
    border: 1px solid #edbf7a; }
  .epanwin:focus-visible { outline: 2px solid #ffe6b8; outline-offset: 1px; }
  .epanhandle { position: absolute; top: 0; bottom: 0; width: 6px; cursor: ew-resize;
    background: rgba(255,230,184,.55); }
  .epanhandle.l { left: 0; border-radius: 2px 0 0 2px; }
  .epanhandle.r { right: 0; border-radius: 0 2px 2px 0; }

  /* En-tête de groupe de platine : 22 px, une seule ligne. */
  .edeck { display: flex; align-items: center; gap: 6px; flex: none; height: 20px; padding: 0 8px;
    background: linear-gradient(90deg, rgba(237,191,122,.12), transparent 55%);
    border-bottom: 1px solid rgba(79,69,57,.55); }
  .edeckbtn { display: inline-flex; align-items: center; gap: 4px; height: 18px; padding: 0 6px; cursor: pointer;
    border: 1px solid rgba(79,69,57,.9); border-radius: 4px; background: transparent; color: #edbf7a;
    font: 700 9px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .14em; white-space: nowrap; }
  .edeckbtn:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .edeckmeta, .edeckbpm { font: 600 9px/1 var(--font-label-sm, ui-monospace, monospace);
    color: #9b8f80; letter-spacing: .1em; white-space: nowrap; font-variant-numeric: tabular-nums; }
  /* ALC-476 : les deux tempos mesurés ne se confondent pas — émeraude pour A, bleu pour B (Venezia 1889). */
  .edeckbpm[data-bpm-deck='A'] { color: #10b981; }
  .edeckbpm[data-bpm-deck='B'] { color: #6cc4ff; }

  /* Piste INST du repli : trois bandes, aucune interaction tant que la platine est pliée. */
  .einst { flex: 0 0 auto; min-height: 44px; }
  .epartition { border-top: 0; }
  .einshint { font-size: 9px; line-height: 1.25; color: #9b8f80; letter-spacing: .04em; text-transform: none; }
  .eband { position: absolute; top: 7px; bottom: 7px; border-radius: 3px; pointer-events: none;
    background: repeating-linear-gradient(135deg, rgba(52,211,153,.34) 0 4px, rgba(16,185,129,.20) 4px 8px);
    border: 1px solid rgba(52,211,153,.55); }
  .eband[data-stem='bass'] {
    background: repeating-linear-gradient(135deg, rgba(147,197,253,.32) 0 4px, rgba(59,130,246,.18) 4px 8px);
    border-color: rgba(147,197,253,.55); }
  .eband[data-stem='other'] {
    background: repeating-linear-gradient(135deg, rgba(237,191,122,.30) 0 4px, rgba(224,168,96,.16) 4px 8px);
    border-color: rgba(237,191,122,.5); }

  /* Poignées de fondu (coins supérieurs) et courbe en surimpression. */
  .efadegrip { position: absolute; top: 0; width: 12px; height: 12px; cursor: ew-resize; z-index: 3;
    background: #edbf7a; opacity: .9; }
  .efadegrip.in { left: 0; clip-path: polygon(0 0, 100% 0, 0 100%); }
  .efadegrip.out { right: 0; clip-path: polygon(100% 0, 100% 100%, 0 0); }
  .efadegrip:hover { box-shadow: 0 0 6px rgba(255,230,184,.9); }
  .efadecurve { position: absolute; top: 0; bottom: 0; pointer-events: none; z-index: 2;
    background: linear-gradient(90deg, rgba(18,13,10,.6), transparent); }
  .efadecurve.out { right: 0; background: linear-gradient(270deg, rgba(18,13,10,.6), transparent); }
  .eclip .eenv { z-index: 1; }
  .eclip .etag, .eclip .esrc, .eclip .efade, .eclip .emute { z-index: 2; }

  /* Le tiroir range ses blocs en colonne : VU, volumes, crossfader, DOSER/VALIDER/LIVRER, ALIGNEMENT,
     et la barre de PLAGE (toujours montée, désactivée sans plage). */
  .einsp { transition: width .16s ease; }
  .einsp .edoser { flex-direction: column; align-items: stretch; gap: 6px; }
  .einsp .evol input[type='range'] { width: 130px; }
  .einsp .exfade { min-width: 0; }
  .einsp .elivrer, .einsp .ealign { border-bottom: 1px solid rgba(79,69,57,.5); }
  .einsp .ealign table { font-size: 9px; }
  .einsp .erange { border-radius: 0; }
  .einsp h3 { padding: 8px 12px 6px; }

  /* ALC-459 : menu contextuel d'un clip — même famille que le panneau des assistants (fixe, borné). */
  .eclipmenu {
    position: fixed; z-index: 2100; width: 224px; display: flex; flex-direction: column; gap: 1px;
    padding: 4px; background: #241d19; border: 1px solid var(--color-outline-variant, #4f4539);
    border-radius: 6px; box-shadow: 0 18px 40px rgba(0,0,0,.72), 0 0 0 1px rgba(237,191,122,.16);
  }
  .eclipmenu button {
    display: flex; align-items: center; gap: 8px; height: 26px; padding: 0 8px; width: 100%;
    border: 0; border-radius: 4px; background: transparent; cursor: pointer; text-align: left;
    color: var(--color-on-surface, #ece0da);
    font: 600 10px/1 var(--font-label-sm, ui-monospace, monospace); letter-spacing: .08em;
    text-transform: uppercase; white-space: nowrap;
  }
  .eclipmenu button:hover { background: rgba(237,191,122,.16); color: #ffe6b8; }
  .eclipmenu button:focus-visible { outline: 2px solid #edbf7a; outline-offset: -2px; }
  .eclipmenu kbd {
    margin-left: auto; padding: 0 4px; border-radius: 3px; border: 1px solid rgba(79,69,57,.9);
    background: #17120f; color: #9b8f80; font: 600 9px/1.5 var(--font-label-sm, ui-monospace, monospace);
  }
  .eclipmenu .eico { font-size: 15px; color: #edbf7a; }

  @media (prefers-reduced-motion: reduce) {
    .ek:hover:not(:disabled) { filter: none; }
    .eclip:hover { filter: none; }
  }
</style>