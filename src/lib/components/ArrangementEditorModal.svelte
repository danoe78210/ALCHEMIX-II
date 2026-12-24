<!--
  ALC-344 / ALC-346 — Éditeur visuel de partition d'arrangement (`MashupArrangementScore` v1.0).
  Colonne gauche : blocs éditables. Colonne droite : VISION GRAPHIQUE DU RÉSULTAT.
  Deux orientations, verticale par défaut : « haut → bas » (une ligne par bloc, hauteur ∝ durée réelle,
  moitiés Platine A émeraude / Platine B bleu, règle de temps) et « gauche → droite » (pistes empilées).
  Le choix est mémorisé. Le JSON brut reste accessible à la demande (`&#123; &#125; Code JSON`) et
  copiable en un clic en pied. Charte Venezia 1889 ; la page hôte garde `h-screen overflow-hidden`.
-->
<script lang="ts">
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import {
    arrangementBlockSpans,
    arrangementBlocksFromTimeline,
    arrangementClock,
    arrangementPreviewSummary,
    arrangementTimelineFromBlocks,
    buildEditedArrangementScore,
    buildPresetArrangementScore,
    enforceNoVocalOverlap,
    parseAndValidateArrangementScore,
    serializeArrangementScore,
    ARRANGEMENT_EDITOR_BREATH_BARS,
    ARRANGEMENT_EDITOR_HPF_HZ,
    ARRANGEMENT_EDITOR_LPF_HZ,
    ARRANGEMENT_EDITOR_TURN_BARS,
    type ArrangementBlockSpan,
    type ArrangementEditorBlock,
    type ArrangementPresetId,
    type ArrangementPresetMeta,
    type MashupArrangementScore,
  } from '$lib/audio/stemMix';
  import { nominalChapterBars } from '$lib/utils/rollDisplay'; // ALC-421 : même échelle que le Rouleau
  import {
    arrangementVerticalTimeline,
    timelineVisibleWindow,
    TIMELINE_ROW_ROOMY_PX,
    TIMELINE_RULER_WIDTH_PX,
  } from '$lib/utils/arrangementTimeline';
  import {
    blockContent,
    blockRoleInfo,
    cycleFilterValue,
    filterDetail,
    filterGlyph,
    filterName,
    MAP_LEGEND,
    mapSegmentKind,
    type BlockRoleInfo,
    type FilterValue,
  } from '$lib/utils/editorRows';
  import {
    choosePreviewMode,
    readStoredPreviewMode,
    storePreviewMode,
    type EditorOrientation,
  } from '$lib/utils/arrangementPreview';

  let { open = $bindable(false) }: { open: boolean } = $props();

  /** Contexte du duo : tout est lu sur les platines chargées, rien n'est inventé. */
  const meta = $derived.by((): ArrangementPresetMeta => ({
    titleA: mixerStore.deckA.trackTitle || '',
    titleB: mixerStore.deckB.trackTitle || '',
    bpmA: mixerStore.effectiveBpmA || 0,
    bpmB: mixerStore.effectiveBpmB || 0,
    camelotA: mixerStore.deckA.camelotKey || '',
    camelotB: mixerStore.deckB.camelotKey || '',
  }));

  let blocks = $state<ArrangementEditorBlock[]>([]);
  let masterBpm = $state(0);
  let titleDraft = $state('');
  /**
   * ALC-419 — Partition de référence de la session d'édition : c'est elle qui porte les valeurs
   * scellées côté Rust (`eq.duckGainDb`, `deckB.sourceStartBar`, filtres de fermeture) que l'éditeur
   * ne touche pas. Elle est posée au chargement, puis à chaque import JSON valide (le texte saisi
   * devient la référence). Sans elle, appliquer la partition la reconstruisait de zéro et écrasait
   * ces valeurs par les défauts de l'éditeur.
   */
  let baseScore = $state<MashupArrangementScore | null>(null);
  /** Anti-chevauchement vocal : actif par défaut (doctrine anti-brouhaha du projet). */
  let antiOverlap = $state(true);
  /** Source de vérité de l'affichage : les blocs (visuel) ou le JSON (vue à la demande). */
  let source = $state<'blocks' | 'json'>('blocks');
  let jsonOpen = $state(false);
  let jsonText = $state('');
  let jsonError = $state<string | null>(null);
  let copied = $state(false);
  let openError = $state<string | null>(null);
  let initialised = $state(false);
  let copiedTimer: number | undefined;
  let overlayEl = $state<HTMLDivElement | null>(null);
  /** Bloc mis en évidence : le lien entre la mini-carte et la liste n'est plus à construire. */
  let activeIndex = $state(0);
  /** Bloc brièvement surligné après un clic sur la mini-carte (900 ms, jamais un état qui traîne). */
  let flashIndex = $state<number | null>(null);
  let flashTimer: number | undefined;

  // Références : le champ JSON est lu VIVANT au moment du clic (un collage peut ne pas avoir été
  // reflété dans l'état si l'événement a été avalé) — ALC-348.
  let jsonEl = $state<HTMLTextAreaElement | null>(null);

  // Références des cartes (colonne gauche), du canevas vertical et du défilement horizontal.
  let blockEls: (HTMLElement | null)[] = [];
  let rowEls: (HTMLElement | null)[] = [];
  let scrollHost = $state<HTMLDivElement | null>(null);
  let verticalScroll = $state<HTMLDivElement | null>(null);
  let chronoEl = $state<HTMLDivElement | null>(null);
  /** Fenêtre réellement visible dans la chronologie verticale (jamais une estimation). */
  let scrollTop = $state(0);
  let viewportPx = $state(0);
  /** Dépassement de la vue horizontale (détecté par mesure, pas deviné). */
  let overflow = $state(false);

  const DEFAULT_PRESET: ArrangementPresetId = 'call-response';

  /** Les deux platines, les quatre stems et les deux vues : une seule table chacune. */
  const DECK_ROWS = [{ deck: 'A' as const, tone: 'a' }, { deck: 'B' as const, tone: 'b' }];
  const STEM_PILLS: {
    stem: ArrangementEditorBlock['deckA'][number];
    ico: string;
    txt: string;
    full: string;
  }[] = [
    { stem: 'vocals', ico: 'mic', txt: 'Voix', full: 'Voix' },
    { stem: 'drums', ico: 'album', txt: 'Batt', full: 'Batterie' },
    { stem: 'bass', ico: 'graphic_eq', txt: 'Basse', full: 'Basse' },
    { stem: 'other', ico: 'piano', txt: 'Inst', full: 'Instru' },
  ];
  const LANES: { deck: 'A' | 'B'; tone: 'a' | 'b'; name: string }[] = [
    { deck: 'A', tone: 'a', name: 'Platine A' },
    { deck: 'B', tone: 'b', name: 'Platine B' },
  ];

  /**
   * ALC-421 — MÊME ÉCHELLE DES DEUX CÔTÉS DE L'ÉCRAN. La durée nominale du dernier bloc n'est plus un 8
   * figé : elle suit la loi du Rouleau (`nominalChapterBars`, médiane des chapitres précédents), donc
   * l'éditeur et le rouleau annoncent le même `M<n> / M<axe>` sur la même partition — sans rembourrage.
   * Deux passes pures (aucune boucle réactive) : la première donne les durées des chapitres fermés, la
   * seconde geometry sur la nominale commune.
   */
  const firstPassSpans = $derived(arrangementBlockSpans(blocks));
  const sharedNominalBars = $derived(
    nominalChapterBars(firstPassSpans.filter((s) => !s.last).map((s) => s.bars))
  );
  /** Durées, contenu et répartition : tout vient de lois pures (`stemMix`), donc testable sans UI. */
  const spans = $derived(arrangementBlockSpans(blocks, sharedNominalBars));
  const summary = $derived(arrangementPreviewSummary(blocks, masterBpm, sharedNominalBars));
  const totalBars = $derived(Math.max(1, summary.totalBars));
  const barSeconds = $derived(summary.barSeconds > 0 ? summary.barSeconds : 2);
  const lastBar = $derived(spans.length ? spans[spans.length - 1].bar : 1);
  /** Durée affichée par carte : indexée sur la liste des blocs affichés (ordre d'édition). */
  const barsByBlock = $derived.by(() => {
    const map = new Map<number, number>();
    for (const s of spans) map.set(s.index, s.bars);
    return map;
  });
  /** Départ de chaque bloc dans la partition, en « m:ss » — une seule loi pour la carte ET le pied. */
  const spanClocks = $derived.by(() => {
    const map = new Map<number, string>();
    let barsBefore = 0;
    for (const span of spans) {
      map.set(span.index, arrangementClock(barsBefore * barSeconds));
      barsBefore += span.bars;
    }
    return map;
  });
  /** Chronologie verticale : positions et hauteurs de la loi pure, enrichies du contenu du bloc. */
  const vertical = $derived.by(() => {
    const timeline = arrangementVerticalTimeline(spans);
    const byIndex = new Map(spans.map((s) => [s.index, s]));
    let barsBefore = 0;
    const rows = timeline.rows.flatMap((row) => {
      const span = byIndex.get(row.index);
      if (!span) return [];
      const clock = arrangementClock(barsBefore * barSeconds);
      barsBefore += row.bars;
      return [{ ...row, span, clock }];
    });
    return { rows, ticks: timeline.ticks, totalBars: timeline.totalBars, totalPx: timeline.totalPx };
  });
  const visibleWindow = $derived(timelineVisibleWindow(vertical.rows, scrollTop, viewportPx));
  const hiddenBelow = $derived(visibleWindow.hiddenBelow);
  const hiddenAbove = $derived(visibleWindow.hiddenAbove);
  const jsonBadge = $derived(jsonError ? 'JSON INVALIDE' : 'JSON VALIDE');

  /** Un seul endroit décrit ce qu'une moitié de ligne (ou un segment) porte pour une platine. */
  function halfOf(span: ArrangementBlockSpan, deck: 'A' | 'B') {
    return deck === 'A'
      ? { voice: span.vocalsA, drums: span.drumsA, bass: span.bassA, other: span.otherA, filter: span.filterA }
      : { voice: span.vocalsB, drums: span.drumsB, bass: span.bassB, other: span.otherB, filter: span.filterB };
  }

  $effect(() => {
    if (!open) return;
    // Focus posé sur la SURFACE de dialogue (déjà `tabindex=-1` + role=dialog) : Échap est donc
    // toujours capté, sans emprisonner le focus ni ajouter un tabindex à un élément non interactif.
    overlayEl?.focus?.();
  });

  /** Hauteur de fenêtre de la chronologie verticale : mesurée, pour compter les blocs hors champ. */
  $effect(() => {
    const el = verticalScroll;
    if (!el) return;
    viewportPx = el.clientHeight;
    scrollTop = el.scrollTop;
    const observer = new ResizeObserver(() => (viewportPx = el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  });

  function applyPreset(preset: ArrangementPresetId) {
    const score = buildPresetArrangementScore(preset, meta);
    // ALC-419 : un motif est une partition complète (son `eq` est celui de l'éditeur) — il devient la
    // référence de la session, sinon l'ancienne partition continuerait de fournir un en-tête absent.
    baseScore = score;
    const timeline = antiOverlap ? enforceNoVocalOverlap(score.timeline, 'A') : score.timeline;
    blocks = arrangementBlocksFromTimeline(timeline);
    masterBpm = score.masterBpm ?? meta.bpmA;
    titleDraft = score.title;
    source = 'blocks';
    jsonError = null;
    activeIndex = 0;
  }

  $effect(() => {
    if (!open) {
      initialised = false;
      return;
    }
    if (initialised) return;
    initialised = true;
    copied = false;
    openError = null;
    jsonError = null;
    jsonOpen = false;
    activeIndex = 0;
    // Pré-chargement : la partition active du Beatgrid si elle existe, sinon le motif par défaut.
    const existing = mixerStore.activeArrangementScore;
    if (existing) {
      // ALC-419 : la partition ACTIVE est la seule source de vérité — aucune réhydratation d'un ancien
      // brouillon, et son en-tête (EQ, calage, filtres scellés) est conservé pour l'application.
      baseScore = existing;
      const timeline = antiOverlap ? enforceNoVocalOverlap(existing.timeline, 'A') : existing.timeline;
      blocks = arrangementBlocksFromTimeline(timeline);
      masterBpm = existing.masterBpm ?? meta.bpmA;
      titleDraft = existing.title;
      source = 'blocks';
      return;
    }
    applyPreset(DEFAULT_PRESET);
  });

  /** JSON en direct : régénéré depuis les blocs tant que l'utilisateur n'édite pas le texte. */
  $effect(() => {
    if (!open || source !== 'blocks') return;
    jsonText = serializeArrangementScore(
      buildEditedArrangementScore(blocks, { ...meta, masterBpm, title: titleDraft }, baseScore)
    );
    jsonError = null;
  });

  function markBlocks() {
    source = 'blocks';
  }

  /** Stems d'une platine dans un bloc — un seul endroit qui connaît le modèle (`deckA`/`deckB`). */
  function stemsOf(block: ArrangementEditorBlock, deck: 'A' | 'B') {
    return deck === 'A' ? block.deckA : block.deckB;
  }

  /** Copie d'un bloc avec la liste de stems d'UNE platine remplacée (jamais d'écriture en place). */
  function withStems(
    block: ArrangementEditorBlock,
    deck: 'A' | 'B',
    stems: ArrangementEditorBlock['deckA']
  ): ArrangementEditorBlock {
    return deck === 'A' ? { ...block, deckA: stems } : { ...block, deckB: stems };
  }

  /** Coche/décoche un stem d'un bloc ; l'anti-chevauchement retire `vocals` de l'autre platine. */
  function toggleStem(index: number, deck: 'A' | 'B', stem: ArrangementEditorBlock['deckA'][number]) {
    const b = blocks[index];
    if (!b) return;
    const on = stemsOf(b, deck).includes(stem);
    const next = on ? stemsOf(b, deck).filter((s) => s !== stem) : [...stemsOf(b, deck), stem];
    const other: 'A' | 'B' = deck === 'A' ? 'B' : 'A';
    let patched: ArrangementEditorBlock = withStems(b, deck, next);
    if (antiOverlap && stem === 'vocals' && !on) {
      patched = withStems(patched, other, stemsOf(patched, other).filter((s) => s !== 'vocals'));
    }
    blocks = blocks.map((x, i) => (i === index ? patched : x));
    activeIndex = index;
    markBlocks();
  }

  function addBlock() {
    const last = blocks[blocks.length - 1];
    const bar = blocks.length ? Math.max(1, (last?.bar ?? 0) + ARRANGEMENT_EDITOR_TURN_BARS) : 1;
    blocks = [
      ...blocks,
      {
        bar,
        label: `Bloc ${blocks.length + 1}`,
        deckA: ['drums', 'bass', 'other'],
        deckB: [],
        filterA: 'none',
        filterB: 'none',
      },
    ];
    activeIndex = blocks.length - 1;
    markBlocks();
  }

  function removeBlock(index: number) {
    blocks = blocks.filter((_, i) => i !== index);
    if (activeIndex >= blocks.length) activeIndex = Math.max(0, blocks.length - 1);
    markBlocks();
  }

  function setBlockBar(index: number, value: string) {
    const n = Number.parseInt(value, 10);
    blocks = blocks.map((b, i) => (i === index ? { ...b, bar: Number.isFinite(n) && n >= 1 ? n : b.bar } : b));
    markBlocks();
  }

  function setBlockLabel(index: number, value: string) {
    blocks = blocks.map((b, i) => (i === index ? { ...b, label: value } : b));
    markBlocks();
  }

  /** Un clic sur la mini-carte : on va au bloc ET on le surligne une seconde. */
  function selectFromMap(index: number) {
    focusBlock(index);
    flashIndex = index;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => (flashIndex = null), 900) as unknown as number;
  }

  /** Micro-bouton de filtre : Ø → ↗ HPF → ↘ LPF → Ø. La loi est dans `editorRows`, pas ici. */
  function cycleFilter(index: number, deck: 'A' | 'B') {
    const current = (deck === 'A' ? blocks[index]?.filterA : blocks[index]?.filterB) ?? 'none';
    setBlockFilter(index, deck, cycleFilterValue(current as FilterValue));
  }

  /**
   * Dupliquer : la copie prend la place LIBÉRÉE par sa propre durée, donc toutes les mesures
   * suivantes glissent d'autant. Sans ce glissement, deux blocs partageraient la même borne et
   * le bloc copié n'aurait aucune durée — une partition qui ment.
   */
  function duplicateBlock(index: number) {
    const src = blocks[index];
    if (!src) return;
    const dur = Math.max(1, barsByBlock.get(index) ?? ARRANGEMENT_EDITOR_TURN_BARS);
    const copy: ArrangementEditorBlock = {
      ...src,
      bar: src.bar + dur,
      label: `${src.label || `Bloc ${index + 1}`} (copie)`,
      deckA: [...src.deckA],
      deckB: [...src.deckB],
    };
    const shifted = blocks.map((b, i) => (i > index ? { ...b, bar: b.bar + dur } : b));
    blocks = [...shifted.slice(0, index + 1), copy, ...shifted.slice(index + 1)];
    activeIndex = index + 1;
    flashIndex = index + 1;
    markBlocks();
  }

  /** Contenu d'un bloc, lu par la rangée : silence, respiration instrumentale, ou voix. */
  function contentOf(index: number) {
    const b = blocks[index];
    return b ? blockContent(b.deckA, b.deckB) : 'silence';
  }

  /**
   * ALC-422 — rôle affiché d'un bloc : LA MÊME loi pure alimente le badge de la rangée et le segment de
   * la mini-carte (`mapSegmentKind` en dérive), donc les deux ne peuvent plus se contredire — c'était
   * l'écart constaté sur M65 (segment vert « Voix A » alors qu'aucune voix A n'est écrite).
   */
  function roleOf(index: number): BlockRoleInfo {
    const b = blocks[index];
    return b ? blockRoleInfo(b.deckA, b.deckB) : blockRoleInfo([], []);
  }

  /** Détail réel du filtre d'une platine dans un bloc (`1400 Hz · 16t`, `Ø` si aucun filtre). */
  function filterOf(block: ArrangementEditorBlock | undefined, deck: 'A' | 'B') {
    return deck === 'A' ? block?.filterA : block?.filterB;
  }

  function filterHzOf(block: ArrangementEditorBlock | undefined, deck: 'A' | 'B') {
    return deck === 'A' ? block?.filterAFreqHz : block?.filterBFreqHz;
  }

  function filterRampOf(block: ArrangementEditorBlock | undefined, deck: 'A' | 'B') {
    return deck === 'A' ? block?.filterARampBeats : block?.filterBRampBeats;
  }

  function filterDetailOf(block: ArrangementEditorBlock | undefined, deck: 'A' | 'B') {
    return filterDetail((filterOf(block, deck) ?? 'none') as FilterValue, filterHzOf(block, deck), filterRampOf(block, deck));
  }

  /** Type + détail du filtre d'une platine — un seul appel par platine et par ligne. */
  function filterInfoOf(index: number, deck: 'A' | 'B') {
    const b = blocks[index];
    return {
      type: (filterOf(b, deck) ?? 'none') as FilterValue,
      detail: filterDetailOf(b, deck),
    };
  }

  /**
   * ALC-422 — CHAMPS RACINES DU JSON, lus en direct sur la partition active (jamais sur le brouillon de
   * l'éditeur, qui ne les modifie pas) : les valeurs affichées sont donc exactement celles du fichier.
   */
  const rootFields = $derived.by(() => {
    const sc = mixerStore.activeArrangementScore as
      | {
          deckB?: { entryBar?: number; sourceStartBar?: number };
          eq?: { duckGainDb?: number; duckFreqHz?: number; duckQ?: number; hpfHz?: { A?: number; B?: number } };
        }
      | null
      | undefined;
    const num = (v: unknown, digits = 0): string =>
      typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
    return {
      entryBar: sc?.deckB?.entryBar !== undefined ? num(sc.deckB.entryBar) : '—',
      sourceStartBar: sc?.deckB?.sourceStartBar !== undefined ? num(sc.deckB.sourceStartBar) : '—',
      duckDb: sc?.eq?.duckGainDb !== undefined ? num(sc.eq.duckGainDb, 1) : '—',
      duckHz: sc?.eq?.duckFreqHz !== undefined ? num(sc.eq.duckFreqHz) : '—',
      duckQ: sc?.eq?.duckQ !== undefined ? num(sc.eq.duckQ, 1) : '—',
      hpfA: sc?.eq?.hpfHz?.A !== undefined ? num(sc.eq.hpfHz.A) : '—',
      hpfB: sc?.eq?.hpfHz?.B !== undefined ? num(sc.eq.hpfHz.B) : '—',
    };
  });

  function setBlockFilter(index: number, deck: 'A' | 'B', value: string) {
    const type = value === 'hpf' || value === 'lpf' ? value : 'none';
    blocks = blocks.map((b, i) => (i === index ? { ...b, [deck === 'A' ? 'filterA' : 'filterB']: type } : b));
    markBlocks();
  }

  function onAntiOverlapToggle() {
    antiOverlap = !antiOverlap;
    if (!antiOverlap) {
      markBlocks();
      return;
    }
    // Nettoyage immédiat de ce qui est déjà à l'écran : A garde la parole quand les deux sont cochés.
    blocks = arrangementBlocksFromTimeline(enforceNoVocalOverlap(arrangementTimelineFromBlocks(blocks), 'A'));
    markBlocks();
  }

  /** Clic (ou survol/focus) sur un bloc de l'aperçu → mise en évidence + défilement de la liste. */
  function focusBlock(index: number, scroll = true) {
    activeIndex = index;
    if (!scroll) return;
    const el = blockEls[index];
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  /** Parcours au clavier de la chronologie : ↑/↓ d'un bloc, Début/Fin aux extrémités. */
  function onRowKey(event: KeyboardEvent, position: number) {
    const last = vertical.rows.length - 1;
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = Math.min(last, position + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, position - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null || next === position) return;
    event.preventDefault();
    const row = vertical.rows[next];
    if (!row) return;
    focusBlock(row.index);
    rowEls[next]?.focus();
  }

  /** Édition directe du JSON : validation instantanée, blocs resynchronisés si le JSON est valide. */
  function onJsonInput(value: string) {
    source = 'json';
    jsonText = value;
    const r = parseAndValidateArrangementScore(value);
    if (!r.ok) {
      jsonError = r.error;
      return;
    }
    jsonError = null;
    // ALC-419 : le texte JSON validé fait foi — il devient la référence de la session d'édition.
    baseScore = r.score;
    blocks = arrangementBlocksFromTimeline(r.score.timeline);
    masterBpm = r.score.masterBpm ?? masterBpm;
    titleDraft = r.score.title;
  }

  /**
   * ALC-348 : texte RÉELLEMENT présent dans le champ au moment du clic. On lit la valeur vive du
   * `<textarea>` (un collage peut précéder de quelques millisecondes la mise à jour de l'état) : c'est
   * ce texte, et lui seul, qui est validé puis appliqué — jamais un brouillon plus ancien.
   */
  function currentJsonText(): string {
    return jsonEl?.value ?? jsonText;
  }

  async function copyJson() {
    if (source === 'json') {
      const current = currentJsonText();
      const r = parseAndValidateArrangementScore(current);
      if (!r.ok) {
        jsonError = r.error;
        openError = r.error;
        return;
      }
      jsonText = serializeArrangementScore(r.score);
    }
    try {
      await navigator.clipboard.writeText(jsonText);
      copied = true;
      window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => (copied = false), 1600);
    } catch {
      openError = 'Copie impossible : le presse-papiers a refusé (ouvrez « Code JSON » pour sélectionner à la main).';
    }
  }

  /**
   * Application au Beatgrid : même entrée que « Coller Partition », donc même validation (loi pure
   * `resolveArrangementImport` côté store). ALC-348 : le texte du champ est lu VIVANT, et un refus
   * (JSON invalide ou vide) laisse la modale OUVERTE, la partition active intacte, avec le motif
   * affiché sous le champ JSON — jamais une fermeture qui laisserait croire à une application.
   */
  function applyToBeatgrid() {
    if (source === 'json') {
      const current = currentJsonText();
      // Le champ fait foi : on garde l'état aligné sur le texte réellement soumis.
      jsonText = current;
      const r = parseAndValidateArrangementScore(current);
      if (!r.ok) {
        jsonError = r.error;
        openError = r.error;
        return;
      }
      const applied = mixerStore.importArrangementScoreText(current);
      if (!applied.ok) {
        jsonError = applied.error;
        openError = applied.error;
        return;
      }
    } else {
      const json = serializeArrangementScore(
        buildEditedArrangementScore(blocks, { ...meta, masterBpm, title: titleDraft }, baseScore)
      );
      const r = mixerStore.importArrangementScoreText(json);
      if (!r.ok) {
        openError = r.error;
        return;
      }
    }
    openError = null;
    open = false;
  }
</script>

{#if open}
  <div
    bind:this={overlayEl}
    class="fixed inset-0 z-[110] flex h-screen w-screen items-center justify-center overflow-hidden bg-black/65 p-3 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    aria-labelledby="vz-editor-title"
    tabindex={-1}
    data-testid="arrangement-editor-modal"
    onclick={(e) => { if (e.target === e.currentTarget) open = false; }}
    onkeydown={(e) => { if (e.key === 'Escape') open = false; }}
  >
    <div class="vz-editor-panel">
      <!-- ══ ALC-385 — UNE LIGNE = UN BLOC ════════════════════════════════════════════════════════
           Le lien entre « la gauche » et « la droite » n'est plus à construire : il n'y a plus de
           gauche ni de droite. La mesure, le titre et le contenu des deux platines vivent dans la
           MÊME rangée ; la mini-carte du haut donne le mashup entier d'un regard et sert de repère. -->
      <!-- ── 1. EN-TÊTE : identité du document, un seul bloc d'information ──────────────────── -->
      <header class="vz-head">
        <span id="vz-editor-title" class="vz-title">
          <span class="material-symbols-outlined text-[19px]" aria-hidden="true">edit_note</span>
          Éditer la partition
        </span>
        <input
          bind:value={titleDraft}
          oninput={markBlocks}
          aria-label="Titre de la partition"
          placeholder="Titre de la partition…"
          title={titleDraft || 'Titre de la partition'}
          class="vz-name"
        />
        <span class="vz-stats">
          {summary.blocks} blocs · {totalBars} mes · {arrangementClock(summary.totalSeconds)}
        </span>
        <button
          type="button"
          class="venezia-key vz-close"
          aria-label="Fermer l’éditeur de partition"
          title="Fermer (Échap)"
          onclick={() => (open = false)}
        >✕</button>
      </header>

      <!-- 1bis. CONTEXTE DES DEUX PLATINES : ce que l'éditeur va enregistrer -->
      <div class="vz-context">
        <span class="vz-ctx a" title={meta.titleA || 'Aucun morceau sur la platine A'}>
          <span class="material-symbols-outlined text-[14px]" aria-hidden="true">album</span>
          A · {meta.titleA || '—'}
          <span class="vz-ctx-meta">{meta.bpmA > 0 ? meta.bpmA.toFixed(1) : '—'} BPM · {meta.camelotA || '—'}</span>
        </span>
        <span class="vz-ctx b" title={meta.titleB || 'Aucun morceau sur la platine B'}>
          <span class="material-symbols-outlined text-[14px]" aria-hidden="true">album</span>
          B · {meta.titleB || '—'}
          <span class="vz-ctx-meta">{meta.bpmB > 0 ? meta.bpmB.toFixed(1) : '—'} BPM · {meta.camelotB || '—'}</span>
        </span>
      </div>

      <!-- 2. BANDE DE COMMANDE : tempo, santé du mashup, recettes -->
      <div class="vz-cmd">
        <label class="vz-field">
          <span>Master BPM</span>
          <input
            type="number"
            step="0.1"
            min="20"
            max="300"
            bind:value={masterBpm}
            oninput={markBlocks}
            class="vz-bpm"
          />
        </label>
        <span class="vz-spacer"></span>
        <details class="vz-quick">
          <summary class="venezia-key vz-preset">
            <span class="material-symbols-outlined text-[16px]" aria-hidden="true">auto_awesome</span>Démarrage rapide
            <span class="material-symbols-outlined vz-caret" aria-hidden="true">expand_more</span>
          </summary>
          <div class="vz-quick-menu" role="menu">
            <button type="button" class="venezia-key vz-preset" role="menuitem" onclick={() => applyPreset('call-response')}>
              <span class="material-symbols-outlined text-[16px]" aria-hidden="true">record_voice_over</span>Dialogue vocal sans chevauchement
            </button>
            <button type="button" class="venezia-key vz-preset" role="menuitem" onclick={() => applyPreset('inst-a-voc-b')}>
              <span class="material-symbols-outlined text-[16px]" aria-hidden="true">music_note</span>Socle A + Voix B
            </button>
            <button type="button" class="venezia-key vz-preset" role="menuitem" onclick={() => applyPreset('vocal-double-ab')}>
              <span class="material-symbols-outlined text-[16px]" aria-hidden="true">sync_alt</span>Doublage A → B
            </button>
            <span class="vz-meta vz-quick-note" title={`Bloc de tour : ${ARRANGEMENT_EDITOR_TURN_BARS} mesures · respiration : ${ARRANGEMENT_EDITOR_BREATH_BARS} mesures`}>
              tour {ARRANGEMENT_EDITOR_TURN_BARS} mes · respiration {ARRANGEMENT_EDITOR_BREATH_BARS}
            </span>
          </div>
        </details>
        <button
          type="button"
          class="venezia-key vz-toggle"
          role="switch"
          aria-checked={antiOverlap}
          data-alert={summary.overlapBars > 0 ? 'true' : 'false'}
          aria-label="Anti-chevauchement vocal"
          title={summary.overlapBars > 0
            ? `Deux voix se chevauchent : M${summary.overlapAt.join(', M')} (${summary.overlapBars} mes) — cocher ce contrôle les sépare`
            : 'Anti-chevauchement vocal — cocher « Voix » sur une platine retire automatiquement la voix de l’autre'}
          onclick={onAntiOverlapToggle}
        >
          <span class="material-symbols-outlined text-[16px]" aria-hidden="true">{antiOverlap ? 'check_circle' : 'radio_button_unchecked'}</span>
          Anti-chevauchement
        </button>
      </div>

      <!-- 3. MINI-CARTE : tout le mashup, et le repère de la ligne courante -->
      <div class="vz-map">
        <span class="vz-map-cap">Le mashup entier</span>
        <div class="vz-strip" role="group" aria-label={`Carte de la partition — ${summary.blocks} blocs sur ${totalBars} mesures`}>
          {#each spans as span (span.index)}
            {@const role = roleOf(span.index)}
            {@const kind = mapSegmentKind({ breath: span.breath, vocalsA: span.vocalsA, vocalsB: span.vocalsB, deckA: blocks[span.index]?.deckA, deckB: blocks[span.index]?.deckB })}
            <button
              type="button"
              class="vz-map-seg"
              data-k={kind}
              data-role={role.role}
              data-testid={`map-seg-${span.bar}`}
              style="flex:{Math.max(1, span.bars)} 1 0%"
              data-active={activeIndex === span.index ? 'true' : 'false'}
              aria-label={`Bloc M${span.bar} (${role.role}) sur ${span.bars} mesures, départ +${spanClocks.get(span.index) ?? '0:00'} — ${span.label || 'sans titre'}`}
              title={`M${span.bar} · ${role.role} · ${span.bars} mes · +${spanClocks.get(span.index) ?? '0:00'} — ${span.label || 'sans titre'}`}
              onclick={() => selectFromMap(span.index)}
            >
              <span class="vz-map-mk" aria-hidden="true">M{span.bar}</span>
              <span class="vz-map-role" aria-hidden="true">{role.mark}</span>
            </button>
          {/each}
        </div>
        <div class="vz-legend">
          {#each MAP_LEGEND as item (item.kind)}
            <span class={item.kind}><span class="vz-swatch {item.kind}"></span>{item.label}</span>
          {/each}
        </div>
      </div>

      <!-- 3bis. ALC-422 — CHAMPS RACINES DU JSON, en lecture directe (l'éditeur ne les modifie jamais :
           le creux anti-clash, les fréquences de protection et le calage de la source viennent du
           Chef d'Orchestre et sont préservés par `baseScore`). -->
      <div class="vz-roots" data-testid="editor-root-fields">
        <span class="vz-roots-cap">
          <span class="material-symbols-outlined text-[14px]" aria-hidden="true">data_object</span>
          En-tête du JSON
        </span>
        <span class="vz-root" title="Mesure d'entrée de la voix de la platine B"><em>B.entryBar</em><b>{rootFields.entryBar}</b></span>
        <span class="vz-root" title="Mesure de la source B lue à l'entrée (calage du buffer vocal)"><em>B.sourceStartBar</em><b>{rootFields.sourceStartBar}</b></span>
        <span class="vz-root" title="Creux de protection harmonique appliqué à l'assise"><em>duckGainDb</em><b>{rootFields.duckDb} dB</b></span>
        <span class="vz-root" title="Fréquence du creux de protection harmonique"><em>duckFreqHz</em><b>{rootFields.duckHz} Hz</b></span>
        <span class="vz-root" title="Largeur du creux de protection harmonique"><em>duckQ</em><b>{rootFields.duckQ}</b></span>
        <span class="vz-root" title="Passe-haut de protection de la voix de la platine A"><em>hpfHz.A</em><b>{rootFields.hpfA} Hz</b></span>
        <span class="vz-root" title="Passe-haut de protection de la voix de la platine B"><em>hpfHz.B</em><b>{rootFields.hpfB} Hz</b></span>
      </div>

      <!-- 4. LA LISTE : son en-tête est collant À L'INTÉRIEUR du défilement — l'alignement des
           colonnes ne dépend donc plus de la gouttière, et l'en-tête reste lisible en défilant. -->
      <div bind:this={scrollHost} class="vz-list" data-testid="editor-list">
        <div class="vz-cols" aria-hidden="true">
          <span>Mesure</span><span>Bloc</span>
          <span class="vz-col a"><i class="vz-rail a" aria-hidden="true"></i>Platine A</span>
          <span class="vz-gut" aria-hidden="true"></span>
          <span class="vz-col b"><i class="vz-rail b" aria-hidden="true"></i>Platine B</span>
          <span>Actions</span>
        </div>
        {#each blocks as block, i (i)}
          {@const role = roleOf(i)}
          <div
            bind:this={blockEls[i]}
            class="vz-row"
            data-testid="editor-block"
            role="group"
            aria-label={`Bloc ${i + 1} — M${block.bar} : ${block.label || 'sans titre'}`}
            data-active={activeIndex === i ? 'true' : 'false'}
            data-flash={flashIndex === i ? 'true' : undefined}
            data-content={contentOf(i)}
            onmouseenter={() => focusBlock(i, false)}
            onfocusin={() => focusBlock(i, false)}
          >
            <div class="vz-meas">
              <span class="vz-bar-chip">
                <span class="vz-bar-prefix" aria-hidden="true">M</span>
                <input
                  type="number"
                  min="1"
                  value={block.bar}
                  oninput={(e) => setBlockBar(i, e.currentTarget.value)}
                  aria-label={`Mesure du bloc ${i + 1}`}
                  class="vz-bar-input"
                />
              </span>
              <span class="vz-dur" title="Durée du bloc = mesure du bloc suivant moins la sienne">{barsByBlock.get(i) ?? 0} mes</span>
            </div>

            <div class="vz-label-cell">
              <span
                class="vz-role"
                data-tone={role.tone}
                data-testid={`role-${i}`}
                title={role.title}
              >{role.role}</span>
              <input
                value={block.label}
                oninput={(e) => setBlockLabel(i, e.currentTarget.value)}
                title={block.label || 'Libellé du bloc'}
                aria-label={`Libellé du bloc ${i + 1}`}
                placeholder="Intro, Tour 1 Voix A, Respiration…"
                class="vz-editor-input vz-label"
              />
            </div>

            {#each DECK_ROWS as row, ri (row.deck)}
              {@const f = row.deck === 'A' ? filterInfoOf(i, 'A') : filterInfoOf(i, 'B')}
              {#if ri === 1}<span class="vz-gut" aria-hidden="true"></span>{/if}
              <div class="vz-deck-cell {row.tone}" data-silent={contentOf(i) === 'silence' ? 'true' : undefined} data-testid={`editor-row-${row.deck}`}>
                <span class="vz-deck-tag {row.tone}" aria-hidden="true">{row.deck}</span>
                {#each STEM_PILLS as pill (pill.stem)}
                  <button
                    type="button"
                    class="vz-pill {row.tone}"
                    data-on={stemsOf(block, row.deck).includes(pill.stem) ? 'true' : 'false'}
                    data-testid={`pill-${row.deck}-${pill.stem}`}
                    aria-pressed={stemsOf(block, row.deck).includes(pill.stem)}
                    aria-label={`${pill.full} sur la platine ${row.deck} — M${block.bar}`}
                    title={`${pill.full} • platine ${row.deck} • M${block.bar}`}
                    onclick={() => toggleStem(i, row.deck, pill.stem)}
                  >
                    <span class="material-symbols-outlined text-[13px]" aria-hidden="true">{pill.ico}</span>{pill.txt}
                  </button>
                {/each}
                <span class="vz-filter-stack">
                  <button
                    type="button"
                    class="vz-filter"
                    data-state={f.type}
                    aria-label={`Filtre de la platine ${row.deck} au bloc ${i + 1} : ${filterName(f.type)}${f.type === 'none' ? '' : ` — ${f.detail}`} — cliquer pour changer`}
                    title={`Filtre platine ${row.deck} · ${filterName(f.type)}${f.type === 'none' ? '' : ` (${f.detail})`} — un clic fait Ø → HPF ${ARRANGEMENT_EDITOR_HPF_HZ} Hz → LPF ${ARRANGEMENT_EDITOR_LPF_HZ} Hz`}
                    onclick={() => cycleFilter(i, row.deck)}
                  >{filterGlyph(f.type)}</button>
                  <span class="vz-filter-detail" data-testid={`filter-detail-${row.deck}-${i}`} title="Fréquence et rampe réellement enregistrées">{f.detail}</span>
                </span>
              </div>
            {/each}
            <div class="vz-actions">
              <button
                type="button"
                class="vz-act"
                aria-label={`Dupliquer le bloc ${i + 1} (M${block.bar})`}
                title="Dupliquer ce bloc — les mesures suivantes glissent de sa durée"
                onclick={() => duplicateBlock(i)}
              ><span class="material-symbols-outlined text-[15px]" aria-hidden="true">content_copy</span></button>
              <button
                type="button"
                class="vz-act danger"
                aria-label={`Supprimer le bloc ${i + 1} (M${block.bar})`}
                title={`Supprimer le bloc ${i + 1}`}
                onclick={() => removeBlock(i)}
              ><span class="material-symbols-outlined text-[15px]" aria-hidden="true">delete</span></button>
            </div>
          </div>
        {/each}
        {#if blocks.length === 0}
          <p class="vz-col-title">Aucun bloc — « Ajouter un bloc » ou un démarrage rapide.</p>
        {/if}
        <button type="button" class="vz-add" data-testid="editor-add-block" onclick={addBlock}>
          <span class="material-symbols-outlined text-[16px]" aria-hidden="true">add</span>Ajouter un bloc
        </button>
      </div>

      <!-- ── Pied : actions (JSON à la demande) ─────────────────────────────────────────────── -->
      <div class="flex flex-col gap-2 border-t border-[#4f4539]/70 px-4 py-2.5">
        {#if jsonOpen}
          <div class="flex items-center gap-2 min-w-0">
            <span class="vz-col-title">JSON MashupArrangementScore v1.0</span>
            <span class="vz-rule flex-1"></span>
            <span class="vz-meta {jsonError ? 'text-[#ffb4ab]' : 'text-emerald-400'}" role="status" aria-live="polite">{jsonBadge}</span>
          </div>
          <textarea
            bind:this={jsonEl}
            value={jsonText}
            oninput={(e) => onJsonInput(e.currentTarget.value)}
            spellcheck="false"
            aria-label="JSON de la partition (éditable)"
            data-testid="editor-json"
            class="vz-editor-json h-[164px] rounded border border-[#4f4539] bg-[#120d0a] p-2.5 font-mono text-[13px] leading-[1.4] text-[#d6c8b8]"
          ></textarea>
          {#if jsonError}
            <span class="font-mono text-[13px] font-bold uppercase tracking-widest text-[#ffb4ab] whitespace-nowrap truncate" role="alert" data-testid="editor-json-error">⚠ {jsonError}</span>
          {:else}
            <span class="vz-meta">Modifier le JSON resynchronise les blocs ; toucher une pastille reprend la main.</span>
          {/if}
        {/if}

        <div class="flex items-center gap-2">
          {#if openError}
            <span class="font-mono text-[13px] font-bold uppercase tracking-widest text-[#ffb4ab] whitespace-nowrap truncate min-w-0 flex-1" role="alert" data-testid="editor-open-error">⚠ {openError}</span>
          {:else}
            <span class="vz-spacer"></span>
          {/if}
          <button
            type="button"
            class="venezia-key vz-action"
            aria-pressed={jsonOpen}
            data-testid="editor-json-toggle"
            title="Afficher ou masquer le JSON brut de la partition"
            onclick={() => (jsonOpen = !jsonOpen)}
          >&#123; &#125; Code JSON</button>
          <button type="button" class="venezia-key vz-action" onclick={() => void copyJson()} data-testid="editor-copy">
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">{copied ? 'check_circle' : 'content_copy'}</span>{copied ? 'JSON COPIÉ' : 'COPIER LE JSON'}
          </button>
          <button type="button" class="venezia-key vz-action primary" onclick={applyToBeatgrid} data-testid="editor-apply">
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">playlist_add_check</span>APPLIQUER AU BEATGRID
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  /* ══ ALC-385 — ÉDITEUR DE PARTITION « UNE LIGNE = UN BLOC » ═══════════════════════════════════
     Trois principes tenus ici :
     1. un seul objet par rangée — mesure, titre, Platine A, Platine B : il n'y a plus deux
        colonnes à relier, donc plus de lien à comprendre ;
     2. une seule barre de défilement (la liste), et une mini-carte qui donne le tout d'un regard ;
     3. une seule action principale en pied ; le JSON et la copie restent à côté, discrets. */
  .vz-editor-panel {
    display: grid;
    grid-template-rows: auto auto auto auto auto 1fr auto;
    /* ALC-422 : fenêtre d'édition agrandie — la table respire, les titres de section ne sont plus tronqués. */
    height: 92vh;
    max-height: 92vh;
    width: 96vw;
    max-width: 1600px;
    overflow: hidden;
    border: 1px solid rgba(237, 191, 122, 0.6);
    border-radius: 12px;
    background: linear-gradient(180deg, #171210, #120d0a 55%, #0f0b08);
    box-shadow: 0 18px 60px rgba(0, 0, 0, 0.92), inset 0 1px 0 rgba(255, 238, 196, 0.08);
  }

  /* ── 1. EN-TÊTE ───────────────────────────────────────────────────────────── */
  .vz-head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-bottom: 1px solid #241d16;
    background: linear-gradient(180deg, rgba(201, 162, 74, 0.06), transparent);
  }
  .vz-title {
    display: flex;
    align-items: center;
    gap: 7px;
    flex: none;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #edbf7a;
    white-space: nowrap;
  }
  .vz-name {
    flex: 1 1 auto;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    border: 1px solid #3b3125;
    border-radius: 6px;
    background: #120d0a;
    color: #d6c8b8;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 13px;
  }
  .vz-name:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-stats {
    flex: none;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.08em;
    color: #a8987a;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-stats :global(b) { color: #edbf7a; }
  .vz-close,
  .vz-preset,
  .vz-toggle,
  .vz-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    flex: none;
    border: 1px solid #4a3f31;
    border-radius: 6px;
    background: linear-gradient(180deg, #241d16, #181310);
    color: #a8987a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .vz-close:hover,
  .vz-preset:hover,
  .vz-action:hover { color: #eadbb8; border-color: #a2874f; }
  .vz-close:focus-visible,
  .vz-preset:focus-visible,
  .vz-action:focus-visible { outline: 2px solid #edbf7a; outline-offset: 2px; }
  .vz-close { width: 30px; height: 30px; }

  /* ── 1bis. CONTEXTE DES DEUX PLATINES ─────────────────────────────────────── */
  .vz-context {
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 6px 14px;
    border-bottom: 1px solid #241d16;
    min-width: 0;
  }
  .vz-ctx {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vz-ctx.a { color: #3fb58a; }
  .vz-ctx.b { color: #4b9bd0; }
  .vz-ctx-meta {
    font-weight: 600;
    letter-spacing: 0.04em;
    color: #8b7860;
    font-variant-numeric: tabular-nums;
  }

  /* ── 2. BANDE DE COMMANDE ─────────────────────────────────────────────────── */
  .vz-cmd {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 14px;
    border-bottom: 1px solid #241d16;
  }
  .vz-field { display: flex; align-items: center; gap: 7px; flex: none; }
  .vz-field > span {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #8b7860;
    white-space: nowrap;
  }
  .vz-bpm {
    width: 68px;
    height: 28px;
    padding: 0 8px;
    text-align: right;
    border: 1px solid #6b5222;
    border-radius: 6px;
    background: #120d0a;
    color: #ffeec4;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 13px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .vz-bpm:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-spacer { flex: 1 1 auto; }
  .vz-quick { position: relative; flex: none; }
  .vz-quick > summary {
    list-style: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    padding: 0 9px;
  }
  .vz-quick > summary::-webkit-details-marker { display: none; }
  .vz-caret { font-size: 16px; color: #c9a24a; }
  .vz-quick[open] .vz-caret { transform: rotate(180deg); }
  .vz-quick-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 268px;
    padding: 8px;
    border: 1px solid #4a3f31;
    border-radius: 8px;
    background: linear-gradient(180deg, #1c1611, #120d0a);
    box-shadow: 0 14px 34px rgba(0, 0, 0, 0.8);
  }
  .vz-quick-menu > button { justify-content: flex-start; width: 100%; }
  .vz-quick-note { padding: 2px 4px 0; }
  .vz-toggle {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 28px;
    padding: 0 10px;
    flex: none;
    border: 1px solid #4a3f31;
    border-radius: 6px;
    background: linear-gradient(180deg, #241d16, #181310);
    color: #a8987a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .vz-toggle[aria-checked='true'] {
    border-color: rgba(63, 181, 138, 0.55);
    color: #8fe6c1;
    background: linear-gradient(180deg, rgba(63, 181, 138, 0.16), rgba(63, 181, 138, 0.05));
  }
  /* chevauchement détecté : l'interrupteur change de couleur, il n'y a pas un second verdict ailleurs */
  .vz-toggle[data-alert='true'] {
    border-color: rgba(255, 180, 171, 0.6);
    color: #ffb4ab;
    background: linear-gradient(180deg, rgba(255, 180, 171, 0.14), rgba(255, 180, 171, 0.04));
  }

  /* ── 3. MINI-CARTE ────────────────────────────────────────────────────────── */
  .vz-map {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 12px;
    padding: 9px 14px;
    border-bottom: 1px solid #241d16;
  }
  .vz-map-cap {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #8b7860;
    white-space: nowrap;
  }
  .vz-strip {
    display: flex;
    gap: 2px;
    height: 26px;
    padding: 2px;
    border: 1px solid #2b221a;
    border-radius: 6px;
    background: #120d0a;
    box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.9);
  }
  .vz-map-seg {
    position: relative;
    height: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    border-radius: 3px;
    overflow: hidden;
    cursor: pointer;
    background: #1e1812;
  }
  .vz-map-seg[data-k='a'] { background: linear-gradient(180deg, #3fb58a, #2b7d60); }
  .vz-map-seg[data-k='b'] { background: linear-gradient(180deg, #4b9bd0, #2f6b95); }
  .vz-map-seg[data-k='ab'] { background: linear-gradient(90deg, #3fb58a 0 50%, #4b9bd0 50% 100%); }
  .vz-map-seg[data-k='x'] { background: repeating-linear-gradient(45deg, #241d16 0 3px, #2e251c 3px 6px); }
  .vz-map-seg[data-k='sil'] { background: repeating-linear-gradient(45deg, #14100c 0 3px, #1b1511 3px 6px); }
  .vz-map-seg[data-active='true'] { outline: 1px solid #ffeec4; outline-offset: 1px; z-index: 2; }
  .vz-map-seg:focus-visible { outline: 2px solid #edbf7a; outline-offset: 2px; }
  .vz-map-role {
    position: absolute;
    right: 3px;
    bottom: 2px;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: rgba(11, 8, 6, 0.85);
    text-shadow: 0 1px 0 rgba(255, 255, 255, 0.25);
  }

  /* ── ALC-422 — BANDEAU DES CHAMPS RACINES DU JSON ────────────────────────────
     Lecture directe de l'en-tête (`B.entryBar`, `B.sourceStartBar`, `eq.duck*`, `eq.hpfHz.*`) : ce que
     l'éditeur enregistre est exactement ce que le fichier porte, et ces valeurs-là ne s'éditent pas ici. */
  .vz-roots {
    display: flex;
    align-items: center;
    gap: 12px;
    overflow-x: auto;
    padding: 4px 14px 5px;
    border-bottom: 1px solid #241d16;
    background: #120d0a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    white-space: nowrap;
  }
  .vz-roots-cap {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: none;
    color: #c9a24a;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }
  .vz-root { display: inline-flex; align-items: baseline; gap: 4px; flex: none; color: #8b7860; }
  .vz-root em { font-style: normal; color: #6b5c49; }
  .vz-root b { color: #edbf7a; font-variant-numeric: tabular-nums; }

  .vz-map-mk {
    position: absolute;
    left: 3px;
    top: 50%;
    transform: translateY(-50%);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 700;
    color: #0b0806;
    letter-spacing: 0.02em;
    text-shadow: 0 1px 0 rgba(255, 255, 255, 0.22);
  }
  .vz-map-seg[data-k='x'] .vz-map-mk,
  .vz-map-seg[data-k='sil'] .vz-map-mk { color: #a8987a; text-shadow: none; }
  .vz-legend {
    display: flex;
    align-items: center;
    gap: 11px;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    color: #a8987a;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-legend > span { display: flex; align-items: center; gap: 4px; }
  .vz-swatch { width: 9px; height: 9px; border-radius: 2px; flex: none; }
  .vz-swatch.a { background: #3fb58a; }
  .vz-swatch.b { background: #4b9bd0; }
  .vz-swatch.x { background: repeating-linear-gradient(45deg, #241d16 0 2px, #3a2f24 2px 4px); }
  .vz-swatch.sil { background: repeating-linear-gradient(45deg, #14100c 0 2px, #2b221a 2px 4px); }
  .vz-row[data-flash='true'] { animation: vz-flash 0.9s var(--vz-ease, ease-out); }
  @keyframes vz-flash {
    0% { box-shadow: 0 0 0 2px rgba(255, 238, 196, 0.85), 0 0 16px rgba(201, 162, 74, 0.55); }
    100% { box-shadow: inset 0 1px 0 rgba(255, 238, 196, 0.05), 0 1px 0 rgba(0, 0, 0, 0.5); }
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-row[data-flash='true'] { animation: none; outline: 2px solid #ffeec4; outline-offset: 1px; }
  }

  /* ── 4. COLONNES ──────────────────────────────────────────────────────────── */
  .vz-cols {
    position: sticky;
    top: 0;
    z-index: 3;
    display: grid;
    /* ALC-422 : BLOC élargi (`minmax(240px, 1.4fr)`) et colonne de gouttière de 16 px entre A et B. */
    grid-template-columns: 84px minmax(240px, 1.4fr) minmax(240px, 1fr) 16px minmax(240px, 1fr) 60px;
    column-gap: 4px;
    /* 11 px = les 10 px de padding d'une rangée + sa bordure : l'en-tête et les cellules
       partagent la même boîte, donc les colonnes tombent exactement dessous. */
    padding: 6px 11px;
    margin: -6px -0px 0;
    background: #120d0a;
    border-bottom: 1px solid #241d16;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #8b7860;
  }
  .vz-cols .a { color: #8fe6c1; }
  .vz-cols .b { color: #7fb6ff; }

  /* ── 5. LES BLOCS ─────────────────────────────────────────────────────────── */
  .vz-list {
    overflow-y: auto;
    /* ALC-422 : défilement STRICTEMENT interne et gouttière stable — la largeur des colonnes ne bouge
       pas quand la barre de défilement apparaît ou disparaît. */
    scrollbar-gutter: stable;
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 6px 14px 10px;
    min-height: 0;
  }
  .vz-list::-webkit-scrollbar { width: 9px; }
  .vz-list::-webkit-scrollbar-thumb {
    background: #3b3125;
    border-radius: 6px;
    border: 2px solid #120d0a;
  }
  .vz-row {
    display: grid;
    /* MÊME gabarit que l'en-tête collant : les colonnes tombent exactement dessous. */
    grid-template-columns: 84px minmax(240px, 1.4fr) minmax(240px, 1fr) 16px minmax(240px, 1fr) 60px;
    column-gap: 4px;
    align-items: center;
    flex: none;
    /* ALC-422 : lignes aérées (≈ 66 px) — les pastilles et le libellé ne se chevauchent plus. */
    min-height: 66px;
    padding: 8px 10px;
    border: 1px solid #332a20;
    border-radius: 8px;
    background: linear-gradient(180deg, #1c1611, #171210);
    box-shadow: inset 0 1px 0 rgba(255, 238, 196, 0.05), 0 1px 0 rgba(0, 0, 0, 0.5);
  }
  .vz-row[data-active='true'] {
    border-color: #c9a24a;
    box-shadow: inset 0 1px 0 rgba(255, 238, 196, 0.1), 0 0 0 1px rgba(201, 162, 74, 0.35),
      0 2px 10px rgba(0, 0, 0, 0.5);
  }
  .vz-meas { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .vz-bar-chip { display: flex; align-items: baseline; gap: 1px; }
  .vz-bar-prefix {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 700;
    color: #8b7860;
  }
  .vz-bar-input {
    width: 46px;
    height: 22px;
    padding: 0 2px;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: #edbf7a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 16px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .vz-bar-input:hover { border-color: #3b3125; }
  .vz-bar-input:focus-visible { outline: 2px solid #edbf7a; outline-offset: 0; background: #120d0a; }
  .vz-row[data-active='true'] .vz-bar-input { color: #ffeec4; }
  .vz-dur {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    color: #8b7860;
    white-space: nowrap;
  }
  /* ── ALC-422 — GOUTTIÈRE CENTRALE, RAILS ET TEINTES DE PLATINE ───────────────
     La séparation A / B n'est plus une nuance : une colonne de gouttière au centre, un rail coloré de
     3 px à gauche de chaque platine et un fond légèrement teinté (émeraude pour A, bleu pour B). */
  .vz-gut { display: block; min-width: 0; align-self: stretch; }
  .vz-col { display: flex; align-items: center; }
  .vz-col.a { color: #6ee7b7; background: rgba(16, 185, 129, 0.06); border-radius: 4px; padding: 0 6px; }
  .vz-col.b { color: #7cc6ff; background: rgba(0, 163, 255, 0.07); border-radius: 4px; padding: 0 6px; }
  .vz-rail { display: block; width: 3px; height: 12px; border-radius: 2px; margin-right: 6px; }
  .vz-rail.a { background: #10b981; }
  .vz-rail.b { background: #00a3ff; }

  /* Badge de RÔLE : une seule loi (`blockRoleInfo`) décide de son texte et de sa teinte, ici comme sur
     la mini-carte — plus de « RESP. » posé au jugé, ni de segment vert sans voix A. */
  .vz-role {
    flex: none;
    min-width: 60px;
    padding: 2px 6px;
    border: 1px solid #3b3125;
    border-radius: 4px;
    background: #1b1511;
    color: #a8987a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-align: center;
    white-space: nowrap;
  }
  .vz-role[data-tone='a'] { color: #6ee7b7; border-color: rgba(16, 185, 129, 0.5); background: rgba(16, 185, 129, 0.12); }
  .vz-role[data-tone='b'] { color: #7cc6ff; border-color: rgba(0, 163, 255, 0.5); background: rgba(0, 163, 255, 0.12); }
  .vz-role[data-tone='duo'] { color: #edbf7a; border-color: rgba(237, 191, 122, 0.55); background: rgba(237, 191, 122, 0.12); }
  .vz-role[data-tone='resp'] { color: #ffd79a; border-color: rgba(255, 200, 120, 0.35); background: rgba(255, 200, 120, 0.08); }
  .vz-role[data-tone='sil'] { color: #a8987a; background: repeating-linear-gradient(45deg, #1b1511 0 3px, #241d16 3px 6px); }

  /* Détail du filtre : fréquence et rampe RÉELLEMENT enregistrées, sous le micro-bouton. */
  .vz-filter-stack { flex: none; display: flex; flex-direction: column; align-items: stretch; gap: 1px; }
  .vz-filter-detail {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    /* 11 px : le plancher typographique du projet s'applique aussi au détail de filtre. */
    font-size: 11px;
    line-height: 1.15;
    text-align: center;
    color: #8b7860;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* trame SILENCE : elle dit l'état SANS jamais retirer les pastilles — un clic réactive tout de suite */
  .vz-deck-cell[data-silent='true'] {
    border-radius: 6px;
    background: repeating-linear-gradient(45deg, rgba(27, 21, 17, 0.9) 0 4px, rgba(36, 29, 22, 0.9) 4px 8px);
    box-shadow: inset 0 0 0 1px rgba(59, 49, 37, 0.8);
    padding: 1px 3px;
  }
  .vz-label-cell { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .vz-label {
    flex: 1 1 auto;
    min-width: 0;
    /* un titre de bloc peut être long : ellipse + valeur entière en infobulle et au focus */
    text-overflow: ellipsis;
    height: 26px;
    padding: 0 8px;
    border: 1px solid #2b221a;
    border-radius: 6px;
    background: #120d0a;
    color: #d6c8b8;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 13px;
  }
  .vz-label:focus-visible { outline: 2px solid #edbf7a; outline-offset: 0; }
  .vz-actions { display: flex; align-items: center; gap: 4px; justify-content: flex-end; }
  .vz-act {
    width: 26px;
    height: 24px;
    display: grid;
    place-items: center;
    flex: none;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: #6b5c49;
    cursor: pointer;
  }
  .vz-act:hover { color: #d6c8b8; border-color: #3b3125; background: rgba(255, 238, 196, 0.04); }
  .vz-act.danger:hover { color: #ffb4ab; border-color: rgba(255, 180, 171, 0.45); background: rgba(160, 68, 64, 0.12); }
  .vz-act:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }

  /* une platine = quatre pastilles + son filtre : tout le bloc tient dans 268 px */
  .vz-deck-cell {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    /* ALC-422 : le rail de platine (3 px) et la teinte disent à quelle platine appartient la rangée,
       sans dépendre d'une lettre minuscule. */
    border-left: 3px solid #2b221a;
    border-radius: 5px;
    padding: 3px 6px;
  }
  .vz-deck-cell.a { border-left-color: #10b981; background: rgba(16, 185, 129, 0.06); }
  .vz-deck-cell.b { border-left-color: #00a3ff; background: rgba(0, 163, 255, 0.07); }
  .vz-deck-tag {
    flex: none;
    width: 11px;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 700;
    text-align: center;
    color: #6b5c49;
  }
  .vz-deck-tag.a { color: #3fb58a; }
  .vz-deck-tag.b { color: #3e8fc4; }
  .vz-pill {
    flex: 1 1 0;
    min-width: 0;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0 2px;
    border: 1px solid #2b221a;
    border-radius: 6px;
    background: linear-gradient(180deg, #15100c, #100c09);
    color: #6b5c49;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .vz-pill:hover { border-color: #4a3f31; color: #a8987a; }
  .vz-pill:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-pill[data-on='true'].a {
    color: #9df0cd;
    border-color: rgba(63, 181, 138, 0.6);
    background: linear-gradient(180deg, rgba(63, 181, 138, 0.2), rgba(63, 181, 138, 0.07));
    box-shadow: inset 0 1px 0 rgba(63, 181, 138, 0.3);
  }
  .vz-pill[data-on='true'].b {
    color: #a8d6f8;
    border-color: rgba(62, 143, 196, 0.6);
    background: linear-gradient(180deg, rgba(62, 143, 196, 0.2), rgba(62, 143, 196, 0.07));
    box-shadow: inset 0 1px 0 rgba(62, 143, 196, 0.3);
  }
  .vz-filter {
    flex: none;
    width: 40px;
    height: 26px;
    padding: 0 1px;
    border: 1px solid #2b221a;
    border-radius: 6px;
    background: #120d0a;
    color: #a8987a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .vz-filter[data-state='hpf'] { color: #9df0cd; border-color: rgba(63, 181, 138, 0.5); }
  .vz-filter[data-state='lpf'] { color: #ffd79a; border-color: rgba(255, 200, 120, 0.5); }
  .vz-filter:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }

  .vz-add {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    flex: none;
    height: 34px;
    border: 1px dashed #4a3f31;
    border-radius: 8px;
    background: transparent;
    color: #a8987a;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    cursor: pointer;
  }
  .vz-add:hover { border-color: #c9a24a; color: #edbf7a; background: rgba(201, 162, 74, 0.05); }
  .vz-add:focus-visible { outline: 2px solid #edbf7a; outline-offset: 2px; }

  /* ── 6. PIED ──────────────────────────────────────────────────────────────── */
  .vz-editor-json {
    width: 100%;
    height: 148px;
    padding: 9px;
    border: 1px solid #4f4539;
    border-radius: 6px;
    background: #120d0a;
    color: #d6c8b8;
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 12px;
    line-height: 1.4;
    resize: vertical;
    overflow-y: auto;
  }
  .vz-action { height: 30px; padding: 0 12px; flex: none; font-size: 11px; }
  .vz-action.primary {
    border-color: #6b5222;
    color: #241a10;
    font-weight: 700;
    background: linear-gradient(180deg, #ffeec4, #dcb45f 52%, #a67c32);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 2px 0 #6b5222, 0 3px 8px rgba(0, 0, 0, 0.55);
  }

  /* ── Gabarits étroits : les deux platines passent sous le titre, jamais hors cadre ─────────── */
  @media (max-width: 980px) {
    .vz-cols { grid-template-columns: 72px minmax(0, 1fr); }
    .vz-cols > span:nth-child(3),
    .vz-cols > span:nth-child(4) { display: none; }
    .vz-row { grid-template-columns: 72px minmax(0, 1fr); }
    .vz-deck-cell { grid-column: 1 / -1; }
    .vz-map { grid-template-columns: auto 1fr; row-gap: 6px; }
    .vz-legend { grid-column: 1 / -1; }
  }
</style>
