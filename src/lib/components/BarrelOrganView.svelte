<script lang="ts">
  // ALC-365 — 03 • ORGUE : « Orgue de Barbarie » Venezia 1889, refonte ÉPURÉE & TACTILE.
  // UNE barre de commandes (cylindre · transport · partition) et un pied discret (partition + sauvegarde).
  // Le Rouleau garde toute la hauteur restante ; plus de bandeau d'étapes ni de seconde rangée.
  // Aucune logique audio ni store n'est modifiée : on consomme les mêmes actions du store.
  import { mixerStore, type DeckId } from '$lib/stores/mixer.svelte';
  // ALC-426 : score de risque musical (trois indicateurs bornés) — loi pure, testée hors DOM.
  import { musicalRiskScore, riskValueLabel, vocalSpansFromTimeline } from '$lib/utils/musicalRisk';
  import ArrangementEditorModal from './ArrangementEditorModal.svelte';
  import ArrangementRoll from './ArrangementRoll.svelte';
  import VzKey from './VzKey.svelte';
  import { generateChefArrangementScore, libraryIpc, type ArrangementScore } from '$lib/ipc/client';
  import { chefAiState, loadChefAiConfig, openChefAiModal } from '$lib/stores/chefAi.svelte';
  import { computeBarEnergyMap, computeVocalSpans } from '$lib/utils/barEnergyMap';
  import { UI_LABELS } from '$lib/utils/uiLabels';
  import { axisBarsForScore, beatSecOf, deckBarsOf, scoreExtentBars, scoreExtentBarsWithTail } from '$lib/utils/rollDisplay';
  import { measureIndexForTime } from '$lib/utils/beatgrid';
  import { formatElapsed } from '$lib/utils/taskProgress';
  import { taskProgressStore } from '$lib/stores/taskProgress.svelte';
  import { arrangementPlaybackLabel, arrangementPlaybackLabelCompact } from '$lib/utils/arrangementLaunch';
  import { enforceNoVocalOverlap, serializeArrangementScore } from '$lib/audio/stemMix';

  // Platine maître et zoom par défaut de la fenêtre du Rouleau.
  let target = $state<DeckId>('A');
  let zoom = $state<number>(16);
  // ALC-357 : mode SUIVI du mini-ruban panoramique — partagé avec le Rouleau via `bind:follow`.
  let rollFollow = $state(true);

  /** ALC-344 : ouverture de l'éditeur visuel de partition (modale large). */
  let arrEditorOpen = $state(false);

  // ── Import / collage de partition (migré du Beatgrid) ──────────────────────────────────────
  let arrPasteOpen = $state(false);
  let arrPasteText = $state('');
  let arrPasteError = $state<string | null>(null);
  async function collerPartition() {
    arrPasteError = null;
    try {
      const txt = await navigator.clipboard.readText();
      if (txt && txt.trim()) {
        const r = mixerStore.importArrangementScoreText(txt);
        if (!r.ok) {
          arrPasteText = txt;
          arrPasteError = r.error;
          arrPasteOpen = true;
        }
        return;
      }
      arrPasteOpen = true;
    } catch {
      arrPasteOpen = true;
    }
  }
  function submitPartition() {
    if (!arrPasteText.trim()) return;
    const r = mixerStore.importArrangementScoreText(arrPasteText);
    if (!r.ok) {
      arrPasteError = r.error;
      return;
    }
    arrPasteText = '';
    arrPasteError = null;
    arrPasteOpen = false;
  }
  /** Charge un fichier .json depuis le disque (aucun IPC : lecture locale `FileReader`). */
  function onPartitionFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files && input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const txt = typeof reader.result === 'string' ? reader.result : '';
      const r = mixerStore.importArrangementScoreText(txt);
      if (!r.ok) {
        arrPasteText = txt;
        arrPasteError = `Fichier ${file.name} — ${r.error}`;
        arrPasteOpen = true;
        return;
      }
      arrPasteText = '';
      arrPasteError = null;
      arrPasteOpen = false;
      // ALC-359 : la grille se RECENTRE sur la tête de lecture après un import réussi (mode SUIVI).
      rollFollow = true;
    };
    reader.onerror = () => {
      arrPasteError = `Lecture impossible du fichier ${file.name}`;
      arrPasteOpen = true;
    };
    reader.readAsText(file);
    input.value = '';
  }
  function closePasteZone() {
    arrPasteOpen = false;
    arrPasteText = '';
    arrPasteError = null;
  }

  // ── Sélecteur rapide de partition/cylindre pré-écrit (base d'apprentissage) ──────────────────
  let savedScores = $state<ArrangementScore[]>([]);
  async function loadSavedScores() {
    try {
      savedScores = await libraryIpc.listArrangementScores(
        mixerStore.deckA.filePath ?? null,
        mixerStore.deckB.filePath ?? null
      );
    } catch {
      savedScores = [];
    }
  }
  $effect(() => {
    // Recharge le catalogue quand le duo change (aucune écriture, lecture seule de la base).
    void mixerStore.deckA.filePath;
    void mixerStore.deckB.filePath;
    void loadSavedScores();
  });
  function onSelectScore(e: Event) {
    const sel = e.currentTarget as HTMLSelectElement;
    const id = sel.value;
    sel.value = '';
    if (!id) return;
    const found = savedScores.find((s) => s.id === id);
    if (found) {
      mixerStore.importArrangementScoreText(found.scoreJson);
      // ALC-359 : la note de sauvegarde reprend celle du cylindre choisi (aucune note inventée).
      if (typeof found.rating === 'number' && found.rating > 0) saveRating = found.rating;
    }
    rollFollow = true;
  }

  // ── IA Chef d'Orchestre (migré du Beatgrid) ─────────────────────────────────────────────────
  let saveRating = $state(5);
  const ostGenre = (g: string) => /ost|cinéma|cinema|soundtrack|score/i.test(g || '');
  const popGenre = (g: string) => /pop/i.test(g || '');
  const rockGenre = (g: string) => /rock/i.test(g || '');
  function currentSpecialty(): string {
    const a = mixerStore.getDeck('A');
    const b = mixerStore.getDeck('B');
    const aLow = (a.stemsMeta?.vocalActivityRatio ?? 0.5) < 0.12;
    const bLow = (b.stemsMeta?.vocalActivityRatio ?? 0.5) < 0.12;
    const ostR = ostGenre(a.genre) || ostGenre(b.genre);
    if (aLow && bLow && ostR) return ostGenre(a.genre) && ostGenre(b.genre) ? 'ost-medley' : 'ost-crossover';
    if (aLow !== bLow && ostR) return 'ost-vocal';
    if ((popGenre(a.genre) && rockGenre(b.genre)) || (popGenre(b.genre) && rockGenre(a.genre))) return 'pop-rock';
    return 'ost-vocal';
  }
  let genSource = $state<'openrouter' | 'deterministic-fallback' | null>(null);
  let genFallbackReason = $state<string | null>(null);
  let isGeneratingArrangement = $state(false);
  let genStartedAt = $state(0);
  let genNowMs = $state(Date.now());
  let _genTimer: number | undefined;
  const genClockLabel = $derived(isGeneratingArrangement ? formatElapsed(genStartedAt, genNowMs) : '00:00');
  function startGenClock() {
    genStartedAt = Date.now();
    genNowMs = Date.now();
    window.clearInterval(_genTimer);
    _genTimer = window.setInterval(() => {
      genNowMs = Date.now();
    }, 1000);
  }
  function stopGenClock() {
    window.clearInterval(_genTimer);
    _genTimer = undefined;
  }
  $effect(() => () => window.clearInterval(_genTimer));
  async function genererChef() {
    const a = mixerStore.getDeck('A');
    const b = mixerStore.getDeck('B');
    if (!a.filePath || !b.filePath) return;
    if (!chefAiState.loaded) await loadChefAiConfig();
    if (!chefAiState.configured && chefAiState.mode !== 'offline') {
      // ALC-365 : la configuration de l'IA s'ouvre d'elle-même — plus de touche « réglage » isolée.
      openChefAiModal();
      return;
    }
    taskProgressStore.startTask({ id: 'chef-ia', label: 'Chef IA • DeepSeek V4.1', progress: null, accent: 'gold' });
    isGeneratingArrangement = true;
    startGenClock();
    try {
      const barEnergyMapA = computeBarEnergyMap({
        bpm: mixerStore.effectiveBpmA || 120,
        durationSec: a.durationSeconds,
        stemEnvelopes: mixerStore.getPlayer('A')?.getStemEnvelopes() ?? undefined,
        fallbackEnvelope: a.waveformPeaks,
      });
      const barEnergyMapB = computeBarEnergyMap({
        bpm: mixerStore.effectiveBpmB || 120,
        durationSec: b.durationSeconds,
        stemEnvelopes: mixerStore.getPlayer('B')?.getStemEnvelopes() ?? undefined,
        fallbackEnvelope: b.waveformPeaks,
      });
      // ALC-412 : plages chantées RÉELLES (résolution d'une mesure) — c'est ce qui permet au Chef
      // d'Orchestre de placer ses relais ENTRE deux phrases au lieu de trancher en pleine voix
      // (« effet guillotine ») et de faire entrer B sur une plage chantée plutôt que sur un trou.
      const vocalSpansA = computeVocalSpans({
        bpm: mixerStore.effectiveBpmA || 120,
        durationSec: a.durationSeconds,
        stemEnvelopes: mixerStore.getPlayer('A')?.getStemEnvelopes() ?? undefined,
      });
      const vocalSpansB = computeVocalSpans({
        bpm: mixerStore.effectiveBpmB || 120,
        durationSec: b.durationSeconds,
        stemEnvelopes: mixerStore.getPlayer('B')?.getStemEnvelopes() ?? undefined,
      });
      const json = await generateChefArrangementScore(
        {
          bpm: mixerStore.effectiveBpmA || 120,
          camelotKey: a.camelotKey,
          genre: a.genre,
          vocalActivityRatio: a.stemsMeta?.vocalActivityRatio ?? null,
          barEnergyMap: barEnergyMapA,
          title: a.trackTitle || null,
          artist: a.artist || null,
          vocalSpans: vocalSpansA,
        },
        {
          bpm: mixerStore.effectiveBpmB || 120,
          camelotKey: b.camelotKey,
          genre: b.genre,
          vocalActivityRatio: b.stemsMeta?.vocalActivityRatio ?? null,
          barEnergyMap: barEnergyMapB,
          title: b.trackTitle || null,
          artist: b.artist || null,
          vocalSpans: vocalSpansB,
        }
      );
      const lecture = lireSourcePartition(json);
      genSource = lecture.source;
      genFallbackReason = lecture.fallbackReason;
      mixerStore.importArrangementScoreText(json);
    } catch (err) {
      mixerStore.arrangementError = err instanceof Error ? err.message : 'Génération IA échouée';
    } finally {
      stopGenClock();
      isGeneratingArrangement = false;
      taskProgressStore.endTask('chef-ia');
    }
  }
  function lireSourcePartition(json: string): {
    source: 'openrouter' | 'deterministic-fallback' | null;
    fallbackReason: string | null;
  } {
    try {
      const parsed: unknown = JSON.parse(json);
      if (typeof parsed === 'object' && parsed !== null) {
        const obj = parsed as { source?: unknown; fallbackReason?: unknown };
        const source =
          obj.source === 'openrouter' || obj.source === 'deterministic-fallback' ? obj.source : null;
        const fallbackReason =
          typeof obj.fallbackReason === 'string' && obj.fallbackReason.length > 0 ? obj.fallbackReason : null;
        return { source, fallbackReason };
      }
    } catch {
      /* JSON inattendu — l'import affiche déjà l'erreur de validation */
    }
    return { source: null, fallbackReason: null };
  }
  async function sauverPartition() {
    const score = mixerStore.activeArrangementScore;
    if (!score) return;
    const a = mixerStore.getDeck('A');
    const b = mixerStore.getDeck('B');
    try {
      await libraryIpc.saveArrangementScore({
        title: score.title,
        trackAId: a.filePath ?? null,
        trackBId: b.filePath ?? null,
        specialty: currentSpecialty(),
        masterBpm: (score.masterBpm ?? mixerStore.effectiveBpmA) || 120,
        camelotA: a.camelotKey,
        camelotB: b.camelotKey,
        scoreJson: JSON.stringify(score),
        rating: saveRating,
      });
      mixerStore.arrangementError = null;
      void loadSavedScores();
    } catch (err) {
      mixerStore.arrangementError = err instanceof Error ? err.message : 'Échec de la sauvegarde';
    }
  }

  // ── État de la partition (une seule vérité store) ───────────────────────────────────────────
  const arrScore = $derived(mixerStore.activeArrangementScore);
  const arrRunning = $derived(mixerStore.isArrangementRunning);
  const arrAtStart = $derived(mixerStore.arrangementAtStart);
  const bothLoaded = $derived(!!mixerStore.deckA.filePath && !!mixerStore.deckB.filePath);
  const needAB = $derived(!bothLoaded);

  const rollBarsA = $derived(deckBarsOf(mixerStore.deckA.durationSeconds || 0, beatSecOf(mixerStore.effectiveBpmA, mixerStore.deckA.gridOctave || 1)));
  /**
   * ALC-426 — Score de risque musical : la loi pure lit la télémétrie DÉJÀ disponible (clés Camelot des
   * deux platines, BPM affichés — donc verrouillés pendant la lecture — et plages chantées de la
   * partition courante, déduites de sa timeline). Aucun appel réseau, aucun calcul dans le template.
   */
  const riskScore = $derived.by(() =>
    musicalRiskScore(
      {
        camelotA: mixerStore.deckA.camelotKey || null,
        camelotB: mixerStore.deckB.camelotKey || null,
        bpmA: mixerStore.bpmDisplayFor('A'),
        bpmB: mixerStore.bpmDisplayFor('B'),
        spansA: vocalSpansFromTimeline(
          (mixerStore.activeArrangementScore?.timeline ?? []) as { bar: number; deckA?: string[]; deckB?: string[] }[],
          'A',
          rollAxis
        ),
        spansB: vocalSpansFromTimeline(
          (mixerStore.activeArrangementScore?.timeline ?? []) as { bar: number; deckA?: string[]; deckB?: string[] }[],
          'B',
          rollAxis
        ),
      },
      rollAxis
    )
  );

  const rollBarsB = $derived(deckBarsOf(mixerStore.deckB.durationSeconds || 0, beatSecOf(mixerStore.effectiveBpmB, mixerStore.deckB.gridOctave || 1)));
  const rollTotalBars = $derived(Math.max(1, rollBarsA, rollBarsB));
  /**
   * ALC-430 (lot 2) : l'axe du Rouleau va jusqu'à la FIN RÉELLE de la partition — le dernier repère tient
   * la queue qu'il peut réellement jouer (bornée par la durée effective des platines), au lieu de la
   * nominale d'un chapitre qui coupait la mesure à M58 alors que l'audio continuait.
   */
  const rollLastChapterEnd = $derived(arrScore ? scoreExtentBarsWithTail(arrScore.timeline, rollTotalBars) : 1);
  const rollAxis = $derived(
    axisBarsForScore({
      lastChapterEnd: rollLastChapterEnd,
      barsA: rollBarsA,
      barsB: rollBarsB,
      totalBars: rollTotalBars,
      hasScore: !!arrScore && arrScore.timeline.length > 0,
    })
  );
  const rollMeasure = $derived.by(() => {
    const axisBar = mixerStore.arrangementBarNow;
    if (axisBar != null) return Math.max(1, axisBar);
    const d = mixerStore.getDeck(target);
    const bs = beatSecOf(target === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB, d.gridOctave || 1);
    return Math.max(1, measureIndexForTime(d.elapsedSeconds ?? 0, bs));
  });
  // ALC-231 : repères visuels OST

  /** Témoin zéro chevauchement vocal — vrai si aucun bloc de la partition ne porte deux voix. */
  const vocalOverlap = $derived.by(() => {
    const s = arrScore;
    if (!s) return false;
    return s.timeline.some(
      (c) => (c.deckA ?? []).includes('vocals') && (c.deckB ?? []).includes('vocals')
    );
  });
  /** Scelle la partition : retire la voix superflue (anti-chevauchement) puis la recharge. */
  function sealNoVocalOverlap() {
    const s = arrScore;
    if (!s) return;
    const clean = enforceNoVocalOverlap(s.timeline, 'A');
    const r = mixerStore.importArrangementScoreText(serializeArrangementScore({ ...s, timeline: clean }));
    if (!r.ok) mixerStore.arrangementError = r.error;
  }
</script>

<div class="flex flex-col flex-1 min-h-0 overflow-hidden gap-1" data-testid="barrel-organ-view">
  <!-- ═══ ALC-365 : UNE SEULE BARRE, TROIS BLOCS ══════════════════════════════════════════════
       Gauche — CYLINDRE + IMPORTER JSON + COLLER ; Centre — transport (ÉCOUTER / PAUSE,
       STOP M1), compteur M<n> / M<total> et SUIVI ; Droite — GÉNÉRER PARTITION et
       ZOOM ÉDITEUR (jamais tronqué). Retirés : le bandeau d'étapes numérotées, la seconde rangée
       de commandes, les boutons superposés au centre du rouleau, la pastille de trace et le
       réglage IA isolé (la configuration s'ouvre seule au premier lancement). Toutes les icônes
       sont des Material Symbols (16 px, currentColor) — aucun emoji coloré. -->
  <div class="vz-organ-rail" role="toolbar" aria-label="Orgue de Barbarie — cylindre, transport et partition">
    <div class="vz-organ-line vz-organ-line-1" role="group" aria-label="Transport et pilotage de la lecture (partition)">
    <div class="vz-organ-main" role="group" aria-label="Transport de la partition">
      <VzKey
        expand
        cap="brass"
        tier={arrScore ? 'hero' : 'secondary'}
        icon={mixerStore.startingArrangement ? 'progress_activity' : arrRunning ? 'pause' : 'play_arrow'}
        ledColor={arrRunning ? '#3fb58a' : arrAtStart ? '#6b6152' : '#c9a24a'} /* ALC-369 : LED d'état, plus jamais du texte brut dans le span */
        loading={mixerStore.startingArrangement}
        sweep={mixerStore.startingArrangement}
        pressed={arrRunning}
        disabled={!arrScore}
        reason="Charger ou créer une partition pour pouvoir l’écouter"
        reasonId="organ-need-score"
        ariaLabel={mixerStore.startingArrangement
          ? 'Démarrage de la partition en cours'
          : arrRunning
            ? 'Mettre la partition en pause'
            : 'Écouter la partition'}
        title={
          mixerStore.startingArrangement
            ? 'Démarrage en cours (stems, calage, reprise des moteurs) — cliquer pour annuler'
            : arrRunning
              ? 'Mettre la partition en pause (l’audio s’arrête, la tête reste où elle est)'
              : `Écouter la partition depuis M${mixerStore.arrangementReturnBar} (démarrage simultané A + B)`
        }
        onclick={() => {
          mixerStore.traceArrangement(
            'clic Écouter la partition',
            'starting=' + mixerStore.startingArrangement + ' playing=' + mixerStore.arrangementScorePlaying
          );
          mixerStore.toggleArrangementPlayback();
        }}
      ><span class="vz-organ-wide">{arrangementPlaybackLabel({
        starting: mixerStore.startingArrangement,
        playing: arrRunning,
        hasScore: true,
        ended: mixerStore.partitionEnded,
      })}</span><span class="vz-organ-compact">{arrangementPlaybackLabelCompact({
        starting: mixerStore.startingArrangement,
        playing: arrRunning,
        hasScore: true,
        ended: mixerStore.partitionEnded,
      })}</span></VzKey>
      <!-- ALC-350 : STOP M1 — arrêt net et retour au point d'origine (M1 / 00:00). -->
      <span class="vz-organ-fix">
      <VzKey
        tier="secondary"
        cap="oxblood"
        icon="stop"
        ledColor="var(--vz-brass-hi)"
        pressed={arrRunning || !arrAtStart}
        disabled={!arrScore}
        reason="Charger ou créer une partition pour pouvoir revenir à M1"
        ariaLabel="Arrêter et revenir à M1"
        title={`ARRÊT M1 — Arrêter la lecture et revenir à la mesure M${mixerStore.arrangementReturnBar} (00:00), prêt à relancer en un clic`}
        onclick={() => mixerStore.stopAndRewindToM1()}
      >ARRÊT M1</VzKey>
      </span>
      <span
        class="vz-organ-counter font-mono tabular-nums"
        data-testid="organ-counter"
        title={mixerStore.arrangementBarNow != null ? `Mesure courante de la partition (axe maître) / étendue du Rouleau — ${mixerStore.arrangementCurrentCueLabel ?? 'section en cours'}` : `Mesure courante de la platine ${target} / étendue du Rouleau`}
      >M{rollMeasure} / M{rollAxis}</span>
      <!-- ALC-369 : « POSITION ROULEAU » retiré du texte visible (il forçait « ESPACE lecture/pause »
           à se tronquer sur le bord droit) ; le nom complet reste dans l'infobulle du compteur. -->
      <!-- ALC-357 : touche SUIVI — elle pilote la fenêtre du ruban du Rouleau (`bind:follow`) et
           s'éteint d'elle-même dès qu'un geste manuel déplace le ruban. -->
      <button
        type="button"
        class="vz-organ-follow {rollFollow ? 'on' : ''}"
        data-testid="organ-follow"
        aria-pressed={rollFollow}
        title={rollFollow ? UI_LABELS.rollFollowOn : UI_LABELS.rollFollowOff}
        onclick={() => (rollFollow = !rollFollow)}
      ><span class="material-symbols-outlined" aria-hidden="true">{rollFollow ? 'my_location' : 'location_disabled'}</span>{UI_LABELS.rollFollow}</button>
    </div>
      <!-- ALC-368 : raccourcis clavier rappelés discrètement, sans encombrer le transport. -->
      <span class="vz-organ-keys" data-testid="organ-shortcuts" title={UI_LABELS.shortcutsHintTitle}
        ><span class="material-symbols-outlined" aria-hidden="true">keyboard</span>{UI_LABELS.shortcutsHint}</span>

    <!-- ALC-389 : UNE SEULE RANGÉE — le cylindre, le transport et la génération vivaient sur deux
         lignes qui se disputaient la même largeur, avec un compteur M<n>/M<total> au milieu. Ils
         forment désormais une seule barre : charger ‖ jouer ‖ éditer. -->
    <div class="vz-organ-block" role="group" aria-label="Cylindre et chargement d’une partition">
      <select
        class="vz-organ-select"
        aria-label="Sélectionner une partition ou un cylindre pré-écrit"
        title="Partition pré-écrite (cylindre) — charger une partition notée du duo courant"
        onchange={onSelectScore}
      >
        <option value="">CYLINDRE</option>
        {#each savedScores as s (s.id)}
          <option value={s.id}>{s.title} • {s.rating}★ • {s.specialty}</option>
        {/each}
      </select>
      <!-- IMPORTER JSON — sélecteur de fichier natif (.json), validé par la MÊME loi que le collage. -->
      <label
        class="vz-organ-mini"
        data-testid="organ-importer"
        title="IMPORTER JSON — choisir sur le disque un fichier .json de partition (version + timeline)"
      >
        <span class="material-symbols-outlined" aria-hidden="true">upload_file</span>
        <span class="vz-organ-wide">IMPORTER JSON</span>
        <span class="vz-organ-compact">IMPORTER</span>
        <input
          type="file"
          accept=".json,application/json"
          class="sr-only"
          aria-label="Importer une partition JSON"
          onchange={onPartitionFile}
        />
      </label>
      <span class="vz-organ-fix">
        <VzKey
          tier="secondary"
          cap="ivory"
          icon="content_paste"
          ariaLabel="Coller une partition JSON (presse-papiers, champ ou fichier .json)"
          title="COLLER — presse-papiers immédiat, sinon champ de collage ou fichier .json"
          onclick={() => void collerPartition()}
        ><span class="vz-organ-wide">COLLER PARTITION</span><span class="vz-organ-compact">COLLER</span></VzKey>
      </span>
    </div>

    <span class="vz-organ-sep" aria-hidden="true"></span>

    <!-- ALC-389 : ÉDITER — action SECONDAIRE (ivoire). Elle ne dispute plus le laiton à GÉNÉRER
         PARTITION : une seule action principale par barre. Le zoom, lui, vit dans la règle du rouleau
         (`VUE 16 · 8 · 4 · TOUT`), plus ici. -->
    <span class="vz-organ-editor"><VzKey
      tier="secondary"
      cap="ivory"
      icon="edit_note"
      ariaLabel="Ouvrir l’éditeur précis de partition"
      title="ÉDITER — ouvrir l’éditeur précis de partition (une ligne par bloc)"
      onclick={() => (arrEditorOpen = true)}
    >ÉDITER</VzKey></span>

    <span class="vz-organ-sep" aria-hidden="true"></span>

    <div class="vz-organ-block-end vz-organ-end" role="group" aria-label="Partition — génération et édition">
      <!-- ALC-426 — SCORE DE RISQUE MUSICAL : trois indicateurs mesurés AVANT de générer (écart Camelot,
           écart de tempo normalisé, recouvrement des plages chantées de la partition courante). Aucun
           chiffre inventé : une source manquante s'écrit `—`. -->
      <span class="vz-risk" role="group" aria-label="Score de risque musical" data-testid="risk-score">
        <span
          class="vz-risk-chip"
          data-level={riskScore.collision.level}
          data-testid="risk-collision"
          title={`Collision fréquentielle — ${riskScore.collision.detail}`}
        ><span class="vz-risk-cap">COL.</span><span class="vz-risk-val">{riskValueLabel(riskScore.collision)}</span></span>
        <span
          class="vz-risk-chip"
          data-level={riskScore.phraseDrift.level}
          data-testid="risk-drift"
          title={`Dérive de phrasé — ${riskScore.phraseDrift.detail}`}
        ><span class="vz-risk-cap">PHR.</span><span class="vz-risk-val">{riskValueLabel(riskScore.phraseDrift)}</span></span>
        <span
          class="vz-risk-chip"
          data-level={riskScore.density.level}
          data-testid="risk-density"
          title={`Densité vocale — ${riskScore.density.detail}`}
        ><span class="vz-risk-cap">DEN.</span><span class="vz-risk-val">{riskValueLabel(riskScore.density)}</span></span>
      </span>
      <VzKey
        tier={arrScore ? 'secondary' : 'hero'}
        cap="brass"
        icon={isGeneratingArrangement ? 'progress_activity' : 'auto_awesome'}
        ledColor="var(--vz-brass-hi)"
        loading={isGeneratingArrangement}
        sweep={isGeneratingArrangement}
        disabled={needAB || isGeneratingArrangement}
        reason={isGeneratingArrangement ? 'Génération IA en cours…' : 'Charger les platines A et B'}
        reasonId="organ-need-ab"
        ariaLabel="Générer la partition du cylindre avec l’IA Chef d’Orchestre"
        title="GÉNÉRER PARTITION — composer la partition du cylindre avec l’IA Chef d’Orchestre"
        onclick={() => void genererChef()}
      >{isGeneratingArrangement ? `Génération… ${genClockLabel}` : 'GÉNÉRER PARTITION'}</VzKey>
    </div>

    </div>
    <span id="organ-need-ab" class="sr-only">Charger les platines A et B pour générer une partition.</span>
    <span id="organ-need-score" class="sr-only">Charger ou créer une partition pour l’écouter.</span>
  </div>

  {#if arrPasteOpen}
    <div class="vz-organ-paste flex flex-col gap-1 min-w-0 px-2" data-testid="partition-paste-zone">
      <div class="flex items-stretch gap-1.5 min-w-0">
        <textarea
          bind:value={arrPasteText}
          rows="2"
          aria-label="JSON de partition à coller"
          placeholder="Collez ici le JSON de la partition (objet avec « version » et « timeline »)…"
          class="vz-organ-paste-input min-w-0 flex-1 rounded border border-[#edbf7a]/40 bg-[#120d0a] px-2 py-1 font-mono text-[11px] text-[#d6c8b8]"
        ></textarea>
        <div class="flex flex-col gap-1 shrink-0">
          <button type="button" class="venezia-key h-8 px-2 text-[11px] font-bold uppercase tracking-wider text-[#e0a860] whitespace-nowrap" onclick={submitPartition}><span class="material-symbols-outlined text-[12px]" aria-hidden="true">check</span>Importer</button>
          <label class="venezia-key h-8 px-2 text-[11px] font-bold uppercase tracking-wider text-[#cdbfa6] cursor-pointer whitespace-nowrap" title="Charger un fichier .json depuis le disque">
            <span class="material-symbols-outlined text-[12px]" aria-hidden="true">upload_file</span>Fichier
            <input type="file" accept=".json,application/json" class="sr-only" aria-label="Charger un fichier JSON de partition" onchange={onPartitionFile} />
          </label>
        </div>
        <button type="button" class="venezia-key h-8 w-8 text-[11px] text-outline shrink-0" aria-label="Annuler le collage" onclick={closePasteZone}>✕</button>
      </div>
      {#if arrPasteError}
        <span class="font-mono text-[11px] font-bold uppercase tracking-widest text-[#ffb4ab] whitespace-nowrap truncate" role="alert" aria-live="assertive" data-testid="partition-paste-error">⚠ {arrPasteError}</span>
      {/if}
    </div>
  {/if}

  {#if mixerStore.arrangementError}
    <div class="flex items-center justify-between gap-2 mx-2 px-2 py-1 rounded border border-red-500/50 bg-red-500/15" role="alert" aria-live="assertive">
      <span class="material-symbols-outlined text-[13px] text-[#ffb4ab] shrink-0" aria-hidden="true">error</span>
      <span class="font-mono text-[11px] font-bold uppercase tracking-widest text-[#ffb4ab] whitespace-nowrap truncate flex-1" title={mixerStore.arrangementError} data-testid="organ-arrangement-error">⚠ {mixerStore.arrangementError}</span>
      <button type="button" class="px-1 text-[11px] text-[#ffb4ab]" aria-label="Fermer l'erreur" onclick={() => { mixerStore.arrangementError = null; }}>✕</button>
    </div>
  {/if}

  {#if mixerStore.arrangementWarning}
    <div class="flex items-center justify-between gap-2 mx-2 px-2 py-0.5 rounded border border-[#e0a860]/50 bg-[#e0a860]/10">
      <span class="material-symbols-outlined text-[13px] text-[#e0a860] shrink-0" aria-hidden="true">info</span>
      <span class="font-mono text-[11px] font-bold uppercase tracking-widest text-[#e0a860] whitespace-nowrap truncate flex-1" data-testid="arrangement-warning" title={mixerStore.arrangementWarning}>{mixerStore.arrangementWarning}</span>
      <button type="button" class="px-1 text-[11px] text-[#e0a860]" aria-label="Masquer l'avertissement" onclick={() => { mixerStore.arrangementWarning = null; }}>✕</button>
    </div>
  {/if}

  <!-- Corps : le Rouleau (carton perforé à huit registres) prend TOUTE la hauteur restante. -->
  <div class="vz-organ-stage">
    <ArrangementRoll
      {zoom}
      {target}
      {genSource}
      {genFallbackReason}
      isGenerating={isGeneratingArrangement}
      bind:follow={rollFollow}
    />
  </div>

  <!-- Pied de vue discret : titre de partition, témoin des voix et les seules actions de partition. -->
  <div class="vz-organ-foot" role="group" aria-label="Partition — état et sauvegarde">
    <button
      type="button"
      class="vz-organ-witness {vocalOverlap ? 'off' : 'on'}"
      data-testid="organ-witness"
      aria-pressed={!vocalOverlap}
      aria-disabled={!arrScore || undefined}
      title={!arrScore ? 'Charger une partition pour vérifier les chevauchements vocaux' : vocalOverlap ? 'Chevauchement vocal détecté — cliquer pour sceller la partition (retrait d’une voix)' : 'Aucune mesure ne porte deux voix simultanées'}
      onclick={sealNoVocalOverlap}
    >
      <span class="material-symbols-outlined" aria-hidden="true">{vocalOverlap ? 'voice_over_off' : 'verified'}</span>
      <span class="sr-only">ZÉRO CHEVAUCHEMENT</span>
    </button>
    <span class="vz-organ-score" data-testid="organ-score-title" title={arrScore ? `Partition chargée — ${arrScore.title}` : 'Aucune partition sur le cylindre'}>{arrScore ? arrScore.title : 'Aucune partition chargée'}</span>
    <span class="vz-organ-foot-rule" aria-hidden="true"></span>
    <button type="button" class="vz-organ-save" disabled={!arrScore} title="SAUVER — enregistrer la partition dans la base d'apprentissage (arrangement_scores)" onclick={() => void sauverPartition()}>
      <span class="material-symbols-outlined" aria-hidden="true">bookmark_add</span>SAUVER
    </button>
    <span class="vz-organ-foot-sep" aria-hidden="true"></span>
    <button
      type="button"
      class="vz-organ-save ghost"
      data-testid="organ-effacer"
      aria-label="Effacer la partition chargée"
      title="Effacer la partition"
      onclick={() => mixerStore.clearArrangementScore()}
    >
      <span class="material-symbols-outlined" aria-hidden="true">delete</span><span class="vz-organ-wide">EFFACER</span>
    </button>
  </div>

  <ArrangementEditorModal bind:open={arrEditorOpen} />
</div>

<style>
  /* ALC-365 : la VUE est son propre conteneur de requête — les libellés se replient sur sa largeur
     RÉELLE (643 px en 1366×768, 820 px en 1920×1080) au lieu de se faire rogner. */
  [data-testid='barrel-organ-view'] { container-type: inline-size; }

  /* ── La barre unique : trois blocs, gouttières chiffrées, aucun chevauchement ─────────────── */
  /* ALC-426 — Score de risque : trois pastilles discrètes, chiffres tabulaires, 11 px minimum. */
  .vz-risk {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .vz-risk-chip {
    display: inline-flex;
    align-items: baseline;
    gap: 3px;
    padding: 1px 5px;
    border: 1px solid var(--vz-line, #3b3125);
    border-radius: 4px;
    background: rgba(18, 13, 10, 0.85);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-risk-cap { color: #8b7860; letter-spacing: 0.06em; }
  .vz-risk-val { color: #e5d5b5; font-weight: 700; }
  .vz-risk-chip[data-level='faible'] .vz-risk-val { color: #a7f3d0; }
  .vz-risk-chip[data-level='moyen'] .vz-risk-val { color: #ffd79a; }
  .vz-risk-chip[data-level='eleve'] .vz-risk-val { color: #ffb4ab; }
  .vz-risk-chip[data-level='inconnu'] .vz-risk-val { color: #6b5c49; }
  @media (max-width: 1180px) {
    /* Écran étroit : les pastilles se replient en rangée dédiée, jamais tronquées. */
    .vz-risk { order: -1; width: 100%; justify-content: flex-end; }
  }

  .vz-organ-rail {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.125rem;
    min-width: 0;
    flex: 0 0 auto;
    padding: 0.125rem 0.25rem;
    overflow: hidden;
    background: linear-gradient(180deg, #16110e 0%, #100c09 100%);
    border-bottom: 1px solid #4f4539;
    /* ALC-352 : la barre est dans un plan SUPÉRIEUR à la scène du rouleau — aucune surcouche de la
       grille (liste d'aide des raccourcis, bandeau de génération, cartouche) ne peut la recouvrir,
       donc les boutons ÉCOUTER / STOP M1 / GÉNÉRER PARTITION / ZOOM ÉDITEUR restent toujours cliquables. */
    position: relative;
    z-index: 3;
  }
  /* ALC-368 : DEUX RAILS PROPRES — le Pilotage live (34 px) au-dessus, la Partition/Fichiers
     (30 px, préparation) en dessous. Chaque rangée pousse son bloc de droite à l'extrémité
     (`margin-left:auto`) et réserve à ÉCOUTER une largeur mini qui interdit toute troncature. */
  /* ALC-389 : la rangée unique peut se REPLIER au lieu d'être rognée. `overflow: hidden` sur le rail
     coupait la fin de la ligne (cylindre, importer, coller, éditer, générer) sans le dire. */
  .vz-organ-line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; row-gap: 0.25rem; min-width: 0; }
  /* ALC-389 : le rappel clavier est le SEUL élément qui cède — il était `flex: 0 1 auto` et poussait
     cylindre / importer / coller / éditer / générer hors du cadre à 1366 px. Sa liste reste offerte par
     le « ? » du rouleau. */
  .vz-organ-keys { display: inline-flex; align-items: center; gap: 0.25rem; flex: 0 1 auto; max-width: 18rem; min-width: 0; overflow: hidden;
    font-family: ui-monospace, monospace;
    font-size: 12px;
    color: #c9b79a;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .vz-organ-keys .material-symbols-outlined { font-size: 13px; color: #c9a24a; }
  .vz-organ-line-1 { min-height: 34px; }
  /* ALC-389 : plus de seconde rangée — les touches de la barre unique prennent la hauteur de la
     première (30 px), et non plus 26 px. */
  /* `:global()` : les touches vivent dans VzKey.svelte — une classe d'enfant n'est pas visible ici. */
  .vz-organ-line-1 :global(.vz-key) { height: 30px; }
  .vz-organ-line :global(.vz-key) { height: 30px; }
  .vz-organ-main :global(.vz-key) { min-width: 126px; }
  .vz-organ-end { margin-left: auto; }
  /* ALC-368 : le sélecteur CYLINDRE et l'IMPORTEUR reçoivent le relief d'une touche Venezia 1889 —
     plus aucune commande plate dans la vue Orgue. */
  /* ALC-389 : le sélecteur CYLINDRE reste un puits sombre (c'est un menu), mais il prend la HAUTEUR
     des touches (30 px) ; l'IMPORTEUR, qui est une ACTION, reçoit la matière ivoire — il était un
     label discret que personne ne reconnaissait comme un bouton. */
  .vz-organ-select {
    border: 1px solid var(--vz-cap-brass-wall, #6b5222);
    border-radius: 6px;
    background: linear-gradient(180deg, #2b231d 0%, #17120e 100%);
    box-shadow: inset 0 1px 0 rgba(255, 221, 176, 0.12), inset 0 -1px 0 rgba(233, 200, 119, 0.1);
    color: #f3dfbd;
    height: 30px;
  }
  .vz-organ-select:active,
  .vz-organ-mini:active { transform: translateY(1px); }

  /* ALC-352 : la scène du rouleau est isolée et respire (aucun chevauchement avec la barre). */
  .vz-organ-stage {
    position: relative;
    z-index: 0;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    padding: 0.25rem 0.5rem 0;
  }
  .vz-organ-block {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    min-width: 0;
    /* ALC-389 : un bloc d'actions ne cède plus sa largeur — la rangée se replie au lieu de rogner. */
    flex: 0 0 auto;
  }
  .vz-organ-block-end { display: flex; align-items: center; gap: 0.3rem; flex: 0 0 auto; }
  .vz-organ-sep { flex: 0 0 auto; width: 1px; height: 1.375rem; background: #3a3027; }
  /* Enveloppe NON compressible d'une commande critique (le libellé ne se rogne jamais). */
  .vz-organ-fix { display: flex; flex: 0 0 auto; }
  /* ALC-369/389 : ÉDITER est une touche SECONDAIRE — le laiton est réservé à GÉNÉRER PARTITION. */
  /* ALC-389 : plus de filet or forcé — la matière du capot (ivoire) porte elle-même la hiérarchie. */
  .vz-organ-main {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
    flex: 0 1 auto;
  }
  .vz-organ-counter {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #edcf9a;
    white-space: nowrap;
    flex: 0 0 auto;
  }
  .vz-organ-select {
    /* ALC-389 : 30 px, la hauteur des touches voisines — CYLINDRE détonnait à 24 px. */
    height: 30px;
    max-width: 10rem;
    /* Plancher de largeur : le sélecteur ne peut plus être étranglé (« — CYL… »). */
    min-width: 5rem;
    flex: 0 1 auto;
    background: linear-gradient(180deg, #2b231d 0%, #17120e 100%);
    color: #f3dfbd;
    border: 1px solid var(--vz-cap-brass-wall, #6b5222);
    border-radius: 6px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    padding: 0 0.35rem;
    white-space: nowrap;
    box-shadow: inset 0 1px 0 rgba(255, 221, 176, 0.12), inset 0 -1px 0 rgba(233, 200, 119, 0.1);
  }
  .vz-organ-select:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  /* IMPORTER JSON — même facture biseautée que les autres touches, jamais une icône orpheline. */
  /* ALC-389 : IMPORTER est une ACTION — elle prend la matière ivoire d'une touche, à 30 px comme
     ses voisines. Sous un fond sombre et à 28 px, elle se lisait comme une étiquette. */
  .vz-organ-mini {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    height: 30px;
    padding: 0 0.6rem;
    border-radius: 6px;
    border: 1px solid var(--vz-cap-ivory-wall, #a2874f);
    background: linear-gradient(180deg, #f8eeda 0%, #e6d4ad 52%, #c9b184 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 2px 0 #a2874f, 0 3px 6px rgba(0, 0, 0, 0.5);
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #2a1d10;
    white-space: nowrap;
    cursor: pointer;
    flex: 0 0 auto;
    transition: filter 120ms ease, transform 80ms ease;
  }
  .vz-organ-mini .material-symbols-outlined { font-size: 14px; }
  .vz-organ-mini:hover { filter: brightness(1.12); }
  .vz-organ-mini:active { transform: translateY(1px); }
  .vz-organ-mini:focus-within { outline: 2px solid #edbf7a; outline-offset: 1px; }
  /* Touche SUIVI — même facture que la touche du ruban du Rouleau. */
  .vz-organ-follow {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    height: 1.5rem;
    padding: 0 0.45rem;
    border-radius: 999px;
    border: 1px solid rgba(140, 109, 63, 0.65);
    background: #120d0a;
    font-family: 'JetBrains Mono', monospace;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #b9a68c;
    white-space: nowrap;
    cursor: pointer;
    transition: filter 120ms ease, transform 80ms ease;
  }
  .vz-organ-follow .material-symbols-outlined { font-size: 11px; }
  .vz-organ-follow.on { border-color: rgba(237, 191, 122, 0.8); background: rgba(237, 191, 122, 0.16); color: #edcf9a; }
  .vz-organ-follow:hover { filter: brightness(1.12); }
  .vz-organ-follow:active { transform: translateY(1px); }
  .vz-organ-follow:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-organ-wide { display: inline; }
  .vz-organ-compact { display: none; }
  .vz-organ-paste-input { resize: none; }
  .vz-organ-paste-input:focus { outline: 2px solid #edbf7a; outline-offset: -1px; }

  /* ── Pied de vue : titre de partition + SAUVER / EFFACER, séparés pour éviter un clic fatal ── */
  .vz-organ-foot {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
    flex: 0 0 auto;
    height: 1.75rem;
    padding: 0 0.5rem;
    background: linear-gradient(0deg, #16110e 0%, #100c09 100%);
    border-top: 1px solid #4f4539;
    position: relative;
    z-index: 3;
  }
  .vz-organ-foot-rule { flex: 1 1 auto; height: 1px; background: #3a3027; }
  /* ALC-369 : filet laiton (or profond), marge élargie pour séparer nettement SAUVER du bouton EFFACER. */
  .vz-organ-foot-sep { flex: 0 0 auto; width: 1.5px; height: 1rem; margin: 0 0.5rem 0 0.15rem; background: var(--vz-gold-deep, #8c6a2f); }
  .vz-organ-score {
    min-width: 0;
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: 'JetBrains Mono', monospace;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #ecd9ad;
  }
  .vz-organ-witness {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    height: 1.25rem;
    padding: 0 0.4rem;
    border-radius: 3px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    white-space: nowrap;
    flex: 0 0 auto;
    cursor: pointer;
    transition: filter 120ms ease, transform 80ms ease;
  }
  .vz-organ-witness .material-symbols-outlined { font-size: 13px; }
  .vz-organ-witness.on {
    border: 1px solid rgba(16, 185, 129, 0.5);
    background: rgba(16, 185, 129, 0.1);
    color: #34d399;
  }
  .vz-organ-witness.off {
    border: 1px solid rgba(224, 168, 96, 0.5);
    background: rgba(224, 168, 96, 0.12);
    color: #e0a860;
  }
  .vz-organ-witness[aria-disabled='true'] { opacity: 0.45; cursor: not-allowed; }
  .vz-organ-witness:hover:not([aria-disabled='true']) { filter: brightness(1.08); }
  .vz-organ-witness:active:not([aria-disabled='true']) { transform: translateY(1px); }
  .vz-organ-witness:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-organ-save {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    height: 1.5rem;
    padding: 0 0.45rem;
    border: 1px solid rgba(224, 168, 96, 0.45);
    border-radius: 3px;
    background: linear-gradient(180deg, rgba(224, 168, 96, 0.18), rgba(224, 168, 96, 0.08));
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.16);
    font-family: 'JetBrains Mono', monospace;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #e0a860;
    white-space: nowrap;
    cursor: pointer;
    flex: 0 0 auto;
    transition: filter 120ms ease, transform 80ms ease;
  }
  .vz-organ-save .material-symbols-outlined { font-size: 13px; }
  .vz-organ-save.ghost { padding: 0 0.35rem; background: transparent; border-color: rgba(140, 109, 63, 0.4); color: #a4937f; box-shadow: none; }
  .vz-organ-save:hover:not(:disabled) { filter: brightness(1.1); }
  .vz-organ-save:active:not(:disabled) { transform: translateY(1px); }
  .vz-organ-save:disabled { opacity: 0.4; cursor: not-allowed; }
  .vz-organ-save:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }

  /* ── Repli au gabarit étroit : aucun libellé amputé ──────────────────────────────────────── */
  @container (max-width: 52rem) {
    /* Sous 52 rem de vue (643 px à 1366×768, 820 px à 1920×1080) : les formes longues cèdent la place
       à leur forme courte (le nom accessible et l'infobulle restent entiers) et, si la rangée ne
       tient toujours pas, elle se REPLIE sur deux rangées dédiées — jamais un libellé rogné, jamais
       deux commandes superposées. Les blocs ne se compriment plus : ils passent à la ligne. */
    .vz-organ-wide { display: none; }
    .vz-organ-compact { display: inline; }
    .vz-organ-rail { gap: 0.25rem; row-gap: 0.2rem; padding: 0.125rem 0.2rem; flex-wrap: wrap; }
    .vz-organ-block,
    .vz-organ-block-end,
    .vz-organ-main { flex: 0 0 auto; }
    .vz-organ-sep { display: none; }
    .vz-organ-select { max-width: 7.5rem; min-width: 4.5rem; }
  }
  /* ALC-389 : sous 1600 px de fenêtre, le rappel clavier sort du flux — il occupait la moitié d'une
     ligne et repoussait cylindre / importer / coller / éditer / générer à la ligne suivante, où elles
     se lisaient comme des boutons perdus. La liste reste offerte par le « ? » du rouleau. */
  @media (max-width: 1600px) {
    .vz-organ-keys { display: none; }
  }
</style>