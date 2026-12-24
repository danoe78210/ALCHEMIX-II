<script lang="ts">
  import { mixerStore, formatTime, type DeckId } from '$lib/stores/mixer.svelte';
  // ALC-351 : seul le réglage IA (tune) reste dans le Beatgrid ; génération/lecture de partition → 03 • ORGUE.
    import { openChefAiModal } from '$lib/stores/chefAi.svelte';
  import {
  vocalPhraseEnvelope,
  composeSelectedStemsEnvelope,
  stemActive,
  bothVocalsActive,
  detectActiveVocalZoneAt,
  resolveMashupRoles,
  computeOstVocalMashupPlan,
  computeContinuousOstMashupPlan,
} from '$lib/audio/stemMix';
  // ALC-202-1/2 : module pur des repères de mesures / temps (clés strictement uniques, mesures >= 1).
  import { measuresFor as gridMeasuresFor, beatsFor as gridBeatsFor } from '$lib/utils/beatgrid';
import { getEffectiveSegmentBpm, getActiveKeyPointAtTime } from '$lib/utils/beatgridTelemetry'; // ALC-224
import { formatMixClock } from '$lib/utils/wavEncoder'; // ALC-226 : Timer global + REC mashup
import { Metronome } from '$lib/audio/metronome'; // ALC-469 : CLIC de travail (même loi que l'éditeur)
import { splitKeyMatch } from '$lib/utils/keySplitMatch'; // ALC-470 : calculateur de tonalité répartie
import { onDestroy } from 'svelte';
import { untrack } from 'svelte';
// ALC-ribbon : ruban fluide (Bézier + trame dot-matrix) des deux platines principales.
import { sampleFluidRibbonNodes, drawFluidEnergyRibbon } from '$lib/utils/fluidRibbonRenderer';
import VzKey from './VzKey.svelte'; // ALC-230 : primitive mécanique du pupitre
// ALC-435 : les libellés de la barre de transport (LECTURE / PAUSE / ARRÊT) viennent du dictionnaire.
import { UI_LABELS } from '$lib/utils/uiLabels';
import { tempoVerdict, splitPitchMatch } from '$lib/utils/tempo'; // ALC-466 : verdict de ratio · ALC-469 : pitch réparti
// ALC-432 : éditeur d'échantillons non destructif (découpe / ordonnancement des stems).
import SampleEditorModal from './SampleEditorModal.svelte';

  // ALC-197 : « Ruban d'Arrangement Musical » — partition visuelle 2 rubans empilés (Venezia 1889).
  const WAVE_W = 640;
  // ALC-275-4 : position CSS (px) de la ligne médiane de référence = BPM global de la piste.
  // La courbe TEMPO place y=23 (SVG viewBox 48) quand bpm == ref → 23 × 44px / 48 ≈ 21,1 px.
  const TEL_BPM_REF_Y = Number(((23 / 48) * 44).toFixed(1));
  const CUES = ['INTRO', 'DROP', 'ACAP', 'OUTRO'];
  const LOOPS = [0.5, 1, 4, 8, 16];

  let target = $state<DeckId>('A');
  let zoom = $state<number>(16);
  const ZOOMS = [4, 8, 16] as const;
  let startPosA = $state(0);
  let startPosB = $state(0);
  let startSaved = $state(false);

  // ALC-219 : confirmations visuelles temporaires (reset stems / alignement tempo-phase).
  let resetFlash = $state(false);
  let alignedFlash = $state(false);
  let _flashA = 0;
  let _flashB = 0;
  function flashReset() {
    resetFlash = true;
    const n = ++_flashA;
    window.setTimeout(() => { if (n === _flashA) resetFlash = false; }, 1600);
  }
  function flashConfirm() {
    alignedFlash = true;
    const n = ++_flashB;
    window.setTimeout(() => { if (n === _flashB) alignedFlash = false; }, 1600);
  }

  // ALC-299 : pupitre bas scindé en 2 onglets — Mashup & IA (défaut) | Cues & Loops.
  let pupitreTab = $state<'mashup' | 'cues'>('mashup');
  // ALC-299 : sous-courbes COURBE TEMPO/CLÉ repliées par défaut — les rubans A et B restent proches.
  let courbeVisible = $state(false);
  /** Re-cliquer l'onglet actif replie les sous-courbes ; sinon on bascule TEMPO/CLÉ et on déplie. */
  function toggleCourbeTelemetry(mode: 'tempo' | 'key') {
    if (courbeVisible && mixerStore.beatgridTelemetryMode === mode) {
      courbeVisible = false;
      return;
    }
    mixerStore.setBeatgridTelemetryMode(mode);
    courbeVisible = true;
  }
  const deckOf = (id: DeckId) => mixerStore.getDeck(id);
  const effBpmOf = (id: DeckId) => (id === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB) || 120;

  // ALC-200-1 : toutes les valeurs temps/grille sont protégées (NaN/Infinity/≤0 → repli sûr).
  const SAFEBEAT = 0.5;
  const beatOf = (id: DeckId) => {
    try {
      const b = effBpmOf(id) || 120;
      const g = deckOf(id).gridOctave || 1;
      const v = 60 / ((b * g) || b || 1);
      return v > 0 && Number.isFinite(v) ? v : SAFEBEAT;
    } catch { return SAFEBEAT; }
  };
  const beatSecA = $derived.by(() => beatOf('A'));
  const beatSecB = $derived.by(() => beatOf('B'));
  const strideOf = (id: DeckId) => {
    try {
      const s = WAVE_W / ((zoom * 4 * beatOf(id)) || 1);
      return s > 0 && Number.isFinite(s) ? s : WAVE_W;
    } catch { return WAVE_W; }
  };
  const strideA = $derived.by(() => strideOf('A'));
  const strideB = $derived.by(() => strideOf('B'));
  const playheadOf = (id: DeckId) => {
    try {
      const v = deckOf(id).elapsedSeconds - (deckOf(id).gridOffsetMs || 0) / 1000;
      return Number.isFinite(v) ? v : 0;
    } catch { return 0; }
  };
  const playheadA = $derived.by(() => playheadOf('A'));
  const playheadB = $derived.by(() => playheadOf('B'));

  const anyPlaying = $derived(
    mixerStore.deckA.transport === 'playing' || mixerStore.deckB.transport === 'playing'
  );

  // ALC-222 / ALC-333 : collision vocale — les deux platines portent une voix en lecture. Une piste
  // « (vocal only) » chante sans jamais avoir `stemsStatus === 'ready'` : elle est reconnue comme voix.
  const anyVocalActive = $derived(
    anyPlaying &&
      bothVocalsActive(
        mixerStore.deckA.stemsStatus,
        mixerStore.deckB.stemsStatus,
        mixerStore.deckA.stemMutes,
        mixerStore.deckB.stemMutes,
        { aVocalOnly: mixerStore.deckIsVocalOnly('A'), bVocalOnly: mixerStore.deckIsVocalOnly('B') }
      )
  );

  // ALC-222 : tête de lecture fluide — rAF 60 fps dès que `anyPlaying` (démarrage immédiat à t=0,
  // plus aucune latence du ticker 200 ms ; la boucle est coupée dès que plus rien ne joue).
  $effect(() => {
    if (!anyPlaying) return;
    let raf = 0;
    const tick = () => {
      if (mixerStore.deckA.transport === 'playing') {
        const p = mixerStore.getPlayer('A');
        if (p) mixerStore.syncPlayback('A', p.position, 0);
      }
      if (mixerStore.deckB.transport === 'playing') {
        const p = mixerStore.getPlayer('B');
        if (p) mixerStore.syncPlayback('B', p.position, 0);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  });

  // ALC-222 : AUTO VOIX — coupe la VOIX de B pendant une phrase chantée de A, la rétablit en instrumental.
  let autoBMuted = $state(false);
  $effect(() => {
    const armed = mixerStore.mashupLaunchState.mode === 'auto-vocal-wait';
    if (!armed || mixerStore.deckA.transport !== 'playing') {
      if (autoBMuted) {
        autoBMuted = false;
        if (mixerStore.deckB.stemMutes.vocals) mixerStore.toggleStemMute('B', 'vocals');
      }
      return;
    }
    const env = vocalEnv('A');
    const d = deckOf('A');
    const at = mixerStore.deckA.elapsedSeconds; // re-déclenchement réactif à la lecture
    if (!env || !d || !(d.durationSeconds > 0)) return;
    const active = detectActiveVocalZoneAt(env, d.durationSeconds, Math.max(0, at));
    if (active && !mixerStore.deckB.stemMutes.vocals) {
      autoBMuted = true;
      mixerStore.toggleStemMute('B', 'vocals');
    } else if (!active && autoBMuted && mixerStore.deckB.stemMutes.vocals) {
      autoBMuted = false;
      mixerStore.toggleStemMute('B', 'vocals');
    }
  });

  // ALC-224 : télémétrie (COURBE TEMPO / CLÉ) — données dérivées des segments sonores + position.
  const segsOf = (id: DeckId) =>
    (id === 'A' ? mixerStore.deckSegmentsA : mixerStore.deckSegmentsB) || [];
  const effPlaybackOf = (id: DeckId) => {
    const d = deckOf(id);
    return Number((1 + (d?.pitchPercent || 0) / 100).toFixed(4)) || 1;
  };
  const pxTimeOf = (id: DeckId, px: number) => {
    const ph = id === 'A' ? playheadA : playheadB;
    const stride = id === 'A' ? strideA : strideB || WAVE_W;
    return ph + (px - WAVE_W / 2) / (stride || 1);
  };
  const segAtTime = (id: DeckId, t: number) => {
    const segs = segsOf(id);
    if (!segs.length) return null;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (t >= s.startSec && t < s.endSec) return s;
    }
    return segs[segs.length - 1] || null;
  };
  const refMeanBpm = (_id: DeckId): number => {
    // ALC-275-4 : la référence de la courbe TEMPO est le BPM GLOBAL effectif de la piste
    // (jamais la moyenne des segments, qui créait l'effet « yoyo » en dérivant avec eux).
    return effBpmOf(_id);
  };
  const currentBpmTele = (id: DeckId): number => {
    const s = segAtTime(id, id === 'A' ? playheadA : playheadB);
    const g = effBpmOf(id);
    return s ? getEffectiveSegmentBpm(s.localBpm, g, effPlaybackOf(id)) : g;
  };
  const currentKeyTele = (id: DeckId) =>
    getActiveKeyPointAtTime(segsOf(id), id === 'A' ? playheadA : playheadB, deckOf(id).camelotKey);
  const keyConflictReal = $derived.by(() => {
    if (!mixerStore.deckA.filePath || !mixerStore.deckB.filePath) return false;
    const a = currentKeyTele('A');
    const b = currentKeyTele('B');
    if (!a.num || !b.num) return false;
    const ring = Math.min(Math.abs(a.num - b.num), 12 - Math.abs(a.num - b.num));
    return a.num === b.num ? 1 > 1 : ring > 1; // dissonant (> 1 quinte) à l'instant joué
  });
  const telPoly = (id: DeckId): string => {
    const segs = segsOf(id);
    const g = effBpmOf(id);
    const pr = effPlaybackOf(id);
    const pts: string[] = [];
    if (mixerStore.beatgridTelemetryMode === 'tempo') {
      const ref = refMeanBpm(id);
      for (let px = 0; px <= WAVE_W; px += 6) {
        const s = segAtTime(id, pxTimeOf(id, px));
        const bpm = s ? getEffectiveSegmentBpm(s.localBpm, g, pr) : ref;
        const y = 23 - Math.max(-22, Math.min(22, (bpm - ref) * 5)); // ±4 BPM ≈ ±20 px
        pts.push(`${px},${Math.round(y)}`);
      }
    } else {
      for (let px = 0; px <= WAVE_W; px += 6) {
        const k = getActiveKeyPointAtTime(segs, pxTimeOf(id, px), deckOf(id).camelotKey);
        const y = 23 - (k.num != null ? (k.num - 1) * 3.6 : 0);
        pts.push(`${px},${Math.round(Math.max(0, Math.min(46, y)))}`);
      }
    }
    return pts.join(' ');
  };
  const telModeLabel = $derived(
    mixerStore.beatgridTelemetryMode === 'tempo' ? 'COURBE TEMPO' : 'COURBE CLÉ'
  );
  const bandDim = (id: DeckId): number => {
    const d = deckOf(id);
    const playing = d?.transport === 'playing';
    const cf = (mixerStore.crossfader ?? 50) / 100;
    const dim = id === 'A' ? cf : 1 - cf;
    return playing ? Math.max(0.35, 0.55 + dim * 0.45) : 0.45;
  };
  // ALC-228 : mode du pilote automatique AUTO-MASHUP STUDIO.
  let autoMashupMode: 'instA_vocB' | 'vocA_instB' = $state('instA_vocB');

  // ── ALC-230 : état du pupitre — touches, verrouillage, disabled + raisons ────────────────
  const bothLoaded = $derived(!!mixerStore.deckA.filePath && !!mixerStore.deckB.filePath);
  const needAB = $derived(!bothLoaded);
  /** ALC-466 : la même loi que l'éditeur — un seul verdict de ratio dans toute l'application. */
  const tempoNow = $derived(tempoVerdict({
    bpmA: mixerStore.effectiveBpmA,
    bpmB: mixerStore.effectiveBpmB,
  }));
  /**
   * ALC-469 — MÉTHODE ULTIME (SkyLab / ZahraneSound / NA7HANMUSIC), appliquée au Beatgrid :
   *   · PITCH RÉPARTI — la correction de tempo se partage entre A et B au lieu de peser sur B seule
   *     (÷2 de transposition) ;
   *   · ÷2 / ×2 par platine — le demi-temps de ZahraneSound (« 162 ÷2 = 81 »), Key Lock compris ;
   *   · CLIC de travail — « le truc qui m'aide le plus » chez SkyLab : on pose la voix sur la grille
   *     au métronome, pas à l'oreille.
   */
  const pitchSplit = $derived(splitPitchMatch({
    bpmA: mixerStore.effectiveBpmA,
    bpmB: mixerStore.effectiveBpmB,
  }));

  /**
   * ALC-470 — CALCULATEUR DE TONALITÉ RÉPARTIE (Méthode Ultime, NA7HANMUSIC) : au lieu de faire porter
   * trois demi-tons à une seule platine, on partage. Lecture seule : le moteur ne pose pas encore une
   * transposition choisie (le Key Lock compense la vitesse, il ne transpose pas à la demande), donc la
   * vue DIT quoi faire en demi-tons et en cents, sans promettre un bouton qui n'existe pas.
   */
  const keySplit = $derived(splitKeyMatch({
    camelotA: mixerStore.deckA.camelotKey,
    camelotB: mixerStore.deckB.camelotKey,
  }));

  /** Applique la répartition calculée : deux corrections au lieu d'une. */
  function applySplitPitch(): void {
    if (needAB) return;
    mixerStore.setDeckPitch('A', pitchSplit.pitchA);
    mixerStore.setDeckPitch('B', pitchSplit.pitchB);
    flashConfirm();
    pitchNote = pitchSplit.transparent
      ? `Pitch réparti : A ${pitchSplit.pitchA >= 0 ? '+' : ''}${pitchSplit.pitchA} % / B ${pitchSplit.pitchB >= 0 ? '+' : ''}${pitchSplit.pitchB} %.`
      : `Pitch réparti appliqué MALGRÉ le seuil : ${Math.abs(pitchSplit.pitchA)} % par platine — la voix change de hauteur.`;
  }

  let pitchNote = $state<string | null>(null);

  /** Demi-temps / double-temps d'UNE platine (Key Lock : la hauteur ne suit pas le tempo). */
  function foldDeckTempo(id: DeckId, half: boolean): void {
    const base = id === 'A' ? mixerStore.deckA.baseBpm : mixerStore.deckB.baseBpm;
    if (!(base > 0)) return;
    mixerStore.setDeckPitch(id, half ? -50 : 100);
    pitchNote = `Platine ${id} ${half ? '÷2' : '×2'} : lecture à ${half ? '0,5' : '2'}× (${base.toFixed(1)} BPM → ${(base * (half ? 0.5 : 2)).toFixed(1)} BPM), hauteur conservée.`;
  }

  // ── CLIC de travail : métronome WebAudio, jamais dans le mix ni dans l'export ----------------
  const metronome = new Metronome();
  let clicOn = $state(false);
  // ALC-479 (v3) : le CLIC bat sur l'HORLOGE MAÎTRE — la même que la grille, le compteur et la tête.
  const clicBpm = $derived(mixerStore.masterBpmNow);

  function toggleClic(): void {
    clicOn = !clicOn;
    if (!clicOn) {
      metronome.stop();
      pitchNote = null;
      return;
    }
    const barSeconds = (60 / clicBpm) * 4;
    const pos = barSeconds > 0 ? mixerStore.deckA.elapsedSeconds % barSeconds : 0;
    if (!metronome.start(barSeconds, pos)) {
      clicOn = false;
      pitchNote = 'CLIC indisponible : le moteur audio n’est pas encore ouvert sur cette machine.';
      return;
    }
    pitchNote = `CLIC lancé sur ${clicBpm.toFixed(1)} BPM — 1000 Hz sur le temps 1, 750 Hz sur les temps 2 à 4. Il ne part jamais dans le mix.`;
  }

  onDestroy(() => {
    metronome.stop();
    metronome.dispose();
  });

  const mashRunning = $derived(mixerStore.autoMashupPipelineState.running);
  const mashProgress = $derived(
    mixerStore.autoMashupPipelineState.totalSteps > 0
      ? Math.min(1, mixerStore.autoMashupPipelineState.stepIndex / mixerStore.autoMashupPipelineState.totalSteps)
      : 0
  );
  // ALC-435 : plus de touche « LANCER A + B » locale — l'état du transport vient de la barre unique
  // (`mixerStore.mashupTransportState`), donc une seule vérité pour la coche et la LED d'état.
  // Cue « recallé / en lecture » : platine en lecture à moins de 0,5 s de la position du repère.
  const cuePlaying = (id: DeckId, i: number) => {
    const d = mixerStore.getDeck(id);
    const t = d.hotCues[i];
    return t >= 0 && d.transport === 'playing' && d.durationSeconds > 0 && Math.abs(d.elapsedSeconds - t) < 0.5;
  };
  const cueTime = (id: DeckId, i: number): string => {
    const v = mixerStore.getDeck(id).hotCues[i];
    return v >= 0 ? formatTime(v) : '';
  };
  // Ancres « REQUIERT A + B » stables référencées par aria-describedby des touches désactivées.
  const reqAbPreparer = 'vz-req-01';
  const reqAbJouer = 'vz-req-02';
  const reqAbMashup = 'vz-req-03';

  /**
   * ALC-314 : tiroir « Outils avancés » — FERMÉ par défaut. Le parcours guidé en 3 étapes couvre le
   * besoin du débutant ; les commandes expertes ne sont plus exposées en permanence et ne volent plus
   * la hauteur verticale du Rouleau de Partition.
   */
  let arrAdvOpen = $state(false);
  // ALC-432 : fenêtre d'édition des samples (surcouche — la hauteur de la console ne bouge pas).
  let sampleEditorOpen = $state(false);

  /** ALC-435 : la frappe dans un champ de SAISIE n'est jamais un raccourci de transport. */
  function isTypingTarget(node: EventTarget | null): boolean {
    const el = node as HTMLElement | null;
    if (!el) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true;
  }

  /**
   * Échap referme le tiroir (puis la zone de collage) — confort clavier, jamais de piège de focus.
   * ALC-435 : ESPACE = ▶ LECTURE / ❚❚ PAUSE sur la même touche unique que la barre de transport
   * (`toggleMashupPlayPause`), y compris quand la partition joue ; la barre d'espace reste un
   * CARACTÈRE dans un champ de saisie (garde `isTypingTarget`).
   */
  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (arrAdvOpen) {
        arrAdvOpen = false;
        e.preventDefault();
      }
      return;
    }
    if ((e.key === ' ' || e.key === 'Spacebar') && !isTypingTarget(e.target)) {
      e.preventDefault();
      void mixerStore.toggleMashupPlayPause();
    }
  }

  // ALC-231 : repères visuels OST — entrée voix + climax + montée orchestrale (waveform platinne inst).
  const EMPTY_VEC = new Float32Array(0);
  const ostClimaxMarker = $derived.by(() => {
    if (mixerStore.mashupStyleProfile !== 'ost-cinema') return null;
    const roles = resolveMashupRoles(mixerStore.deckA, mixerStore.deckB);
    const ostId = roles.instDeck;
    const ost = mixerStore.getDeck(ostId);
    const pOst = mixerStore.getPlayer(ostId);
    const pVoc = mixerStore.getPlayer(roles.vocalDeck);
    const oEnv = pOst?.getStemEnvelopes();
    const vEnv = pVoc?.getStemEnvelopes()?.vocals;
    if (!oEnv || !vEnv || !vEnv.length || !(ost.durationSeconds > 0)) return null;
    const bpm = ostId === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB;
    const vocDeck = mixerStore.getDeck(roles.vocalDeck);
    const plan = computeOstVocalMashupPlan(
      {
        other: oEnv.other ?? EMPTY_VEC,
        drums: oEnv.drums ?? EMPTY_VEC,
        vocals: oEnv.vocals ?? EMPTY_VEC,
        durationSeconds: ost.durationSeconds,
        bpm,
        gridOffsetMs: ost.gridOffsetMs,
      },
      {
        vocals: vEnv,
        durationSeconds: vocDeck.durationSeconds,
        bpm,
        gridOffsetMs: vocDeck.gridOffsetMs,
      }
    );
    return { ostId, climaxSeconds: plan.climaxSeconds, ostEntrySeconds: plan.ostEntrySeconds, vocalChorusSeconds: plan.vocalChorusSeconds, vocalVerseSeconds: plan.vocalVerseSeconds };
  });
  const ostMarkersVisible = (id: DeckId) => !!ostClimaxMarker && ostClimaxMarker.ostId === id;
  const ostDuckingActive = $derived(
    mixerStore.mashupStyleProfile === 'ost-cinema' &&
      (mixerStore.deckA.transport === 'playing' || mixerStore.deckB.transport === 'playing')
  );
  const markerXA = $derived.by(() => {
    if (!ostClimaxMarker || ostClimaxMarker.ostId !== 'A') return null;
    const entry = WAVE_W / 2 + (ostClimaxMarker.ostEntrySeconds - playheadA) * strideA;
    const climax = WAVE_W / 2 + (ostClimaxMarker.climaxSeconds - playheadA) * strideA;
    const lo = Math.max(0, Math.min(entry, climax));
    const hi = Math.min(WAVE_W, Math.max(entry, climax));
    return { entry, climax, zoneLeft: lo, zoneWidth: Math.max(0, hi - lo) };
  });
  const markerXB = $derived.by(() => {
    if (!ostClimaxMarker || ostClimaxMarker.ostId !== 'B') return null;
    const entry = WAVE_W / 2 + (ostClimaxMarker.ostEntrySeconds - playheadB) * strideB;
    const climax = WAVE_W / 2 + (ostClimaxMarker.climaxSeconds - playheadB) * strideB;
    const lo = Math.max(0, Math.min(entry, climax));
    const hi = Math.min(WAVE_W, Math.max(entry, climax));
    return { entry, climax, zoneLeft: lo, zoneWidth: Math.max(0, hi - lo) };
  });
// ALC-238-3 : plan Phrase-Synced du vocal — tranches fines (PHRASE N) + Orchestral Breathing Windows.
  // ALC-246-3 : repères MACRO uniquement — computeContinuousOstMashupPlan (Beatmatch verrouillé +
  // fenêtres de respiration ≥ 8 mesures) ; AUCUNE micro-cartouche PHRASE N / repère vertical haché.
  const ostContinuousPlan = $derived.by(() => {
    if (!ostClimaxMarker) return null;
    const roles = resolveMashupRoles(mixerStore.deckA, mixerStore.deckB);
    const ostId = roles.instDeck;
    const vocId = roles.vocalDeck;
    const ost = mixerStore.getDeck(ostId);
    const vocDeck = mixerStore.getDeck(vocId);
    const pOst = mixerStore.getPlayer(ostId);
    const pVoc = mixerStore.getPlayer(vocId);
    const oEnv = pOst?.getStemEnvelopes();
    const vEnv = pVoc?.getStemEnvelopes()?.vocals;
    if (!oEnv || !vEnv || !vEnv.length || !(ost.durationSeconds > 0) || !(vocDeck.durationSeconds > 0)) return null;
    const bpm = ostId === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB;
    const plan = computeContinuousOstMashupPlan({
      ostBpm: bpm,
      vocalBpm: bpm,
      gridOffsetMs: ost.gridOffsetMs,
      ostEntryHintSeconds: ostClimaxMarker.ostEntrySeconds,
      vocalStartHintSeconds: ostClimaxMarker.vocalVerseSeconds,
      ostDurationSeconds: ost.durationSeconds,
      vocalDurationSeconds: vocDeck.durationSeconds,
      ostVocals: oEnv.vocals && oEnv.vocals.length ? oEnv.vocals : undefined,
      ostOther: oEnv.other && oEnv.other.length ? oEnv.other : undefined,
      ostDrums: oEnv.drums && oEnv.drums.length ? oEnv.drums : undefined,
      vocals: vEnv && vEnv.length ? vEnv : undefined,
      ostFirstDownbeatSeconds: ost.firstDownbeatSeconds ?? undefined, // ALC-253-1/2
      vocalFirstDownbeatSeconds: vocDeck.firstDownbeatSeconds ?? undefined, // ALC-253-1/2
      chorusEndSeconds: ostClimaxMarker.vocalChorusSeconds > 0 ? ostClimaxMarker.vocalChorusSeconds + 8 * 4 * (60 / (bpm || 120)) : 0,
    });
    return { ostId, entrySeconds: plan.ostEntrySeconds, breathingWindows: plan.breathingWindows };
  });
  // Zones ambrées hachurées des macro-fenêtres THÈME OST SOLO / DIALOGUE / INTRO (continu).
  const breathSlotsA = $derived.by(() => {
    if (!ostContinuousPlan || ostContinuousPlan.ostId !== 'A') return [];
    const ph = playheadA;
    const stride = strideA;
    return ostContinuousPlan.breathingWindows
      .filter((w) => w.startSeconds < w.endSeconds)
      .map((w, i) => {
        const x0 = WAVE_W / 2 + (w.startSeconds - ph) * stride;
        const x1 = WAVE_W / 2 + (w.endSeconds - ph) * stride;
        return { key: `brA-${i}`, x0, width: Math.max(0, x1 - x0), label: w.label };
      })
      .filter((b) => b.width > 0 && b.x0 < WAVE_W + 4 && b.x0 + b.width > -4);
  });
  const breathSlotsB = $derived.by(() => {
    if (!ostContinuousPlan || ostContinuousPlan.ostId !== 'B') return [];
    const ph = playheadB;
    const stride = strideB;
    return ostContinuousPlan.breathingWindows
      .filter((w) => w.startSeconds < w.endSeconds)
      .map((w, i) => {
        const x0 = WAVE_W / 2 + (w.startSeconds - ph) * stride;
        const x1 = WAVE_W / 2 + (w.endSeconds - ph) * stride;
        return { key: `brB-${i}`, x0, width: Math.max(0, x1 - x0), label: w.label };
      })
      .filter((b) => b.width > 0 && b.x0 < WAVE_W + 4 && b.x0 + b.width > -4);
  });
// ── Modèle du Ruban ─────────────────────────────────────────────────────────────
  // Briques de phrase (voix/mélodie) : runs soutenus de l'enveloppe au-dessus du seuil.
  // ALC-198-2 : on privilégie le STEM VOCAL réel (pondéré, 0 si voix coupée) ; repli waveformPeaks sinon.
  function vocalEnv(id: DeckId): Float32Array | null {
    try {
      const d = deckOf(id);
      if (!d || d.stemsStatus !== 'ready') return null;
      const env = mixerStore.getPlayer(id)?.getStemEnvelopes()?.vocals;
      if (!env || !env.length) return null;
      return vocalPhraseEnvelope(env, d.stemMutes || {}, d.stemGains || {});
    } catch (err) { console.error('[BEATGRID-ERR] vocalEnv', err); return null; }
  }
  function phraseBlocks(id: DeckId): { s: number; e: number }[] {
    try {
      const d = deckOf(id);
      const src: Float32Array | number[] = vocalEnv(id) ?? (d?.waveformPeaks || []);
      const peaks = src;
      const dur = d?.durationSeconds;
      if (!peaks || !peaks.length || !(dur > 0) || !Number.isFinite(dur)) return [];
      const thr = 0.14;
      const out: { s: number; e: number }[] = [];
      let run = -1;
      for (let i = 0; i <= peaks.length; i++) {
        const on = i < peaks.length && peaks[i] > thr;
        if (on && run < 0) run = i;
        else if (!on && run >= 0) {
          if (i - run >= 3) out.push({ s: (run / peaks.length) * dur, e: (i / peaks.length) * dur });
          run = -1;
        }
      }
      return out;
    } catch (err) { console.error('[BEATGRID-ERR] phraseBlocks', err); return []; }
  }
  function measureInfo(id: DeckId) {
    try {
      const bs = (id === 'A' ? beatSecA : beatSecB) || SAFEBEAT;
      const ph = (id === 'A' ? playheadA : playheadB) || 0;
      const M = bs * 4;
      const m = Math.max(1, Math.floor(ph / Math.max(1, M)) + 1);
      const beatIn = Math.max(1, Math.min(4, Math.floor((ph % Math.max(1, M)) / Math.max(1, bs)) + 1));
      return { measure: String(m).padStart(2, '0'), beatIn };
    } catch (err) { console.error('[BEATGRID-ERR] measureInfo', err); return { measure: '01', beatIn: 1 }; }
  }
  // ALC-202-1 : délègue au module pur (clés strictement uniques, mesures >= 1 ignorées).
  function measuresFor(id: DeckId): { x: number; m: string; label: string; key: string }[] {
    try {
      const bs = (id === 'A' ? beatSecA : beatSecB) || SAFEBEAT;
      const ph = (id === 'A' ? playheadA : playheadB) || 0;
      const stride = (id === 'A' ? strideA : strideB) || WAVE_W;
      return gridMeasuresFor(id, ph, bs, stride, WAVE_W);
    } catch (err) { console.error('[BEATGRID-ERR] measuresFor', err); return []; }
  }
  function beatsFor(id: DeckId): { x: number; beat: number; key: string }[] {
    try {
      const bs = (id === 'A' ? beatSecA : beatSecB) || SAFEBEAT;
      const ph = (id === 'A' ? playheadA : playheadB) || 0;
      const stride = (id === 'A' ? strideA : strideB) || WAVE_W;
      return gridBeatsFor(id, ph, bs, stride, WAVE_W);
    } catch (err) { console.error('[BEATGRID-ERR] beatsFor', err); return []; }
  }
  // ALC-204-1 : repères de mesure lisibles — étiquette toutes les 4 mesures (2 M en ZOOM 4 M),
  // espacement >= 48 px entre étiquettes, sans répéter INTRO/COUPLET/REFRAIN sur chaque mesure.
  function measureTicks(id: DeckId): { x: number; m: string; key: string; showLabel: boolean }[] {
    const marks = measuresFor(id);
    const step = zoom === 4 ? 2 : 4;
    const out: { x: number; m: string; key: string; showLabel: boolean }[] = [];
    let prev = -Infinity;
    for (const mm of marks) {
      const num = Number.parseInt(mm.m.slice(1), 10);
      const showLabel = Number.isFinite(num) && num % step === 1 && mm.x - prev >= 48;
      if (showLabel) prev = mm.x;
      out.push({ x: mm.x, m: mm.m, key: mm.key, showLabel });
    }
    return out;
  }
  // ALC-204-1 : libellé du mode / stems réellement actifs (badge en tête du ruban).
  function deckVoicesLabel(id: DeckId): string {
    const d = deckOf(id);
    const mutes = d?.stemMutes || {};
    const gains = d?.stemGains || {};
    const voc = stemActive(mutes, gains, 'vocals');
    const ins = ['drums', 'bass', 'other'].some((n) => stemActive(mutes, gains, n));
    if (voc && !ins) return 'VOIX SEULE';
    if (!voc && ins) return 'INSTRUMENTAL';
    return 'MIXTE';
  }
  // ALC-204-2 : enveloppe des SEULS stems réellement audibles (composeSelectedStemsEnvelope) :
  // drums+bass+other en mode INST, vocals en mode ACAPELLA → de vraies variations musicales.
  function audibleEnvelope(id: DeckId): Float32Array | null {
    try {
      const d = deckOf(id);
      if (!d || d.stemsStatus !== 'ready') return null;
      const envs = mixerStore.getPlayer(id)?.getStemEnvelopes();
      if (!envs) return null;
      return composeSelectedStemsEnvelope(envs, d.stemGains || {}, d.stemMutes || {}, d.waveformPeaks || []);
    } catch (err) { console.error('[BEATGRID-ERR] audibleEnvelope', err); return null; }
  }
  // ── ALC-ribbon : rendu Canvas 2D du ruban fluide (remplace les barres brutes) ───────────
  // Toutes les couches de repères (aiguille dorée, MESURE, M1/M5/M9, OST, Hot Cues,
  // télémétrie TEMPO/CLÉS) restent des overlays DOM au-dessus du canvas : rien n'est déplacé.
  const RIBBON_H = 115;
  const RIBBON_STEP = 4;
  let canvasA = $state<HTMLCanvasElement | null>(null);
  let canvasB = $state<HTMLCanvasElement | null>(null);
  let reducedMotion = $state(false);

  // Enveloppe des stems audibles : recalculée UNIQUEMENT quand stems/gains/mutes changent
  // (jamais à chaque frame — composeSelectedStemsEnvelope alloue un Float32Array complet).
  const envCache: Record<DeckId, { key: string; env: Float32Array | null }> = {
    A: { key: '', env: null },
    B: { key: '', env: null },
  };
  function ribbonEnvelope(id: DeckId): Float32Array | null {
    const d = deckOf(id);
    const key = `${d.stemsStatus}|${d.durationSeconds}|${d.waveformPeaks?.length ?? 0}|${JSON.stringify(d.stemMutes || {})}|${JSON.stringify(d.stemGains || {})}`;
    const cache = envCache[id];
    if (cache.key === key) return cache.env;
    const env = audibleEnvelope(id);
    envCache[id] = { key, env };
    return env;
  }

  /** Aligne le buffer physique du canvas sur sa boîte CSS réelle × DPR (jamais à chaque frame). */
  function canvasMetrics(canvas: HTMLCanvasElement): { dpr: number; width: number; height: number } {
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : WAVE_W;
    const height = rect.height > 0 ? rect.height : RIBBON_H;
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { dpr, width, height };
  }

  function drawRibbon(id: DeckId): void {
    const canvas = id === 'A' ? canvasA : canvasB;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { dpr, width, height } = canvasMetrics(canvas);
    const centerY = height / 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const d = deckOf(id);
    const dur = d?.durationSeconds ?? 0;
    if (!(dur > 0)) return;
    const env = ribbonEnvelope(id);
    if (!env || !env.length) return;
    const ph = (id === 'A' ? playheadA : playheadB) || 0;
    const stride = (id === 'A' ? strideA : strideB) || WAVE_W;
    const pps = stride > 0 && Number.isFinite(stride) ? stride : WAVE_W;
    const halfSpan = width / 2 / pps; // secondes visibles de part et d'autre de l'aiguille
    const nodes = sampleFluidRibbonNodes(env, ph - halfSpan, ph + halfSpan, dur, width, RIBBON_STEP);
    if (!nodes.length) return;
    drawFluidEnergyRibbon(ctx, {
      deck: id,
      nodes,
      widthPx: width,
      heightPx: height,
      centerY,
      elapsedSeconds: ph,
      beatSec: id === 'A' ? beatSecA : beatSecB,
      reducedMotion,
      pxPerSecond: pps,
    });
  }

  // Preference système : mouvement réduit transmis tel quel aux appels de dessin.
  $effect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion = mq.matches;
    const onChange = (e: MediaQueryListEvent) => { reducedMotion = e.matches; };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  });

  // Boucle d'animation CONTINUE uniquement tant qu'au moins une platine joue.
  $effect(() => {
    if (!anyPlaying) return;
    let raf = 0;
    const tick = () => {
      drawRibbon('A');
      drawRibbon('B');
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  });

  // Au repos : un seul redessin par changement (zoom, cible, stems, position figée, DPR/RO).
  $effect(() => {
    const playing = anyPlaying;
    const posSig = playing ? '' : `${playheadA.toFixed(3)}|${playheadB.toFixed(3)}`;
    const deckSig = (['A', 'B'] as const)
      .map((id) => {
        const d = deckOf(id);
        return `${d.stemsStatus}|${d.durationSeconds}|${d.waveformPeaks?.length ?? 0}|${JSON.stringify(d.stemMutes || {})}|${JSON.stringify(d.stemGains || {})}`;
      })
      .join('~');
    const sig = `${zoom}|${target}|${mixerStore.beatgridTelemetryMode}|${reducedMotion}|${!!canvasA}|${!!canvasB}|${posSig}|${deckSig}`;
    void sig;
    untrack(() => {
      drawRibbon('A');
      drawRibbon('B');
    });
  });

  // Redimensionnement (fenêtre, zoom navigateur, changement d'écran DPR) via ResizeObserver.
  $effect(() => {
    const canvases = [canvasA, canvasB].filter((c): c is HTMLCanvasElement => !!c);
    if (!canvases.length || typeof ResizeObserver === 'undefined') return;
    const redraw = () => {
      untrack(() => {
        drawRibbon('A');
        drawRibbon('B');
      });
    };
    const ro = new ResizeObserver(redraw);
    for (const c of canvases) ro.observe(c.parentElement ?? c);
    // Changement de DPR sans changement de boîte CSS (déplacement d'écran, zoom navigateur).
    let dprMq: MediaQueryList | null = null;
    const armDpr = () => {
      if (dprMq) dprMq.removeEventListener('change', onDprChange);
      dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprMq.addEventListener('change', onDprChange);
    };
    const onDprChange = () => {
      redraw();
      armDpr(); // ré-arme sur la nouvelle résolution
    };
    armDpr();
    window.addEventListener('resize', redraw);
    return () => {
      ro.disconnect();
      if (dprMq) dprMq.removeEventListener('change', onDprChange);
      window.removeEventListener('resize', redraw);
    };
  });
  // Diagnostic de fusion : conflit si deux blocs de voix se chevauchent sous l'aiguille (deck cible).
  function conflictAt(tid: DeckId): 'fusion' | 'conflict' {
    const a = phraseBlocks('A');
    const b = phraseBlocks('B');
    const ph = tid === 'A' ? playheadA : playheadB;
    const on = (blocks: { s: number; e: number }[]) => blocks.some((bl) => ph >= bl.s && ph <= bl.e);
    return on(a) && on(b) ? 'conflict' : 'fusion';
  }
  const conflict = $derived.by(() => {
    try { return conflictAt(target); } catch (err) { console.error('[BEATGRID-ERR] conflictAt', err); return 'fusion'; }
  });
  const measureCart = $derived.by(() => {
    try { return measureInfo(target); } catch (err) { console.error('[BEATGRID-ERR] measureCart', err); return { measure: '01', beatIn: 1 }; }
  });

  // ── Barre de transport Mashup — commande UNIQUE (ALC-435) ──────────────────────
  /**
   * ALC-435 : `▶ LECTURE` / `❚❚ PAUSE` — la SEULE commande de lancement de la vue (remplace l'ancien
   * « ▶ Lancer A + B » et tout bouton concurrent). Au DÉPART, l'alignement tempo/phase de la vue est
   * conservé (il appartient à la vue) et les positions de calage sont mémorisées pour « Retour Calage » ;
   * la loi de transport, elle, est celle du store (`toggleMashupPlayPause`) — une pause reprend ensuite
   * EXACTEMENT où le son s'est arrêté, jamais de M1.
   */
  function masterPlayPause() {
    if (mixerStore.mashupTransportState !== 'playing' && !mixerStore.startingArrangement) {
      const deckA = mixerStore.getDeck('A');
      const deckB = mixerStore.getDeck('B');
      const bpmDelta = Math.abs((mixerStore.effectiveBpmB || 0) - (mixerStore.effectiveBpmA || 0)) || 0;
      const phaseGap = Math.abs(deckA.elapsedSeconds - deckB.elapsedSeconds);
      if (bpmDelta > 0.2 || phaseGap > 0.05) mixerStore.alignTempoAndPhase();
      startPosA = deckA.elapsedSeconds;
      startPosB = deckB.elapsedSeconds;
      startSaved = true;
    }
    void mixerStore.toggleMashupPlayPause();
  }
  function returnToCue() {
    const deckA = mixerStore.getDeck('A');
    const deckB = mixerStore.getDeck('B');
    mixerStore.setTransport('A', 'stopped');
    mixerStore.setTransport('B', 'stopped');
    deckA.elapsedSeconds = startPosA;
    deckB.elapsedSeconds = startPosB;
    mixerStore.getPlayer('A')?.seek(startPosA);
    mixerStore.getPlayer('B')?.seek(startPosB);
  }

  // ALC-198-1 : plus aucune boucle requestAnimationFrame à vide — les positions (playheadA/B) et les
// briques sont pilotées par la réactivité Svelte (mise à jour de elapsedSeconds via syncPlayback).
</script>
<!-- ALC-314 : Échap referme le tiroir d’outils avancés. -->
<svelte:window onkeydown={onWindowKeydown} />
<div class="flex flex-col gap-space-xs flex-1 min-h-0 overflow-hidden">
  <!-- ALC-244-2 : bandeau statique « Mix Harmonique Optimal / Roue Verrouillée » RETIRÉ d'ici —
     il chevauchait la légende BASSES/VOIX/AIGUS sous le rail ZOOM ; le diagnostic harmonique
     est déjà affiché dans le grand bandeau supérieur de MixerCenter. -->
  <!-- ALC-229 : barre supérieure en 2 lignes alignées (rail Venezia) -->
  <div class="flex flex-col gap-1.5 px-space-sm">
    <div class="flex items-center justify-between gap-2 flex-wrap">
      <div class="flex items-center gap-2 min-w-0">
        <span class="vz-rail-caption">Zoom</span>
        <div class="venezia-switch-rail">
          {#each ZOOMS as z (z)}
            <button type="button" class={zoom === z ? 'on' : ''} onclick={() => (zoom = z)}>{z} M</button>
          {/each}
        </div>
        <span class="vz-rail-caption">Cible</span>
        <div class="venezia-switch-rail">
          <button type="button" class={target === 'A' ? 'on' : ''} title="Grille cible : Platine A" onclick={() => (target = 'A')}><span class="vz-led-rail" style="--vz-led: var(--vz-ch-a);"></span>Platine A</button>
          <button type="button" class={target === 'B' ? 'on' : ''} title="Grille cible : Platine B" onclick={() => (target = 'B')}><span class="vz-led-rail" style="--vz-led: var(--vz-ch-b);"></span>Platine B</button>
        </div>
        <button type="button" class="venezia-key h-7 px-2 text-[9px] font-bold uppercase tracking-wider text-[#e0a860]" onclick={() => mixerStore.anchorGrid(target)}>Caler 1</button>
        <button type="button" class="venezia-key h-7 w-6 text-[10px] text-outline" onclick={() => mixerStore.nudgeGrid(target, -15)}>◄</button>
        <button type="button" class="venezia-key h-7 w-6 text-[10px] text-outline" onclick={() => mixerStore.nudgeGrid(target, 15)}>►</button>
        <span class="vz-rail-caption">Courbe</span>
        <div class="venezia-switch-rail" role="group" aria-label="Sous-courbes de télémétrie">
          <button type="button" class={!courbeVisible ? 'on' : ''} aria-pressed={!courbeVisible} title="Sous-courbes masquées — les rubans Platine A et B restent rapprochés" onclick={() => (courbeVisible = false)}>Masquée</button>
          <button type="button" class={courbeVisible && mixerStore.beatgridTelemetryMode === 'tempo' ? 'on' : ''} aria-pressed={courbeVisible && mixerStore.beatgridTelemetryMode === 'tempo'} title="Déplier la sous-courbe TEMPO (re-cliquer pour replier)" onclick={() => toggleCourbeTelemetry('tempo')}><span class="material-symbols-outlined vz-rail-icon" aria-hidden="true">show_chart</span>TEMPO</button>
          <button type="button" class={courbeVisible && mixerStore.beatgridTelemetryMode === 'key' ? 'on' : ''} aria-pressed={courbeVisible && mixerStore.beatgridTelemetryMode === 'key'} title="Déplier la sous-courbe CLÉ (re-cliquer pour replier)" onclick={() => toggleCourbeTelemetry('key')}><span class="material-symbols-outlined vz-rail-icon" aria-hidden="true">music_note</span>CLÉ</button>
        </div>
      </div>
    </div>
    <!-- ═══ ALC-435 : BARRE DE TRANSPORT MASHUP — toujours visible, seule commande de lancement ═══
         ▶ LECTURE / ❚❚ PAUSE (une touche, ESPACE au clavier) et ■ ARRÊT (retour M1 / 00:00).
         LED d'état unique : VERT en lecture, AMBRE en pause, GRIS à l'arrêt. Même barre mécanique (VzKey)
         que l'orgue : vocabulaire, coches et infobulles se répondent d'une vue à l'autre. -->
    <div class="flex items-center gap-2" role="toolbar" aria-label="Transport du mashup">
      <VzKey
        size="sm"
        cap="brass"
        tier={mixerStore.mashupTransportState === 'playing' ? 'hero' : 'secondary'}
        icon={mixerStore.startingArrangement ? 'progress_activity' : mixerStore.mashupTransportState === 'playing' ? 'pause' : 'play_arrow'}
        ledColor={mixerStore.mashupTransportState === 'playing' ? '#3fb58a' : mixerStore.mashupTransportState === 'paused' ? '#c9a24a' : '#6b6152'}
        loading={mixerStore.startingArrangement}
        sweep={mixerStore.startingArrangement}
        pressed={mixerStore.mashupTransportState === 'playing'}
        disabled={needAB}
        reason="Charger les platines A et B"
        reasonId={reqAbPreparer}
        ariaLabel={mixerStore.mashupTransportState === 'playing' ? 'Mettre la lecture en pause' : 'Lancer ou reprendre la lecture'}
        title={mixerStore.mashupTransportState === 'playing'
          ? 'PAUSE — l’audio s’arrête, la tête reste exactement où elle est (reprise identique)'
          : 'LECTURE — démarre ou reprend les platines A + B depuis la position courante (M1 après un arrêt)'}
        onclick={masterPlayPause}
      >{mixerStore.mashupTransportState === 'playing' ? UI_LABELS.transportPause : UI_LABELS.transportPlay}</VzKey>
      <VzKey
        size="sm"
        cap="oxblood"
        tier="secondary"
        icon="stop"
        ledColor={mixerStore.mashupTransportState === 'playing' ? '#3fb58a' : '#6b6152'}
        pressed={mixerStore.mashupTransportState !== 'stopped'}
        disabled={!mixerStore.deckA.filePath && !mixerStore.deckB.filePath}
        reason="Charger au moins une platine"
        ariaLabel="Arrêter et revenir à M1 (00:00)"
        title="ARRÊT — coupe tout le son sur les deux platines et ramène le mashup à M1 / 00:00 (la partition et les stems restent chargés)"
        onclick={() => mixerStore.stopMashupToZero()}
      >{UI_LABELS.transportStop}</VzKey>
      <!-- ALC-469 — CLIC de travail (Méthode Ultime, SkyLab : « mets le métronome direct, c'est le truc
           qui m'aide le plus »). Il suit la platine A, ne part JAMAIS dans le mix ni dans l'export. -->
      <VzKey
        size="sm"
        cap="brass"
        tier={clicOn ? 'hero' : 'secondary'}
        icon="av_timer"
        pressed={clicOn}
        ledColor={clicOn ? '#edbf7a' : '#6b6152'}
        ariaLabel={clicOn ? 'Arrêter le métronome de travail' : 'Lancer le métronome de travail'}
        title={clicOn
          ? `CLIC en marche sur ${clicBpm.toFixed(1)} BPM — cliquer pour l’arrêter`
          : 'CLIC — métronome de travail : 1000 Hz sur le temps 1, 750 Hz sur les temps 2 à 4. Il sert à poser la voix sur la grille et ne part jamais dans le mix.'}
        onclick={toggleClic}
      >CLIC</VzKey>
      <span class="font-mono text-[9px] uppercase tracking-widest text-outline/70 whitespace-nowrap" title={UI_LABELS.shortcutsHintTitle}>
        {UI_LABELS.shortcutsHint}
      </span>
    </div>
    <div class="flex items-center justify-between gap-2">
      <span class="font-mono text-[9px] uppercase tracking-widest text-outline/80 whitespace-nowrap"><span class="vz-legend-dot" style="background:#d97706;"></span> Basses • <span class="text-emerald-400">● Voix</span> • <span class="vz-legend-dot" style="background:#eab308;"></span> Aigus • <span class="text-emerald-300 flex items-center gap-1"><span class="venezia-led emerald inline-block"></span> Rythme Verrouillé ✓</span></span>
      <div class="flex items-center gap-1.5">
        <span title={mixerStore.lastMashupRecordingName ?? 'Durée cumulée de la session de mix'} class="venezia-key h-7 px-2 text-[10px] tabular-nums text-[#e0a860]">⏱ MIX {formatMixClock(mixerStore.globalMixElapsedSeconds)}<button type="button" onclick={() => mixerStore.resetGlobalMixClock()} class="text-[11px] leading-none hover:text-[#ffddb0]">↺</button></span>
        <button type="button" onclick={() => mixerStore.isRecordingMashup ? void mixerStore.stopAndSaveMashupRecording() : mixerStore.startMashupRecording()} title={mixerStore.lastMashupRecordingName ?? 'Enregistrer le mix Master (WAV 16-bit stéréo)'} class={`venezia-key h-7 px-2 text-[10px] font-bold uppercase tracking-widest ${mixerStore.isRecordingMashup ? 'text-[#ffb4ab] animate-pulse' : 'text-[#ffb4ab]'}`}>{mixerStore.isRecordingMashup ? '■ STOP & SAUVER' : '● REC MASHUP'}<span class={`venezia-led ${mixerStore.isRecordingMashup ? 'ruby' : ''} ml-1 inline-block`}></span></button>
      </div>
    </div>
  </div>

  <!-- Ruban A -->
  <div class="relative h-[115px] min-h-[110px] rounded-lg bg-[#120d0a] border border-[#10b981]/25 overflow-hidden" style="width:{WAVE_W}px;">
    <span class="absolute left-2 top-1 z-20 rounded border border-[#10b981]/50 bg-[#10b981]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-widest text-[#34d399] pointer-events-none">PLATINE A • {deckVoicesLabel('A')}</span>
    {#if ostMarkersVisible('A')}
      <span class="absolute right-2 top-1 z-20 flex items-center gap-1 rounded border border-[#b87333]/60 bg-[#b87333]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-widest text-[#e0a860] pointer-events-none whitespace-nowrap"><span class="material-symbols-outlined text-[10px]" aria-hidden="true">movie</span>Profil Ost • Ancrage Climax</span>
      {#if ostDuckingActive}
        <span class="absolute right-2 top-4 z-20 rounded border border-[#b87333]/40 bg-[#120d0a]/90 px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-widest text-[#ffddb0] pointer-events-none whitespace-nowrap">Ducking Orchestral 1.8 kHz Actif</span>
      {/if}
    {/if}
    <div class="absolute inset-y-0 left-1/2 w-[2px] bg-[#edbf7a] shadow-[0_0_6px_#edbf7a] z-30 pointer-events-none"></div>
    {#if target === 'A'}
      <div class="absolute top-0.5 left-1/2 -translate-x-1/2 z-40 font-mono text-[9px] font-bold text-[#edbf7a] bg-[#120d0a]/95 border border-[#edbf7a]/50 rounded px-1.5 py-0.5 pointer-events-none">MESURE {measureCart.measure}.{measureCart.beatIn}</div>
    {/if}
    {#if ostMarkersVisible('A') && markerXA}
      {#if markerXA.zoneWidth > 0}
        <div class="absolute inset-y-0 z-10 pointer-events-none bg-[#b87333]/10 border-y border-[#b87333]/25" style="left:{markerXA.zoneLeft}px;width:{markerXA.zoneWidth}px;"></div>
      {/if}
      {#if markerXA.entry >= -4 && markerXA.entry <= WAVE_W + 4}
        <div class="absolute top-0 z-30 pointer-events-none" style="left:{markerXA.entry}px;"><span class="vz-ost-marker vz-ost-entry">▼ Entrée Voix</span></div>
      {/if}
      {#if markerXA.climax >= -4 && markerXA.climax <= WAVE_W + 4}
        <div class="absolute top-0 z-30 pointer-events-none" style="left:{markerXA.climax}px;"><span class="vz-ost-marker">★ Climax Ost</span></div>
      {/if}
    {/if}
    <!-- ALC-246-3 : macro-respiration THÈME OST SOLO uniquement (plus aucun micro-repère PHRASE N) -->
    {#if ostMarkersVisible('A')}
      {#each breathSlotsA as bz (bz.key)}
        <div class="absolute inset-y-0 z-10 pointer-events-none" style="left:{bz.x0}px;width:{bz.width}px;"><div class="vz-breath-zone">{bz.label}</div></div>
      {/each}
    {/if}
    {#each measureTicks('A') as mm (mm.key)}
      <div class="absolute inset-y-0 w-px bg-[#edbf7a]/15 z-10 pointer-events-none" style="left:{mm.x / WAVE_W * 100}%;"></div>
      {#if mm.showLabel}
        <span class="absolute top-7 -translate-x-1/2 z-10 font-mono text-[11px] font-semibold leading-none text-[#ecd9ad]" style="left:{mm.x / WAVE_W * 100}%;">{mm.m}</span>
      {/if}
    {/each}
    <canvas
      class="absolute inset-0 z-0 w-full h-full pointer-events-none"
      width={WAVE_W}
      height={RIBBON_H}
      bind:this={canvasA}
      aria-hidden="true"
    ></canvas>
    <div class="absolute bottom-1 inset-x-1 h-6 z-20">
      {#each beatsFor('A') as bt (bt.key)}
        <span class="absolute rounded-full pointer-events-none {bt.beat === 1 ? 'w-2.5 h-2.5 bg-[#edbf7a] shadow-[0_0_6px_#edbf7a]' : 'w-1.5 h-1.5 bg-[#10b981]/70'}" style="left:{bt.x / WAVE_W * 100}%;bottom:{bt.beat === 1 ? '-2px' : '1px'};"></span>
      {/each}
    </div>
    <span class="absolute bottom-0.5 left-1 font-mono text-[9px] uppercase tracking-widest text-outline/60 pointer-events-none">1 2 3 4</span>
  </div>
<!-- ALC-224 : espace télémétrique Deck A (émeraude) — ALC-299 : replié par défaut, déplié par le rail COURBE -->
  {#if courbeVisible}
  <div class="relative h-11 rounded-lg bg-[#120d0a] border border-[#10b981]/20 overflow-hidden" style="width:{WAVE_W}px;opacity:{bandDim('A')};" title="Télémétrie Platine A • {telModeLabel}">
    <span class="absolute left-1.5 top-0.5 z-10 font-mono text-[9px] uppercase tracking-widest text-[#34d399] whitespace-nowrap pointer-events-none select-none">{telModeLabel} • A</span>
    <div class="absolute inset-x-1 z-0" style="top:{TEL_BPM_REF_Y}px;border-top:1px dashed rgba(150,170,180,0.3);" title="BPM global de référence"></div>
    <svg class="absolute inset-0 w-full h-full z-10 pointer-events-none" width={WAVE_W} height="48" viewBox={`0 0 ${WAVE_W} 48`} preserveAspectRatio="none"><polyline points={telPoly('A')} fill="none" stroke="rgba(16,185,129,0.9)" stroke-width="1.5" opacity="0.9" /></svg>
    {#if mixerStore.beatgridTelemetryMode === 'tempo'}
      {#if Math.abs(currentBpmTele('A') - refMeanBpm('A')) > 0.5}
        <span class="absolute left-1/2 -translate-x-1/2 top-0 z-20 font-mono text-[9px] text-[#ffb4ab] whitespace-nowrap pointer-events-none select-none">⚠</span>
      {/if}
      <span class="absolute left-1/2 -translate-x-[52px] bottom-1 z-20 rounded-lg border border-[#10b981]/50 bg-[#120d0a]/95 px-1.5 py-0.5 font-mono text-[9px] font-bold tabular-nums text-[#34d399] whitespace-nowrap pointer-events-none select-none">{currentBpmTele('A').toFixed(1)} BPM</span>
    {:else}
      {#if keyConflictReal}<span class="absolute left-1/2 -translate-x-1/2 top-0 z-20 font-mono text-[9px] text-[#b87333] whitespace-nowrap pointer-events-none select-none">⚠ Δ</span>{/if}
      <span class="absolute left-1/2 -translate-x-[44px] bottom-1 z-20 rounded-lg border border-[#10b981]/50 bg-[#120d0a]/95 px-1.5 py-0.5 font-mono text-[9px] font-bold text-[#34d399] whitespace-nowrap pointer-events-none select-none">{currentKeyTele('A').key}</span>
    {/if}
    <div class="absolute inset-y-0 left-1/2 w-[2px] bg-[#edbf7a] shadow-[0_0_6px_#edbf7a] z-30 pointer-events-none"></div>
  </div>
  {/if}
<!-- Ligne centrale de détection de conflit -->
  {#if conflict === 'fusion'}
    <div class="flex items-center justify-center gap-2 px-space-sm py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-300">
      <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#10b981] shrink-0"></span>
      <span class="font-label-sm text-[9px] font-bold uppercase tracking-widest">✓ Fusion Parfaite • A (Instrumental) + B (Voix) — Zéro Conflit</span>
      {#if mixerStore.mashupStyleProfile === 'ost-cinema'}
        <span class="ml-1 inline-flex items-center gap-1 rounded border border-[#b87333]/50 bg-[#b87333]/15 px-1 py-0.5 font-label-sm text-[9px] font-bold tracking-widest text-[#e0a860] uppercase shrink-0 whitespace-nowrap"><span class="material-symbols-outlined text-[10px]" aria-hidden="true">movie</span>Profil Ost</span>
      {/if}
      {#if mixerStore.deckA.stemsCalibrated || mixerStore.deckB.stemsCalibrated}
        <span class="ml-1 inline-flex items-center gap-1 rounded border border-[#e0a860]/40 bg-[#e0a860]/10 px-1 py-0.5 font-label-sm text-[9px] font-bold tracking-widest text-[#f0cf8d] uppercase shrink-0 whitespace-nowrap" title="BPM (drums) & clé Camelot (other+bass) recalibrés par HTDemucs">✦ Calibré Stems</span>
      {/if}
      <!-- ALC-299 : INVERSER intégré au bandeau central, touche secondaire (plus de ligne séparée) -->
      <button type="button" class="venezia-key vz-key-compact shrink-0 ml-1 font-bold uppercase tracking-wider text-[#edbf7a] whitespace-nowrap" disabled={!mixerStore.deckA.filePath && !mixerStore.deckB.filePath} title="Échanger les morceaux et réglages entre la Platine A et la Platine B" onclick={() => void mixerStore.swapDecks()}>⇄ Inverser A ↔ B</button>
    </div>
  {:else}
    <div class="flex items-center justify-center gap-2 px-space-sm py-0.5 rounded border border-[#b87333]/50 bg-[#b87333]/15 text-[#e0a860] animate-pulse">
      <span class="material-symbols-outlined text-[11px]">warning</span>
      <span class="font-label-sm text-[9px] font-bold uppercase tracking-widest">⚠ Conflit Voix Détecté</span>
      <!-- ALC-299 : INVERSER intégré au bandeau central, touche secondaire -->
      <button type="button" class="venezia-key vz-key-compact shrink-0 font-bold uppercase tracking-wider text-[#edbf7a] whitespace-nowrap" disabled={!mixerStore.deckA.filePath && !mixerStore.deckB.filePath} title="Échanger les morceaux et réglages entre la Platine A et la Platine B" onclick={() => void mixerStore.swapDecks()}>⇄ Inverser A ↔ B</button>
    </div>
  {/if}

  <!-- ALC-243-1 : bandeau d'erreur de lecture remonté depuis deck.lastError (zéro échec silencieux) -->
  {#if mixerStore.deckA.lastError || mixerStore.deckB.lastError}
    <div class="flex items-center justify-between gap-2 px-space-sm py-1 rounded border border-red-500/40 bg-red-500/10">
      <span class="font-label-sm text-[9px] font-bold uppercase tracking-widest text-[#ffb4ab] whitespace-nowrap truncate">
        ⚠ {mixerStore.deckA.lastError ?? mixerStore.deckB.lastError}
      </span>
      <button type="button" onclick={() => { mixerStore.deckA.lastError = null; mixerStore.deckB.lastError = null; }} class="px-1.5 py-0.5 rounded border border-red-500/40 text-[9px] font-bold uppercase tracking-widest text-[#ffb4ab] hover:bg-red-500/10 shrink-0">✕</button>
    </div>
  {/if}

  <!-- ALC-222 : bandeau anti-collision vocale — deux voix actives en lecture → action rapide -->
  {#if anyVocalActive}
    <div class="flex items-center justify-between gap-2 px-space-sm py-1 rounded border border-[#b87333]/50 bg-[#b87333]/15">
      <span class="font-label-sm text-[9px] font-bold uppercase tracking-widest text-[#e0a860] whitespace-nowrap">⚠ Deux voix actives en même temps</span>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" onclick={() => mixerStore.toggleStemMute('A', 'vocals')} class="px-2 py-0.5 rounded border border-[#10b981]/50 text-[#10b981] text-[9px] font-bold uppercase tracking-widest whitespace-nowrap hover:bg-emerald-500/10">Couper Voix A</button>
        <button type="button" onclick={() => mixerStore.toggleStemMute('B', 'vocals')} class="px-2 py-0.5 rounded border border-[#38bdf8]/50 text-[#7dd3fc] text-[9px] font-bold uppercase tracking-widest whitespace-nowrap hover:bg-sky-500/10">Couper Voix B</button>
      </div>
    </div>
  {/if}

  <!-- ALC-299 : la ligne séparée du gros bouton doré INVERSER A ↔ B est supprimée ;
       la touche compacte vit désormais dans le bandeau central (Fusion / Conflit). -->

  <!-- Ruban B -->
  <div class="relative h-[115px] min-h-[110px] rounded-lg bg-[#120d0a] border border-[#3b82f6]/25 overflow-hidden" style="width:{WAVE_W}px;">
    <span class="absolute left-2 top-1 z-20 rounded border border-[#38bdf8]/50 bg-[#38bdf8]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-widest text-[#7dd3fc] pointer-events-none">PLATINE B • {deckVoicesLabel('B')}</span>
    {#if ostMarkersVisible('B')}
      <span class="absolute right-2 top-1 z-20 flex items-center gap-1 rounded border border-[#b87333]/60 bg-[#b87333]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-widest text-[#e0a860] pointer-events-none whitespace-nowrap"><span class="material-symbols-outlined text-[10px]" aria-hidden="true">movie</span>Profil Ost • Ancrage Climax</span>
      {#if ostDuckingActive}
        <span class="absolute right-2 top-4 z-20 rounded border border-[#b87333]/40 bg-[#120d0a]/90 px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-widest text-[#ffddb0] pointer-events-none whitespace-nowrap">Ducking Orchestral 1.8 kHz Actif</span>
      {/if}
    {/if}
    <div class="absolute inset-y-0 left-1/2 w-[2px] bg-[#edbf7a] shadow-[0_0_6px_#edbf7a] z-30 pointer-events-none"></div>
    {#if target === 'B'}
      <div class="absolute top-0.5 left-1/2 -translate-x-1/2 z-40 font-mono text-[9px] font-bold text-[#edbf7a] bg-[#120d0a]/95 border border-[#edbf7a]/50 rounded px-1.5 py-0.5 pointer-events-none">MESURE {measureCart.measure}.{measureCart.beatIn}</div>
    {/if}
    {#if ostMarkersVisible('B') && markerXB}
      {#if markerXB.zoneWidth > 0}
        <div class="absolute inset-y-0 z-10 pointer-events-none bg-[#b87333]/10 border-y border-[#b87333]/25" style="left:{markerXB.zoneLeft}px;width:{markerXB.zoneWidth}px;"></div>
      {/if}
      {#if markerXB.entry >= -4 && markerXB.entry <= WAVE_W + 4}
        <div class="absolute top-0 z-30 pointer-events-none" style="left:{markerXB.entry}px;"><span class="vz-ost-marker vz-ost-entry">▼ Entrée Voix</span></div>
      {/if}
      {#if markerXB.climax >= -4 && markerXB.climax <= WAVE_W + 4}
        <div class="absolute top-0 z-30 pointer-events-none" style="left:{markerXB.climax}px;"><span class="vz-ost-marker">★ Climax Ost</span></div>
      {/if}
    {/if}
    <!-- ALC-246-3 : macro-respiration THÈME OST SOLO uniquement (plus aucun micro-repère PHRASE N) -->
    {#if ostMarkersVisible('B')}
      {#each breathSlotsB as bz (bz.key)}
        <div class="absolute inset-y-0 z-10 pointer-events-none" style="left:{bz.x0}px;width:{bz.width}px;"><div class="vz-breath-zone">{bz.label}</div></div>
      {/each}
    {/if}
    {#each measureTicks('B') as mm (mm.key)}
      <div class="absolute inset-y-0 w-px bg-[#edbf7a]/15 z-10 pointer-events-none" style="left:{mm.x / WAVE_W * 100}%;"></div>
      {#if mm.showLabel}
        <span class="absolute top-7 -translate-x-1/2 z-10 font-mono text-[11px] font-semibold leading-none text-[#ecd9ad]" style="left:{mm.x / WAVE_W * 100}%;">{mm.m}</span>
      {/if}
    {/each}
    <canvas
      class="absolute inset-0 z-0 w-full h-full pointer-events-none"
      width={WAVE_W}
      height={RIBBON_H}
      bind:this={canvasB}
      aria-hidden="true"
    ></canvas>
    <div class="absolute bottom-1 inset-x-1 h-6 z-20">
      {#each beatsFor('B') as bt (bt.key)}
        <span class="absolute rounded-full pointer-events-none {bt.beat === 1 ? 'w-2.5 h-2.5 bg-[#edbf7a] shadow-[0_0_6px_#edbf7a]' : 'w-1.5 h-1.5 bg-[#3b82f6]/70'}" style="left:{bt.x / WAVE_W * 100}%;bottom:{bt.beat === 1 ? '-2px' : '1px'};"></span>
      {/each}
    </div>
    <span class="absolute bottom-0.5 left-1 font-mono text-[9px] uppercase tracking-widest text-outline/60 pointer-events-none">1 2 3 4</span>
  </div>
<!-- ALC-224 : espace télémétrique Deck B (bleu électrique) — ALC-299 : replié par défaut -->
  {#if courbeVisible}
  <div class="relative h-11 rounded-lg bg-[#120d0a] border border-[#3b82f6]/20 overflow-hidden" style="width:{WAVE_W}px;opacity:{bandDim('B')};" title="Télémétrie Platine B • {telModeLabel}">
    <span class="absolute left-1.5 top-0.5 z-10 font-mono text-[9px] uppercase tracking-widest text-[#7dd3fc] whitespace-nowrap pointer-events-none select-none">{telModeLabel} • B</span>
    <div class="absolute inset-x-1 z-0" style="top:{TEL_BPM_REF_Y}px;border-top:1px dashed rgba(150,170,180,0.3);" title="BPM global de référence"></div>
    <svg class="absolute inset-0 w-full h-full z-10 pointer-events-none" width={WAVE_W} height="48" viewBox={`0 0 ${WAVE_W} 48`} preserveAspectRatio="none"><polyline points={telPoly('B')} fill="none" stroke="rgba(59,130,246,0.9)" stroke-width="1.5" opacity="0.9" /></svg>
    {#if mixerStore.beatgridTelemetryMode === 'tempo'}
      {#if Math.abs(currentBpmTele('B') - refMeanBpm('B')) > 0.5}
        <span class="absolute left-1/2 -translate-x-1/2 top-0 z-20 font-mono text-[9px] text-[#ffb4ab] whitespace-nowrap pointer-events-none select-none">⚠</span>
      {/if}
      <span class="absolute left-1/2 -translate-x-[52px] bottom-1 z-20 rounded-lg border border-[#3b82f6]/50 bg-[#120d0a]/95 px-1.5 py-0.5 font-mono text-[9px] font-bold tabular-nums text-[#7dd3fc] whitespace-nowrap pointer-events-none select-none">{currentBpmTele('B').toFixed(1)} BPM</span>
    {:else}
      {#if keyConflictReal}<span class="absolute left-1/2 -translate-x-1/2 top-0 z-20 font-mono text-[9px] text-[#b87333] whitespace-nowrap pointer-events-none select-none">⚠ Δ</span>{/if}
      <span class="absolute left-1/2 -translate-x-[44px] bottom-1 z-20 rounded-lg border border-[#3b82f6]/50 bg-[#120d0a]/95 px-1.5 py-0.5 font-mono text-[9px] font-bold text-[#7dd3fc] whitespace-nowrap pointer-events-none select-none">{currentKeyTele('B').key}</span>
    {/if}
    <div class="absolute inset-y-0 left-1/2 w-[2px] bg-[#edbf7a] shadow-[0_0_6px_#edbf7a] z-30 pointer-events-none"></div>
  </div>
  {/if}
<!-- Zone basse : PUPITRE horloger Venezia 1889 — ALC-230 -->
  <div class="venezia-chassis vz-pupitre flex flex-col">
    <!-- ALC-299 : pupitre scindé en 2 onglets compacts — Mashup & IA (défaut) | Cues & Loops.
         Aucun handler, aucun raccourci et aucune logique ne sont supprimés : les commandes sont
         seulement réparties par usage (workflow principal vs reglages manuels fins). -->
    <div class="vz-tabs" role="tablist" aria-label="Pupitre Beatgrid">
      <button type="button" role="tab" id="vz-tab-mashup" aria-selected={pupitreTab === 'mashup'} aria-controls="vz-panel-mashup" class={pupitreTab === 'mashup' ? 'on' : ''} onclick={() => (pupitreTab = 'mashup')}><span class="material-symbols-outlined vz-rail-icon" aria-hidden="true">auto_awesome</span>Mashup &amp; IA</button>
      <button type="button" role="tab" id="vz-tab-cues" aria-selected={pupitreTab === 'cues'} aria-controls="vz-panel-cues" class={pupitreTab === 'cues' ? 'on' : ''} onclick={() => (pupitreTab = 'cues')}><span class="material-symbols-outlined vz-rail-icon" aria-hidden="true">album</span>Cues &amp; Loops</button>
    </div>

    {#if pupitreTab === 'mashup'}
      <div id="vz-panel-mashup" role="tabpanel" aria-labelledby="vz-tab-mashup" class="flex flex-col gap-1.5 min-w-0">
        <!-- ═══ ALC-314 : PARCOURS GUIDÉ EN 3 ÉTAPES — un DJ amateur lit de haut en bas ═══ -->

        <!-- ÉTAPE 1 · RYTHME : caler puis lancer les deux platines -->
        <div class="vz-group-head">
          <span class="vz-group-caption">Étape 1 · Rythme</span>
          <span class="vz-rule flex-1"></span>
          <!-- ALC-325/326 : cohérence d'octave du Deck B — BPM brut hors octave (×1,5 / ×2 / ÷2) :
               on affiche le BPM RÉELLEMENT utilisé par le moteur. Placée DANS la ligne de titre
               d'Étape 1 : information nouvelle, zéro hauteur verticale ajoutée (h-screen préservé). -->
          {#if mixerStore.bpmOctaveB?.folded}
            <span
              class="vz-octave-chip"
              data-severe={mixerStore.bpmOctaveB.severe ? 'true' : 'false'}
              data-testid="deckb-octave-chip"
              title={`Platine B : BPM brut ${mixerStore.bpmOctaveB.rawBpm.toFixed(1)} replié sur l'octave de A (facteur ${mixerStore.bpmOctaveB.octaveFactor})${mixerStore.bpmOctaveB.severe ? ` — écart natif ${mixerStore.bpmOctaveB.nativeDeltaPct} %` : ''}`}
            >
              <span class="material-symbols-outlined vz-octave-ico" aria-hidden="true">graphic_eq</span>
              B {mixerStore.bpmOctaveB.note}
              {#if mixerStore.bpmOctaveB.severe}<span class="vz-octave-warn">ÉCART {mixerStore.bpmOctaveB.nativeDeltaPct} %</span>{/if}
            </span>
          {/if}
          <!-- ALC-466 : le VERDICT de ratio, à côté du repli d'octave. Un pourcentage d'écart ne dit pas
               si le mashup est possible ; « RATIO 3:2 · JOUABLE » le dit, et la cible est dans l'infobulle. -->
          {#if !needAB}
            <span
              class="vz-octave-chip"
              data-testid="tempo-verdict"
              data-playable={tempoNow.playable ? 'true' : 'false'}
              title={tempoNow.detail}
            >
              <span class="material-symbols-outlined vz-octave-ico" aria-hidden="true">{tempoNow.playable ? 'check_circle' : 'sync_problem'}</span>
              {tempoNow.label}
            </span>
          {/if}
          {#if needAB}<span id={reqAbPreparer} class="vz-required">Requiert A + B</span>{/if}
        </div>
        <div class="grid grid-cols-[1.3fr_0.46fr_0.46fr] gap-2 min-w-0">
          <VzKey tier="secondary" icon="straighten" disabled={needAB} reason="Charger les platines A et B" reasonId={reqAbPreparer} onclick={() => { mixerStore.alignTempoAndPhase(); flashConfirm(); }}>Aligner Tempo &amp; Phase</VzKey>
          <!-- ALC-318 : Beat Nudge de la Platine B (±1 temps = 60/BPM) — rattrape en un clic une
               entrée vocale en levée (anacrouse) sans couper le son (seek échantillon-près). -->
          <VzKey tier="ghost" icon="keyboard_double_arrow_left" disabled={!mixerStore.deckB.filePath} reason="Charger la platine B" onclick={() => mixerStore.nudgeDeckBPhaseBeats(-1)}>◄ -1 tps</VzKey>
          <VzKey tier="ghost" icon="keyboard_double_arrow_right" disabled={!mixerStore.deckB.filePath} reason="Charger la platine B" onclick={() => mixerStore.nudgeDeckBPhaseBeats(1)}>+1 tps ►</VzKey>
        </div>
        {#if alignedFlash}<span class="vz-flash">✓ Tempo &amp; phase alignés</span>{/if}

        <!-- ALC-469 — PITCH RÉPARTI (Méthode Ultime, NA7HANMUSIC) : la correction de tempo se partage
             entre les deux platines. Corriger 5 % sur B seule transposé la voix d'un demi-ton ; réparti,
             chaque platine ne bouge que de la moitié. Et le demi-temps d'UNE platine (ZahraneSound :
             « 162 ÷2 = 81 ») reste à portée, avec Key Lock. -->
        <div class="grid grid-cols-[1.5fr_0.4fr_0.4fr_0.4fr_0.4fr] gap-2 min-w-0 items-stretch">
          <VzKey
            expand
            tier={pitchSplit.transparent ? 'secondary' : 'hero'}
            icon="swap_horiz"
            ledColor={pitchSplit.transparent ? '#3fb58a' : '#c9a24a'}
            disabled={needAB}
            reason="Charger les platines A et B"
            reasonId={reqAbPreparer}
            ariaLabel={`Appliquer la correction de tempo répartie entre A et B — ${pitchSplit.label}`}
            title={pitchSplit.detail}
            onclick={applySplitPitch}
          >{pitchSplit.label}</VzKey>
          <VzKey tier="ghost" icon="south" disabled={!mixerStore.deckA.filePath} reason="Charger la platine A" ariaLabel="Platine A : lecture à moitié tempo" title="Platine A ÷2 — lire à 0,5× sans changer la hauteur (Key Lock). Le demi-temps qui fait cohabiter une instru rapide avec une voix lente." onclick={() => foldDeckTempo('A', true)}>A ÷2</VzKey>
          <VzKey tier="ghost" icon="north" disabled={!mixerStore.deckA.filePath} reason="Charger la platine A" ariaLabel="Platine A : lecture au double du tempo" title="Platine A ×2 — lire à 2× sans changer la hauteur (Key Lock)." onclick={() => foldDeckTempo('A', false)}>A ×2</VzKey>
          <VzKey tier="ghost" icon="south" disabled={!mixerStore.deckB.filePath} reason="Charger la platine B" ariaLabel="Platine B : lecture à moitié tempo" title="Platine B ÷2 — lire à 0,5× sans changer la hauteur (Key Lock)." onclick={() => foldDeckTempo('B', true)}>B ÷2</VzKey>
          <VzKey tier="ghost" icon="north" disabled={!mixerStore.deckB.filePath} reason="Charger la platine B" ariaLabel="Platine B : lecture au double du tempo" title="Platine B ×2 — lire à 2× sans changer la hauteur (Key Lock)." onclick={() => foldDeckTempo('B', false)}>B ×2</VzKey>
        </div>
        {#if keySplit.ok}
          <span
            class="vz-octave-chip"
            data-testid="key-split"
            data-transparent={keySplit.transparent ? 'true' : 'false'}
            title={keySplit.detail}
          >
            <span class="material-symbols-outlined vz-octave-ico" aria-hidden="true">piano</span>
            {keySplit.label}
          </span>
        {/if}
        {#if pitchNote}
          <span class="vz-flash" role="status" data-testid="pitch-note">{pitchNote}</span>
        {/if}
        {#if !pitchSplit.transparent && !needAB}
          <span class="vz-flash-warn" role="status">⚠ Pitch hors seuil de transparence : {pitchSplit.transparencyPct} % par platine dépassent la transposition inaudible — la voix change de hauteur. Préférer un montage par MESURES (CALER SUR LA VOIX dans l’éditeur).</span>
        {/if}

        <!-- ÉTAPE 2 · RECETTE : qui garde la musique, qui apporte la voix, et dans quel style -->
        <div class="vz-group-head">
          <span class="vz-group-caption">Étape 2 · Recette</span>
          <span class="vz-rule flex-1"></span>
          <span class="vz-recipe-hint" title={mixerStore.mashupRecipeReason || 'Recette Mashup — la télémétrie HTDemucs recommande automatiquement le meilleur contraste vocal/instrumental'}>{mixerStore.mashupRecipeManual ? 'choix manuel' : 'recommandée'}</span>
        </div>
        <div class="grid grid-cols-[2.1fr_1fr] gap-2 min-w-0 items-center">
          <div class="venezia-switch-rail vz-recipe-rail min-w-0 overflow-hidden" title={mixerStore.mashupRecipeReason || 'Recette Mashup — la télémétrie HTDemucs recommande automatiquement le meilleur contraste vocal/instrumental'}>
            <button type="button" class={autoMashupMode === 'instA_vocB' ? 'on' : ''} onclick={() => { mixerStore.mashupRecipeManual = true; autoMashupMode = 'instA_vocB'; }} title="La platine A garde la musique, la platine B apporte la voix (recette verrouillée manuellement)" aria-label="Musique A + Voix B"><span class="vz-rail-deck" aria-hidden="true">A</span><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">music_note</span><span class="vz-rail-plus" aria-hidden="true">+</span><span class="vz-rail-deck" aria-hidden="true">B</span><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">mic</span></button>
            <button type="button" class={autoMashupMode === 'vocA_instB' ? 'on' : ''} onclick={() => { mixerStore.mashupRecipeManual = true; autoMashupMode = 'vocA_instB'; }} title="La platine A garde la voix, la platine B apporte la musique (recette verrouillée manuellement)" aria-label="Voix A + Musique B"><span class="vz-rail-deck" aria-hidden="true">A</span><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">mic</span><span class="vz-rail-plus" aria-hidden="true">+</span><span class="vz-rail-deck" aria-hidden="true">B</span><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">music_note</span></button>
          </div>
          <div class="venezia-switch-rail vz-profile-rail" role="group" aria-label="Style de mashup">
            <button type="button" class={mixerStore.mashupStyleProfile === 'standard' ? 'on' : ''} title={mixerStore.ostProfileManual ? 'Profil Club — style club standard (choix manuel)' : 'Profil Club — style club standard'} aria-label="Profil Club" onclick={() => mixerStore.setMashupStyleProfile('standard')}><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">nightlife</span></button>
            <button type="button" class={mixerStore.mashupStyleProfile === 'ost-cinema' ? 'on' : ''} title={mixerStore.ostProfileManual ? 'Profil Cinéma / OST — ducking orchestral + ancrage de climax (choix manuel)' : 'Profil Cinéma / OST — ducking orchestral + ancrage de climax (détecté automatiquement par le genre de la piste)'} aria-label="Profil Cinéma / OST" onclick={() => mixerStore.setMashupStyleProfile('ost-cinema')}><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">movie</span></button>
          </div>
        </div>

        <!-- ALC-338 : bascule directe « VOIX A + INST A (COUPER B) » — l'import/collage et l'édition
             de partition vivent désormais dans 03 • ORGUE (ALC-351). -->
        <div class="grid grid-cols-[1.55fr_1fr] gap-2 min-w-0 items-stretch">
          <VzKey
            expand
            tier="secondary"
            icon="mic"
            ledColor="#34d399"
            pressed={mixerStore.isDeckAVocalSoloActive}
            disabled={needAB || mixerStore.deckA.stemsStatus !== 'ready' || mixerStore.deckB.stemsStatus !== 'ready'}
            reason="Préparer les stems (extraction IA) sur A et B"
            ariaLabel={mixerStore.isDeckAVocalSoloActive ? 'Voix A + instrumentaux A actifs, voix B coupée — cliquer pour restaurer la voix B' : 'Activer la voix A avec ses instrumentaux et couper la voix B'}
            onclick={() => mixerStore.switchToFullDeckAVocalsCutB()}
          >VOIX A + INST A (COUPER B)</VzKey>
          <!-- ALC-432 : éditeur de samples — découper / réordonner les stems des deux platines et
               exporter la séquence vers la partition. Même rangée que les actions de Mashup : aucune
               hauteur ajoutée au pupitre (le défilement de la console reste inchangé). -->
          <VzKey
            expand
            tier="secondary"
            icon="content_cut"
            ariaLabel="Éditer les samples — découper et réordonner les stems des Platines A et B, puis exporter vers le Beatgrid"
            disabled={mixerStore.deckA.stemsStatus !== 'ready' && mixerStore.deckB.stemsStatus !== 'ready'}
            reason="Séparer d'abord les stems (extraction IA) d'une platine"
            onclick={() => (sampleEditorOpen = true)}
          >ÉDITER SAMPLES</VzKey>
        </div>
        <!-- ═══ ALC-314 : TIROIR « OUTILS AVANCÉS » — fermé par défaut (Échap pour refermer) ═══ -->
        <button
          type="button"
          class="vz-advanced-toggle {arrAdvOpen ? 'on' : ''}"
          aria-expanded={arrAdvOpen}
          aria-controls="vz-advanced-panel"
          onclick={() => (arrAdvOpen = !arrAdvOpen)}
        >
          <span class="material-symbols-outlined text-[12px]" aria-hidden="true">settings</span>
          Outils avancés
          <span class="material-symbols-outlined text-[13px]" aria-hidden="true">{arrAdvOpen ? 'expand_less' : 'expand_more'}</span>
        </button>
        {#if arrAdvOpen}
          <div id="vz-advanced-panel" class="vz-advanced-panel flex flex-col gap-1.5 min-w-0">
            <div class="flex items-stretch gap-2 min-w-0">
              <div class="flex-1 min-w-0">
                <VzKey
                  expand
                  tier="secondary"
                  icon={mashRunning ? 'progress_activity' : 'auto_awesome'}
                  loading={mashRunning}
                  loadingValue={mashProgress}
                  ready={bothLoaded && !mashRunning}
                  disabled={needAB || mashRunning}
                  reason={mashRunning ? 'Mashup en cours — Annuler pour reprendre la main' : 'Charger les platines A et B'}
                  reasonId={needAB ? reqAbMashup : undefined}
                  onclick={() => void mixerStore.runFullAutoMashup(autoMashupMode, false)}
                >{mashRunning ? `Étape ${mixerStore.autoMashupPipelineState.stepIndex}/5 · Auto-Mashup 1‑Clic` : 'Auto-Mashup 1‑Clic (pipeline complet)'}</VzKey>
              </div>
              {#if mashRunning || mixerStore.autoMashupPipelineState.readyToSaveDuo}
                <VzKey tier="ghost" icon={mashRunning ? 'close' : 'star'} ariaLabel={mashRunning ? 'Annuler le mashup en cours' : 'Sauvegarder le duo'} onclick={mashRunning ? () => mixerStore.cancelFullAutoMashup() : () => mixerStore.saveCurrentAutoMashupDuo()}>{mashRunning ? 'Annuler' : 'Sauvegarder Duo'}</VzKey>
              {/if}
              <button type="button" class="venezia-key h-full w-8 text-[#cdbfa6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]" title="Configurer l'IA Chef d'Orchestre — clé OpenRouter, modèle, mode hors-ligne" aria-label="Configurer l'IA Chef d'Orchestre" onclick={openChefAiModal}><span class="material-symbols-outlined text-[12px]" aria-hidden="true">tune</span></button>
            </div>
            <span class="vz-advanced-hint">Commandes expertes : prompt &amp; modèle IA et pipeline Auto‑Mashup complet.</span>
          </div>
        {/if}
      </div>
    {:else}
      <div id="vz-panel-cues" role="tabpanel" aria-labelledby="vz-tab-cues" class="flex flex-col gap-1.5 min-w-0">
        <!-- ROW 1 / ROW 2 : HOT CUES A|B puis LOOP A/B·TEMPS — 12 colonnes partagées + diviseur gravé -->
        <div class="relative grid grid-cols-12 gap-x-2 gap-y-1.5 min-w-0">
          <div class="vz-divider-v" aria-hidden="true"></div>

          <!-- HOT CUES A (cols 1-6, émeraude) -->
          <div class="col-span-6 flex flex-col gap-1 min-w-0" style="--vz-cue: var(--vz-ch-a);">
            <span class="vz-group-caption" style="color: var(--vz-cue);">Hot Cues A</span>
            <div class="grid grid-cols-2 gap-1 min-w-0">
              {#each CUES as label, i (label)}
                <div class="vz-cuepad">
                  <button
                    type="button"
                    class="vz-cue-set"
                    data-set={mixerStore.deckA.hotCues[i] >= 0 || undefined}
                    data-live={cuePlaying('A', i) || undefined}
                    aria-disabled={!mixerStore.deckA.filePath || undefined}
                    title={mixerStore.deckA.hotCues[i] >= 0 ? `Re-poser ${label} a ${cueTime('A', i)}` : `Poser ${label}`}
                    onclick={() => { if (mixerStore.deckA.filePath) mixerStore.setHotCue('A', i); }}
                  >
                    <span class="vz-led-cue" data-on={mixerStore.deckA.hotCues[i] >= 0 || undefined}></span>
                    <span class="vz-cue-name">{i + 1}-{label}</span>
                    {#if mixerStore.deckA.hotCues[i] >= 0}<span class="vz-cue-time">{cueTime('A', i)}</span>{/if}
                  </button>
                  <button
                    type="button"
                    class="vz-cue-play"
                    aria-label={`Rappeler ${label}`}
                    title={`Rappeler ${label}${mixerStore.deckA.hotCues[i] >= 0 ? ' a ' + cueTime('A', i) : ''}`}
                    aria-disabled={mixerStore.deckA.hotCues[i] < 0 || !mixerStore.deckA.filePath || undefined}
                    onclick={() => mixerStore.recallHotCue('A', i)}
                  ><span class="material-symbols-outlined vz-cue-play-ico" aria-hidden="true">play_arrow</span></button>
                </div>
              {/each}
            </div>
          </div>

          <!-- HOT CUES B (cols 7-12, bleu électrique) -->
          <div class="col-span-6 flex flex-col gap-1 min-w-0" style="--vz-cue: var(--vz-ch-b);">
            <span class="vz-group-caption" style="color: var(--vz-cue);">Hot Cues B</span>
            <div class="grid grid-cols-2 gap-1 min-w-0">
              {#each CUES as label, i (label)}
                <div class="vz-cuepad">
                  <button
                    type="button"
                    class="vz-cue-set"
                    data-set={mixerStore.deckB.hotCues[i] >= 0 || undefined}
                    data-live={cuePlaying('B', i) || undefined}
                    aria-disabled={!mixerStore.deckB.filePath || undefined}
                    title={mixerStore.deckB.hotCues[i] >= 0 ? `Re-poser ${label} a ${cueTime('B', i)}` : `Poser ${label}`}
                    onclick={() => { if (mixerStore.deckB.filePath) mixerStore.setHotCue('B', i); }}
                  >
                    <span class="vz-led-cue" data-on={mixerStore.deckB.hotCues[i] >= 0 || undefined}></span>
                    <span class="vz-cue-name">{i + 1}-{label}</span>
                    {#if mixerStore.deckB.hotCues[i] >= 0}<span class="vz-cue-time">{cueTime('B', i)}</span>{/if}
                  </button>
                  <button
                    type="button"
                    class="vz-cue-play"
                    aria-label={`Rappeler ${label}`}
                    title={`Rappeler ${label}${mixerStore.deckB.hotCues[i] >= 0 ? ' a ' + cueTime('B', i) : ''}`}
                    aria-disabled={mixerStore.deckB.hotCues[i] < 0 || !mixerStore.deckB.filePath || undefined}
                    onclick={() => mixerStore.recallHotCue('B', i)}
                  ><span class="material-symbols-outlined vz-cue-play-ico" aria-hidden="true">play_arrow</span></button>
                </div>
              {/each}
            </div>
          </div>

          <!-- LOOP A · TEMPS (cols 1-6) -->
          <div class="col-span-6 flex flex-col gap-1 min-w-0">
            <span class="vz-group-caption">Loop A · Temps</span>
            <div class="flex items-stretch gap-1 min-w-0">
              {#each LOOPS as l (l)}
                <VzKey size="sm" tier="ghost" pressed={mixerStore.deckA.loopBeats === l} ledColor="var(--vz-ch-a)" disabled={!mixerStore.deckA.filePath} reason="Charger la platine A" onclick={() => mixerStore.setLoop('A', l)}>{l === 0.5 ? '½' : l}</VzKey>
              {/each}
              <VzKey size="sm" tier="ghost" icon="close" ariaLabel="Sortir de la boucle" disabled={mixerStore.deckA.loopBeats === null} reason="Aucune boucle active" onclick={() => mixerStore.setLoop('A', null)}></VzKey>
            </div>
          </div>

          <!-- LOOP B · TEMPS (cols 7-12) -->
          <div class="col-span-6 flex flex-col gap-1 min-w-0">
            <span class="vz-group-caption">Loop B · Temps</span>
            <div class="flex items-stretch gap-1 min-w-0">
              {#each LOOPS as l (l)}
                <VzKey size="sm" tier="ghost" pressed={mixerStore.deckB.loopBeats === l} ledColor="var(--vz-ch-b)" disabled={!mixerStore.deckB.filePath} reason="Charger la platine B" onclick={() => mixerStore.setLoop('B', l)}>{l === 0.5 ? '½' : l}</VzKey>
              {/each}
              <VzKey size="sm" tier="ghost" icon="close" ariaLabel="Sortir de la boucle" disabled={mixerStore.deckB.loopBeats === null} reason="Aucune boucle active" onclick={() => mixerStore.setLoop('B', null)}></VzKey>
            </div>
          </div>
        </div>
        <!-- Règle gravée -->
        <div class="vz-rule"></div>

        <!-- 03 · AJUSTEMENT MANUEL -->
        <div class="vz-group-head">
          <span class="vz-group-caption">03 · Ajustement manuel</span>
          <span class="vz-rule flex-1"></span>
          {#if needAB}<span class="vz-required">Requiert A + B</span>{/if}
        </div>
        <div class="grid grid-cols-[1fr_1fr_1fr_1fr] gap-2 min-w-0">
          <VzKey tier="ghost" icon="fast_rewind" disabled={needAB} reason="Recalage vocal −1 temps (Beat Nudge)" onclick={() => { mixerStore.nudgeVocalPhaseBeats(-1); flashConfirm(); }}>◄ −1T</VzKey>
          <VzKey tier="ghost" icon="fast_forward" disabled={needAB} reason="Recalage vocal +1 temps (Beat Nudge)" onclick={() => { mixerStore.nudgeVocalPhaseBeats(1); flashConfirm(); }}>+1T ►</VzKey>
          <VzKey tier="ghost" icon="replay" disabled={!startSaved} reason="Lancer la lecture d'abord" onclick={returnToCue}>Retour Calage</VzKey>
          <VzKey tier="ghost" icon="restart_alt" disabled={!mixerStore.deckA.filePath && !mixerStore.deckB.filePath} reason="Charger au moins une platine" onclick={() => { mixerStore.resetDeckStems('BOTH'); flashReset(); }}>Reset Stems</VzKey>
        </div>
        {#if resetFlash}<span class="vz-flash">✓ Stems réinitialisés</span>{/if}
        <!-- ALC-299 : le nudge ±1 temps vit ici — son accusé de réception doit s'afficher dans le même panneau. -->
        {#if alignedFlash}<span class="vz-flash">✓ Tempo &amp; phase alignés</span>{/if}
      </div>
    {/if}

    {#if !mashRunning && mixerStore.autoMashupPipelineState.stepLabel !== 'INACTIF'}
      <div class="flex items-center gap-2 px-space-sm py-1 rounded-lg border border-[#edbf7a]/30 bg-[#edbf7a]/10">
        <span class="font-mono text-[9px] font-bold uppercase tracking-widest text-[#e0a860] whitespace-nowrap tabular-nums">{mixerStore.autoMashupPipelineState.stepLabel}</span>
      </div>
    {/if}

    <!-- ALC-227 : relais bidirectionnel armé (attente de la prochaine strophe) -->
    {#if mixerStore.vocalRelayState.pendingTarget !== null}
      <div class="flex items-center justify-between gap-2 px-space-sm py-1 rounded-lg border border-[#edbf7a]/40 bg-[#edbf7a]/10">
        <span class="font-mono text-[10px] font-bold uppercase tracking-widest text-[#e0a860] whitespace-nowrap tabular-nums">VOIX {mixerStore.vocalRelayState.pendingTarget} À {formatTime(mixerStore.vocalRelayState.triggerAtSeconds ?? 0)}</span>
        <button type="button" onclick={() => mixerStore.toggleVocalRelayStep()} title={`Voix de ${mixerStore.vocalRelayState.pendingTarget} coupée — reprise à la prochaine strophe (re-cliquer pour forcer maintenant)`} class="px-2 py-1 rounded border border-[#8c6d3f]/70 bg-[#1a1410] text-[#edbf7a] text-[10px] font-bold uppercase tracking-widest whitespace-nowrap animate-pulse hover:border-[#edbf7a]/70">Forcer maintenant</button>
      </div>
    {/if}
    <!-- ALC-219 : repère temporel vocal A → B lisible en direct (mode ⚡ Auto Voix sync BPM) -->
    {#if mixerStore.mashupLaunchState.mode === 'auto-vocal-wait'}
      <div class="flex items-center gap-2 font-mono text-[9px] tabular-nums whitespace-nowrap">
        <span class="text-emerald-300">Entrée Voix A · {formatTime(mixerStore.mashupLaunchState.targetEntrySeconds ?? 0)}</span>
        <span class="text-outline">→</span>
        <span class="text-[#7dd3fc]">Départ Voix B · {formatTime(mixerStore.mashupLaunchState.vocalStartSeconds ?? 0)}</span>
        <span class="ml-1 inline-flex items-center gap-0.5 rounded border border-[#10b981]/40 bg-[#10b981]/10 px-1 text-emerald-300"><span class="material-symbols-outlined vz-bolt" aria-hidden="true">bolt</span>ALIGNÉ</span>
      </div>
    {/if}
  </div>

</div>

{#if sampleEditorOpen}
  <SampleEditorModal bind:open={sampleEditorOpen} />
{/if}

<style>
  /* ALC-313 : signature visuelle du démarrage de partition — pulsation dorée (jamais de rAF) +
     rotation du glyphe de progression sur le bouton EXÉCUTER, coupées si l'utilisateur réduit
     les animations (accessibilité clavier/vision). */
  .vz-arr-pulse {
    animation: vz-arr-pulse 1.1s ease-in-out infinite;
  }
  .vz-arr-spin {
    animation: vz-arr-spin 1s linear infinite;
  }
  @keyframes vz-arr-pulse {
    0%,
    100% {
      opacity: 1;
      box-shadow: 0 0 0 rgba(237, 191, 122, 0);
    }
    50% {
      opacity: 0.74;
      box-shadow: 0 0 8px rgba(237, 191, 122, 0.75);
    }
  }
  @keyframes vz-arr-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-arr-pulse,
    .vz-arr-spin {
      animation: none;
    }
  }
  /* ALC-229 : primitives horlogères Venezia 1889 — zéro bouton web plat. */
  .venezia-chassis {
    position: relative;
    background: linear-gradient(180deg, #16110e 0%, #100c09 100%);
    border: 1px solid #544738;
    border-radius: 4px;
    box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.85), 0 1px 0 rgba(237, 191, 122, 0.08);
    padding: 8px;
  }
  /* micro-rivets laiton dans les angles supérieurs */
  .venezia-chassis::before,
  .venezia-chassis::after {
    content: '';
    position: absolute;
    top: 4px;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: radial-gradient(circle at 35% 35%, #a88a4f, #5c4a2c);
    box-shadow: 0 0 2px rgba(237, 191, 122, 0.5);
  }
  .venezia-chassis::before { left: 5px; }
  .venezia-chassis::after { right: 5px; }

  .venezia-key {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 2rem;
    border-radius: 3px;
    background: linear-gradient(180deg, #2b231d 0%, #17120e 100%);
    border: 1px solid #665643;
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.32), 0 2px 4px rgba(0, 0, 0, 0.75);
    transition: transform 0.05s ease, filter 0.1s ease, box-shadow 0.1s ease;
    cursor: pointer;
  }
  .venezia-key:active {
    transform: translateY(1px);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.32), 0 1px 2px rgba(0, 0, 0, 0.6);
  }
  .venezia-key:disabled {
    opacity: 0.4;
    cursor: not-allowed;
    filter: saturate(0.4);
  }
  /* cabochon LED serti */
  .venezia-led {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 1px solid #3d3328;
    box-shadow: inset 0 0 2px rgba(0, 0, 0, 0.8);
  }
  .venezia-led.on {
    border-color: #edbf7a;
    background: radial-gradient(circle at 35% 30%, #ffddb0, #b8862f);
    box-shadow: 0 0 6px rgba(237, 191, 122, 0.75);
  }
  .venezia-led.emerald { background: radial-gradient(circle at 35% 30%, #4ff0b0, #0e7a4e); border-color: #10b981; box-shadow: 0 0 6px rgba(16, 185, 129, 0.7); }
  .venezia-led.ruby { background: radial-gradient(circle at 35% 30%, #ff8b76, #a21c10); border-color: #ef4444; box-shadow: 0 0 6px rgba(239, 68, 68, 0.7); }

  .venezia-switch-rail {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    background: #0f0b09;
    border: 1px solid #4a3e31;
    border-radius: 4px;
    box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.85);
  }
  .venezia-switch-rail button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 1.4rem;
    padding: 0 6px;
    border-radius: 3px;
    font-family: ui-monospace, monospace;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.06em;
    white-space: nowrap;
    color: #6f6452;
    border: 1px solid transparent;
    cursor: pointer;
    transition: all 0.12s ease;
  }
  .venezia-switch-rail button.on {
    color: #120d0a;
    background: linear-gradient(180deg, #f0cc88 0%, #9a6f2f 100%); /* curseur laiton doré gravé */
    border-color: #edbf7a;
    box-shadow: 0 0 6px rgba(237, 191, 122, 0.45), inset 0 1px 0 rgba(255, 240, 200, 0.7);
  }

  /* ═══ ALC-299 : sélecteur segmenté 2 onglets du pupitre + touche compacte secondaire ═══ */
  /* Hauteurs explicites : la déclaration CSS n'est pas en @layer, elle doit donc fixer elle-même
     la taille demandée (h-7 / h-6) au lieu de s'en remettre aux utilitaires Tailwind. */
  .vz-tabs {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    align-self: flex-start;
    height: 1.75rem; /* h-7 */
    background: #0f0b09;
    border: 1px solid #4a3e31;
    border-radius: 4px;
    box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.85);
  }
  .vz-tabs button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    padding: 0 10px;
    border-radius: 3px;
    font-family: ui-monospace, monospace;
    font-size: 12px; /* text-xs */
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    white-space: nowrap;
    color: #6f6452;
    border: 1px solid transparent;
    cursor: pointer;
    transition: all 0.12s ease;
  }
  .vz-tabs button:hover { color: #cdbfa6; }
  .vz-tabs button.on {
    color: #120d0a;
    background: linear-gradient(180deg, #f0cc88 0%, #9a6f2f 100%);
    border-color: #edbf7a;
    box-shadow: 0 0 6px rgba(237, 191, 122, 0.45), inset 0 1px 0 rgba(255, 240, 200, 0.7);
  }
  .vz-key-compact {
    height: 1.5rem; /* h-6 */
    padding: 0 0.625rem; /* px-2.5 */
    font-size: 11px;
  }
  /* ALC-300 : rail de recette — les deux boutons se partagent la largeur et ellipsent au lieu
     de déborder du pupitre sur les gabarits étroits (1366×768). */
  /* ALC-339 : recette en symboles — platine + icône Material Symbols (jamais de texte long rogné ;
     l'`aria-label` et le `title` portent la sémantique complète). */
  .vz-recipe-rail button {
    flex: 1 1 0;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 0 4px;
    font-size: 8.5px;
    letter-spacing: 0.02em;
    overflow: hidden;
  }
  .vz-rail-deck {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.04em;
    font-variant-numeric: tabular-nums;
  }
  .vz-rail-plus { font-size: 9px; opacity: 0.7; }
  .vz-rail-ico { font-size: 12px; line-height: 1; }

  /* ═══════════ ALC-230 : pupitre horloger & primitives Venezia 1889 ═══════════ */
  .vz-pupitre { padding: 10px 12px 8px; gap: 8px; }
  .vz-divider-v {
    position: absolute;
    left: 50%;
    top: -2px;
    bottom: -2px;
    width: 1px;
    transform: translateX(-50%);
    background: #0f0b09;
    box-shadow: 1px 0 0 rgba(237, 191, 122, 0.08);
  }
  .vz-group-caption {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.14em;
    line-height: 1.2;
    white-space: nowrap;
    text-transform: uppercase;
    color: var(--vz-text-caption);
  }
  .vz-group-head { display: flex; align-items: center; gap: 8px; min-width: 0; }

  /* ALC-314 : tiroir « Outils avancés » — replié par défaut, animation douce, hauteur bornée
     pour ne jamais comprimer le Rouleau sous `h-screen overflow-hidden`. */
  .vz-advanced-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    height: 22px;
    padding: 0 8px;
    border-radius: 3px;
    border: 1px dashed rgba(205, 191, 166, 0.45);
    background: rgba(32, 26, 23, 0.6);
    font-family: ui-monospace, monospace;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #cdbfa6;
    cursor: pointer;
  }
  .vz-advanced-toggle:hover,
  .vz-advanced-toggle.on {
    border-style: solid;
    border-color: rgba(237, 191, 122, 0.6);
    color: #edbf7a;
  }
  .vz-advanced-toggle:focus-visible {
    outline: 2px solid #edbf7a;
    outline-offset: 2px;
  }
  @keyframes vz-advanced-in {
    from {
      opacity: 0;
      transform: translateY(-3px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .vz-advanced-panel {
    max-height: 118px;
    overflow-y: auto;
    padding: 6px;
    border-radius: 3px;
    border: 1px solid rgba(205, 191, 166, 0.25);
    background: rgba(18, 13, 10, 0.75);
    animation: vz-advanced-in 160ms ease-out;
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-advanced-panel {
      animation: none;
    }
  }
  .vz-advanced-hint,
  .vz-recipe-hint {
    font-family: ui-monospace, monospace;
    font-size: 9px;
    letter-spacing: 0.06em;
    color: #8f8271;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vz-rule { display: block; height: 1px; background: #0f0b09; box-shadow: 0 1px 0 rgba(237, 191, 122, 0.08); }
  .vz-required {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 9px;
    letter-spacing: 0.1em;
    white-space: nowrap;
    text-transform: uppercase;
    color: var(--vz-text-caption);
  }
  .vz-flash-warn {
    display: inline-block; margin-top: 2px; padding: 1px 6px; border-radius: 3px;
    border: 1px solid rgba(237,191,122,.45); background: rgba(237,191,122,.12);
    color: #edbf7a; font: 700 9px/1.6 var(--font-label-sm, ui-monospace, monospace);
    letter-spacing: .06em; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
  }
  .vz-flash {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--vz-ch-a);
  }

  /* ALC-325 : chip de cohérence d'octave du Deck B — BPM brut → BPM utilisé par le moteur.
     ALC-326 : hauteur bornée à la ligne de titre (12 px) pour n'ajouter AUCUNE hauteur au bandeau
     d'Étape 1 — sans quoi la chip (13,5 px + 2 px de bordure) faisait passer la ligne de 12 à 16 px. */
  .vz-octave-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
    height: 12px;
    line-height: 10px;
    padding: 0 5px;
    border-radius: 2px;
    border: 1px solid #4f4539;
    background: #1b1512;
    font-family: ui-monospace, monospace;
    font-size: 9px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.03em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: #edbf7a;
  }
  .vz-octave-chip[data-severe='true'] {
    color: #ffddb0;
    border-color: #7a5a1f;
    background: #221a10;
  }
  .vz-octave-ico {
    font-size: 10px;
    line-height: 10px;
    color: #7d6b52;
  }
  .vz-octave-warn {
    color: #ffb4ab;
    font-weight: 700;
    letter-spacing: 0.06em;
  }

  /* Rails supérieurs : captions lisibles + LED sur le segment CIBLE + icônes Material */
  .vz-rail-caption {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.14em;
    white-space: nowrap;
    text-transform: uppercase;
    color: var(--vz-text-caption);
  }
  .vz-rail-icon { font-size: 13px; margin-right: 2px; }
  .vz-led-rail {
    display: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--vz-led, var(--vz-brass-text));
    box-shadow: 0 0 6px var(--vz-led, var(--vz-brass-text));
    margin-right: 4px;
  }
  .venezia-switch-rail button.on .vz-led-rail { display: inline-block; }
  .vz-legend-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; vertical-align: -1px; box-shadow: 0 0 4px currentColor; }
  .vz-bolt { font-size: 11px; }

  /* ALC-231 : micro-bascule « CLUB | OST » (profil mashup) — compacte, même ligne que la légende Recette */
  .vz-profile-rail { height: 22px; }
  .vz-profile-rail button {
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 9px;
    letter-spacing: 0.08em;
    padding: 0 6px;
  }
  /* ALC-339 : profil Club / Cinéma en icône seule — zone tactile conservée. */
  .vz-profile-rail button .vz-rail-ico { font-size: 13px; margin: 0; }

  /* ALC-231 : repère doré « CLIMAX OST » posé sur la waveform de la platine instrumentale */
  .vz-ost-marker {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 2px 6px;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    white-space: nowrap;
    color: var(--vz-ink-on-brass);
    background: linear-gradient(180deg, var(--vz-brass-hi) 0%, var(--vz-brass-lo) 100%);
    border: 1px solid #8c6d3f;
    border-radius: 4px;
    box-shadow: 0 0 8px rgba(237, 191, 122, 0.55), inset 0 1px 0 rgba(255, 240, 200, 0.6);
  }
  /* ALC-231 : variante marqueur d'entrée voix (ambre plus clair que le climax doré) */
  .vz-ost-marker.vz-ost-entry {
    background: linear-gradient(180deg, #f0d9a8 0%, #c8a05c 100%);
    border-color: #9c7a45;
  }
  /* ALC-238-2 : cartouche doré compact des strophes vocal recalées sur la grille OST 1.0x */
  .vz-stanza-chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 5px;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    white-space: nowrap;
    color: #120d0a;
    background: linear-gradient(180deg, #f5deac 0%, #c89a4e 100%);
    border: 1px solid #8c6d3f;
    border-radius: 3px;
    box-shadow: 0 0 6px rgba(237, 191, 122, 0.5), inset 0 1px 0 rgba(255, 240, 200, 0.65);
  }
  /* ALC-238-3 : fenêtre de respiration orchestrale (zone ambrée hachurée, voix coupée) */
  .vz-breath-zone {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 4px;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    color: rgba(224, 168, 96, 0.95);
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
    background:
      repeating-linear-gradient(135deg, rgba(237, 191, 122, 0.1) 0px, rgba(237, 191, 122, 0.1) 4px, rgba(24, 16, 10, 0) 4px, rgba(24, 16, 10, 0) 8px),
      rgba(184, 115, 51, 0.14);
    border-left: 1px solid rgba(184, 115, 51, 0.4);
    border-right: 1px solid rgba(184, 115, 51, 0.4);
    box-shadow: inset 0 0 10px rgba(0, 0, 0, 0.35);
  }

  /* Pads Hot Cue composés : segment [LED + nom + mm:ss] | [▶ 32 px couleur canal] */
  .vz-cuepad {
    display: grid;
    grid-template-columns: 1fr 32px;
    height: var(--vz-key-h);
    border: 1px solid var(--vz-key-edge);
    border-radius: var(--vz-radius);
    overflow: hidden;
    min-width: 0;
    box-shadow: var(--vz-sh-raised);
    isolation: isolate;
  }
  .vz-cue-set {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 0 8px;
    border: 0;
    border-right: 1px solid #3a3027;
    border-radius: 0;
    background: linear-gradient(180deg, var(--vz-key-top), var(--vz-key-bottom));
    color: var(--vz-text-mid);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
    transition: filter var(--vz-t-hover) var(--vz-ease), background-color var(--vz-t-led) var(--vz-ease);
  }
  .vz-cue-set:hover { filter: brightness(1.08); }
  .vz-cue-set[data-set='true'] { color: var(--vz-cue, var(--vz-text-hi)); }
  .vz-cue-set[data-live='true'] { background: linear-gradient(180deg, #120d0a, #1d1611); }
  .vz-cue-set[aria-disabled='true'] { cursor: not-allowed; color: var(--vz-text-disabled); background: var(--vz-disabled-bg); filter: saturate(0.5); }
  .vz-cue-name { overflow: hidden; text-overflow: ellipsis; }
  .vz-cue-time { font-size: 9px; font-variant-numeric: tabular-nums; opacity: 0.85; margin-left: auto; white-space: nowrap; }
  .vz-cue-play {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    min-width: 32px;
    border: 0;
    border-radius: 0;
    background: linear-gradient(180deg, var(--vz-key-top), var(--vz-key-bottom));
    color: var(--vz-cue, var(--vz-brass-text));
    cursor: pointer;
    transition: filter var(--vz-t-hover) var(--vz-ease);
  }
  .vz-cue-play:hover { filter: brightness(1.15); }
  .vz-cue-play[aria-disabled='true'] { cursor: not-allowed; color: var(--vz-text-disabled); filter: saturate(0.3); }
  .vz-cue-play-ico { font-size: 13px; }
  .vz-led-cue {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
    background: #241d17;
    border: 1px solid #3d3328;
    box-shadow: inset 0 0 2px rgba(0, 0, 0, 0.9);
    transition: background-color var(--vz-t-led) var(--vz-ease), opacity var(--vz-t-led) var(--vz-ease);
  }
  .vz-led-cue[data-on='true'] {
    background: var(--vz-cue, var(--vz-brass-text));
    border-color: var(--vz-cue, var(--vz-brass-text));
    box-shadow: 0 0 6px var(--vz-cue, var(--vz-brass-text));
  }

  /* Mode compact (hauteurs d'écran réduites) : pupitre resserré, rubans ≥ 110 px conservés */
  @media (max-height: 900px) {
    .vz-pupitre { padding: 10px; gap: 8px; }
    .venezia-chassis { padding: 6px; }
  }
</style>