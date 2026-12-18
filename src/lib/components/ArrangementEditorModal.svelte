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
  } from '$lib/audio/stemMix';
  import {
    arrangementVerticalTimeline,
    timelineVisibleWindow,
    TIMELINE_ROW_ROOMY_PX,
    TIMELINE_RULER_WIDTH_PX,
  } from '$lib/utils/arrangementTimeline';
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
  /** Sens de lecture de l'aperçu : la partition se lit en descendant, comme la liste des blocs. */
  let previewMode = $state<'vertical' | 'horizontal'>('vertical');
  /** Bloc mis en évidence : c'est le lien entre la liste de gauche et le chronogramme de droite. */
  let activeIndex = $state(0);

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
  const STEM_PILLS: { stem: ArrangementEditorBlock['deckA'][number]; ico: string; txt: string }[] = [
    { stem: 'vocals', ico: 'mic', txt: 'Voix' },
    { stem: 'drums', ico: 'album', txt: 'Batterie' },
    { stem: 'bass', ico: 'graphic_eq', txt: 'Basse' },
    { stem: 'other', ico: 'piano', txt: 'Instru' },
  ];
  const LANES: { deck: 'A' | 'B'; tone: 'a' | 'b'; name: string }[] = [
    { deck: 'A', tone: 'a', name: 'Platine A' },
    { deck: 'B', tone: 'b', name: 'Platine B' },
  ];
  const PREVIEW_MODES = [
    { id: 'vertical' as const, ico: 'south', txt: 'Haut → bas' },
    { id: 'horizontal' as const, ico: 'east', txt: 'Gauche → droite' },
  ];

  /** Durées, contenu et répartition : tout vient de lois pures (`stemMix`), donc testable sans UI. */
  const spans = $derived(arrangementBlockSpans(blocks));
  const summary = $derived(arrangementPreviewSummary(blocks, masterBpm));
  const totalBars = $derived(Math.max(1, summary.totalBars));
  const barSeconds = $derived(summary.barSeconds > 0 ? summary.barSeconds : 2);
  const lastBar = $derived(spans.length ? spans[spans.length - 1].bar : 1);
  /** Durée affichée par carte : indexée sur la liste des blocs affichés (ordre d'édition). */
  const barsByBlock = $derived.by(() => {
    const map = new Map<number, number>();
    for (const s of spans) map.set(s.index, s.bars);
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

  /** Orientation de lecture : choix mémorisé de l'utilisateur, sinon la loi de `arrangementPreview`. */
  function applyAutoOrientation() {
    previewMode = readStoredPreviewMode() ?? choosePreviewMode(blocks);
  }

  function setPreviewMode(mode: 'vertical' | 'horizontal') {
    previewMode = mode;
    storePreviewMode(mode);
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

  /** Dépassement de la vue horizontale : mesuré, pour n'afficher le repère que s'il est utile. */
  $effect(() => {
    const key = `${previewMode}|${spans.length}|${totalBars}`;
    void key;
    const el = chronoEl;
    if (!el) return;
    const measure = () => {
      overflow = el.scrollHeight > el.clientHeight + 4 || el.scrollWidth > el.clientWidth + 4;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });

  function applyPreset(preset: ArrangementPresetId) {
    const score = buildPresetArrangementScore(preset, meta);
    const timeline = antiOverlap ? enforceNoVocalOverlap(score.timeline, 'A') : score.timeline;
    blocks = arrangementBlocksFromTimeline(timeline);
    masterBpm = score.masterBpm ?? meta.bpmA;
    titleDraft = score.title;
    source = 'blocks';
    jsonError = null;
    activeIndex = 0;
    applyAutoOrientation();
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
      const timeline = antiOverlap ? enforceNoVocalOverlap(existing.timeline, 'A') : existing.timeline;
      blocks = arrangementBlocksFromTimeline(timeline);
      masterBpm = existing.masterBpm ?? meta.bpmA;
      titleDraft = existing.title;
      source = 'blocks';
      applyAutoOrientation();
      return;
    }
    applyPreset(DEFAULT_PRESET);
  });

  /** JSON en direct : régénéré depuis les blocs tant que l'utilisateur n'édite pas le texte. */
  $effect(() => {
    if (!open || source !== 'blocks') return;
    jsonText = serializeArrangementScore(buildEditedArrangementScore(blocks, { ...meta, masterBpm, title: titleDraft }));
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
        buildEditedArrangementScore(blocks, { ...meta, masterBpm, title: titleDraft })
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
    <div class="vz-editor-panel flex max-h-[84vh] w-[92vw] max-w-5xl flex-col overflow-hidden rounded-xl border border-[#edbf7a]/60 bg-[#16110e] shadow-[0_18px_60px_rgba(0,0,0,0.92)]">
      <!-- ── En-tête : contexte du duo + démarrage rapide ───────────────────────────────────── -->
      <div class="flex flex-col gap-2.5 border-b border-[#4f4539]/70 px-4 pt-3 pb-3">
        <div class="flex items-center gap-3 min-w-0">
          <span id="vz-editor-title" class="flex items-center gap-2 font-mono text-[16px] font-bold uppercase tracking-widest text-[#edbf7a] whitespace-nowrap">
            <span class="material-symbols-outlined text-[20px]" aria-hidden="true">edit_note</span>
            Éditer la partition
          </span>
          <span class="vz-rule flex-1"></span>
          <span class="vz-count">{summary.blocks} bloc{summary.blocks > 1 ? 's' : ''} · {totalBars} mes</span>
          <button
            type="button"
            class="venezia-key h-8 w-8 text-[14px] text-[#cdbfa6]"
            aria-label="Fermer l’éditeur de partition"
            onclick={() => (open = false)}
          >✕</button>
        </div>

        <div class="grid grid-cols-[1fr_auto_auto] items-stretch gap-2 min-w-0">
          <input
            bind:value={titleDraft}
            oninput={markBlocks}
            aria-label="Titre de la partition"
            placeholder="Titre de la partition…"
            title={titleDraft || 'Titre de la partition'}
            class="vz-editor-input min-w-0 rounded border border-[#edbf7a]/35 bg-[#120d0a] px-2.5 py-1.5 font-mono text-[14px] text-[#d6c8b8]"
          />
          <label class="vz-editor-field flex items-center gap-2 whitespace-nowrap">
            <span class="vz-meta">Master BPM</span>
            <input
              type="number"
              step="0.1"
              min="20"
              max="300"
              bind:value={masterBpm}
              oninput={markBlocks}
              class="vz-editor-input w-[78px] rounded border border-[#edbf7a]/35 bg-[#120d0a] px-2 py-1.5 font-mono text-[14px] tabular-nums text-[#ffddb0]"
            />
          </label>
          <button
            type="button"
            class="vz-editor-toggle {antiOverlap ? 'on' : ''}"
            role="switch"
            aria-checked={antiOverlap}
            aria-label="Éviter le chevauchement vocal"
            title="Éviter le chevauchement vocal — cocher « Voix » sur une platine retire automatiquement la voix de l’autre"
            onclick={onAntiOverlapToggle}
          >
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">{antiOverlap ? 'check_circle' : 'radio_button_unchecked'}</span>
            Anti-chevauchement
          </button>
        </div>

        <div class="grid grid-cols-[1.2fr_auto_1.2fr_auto] items-center gap-x-4 gap-y-1 min-w-0">
          <span class="min-w-0 truncate font-mono text-[15px] font-bold uppercase tracking-wider text-emerald-300" title={meta.titleA || 'Aucun morceau sur la platine A'}>
            <span class="material-symbols-outlined text-[16px] align-[-3px]" aria-hidden="true">album</span>
            A · {meta.titleA || '—'}
          </span>
          <span class="vz-meta" title="Tempo et clé Camelot de la platine A">
            {meta.bpmA > 0 ? meta.bpmA.toFixed(1) : '—'} BPM · {meta.camelotA || '—'}
          </span>
          <span class="min-w-0 truncate font-mono text-[15px] font-bold uppercase tracking-wider text-[#00A3FF]" title={meta.titleB || 'Aucun morceau sur la platine B'}>
            <span class="material-symbols-outlined text-[16px] align-[-3px]" aria-hidden="true">album</span>
            B · {meta.titleB || '—'}
          </span>
          <span class="vz-meta" title="Tempo et clé Camelot de la platine B">
            {meta.bpmB > 0 ? meta.bpmB.toFixed(1) : '—'} BPM · {meta.camelotB || '—'}
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2 min-w-0">
          <span class="vz-col-title">Démarrage rapide</span>
          <button type="button" class="venezia-key vz-preset" onclick={() => applyPreset('call-response')}>
            <span class="material-symbols-outlined text-[16px]" aria-hidden="true">record_voice_over</span>Dialogue vocal sans chevauchement
          </button>
          <button type="button" class="venezia-key vz-preset" onclick={() => applyPreset('inst-a-voc-b')}>
            <span class="material-symbols-outlined text-[16px]" aria-hidden="true">music_note</span>Socle A + Voix B
          </button>
          <button type="button" class="venezia-key vz-preset" onclick={() => applyPreset('vocal-double-ab')}>
            <span class="material-symbols-outlined text-[16px]" aria-hidden="true">sync_alt</span>Doublage A → B
          </button>
          <span class="vz-meta" title={`Bloc de tour : ${ARRANGEMENT_EDITOR_TURN_BARS} mesures · respiration : ${ARRANGEMENT_EDITOR_BREATH_BARS} mesures`}>
            tour {ARRANGEMENT_EDITOR_TURN_BARS} mes · respiration {ARRANGEMENT_EDITOR_BREATH_BARS}
          </span>
        </div>
      </div>

      <!-- ── Corps : blocs (≈54 %) + vision graphique (≈46 %) ────────────────────────────────── -->
      <div class="grid min-h-0 flex-1 grid-cols-[54fr_46fr] gap-3 overflow-hidden px-4 py-3">
        <div class="flex min-h-0 min-w-0 flex-col gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="vz-col-title">Blocs de la partition</span>
            <span class="vz-rule flex-1"></span>
            <button type="button" class="venezia-key vz-preset" onclick={addBlock}>
              <span class="material-symbols-outlined text-[16px]" aria-hidden="true">add</span>Ajouter un bloc
            </button>
          </div>
          <span class="vz-meta"><span class="vz-swatch a"></span> ligne émeraude = Platine A · <span class="vz-swatch b"></span> ligne bleue = Platine B</span>
          <div bind:this={scrollHost} class="vz-editor-scroll flex min-h-0 flex-1 flex-col gap-2.5">
            {#each blocks as block, i (i)}
              <div
                bind:this={blockEls[i]}
                class="vz-editor-block"
                data-testid="editor-block"
                role="group"
                aria-label={`Bloc ${i + 1} — M${block.bar} : ${block.label || 'sans titre'}`}
                data-active={activeIndex === i ? 'true' : 'false'}
                onmouseenter={() => focusBlock(i, false)}
                onfocusin={() => focusBlock(i, false)}
              >
                <div class="flex items-center gap-2 min-w-0">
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
                    <span class="vz-dur-chip" title="Durée du bloc = mesure du bloc suivant moins la sienne">{barsByBlock.get(i) ?? 0} mes</span>
                  </span>
                  <input
                    value={block.label}
                    oninput={(e) => setBlockLabel(i, e.currentTarget.value)}
                    aria-label={`Libellé du bloc ${i + 1}`}
                    placeholder="Intro, Tour 1 Voix A, Réponse Voix B, Respiration…"
                    class="vz-editor-input min-w-0 flex-1 rounded border border-[#4f4539] bg-[#120d0a] px-2 py-1 font-mono text-[14px] text-[#d6c8b8]"
                  />
                  <button
                    type="button"
                    class="venezia-key vz-del h-7 w-7 shrink-0"
                    aria-label={`Supprimer le bloc ${i + 1} (M${block.bar})`}
                    title={`Supprimer le bloc ${i + 1}`}
                    onclick={() => removeBlock(i)}
                  ><span class="material-symbols-outlined text-[15px]" aria-hidden="true">delete</span></button>
                </div>

                {#each DECK_ROWS as row (row.deck)}
                  <div class="vz-deck-row {row.tone}" data-testid={`editor-row-${row.deck}`}>
                    <span class="vz-deck-tag {row.tone}" aria-hidden="true">{row.deck}</span>
                    {#each STEM_PILLS as pill (pill.stem)}
                      <button
                        type="button"
                        class="vz-pill {row.tone}"
                        data-on={stemsOf(block, row.deck).includes(pill.stem) ? 'true' : 'false'}
                        data-testid={`pill-${row.deck}-${pill.stem}`}
                        aria-pressed={stemsOf(block, row.deck).includes(pill.stem)}
                        aria-label={`${pill.txt} sur la platine ${row.deck} — M${block.bar}`}
                        title={`${pill.txt} • platine ${row.deck} • M${block.bar}`}
                        onclick={() => toggleStem(i, row.deck, pill.stem)}
                      >
                        <span class="material-symbols-outlined text-[16px]" aria-hidden="true">{pill.ico}</span>{pill.txt}
                      </button>
                    {/each}
                    <select
                      value={row.deck === 'A' ? block.filterA : block.filterB}
                      data-state={row.deck === 'A' ? block.filterA : block.filterB}
                      onchange={(e) => setBlockFilter(i, row.deck, e.currentTarget.value)}
                      aria-label={`Filtre de la platine ${row.deck} au bloc ${i + 1}`}
                      title={row.deck === 'A'
                        ? `Filtre de la platine A sur ce bloc — Aucun : rien ; HPF ${ARRANGEMENT_EDITOR_HPF_HZ} Hz : retire les basses (voix plus claire) ; LPF ${ARRANGEMENT_EDITOR_LPF_HZ} Hz : adoucit l’aigu (tissu en retrait)`
                        : `Filtre de la platine B sur ce bloc — Aucun : rien ; HPF ${ARRANGEMENT_EDITOR_HPF_HZ} Hz : retire les basses (voix plus claire) ; LPF ${ARRANGEMENT_EDITOR_LPF_HZ} Hz : adoucit l’aigu (tissu en retrait)`}
                      class="vz-editor-select ml-auto shrink-0"
                    >
                      <option value="none">Aucun</option>
                      <option value="hpf">HPF</option>
                      <option value="lpf">LPF</option>
                    </select>
                  </div>
                {/each}
              </div>
            {/each}
            {#if blocks.length === 0}
              <p class="vz-col-title">Aucun bloc — « Ajouter un bloc » ou un démarrage rapide.</p>
            {/if}
          </div>
        </div>

        <!-- ── VISION GRAPHIQUE DU RÉSULTAT ──────────────────────────────────────────────────── -->
        <div class="flex min-h-0 min-w-0 flex-col gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="vz-col-title">Aperçu graphique du mashup</span>
            <span class="vz-rule flex-1"></span>
            {#if summary.overlapBars === 0}
              <span class="vz-badge ok" data-testid="preview-safety" role="status">
                <span class="material-symbols-outlined text-[15px]" aria-hidden="true">verified</span>Zéro chevauchement vocal
              </span>
            {:else}
              <span class="vz-badge warn" data-testid="preview-safety" role="alert">
                <span class="material-symbols-outlined text-[15px]" aria-hidden="true">warning</span>
                Deux voix ensemble · M{summary.overlapAt.join(', M')} ({summary.overlapBars} mes)
              </span>
            {/if}
          </div>

          <!-- Résumé dynamique : durée totale et répartition de la parole -->
          <div class="vz-summary" data-testid="preview-summary">
            <div class="flex items-baseline justify-between gap-2">
              <span class="vz-meta">Durée totale</span>
              <span class="font-mono text-[15px] font-bold tabular-nums text-[#ffddb0]">
                {totalBars} mes · {arrangementClock(summary.totalSeconds)}
              </span>
            </div>
            <div
              class="vz-split"
              role="img"
              aria-label={`Répartition : voix A ${summary.vocalBarsA} mesures, voix B ${summary.vocalBarsB} mesures, respirations instrumentales ${summary.breathBars} mesures`}
            >
              <span class="vz-split-seg a" style="flex:{summary.vocalBarsA || 0.001} 1 0%" title={`Voix A — ${summary.vocalBarsA} mes`}></span>
              <span class="vz-split-seg b" style="flex:{summary.vocalBarsB || 0.001} 1 0%" title={`Voix B — ${summary.vocalBarsB} mes`}></span>
              <span class="vz-split-seg rest" style="flex:{summary.breathBars || 0.001} 1 0%" title={`Respirations instrumentales — ${summary.breathBars} mes`}></span>
            </div>
            <div class="flex items-center gap-3 font-mono text-[13px] tabular-nums whitespace-nowrap">
              <span class="vz-legend-item text-emerald-300"><span class="vz-swatch a"></span>Voix A {summary.vocalBarsA} mes</span>
              <span class="vz-legend-item text-[#7fb6ff]"><span class="vz-swatch b"></span>Voix B {summary.vocalBarsB} mes</span>
              <span class="vz-legend-item text-[#a8987a]"><span class="vz-swatch rest"></span>Respirations {summary.breathBars} mes</span>
            </div>
          </div>

          <div class="flex items-center gap-2 min-w-0">
            <span class="vz-meta">{previewMode === 'vertical' ? 'haut → bas · ↑↓ parcourir' : 'gauche → droite'}</span>
            <span class="vz-rule flex-1"></span>
            {#each PREVIEW_MODES as mode (mode.id)}
              <button
                type="button"
                class="venezia-key vz-orient"
                data-testid={`preview-mode-${mode.id}`}
                aria-pressed={previewMode === mode.id}
                title={mode.id === 'vertical'
                  ? 'Lire la partition en descendant : une ligne par bloc, hauteur proportionnelle à sa durée.'
                  : 'Lire la partition de gauche à droite : deux pistes empilées, largeur proportionnelle à la durée.'}
                onclick={() => setPreviewMode(mode.id)}
              >
                <span class="material-symbols-outlined text-[16px]" aria-hidden="true">{mode.ico}</span>{mode.txt}
              </button>
            {/each}
          </div>

          {#if previewMode === 'vertical'}
            <!-- Chronologie verticale : une ligne par bloc, moitiés Platine A / Platine B -->
            <div class="vz-vert" data-testid="preview-vertical" style="--vz-ruler-w: {TIMELINE_RULER_WIDTH_PX}px">
              <div
                class="vz-vert-scroll"
                data-testid="preview-vertical-scroll"
                bind:this={verticalScroll}
                onscroll={() => (scrollTop = verticalScroll?.scrollTop ?? 0)}
              >
                <!-- En-tête collant : sans lui, rien ne dit que la moitié GAUCHE est la Platine A. -->
                <div class="vz-vert-head" aria-hidden="true">
                  <span class="vz-vert-head-ruler"></span>
                  <div class="vz-vert-head-main">
                    <span class="vz-vert-head-gutter">mesure · durée · bloc</span>
                    <div class="vz-vert-head-halves">
                      <span class="a">A · Platine A</span>
                      <span class="b">B · Platine B</span>
                    </div>
                  </div>
                </div>
                <div class="vz-vert-canvas" style="height:{vertical.totalPx}px">
                  <div class="vz-vert-ruler" aria-hidden="true">
                    {#each vertical.ticks as tick (tick.bar)}
                      <span class="vz-tick" class:major={tick.major} style="top:{tick.topPx}px">
                        <span class="vz-tick-label">M{tick.bar}</span>
                      </span>
                    {/each}
                  </div>
                  {#each vertical.rows as row, i (row.index)}
                    <div
                      bind:this={rowEls[i]}
                      class="vz-row"
                      class:is-compact={row.compact}
                      class:is-roomy={row.heightPx >= TIMELINE_ROW_ROOMY_PX}
                      style="top:{row.topPx}px; height:{row.heightPx}px"
                      data-testid={`preview-row-${row.bar}`}
                      data-active={activeIndex === row.index ? 'true' : 'false'}
                      role="button"
                      tabindex={activeIndex === row.index ? 0 : -1}
                      aria-label={`Bloc M${row.bar} sur ${row.bars} mesures (début à ${row.clock}) — ${row.label}${row.span.breath ? ' — respiration instrumentale' : ''}${row.span.overlap ? ' — chevauchement vocal signalé' : ''}`}
                      onclick={() => focusBlock(row.index)}
                      onmouseenter={() => focusBlock(row.index, false)}
                      onfocus={() => focusBlock(row.index, false)}
                      onkeydown={(e) => onRowKey(e, i)}
                    >
                      <div class="vz-row-gutter">
                        <span class="vz-row-bar">M{row.bar}</span>
                        <span class="vz-row-dur">{row.bars} mes</span>
                        <span class="vz-row-clock" title="Instant de départ du bloc dans la partition">+{row.clock}</span>
                        {#if row.span.breath}
                          <span class="vz-row-breath" data-testid={`preview-breath-${row.bar}`}>Respiration</span>
                        {/if}
                        <span class="vz-row-label" title={row.label}>{row.label}</span>
                      </div>
                      <div class="vz-halves">
                        {#each DECK_ROWS as side (side.deck)}
                          {@const half = halfOf(row.span, side.deck)}
                          <div
                            class="vz-half {side.tone}"
                            data-testid={`preview-half-${side.deck}-${row.bar}`}
                            data-voice={half.voice ? 'true' : 'false'}
                            title={`${side.deck === 'A' ? 'Platine A' : 'Platine B'} • M${row.bar} • ${half.voice ? 'VOIX' : 'sans voix'}${half.drums ? ' • batterie' : ''}${half.bass ? ' • basse' : ''}${half.other ? ' • instru' : ''}${half.filter !== 'none' ? ` • ${half.filter.toUpperCase()}` : ''}`}
                          >
                            {#if half.voice}
                              <span class="vz-capsule {side.tone}" data-testid={`preview-voice-${side.deck}-${row.bar}`}>
                                <span class="material-symbols-outlined text-[14px]" aria-hidden="true">mic</span>VOIX
                              </span>
                            {:else}
                              <span class="vz-hollow" aria-hidden="true"></span>
                            {/if}
                            <span class="vz-layers">
                              <span class="vz-layer" data-on={half.drums ? 'true' : 'false'} title="Batterie"><span class="vz-layer-bar"></span></span>
                              <span class="vz-layer" data-on={half.bass ? 'true' : 'false'} title="Basse"><span class="vz-layer-bar"></span></span>
                              <span class="vz-layer" data-on={half.other ? 'true' : 'false'} title="Instru"><span class="vz-layer-bar"></span></span>
                            </span>
                            {#if half.filter !== 'none'}
                              <span class="vz-filt" data-testid={`preview-filter-${side.deck}-${row.bar}`}>{half.filter.toUpperCase()}</span>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    </div>
                  {/each}
                </div>
              </div>
              {#if hiddenAbove > 0}
                <div class="vz-vert-fade top" aria-hidden="true"></div>
                <span class="vz-vert-more above" data-testid="preview-above" role="status">
                  <span class="material-symbols-outlined text-[14px]" aria-hidden="true">north</span>
                  {hiddenAbove} bloc{hiddenAbove > 1 ? 's' : ''} au-dessus
                </span>
              {/if}
              {#if hiddenBelow > 0}
                <div class="vz-vert-fade" aria-hidden="true"></div>
                <span class="vz-vert-more" data-testid="preview-more" role="status">
                  <span class="material-symbols-outlined text-[14px]" aria-hidden="true">south</span>
                  {hiddenBelow} bloc{hiddenBelow > 1 ? 's' : ''} hors champ
                </span>
              {/if}
            </div>
          {:else}
            <!-- Chronologie horizontale : deux pistes empilées (A émeraude, B bleu) -->
            <div class="relative flex min-h-0 flex-1 flex-col">
              <div
                bind:this={chronoEl}
                class="vz-editor-scroll flex min-h-0 flex-1 flex-col gap-2.5 pr-1"
                data-testid="preview-chrono"
              >
                {#each LANES as lane (lane.deck)}
                  <div class="vz-lane">
                    <div class="vz-lane-head">
                      <span class="vz-deck-tag {lane.tone}" aria-hidden="true">{lane.deck}</span>
                      <span class="vz-deck-name {lane.tone}">{lane.name}</span>
                    </div>
                    <div class="flex min-w-0 gap-[3px]" data-testid={`preview-lane-${lane.deck}`}>
                      {#each spans as span (span.index)}
                        {@const half = halfOf(span, lane.deck)}
                        <button
                          type="button"
                          class="vz-seg {lane.tone}"
                          style="flex:{span.bars} 1 0%"
                          data-testid={`preview-seg-${lane.deck}-${span.bar}`}
                          data-voice={half.voice ? 'true' : 'false'}
                          data-active={activeIndex === span.index ? 'true' : 'false'}
                          aria-label={`${lane.name} • M${span.bar} sur ${span.bars} mesures • ${span.label} • ${half.voice ? 'voix active' : 'aucune voix'}`}
                          title={`${lane.name} • M${span.bar} (+${span.bars} mes${span.last ? ', fin ouverte' : ', durée réelle'}) • ${span.label}${half.voice ? ' • VOIX' : ' • sans voix'}${half.drums ? ' • batterie' : ''}${half.bass ? ' • basse' : ''}${half.other ? ' • instru' : ''}${half.filter !== 'none' ? ` • ${half.filter.toUpperCase()}` : ''}`}
                          onclick={() => focusBlock(span.index)}
                          onmouseenter={() => focusBlock(span.index, false)}
                          onfocus={() => focusBlock(span.index, false)}
                        >
                          <span class="vz-seg-head">
                            <span class="vz-seg-bar">M{span.bar}</span>
                            <span class="vz-seg-dur">{span.bars} mes</span>
                          </span>
                          <span class="vz-seg-label">{span.label}</span>
                          {#if half.voice}
                            <span class="vz-capsule {lane.tone}" data-testid={`preview-voice-h-${lane.deck}-${span.bar}`}>
                              <span class="material-symbols-outlined text-[14px]" aria-hidden="true">mic</span>VOIX
                            </span>
                          {:else}
                            <span class="vz-hollow" aria-hidden="true"></span>
                          {/if}
                          <span class="vz-layers">
                            <span class="vz-layer" data-on={half.drums ? 'true' : 'false'} title="Batterie"><span class="vz-layer-bar"></span></span>
                            <span class="vz-layer" data-on={half.bass ? 'true' : 'false'} title="Basse"><span class="vz-layer-bar"></span></span>
                            <span class="vz-layer" data-on={half.other ? 'true' : 'false'} title="Instru"><span class="vz-layer-bar"></span></span>
                          </span>
                          {#if half.filter !== 'none'}
                            <span class="vz-filt">{half.filter.toUpperCase()}</span>
                          {/if}
                        </button>
                      {/each}
                    </div>
                  </div>
                {/each}
                {#if spans.length === 0}
                  <p class="vz-col-title">Aucun bloc à représenter.</p>
                {/if}
              </div>
              {#if overflow}
                <div class="vz-chrono-fade" aria-hidden="true"></div>
                <span class="vz-chrono-hint" data-testid="preview-overflow" role="status">
                  <span class="material-symbols-outlined text-[14px]" aria-hidden="true">east</span>
                  défilement — jusqu’à M{lastBar}
                </span>
              {/if}
            </div>
          {/if}

          <p class="vz-meta vz-note" title="La hauteur d’une ligne est proportionnelle à sa durée ; le dernier bloc n’a pas de mesure suivante">
            Hauteur ∝ durée réelle · dernier bloc « fin ouverte » ({ARRANGEMENT_EDITOR_TURN_BARS} mes affichées) · +m:ss = départ du bloc dans la partition · règle de temps toutes les 4 mesures.
          </p>
        </div>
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
            <span class="vz-meta truncate min-w-0 flex-1" title="La partition s’applique au Rouleau et au Beatgrid, sans lancer la lecture">
              L’application charge la partition dans le Beatgrid (elle ne lance pas la lecture).
            </span>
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
  .vz-editor-panel { scrollbar-width: thin; scrollbar-color: var(--vz-key-edge) var(--vz-well); }
  .vz-editor-scroll { overflow-y: auto; }
  .vz-editor-scroll::-webkit-scrollbar { width: 9px; }
  .vz-editor-scroll::-webkit-scrollbar-thumb { background: var(--vz-key-edge); border-radius: 4px; }
  .vz-editor-json { resize: vertical; overflow-y: auto; }

  /* Échelle typographique : plus de 9/10 px — tout reste lisible sans zoom. */
  .vz-col-title {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--vz-text-caption, #a89880);
    white-space: nowrap;
  }
  .vz-meta {
    font-family: ui-monospace, monospace;
    font-size: 12px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #a8987a;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-count {
    font-family: ui-monospace, monospace;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #cdbfa6;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-editor-input { outline: none; }
  .vz-editor-input:focus-visible { border-color: #edbf7a; box-shadow: 0 0 0 2px rgba(237, 191, 122, 0.45); }
  .vz-editor-field { padding: 0 2px; }

  /* Pastilles de légende : elles collent à la donnée qu'elles expliquent. */
  .vz-swatch {
    display: inline-block;
    width: 11px;
    height: 11px;
    border-radius: 2px;
    margin-right: 4px;
    vertical-align: -1px;
    border: 1px solid #4f4539;
  }
  .vz-swatch.a { background: linear-gradient(180deg, #34d399, #10b981); border-color: #1d6b4c; }
  .vz-swatch.b { background: linear-gradient(180deg, #7fb6ff, #00A3FF); border-color: #1f4a7a; }
  /* ALC-346ter — le hachurage « respiration » doit se VOIR : les deux tons étaient à 1,2:1
     (indiscernables en luminance). Tons remontés à ~2:1 sans sortir de la palette sombre. */
  .vz-swatch.rest { background: repeating-linear-gradient(45deg, #4a3c2a, #4a3c2a 3px, #171210 3px, #171210 6px); }
  .vz-legend-item { display: inline-flex; align-items: center; }

  /* ── Cartes de blocs : aérées, pastilles de 34 px ─────────────────────────────────────────── */
  .vz-editor-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 11px;
    border: 1px solid #4f4539;
    border-radius: 5px;
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.06), rgba(18, 13, 10, 0.55));
  }
  .vz-editor-block[data-active='true'] {
    border-color: #edbf7a;
    box-shadow: 0 0 0 1px rgba(237, 191, 122, 0.35), 0 2px 10px rgba(0, 0, 0, 0.6);
  }
  /* Une seule pastille pour la mesure et sa durée : le champ reste éditable au centre. */
  .vz-bar-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 8px 0 9px;
    border-radius: 4px;
    border: 1px solid #8c6d3f;
    background: rgba(237, 191, 122, 0.12);
    font-family: ui-monospace, monospace;
    font-size: 14px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    flex: 0 0 auto;
  }
  .vz-bar-prefix { color: #cdbfa6; }
  .vz-bar-input {
    width: 52px;
    background: transparent;
    border: none;
    outline: none;
    color: #ffddb0;
    font: inherit;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .vz-bar-input:focus-visible { box-shadow: 0 1px 0 #edbf7a; }
  .vz-dur-chip {
    border-left: 1px solid #4f4539;
    padding-left: 6px;
    color: #cdbfa6;
    font-size: 13px;
    white-space: nowrap;
  }
  .vz-deck-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    padding: 6px 7px;
    border-radius: 4px;
  }
  .vz-deck-row.a { background: rgba(16, 185, 129, 0.07); border-left: 3px solid #10b981; }
  .vz-deck-row.b { background: rgba(0, 163, 255, 0.07); border-left: 3px solid #00A3FF; }
  .vz-deck-tag {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 23px;
    height: 23px;
    border-radius: 4px;
    font-family: ui-monospace, monospace;
    font-size: 13px;
    font-weight: 700;
    flex: 0 0 auto;
  }
  .vz-deck-tag.a { color: #34d399; border: 1px solid #1d6b4c; background: rgba(16, 185, 129, 0.14); }
  .vz-deck-tag.b { color: #7fb6ff; border: 1px solid #1f4a7a; background: rgba(59, 130, 246, 0.16); }
  .vz-deck-name {
    font-family: ui-monospace, monospace;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    flex: 0 0 auto;
  }
  .vz-deck-name.a { color: #34d399; }
  .vz-deck-name.b { color: #7fb6ff; }

  /* Pastilles de stems : hautes et lisibles (34 px), couleur par platine. */
  .vz-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 34px;
    padding: 0 10px;
    border-radius: 4px;
    border: 1px solid #4f4539;
    background: rgba(120, 110, 90, 0.10);
    color: #7d6b52;
    font-family: ui-monospace, monospace;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .vz-pill.a[data-on='true'] { color: #34d399; border-color: #1d6b4c; background: rgba(16, 185, 129, 0.18); box-shadow: 0 0 8px rgba(16, 185, 129, 0.3); }
  .vz-pill.b[data-on='true'] { color: #7fb6ff; border-color: #1f4a7a; background: rgba(59, 130, 246, 0.2); box-shadow: 0 0 8px rgba(0, 163, 255, 0.32); }
  .vz-pill:focus-visible { outline: 2px solid #edbf7a; outline-offset: 2px; }
  /* Le sélecteur de filtre ne s'annonce qu'une fois actif : discret (gris) au repos, ambre sinon. */
  .vz-editor-select {
    height: 24px;
    border-radius: 4px;
    border: 1px solid #4f4539;
    background: #120d0a;
    color: #7d6b52;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .vz-editor-select[data-state='hpf'],
  .vz-editor-select[data-state='lpf'] {
    color: #f0cf8d;
    border-color: #e0a860;
    background: rgba(224, 168, 96, 0.14);
  }
  .vz-editor-select:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }

  .vz-editor-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 11px;
    border-radius: 4px;
    border: 1px solid #4f4539;
    background: #120d0a;
    color: #a89880;
    font-family: ui-monospace, monospace;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .vz-editor-toggle.on { color: #34d399; border-color: #1d6b4c; background: rgba(16, 185, 129, 0.12); }
  .vz-editor-toggle:focus-visible { outline: 2px solid #edbf7a; outline-offset: 2px; }

  /* Suppression : action secondaire — discrète au repos, rouge au survol ou au focus clavier. */
  .vz-del { color: #7d6b52; opacity: 0.45; }
  .vz-editor-block:hover .vz-del,
  .vz-del:focus-visible { color: #ffb4ab; opacity: 1; }

  /* ── Vision graphique : résumé, bascule d'orientation ─────────────────────────────────────── */
  .vz-summary {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 10px;
    border-radius: 5px;
    border: 1px solid #4f4539;
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.05), rgba(18, 13, 10, 0.5));
  }
  .vz-split { display: flex; gap: 2px; height: 12px; border-radius: 3px; overflow: hidden; background: #0f0b09; }
  .vz-split-seg { display: block; height: 100%; }
  .vz-split-seg.a { background: linear-gradient(90deg, #1d6b4c, #10b981); }
  .vz-split-seg.b { background: linear-gradient(90deg, #1f4a7a, #00A3FF); }
  .vz-split-seg.rest { background: repeating-linear-gradient(45deg, #4a3c2a, #4a3c2a 4px, #171210 4px, #171210 8px); }

  .vz-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: 999px;
    font-family: ui-monospace, monospace;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .vz-badge.ok { color: #34d399; border: 1px solid #1d6b4c; background: rgba(16, 185, 129, 0.12); }
  .vz-badge.warn { color: #f0cf8d; border: 1px solid #e0a860; background: rgba(224, 168, 96, 0.14); }

  .vz-orient {
    min-height: 26px;
    padding: 0 10px;
    color: #a89880;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .vz-orient[aria-pressed='true'] { color: #ffddb0; border-color: #edbf7a; background: linear-gradient(180deg, rgba(237, 191, 122, 0.22), rgba(18, 13, 10, 0.6)); }

  /* ── Chronologie verticale : ligne par bloc, gouttière + moitiés A / B ────────────────────── */
  .vz-vert { position: relative; display: flex; min-height: 0; flex: 1 1 auto; }
  .vz-vert-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
  .vz-vert-scroll::-webkit-scrollbar { width: 9px; }
  .vz-vert-scroll::-webkit-scrollbar-thumb { background: var(--vz-key-edge); border-radius: 4px; }
  .vz-vert-canvas { position: relative; width: 100%; }
  .vz-vert-ruler { position: absolute; inset-block: 0; left: 0; width: var(--vz-ruler-w, 36px); border-right: 1px solid rgba(237, 191, 122, 0.18); }
  .vz-tick { position: absolute; left: 0; width: 100%; height: 1px; background: rgba(237, 191, 122, 0.18); }
  .vz-tick.major { background: rgba(237, 191, 122, 0.45); }
  .vz-tick-label {
    position: absolute;
    left: 3px;
    top: 1px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: #a8987a;
    white-space: nowrap;
  }
  .vz-tick.major .vz-tick-label { color: #cdbfa6; font-weight: 700; }
  .vz-row {
    position: absolute;
    left: var(--vz-ruler-w, 36px);
    right: 0;
    display: grid;
    grid-template-columns: 150px 1fr;
    align-items: stretch;
    gap: 6px;
    padding-block: 2px;
    border-radius: 4px;
    border: 1px solid #3c342b;
    background: #14100d;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
  }
  .vz-row[data-active='true'] { border-color: #edbf7a; box-shadow: 0 0 0 1px rgba(237, 191, 122, 0.4); }
  .vz-row:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-row-gutter {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 3px 6px;
    min-width: 0;
    border-right: 1px solid rgba(237, 191, 122, 0.28);
    background: rgba(237, 191, 122, 0.04);
  }
  .vz-row-bar {
    font-family: ui-monospace, monospace;
    font-size: 14px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: #ffddb0;
    white-space: nowrap;
  }
  .vz-row-dur {
    font-family: ui-monospace, monospace;
    font-size: 12px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: #cdbfa6;
    white-space: nowrap;
  }
  .vz-row-clock {
    font-family: ui-monospace, monospace;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: #a8987a;
    white-space: nowrap;
  }
  /* Heure de départ : réservée aux lignes hautes — ailleurs elle vole la place du libellé. */
  .vz-row-clock { display: none; }
  .vz-row.is-roomy .vz-row-clock { display: block; }
  /* Ligne au plancher (34–55 px) : la gouttière tient sur UNE rangée — mesure · durée · libellé —
     sinon trois lignes empilées (≈ 46 px) débordent du cadre et sont rognées en silence. */
  .vz-row.is-compact .vz-row-gutter {
    flex-direction: row;
    align-items: center;
    gap: 6px;
    padding-block: 0;
  }
  .vz-row.is-compact .vz-row-bar { font-size: 13px; }
  .vz-row.is-compact .vz-row-dur { font-size: 11px; }
  .vz-row.is-compact .vz-row-breath { display: none; }
  .vz-row-breath {
    align-self: flex-start;
    padding: 0 6px;
    border-radius: 3px;
    border: 1px dashed #8c6d3f;
    color: #cdbfa6;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  /* Libellé : une ligne tant que la hauteur ne permet pas la seconde (voir `TIMELINE_ROW_ROOMY_PX`). */
  .vz-row-label {
    font-family: ui-monospace, monospace;
    font-size: 12px;
    line-height: 1.25;
    color: #d6c8b8;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 1;
    line-clamp: 1;
    -webkit-box-orient: vertical;
  }
  .vz-row.is-roomy .vz-row-label { -webkit-line-clamp: 2; line-clamp: 2; }
  .vz-row.is-compact .vz-row-label {
    flex: 1 1 auto;
    min-width: 0;
    display: block;
    white-space: nowrap;
    text-overflow: ellipsis;
    -webkit-line-clamp: unset;
    line-clamp: unset;
  }
  .vz-halves { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; min-width: 0; }
  .vz-half {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 3px;
    min-width: 0;
    padding: 3px 5px;
    border-radius: 3px;
    overflow: hidden;
  }
  /* Ligne au plancher : capsule et couches côte à côte (empilées, elles demandent ≈ 43 px). */
  .vz-row.is-compact .vz-half {
    flex-direction: row;
    align-items: center;
    gap: 6px;
    padding-block: 0;
  }
  .vz-row.is-compact .vz-half .vz-capsule { width: auto; flex: 0 0 auto; }
  .vz-row.is-compact .vz-half .vz-layers { flex: 0 0 46px; }
  .vz-half.a { background: rgba(16, 185, 129, 0.06); }
  .vz-half.b { background: rgba(0, 163, 255, 0.06); }
  .vz-half .vz-capsule { width: 100%; justify-content: center; }
  /* En-tête de colonnes : même gabarit que les lignes (règle de temps, gouttière, deux moitiés). */
  .vz-vert-head {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    min-width: 0;
    padding-bottom: 3px;
    background: #16110e;
  }
  .vz-vert-head-ruler { flex: 0 0 var(--vz-ruler-w, 36px); }
  .vz-vert-head-main { flex: 1 1 auto; display: grid; grid-template-columns: 150px 1fr; gap: 6px; min-width: 0; }
  .vz-vert-head-halves { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; min-width: 0; }
  .vz-vert-head-gutter,
  .vz-vert-head-halves span {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .vz-vert-head-gutter { color: #8f8064; padding-left: 7px; }
  .vz-vert-head-halves .a { color: #34d399; }
  .vz-vert-head-halves .b { color: #7fb6ff; }
  .vz-vert-fade {
    pointer-events: none;
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    height: 26px;
    background: linear-gradient(180deg, rgba(22, 17, 14, 0), rgba(22, 17, 14, 0.92));
  }
  .vz-vert-fade.top {
    bottom: auto;
    top: 0;
    background: linear-gradient(0deg, rgba(22, 17, 14, 0), rgba(22, 17, 14, 0.92));
  }
  .vz-vert-more.above { bottom: auto; top: 4px; }
  .vz-vert-more {
    position: absolute;
    right: 10px;
    bottom: 4px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid #6b542c;
    background: rgba(18, 13, 10, 0.92);
    color: #cdbfa6;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }

  /* ── Chronologie horizontale (bascule) ────────────────────────────────────────────────────── */
  .vz-lane { display: flex; flex-direction: column; gap: 4px; }
  .vz-lane-head { display: flex; align-items: center; gap: 7px; }
  .vz-seg {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 62px;
    padding: 7px 7px 8px;
    border-radius: 4px;
    border: 1px solid #4f4539;
    background: #14100d;
    color: #d6c8b8;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
  }
  .vz-seg.a { border-top: 3px solid #10b981; }
  .vz-seg.b { border-top: 3px solid #00A3FF; }
  .vz-seg[data-active='true'] { border-color: #edbf7a; box-shadow: 0 0 0 1px rgba(237, 191, 122, 0.4); }
  .vz-seg:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-seg-head { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .vz-seg-bar {
    font-family: ui-monospace, monospace;
    font-size: 14px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: #ffddb0;
  }
  .vz-seg-dur {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: #a8987a;
    white-space: nowrap;
  }
  .vz-seg-label {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    line-height: 1.25;
    color: #cdbfa6;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  /* Capsule VOIX : émeraude vive sur A, bleu vif sur B ; creux lisible sinon (respiration). */
  .vz-capsule {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 7px;
    border-radius: 3px;
    font-family: ui-monospace, monospace;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.06em;
    white-space: nowrap;
  }
  .vz-capsule.a { color: #06120d; background: linear-gradient(180deg, #7ef0c4, #10b981); box-shadow: 0 0 9px rgba(16, 185, 129, 0.45); }
  .vz-capsule.b { color: #04101c; background: linear-gradient(180deg, #9fd2ff, #00A3FF); box-shadow: 0 0 9px rgba(0, 163, 255, 0.5); }
  /* Un silence doit se VOIR : creux plus contrasté, jamais noir sur noir. */
  .vz-hollow {
    height: 22px;
    border-radius: 3px;
    border: 1px dashed #8c6d3f;
    background: repeating-linear-gradient(135deg, rgba(122, 96, 60, 0.55), rgba(122, 96, 60, 0.55) 3px, rgba(14, 11, 9, 0.9) 3px, rgba(14, 11, 9, 0.9) 7px);
  }
  .vz-layers { display: flex; flex-direction: column; gap: 2px; }
  .vz-layer { display: block; height: 5px; border-radius: 2px; background: rgba(120, 110, 90, 0.16); }
  .vz-layer-bar { display: block; height: 100%; width: 100%; border-radius: 2px; background: transparent; }
  .vz-half.b .vz-layer[data-on='true'] .vz-layer-bar { background: linear-gradient(90deg, #1f4a7a, #7fb6ff); }
  .vz-half.a .vz-layer[data-on='true'] .vz-layer-bar,
  .vz-seg.a .vz-layer[data-on='true'] .vz-layer-bar { background: linear-gradient(90deg, #1d6b4c, #34d399); }
  .vz-seg.b .vz-layer[data-on='true'] .vz-layer-bar { background: linear-gradient(90deg, #1f4a7a, #7fb6ff); }
  .vz-filt {
    align-self: flex-start;
    padding: 1px 6px;
    border-radius: 3px;
    border: 1px solid #e0a860;
    background: rgba(224, 168, 96, 0.16);
    color: #f0cf8d;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
  }

  /* Dépassement de la vue horizontale : voile de fin + repère, jamais une barre seule. */
  .vz-chrono-fade {
    pointer-events: none;
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    height: 26px;
    background: linear-gradient(180deg, rgba(22, 17, 14, 0), rgba(22, 17, 14, 0.92));
  }
  .vz-chrono-hint {
    position: absolute;
    right: 10px;
    bottom: 4px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid #6b542c;
    background: rgba(18, 13, 10, 0.92);
    color: #cdbfa6;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .venezia-key {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border-radius: 4px;
    background: linear-gradient(180deg, var(--vz-key-top) 0%, var(--vz-key-bottom) 100%);
    border: 1px solid var(--vz-key-edge);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.32), 0 2px 4px rgba(0, 0, 0, 0.75);
    transition: transform 0.05s ease, filter 0.1s ease;
    cursor: pointer;
  }
  .venezia-key:hover { filter: brightness(1.1); }
  .venezia-key:active { transform: translateY(1px); }
  .venezia-key:focus-visible { outline: 2px solid #edbf7a; outline-offset: 2px; }
  .vz-preset { min-height: 32px; padding: 0 11px; color: #cdbfa6; font-family: ui-monospace, monospace; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; white-space: nowrap; }
  .vz-action { min-height: 34px; padding: 0 13px; color: #e0a860; font-family: ui-monospace, monospace; font-size: 12px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; white-space: nowrap; }
  .vz-action.primary { color: #ffddb0; border-color: #edbf7a; }
  .vz-action[aria-pressed='true'] { color: #ffddb0; border-color: #edbf7a; background: linear-gradient(180deg, rgba(237, 191, 122, 0.25), rgba(18, 13, 10, 0.6)); }
  .vz-rule { height: 1px; background: linear-gradient(90deg, rgba(237, 191, 122, 0.45), rgba(237, 191, 122, 0)); }
  /* Note pédagogique : longue, donc elle DOIT se replier. `white-space: nowrap` hérité de `.vz-meta`
     imposait sa largeur au minimum de contenu de la colonne (1084 px) et faisait déborder la vision
     graphique hors du panneau — les moitiés B étaient rognées. */
  .vz-note { white-space: normal; line-height: 1.35; }
</style>
