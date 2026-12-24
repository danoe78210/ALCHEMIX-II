<script lang="ts">
  // ALC-300 — Rouleau de Partition du Chef d'Orchestre : vue PANORAMIQUE du morceau entier
  // (M1 → fin) sous forme de CARTON PERFORÉ DE L'ORGUE (ALC-352) : huit pistes horizontales —
  // 4 registres Platine A (émeraude, haut), filet de laiton, 4 registres Platine B (bleu électrique,
  // bas). Chaque travée porte un picot quand le stem est écrit dans le repère, un creux quand le
  // registre est muet et une trame ambrée pour la respiration. Sans partition : la même grille
  // graduée reste visible, avec un cartouche d'accueil (créer une partition IA / ouvrir l'éditeur).
  // Charte Venezia 1889. Aucune logique audio ni store modifié : lecture via `mixerStore.seek`
  // et `mixerStore.getPlayer(...).seek()` — les mêmes fonctions que « Retour Calage » / hot cues.
  import { onDestroy } from 'svelte';
  import { mixerStore, type DeckId } from '$lib/stores/mixer.svelte';
  import { measureIndexForTime } from '$lib/utils/beatgrid';
  // ALC-391 : mesure de SCORE → mesure de FICHIER (loi d'ALC-311) — sans elle la courbe de B montrait
  // un autre passage du morceau que celui qu'on entend.
  import { scoreIdentity, scorePositionBar, sampleReadoutWindow, scoreWaveReadout } from '$lib/utils/arrangementPhase'; // ALC-429 : identité de partition // ALC-361→428 : horloge du rouleau + relevé d'enveloppe unique
  import { snapBar } from '$lib/components/orgue/orgueAdapter'; // ALC-368 : aimantation du rouleau
  import { blockSourceWindow, sampleEnvelopeWindow, normalizeEnvelopeGlobal, sampleBlockWaveform, projectCueStemsForVocalOnly, waveformBarsPath, scaleLaneSamples, lanePeakP95, WaveWindowCache, waveWindowKey, ROLL_WAVE_CACHE_MAX } from '$lib/utils/rollWaveform'; // ALC-371→374, ALC-392, ALC-429 : cache des fenêtres
  import { arrangementStateLine } from '$lib/utils/arrangementLiveState'; // ALC-364 : ce que fait la partition
  import { vocalBreathAudit } from '$lib/utils/vocalBreath'; // ALC-352 : la voix respire-t-elle ?
  // ALC-424 : lois pures de la couche « Phrase & Souffle » (zones de fonction, enveloppe miroir, sas).
  import { phraseCueSpans, phraseZones, phraseSasBands, phraseMarkers, phrasePresence, phraseTransients, mirroredEnvelopePath, phraseTooltip, phraseZoneAt, phraseProbeBars, PHRASE_LAYER_HEIGHT_PX, type PhraseZone, type PhraseSas } from '$lib/utils/phraseBreath'; // ALC-424→428 : présence mesurée (crête vs souffle)
  // ALC-425 : parité temporelle — la conversion position → mesure emploie les secondes de la PLATINE.
  import { clockDeltaMs, clockTraceLine, CLOCK_TRACE_WARN_MS } from '$lib/utils/arrangementPhase';
  // ALC-314 : formatage HUMAIN du Rouleau (lignes de rôle lisibles + phrase de conduite) — module pur.
  // ALC-352 : lois pures du CARTON PERFORÉ (8 registres) — la vue ne recalcule ni géométrie ni vocabulaire.
  import { UI_LABELS } from '$lib/utils/uiLabels';
  import { clockFromSeconds, stemGainDbText } from '$lib/utils/consoleDisplay'; // ALC-368 : volume d'un registre en dB
  // ALC-356 : identité des registres (glyphe, nom complet, accent) — une seule table pour tout le pupitre.
  import { stemConfig } from '$lib/utils/stemIcons';
  // ALC-365 : état RÉEL des registres (audible / muet / solo) lu au store — aucune écriture audio.
  import { consoleState } from '$lib/stores/consoleState.svelte';
  // ALC-360 : couche d'adaptation de l'éditeur (géométrie mesure → px, tête de lecture, sections) —
  // la règle, les 8 pistes, la tête et la mini-carte passent par elle, donc partagent une seule échelle.
  import { formatMixClock } from '$lib/utils/wavEncoder'; // ALC-378 : temps de l'infobulle de survol
  /* ALC-368-11 : lois pures de l'ÉDITION DIRECTE (étirement, création, suppression, boucle, page). */
  import {
    addCueAt,
    clampLoop,
    cueIndexAt,
    followModeNext,
    isEmptyBar,
    loopFromDrag,
    removeCueAt,
    resizeEnd,
    resizeStart,
    shouldLoopSeek,
    type FollowMode,
    type LoopRange,
  } from '$lib/utils/rollEditing';
  import {
    measureToPixels,
    orgueSections,
    orgueZoomLabel,
    ORGUE_ZOOM_LEVELS,
    playheadPixels,
    orgueBarAtViewportX,
    orgueEventAtBar,
    orgueEventDetail,
    orgueLanes,
    orgueLitEventKeys,
    orgueLitAlignment,
    orgueOverviewViewStart,
    ORGUE_READ_LINE_RATIO,
    orguePaperTransform,
    orguePaperWidthPx,
    orguePxPerBar,
    orgueReadLineAt,
    orgueReadLinePx,
    rollFluidityReport,
    orgueViewStart,
    orgueVisibleBars,
  } from './orgue/orgueAdapter';
  import RollPlayhead from './orgue/RollPlayhead.svelte';
  import EventTooltip from './orgue/EventTooltip.svelte';
  import { alternationSummary, axisBarsForScore, scoreExtentBarsWithTail, clampRollWindowStart, rollFollowStart, rollOverviewSpans, rollStartFromRatio, rollThumbGeometry, rollWheelStart, rollWindowBars, beatSecOf, chapterBarLabel, deckBarsOf, formatDeckStemsSummary, formatRollCommentary, registerLegendText, scoreChapterBounds, scoreExtentBars, scoreRegisterRows, scoreStructureChips, shortChapterLabel, voiceTurnLabelAtBar, type ChapterBarLabel, type RegisterRow, type RollCueLike, type RollFilterType } from '$lib/utils/rollDisplay';
  // ALC-326 : nature PURE des transitions entre chapitres (réglette fine sur le Rouleau).
  import { arrangementBarSeconds, chapterTransitionKind, CHAPTER_TRANSITION_LABELS, type ChapterTransitionKind } from '$lib/audio/stemMix';

  type RollProps = {
    /** Zoom courant du Beatgrid, en mesures (4 | 8 | 16) — cadre doré de la fenêtre visible. */
    zoom?: number;
    /** Platine maître du Beatgrid : la tête de lecture et le clic de navigation la visent. */
    target?: DeckId;
    /** Source de la partition affichée (`openrouter` | repli déterministe) — badge du bandeau d'action
     *  unifié du Beatgrid (ALC-314) : le Rouleau ne l'affiche plus en double. */
    genSource?: 'openrouter' | 'deterministic-fallback' | null;
    /** Motif court du repli, porté par le `title` du badge ambre (bandeau unifié). */
    genFallbackReason?: string | null;
    /** ALC-306 : génération IA en cours — bandeau de balayage doré sur le corps du rouleau. */
    isGenerating?: boolean;
    /** ALC-357 : mode SUIVI — la fenêtre du ruban suit la tête de lecture. Le rail TRANSPORT de
     *  l'Orgue pilote cet état (`bind:follow`), et tout geste MANUEL sur le ruban le coupe. */
    follow?: boolean;
  };
  // `let` (et non `const`) : la prop `follow` est LIÉE (`$bindable`) au rail TRANSPORT de l'Orgue.
  let {
    zoom = $bindable(16),
    target = 'A',
    // ALC-359 : la provenance (moteur de génération + motif du repli) alimente l'infobulle du bandeau.
    genSource = null,
    genFallbackReason = null,
    isGenerating = false,
    follow = $bindable(true),
  }: RollProps = $props();

  /** Les deux platines, dans l'ordre d'affichage (A en haut, B en bas). */
  const DECKS: DeckId[] = ['A', 'B'];

  const SAFEBEAT = 0.5;
  /** ALC-360/361 : largeur RÉELLE de la fenêtre d'axe (corps MOINS colonne d'en-tête) — l'unité qui
   *  convertit les mesures en pixels pour le défilement du rouleau et la barre de lecture. */
  let axisW = $state(0);
  let axisRef = $state<HTMLDivElement | null>(null);
  const deckOf = (id: DeckId) => mixerStore.getDeck(id);
  const effBpmOf = (id: DeckId) => (id === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB) || 120;
  /** Temps d'un temps (secondes) — mêmes garde-fous que BeatgridView (octave de grille incluse). */
  function beatOf(id: DeckId): number {
    try {
      return beatSecOf(effBpmOf(id), deckOf(id).gridOctave || 1);
    } catch {
      return SAFEBEAT;
    }
  }

  /**
   * ALC-314 : plus aucun sigle. Chaque chapitre expose DEUX lignes de rôle — émeraude pour la
   * platine A, bleu électrique pour la B — avec le vocabulaire du DJ (`Batterie + Basse + Instru`,
   * `Voix B`, `Instru filtrée (LPF)`, `Silence`). Le filtre programmé est annoté en fin de ligne.
   */
  const STEM_TITLES: Record<string, string> = {
    vocals: 'Voix', drums: 'Batterie', bass: 'Basse', other: 'Instruments',
  };

  /** Nombre total de mesures, sur les deux platines (échelle commune aux deux pistes). */
  const totalBars = $derived.by(() => {
    let max = 1;
    for (const id of DECKS) {
      const bs = beatOf(id);
      const n = Math.floor((deckOf(id).durationSeconds || 0) / (4 * bs));
      if (n > max) max = n;
    }
    return max;
  });

  const score = $derived(mixerStore.activeArrangementScore);

  /**
   * ALC-348 : durée d'une mesure au tempo MAÎTRE de la partition appliquée (`score.masterBpm`, repli
   * 120 BPM) — sert aux horloges des repères de STRUCTURE lus depuis la partition elle-même.
   */
  const scoreBarSec = $derived(arrangementBarSeconds(score?.masterBpm ?? 0));

  /** « HPF 1.2k » / « LPF 400 » — `null` quand le filtre est absent ou en bypass neutre. */
  function filterStamp(f?: { type: 'none' | 'lpf' | 'hpf'; freqHz: number }): string | null {
    if (!f || f.type === 'none' || !(f.freqHz > 0)) return null;
    const hz = f.freqHz >= 1000 ? `${(f.freqHz / 1000).toFixed(1).replace('.0', '')}k` : `${Math.round(f.freqHz)}`;
    return `${f.type.toUpperCase()} ${hz}`;
  }

  interface RollChapter {
    key: string;
    bar: number;
    endBar: number;
    /** ALC-347 : durée réelle du bloc en mesures (`endBar − bar + 1`). */
    bars: number;
    label: string | null;
    /** ALC-347 : libellé court lisible (`M1 • Tour 1`) — le libellé entier reste dans le `title`. */
    shortLabel: string | null;
    /** ALC-347 : dernier repère de la partition — sa fin est nominale (« fin ouverte »). */
    last: boolean;
    stemsA: string[];
    stemsB: string[];
    filterA: string | null;
    filterB: string | null;
    /** ALC-314 : lignes de rôle lisibles (« Batterie + Basse + Instru », « Voix B », « Silence »). */
    lineA: string;
    lineB: string;
    /** ALC-334/347 : tour de parole À CETTE MESURE (`Voix A` / `Voix B` / `Respiration`), ou `null`. */
    turn: string | null;
  }

  /**
   * Chapitres de la partition : bornes issues de la loi pure `scoreChapterBounds` (ALC-347) — une
   * mesure = un bloc, durée réelle jusqu'au repère suivant, et DERNIER bloc borné (« fin ouverte ») au
   * lieu de courir jusqu'à la fin du morceau : c'est ce qui produisait l'étalement `M144+`.
   */
  /**
   * ALC-352 : bornes de la partition ACTIVE, calculées UNE fois — les chapitres (cartouches) et les
   * 8 registres du carton perforé lisent donc exactement les mêmes travées.
   */
  const scoreBounds = $derived.by(() => {
    if (!score) return [];
    // ALC-373 : une platine non séparée ne joue QUE la voix qu'elle contient — ses repères sont
    // projetés par la même loi que le moteur (`projectCueStemsForVocalOnly`). Un bloc `deckB: ['vocals']`
    // s'affiche donc sur VOIX, jamais sur INSTRU, et BATT / BASSE / INSTRU restent vides.
    const vocalOnly = { A: mixerStore.getDeck('A').stemsStatus !== 'ready', B: mixerStore.getDeck('B').stemsStatus !== 'ready' };
    const projected = score.timeline.map((cue) => ({
      ...(cue as RollCueLike),
      deckA: vocalOnly.A ? projectCueStemsForVocalOnly((cue as RollCueLike).deckA) : (cue as RollCueLike).deckA,
      deckB: vocalOnly.B ? projectCueStemsForVocalOnly((cue as RollCueLike).deckB) : (cue as RollCueLike).deckB,
    }));
    return scoreChapterBounds(projected, { totalBars });
  });

  /** ALC-352 : les 8 pistes du carton (A ×4 émeraude, B ×4 bleu) — une travée par bloc et par stem. */
  const registerRows = $derived.by(() => scoreRegisterRows(scoreBounds));

  const chapters = $derived.by<RollChapter[]>(() => {
    const s = score;
    if (!s) return [];
    const bounds = scoreBounds;
    const filterTypeOf = (f: RollFilterType): 'lpf' | 'hpf' | null => (f === 'none' ? null : f);
    return bounds.map((b, i) => ({
      key: `ch-${i}`,
      bar: b.bar,
      endBar: b.endBar,
      bars: b.bars,
      label: b.label,
      shortLabel: shortChapterLabel(b.label),
      last: b.last,
      stemsA: b.stemsA,
      stemsB: b.stemsB,
      filterA: filterStamp(b.filterA === 'none' ? undefined : { type: b.filterA, freqHz: b.filterAFreqHz }),
      filterB: filterStamp(b.filterB === 'none' ? undefined : { type: b.filterB, freqHz: b.filterBFreqHz }),
      // ALC-314 : plus de sigles — deux lignes de rôle, en français, directement dans le bloc.
      // ALC-348 : stems FUSIONNÉS du repère (un stem écrit dans une mesure répétée ne disparaît plus).
      lineA: formatDeckStemsSummary(b.stemsA, { deck: 'A', filter: filterTypeOf(b.filterA), emptyLabel: 'Silence' }),
      lineB: formatDeckStemsSummary(b.stemsB, { deck: 'B', filter: filterTypeOf(b.filterB) }),
      // ALC-347 : tour de parole lu sur les STEMS DU REPÈRE (`cueVoiceTurnLabel`), plus sur le plan
      // d'alternance audio — qui pouvait annoncer « Voix B » sur un repère où `deckB` est vide.
      turn: b.turn,
    }));
  });
  const chapterActive = $derived.by(() => {
    const m = playMeasure;
    return chapters.findIndex((c) => m >= c.bar && m <= c.endBar);
  });

  /**
   * ALC-323 : repères de STRUCTURE réellement affichés — au plus 6, choisis par importance (Intro,
   * Entrée Voix, Respiration Instru, Refrain, Final en priorité) ; les autres sont comptés par un
   * « +N ». La ligne ne peut donc jamais s'étirer au point de comprimer la phrase de conduite ni de
   * faire déborder le Rouleau (`h-screen overflow-hidden`).
   * ALC-348 : quand une PARTITION est active, la ligne montre SES repères (et eux seuls) — un plan OST
   * résiduel ne peut plus contredire les stems écrits dans `score.timeline`.
   */
  interface StructureChip {
    id: string;
    kind: string;
    turn: string | null;
    label: string;
    bar: number;
    endBar: number;
    startSeconds: number;
    endSeconds: number;
    instrumental?: boolean;
    transition: ChapterTransitionKind;
    transitionLabel: string;
  }
  const stuctureChips = $derived.by<StructureChip[]>(() => {
    // ALC-326 : chaque pastille porte la NATURE de la transition qui l'amène (`data-transition`) —
    // réglette fine dessinée avant la pastille, aucun ajout de hauteur ni de largeur.
    const decorate = <T extends { id: string; kind: string; label: string; bar: number; endBar: number; startSeconds: number; endSeconds: number; instrumental?: boolean; turn: string | null }>(
      list: T[]
    ): StructureChip[] =>
      list.map((c, i) => {
        const transition = chapterTransitionKind(list, i);
        return {
          id: c.id,
          kind: c.kind,
          turn: c.turn,
          label: c.label,
          bar: c.bar,
          endBar: c.endBar,
          startSeconds: c.startSeconds,
          endSeconds: c.endSeconds,
          instrumental: c.instrumental,
          transition,
          transitionLabel: CHAPTER_TRANSITION_LABELS[transition],
        };
      });

    const bounds = score
      ? scoreChapterBounds(score.timeline as RollCueLike[], { totalBars })
      : [];
    const all: StructureChip[] = bounds.length
      ? decorate(scoreStructureChips(bounds, scoreBarSec))
      : decorate(
          mixerStore.ostChapters.map((c) => ({
            ...c,
            // ALC-334 : hors partition, le tour de parole est lu dans le plan RÉELLEMENT exécuté.
            turn: voiceTurnLabelAtBar(mixerStore.vocalCallResponsePlan, c.bar),
          }))
        );
    if (all.length <= 6) return all;
    const rank = (k: string) =>
      k === 'intro' ? 0 : k === 'vocal' ? 1 : k === 'respiration' ? 2 : k === 'chorus' ? 3 : 4;
    const keep = new Set(
      [...all]
        .sort((a, b) => rank(a.kind) - rank(b.kind) || a.startSeconds - b.startSeconds)
        .slice(0, 5)
        .map((c) => c.id)
    );
    keep.add(all[all.length - 1].id); // le Final reste toujours visible
    return all.filter((c) => keep.has(c.id));
  });

  /**
   * ALC-323 : la place RÉELLE d'une pastille dans la ligne n'est pas connue avant la mise en page.
   * On rend donc toutes les pastilles retenues, on mesure leur largeur naturelle, puis celles qui ne
   * tiennent pas dans le cadre de STRUCTURE sont sorties du flux (`classe off`) et comptées par le
   * `+N` : aucun rognage de pastille, aucun débordement, phrase de conduite jamais comprimée par
   * cette ligne. La mesure se recale sur la largeur du bandeau (jamais récursive : on lit la largeur
   * du bandeau, pas celle du cadre qui vient de changer).
   */
  let structChipsEl = $state<HTMLElement | null>(null);
  let structFit = $state(6);
  $effect(() => {
    const el = structChipsEl;
    // Dépendance réactive volontaire : la liste des chapitres.
    const total = stuctureChips.length;
    if (!el || total === 0) return;
    const run = () => {
      const struct = el.parentElement as HTMLElement | null;
      const head = el.closest('.vz-roll-head') as HTMLElement | null;
      if (!struct || !head) return;
      const lead = (head.querySelector('.vz-roll-struct-lead') as HTMLElement | null)?.getBoundingClientRect().width ?? 0;
      const moreEl = head.querySelector('.vz-roll-struct-more') as HTMLElement | null;
      const moreW = moreEl ? moreEl.getBoundingClientRect().width : 0;
      // ALC-329 : l'indicateur d'alternance vit dans le même cadre — sa largeur est retirée de la
      // place disponible pour que les pastilles ne le poussent jamais dehors (aucun rognage).
      const relayEl = head.querySelector('.vz-roll-relay') as HTMLElement | null;
      const relayW = relayEl ? relayEl.getBoundingClientRect().width + 3 : 0;
      // ALC-336 : le badge ÉCHO VOIX A vit dans le même cadre — sa largeur est aussi retirée.
      const echoEl = head.querySelector('.vz-roll-echo') as HTMLElement | null;
      const echoW = echoEl ? echoEl.getBoundingClientRect().width + 3 : 0;
      // ALC-337 : badge de doublage inclus dans le budget du bandeau (jamais de débordement `+N`).
      const doubleEl = head.querySelector('.vz-roll-double') as HTMLElement | null;
      const doubleW = doubleEl ? doubleEl.getBoundingClientRect().width + 3 : 0;
      // Cadre de width FIXE (46 % du bandeau) : sa largeur ne dépend PAS de son contenu, la mesure
      // est donc stable. On retire le libellé, le `+N`, les deux gouttières et 2 px de marge.
      const avail = Math.max(0, struct.clientWidth - lead - moreW - relayW - echoW - doubleW - 8 - 2);
      const nodes = [...el.querySelectorAll('.vz-roll-struct-chip')] as HTMLElement[];
      const widths = nodes.map((n) => n.getBoundingClientRect().width);
      let used = 0;
      let fit = 0;
      for (let i = 0; i < widths.length; i++) {
        const w = widths[i] + (fit > 0 ? 3 : 0);
        if (used + w > avail) break;
        used += w;
        fit += 1;
      }
      const next = Math.max(1, fit);
      if (next !== structFit) structFit = next;
    };
    const ro = new ResizeObserver(run);
    ro.observe(el.parentElement ?? el);
    run();
    return () => ro.disconnect();
  });
  // ALC-348 : le compteur `+N` compte les repères RÉELLEMENT proposés par la ligne (partition ou plan
  // OST selon le cas) — plus jamais la longueur d'un plan qui n'est pas celui affiché.
  const structHiddenCount = $derived(Math.max(0, stuctureChips.length - structFit));

  /**
   * ALC-303 : graduations de mesures — `M1` puis des pas adaptés pour donner un repère temporel
   * immédiat sur toute la durée.
   * ALC-360 : le PAS est désormais choisi sur la LARGEUR RÉELLE de l'axe (une étiquette toutes les
   * ~34 px, arrondie à une valeur lisible) : à 1366×768 comme à 1920×1080, aucune étiquette ne se
   * chevauche, et une partition courte affiche une graduation par mesure sans que personne n'ait à
   * la demander. Les repères de 4 mesures (renfort) et la séparation des temps sont calculés pareil.
   */
  const graduations = $derived.by(() => {
    const total = axis;
    // ALC-360 (correctif) : le pas peut valoir 1 sur une partition courte → `[1, 1]` faisait échouer
    // le `{#each … (bar)}` (`each_key_duplicate`) et la vue 03 • ORGUE ne pouvait plus se monter.
    const bars = new Set<number>([1]);
    for (let b = labelStep; b <= total; b += labelStep) bars.add(b);
    return [...bars].sort((a, b) => a - b);
  });
  /**
   * Pas d'étiquetage — ALC-389 : le repère du DJ est la PHRASE de 4 mesures. On numérote donc
   * toutes les 4 mesures (M1, M5, M9…) dès que la place le permet, et on ne descend à 8, 16 ou 32
   * que si 4 ne tient pas dans les ~34 px disponibles par étiquette. L'ancienne règle partait du pas
   * le plus petit possible : sur une fenêtre étroite, la règle n'affichait plus que ses deux bords.
   */
  const labelStep = $derived.by(() => {
    const total = Math.max(1, axis);
    const maxLabels = Math.max(2, Math.floor(Math.max(120, axisW) / 34));
    const needed = Math.ceil(total / maxLabels);
    return needed <= 4 ? 4 : needed <= 8 ? 8 : needed <= 16 ? 16 : needed <= 32 ? 32 : 64;
  });
  /** Renfort toutes les 4 mesures (repère du DJ), jamais une ligne par mesure sur un long morceau. */
  const quadLines = $derived.by(() => {
    const out: number[] = [];
    for (let b = 4; b <= axis; b += 4) out.push(b);
    return out;
  });
  /** Séparation des TEMPS : seulement quand une mesure fait au moins 26 px (sinon : bruit). */
  const beatTicks = $derived.by<{ bar: number; beat: number; x: number }[]>(() => {
    if (!(axisW / Math.max(1, axis) >= 26)) return [];
    const out: { bar: number; beat: number; x: number }[] = [];
    for (let b = 1; b <= axis; b++) {
      for (let beat = 1; beat <= 3; beat++) {
        out.push({ bar: b, beat, x: ((b - 1 + beat / 4) / axis) * 100 });
      }
    }
    return out;
  });

  /** Infobulle complète d'un chapitre : bornes, libellé et les deux lignes de rôle (ALC-314). */
  function chapterTitle(c: RollChapter): string {
    const filters =
      [c.filterA ? `A ${c.filterA}` : null, c.filterB ? `B ${c.filterB}` : null].filter(Boolean).join(' • ') ||
      'aucun';
    // ALC-347 : le dernier bloc est dit « fin ouverte » — sa fin est nominale, jamais présentée comme mesurée.
    const tail = c.last ? ` • bloc ${c.bars} mes, fin ouverte (dernier repère de la partition)` : '';
    return `M${c.bar}–M${c.endBar} • ${c.label ?? 'section'}${c.turn ? ` • ${c.turn}` : ''}${tail} | A : ${c.lineA} | B : ${c.lineB} | Filtres : ${filters}${alternationSummary(mixerStore.vocalCallResponsePlan) ? `\nAlternance : ${alternationSummary(mixerStore.vocalCallResponsePlan)}` : ''}`;
  }

  /**
   * ALC-314 : phrase de conduite affichée en PERMANENCE (jamais au survol) —
   * « Maintenant : Intro instrumentale A • À M9 : Entrée Voix B ».
   */
  const commentary = $derived.by(() => {
    const ci = chapterActive;
    if (ci < 0 || !chapters.length) {
      return score ? 'Rouleau prêt — cliquez pour vous déplacer dans la partition' : 'Aucune partition chargée — créez le mashup IA pour orchestrer';
    }
    const current = chapters[ci];
    const next = chapters[ci + 1] ?? null;
    return formatRollCommentary(current.label, current.bar, next?.label ?? null, next?.bar ?? null);
  });

  /**
   * ALC-354 : DÉTAIL AU SURVOL rendu dans le bandeau du Rouleau, jamais en infobulle native posée
   * sur le contrôle. L'attribut `title` est retiré des blocs et des pistes : l'information apparaît
   * dans le créneau dédié (`data-testid="roll-hover-info"`), en clair, sans recouvrir ce qu'elle
   * décrit — défaut constaté sur la capture (l'infobulle système masquait le bouton et la ligne
   * SECTION à t=0 et t=15).
   */
  let hoverInfo = $state<{ text: string; title: string } | null>(null);
  function setHover(text: string, title: string) {
    hoverInfo = { text, title };
  }
  function clearHover() {
    hoverInfo = null;
  }

  /** Résumé court d'un bloc pour le créneau de survol (le détail complet reste dans le `title`). */
  function chapterHover(c: RollChapter): { text: string; title: string } {
    const stems = [c.lineA && c.lineA !== '—' ? `A ${c.lineA}` : null, c.lineB && c.lineB !== '—' ? `B ${c.lineB}` : null]
      .filter(Boolean)
      .join(' · ');
    return {
      text: `M${c.bar}–M${c.endBar} · ${c.label ?? 'section'}${c.turn ? ` · ${c.turn}` : ''}${stems ? ` · ${stems}` : ''}`,
      title: chapterTitle(c),
    };
  }

  /** Résumé court d'une piste pour le créneau de survol (registre, platine, blocs réellement posés). */
  function laneHover(row: RegisterRow): { text: string; title: string } {
    const on = row.segments.filter((seg) => seg.active).map((seg) => `M${seg.bar}–M${seg.endBar}`);
    const head = `Registre ${row.full} — Platine ${row.deck}`;
    return {
      text: on.length
        ? `${head} · posé sur ${on.length} bloc${on.length > 1 ? 's' : ''} (${on.slice(0, 4).join(', ')}${on.length > 4 ? '…' : ''})`
        : `${head} · muet sur toute la partition`,
      title: on.length
        ? `${head} — picots posés sur : ${on.join(', ')}. Une touche de registre de la vue Orgue permet de le couper, de le mettre en solo ou de le rétablir.`
        : `${head} — aucun picot posé : la partition n'écrit pas ce registre sur cette platine.`,
    };
  }

  /** Résumé d'un picot (une travée d'un registre) pour le créneau de survol. */
  function segmentHover(row: RegisterRow, seg: RegisterRow['segments'][number]): { text: string; title: string } {
    const state = seg.active ? 'picot posé' : seg.breath ? 'respiration (aucune voix)' : 'registre muet';
    const detail = [
      `${row.full} · Platine ${seg.deck}`,
      `M${seg.bar}–M${seg.endBar} (${seg.bars} mesure${seg.bars > 1 ? 's' : ''})`,
      state,
      seg.filter !== 'none' ? `filtre ${seg.filter.toUpperCase()}` : null,
      seg.turn ? `tour : ${seg.turn}` : null,
      seg.label ? `section : ${seg.label}` : null,
      seg.last ? 'dernier bloc de la partition (fin ouverte)' : null,
    ].filter(Boolean);
    return { text: detail.slice(0, 4).join(' · '), title: detail.join(' — ') };
  }

  /** Alerte de CALAGE : quand M1 démarre sur un point d'entrée non nul de la piste A, la
     première graduation DIT d'où part le compteur (« M1 → 01:18 ») au lieu de laisser lire un
     00:00 qui ne correspond à rien dans le fichier. */
  const entryOffsetLabel = $derived.by(() => {
    if (!score) return null;
    const s = mixerStore.arrangementStartPosA;
    if (!Number.isFinite(s) || s < 0.5) return null;
    return `M1 → ${clockFromSeconds(s)}`;
  });

  /** Position LISIBLE de la tête de lecture : mesure + horloge (`--:--` quand rien n'est chargé). */
  const headReadout = $derived.by(() => {
    // ALC-352 : une horloge absente ou non finie ne doit JAMAIS produire « --:-- » alors qu'une
    // partition est chargée — on retombe sur 00:00, cohérent avec la mesure affichée.
    const usable = !!score && Number.isFinite(playMeasure) && Number.isFinite(scoreBarSec);
    // ALC-374 : l'horloge lit la position FRACTIONNAIRE réelle de l'axe (`arrangementPlayheadBar`) et
    // non la mesure entière — elle était jusqu'ici en retard de 0 à une mesure (2,49 s à 96,2 BPM).
    const frac = Number.isFinite(mixerStore.arrangementPlayheadBar)
      ? Math.max(1, mixerStore.arrangementPlayheadBar as number)
      : Math.max(1, playMeasure);
    const seconds = usable ? Math.max(0, (frac - 1) * scoreBarSec) : null;
    const clock = clockFromSeconds(score ? seconds : null);
    // ALC-368 : le temps DANS la mesure (1..4), comme la maquette — `mm:ss · M<n> · temps <t>`.
    const beat = Math.floor(((Math.max(1, playMeasure) - 1) % 1) * 4) + 1;
    return {
      text: UI_LABELS.rollPlayhead(Math.floor(Math.max(1, playMeasure)), clock, beat),
      title: `Tête de lecture — mesure M${playMeasure} sur l'axe de ${axis} mesures${score ? `, à ${clock} du cylindre` : ''}`,
    };
  });

  /**
   * ALC-374 : ANCRE de la mesure 1 — `M1 @ 00:04`, avec la phrase complète en infobulle. Deux horloges
   * d'origines différentes étaient affichées côte à côte sans que rien ne dise d'où part le cylindre.
   */
  const anchorBadge = $derived.by(() => {
    const clock = mixerStore.rollClockFor('A');
    if (!clock) return null;
    const sec = Math.max(0, clock.downbeatSeconds);
    if (sec < 0.05) return null; // M1 tombe sur 00:00 : aucun badge à afficher
    return { text: `M1 @ ${clockFromSeconds(sec)}`, title: `Calage M1 → ${clockFromSeconds(sec)} — la première mesure du rouleau commence à cet instant du fichier de la platine A` };
  });

  /** ALC-353 : section ACTIVE de la conduite (titre entier, jamais un libellé comprimé). */
  const nowSection = $derived.by(() => {
    if (!chapters.length) return null;
    const ci = chapterActive >= 0 ? chapterActive : 0;
    const c = chapters[ci];
    return { bar: c.bar, title: (c.label ?? '').trim() || `Bloc M${c.bar}` };
  });

  /** ALC-353 : PROCHAINE transition de la conduite (titre entier), `null` en fin de partition. */
  const nextSection = $derived.by(() => {
    if (!chapters.length) return null;
    const ci = chapterActive >= 0 ? chapterActive : 0;
    const n = chapters[ci + 1] ?? null;
    return n ? { bar: n.bar, title: (n.label ?? '').trim() || `Bloc M${n.bar}` } : null;
  });

  /** ALC-353 : pastilles de filtre du rail dédié — un bloc filtré, une pastille, sur sa platine. */
  const filterChips = $derived.by(() =>
    registerRows.flatMap((row) =>
      row.stem === 'other'
        ? row.segments
            .filter((seg) => seg.active && seg.filter !== 'none')
            .map((seg) => ({
              key: `f-${seg.deck}-${seg.bar}`,
              deck: seg.deck,
              bar: seg.bar,
              bars: seg.bars,
              text: seg.filter.toUpperCase(),
              title: `Filtre ${seg.filter.toUpperCase()} programmé sur le bloc M${seg.bar}–M${seg.endBar} (Platine ${seg.deck})`,
            }))
        : [],
    ),
  );

  /** Mesures totales d'une platine donnée (échelle propre à son tempo/durée). */
  function deckBars(id: DeckId): number {
    return deckBarsOf(deckOf(id).durationSeconds || 0, beatOf(id));
  }

  /**
   * ALC-307 : en mode partition, l'axe horizontal se cale sur l'**étendue réelle du score** au lieu
   * de la durée totale du morceau — borne haute = la plus COURTE des deux platines (le mashup ne peut
   * pas aller plus loin), plancher = fin du dernier chapitre + 16 mesures, le tout plafonné à
   * `maxBars`. Les chapitres occupent ainsi toute la largeur au lieu d'être tassés à gauche.
   */
  const axisBars = $derived.by(() =>
    // ALC-314 : même fonction pure que le bandeau d'action unifié du Beatgrid → UN SEUL compteur.
    // ALC-347 : la borne de fin est l'étendue RÉELLE de la partition (loi partagée, durée finie) —
    // le dernier bloc ne s'étale plus jusqu'à la fin du morceau.
    // ALC-430 (lot 2) : la QUEUE du dernier repère compte — l'axe va jusqu'à la fin réelle (bornée par
    // la durée effective), pas jusqu'à la nominale d'un chapitre.
    axisBarsForScore({
      lastChapterEnd: scoreExtentBarsWithTail(score?.timeline ?? [], totalBars),
      barsA: deckBars('A'),
      barsB: deckBars('B'),
      totalBars,
      hasScore: true,
    })
  );

  /** Échelle réellement utilisée : panoramique complète avant génération, bornée sur le score après. */
  const axis = $derived(score && chapters.length > 0 ? axisBars : totalBars);

  /**
   * ALC-343 : position de la tête. Dès qu'une partition est chargée, la MESURE vient de l'axe de la
   * partition (`mixerStore.arrangementBarNow` : M1 = première section, remis à M1 par « ARRÊT M1 »),
   * et la fraction est celle de la platine MAÎTRE (A), qui indexe la timeline du score. Sans
   * partition, on retombe exactement sur l'axe de la platine cible (comportement historique).
   */
  const playMeasure = $derived.by(() => {
    const axisBar = mixerStore.arrangementBarNow;
    if (axisBar != null && score) return Math.max(1, axisBar);
    const d = deckOf(target);
    const bs = beatOf(target);
    const t = d.elapsedSeconds && Number.isFinite(d.elapsedSeconds) ? d.elapsedSeconds : 0;
    return Math.max(1, measureIndexForTime(t, bs));
  });
  /* ALC-360 : l'ancienne aiguille (`playX`, calée sur la largeur TOTALE du corps — colonne d'en-tête
     comprise — et sur le temps brut de la platine, sans l'origine du morceau) est remplacée par la tête
     de lecture unique de l'axe (`RollPlayhead`), qui partage la loi de position du compteur `M<n>`. */

  /**
   * ALC-329 : indicateur d'alternance appel-réponse. Il lit le MÊME plan que l'audio exécute
   * (`mixerStore.vocalCallResponsePlan`, construit par le store depuis la structure réellement jouée)
   * et la position de la platine maître : la voix qui tient la parole et la mesure du prochain
   * échange affichées ici sont donc EXACTEMENT celles jouées — aucune divergence possible entre
   * l'indicateur du Rouleau et l'exécution audio.
   */
  const relayChip = $derived.by(() => {
    const plan = mixerStore.vocalCallResponsePlan;
    if (!plan || !plan.windows.length) return null;
    const bar = playMeasure;
    const win = plan.windows.find((w) => bar >= w.startBar && bar < w.endBar) ?? plan.windows[plan.windows.length - 1];
    const next = plan.handoverBars.find((b) => b > bar) ?? null;
    // ALC-335 : quand l'alternance est ARMÉE, la pastille annonce la voix RÉELLEMENT audible
    // (`vocalRelayState.activeSpeaker`, posé par le tick à chaque échange) et non seulement la voix du
    // créneau théorique : l'utilisateur voit donc « voix A » à l'instant où A prend la parole, et la
    // tenue finale (plus aucun échange dans les dernières mesures) est visible telle qu'elle s'entend.
    const live = (mixerStore.callResponseEnabled ? mixerStore.vocalRelayState.activeSpeaker : null) ?? win.speaker;
    const who = win.kind === 'breath' ? `resp. ${live}` : `voix ${live}`;
    return {
      text: next != null ? `${who} • ⇄ M${next}` : `${who} • fin`,
      kind: win.kind,
      speaker: live,
      title:
        `Appel-réponse : ${plan.reason} — rampe d'échange ${plan.rampMs} ms (jamais de coupure sèche)` +
        ` • voix audible : ${live}` +
        (mixerStore.callResponseEnabled
          ? ` • ALTERNANCE ARMÉE (exécution en cours de lecture)${mixerStore.callResponseAligned ? '' : ' • bornes hors repères'}`
          : ' • alternance non armée (⇄ RELAIS A ↔ B pour l’armer)'),
    };
  });

  /** ALC-336 : plan d'écho vocal A → B lu tel quel depuis le store (aucune divergence audio ↔ UI). */
  const vocalEchoSlots = $derived(
    mixerStore.vocalEchoPlan?.eligible ? mixerStore.vocalEchoPlan.slots : []
  );
  const vocalEchoTitle = $derived(
    mixerStore.vocalEchoPlan?.eligible
      ? `${mixerStore.vocalEchoPlan.reason} • ${mixerStore.vocalEchoPlan.profile.attenuationDb} dB • HP ${mixerStore.vocalEchoPlan.profile.highPassHz} Hz / LP ${mixerStore.vocalEchoPlan.profile.lowPassHz} Hz • rampe ${mixerStore.vocalEchoPlan.profile.rampMs} ms`
      : ''
  );
  /** ALC-337 : occurrences A/B exactes du même plan que le tick d'arrangement exécute. */
  const vocalDoubleWindows = $derived(
    mixerStore.sequenceVocalDoublePlan?.enabled ? mixerStore.sequenceVocalDoublePlan.windows : []
  );
  const vocalDoubleActive = $derived(mixerStore.sequenceVocalDoubleSpeaker);
  const vocalDoubleTitle = $derived(
    mixerStore.sequenceVocalDoublePlan?.enabled
      ? `${mixerStore.sequenceVocalDoublePlan.reason} • 1re occurrence Vocal A • ${mixerStore.sequenceVocalDoublePlan.mode === 'cycle' ? 'cycle A/B/A/B' : 'Vocal B conservé après la 1re paire'} • rampe ≥ 90 ms`
      : ''
  );

  function toggleSequenceVocalDoubleMode() {
    const next = mixerStore.sequenceVocalDoubleMode === 'cycle' ? 'hold-second' : 'cycle';
    mixerStore.setSequenceVocalDoubleMode(next);
  }

  /* ── ALC-357 : MINI-RUBAN PANORAMIQUE ────────────────────────────────────────────────────────
     `viewStart` est la SEULE position de défilement de la vue (mesure de début de la fenêtre). Elle
     est bornée par les lois pures (`clampRollWindowStart`), donc la synchronisation entre la largeur
     de la piste, la largeur du pouce et le défilement tient au redimensionnement comme au changement
     de zoom : rien n'est stocké en pixels, tout est en mesures puis converti en % de l'axe.
     `follow` (mode SUIVI) fait avancer la fenêtre d'UNE PAGE quand la tête en sort ; tout geste
     manuel sur le ruban (pouce, piste, molette, clavier) le coupe et laisse la vue où l'utilisateur
     l'a posée. */
  /** ALC-358/360 : crans de zoom de la fenêtre — 16 / 8 / 4 mesures et l'AJUSTEMENT GLOBAL (tout
   *  l'axe). « Global » pose simplement la fenêtre à la largeur de l'axe : le mini-ruban, le cadre
   *  doré et le pouce suivent la même loi (`rollWindowBars`), donc rien ne peut diverger. */
  const ZOOM_BARS = [16, 8, 4] as const;
  /**
   * ALC-361 : LE ZOOM EST MAINTENANT LA LARGEUR RÉELLE DE LA FENÊTRE. Le rouleau ne montre plus tout le
   * morceau : il défile devant une barre de lecture fixe, et le cran choisi dit combien de mesures
   * tiennent dans la fenêtre (4 / 8 / 16, ou l'ajustement global = tout l'axe, où rien ne défile plus).
   */
  const windowBars = $derived(orgueVisibleBars(zoom, axis));
  /** Pixels par mesure (unité unique), largeur du papier et abscisse FIXE de la barre de lecture. */
  const pxPerBar = $derived(orguePxPerBar(axisW, windowBars));
  const paperW = $derived(orguePaperWidthPx(axis, pxPerBar));
  const readLineX = $derived(orgueReadLinePx(axisW));
  /** Défilement actif tant que le papier dépasse la fenêtre (en ajustement global, il n'y a rien à défiler). */
  const scrollable = $derived(paperW > axisW + 1);
  let viewStart = $state(1);
  let trackEl = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);
  let grabOffset = $state(0);

  const overviewSpans = $derived(rollOverviewSpans(registerRows, axis));

  /**
   * ALC-360 : BANDE DE STRUCTURE musicale — titre, bornes et provenance lus par l'adaptateur sur le
   * ROULEAU JSON (`orgueSections`), une travée par repère. Le cartouche affiche le titre entier quand
   * sa travée le porte (≥ 4 mesures) et le garde en toutes lettres dans son infobulle sinon.
   */
  const sections = $derived(orgueSections(score, totalBars));

  /**
   * ALC-364 : ligne d'état de la partition (stems courants, filtre, ducking) — lue sur le repère ACTIF
   * du Rouleau et sur l'état du ducking du store, donc affichée et appliquée sont la même chose.
   */
  // ALC-352 : audit des respirations — lu sur la timeline écrite, jamais deviné.
  const breathAudit = $derived(vocalBreathAudit(score?.timeline ?? []));

  const partitionState = $derived.by(() => {
    const ci = chapterActive;
    const cur = ci >= 0 ? chapters[ci] : null;
    const input = {
      bar: mixerStore.arrangementBarNow,
      label: mixerStore.arrangementCurrentCueLabel,
      stemsA: cur?.stemsA ?? [],
      stemsB: cur?.stemsB ?? [],
      filterText: cur?.filterA ?? cur?.filterB ?? null,
      trimA: mixerStore.arrangementTrimDb('A'),
      trimB: mixerStore.arrangementTrimDb('B'),
      duckState: mixerStore.arrangementDuckState || null,
    };
    return {
      compact: arrangementStateLine({ ...input, compact: true }),
      full: arrangementStateLine(input),
    };
  });

  /** ALC-369 : infobulle complète du bandeau central — section en cours, prochaine transition et
   * état intégral de la partition (stems, filtre, ducking). La loi `arrangementStateLine` reste
   * inchangée et testable à part — plus de puce compacte tronquée. */
  const conductTooltip = $derived(
    [
      nowSection?.title ? `En cours — ${nowSection.title}` : null,
      nextSection ? `Prochaine bascule — M${nextSection.bar} ${nextSection.title}` : null,
      partitionState?.full ?? null,
    ]
      .filter(Boolean)
      .join(' · ')
  );


  /**
   * ALC-429 — RENDU TEMPS RÉEL DU CARTON.
   *
   * Trois mécanismes, une seule intention : ne jamais ré-agréger les bins pendant qu'on défile.
   *  1. CACHE (`WaveWindowCache`) : une fenêtre demandée deux fois n'est agrégée qu'une fois ; la clé
   *     porte l'identité de la partition, la platine, le registre, la fenêtre ET la résolution.
   *  2. GEL DE GESTE : pendant un zoom, une molette ou un panoramique, la couche narrative rend sa
   *     dernière image au lieu de recalculer ; la lame dorée reste pilotée en `transform` (rAF, 60 fps).
   *  3. RÉGIME LÉGER pendant la lecture : résolution réduite et décorations de transition figées.
   */
  const waveCache = new WaveWindowCache();
  const scoreId = $derived(scoreIdentity(score));
  const perfLite = $derived(mixerStore.arrangementScorePlaying === true);
  let gestureFreeze = $state(false);
  let _gestureTimer: number | undefined;
  let frozenPhraseLayer: ReturnType<typeof computePhraseLayer> | null = null;

  /** Marque un geste de navigation : le rendu des enveloppes se fige le temps du geste (+ 180 ms). */
  function markWaveGesture(ms = 180) {
    gestureFreeze = true;
    if (_gestureTimer !== undefined) window.clearTimeout(_gestureTimer);
    _gestureTimer = window.setTimeout(() => {
      _gestureTimer = undefined;
      gestureFreeze = false;
    }, ms);
  }

  /**
   * ALC-371 : ENVELOPPES RÉELLES par platine. Lues UNE fois par changement d'état (séparation prête,
   * piste chargée), jamais par bloc : `$derived` ne recalcule que si `stemsStatus`, la durée ou les
   * pics changent. En mono / Vocal Only, `stems` est nul et la silhouette retombe sur l'enveloppe
   * globale de la platine — on ne fabrique jamais une courbe par stem qui n'existe pas.
   */
  const deckWaveData = $derived.by(() => {
    /**
     * ALC-374 : UNE SEULE ENTRÉE PAR PISTE (`deck:stem`), construite une fois — source ET échelle.
     * C'est ce qui interdit les deux échelles observées sur `A INSTRU` : deux blocs d'une même piste
     * ne peuvent plus consommer deux tableaux différents, puisque la résolution de la source et le
     * 95ᵉ centile sont faits ICI, une fois, et jamais dans la boucle de rendu.
     */
    const make = (id: 'A' | 'B') => {
      const d = mixerStore.getDeck(id);
      const raw = d.stemsStatus === 'ready' ? (mixerStore.getPlayer(id)?.getStemEnvelopes() ?? null) : null;
      const fallbackRaw = normalizeEnvelopeGlobal(d.waveformPeaks ?? []) ?? [];
      const lanes: Record<string, { source: ArrayLike<number>; p95: number; proxy: boolean }> = {};
      for (const stem of ['vocals', 'drums', 'bass', 'other'] as const) {
        const stemEnv = raw ? (raw as Record<string, ArrayLike<number>>)[stem] : undefined;
        // En mode mono / Vocal Only, il n'y a pas d'enveloppe par stem : la seule source honnête est
        // l'enveloppe GLOBALE de la platine, et elle ne vaut que pour la piste VOIX (le fichier EST la voix).
        const source = stemEnv && stemEnv.length ? stemEnv : fallbackRaw;
        lanes[stem] = { source, p95: lanePeakP95(source), proxy: !(stemEnv && stemEnv.length) };
      }
      return { lanes, duration: d.durationSeconds || 0 };
    };
    return { A: make('A'), B: make('B') };
  });

  /**
   * ALC-428 — MESURE D'UNE ZONE VOCALE : UNE fenêtre, UN relevé (`scoreWaveReadout`), UN échantillonnage.
   *
   * Le pic, la présence (crête vs souffle) et l'enveloppe miroir de la même zone sortent des mêmes
   * points : ils ne peuvent donc plus diverger, ni d'un bloc à l'autre, ni au franchissement d'une
   * frontière (M9, M33, M49). La fenêtre vidée par le DJ ou sans enveloppe ne rend rien (`null`) —
   * on ne déclare jamais un bloc vide sans mesure.
   */
  function phraseMeasure(
    deck: 'A' | 'B',
    bar: number,
    bars: number,
    cache: Map<string, number[]>
  ): { peak: number | null; presence: 'empty' | 'weak' | 'full' | null; shape: 'decay' | 'swell' | 'bed' | 'flat' | null } | null {
    const data = deck === 'A' ? deckWaveData.A : deckWaveData.B;
    const lane = data.lanes.vocals;
    if (!lane || lane.proxy || !lane.source.length || !data.duration) return null;
    const readout = scoreWaveReadout({
      deck,
      scoreBar: bar,
      bars,
      sourceStartBar: score?.deckB?.sourceStartBar ?? 1,
      clock: mixerStore.rollClockFor(deck),
      nativeDurationSeconds: data.duration,
      envelopeLength: lane.source.length,
      lite: perfLite,
    });
    if (!readout) return null;
    // ALC-429 : la fenêtre demandée deux fois (re-rendu, geste) n'est agrégée qu'une fois.
    const cacheKey = waveWindowKey({
      scoreId,
      deck,
      lane: 'vocals',
      startBar: readout.startBar,
      endBar: readout.endBar,
      sampleCount: readout.sampleCount,
      envelopeLength: lane.source.length,
    });
    const cached = waveCache.get(cacheKey);
    const points = cached ?? waveCache.set(cacheKey, sampleReadoutWindow(readout, lane.source));
    if (!points.length) return null;
    cache.set(`${deck}:${bar}`, points);
    const presence = phrasePresence(points);
    return {
      peak: presence ? presence.peak : null,
      presence: presence ? presence.level : null,
      // ALC-430 (lot 2) : la sculpture mesurée accompagne le niveau (le rendu la lit, il ne la devine pas).
      shape: presence ? presence.shape : null,
    };
  }

  /**
   * ALC-424 — COUCHE « PHRASE & SOUFFLE ». Elle superpose à l'axe une lecture narrative : les zones de
   * fonction (socle, voix, respiration, final) et l'enveloppe vocale réelle, miroir des stems. Tout
   * vient de `$lib/utils/phraseBreath` (loi pure) ; la vue ne fait que l'alimenter avec les enveloppes
   * déjà chargées et l'horloge réelle par platine. Aucune boucle rAF, aucune donnée inventée.
   */
  interface PhraseLayerView {
    zones: PhraseZone[];
    sas: PhraseSas[];
    envelopes: { deck: 'A' | 'B'; d: string; startBar: number; bars: number }[];
    markers: {
      key: string;
      deck: 'A' | 'B';
      attackBar: number;
      attackBars: number;
      peak: number;
      tailBar: number | null;
      tailBars: number | null;
    }[];
    /** ALC-429 : attaques locales mesurées dans la zone (aucune sur une enveloppe de repli). */
    transients: { key: string; deck: 'A' | 'B'; leftPct: string; widthPct: string; strength: number }[];
  }

  function computePhraseLayer(): PhraseLayerView {
    const cues = (score?.timeline ?? []) as { bar: number; deckA?: string[]; deckB?: string[] }[];
    if (!cues.length || !axis) return { zones: [], sas: [], envelopes: [], markers: [], transients: [] };
    const spans = phraseCueSpans(cues, axis);
    // ALC-428 : les points MESURÉS sont mis en cache par (platine, repère) — l'enveloppe miroir les
    // relit tels quels au lieu de ré-échantillonner sa propre fenêtre.
    const measured = new Map<string, number[]>();
    const input = spans.map((span) => {
      const cue = cues.find((c) => Math.round(c.bar) === span.bar);
      const stemsA = cue?.deckA ?? [];
      const stemsB = cue?.deckB ?? [];
      const mA = stemsA.includes('vocals') ? phraseMeasure('A', span.bar, span.bars, measured) : null;
      const mB = stemsB.includes('vocals') ? phraseMeasure('B', span.bar, span.bars, measured) : null;
      return {
        bar: span.bar,
        stemsA,
        stemsB,
        peakA: mA?.peak ?? null,
        presenceA: mA?.presence ?? null,
        shapeA: mA?.shape ?? null,
        peakB: mB?.peak ?? null,
        presenceB: mB?.presence ?? null,
        shapeB: mB?.shape ?? null,
        // Veto DJ : la voix est écrite par la partition mais coupée sur la platine (mute réel du store).
        djMutedA: stemsA.includes('vocals') && !!mixerStore.getDeck('A').stemMutes.vocals,
        djMutedB: stemsB.includes('vocals') && !!mixerStore.getDeck('B').stemMutes.vocals,
      };
    });
    const zones = phraseZones(input, axis);
    // Enveloppe MIROIR par zone chantée — mêmes points que le pic, remis à l'échelle de la piste
    // (95e centile) pour que deux zones d'une même platine ne sautent pas d'une échelle à l'autre.
    const envelopes: { deck: 'A' | 'B'; d: string; startBar: number; bars: number }[] = [];
    for (const zone of zones) {
      if (!zone.vocalDeck) continue;
      const data = zone.vocalDeck === 'A' ? deckWaveData.A : deckWaveData.B;
      const lane = data.lanes.vocals;
      if (!lane || lane.proxy || !lane.source.length || !data.duration) continue;
      // ALC-428 : les points de la zone sont ceux DÉJÀ mesurés (même fenêtre, même horloge, même
      // résolution). À défaut — zone sans mesure — on passe par la loi de relevé, jamais par une fenêtre
      // recomposée à la main.
      const cached = measured.get(`${zone.vocalDeck}:${zone.startBar}`);
      const readout = cached
        ? null
        : scoreWaveReadout({
            deck: zone.vocalDeck,
            scoreBar: zone.startBar,
            bars: zone.bars,
            sourceStartBar: score?.deckB?.sourceStartBar ?? 1,
            clock: mixerStore.rollClockFor(zone.vocalDeck),
            nativeDurationSeconds: data.duration,
            envelopeLength: lane.source.length,
          });
      const points = cached ?? (readout ? sampleReadoutWindow(readout, lane.source) : []);
      if (!points.length) continue;
      // L'échelle vient du 95ᵉ centile de la PISTE (une seule valeur) : aucune normalisation par bloc.
      const d = mirroredEnvelopePath(scaleLaneSamples(points, lane.p95));
      if (d) envelopes.push({ deck: zone.vocalDeck, d, startBar: zone.startBar, bars: zone.bars });
    }
    // ALC-429 : ATTAQUES LOCALES — repérées sur les points DÉJÀ mesurés de la zone (même fenêtre, même
    // résolution), et jamais sur une enveloppe de repli. Le trait tombe là où le chant commence.
    const transients: { key: string; deck: 'A' | 'B'; leftPct: string; widthPct: string; strength: number }[] = [];
    for (const zone of zones) {
      if (!zone.vocalDeck) continue;
      const points = measured.get(`${zone.vocalDeck}:${zone.startBar}`);
      if (!points || !points.length) continue;
      const laneMono = (zone.vocalDeck === 'A' ? deckWaveData.A : deckWaveData.B).lanes.vocals?.proxy ?? true;
      if (laneMono) continue;
      for (const tr of phraseTransients(points)) {
        const posBar = zone.startBar - 1 + tr.position * zone.bars;
        transients.push({
          key: `${zone.vocalDeck}-${zone.startBar}-${Math.round(tr.position * 100)}`,
          deck: zone.vocalDeck,
          leftPct: pct(posBar),
          // Largeur d'un trait : une fraction de mesure, jamais moins que le trait CSS (`min-width`).
          widthPct: pct(Math.max(0.05, axis / 900)),
          strength: tr.strength,
        });
      }
    }
    // ALC-426 : marqueurs d'attaque et de queue, dérivés des seuls états déjà calculés (aucun recalcul).
    const markers = zones
      .map((zone) => {
        const marks = phraseMarkers(zone);
        if (!marks.attack && !marks.tail) return null;
        return {
          key: `${zone.startBar}-${zone.vocalDeck}`,
          deck: zone.vocalDeck as 'A' | 'B',
          attackBar: marks.attack?.bar ?? zone.startBar,
          attackBars: marks.attack?.bars ?? 0,
          peak: marks.attack?.peak ?? 0,
          tailBar: marks.tail?.bar ?? null,
          tailBars: marks.tail?.bars ?? null,
        };
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);
    return { zones, sas: phraseSasBands(zones), envelopes, markers, transients };
  }

  /**
   * ALC-429 : pendant un geste, la couche rend sa DERNIÈRE image (aucune agrégation de bins) ; le
   * dérivé recalcule dès que le geste se relâche, parce que `gestureFreeze` fait partie de ses entrées.
   */
  const phraseLayer = $derived.by((): PhraseLayerView => {
    if (gestureFreeze && frozenPhraseLayer) return frozenPhraseLayer;
    const built = computePhraseLayer();
    frozenPhraseLayer = built;
    return built;
  });

  /**
   * ALC-371 : chemin SVG de la silhouette D'UN BLOC. La fenêtre temporelle vient de la loi pure
   * `blockSourceWindow` (M1 de la partition = ancre de la platine, chaque mesure = `barSec` au BPM
   * effectif — pitch compris), et l'échantillonnage de `sampleEnvelopeWindow`. Aucune boucle rAF :
   * le dessin suit l'état, pas le temps.
   */
  function segWave(seg: { deck: 'A' | 'B'; stem: string; bar: number; bars: number }): { d: string; proxy: boolean } {
    const data = seg.deck === 'A' ? deckWaveData.A : deckWaveData.B;
    const lane = data.lanes[seg.stem];
    // ALC-374 : une enveloppe de repli (mode mono) ne se dessine QUE sur la piste VOIX — ailleurs
    // elle serait un proxy trompeur, exactement ce qui faisait apparaître la voix sur INSTRU.
    if (!lane || (lane.proxy && seg.stem !== 'vocals')) return { d: '', proxy: false };
    const env = lane.source;
    if (!env || !env.length || !data.duration || !axis) return { d: '', proxy: false };
    // ALC-372 : SOURCE DE VÉRITÉ UNIQUE — l'origine et la durée de mesure viennent du MÊME relevé que
    // celui qui convertit la position réelle du lecteur en mesure (`rollClockFor`), donc du lancement
    // réel de la platine. Plus d'ancre recomposée à la main côté vue : la courbe ne peut plus mentir
    // sur l'endroit du fichier que le rouleau affiche.
    // ALC-373 : UNE seule loi — `sampleBlockWaveform` applique la formule du ticket
    // (`barAtX → barToSourceSeconds → binIndex`) avec le tempo maître ET le ratio de lecture réels.
    // ALC-391 : la courbe se dessine sur une mesure de FICHIER. La platine A est indexée sur le score
    // (`barA(s) = s`), la platine B est décalée de `sourceStartBar` (`barB(s) = sourceStartBar + s − 1`).
    // ALC-428 : le relevé EST la loi — ancre, ratio, décalage de source et résolution sortent de
    // `scoreWaveReadout`, exactement comme pour la couche Phrase & Souffle.
    const readout = scoreWaveReadout({
      deck: seg.deck,
      scoreBar: seg.bar,
      bars: seg.bars,
      sourceStartBar: score?.deckB?.sourceStartBar ?? 1,
      clock: mixerStore.rollClockFor(seg.deck),
      nativeDurationSeconds: data.duration,
      widthPx: (seg.bars / axis) * paperW,
      envelopeLength: env.length,
      lite: perfLite,
    });
    if (!readout) return { d: '', proxy: false };
    // ALC-429 : une travée redessinée pendant un défilement relit sa fenêtre au lieu de la ré-agréger.
    const cacheKey = waveWindowKey({
      scoreId,
      deck: seg.deck,
      lane: lane.proxy ? 'mono' : seg.stem,
      startBar: readout.startBar,
      endBar: readout.endBar,
      sampleCount: readout.sampleCount,
      envelopeLength: env.length,
    });
    const points = waveCache.get(cacheKey) ?? waveCache.set(cacheKey, sampleReadoutWindow(readout, env));
    // ALC-374 : 95ᵉ centile de la PISTE (une seule valeur, déjà calculée par `deckWaveData`) puis
    // compression sqrt et plafond 0,70 — un `<path>` unique de barres verticales.
    // ALC-392 : sur une enveloppe de REPLI (pics grossiers d'une platine non séparée), les valeurs
    // saturent près du maximum et la courbe devient une bande. On ne renormalise PAS par bloc : une
    // échelle par bloc ferait sauter la courbe d'un bloc à l'autre, ce qu'ALC-373 interdit. On applique
    // une GAMMA unique à la piste (même loi pour tous ses blocs) : la dynamique revient, l'échelle reste
    // continue. `sqrt` de `scaleLaneSamples` aplatit ; le gamma 1,6 la compense.
    const shaped = lane.proxy ? points.map((v) => Math.pow(Math.max(0, Math.min(1, v)), 1.6)) : points;
    return { d: waveformBarsPath(scaleLaneSamples(shaped, lane.p95)), proxy: lane.proxy };
  }

  function scrubRatio(e: MouseEvent | PointerEvent): number {
    const el = trackEl;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0)) return 0;
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  }
  function stopFollow() {
    if (follow) {
      follow = false;
      viewStart = viewStartOv; // recale UNE fois le départ manuel sur ce que le suivi montrait
    }
  }
  /** Clic sur la piste : la fenêtre se CENTRE sur la mesure visée, et la platine maître y va. */
  function onTrackClick(e: MouseEvent) {
    if (dragging) return;
    stopFollow();
    viewStart = rollStartFromRatio(scrubRatio(e), axis, windowBars);
    // ALC-368 : `Maj` maintenue = position exacte, sans aimantation.
    seekToBar(viewStart + Math.floor((windowBars - 1) / 2), e.shiftKey);
  }
  function onThumbDown(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    stopFollow();
    dragging = true;
    grabOffset = scrubRatio(e) * axis - (viewStart - 1);
    el.setPointerCapture?.(e.pointerId);
  }
  function onThumbMove(e: PointerEvent) {
    if (!dragging) return;
    stopFollow();
    viewStart = rollStartFromRatio(scrubRatio(e), axis, windowBars, grabOffset);
  }
  function onThumbUp(e: PointerEvent) {
    dragging = false;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  }
  /** Molette (ou molette horizontale sur le corps) : déplace la fenêtre d'un quart de page. */
  function scrubByWheel(e: WheelEvent) {
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!d) return;
    stopFollow();
    const step = Math.max(1, Math.round(windowBars / 4));
    markWaveGesture();
    viewStart = rollWheelStart(viewStart, d > 0 ? 1 : -1, axis, windowBars, step);
  }
  function onTrackKey(e: KeyboardEvent) {
    const page = Math.max(1, windowBars - 1);
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, PageUp: -page, PageDown: page, Home: -axis, End: axis };
    const d = step[e.key];
    if (d == null) return;
    e.preventDefault();
    stopFollow();
    viewStart = clampRollWindowStart(e.key === 'Home' ? 1 : e.key === 'End' ? axis - windowBars + 1 : viewStartOv + d, axis, windowBars);
  }
  function toggleFollow() {
    follow = !follow;
  }

  const pct = (bars: number) => `${(bars / axis) * 100}%`;

  /** Énergie composite d'un bloc 0..100 (max instrumental/voix) — hauteur translucide du segment. */
  // ALC-314 : plus aucune étiquette sigle (`V`, `B`, `Bs`, `I`) — réservé à la télémétrie interne.
  const stemTitle = (s: string) => STEM_TITLES[s] ?? s;

  let rollRef = $state<HTMLDivElement | null>(null);
  const hasDeck = $derived(!!deckOf(target).filePath && (deckOf(target).durationSeconds || 0) > 0);
  /**
   * ALC-361 : POSITION DE LECTURE DU ROULEAU — lue à 60 trames/s sur l'HORLOGE RÉELLE du lecteur
   * (`player.position`, l'horloge WebAudio en mode stems), convertie par la MÊME loi et la MÊME origine
   * que le compteur `M<n>` (`rollClock` du store : `bar = 1 + (position − downbeat)/durée de mesure`).
   * Pendant l'exécution d'une partition, la valeur du store (`arrangementPlayheadBar`, posée par sa
   * propre boucle rAF) fait foi : le défilement et le compteur sont alors rigoureusement identiques.
   * Sans partition, la grille de la platine cible sert d'origine (`1 + position/(4 × temps)`).
   */
  let livePos = $state<number | null>(null);
  /** ALC-366 §2 : poignée de la boucle de rendu DIRECTE (hors réactivité Svelte). */
  let directRaf = 0;
  let directActive = $state(false);
  /** ALC-366 §4 : télémétrie DEV — CV de vitesse et saut max du ruban, à retirer après validation. */
  const ROLL_TELEMETRY_DEV = (import.meta as any)?.env?.DEV === true;
  $effect(() => {
    const clock = mixerStore.rollClock;
    const id = clock?.deck ?? target;
    const d = deckOf(id);
    // L'horloge propre du rouleau ne sert QUE si aucune partition ne tourne : pendant l'exécution,
    // c'est la boucle du store qui fait foi (même valeur que le compteur `M<n>`, à la trame près).
    const needsOwnClock = d.transport === 'playing' && !mixerStore.isArrangementRunning;
    if (!needsOwnClock) {
      livePos = null;
      return;
    }
    let raf = 0;
    const pump = () => {
      const p = mixerStore.getPlayer(id)?.position;
      livePos = p != null && Number.isFinite(p) ? p : null;
      raf = requestAnimationFrame(pump);
    };
    raf = requestAnimationFrame(pump);
    return () => cancelAnimationFrame(raf);
  });

  /**
   * ALC-366 §2 : BOUCLE DE RENDU DIRECTE du ruban. En SUIVI pendant une partition, le défilement
   * n'est plus produit par la réactivité Svelte (`arrangementTick` / `$derived`) : une boucle rAF
   * dédiée lit la position CONTINUE sur l'horloge audio (`Player.position`, qui vaut
   * `AudioContext.currentTime − départ des stems`) et écrit `--roll-shift-direct` en pixels NON
   * arrondis — une écriture de style par trame, composée en GPU (`translate3d` + `will-change`
   * déjà posés sur les quatre papiers), sans reprise de mise en page.
   *
   * Le store garde les états DISCRETS : numéro de mesure, section active, seek manuel, zoom, suivi.
   */
  $effect(() => {
    const el = rollRef;
    const active = !!el && scrollable && follow && mixerStore.isArrangementRunning;
    if (!active) {
      if (directRaf) cancelAnimationFrame(directRaf);
      directRaf = 0;
      directActive = false;
      el?.style.removeProperty('--roll-shift-direct');
      return;
    }
    directActive = true;
    const clock = mixerStore.rollClock;
    const deckId = clock?.deck ?? target;
    let tel: { tMs: number; shiftPx: number }[] = [];
    // ALC-368 : perforations de la scène, relues de temps à autre (la partition peut se charger après
    // l'armement de la boucle) — jamais à chaque trame.
    let perfEls: HTMLElement[] = [];
    let perfScan = 0;
    // ALC-425 : points de contrôle déjà tracés (jamais deux fois, jamais par trame).
    let tracedPoints = new Set<string>();
    const paint = () => {
      const pos = mixerStore.getPlayer(deckId)?.position;
      if (el && pos != null && Number.isFinite(pos)) {
        // ALC-425 : secondes de FICHIER de CETTE platine — `barSeconds` (l'axe, calé sur A) ne vaut que
        // pour A ; l'employer pour B faisait courir sa courbe et sa lame au rythme du fichier de A.
        const bar = clock
          ? scorePositionBar(pos, clock.downbeatSeconds, clock.deckBarSeconds)
          : 1 + pos / (4 * (beatOf(deckId) || SAFEBEAT));
        // §1 : à t = 0 la mesure M1 tombe sous la barre fixe ; le ruban défile dès la première trame.
        const start = Math.max(1, bar) - windowBars * ORGUE_READ_LINE_RATIO;
        // ALC-425 — TRACE DE CALAGE : entrée, milieu et sortie de la zone chantée sous la lame. Le temps
        // ATTENDU vient de la loi partagée (`barToSourceSeconds` sur la mesure du repère), le temps RÉEL
        // du média ; l'écart en ms dit si la voix et sa courbe regardent le même instant. Silencieuse en
        // production (drapeau de télémétrie), jamais émise deux fois pour le même point.
        if (ROLL_TELEMETRY_DEV && clock && Number.isFinite(pos)) {
          const zone = phraseZoneAt(phraseLayer.zones, bar);
          const probe = zone && zone.vocalDeck === deckId
            ? phraseProbeBars(zone).find((p) => p.bar === Math.round(bar))
            : undefined;
          const key = probe && zone ? `${zone.startBar}:${probe.cause}` : null;
          if (probe && zone && key && !tracedPoints.has(key)) {
            tracedPoints.add(key);
            const expectedSec = mixerStore.arrangementSourceSecAtBar(deckId, probe.bar);
            if (expectedSec != null) {
              const line = clockTraceLine({
                bar: probe.bar,
                deck: deckId,
                expectedSec,
                actualSec: pos,
                cause: probe.cause,
              });
              if (Math.abs(clockDeltaMs(expectedSec, pos)) > CLOCK_TRACE_WARN_MS) console.warn(line);
              else console.log(line);
            }
          }
        }
        const px = orguePaperTransform(start, pxPerBar);
        el.style.setProperty('--roll-shift-direct', `${px}px`);
        // ALC-368 : `--p` de CHAQUE perforation — la part déjà passée sous la lame dorée, exactement
        // comme la maquette (`.blk`). Seules les valeurs qui CHANGENT sont écrites : quelques écritures
        // par trame au lieu d'une par perforation, donc le défilement ne paie rien.
        if (perfEls.length === 0 || ++perfScan % 30 === 0) {
          perfEls = Array.from(el.querySelectorAll<HTMLElement>('.vz-perf'));
        }
        for (const perf of perfEls) {
          const s = Number(perf.dataset.s);
          const e = Number(perf.dataset.e);
          if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
          const next = Math.max(0, Math.min(100, ((bar - s) / (e - s)) * 100)).toFixed(1);
          if (perf.dataset.p !== next) {
            perf.style.setProperty('--p', `${next}%`);
            perf.dataset.p = next;
          }
        }
        if (ROLL_TELEMETRY_DEV) {
          tel.push({ tMs: performance.now(), shiftPx: px });
          const span = tel[tel.length - 1].tMs - tel[0].tMs;
          if (span >= 5000) {
            console.info('[ROLL-FLUIDITE]', JSON.stringify(rollFluidityReport(tel)));
            tel = [];
          }
        }
      }
      directRaf = requestAnimationFrame(paint);
    };
    directRaf = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(directRaf);
      directRaf = 0;
      directActive = false;
      el.style.removeProperty('--roll-shift-direct');
    };
  });
  onDestroy(() => {
    if (directRaf) cancelAnimationFrame(directRaf);
    directRaf = 0;
  });

  const paperBar = $derived.by(() => {
    const arr = mixerStore.arrangementPlayheadBar;
    // Pendant l'exécution d'une partition : position du store (identique au compteur affiché).
    if (mixerStore.isArrangementRunning && arr != null && Number.isFinite(arr)) return Math.max(1, arr);
    const clock = mixerStore.rollClock;
    const id = clock?.deck ?? target;
    const d = deckOf(id);
    const pos = livePos ?? (Number.isFinite(d.elapsedSeconds) ? d.elapsedSeconds : 0);
    if (clock) return Math.max(1, scorePositionBar(pos, clock.downbeatSeconds, clock.deckBarSeconds));
    const beat = beatOf(id);
    return Math.max(1, 1 + (Number.isFinite(pos) ? pos : 0) / (4 * (beat > 0 ? beat : SAFEBEAT)));
  });

  /**
   * Bord gauche du papier : en SUIVI, la barre de lecture est posée sur la position (défilement
   * CONTINU, jamais par saut de page) ; sinon c'est la position posée à la main sur la mini-carte.
   */
  /* ALC-368-11 : mode de suivi, déclaré AVANT la dérivée qui le lit (une dérivée ne peut pas
     référencer un `$state` déclaré plus bas). */
  let followMode = $state<FollowMode>('continu');
  const viewStartContinu = $derived(
    orgueViewStart(paperBar, axis, windowBars, { follow, manualStart: viewStart })
  );
  /* ALC-368-11 : mode PAR PAGE — la fenêtre n'avance que par PAGES ENTIÈRES (jamais au pixel).
     Le suivi CONTINU garde le défilement fluide déjà mesuré ; la bascule ne touche pas la tête. */
  const viewStartEff = $derived(
    followMode === 'page' && scrollable
      ? Math.floor(viewStartContinu / Math.max(1, windowBars)) * Math.max(1, windowBars)
      : viewStartContinu
  );
  // ALC-366 : plus de réécriture de `viewStart` à chaque trame. En SUIVI c'est `viewStartEff` qui
  // fait foi (le ruban passe sous la barre de lecture) ; `viewStart` ne sert qu'au geste MANUEL et se
  // recale UNE fois, au moment où le suivi s'arrête. Réécrire `viewStart` par trame invalidait
  // `viewStartEff` (qui en dépend) : une seconde passe réactive par trame, donc un déroulement livré
  // à ~39 écritures/s au lieu de 60 (mesuré à 1772×1372, axe M104).
  /** Décalage du papier (px) — LA seule écriture animée de la vue, en `transform` (GPU). */
  const paperShift = $derived(scrollable ? orguePaperTransform(viewStartEff, pxPerBar) : 0);
  // ALC-366 §2 : pendant le pilotage DIRECT, la liaison réactive est GELÉE — Svelte n'écrit plus
  // `--roll-shift` à chaque trame ; c'est `--roll-shift-direct` (posé par la boucle) qui commande.
  const shiftBinding = $derived(directActive ? 0 : paperShift);
  /**
   * Barre de lecture : FIXE à 35 % de la fenêtre quand le rouleau défile ; en ajustement global (tout
   * est visible, rien ne défile), elle voyage sur l'axe comme une tête de lecture classique.
   */
  // ALC-352 : en défilement, la tête part du BORD (M1 aligné) et gagne sa position de repos ;
  // en ajustement global, tout est visible : elle voyage sur l'axe, comme avant.
  // ALC-366 §1 : en SUIVI le papier est calé sur la tête, donc la tête est TOUJOURS sous la barre de
  // lecture fixe — plus de « tête voyageante » : à M1 elle y est déjà, et le ruban part aussitôt.
  const readLinePos = $derived(
    scrollable
      ? follow
        ? orgueReadLinePx(axisW)
        : orgueReadLineAt(paperBar, pxPerBar, axisW)
      : measureToPixels(paperBar, axis, axisW)
  );
  /** ALC-361 : la mini-carte lit un bord gauche BORNÉ (le papier, lui, garde sa position exacte). */
  const viewStartOv = $derived(orgueOverviewViewStart(viewStartEff, axis, windowBars));
  const thumb = $derived(rollThumbGeometry(viewStartOv, axis, windowBars));
  const windowText = $derived(
    UI_LABELS.rollWindow(Math.round(viewStartOv), Math.round(Math.min(axis, viewStartOv + windowBars - 1)))
  );
  /**
   * ALC-360 : POSITION DE LA TÊTE DE LECTURE. Avec une partition, c'est la position FRACTIONNAIRE
   * posée par la boucle rAF du moteur (`arrangementPlayheadBar`, même origine que le compteur) ; sans
   * partition, la mesure de la platine cible — et s'il n'y a NI partition NI platine chargée, aucune
   * tête n'est dessinée (une tête posée à M1 sans lecture serait un mensonge).
   */
  /** Les huit pistes du modèle d'affichage (adaptateur) — même source que le carton rendu. */
  const lanes = $derived(orgueLanes(score, totalBars));
  /** ALC-361 : notes SOUS la barre de lecture — l'ensemble EXACT des travées en cours de lecture. */
  const litKeys = $derived(orgueLitEventKeys(lanes, paperBar));

  /**
   * ALC-360 : ÉVÉNEMENT SÉLECTIONNÉ (clic sur une piste du carton). La sélection est retenue par
   * (platine, registre, mesure) — pas par référence à un segment — donc elle survit à un recalcul du
   * carton (import, régénération, changement de zoom) et se retrouve sur la bonne travée.
   */
  let selected = $state<{ deck: string; stem: string; bar: number } | null>(null);
  const selectedEvent = $derived(
    selected ? orgueEventAtBar(lanes, selected.deck as 'A' | 'B', selected.stem, selected.bar) : null
  );
  const selectedDetail = $derived(selectedEvent ? orgueEventDetail(selectedEvent, { deckFile: deckOf(selectedEvent.deck).filePath ?? null }) : null);
  /** Une travée est-elle celle de l'événement sélectionné ? (contour ambré du carton) */
  function isSelected(deck: string, stem: string, bar: number, endBar: number): boolean {
    if (!selected) return false;
    return selected.deck === deck && selected.stem === stem && selected.bar >= bar && selected.bar <= endBar;
  }
  function clearSelection() {
    if (selected) selected = null;
  }

  const playheadBar = $derived(mixerStore.arrangementPlayheadBar ?? playMeasure);
  const playheadX = $derived(
    hasDeck ? playheadPixels(playheadBar, axis, axisW) : null
  );

  /**
   * ALC-347 (suite) : largeur RÉELLE du corps du Rouleau — sert à décider si `M{bar}` tient dans un
   * bloc (le repère était COUPÉ par `overflow:hidden` sur les blocs de 1–2 mesures, affichant un
   * numéro amputé « M11 » → « M1 »). `rollWPrev` reste NON réactif pour que l'effet ne dépende pas de
   * l'état qu'il écrit (pas de boucle).
   */
  let rollBodyW = $state(0);
  let rollWPrev = 0;
  $effect(() => {
    const el = rollRef;
    if (!el) return;
    const run = () => {
      const w = el.getBoundingClientRect().width;
      if (Number.isFinite(w) && w > 0 && Math.abs(w - rollWPrev) > 0.5) {
        rollWPrev = w;
        rollBodyW = w;
      }
      const el2 = axisRef;
      if (el2) {
        const w2 = el2.getBoundingClientRect().width;
        if (Number.isFinite(w2) && w2 > 0 && Math.abs(w2 - axisW) > 0.5) axisW = w2;
      }
    };
    const ro = new ResizeObserver(run);
    ro.observe(el);
    run();
    return () => ro.disconnect();
  });

  /**
   * ALC-353 : GOUTTIÈRE GARANTIE entre deux repères voisins. La largeur utile d'un bloc est
   * diminuée de cette réserve avant le calcul d'insertion, si bien que deux `M{n}` consécutifs ne
   * peuvent jamais se toucher — au pire le repère se replie (chiffres seuls, puis masqué), il ne
   * déborde jamais sur le bloc voisin.
   */
  const ROLL_LABEL_GAP_PX = 12;

  /**
   * ALC-347 (suite) : repère de mesure d'un bloc, calculé sur sa largeur RÉELLE à l'écran — `M{bar}`
   * entier quand il tient, chiffres seuls (police légèrement réduite) quand seul le « M » déborde,
   * masqué quand même les chiffres ne tiennent pas (bloc ≈ 1 mesure). Jamais un numéro amputé :
   * l'infobulle garde le libellé et les bornes.
   */
  function chapterBarLabelFor(c: RollChapter): ChapterBarLabel {
    if (!(paperW > 0) || !(axis > 0)) return { mode: 'full', text: `M${c.bar}`, fontPx: 10 };
    // ALC-361 : la travée est mesurée dans le PAPIER (sa largeur réelle à l'écran), pas dans la fenêtre.
    const blockPx = ((c.endBar - c.bar + 1) / axis) * paperW;
    return chapterBarLabel(blockPx - ROLL_LABEL_GAP_PX, c.bar);
  }

  /** Déplacement propre vers une mesure de la platine maître (mêmes appels que « Retour Calage »). */
  /**
   * ALC-368 : déplacement vers une mesure. `free` (Maj maintenue) court-circuite l'AIMANTATION — par
   * défaut la position se cale sur la grille du zoom courant (`snapBar`), comme dans la maquette.
   */
  /* ALC-378 — INFOBULLE DE SURVOL : elle SUIT le curseur et dit la mesure ET son temps.
     La mesure est lue par la MÊME loi que le clic (`orgueBarAtViewportX`) : aucun décalage possible
     entre ce que l'infobulle annonce et ce que le clic produira. */
  let hoverBar = $state<number | null>(null);
  let hoverX = $state(0);
  function onAxisMove(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    const bar = orgueBarAtViewportX(xViewport(e), viewStartEff, pxPerBar, axis);
    if (bar === null) {
      hoverBar = null;
      return;
    }
    hoverBar = Math.max(1, Math.min(axis, Math.round(bar)));
    // l'infobulle ne sort jamais de l'axe : elle se recale de 10 px sur les bords
    hoverX = Math.max(10, Math.min(el.clientWidth - 10, e.clientX - el.getBoundingClientRect().left));
  }
  const hoverClockText = $derived(
    hoverBar === null
      ? ''
      : phraseTooltip({
          bar: hoverBar,
          secondsPerBar: mixerStore.rollClock?.barSeconds ?? 2.5,
          zone: phraseZoneAt(phraseLayer.zones, hoverBar),
        })
  );

  /* ══ ALC-368-11 — ÉDITION DIRECTE DU ROULEAU ═══════════════════════════════════════════════════
     Quatre gestes, tous rendus par les lois pures de `rollEditing` et appliqués par la MÊME porte que
     l'éditeur JSON (`importArrangementScoreText`) : validation, câblage moteur et journal identiques.
     Aucun geste n'écrit dans la partition en direct : on calcule une timeline, on la fait APPLIQUER. */
  let loop = $state<LoopRange | null>(null);
  let loopAnchor = $state<number | null>(null);
  let loopEdge = $state<'start' | 'end' | null>(null);
  let editDrag = $state<{ bar: number; edge: 'start' | 'end'; previewBar: number } | null>(null);
  let editNotice = $state<string | null>(null);
  const axisEnd = $derived(Math.max(1, axis));

  /** Mesure sous le curseur, bornée à l'axe — même loi que le clic et l'infobulle. */
  function barUnderPointer(e: PointerEvent): number | null {
    const bar = orgueBarAtViewportX(xViewport(e), viewStartEff, pxPerBar, axis);
    return bar === null ? null : Math.max(1, Math.min(axis, Math.round(bar)));
  }

  /** Porte unique d'application : la partition éditée repart par `importArrangementScoreText`. */
  function applyTimeline(next: unknown) {
    const s = mixerStore.activeArrangementScore;
    if (!s || !next) {
      editNotice = 'Édition refusée : aucune partition active';
      return;
    }
    const res = mixerStore.importArrangementScoreText(JSON.stringify({ ...s, timeline: next }));
    editNotice = res.ok ? null : res.error;
  }

  /** Poignées de 8 px : étirer/rogner une travée (début = son repère, fin = la frontière suivante). */
  function startEditEdge(bar: number, edge: 'start' | 'end', e: PointerEvent) {
    if (!mixerStore.activeArrangementScore) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    editDrag = { bar, edge, previewBar: bar };
  }
  function moveEditEdge(e: PointerEvent) {
    if (!editDrag) return;
    const b = barUnderPointer(e);
    if (b !== null) editDrag = { ...editDrag, previewBar: b };
  }
  function endEditEdge() {
    const d = editDrag;
    editDrag = null;
    const t = mixerStore.activeArrangementScore?.timeline;
    if (!d || !t) return;
    const i = t.findIndex((c) => c.bar === d.bar);
    if (i < 0) return;
    const next =
      d.edge === 'start'
        ? resizeStart(t, i, d.previewBar, axisEnd)
        : resizeEnd(t, i, d.previewBar, axisEnd);
    if (!next) {
      editNotice =
        d.edge === 'start'
          ? `Bloc M${d.bar} : début inamovible (M1 est l'ancre du cylindre)`
          : `Bloc M${d.bar} : dernier bloc, sa fin est ouverte`;
      return;
    }
    applyTimeline(next);
  }

  /** Création sur une zone VIDE (double-clic) : un repère d'une mesure, hérité du bloc survolé. */
  function addCueOnEmpty(e: MouseEvent) {
    const t = mixerStore.activeArrangementScore?.timeline;
    if (!t) return;
    const b = barUnderPointer(e as unknown as PointerEvent);
    if (b === null || !isEmptyBar(t, b)) return; // un repère est déjà là : le clic navigue
    const cur = t[Math.max(0, cueIndexAt(t, b))];
    if (!cur) return;
    const next = addCueAt(t, b, { deckA: cur.deckA, deckB: cur.deckB }, axisEnd);
    if (next) applyTimeline(next);
  }

  /** Suppression (clic droit sur un bloc, ou touche Suppr sur le bloc actif). */
  function removeCueOnBar(bar: number) {
    const t = mixerStore.activeArrangementScore?.timeline;
    if (!t) return;
    const next = removeCueAt(t, bar, axisEnd);
    if (!next) {
      editNotice = `Bloc M${bar} : M1 est l'ancre, il ne se supprime pas`;
      return;
    }
    applyTimeline(next);
  }

  /* — BOUCLE : tracée sur la règle, deux poignées de laiton, relance automatique en fin de tour — */
  function startLoopDraw(e: PointerEvent) {
    const b = barUnderPointer(e);
    if (b === null) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    loopAnchor = b;
    loop = loopFromDrag(b, b, axisEnd);
  }
  function moveLoopDraw(e: PointerEvent) {
    if (loopAnchor === null) return;
    const b = barUnderPointer(e);
    if (b !== null) loop = loopFromDrag(loopAnchor, b, axisEnd);
  }
  function endLoopDraw() {
    loopAnchor = null;
  }
  function startLoopEdge(edge: 'start' | 'end', e: PointerEvent) {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    loopEdge = edge;
  }
  function moveLoopEdge(e: PointerEvent) {
    if (!loopEdge || !loop) return;
    const b = barUnderPointer(e);
    if (b === null) return;
    loop = loopEdge === 'start' ? clampLoop({ start: b, end: loop.end }, axisEnd) : clampLoop({ start: loop.start, end: b }, axisEnd);
  }
  function endLoopEdge() {
    loopEdge = null;
  }
  function clearLoop() {
    loop = null;
    loopAnchor = null;
    loopEdge = null;
  }
  /** La boucle RAMÈNE la tête au début dès qu'elle a dépassé la dernière mesure. */
  $effect(() => {
    const l = loop;
    if (!l || !mixerStore.isArrangementRunning) return;
    if (shouldLoopSeek(l, playMeasure)) seekToBar(l.start);
  });

  function toggleFollowMode() {
    followMode = followModeNext(followMode);
  }

  function seekToBar(bar: number, free = false) {
    bar = snapBar(bar, windowBars, free);
    const id = target;
    const d = deckOf(id);
    if (!d.filePath || !((d.durationSeconds || 0) > 0)) return;
    const bs = beatOf(id);
    const measureSec = 4 * bs;
    const t = Math.max(0, Math.min(d.durationSeconds, (d.firstDownbeatSeconds ?? 0) + (Math.max(1, bar) - 1) * measureSec));
    const next = mixerStore.seek(id, t - (d.elapsedSeconds || 0));
    mixerStore.getPlayer(id)?.seek(next);
  }

  /** Clic n'importe où sur le rouleau → mesure correspondante de la platine maître. */
  /** Abscisse du pointeur depuis le bord gauche de la FENÊTRE d'axe (px). */
  function xViewport(e: MouseEvent | WheelEvent): number {
    const el = axisRef;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(Math.max(0, r.width), e.clientX - r.left));
  }

  function onClickRoll(e: MouseEvent) {
    // ALC-360 (correctif) : la fraction se mesure sur l'AXE TEMPOREL réel des picots
    // (`.vz-reg-axis`, qui commence APRÈS la colonne d'en-tête de 40 px), pas sur le corps du Rouleau
    // ni sur le conteneur d'axe qui incluent tous deux cette colonne — sinon le clic tombait 4 à 5
    // mesures trop loin de l'endroit visé.
    const inner = rollRef?.querySelector('.vz-reg-axis') as HTMLElement | null;
    const el = inner ?? rollRef;
    if (!el || !hasDeck) return;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    // ALC-349 : la mesure visée se calcule sur l'échelle RÉELLEMENT AFFICHÉE (`axis`). La carte était
    // bâtie sur `totalBars` : avec une partition de 56 mesures affichée sur un morceau de 248, un clic
    // au bord droit envoyait à M249, hors de la partition visible — la tête disparaissait de l'échelle.
    // ALC-361 : la mesure visée est celle DU PAPIER sous l'abscisse cliquée (inverse exact du
    // défilement) : avec un rouleau qui défile, `frac × axis` désignerait une mesure qui n'est plus là.
    const m = Math.round(orgueBarAtViewportX(xViewport(e), viewStartEff, pxPerBar, axis) ?? 1);
    // ALC-360 : le clic posé SUR une piste retient la travée visée (inspection persistante au bandeau) ;
    // un clic sur le fond la relâche. Le déplacement de la tête, lui, est inchangé.
    const laneEl = (e.target as HTMLElement | null)?.closest?.('.vz-reg-lane') as HTMLElement | null;
    if (laneEl?.dataset?.deck && laneEl?.dataset?.stem) {
      selected = { deck: laneEl.dataset.deck, stem: laneEl.dataset.stem, bar: m };
    } else {
      clearSelection();
    }
    seekToBar(m);
  }

  /**
   * ALC-364 : liste des raccourcis RÉELS de cette vue — descriptive, jamais illustrative : chaque ligne
   * correspond à un cas du gestionnaire `onKeyRoll` / `onTrackKey` ci-dessous.
   */
  const ROLL_SHORTCUTS: readonly { keys: string; doit: string }[] = [
    { keys: 'Espace', doit: 'Écouter / Pause' },
    { keys: 'Home', doit: 'Arrêt et retour à M1' },
    { keys: '← →', doit: 'Mesure précédente / suivante' },
    { keys: 'Entrée', doit: 'Aller à la mesure pointée' },
    { keys: 'Tab', doit: 'Circuler entre les travées' },
    { keys: 'Échap', doit: 'Relâcher la travée retenue' },
    { keys: 'F', doit: 'Suivi auto (la vue suit la lecture)' },
    { keys: '+ −', doit: 'Zoom 16 / 8 / 4 mesures et global' },
    { keys: 'Début / Fin', doit: 'Aller au début / à la fin de la partition' },
  ];
  let helpOpen = $state(false);
  /**
   * ALC-364 (correctif de vérification) : la liste d'aide est un SOUS-PANNEAU ancré sur le « ? » du
   * bandeau. En `position: absolute` elle prenait pour bloc englobant la colonne de vue
   * (`absolute inset-0 … overflow-hidden`) et tombait SOUS le bas de cette colonne : `top: calc(100%+4px)`
   * la posait à y≈757 pour un bas de conteneur à 753, donc rognée EN ENTIER, jamais peinte, alors que
   * le DOM portait bien les neuf lignes. On l'ancre donc en `position: fixed` sur le rectangle RÉEL du
   * bouton (mesuré), seule façon d'échapper au `overflow: hidden` du Rouleau et de rester dans la vue.
   */
  let helpBtn = $state<HTMLElement | null>(null);
  // ALC-352 : `max` borne la hauteur de la liste à la place RÉELLE sous le bouton — une liste de neuf
  // raccourcis ne peut plus ni sortir par le bas de la vue ni remonter sur la barre de commandes.
  let helpPos = $state<{ top: number; right: number; max: number } | null>(null);
  function computeHelpPos() {
    if (!helpBtn) return;
    const r = helpBtn.getBoundingClientRect();
    const top = Math.round(r.bottom + 4);
    helpPos = {
      top,
      right: Math.round(window.innerWidth - r.right),
      max: Math.max(96, Math.round(window.innerHeight - top - 8)),
    };
  }
  function toggleHelp() {
    helpOpen = !helpOpen;
    if (helpOpen) computeHelpPos();
  }
  $effect(() => {
    if (!helpOpen) return;
    const onResize = () => computeHelpPos();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  /**
   * ALC-360 §5 : RACCOURCIS CLAVIER — LOCAUX à la vue (le corps du Rouleau doit avoir le focus, aucun
   * écouteur global n'est posé) : ← / → = ±1 mesure, Entrée = calage sur la mesure courante,
   * Espace = Écouter / Pause, Origine (Home) = ARRÊT M1, F = SUIVI auto, + / − = zoom. Comme le
   * gestionnaire n'écoute que sur cet élément focalisé, il ne peut pas entrer en conflit avec les
   * raccourcis de l'application.
   */
  function onKeyRoll(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); clearSelection(); return; }
    if (!hasDeck) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); seekToBar(Math.max(1, playMeasure - 1)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seekToBar(Math.min(axis, playMeasure + 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); seekToBar(playMeasure); }
    else if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); mixerStore.toggleArrangementPlayback(); }
    else if (e.key === 'Home') { e.preventDefault(); mixerStore.stopAndRewindToM1(); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFollow(); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); stepZoom(1); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); stepZoom(-1); }
    // ALC-368-11 : suppression du bloc actif (M1 reste l'ancre, la loi refuse)
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      const c = chapters[chapterActive];
      if (c) {
        e.preventDefault();
        removeCueOnBar(c.bar);
      }
    }
  }
  /**
   * Crans de zoom de la vue, du plus large au plus serré : « global » = tout l'axe. `+` serre, `−`
   * élargit — mêmes crans que les touches de zoom, aucune valeur intermédiaire inventée.
   */
  const ZOOM_LADDER: (number | 'global')[] = ['global', 16, 8, 4];
  function stepZoom(dir: 1 | -1) {
    const cur = ZOOM_LADDER.findIndex((z) => (z === 'global' ? windowBars >= axis : zoom === z));
    const idx = cur < 0 ? 0 : cur;
    const next = ZOOM_LADDER[Math.max(0, Math.min(ZOOM_LADDER.length - 1, idx + dir))];
    zoom = next === 'global' ? axis : next;
  }
</script>

<div
  class="vz-roll flex flex-col min-h-[112px] flex-1 rounded border border-[#4f4539] bg-[#120d0a] overflow-hidden"
  data-perf={perfLite ? 'lite' : 'full'}
  data-wave-gesture={gestureFreeze ? 'frozen' : 'live'}
  style="--roll-shift:{shiftBinding}px;--roll-paper:{paperW}px"
  aria-label="Rouleau de partition — la partition défile devant la barre de lecture de l’orgue de Barbarie"
>
  <!-- ALC-359 : en-tête épurée — plus de libellé de catégorie « ROULEAU » (le carton se reconnaît à
       sa forme et à son icône) ni de préfixe « SECTION — » devant le titre de section : la phrase de
       conduite se lit « <section> → M<n> • <section suivante> ». -->
  <div class="vz-roll-head flex items-center gap-2 px-2 min-w-0">
    <span class="material-symbols-outlined vz-roll-ico" aria-hidden="true">graphic_eq</span>
    <span class="vz-roll-head-pos" data-testid="roll-playhead-readout" title={headReadout.title}>{headReadout.text}</span>
    {#if anchorBadge}
      <span class="vz-roll-anchor" data-testid="roll-anchor" title={anchorBadge.title}>{anchorBadge.text}</span>
    {/if}
    <span class="vz-roll-rule {hoverInfo ? 'off' : ''}"></span>
    {#if selectedDetail}
      <!-- ALC-360 : INSPECTION PERSISTANTE de la travée retenue (clic) — champs complets, jamais au
           détriment de ce qu'elle décrit : l'inspection vit dans le bandeau, pas sous le curseur. -->
      <EventTooltip rows={selectedDetail} selected />
      <button
        type="button"
        class="vz-roll-hover-clear"
        data-testid="roll-selection-clear"
        aria-label="Relâcher la travée retenue"
        title="Relâcher la travée retenue (Échap)"
        onclick={clearSelection}
      ><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
    {:else if hoverInfo}
      <span class="vz-roll-hover" data-testid="roll-hover-info" title={hoverInfo.title}>{hoverInfo.text}</span>
    {/if}
    {#if score}
      {#if (mixerStore.arrangementArchetype || genSource) && !hoverInfo}
        <!-- ALC-359 : la provenance de la partition vit ICI (bandeau du carton) au lieu de la barre de
             commandes : archétype, concept créatif et moteur de génération dans une seule infobulle. -->
        <span
          class="vz-roll-arche"
          data-testid="roll-provenance"
          title={[
            mixerStore.arrangementArchetype ? `Archétype de la partition — ${mixerStore.arrangementArchetype}` : null,
            mixerStore.arrangementCreativeConcept ? `Concept créatif — ${mixerStore.arrangementCreativeConcept}` : null,
            genSource ? `Générée par — ${genSource === 'openrouter' ? 'IA Chef d\'Orchestre (OpenRouter)' : 'repli déterministe hors-ligne'}` : null,
            genFallbackReason ? `Motif du repli — ${genFallbackReason}` : null,
          ].filter(Boolean).join(' • ')}
        >✦ {mixerStore.arrangementArchetype || 'PARTITION IA'}</span>
      {/if}
    {/if}
    {#if score}
      <!-- ALC-369 : la puce d'état compacte (« A socle complet · B co… ») est retirée — sa phrase
           complète vit désormais dans l'infobulle de la conduite (pas de perte d'information). -->
      <!-- ALC-352 : la partition chante-t-elle SANS respirer ? Dit une fois, sans couper quoi que ce soit. -->
      {#if breathAudit.needsBreath}
        <span
          class="vz-roll-breath"
          data-testid="roll-breath-warn"
          title={`Aucune respiration : ${breathAudit.longestRun} mesures de voix continue (M${breathAudit.runStartBar}–M${breathAudit.runEndBar}). Laisser au moins une mesure instrumentale pour que la voix respire — l’éditeur permet de la ménager.`}
        ><span class="material-symbols-outlined" aria-hidden="true">air</span>RESPIRATION</span>
      {/if}
      <!-- ALC-364 : AIDE DES RACCOURCIS — la vue en a neuf ; personne ne les devinait. Le « ? » du
           bandeau les montre, ou les cache : aucun raccourci inventé, la liste est celle du code. -->
      <button
        type="button"
        class="vz-roll-help"
        data-testid="roll-help"
        bind:this={helpBtn}
        aria-expanded={helpOpen}
        aria-controls="roll-help-list"
        aria-label="Afficher l’aide des raccourcis clavier de l’orgue"
        title="Raccourcis clavier (?)"
        onclick={toggleHelp}
      >?</button>
      {#if helpOpen}
        <dl class="vz-roll-help-list" id="roll-help-list" data-testid="roll-help-list" style={helpPos ? `top:${helpPos.top}px;right:${helpPos.right}px;max-height:${helpPos.max}px` : ''}>
          {#each ROLL_SHORTCUTS as s (s.keys)}
            <dt>{s.keys}</dt><dd>{s.doit}</dd>
          {/each}
        </dl>
      {/if}
    {/if}
    <!-- ALC-353 : LIGNE DE CONDUITE du bandeau — la section ACTIVE puis la PROCHAINE TRANSITION, en
         toutes lettres (titre entier rappelé au survol). Les libellés de section ne sont plus
         comprimés dans les colonnes étroites des cartouches : le cartouche ne porte plus que son
         repère de mesure. -->
    <!-- ALC-369 : bandeau CENTRAL simplifié — plus de titre de section amputé (« In… ») ni de
         puce d'état tronquée : seule la prochaine bascule se lit (« → M9 Couplet A »), la section
         en cours et l'état complet de la partition vivant dans l'infobulle. -->
    <span class="vz-roll-conduct" data-testid="roll-commentary" title={conductTooltip}>
      {#if nextSection}
        <span class="vz-roll-arrow" aria-hidden="true">→</span>
        <span class="vz-roll-next" data-testid="organ-section">M{nextSection.bar} {nextSection.title}</span>
      {:else if nowSection}
        <span class="vz-roll-arrow" aria-hidden="true">→</span>
        <span class="vz-roll-next">fin de partition</span>
      {:else}
        <!-- ALC-389 : le libellé de conduite peut être tronqué à 1366 px (ellipse) — l'infobulle
             porte alors le texte entier, il n'est jamais perdu. -->
        <span class="vz-roll-next" title={commentary}>{commentary}</span>
      {/if}
    </span>
    <!-- ALC-320 : STRUCTURE lisible du plan OST × vocal — Intro / Entrée Voix / Refrain-Montée /
         Respiration Instru / Final, en une ligne (masquée sous `lg` pour ne jamais serrer la
         phrase de conduite ; bornes en mesures, `tabular-nums`). -->
    {#if mixerStore.ostChapters.length}
      <span class="vz-roll-struct hidden lg:inline-flex items-center gap-1 min-w-0" data-testid="roll-structure">
        <span class="vz-roll-struct-lead">STRUCTURE</span>
        <!-- ALC-323 : le nombre de pastilles affichées est MESURÉ sur la largeur réelle du bandeau ;
             celles qui ne tiennent pas sortent du flux et alimentent le compteur `+N`, toujours
             lisible (aucun débordement du Rouleau, aucune compression de la phrase de conduite). -->
        <span class="vz-roll-struct-chips" bind:this={structChipsEl}>
          {#each stuctureChips as c, ci (c.id)}
            <span
              class="vz-roll-struct-chip{ci >= structFit ? ' off' : ''}"
              data-kind={c.kind}
              data-transition={c.transition}
              data-turn={c.turn ?? 'none'}
              title={`${c.label} • M${c.bar} → M${c.endBar} (${c.startSeconds.toFixed(1)} s → ${c.endSeconds.toFixed(1)} s)${c.instrumental ? ' • voix coupée' : ''} • ${c.transitionLabel}${c.turn ? ` • Tour de parole : ${c.turn}` : ''}`}
            >M{c.bar} {c.label}{c.turn ? ` · ${c.turn}` : ''}</span>
          {/each}
        </span>
        {#if structHiddenCount > 0}
          <span class="vz-roll-struct-more" title={`${structHiddenCount} repère(s) supplémentaire(s)`}>+{structHiddenCount}</span>
        {/if}
        <!-- ALC-329 : alternance appel-réponse — lit le plan que l'audio joue (aucune divergence). -->
        {#if relayChip}
          <span class="vz-roll-relay" data-kind={relayChip.kind} data-speaker={relayChip.speaker} data-testid="roll-relay" title={relayChip.title}>
            {relayChip.text}
          </span>
        {/if}
        <!-- ALC-336 : badge compact ÉCHO VOIX A (hauteur bornée à 12 px, zéro hauteur ajoutée). -->
        {#if vocalEchoSlots.length > 0}
          <span
            class="vz-roll-echo"
            data-active={mixerStore.vocalEchoActive ? 'true' : 'false'}
            data-testid="roll-vocal-echo"
            title={vocalEchoTitle}
          >ÉCHO VOIX A · {vocalEchoSlots.length}</span>
        {/if}
        <!-- ALC-337 : badge compact de doublage alterné, borné à 12 px (zéro hauteur ajoutée). -->
        {#if vocalDoubleWindows.length > 0}
          <button
            type="button"
            class="vz-roll-double"
            data-active={vocalDoubleActive ?? 'false'}
            data-testid="roll-vocal-double"
            aria-label={vocalDoubleTitle}
            title={`${vocalDoubleTitle} • Cliquer pour changer le comportement des répétitions`}
            onclick={toggleSequenceVocalDoubleMode}
          ><span class="material-symbols-outlined" aria-hidden="true">sync_alt</span>DOUBLAGE VOIX A → B · {vocalDoubleWindows.length}</button>
        {/if}
      </span>
    {:else if vocalEchoSlots.length > 0 || vocalDoubleWindows.length > 0}
      {#if vocalEchoSlots.length > 0}
        <span class="vz-roll-echo" data-active={mixerStore.vocalEchoActive ? 'true' : 'false'} data-testid="roll-vocal-echo" title={vocalEchoTitle}>ÉCHO VOIX A · {vocalEchoSlots.length}</span>
      {/if}
      {#if vocalDoubleWindows.length > 0}
        <button type="button" class="vz-roll-double" data-active={vocalDoubleActive ?? 'false'} data-testid="roll-vocal-double" aria-label={vocalDoubleTitle} title={`${vocalDoubleTitle} • Cliquer pour changer le comportement des répétitions`} onclick={toggleSequenceVocalDoubleMode}><span class="material-symbols-outlined" aria-hidden="true">sync_alt</span>DOUBLAGE VOIX A → B · {vocalDoubleWindows.length}</button>
      {/if}
    {/if}
    <!-- ALC-365 : ÉCHELLES DE ZOOM sur la MÊME LIGNE que la tête et la section — 4 MES · 8 MES ·
         16 MES · GLOBAL ; la fenêtre visible et le pouce du ruban en découlent. -->
    <span class="vz-roll-zoom" role="group" aria-label={UI_LABELS.rollZoomGroupAria}>
      <span class="vz-roll-zoom-cap" aria-hidden="true">VUE</span>
      {#each ORGUE_ZOOM_LEVELS as z (z)}
        {@const on = z === 'global' ? windowBars >= axis : zoom === z}
        <button
          type="button"
          class="vz-roll-zoom-key {on ? 'on' : ''}"
          aria-pressed={on}
          aria-label={z === 'global' ? `Ajustement global — fenêtre de ${axis} mesures, toute la partition` : UI_LABELS.rollZoomKeyAria(z)}
          title={z === 'global'
            ? `Ajustement global — fenêtre de ${axis} mesures (toute la partition)`
            : UI_LABELS.rollZoomKeyTitle(z, axis)}
          onclick={() => { markWaveGesture(); zoom = z === 'global' ? axis : z; }}
        >{orgueZoomLabel(z)}</button>
      {/each}
    </span>
    <!-- ALC-368-11 : bascule du mode de suivi (CONTINU = défilement fluide, PAR PAGE = sauts de page).
         ALC-389 : elle ne paraît QUE si le suivi est actif — l'interrupteur SUIVI de la barre de
         l'Orgue reste la seule commande ON/OFF ; deux boutons pour un même concept, c'était un de trop. -->
    {#if follow}
    <button
      type="button"
      class="vz-roll-zoom-key vz-roll-follow-mode {followMode === 'page' ? 'on' : ''}"
      data-testid="roll-follow-mode"
      aria-pressed={followMode === 'page'}
      title={followMode === 'page'
        ? 'Suivi PAR PAGE — la fenêtre saute d’une page entière ; cliquer pour repasser en CONTINU'
        : 'Suivi CONTINU — la fenêtre défile en continu sous la barre de lecture ; cliquer pour passer PAR PAGE'}
      onclick={toggleFollowMode}
    >{followMode === 'page' ? 'PAGE' : 'CONT.'}</button>
    {/if}
    {#if loop}
      <button
        type="button"
        class="vz-roll-zoom-key on"
        data-testid="roll-loop-clear"
        title={`Boucle active M${loop.start}–M${loop.end} — cliquer pour la retirer`}
        onclick={clearLoop}
      >BOUCLE M{loop.start}–M{loop.end} ✕</button>
    {/if}
    {#if editNotice}
      <span class="vz-roll-edit-notice" data-testid="roll-edit-notice" role="status">{editNotice}</span>
    {/if}
  </div>

  <!-- ALC-303 : fine bande graduée des mesures (M1, M32, M64…) — repère temporel immédiat -->
  <!-- ALC-368-11 : la règle sert aussi à TRACER UNE BOUCLE (Maj + glisser) ; elle reste décorative
       (aria-hidden) — le tracé, lui, est annoncé par le bandeau `BOUCLE M…–M…` du pied. -->
  <div
    class="vz-roll-ruler"
    aria-hidden="true"
    onpointerdown={(e) => {
      if (e.shiftKey) startLoopDraw(e);
    }}
    onpointermove={moveLoopDraw}
    onpointerup={endLoopDraw}
  >
    <!-- ALC-361 : PAPIER DE LA RÈGLE — mêmes largeur et décalage que le papier du rouleau : les
         graduations tombent donc EXACTEMENT sur les notes qu'elles numérotent, quel que soit le cran
         de zoom et à tout instant du défilement. -->
    <div class="vz-roll-ruler-paper">
    <!-- ALC-360 §C : SUBDIVISIONS ADAPTATIVES. Les temps d'abord (seulement quand une mesure fait
         assez de pixels pour les porter), puis les mesures renforcées toutes les 4 mesures, puis les
         étiquettes — dont le pas est choisi sur la largeur réelle de l'axe, donc jamais de chevauchement. -->
    {#each beatTicks as bt (`b${bt.bar}-${bt.beat}`)}
      <span class="vz-roll-beat" style="left:{bt.x}%;"></span>
    {/each}
    {#each quadLines as bar (bar)}
      <span class="vz-roll-quad" style="left:{pct(bar - 1)};"></span>
    {/each}
    {#each graduations as bar (bar)}
      <span class="vz-roll-tick" style="left:{pct(bar - 1)};">
        <span class="vz-roll-tick-label" class:end={bar === axis} data-testid="ruler-label">{bar === 1 ? entryOffsetLabel ?? 'M1' : `M${bar}`}</span>
      </span>
    {/each}
    </div>
  </div>



  <!-- Corps : cartouches + 8 registres + barre de lecture (ALC-361) -->
  <div
    class="vz-roll-body relative flex-1 min-h-0"
    id="roll-body"
    data-testid="roll-body"
    bind:this={rollRef}
    role="slider"
    tabindex="0"
    aria-label={`Rouleau de partition — la partition défile devant la barre de lecture ; mesure courante de la platine ${target}`}
    aria-valuemin="1"
    aria-valuemax={axis}
    aria-valuenow={playMeasure}
    title={`Clic : aller à la mesure et retenir la travée${hasDeck ? ` sur la platine ${target}` : ' (charger une platine)'} — molette horizontale : faire défiler la fenêtre — ←/→ : ±1 mesure, Espace : lecture, Origine : ARRÊT M1, F : suivi, +/− : zoom — Échap : relâcher la travée du ruban`}
    onclick={onClickRoll}
    ondblclick={(e) => {
      // ALC-368-11 : double-clic sur une zone VIDE = créer un repère (le simple clic continue de naviguer)
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      if (t.closest('.vz-roll-chapter, .vz-loop-band, .vz-reg-ctl')) return;
      addCueOnEmpty(e);
    }}
    onkeydown={onKeyRoll}
    onwheel={scrubByWheel}
  >
    <!-- ALC-360 : AXE TEMPOREL UNIQUE — grille, bande de structure, rail de filtres, cadre doré et
         tête de lecture partagent ce conteneur : ils sont calés sur la MÊME origine (à droite de la
         colonne d'en-tête des registres) et la MÊME largeur, donc aucune dérive n'est possible. -->
    <!-- ALC-378 : la surface de survol est purement décorative (l'infobulle est aria-hidden) ;
         son rôle explicite évite d'annoncer une zone interactive qui n'en est pas une. -->
    <div
      class="vz-roll-axis"
      bind:this={axisRef}
      role="presentation"
      onpointermove={onAxisMove}
      onpointerleave={() => (hoverBar = null)}
    >
    {#if hoverBar !== null}
      <span class="vz-roll-tip" data-testid="organ-hover-tip" style="left:{hoverX}px;" aria-hidden="true">{hoverClockText}</span>
    {/if}
    <!-- ALC-361 : LE PAPIER DU ROULEAU — grille, bande de structure et rail de filtres sont solidaires du
         même défilement (`transform: translateX`), à l'échelle exacte `paperW = axis × pxParMesure` :
         une distance dans le papier EST une durée musicale, au pixel près. -->
    <div class="vz-roll-paper">
    <!-- ALC-424 — COUCHE « PHRASE & SOUFFLE » : au-dessus des huit registres du carton, elle donne la
         lecture narrative de la partition — zones de fonction (Socle / Voix / Respiration / Final),
         rampes de sas aux bascules de voix, et l'enveloppe VOCALE RÉELLE en miroir (émeraude = A,
         bleu = B). Un bloc annoncé chanté dont l'enveloppe ne porte rien, ou coupé par le DJ, est
         hachuré et atténué : plus de « bloc menteur ». Le carton perforé reste dessous, inchangé. -->
    <div class="phrase-breath-layer" data-testid="phrase-breath-layer" aria-hidden="true">
      {#each phraseLayer.zones as zone (zone.startBar)}
        <span
          class="phrase-zone"
          data-role={zone.role}
          data-rms-empty={zone.rmsEmpty ? 'true' : undefined}
          data-dj-muted={zone.djMuted ? 'true' : undefined}
          data-weak={zone.weak ? 'true' : undefined}
          data-shape={zone.shape ?? undefined}
          data-testid={`phrase-zone-${zone.startBar}`}
          style="left:{pct(zone.startBar - 1)};width:{pct(zone.bars)};"
        >{zone.label}</span>
      {/each}
      {#each phraseLayer.sas as band (band.bar + band.kind)}
        <span
          class="phrase-sas"
          data-kind={band.kind}
          data-testid={`phrase-sas-${band.bar}`}
          style="left:{pct(Math.max(0, band.bar - 1 - band.bars / 2))};width:{pct(band.bars)};"
        ></span>
      {/each}
      <!-- ALC-426 — repères discrets : l'ATTAQUE de phrase (tick coloré) et la QUEUE de réverbération
           (dégradé qui s'éteint). Aucun texte : le rouleau se lit, il ne se récite pas. -->
      {#each phraseLayer.markers as mark (mark.key)}
        <span
          class="phrase-attack {mark.deck === 'A' ? 'a' : 'b'}"
          data-testid={`phrase-attack-${mark.attackBar}`}
          style="left:{pct(mark.attackBar - 1)};width:{pct(mark.attackBars)};"
          title={`Attaque de phrase à M${mark.attackBar} — crête mesurée ${Math.round(mark.peak * 100)} %`}
        ></span>
        {#if mark.tailBar !== null}
          <span
            class="phrase-tail {mark.deck === 'A' ? 'a' : 'b'}"
            data-testid={`phrase-tail-${mark.tailBar}`}
            style="left:{pct(mark.tailBar - 1)};width:{pct(mark.tailBars ?? 1)};"
            title={`Queue de réverbération de M${mark.tailBar} à M${mark.tailBar + (mark.tailBars ?? 1) - 1}`}
          ></span>
        {/if}
      {/each}
      <!-- ALC-429 : ATTAQUES LOCALES — un trait franc, à l'endroit mesuré du début de chant. La rampe
           dit « la phrase commence ici », le trait dit « le chant attaque ICI », le hachurage dit la
           retombée : trois lectures, aucune courbe inventée. -->
      {#each phraseLayer.transients as tr (tr.key)}
        <span
          class="phrase-transient {tr.deck === 'A' ? 'a' : 'b'}"
          data-testid={`phrase-transient-${tr.key}`}
          data-strength={tr.strength.toFixed(2)}
          style="left:{tr.leftPct}%;width:{tr.widthPct}%;"
          title={`Attaque locale (force ${Math.round(tr.strength * 100)} % de la crête de la phrase)`}
        ></span>
      {/each}
      {#each phraseLayer.envelopes as env (env.deck + '-' + env.startBar)}
        <svg
          class="vocal-envelope-svg"
          data-deck={env.deck}
          style="left:{pct(env.startBar - 1)};width:{pct(env.bars)};"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            class={env.deck === 'A' ? 'vocal-env-a' : 'vocal-env-b'}
            data-testid={`phrase-envelope-${env.deck}-${env.startBar}`}
            d={env.d}
          />
        </svg>
      {/each}
      {#if hasDeck && playheadBar}
        <span
          class="playhead-blade"
          data-testid="phrase-playhead-blade"
          style="--playhead-x:{(playheadBar - 1) * pxPerBar}px"
        ></span>
      {/if}
    </div>
    <!-- ALC-368-11 : ZONE DE BOUCLE — bande de laiton à deux poignées redimensionnables, sur l'axe
         du papier (elle défile avec lui). Sa fin relance la tête sur sa première mesure. -->
    {#if loop}
      <div
        class="vz-loop-band {loopEdge ? 'dragging' : ''}"
        data-testid="organ-loop-band"
        style="left:{pct(loop.start - 1)};width:{pct(loop.end - loop.start + 1)};"
      >
        <span
          class="vz-loop-grip left"
          data-testid="organ-loop-grip-start"
          role="separator"
          aria-label={`Début de la boucle, mesure ${loop.start}`}
          title={`Boucle — début M${loop.start} (glisser pour déplacer)`}
          onpointerdown={(e) => startLoopEdge('start', e)}
          onpointermove={moveLoopEdge}
          onpointerup={endLoopEdge}
          onpointercancel={endLoopEdge}
        ></span>
        <span class="vz-loop-tag">BOUCLE M{loop.start}–M{loop.end}</span>
        <span
          class="vz-loop-grip right"
          data-testid="organ-loop-grip-end"
          role="separator"
          aria-label={`Fin de la boucle, mesure ${loop.end}`}
          title={`Boucle — fin M${loop.end} (glisser pour déplacer)`}
          onpointerdown={(e) => startLoopEdge('end', e)}
          onpointermove={moveLoopEdge}
          onpointerup={endLoopEdge}
          onpointercancel={endLoopEdge}
        ></span>
      </div>
    {/if}
    <!-- ALC-352 : grille graduée des mesures — elle traverse les 8 registres du carton. -->
    <div class="vz-reg-grid" aria-hidden="true">
      {#each quadLines as bar (bar)}
        <span class="vz-reg-gridline quad" data-testid="grid-quad" style="left:{pct(bar - 1)};"></span>
      {/each}
      {#each graduations as bar (bar)}
        <span class="vz-reg-gridline" style="left:{pct(bar - 1)};"></span>
      {/each}
    </div>

    {#if score && chapters.length}
      <!-- Cartouches de blocs (M1 • Intro …) : une travée par chapitre de la partition. -->
      <div class="vz-reg-cartouches" data-testid="organ-cartouches">
      {#each chapters as c, ci (c.key)}
        {@const barLabel = chapterBarLabelFor(c)}
        {@const band = sections[ci]}
        <div
          class="vz-roll-chapter {chapterActive === ci ? 'on' : ''}{c.turn === 'Voix A' ? ' turn-a' : c.turn === 'Voix B' ? ' turn-b' : ''}"
          style="left:{pct(c.bar - 1)};width:{pct(c.endBar - c.bar + 1)};"
          data-turn={c.turn ?? undefined}
          role="group"
          aria-label={`Bloc M${c.bar}–M${c.endBar}${c.label ? ` · ${c.label}` : ''}${c.turn ? ` · ${c.turn}` : ''}`}
          onmouseenter={() => setHover(chapterHover(c).text, chapterHover(c).title)}
          onmouseleave={clearHover}
          oncontextmenu={(e) => {
            e.preventDefault();
            removeCueOnBar(c.bar);
          }}
        >
          <!-- ALC-368-11 : POIGNÉES DE 8 px du bloc actif — étirer/rogner, mesure visée en clair.
               Le début d'un bloc déplace SON repère ; sa fin déplace la frontière du suivant. -->
          {#if chapterActive === ci && score}
            {#if ci > 0}
              <span
                class="vz-edit-grip left {editDrag?.edge === 'start' ? 'dragging' : ''}"
                data-testid="organ-edit-grip-start"
                role="separator"
                aria-label={`Étirer le début du bloc M${c.bar}`}
                title={`Poignée gauche — déplacer le début de M${c.bar}${editDrag?.edge === 'start' ? ` → M${editDrag.previewBar}` : ''}`}
                onpointerdown={(e) => startEditEdge(c.bar, 'start', e)}
                onpointermove={moveEditEdge}
                onpointerup={endEditEdge}
                onpointercancel={endEditEdge}
              ></span>
            {/if}
            {#if ci < chapters.length - 1}
              <span
                class="vz-edit-grip right {editDrag?.edge === 'end' ? 'dragging' : ''}"
                data-testid="organ-edit-grip-end"
                role="separator"
                aria-label={`Étirer la fin du bloc M${c.bar}`}
                title={`Poignée droite — déplacer la fin de M${c.bar}${editDrag?.edge === 'end' ? ` → M${editDrag.previewBar}` : ''}`}
                onpointerdown={(e) => startEditEdge(c.bar, 'end', e)}
                onpointermove={moveEditEdge}
                onpointerup={endEditEdge}
                onpointercancel={endEditEdge}
              ></span>
            {/if}
          {/if}

          <!-- ALC-353 : le cartouche ne porte PLUS que son repère de mesure, seul dans sa travée et
               jamais tronqué ni collé au voisin (gouttière garantie par `chapterBarLabelFor`).
               Section, stems et tour de parole vivent sur la ligne de conduite ci-dessus et dans
               l'infobulle du bloc (`chapterTitle`), plus dans les huit pistes du carton. -->
          <span class="vz-roll-chapter-label">
            <!-- ALC-360 : BANDE DE STRUCTURE — la travée porte le titre du repère quand sa largeur le
                 permet (≥ 4 mesures), sa provenance (A / B / A+B) et sa mesure de début ; bornes et
                 provenance complètes restent dans l'infobulle du bloc. -->
            {#if c.bars >= 4}
              <!-- ALC-360 §B : NOM + BORNES + PROVENANCE de la section. Les bornes sont des MESURES DE
                   DÉBUT ET DE FIN de la travée (M5 → M8), pas un second axe : elles se lisent sur la
                   même échelle que la règle. -->
              <span class="vz-roll-chapter-title" title={`${c.label ?? 'repère sans nom'} — M${c.bar} → M${c.endBar}${c.last ? ' (fin ouverte)' : ''}`}
                >{c.label ?? 'repère sans nom'}</span
              >
              <span class="vz-roll-chapter-span" aria-label={`mesures ${c.bar} à ${c.endBar}`}
                >M{c.bar}–{c.endBar}</span
              >
              <span class="vz-roll-chapter-prov" title={`Provenance : ${band?.decks ?? '—'}`}>{band?.decks ?? ''}</span>
            {/if}
            {#if c.bars < 4 && barLabel.mode !== 'hidden'}
              <span class="vz-roll-chapter-bar" style="font-size:{barLabel.fontPx}px">{barLabel.text}</span>
            {/if}
          </span>
        </div>
      {/each}
      </div>
    {/if}

    <!-- ALC-352 : les HUIT registres du carton perforé — 4 pistes Platine A (émeraude, haut),
         4 pistes Platine B (bleu électrique, bas), séparées par le filet de laiton. Un picot par
         bloc où le stem est écrit, un CREUX là où le registre est muet, une trame ambrée pour la
         respiration instrumentale (aucune voix sur les deux platines). -->
    <!-- ALC-353 : RAIL DÉDIÉ AUX FILTRES — les pastilles LPF / HPF vivent juste AU-DESSUS des pistes
         de registres, jamais à cheval sur la ligne d'un stem ni sur sa bordure. -->
    <div class="vz-reg-filters" data-testid="organ-filter-rail" aria-hidden="true">
      {#each filterChips as f (f.key)}
        <span
          class="vz-perf-filter {f.deck === 'A' ? 'a' : 'b'}"
          style="left:{pct(f.bar - 1)};width:{pct(f.bars)};"
          data-deck={f.deck}
          title={f.title}
        >{f.text}</span>
      {/each}
    </div>

    </div>

    <div
      class="vz-reg-stack {score && chapters.length ? '' : 'empty'}"
      data-testid="organ-register-stack"
      aria-label={`Carton perforé — registres ${registerLegendText()}`}
    >
      <!-- ALC-365 : raison EXPLICITE de la neutralisation des touches de registre (aria-describedby). -->
      <span id="roll-reg-reason-A" class="sr-only">Séparer les stems de la platine A pour couper, mettre en solo ou rétablir ses registres.</span>
      <span id="roll-reg-reason-B" class="sr-only">Séparer les stems de la platine B pour couper, mettre en solo ou rétablir ses registres.</span>
      {#each registerRows as row (row.key)}
        {@const laneOn = row.segments.some((seg) => seg.active)}
        {@const laneStem = stemConfig(row.stem)}
        {@const laneState = consoleState.stemState(row.deck, row.stem)}
        {@const stemsOk = consoleState.stemsAvailable(row.deck)}
        {@const cutByScore = mixerStore.arrangementCut(row.deck, row.stem)}
        <!-- ALC-368 : la maquette atténue une piste quand une AUTRE piste de la même platine est en
             solo — la hiérarchie du mixage se lit alors sans écouter. -->
        {@const laneDimmed =
          laneState !== 'solo' &&
          registerRows.some(
            (r) => r.deck === row.deck && consoleState.stemState(r.deck, r.stem) === 'solo'
          )}
        {#if row.deck === 'B' && row.stem === 'vocals'}
          <!-- Séparateur laiton : la moitié A au-dessus, la moitié B au-dessous. -->
          <div class="vz-reg-sep" data-testid="organ-register-separator" aria-hidden="true"></div>
        {/if}
        <div
          class="vz-reg-lane {row.deck === 'A' ? 'a' : 'b'}{laneOn ? ' on' : ' empty'}{laneState === 'muted' ? ' mute' : ''}{laneDimmed ? ' dim' : ''}"
          data-deck={row.deck}
          data-stem={row.stem}
          data-stem-id={laneStem.id}
          data-on={laneOn ? 'true' : 'false'}
          role="group"
          aria-label={`Registre ${row.full} — Platine ${row.deck} — ${laneOn ? 'picots posés' : 'aucun picot'}`}
          onmouseenter={() => setHover(laneHover(row).text, laneHover(row).title)}
          onmouseleave={clearHover}
        >
          <!-- ALC-365 : le libellé du registre est ÉCRIT (VOIX A · BATT A · BASSE A · INSTRU A) et
               il EST la touche du registre (audible → muet → solo) : plus de glyphe seul à déchiffrer,
               plus de seconde rangée de touches dans la barre. Nom complet, état et raison de
               désactivation restent dans l'infobulle, le nom accessible et `aria-describedby`. -->
          <!-- ALC-368 : COLONNE DU REGISTRE — double codage pour les daltoniens (pastille de couleur
               + badge de platine + icône de type) et commandes EXPLICITES : `M` (muet) et `S` (solo)
               remplacent le cycle implicite, avec le volume individuel du registre en dB. -->
          <div
            class="vz-reg-ctl {row.deck === 'A' ? 'a' : 'b'} {laneState}"
            data-testid="organ-stem-control"
            data-deck={row.deck}
            data-stem={row.stem}
            data-state={laneState}
            data-cut={cutByScore ? 'true' : 'false'}
            role="group"
            aria-label={`${laneStem.label} — Platine ${row.deck} · ${consoleState.stemControlStateLabel(laneState)}`}
          >
            <span class="vz-reg-id">
              <span class="vz-reg-dot" aria-hidden="true"></span>
              <span class="vz-reg-badge" aria-hidden="true">{row.deck}</span>
              <span class="material-symbols-outlined vz-reg-ico" aria-hidden="true">{laneStem.symbol}</span>
              <span class="vz-reg-name-txt">{row.short}</span>
              {#if cutByScore}<span
                class="material-symbols-outlined vz-reg-cut"
                data-testid="organ-stem-cut"
                aria-hidden="true"
                title={UI_LABELS.stemCutByScoreTitle(row.deck, row.short)}
              >content_cut</span>{/if}
            </span>
            <span class="vz-reg-acts">
              <button
                type="button"
                class="vz-reg-ms"
                data-testid="organ-stem-mute"
                aria-pressed={laneState === 'muted'}
                aria-disabled={!stemsOk || undefined}
                aria-describedby={!stemsOk ? `roll-reg-reason-${row.deck}` : undefined}
                aria-label={UI_LABELS.stemRowMute(`${laneStem.label} (Platine ${row.deck})`)}
                title={`${laneStem.label} — Platine ${row.deck} · M : couper ce registre${stemsOk ? '' : ' · séparer les stems de cette platine'}`}
                onclick={(e) => {
                  e.stopPropagation();
                  consoleState.setStemMute(row.deck, row.stem, laneState !== 'muted');
                }}
              >M</button>
              <button
                type="button"
                class="vz-reg-ms"
                data-testid="organ-stem-solo"
                aria-pressed={laneState === 'solo'}
                aria-disabled={!stemsOk || undefined}
                aria-describedby={!stemsOk ? `roll-reg-reason-${row.deck}` : undefined}
                aria-label={UI_LABELS.stemRowSolo(`${laneStem.label} (Platine ${row.deck})`)}
                title={`${laneStem.label} — Platine ${row.deck} · S : isoler ce registre (solo)${stemsOk ? '' : ' · séparer les stems de cette platine'}`}
                onclick={(e) => {
                  e.stopPropagation();
                  consoleState.setStemSolo(row.deck, row.stem, laneState !== 'solo');
                }}
              >S</button>
              <input
                type="range"
                class="vz-reg-gain"
                data-testid="organ-stem-gain"
                min="-24"
                max="6"
                step="1"
                value={Math.round(consoleState.stemGainDb(row.deck, row.stem))}
                aria-label={UI_LABELS.stemRowGain(`${laneStem.label} (Platine ${row.deck})`, stemGainDbText(consoleState.stemGainDb(row.deck, row.stem)))}
                title={UI_LABELS.stemRowGain(`${laneStem.label} (Platine ${row.deck})`, stemGainDbText(consoleState.stemGainDb(row.deck, row.stem)))}
                oninput={(e) => consoleState.setStemGainDb(row.deck, row.stem, Number((e.currentTarget as HTMLInputElement).value))}
                onclick={(e) => e.stopPropagation()}
                ondblclick={(e) => {
                  // ALC-389 : double-clic = retour au neutre (0 dB), comme les faders de platine.
                  e.stopPropagation();
                  consoleState.setStemGainDb(row.deck, row.stem, 0);
                }}
              />
              <span class="vz-reg-db" aria-hidden="true">{stemGainDbText(consoleState.stemGainDb(row.deck, row.stem))}</span>
            </span>
          </div>
          <!-- ALC-360/361 : AXE TEMPOREL de la piste (à droite de la colonne d'en-tête fixe) qui porte
               le PAPIER de la piste : il défile avec le reste du rouleau, par la MÊME transformation. -->
          <div class="vz-reg-axis">
          <div class="vz-reg-paper">
          <!-- ALC-389/426 : SILENCE — un bloc existe, mais ce registre n'y joue rien. La trame tramée et
               le trait pointillé le disent SANS répéter le mot sur chaque ligne : le texte ne reste que
               là où un événement musical existe (les picots et leurs libellés). -->
          {#each chapters as c (c.bar)}
            {#if ((row.deck === 'A' ? c.stemsA : c.stemsB) ?? []).length === 0}
              <span
                class="vz-perf-silence {row.deck === 'A' ? 'a' : 'b'}"
                style="left:{pct(c.bar - 1)};width:{pct(c.bars)};"
                data-testid={`register-silence-${row.deck}-${row.stem}-${c.bar}`}
                title={`M${c.bar} — ${row.full} : ce registre ne joue rien (silence écrit par la partition)`}
              ></span>
            {/if}
          {/each}
          {#each row.segments as seg (seg.key)}
            {@const wave = segWave(seg)}
            <span
              class="vz-perf {seg.deck === 'A' ? 'a' : 'b'}{seg.active ? '' : ' off'}{seg.breath ? ' breath' : ''}{isSelected(seg.deck, seg.stem, seg.bar, seg.bar + seg.bars - 1) ? ' sel' : ''}{litKeys.has(seg.key) ? ' lit' : ''}"
              style="left:{pct(seg.bar - 1)};width:{pct(seg.bars)};"
              data-selected={isSelected(seg.deck, seg.stem, seg.bar, seg.bar + seg.bars - 1) ? 'true' : 'false'}
              data-lit={litKeys.has(seg.key) ? 'true' : 'false'}
              data-active={seg.active ? 'true' : 'false'}
              data-deck={seg.deck}
              data-stem={seg.stem}
              data-turn={seg.turn ?? undefined}
              data-s={seg.bar}
              data-e={seg.bar + seg.bars}
              role="presentation"
              onmouseenter={() => setHover(segmentHover(row, seg).text, segmentHover(row, seg).title)}
              onmouseleave={clearHover}
            >{#if wave.d && seg.active && laneState !== 'muted' && !seg.breath}<svg
                class="vz-perf-wave{wave.proxy ? ' proxy' : ''}"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
                focusable="false"
              ><path
                d={wave.d}
                fill="none"
                stroke-width="1.5"
                vector-effect="non-scaling-stroke"
                shape-rendering="crispEdges"
                stroke-linecap="butt"
              /></svg>{/if}</span>
          {/each}
          </div>
          </div>
        </div>
      {/each}
    </div>

    <!-- ALC-361 : LA BARRE DE LECTURE — FIXE dans la fenêtre (35 % de l'axe), c'est le papier qui
         défile sous elle. En ajustement global (tout le morceau visible), elle redevient voyageante. -->
    <RollPlayhead x={readLinePos} lit={litKeys.size > 0} />
    </div>

    {#if !(score && chapters.length) && !isGenerating}
      <!-- ALC-365 : état vide HONNÊTE — la grille graduée des huit registres reste visible, et un
           UNIQUE cartouche dit où l'on en est. Aucune action dupliquée : GÉNÉRER PARTITION et
           ZOOM ÉDITEUR vivent une seule fois, dans la barre de l'Orgue. -->
      <div class="vz-reg-welcome" data-testid="organ-welcome">
        <div class="vz-reg-welcome-card">
          <span class="material-symbols-outlined vz-reg-welcome-ico" aria-hidden="true">library_music</span>
          <span class="vz-reg-welcome-text" data-testid="organ-welcome-text">Aucune partition chargée</span>
          <!-- ALC-352 : l'état vide dit les platines RÉELLEMENT chargées (les deux, une, aucune). -->
          <span class="vz-reg-welcome-sub">{mixerStore.deckA.filePath && mixerStore.deckB.filePath
            ? 'Platines A et B chargées — générer la partition ou coller un JSON depuis la barre de l’Orgue'
            : mixerStore.deckA.filePath || mixerStore.deckB.filePath
              ? `Platine ${mixerStore.deckA.filePath ? 'A' : 'B'} chargée — charger la seconde platine pour composer`
              : 'Charger les platines A et B : la partition s’écrit ensuite dans la barre de l’Orgue'}</span>
        </div>
      </div>
    {/if}

    <!-- ALC-336 : repères compacts des créneaux ÉCHO VOIX A sur la piste A (absolus, zéro hauteur). -->
    {#each vocalEchoSlots as slot, si (`echo-${si}-${slot.startBar}`)}
      <div
        class="vz-roll-echo-slot"
        style="left:{pct(slot.startBar - 1)};width:{pct(Math.max(0.5, slot.endBar - slot.startBar + 1))};"
        data-testid="roll-echo-slot"
        title={`ÉCHO VOIX A • M${slot.startBar}–M${slot.endBar} (+${slot.offsetBeats} tps • ${slot.reason}) • −5 dB`}
      >
      </div>
    {/each}
    <!-- ALC-337 : occurrence vocale par mesure sur le même axe que l'exécution (absolu, zéro hauteur). -->
    {#each vocalDoubleWindows as window, wi (`double-${wi}-${window.startBar}`)}
      <div
        class="vz-roll-double-slot"
        data-speaker={window.speaker}
        data-active={vocalDoubleActive === window.speaker ? 'true' : 'false'}
        data-testid="roll-vocal-double-slot"
        style="left:{pct(window.startBar - 1)};width:{pct(Math.max(0.5, window.endBar - window.startBar + 1))};"
        title={`DOUBLAGE VOIX A → B • ${window.label} ${window.occurrence}/${window.totalOccurrences} • M${window.startBar}–M${window.endBar} • Vocal ${window.speaker}`}
      >
      </div>
    {/each}

    <!-- Graduations dorées haut / bas façon rouleau de partition horloger -->
    <div class="vz-roll-grad top" aria-hidden="true"></div>
    <div class="vz-roll-grad bottom" aria-hidden="true"></div>


    <!-- ALC-306 : retour visuel immanquable au centre de l'écran pendant la génération IA. -->
    {#if isGenerating}
      <div
        class="vz-roll-generating"
        role="status"
        aria-live="polite"
        aria-label="Orchestration DeepSeek V4.1 en cours"
      >
        <span class="material-symbols-outlined vz-roll-gen-ico" aria-hidden="true">progress_activity</span>
        <span class="vz-roll-gen-text">Orchestration DeepSeek V4.1 en cours…</span>
        <span class="vz-roll-gen-bar" aria-hidden="true"><span class="vz-roll-gen-beam"></span></span>
      </div>
    {/if}
  </div>
  <!-- ── ALC-357 : MINI-RUBAN PANORAMIQUE (overview scrubber) ─────────────────────────────────────
       La piste EST l'axe entier : l'aperçu discret montre les blocs qui portent au moins un registre
       (densité réelle, jamais une barre décorative), le trait doré marque la tête de lecture et le
       pouce est la fenêtre visible. Glisser le pouce, cliquer la piste, rouler la molette ou flécher
       au clavier déplace la fenêtre ET coupe le SUIVI ; seule la touche SUIVI le rétablit. -->
  <div class="vz-roll-scrub" data-testid="roll-scrubber">
    <span class="vz-roll-scrub-cap">{UI_LABELS.rollScrollbar}</span>
    <span class="vz-roll-scrub-win" data-testid="roll-scrub-window" title={`Fenêtre visible — ${windowBars} mesures sur un axe de ${axis}`} aria-live="off">{windowText}</span>
    <div
      class="vz-roll-track"
      role="scrollbar"
      tabindex="0"
      bind:this={trackEl}
      data-testid="roll-scrollbar"
      aria-label={UI_LABELS.rollScrollbarAria(axis, windowBars)}
      aria-valuemin={1}
      aria-valuemax={Math.max(1, axis - windowBars + 1)}
      aria-valuenow={Math.round(viewStartOv)}
      aria-valuetext={`${windowText} — ${follow ? UI_LABELS.rollFollowOn : UI_LABELS.rollFollowOff}`}
      aria-controls="roll-body"
      onclick={onTrackClick}
      onkeydown={onTrackKey}
      onwheel={scrubByWheel}
    >
      <div class="vz-roll-overview" data-testid="roll-overview" role="presentation" aria-hidden="true">
        {#each overviewSpans as sp (sp.key)}
          <span class="vz-roll-ov" style="left:{pct(sp.start - 1)};width:{pct(sp.bars)};--ov:{sp.intensity};" title={sp.label}></span>
        {/each}
      </div>
      <span class="vz-roll-head-mark" style="left:{pct(playMeasure - 1)};" aria-hidden="true">
        <span class="vz-roll-head-bar" data-testid="roll-head-bar">M{Math.max(1, Math.round(playMeasure))}</span>
      </span>
      <span
        class="vz-roll-thumb"
        data-testid="roll-scroll-thumb"
        style="left:{thumb.leftPct}%;width:{thumb.widthPct}%;"
        role="presentation"
        onpointerdown={onThumbDown}
        onpointermove={onThumbMove}
        onpointerup={onThumbUp}
        onpointercancel={onThumbUp}
      ></span>
    </div>
    <!-- ALC-368 : le doublon ◎ SUIVI du bas a été RETIRÉ — le pilotage du suivi est regroupé avec le
         transport, dans la rangée 1 de la barre de l'Orgue (`bind:follow` garde UNE seule vérité). -->
  </div>
</div>

<style>
  /* ALC-352 : le Rouleau est son propre contexte d'empilement et respire sous la barre de
     commandes — ses surcouches (liste d'aide, bandeau de génération, cartouche vide) ne peuvent
     plus être peintes PAR-DESSUS les boutons de transport et de zoom de la vue Orgue. */
  /* ALC-368 : palette « VENEZIA SOMBRE » de la maquette AlchemixII · Rouleau. Elle est posée sur la
     scène du rouleau et se propage par héritage : un seul endroit à changer pour toute la vue. */
  .vz-roll {
    position: relative;
    z-index: 0;
    isolation: isolate;
    row-gap: 2px;
    --vz-bg: #0e0b09;
    --vz-panel: #1a1510;
    --vz-paper: #241d16;
    --vz-gold: #c9a24a;
    --vz-gold-deep: #8c6a2f;
    --vz-ivory: #eadbb8;
    --vz-muted: #9c8c70;
    --vz-a: #3fb58a;
    --vz-b: #3e8fc4;
    --vz-alert: #b5483a;
    background: var(--vz-bg);
  }
  /* ALC-368 : DÉGRADÉ D'ASSOMBRISSEMENT des deux bords — il suggère la courbure du cylindre. Les
     pseudo-éléments vivent DANS le contexte d'empilement de la scène (`isolation: isolate`) : ils ne
     peuvent donc jamais recouvrir la barre de transport, qui vit dans un plan supérieur. */
  /* ALC-368 : DÉGRADÉ DE COURBURE DU CYLINDRE — valeurs exactes de la maquette (`.shade`). Un seul
     élément, il commence APRÈS la colonne d'en-tête fixe et couvre tout le papier ; `pointer-events:
     none` le rend inoffensif pour les gestes. */
  .vz-reg-stack::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: var(--orgue-head-w);
    right: 0;
    pointer-events: none;
    z-index: 5;
    background: linear-gradient(
      90deg,
      rgba(0, 0, 0, 0.55),
      transparent 5%,
      transparent 95%,
      rgba(0, 0, 0, 0.55)
    );
  }

  /* ── En-tête ─────────────────────────────────────────────────────────────────────────────── */
  .vz-roll-head {
    /* ALC-368 : la rangée d'en-tête accueille le rail de zoom de 28 px. */
    min-height: 36px;
    /* ALC-352 : espace de respiration entre la ligne de section et la règle des mesures. */
    padding-block: 2px;
    border-bottom: 1px solid #33291f;
    background: linear-gradient(180deg, #191310 0%, #120d0a 100%);
  }
  .vz-roll-ico { font-size: 13px; color: #c9a468; }
  /* ALC-323 / ALC-353b : titre statique — la ligne de conduite ne cède plus JAMAIS la place (voir
     `.vz-roll-conduct`) ; sous 48rem de largeur de vue, ce titre est retiré pour laisser toute la
     largeur aux deux titres de section. */
  /* ALC-353 : conduite — section ACTIVE puis prochaine transition, en toutes lettres. Les deux
     morceaux cèdent de la place dans cet ordre (la section d'abord) et gardent TOUJOURS le texte
     entier dans leur infobulle : aucune information ne disparaît, aucune coupure sèche en plein mot. */
  .vz-roll-conduct { display: inline-flex; align-items: baseline; gap: 4px; flex: 1 1 auto; min-width: 0; overflow: hidden; }
  /* ALC-374 : badge d'ancre compact — jamais tronqué, jamais élastique. */
  .vz-roll-anchor {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    letter-spacing: 0.04em;
    color: var(--vz-gold, #c9a24a);
    background: rgba(18, 13, 10, 0.55);
    border: 1px solid rgba(140, 106, 47, 0.5);
    border-radius: 3px;
    padding: 1px 5px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-roll-arrow { flex: 0 0 auto; color: rgba(214, 200, 184, 0.5); }
  .vz-roll-next { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    color: #cdbfa6;
    font-variant-numeric: tabular-nums;
  }
  /* ALC-354 : repère de tête (mesure + horloge) et créneau de détail au survol — deux textes LUS qui
     cèdent en premier quand le bandeau se resserre, le filet disparaissant pendant le survol. */
  .vz-roll-head-pos {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    /* ALC-368 : le chronomètre de position est un INTITULÉ D'HORLOGE (arbitrage 12 px) et prend l'or
       de la maquette — il ne se confond plus avec un micro-libellé secondaire. */
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: var(--vz-gold, #c9a24a);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .vz-roll-hover {
    /* ALC-355 : le créneau de détail est LISIBLE — mesuré à 1366×768 comme à 1920×1080, il ne
       recevait que 10 à 36 px (illisible) parce que la conduite, en `flex: 1 0 auto`, ne cédait
       rien et que l'archétype gardait sa largeur naturelle. Le détail ne cède plus (il n'apparaît
       qu'au survol), il prend jusqu'à 40 % du bandeau, et la ligne SECTION garde le reste. */
    flex: 0 0 auto;
    max-width: 40%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    color: #ecd9ad;
    background: rgba(237, 191, 122, 0.08);
    border: 1px solid rgba(237, 191, 122, 0.28);
    border-radius: 3px;
    padding: 0 4px;
  }
  .vz-roll-rule { display: block; flex: 1 1 auto; height: 1px; background: #0f0b09; box-shadow: 0 1px 0 rgba(237, 191, 122, 0.08); }
  .vz-roll-rule.off { flex: 0 0 auto; width: 6px; }
  .vz-roll-arche {
    padding: 1px 5px;
    border: 1px solid rgba(237, 191, 122, 0.4);
    border-radius: 3px;
    background: rgba(237, 191, 122, 0.1);
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #e0a860;
    white-space: nowrap;
    /* ALC-355 : l'archétype cède AVANT la conduite, mais jamais sous 9 rem — mesuré à 1920×1080, il
       tombait à 51 px (« ✦ AP… », libellé inutilisable). Il disparaît pendant le survol (voir le
       garde `!hoverInfo` du markup) pour laisser la place au créneau de détail. */
    flex: 0 200 auto;
    min-width: 9rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* ALC-358 : RELEVÉ CHIFFRÉ (mesure dans l'app réelle, Greensleeves × Street Spirit, axe M96).
     Sur la vue de l'Orgue (820 px à 1920×1080, 643 px à 1366×768) le bandeau ne peut PAS porter à la
     fois le badge d'archétype (252 px demandés, 142 px reçus) et la ligne de conduite complète
     (543 px demandés) : l'un des deux était amputé d'un point de suspension à TOUTES les largeurs.
     L'archétype est donc retiré dès 60 rem (il reste écrit EN ENTIER dans l'infobulle de la pastille
     CONCEPT) ; sous 48 rem, c'est la conduite entière qui passe en corps réduit.
     Résultat mesuré : plus aucun libellé amputé, ni à 1366×768 ni à 1920×1080. */
  @container (max-width: 60rem) {
    .vz-roll-arche { display: none; }
  }
  /* ALC-365 : la bande de STRUCTURE est le seul élément qui cède quand la ligne d'état se remplit
     (tête, conduite, pastilles de zoom) — à 1366×768 comme à 1920×1080, aucun libellé n'est rogné. */
  @container (max-width: 56rem) {
    .vz-roll-struct { display: none; }
  }
  @container (max-width: 48rem) {
    /* ALC-358 : à 1366×768 la vue ne fait que 625 px de bandeau pour 482 px de conduite — mesuré :
       1 px de trop suffisait à faire apparaître un point de suspension sur les DEUX titres. Le corps
       passe à 10 px dans ce seul gabarit : les deux titres restent écrits en entier (≈ 449 px), et
       l'infobulle garde le texte source. ALC-389 : 11 px, plancher de lisibilité de la vue Orgue. */
    .vz-roll-now,
    .vz-roll-next { font-size: 11px; }
  }

  /* ── Bande graduée des mesures (ALC-303) ──────────────────────────────────────────────────── */
  /* ALC-360 : LARGEUR DE LA COLONNE D'EN-TÊTE FIXE des huit registres — déclarée UNE seule fois, ici.
     La règle, les pistes, la tête de lecture et le cadre doré en dérivent leur origine, donc aucune
     surface ne peut se tromper d'axe (défaut relevé : les icônes de registre flottaient SUR les mesures
     M1–M3 et masquaient les premiers picots). */
  /* ALC-368 : la colonne du registre porte désormais l'identité ET les commandes (M, S, volume) —
     elle s'élargit de 4,35 à 7 rem ; toutes les lois de décalage lisent la même variable. */
  /* ALC-369 : colonne élargie de +10 px pour que « +0,0 dB » s'affiche sans couper le B. */
  /* ALC-371 : 8 rem — l'identité (pastille + badge + icône + nom) ET les trois commandes en dB tiennent
     sans jamais rogner la valeur. */
  .vz-roll { --orgue-head-w: 9.5rem; --vz-roll-ruler-h: 14px; }
  .vz-roll-ruler {
    position: relative;
    flex: 0 0 auto;
    height: var(--vz-roll-ruler-h);
    /* ALC-360 (correctif) : le rembourrage ne décale PAS les graduations (enfants en position absolue,
       qui se réfèrent à la boîte de rembourrage) — la règle mesurait donc ses `left:%` depuis le bord
       du corps, 40 px à gauche de l'axe réel des picots. Un DÉCALAGE de boîte place la règle sur
       l'axe temporel lui-même (origine = celle des pistes, de la grille et de la tête de lecture). */
    margin-left: var(--orgue-head-w);
    border-bottom: 1px solid #2a211a;
    background: linear-gradient(180deg, #16110e 0%, #120d0a 100%);
    overflow: hidden;
  }
  /* ALC-361 : LE PAPIER DU ROULEAU (bande de structure + rail de filtres). Sa largeur est l'axe entier
     à l'échelle de la fenêtre, son décalage vient de `--roll-shift` : ses enfants en % lisent donc une
     DURÉE musicale, jamais la largeur d'écran. */
  .vz-roll-paper {
    position: relative;
    align-self: flex-start;
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    width: var(--roll-paper, 100%);
    transform: translate3d(var(--roll-shift-direct, var(--roll-shift, 0px)), 0, 0);
    will-change: transform;
    pointer-events: auto;
  }
  /* ALC-361 : papier de la règle — il défile avec le rouleau (même transformation). */
  .vz-roll-ruler-paper {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: var(--roll-paper, 100%);
    transform: translate3d(var(--roll-shift-direct, var(--roll-shift, 0px)), 0, 0);
    will-change: transform;
  }
  .vz-roll-tick {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(237, 191, 122, 0.35);
  }
  /* ALC-360 : renforts de 4 mesures et séparation des temps — la règle dit la pulsation. */
  .vz-roll-quad {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(237, 191, 122, 0.55);
  }
  .vz-roll-beat {
    position: absolute;
    bottom: 0;
    height: 4px;
    width: 1px;
    background: rgba(140, 109, 63, 0.55);
  }
  .vz-reg-gridline.quad { background: rgba(140, 109, 63, 0.4); }
  .vz-roll-chapter-span {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.04em;
    color: #edcf9a;
  }
  .vz-roll-tick-label {
    position: absolute;
    left: 2px;
    top: 1px;
    font-family: ui-monospace, monospace;
    /* ALC-368 : les repères de mesures passent à 12 px (minimum des libellés courants) sur un laiton
       clair — les M1 / M9 / M17 de la règle se lisent d'un coup d'œil, contraste ~7:1. */
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #e6d3ac;
    text-shadow: 0 1px 0 #0b0806;
    white-space: nowrap;
  }
  /* ALC-360 (correctif) : la DERNIÈRE graduation est posée à `left: 100 %`, donc son étiquette
     débordait de ~9 px hors de la règle et `overflow: hidden` l'amputait (« M96 » → « M9 »). Pour
     cette seule graduation, l'étiquette s'aligne sur la droite du repère : elle reste entière. */
  .vz-roll-tick-label.end { left: auto; right: 2px; }

  /* ── Corps panoramique ───────────────────────────────────────────────────────────────────── */
  /* ── ALC-357 : MINI-RUBAN PANORAMIQUE ─────────────────────────────────────────────────────────
     Rangée de 15 px au-dessus du corps : libellé, fenêtre courante, piste interactive (aperçu +
     tête + pouce) et touche SUIVI. Aucune valeur en pixels : la piste est en % de l'axe, donc elle
     reste synchrone au redimensionnement et au changement de zoom. */
  .vz-roll-scrub {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    flex: 0 0 auto;
    height: 16px;
    padding: 0 0.25rem;
    min-width: 0;
  }
  .vz-roll-scrub-cap {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    color: #b9a68c;
  }
  .vz-roll-scrub-win {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    color: #edcf9a;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .vz-roll-track {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    height: 12px;
    border-radius: 999px;
    background: linear-gradient(180deg, #0f0b09, #17120f);
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.85), inset 0 0 0 1px rgba(79, 69, 57, 0.6);
    cursor: pointer;
    overflow: hidden;
    outline: none;
  }
  .vz-roll-track:focus-visible { box-shadow: inset 0 0 0 1px rgba(79, 69, 57, 0.6), 0 0 0 2px rgba(237, 191, 122, 0.65); }
  .vz-roll-overview { position: absolute; inset: 3px 0; pointer-events: none; }
  /* Aperçu DISCRET des zones actives : hauteur et opacité portées par la densité réelle du bloc. */
  .vz-roll-ov {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    height: calc(2px + 4px * var(--ov, 0.25));
    border-radius: 999px;
    background: linear-gradient(90deg, rgba(237, 191, 122, 0.18), rgba(237, 191, 122, 0.5));
    opacity: calc(0.25 + 0.6 * var(--ov, 0.25));
    pointer-events: none;
  }
  /* ALC-389 : la mesure courante est ÉCRITE sous la tête de lecture — on situera toujours la tête,
     même quand la règle est peu étiquetée. La pastille est décorative (aria-hidden via le parent). */
  .vz-roll-head-bar {
    /* ALC-430 (lot 2) — RUBAN NU : plus aucun cadre ni pastille derrière le numéro de mesure. Le
       chiffre se lit seul (laiton clair, ombre portée pour tenir sur le ruban), en chiffres tabulaires
       à 11 px ; la position exacte est portée par le MICRO-TICK de la marque (`::after`). */
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    z-index: 6;
    padding: 0;
    height: 100%;
    display: flex;
    align-items: center;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: #edcf9a;
    text-shadow: 0 1px 0 #0b0806, 0 0 5px rgba(18, 13, 10, 0.95);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.02em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    pointer-events: none;
  }
  /* Le micro-tick : une seule trace, verticale, à la mesure exacte du ruban. */
  .vz-roll-head-mark::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 1px;
    width: 1px;
    height: 6px;
    transform: translateX(-0.5px);
    background: #edbf7a;
    box-shadow: 0 0 4px rgba(237, 191, 122, 0.7);
    pointer-events: none;
  }
  .vz-roll-head-mark {
    overflow: visible;
    position: absolute;
    top: 0;
    bottom: 0;
    /* ALC-368 : TÊTE DE LECTURE — valeurs exactes de la maquette (`.ph`) : 2 px, or #C9A24A, halo. */
    width: 2px;
    margin-left: -1px;
    background: var(--vz-gold, #c9a24a);
    box-shadow: 0 0 10px var(--vz-gold, #c9a24a);
    pointer-events: none;
  }
  .vz-roll-thumb {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 999px;
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.34), rgba(224, 168, 96, 0.2));
    box-shadow: inset 0 0 0 1px rgba(237, 191, 122, 0.85), 0 0 8px rgba(237, 191, 122, 0.25);
    cursor: grab;
    touch-action: none;
  }
  .vz-roll-thumb:active { cursor: grabbing; }
  /* ALC-368 : la touche ◎ SUIVI du bas a été retirée (pilotage regroupé dans la rangée 1 de l'Orgue) —
     ses règles de relief ne subsistent que pour le rail de zoom et la touche d'aide. */
  /* ALC-365 : relief biseauté sobre + filet lumineux supérieur sur les touches du ruban. */
  .vz-roll-zoom-key,
  .vz-roll-help {
    background-image: linear-gradient(180deg, #241d18 0%, #120d0a 100%);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.12);
    transition: filter 120ms ease, transform 80ms ease, border-color 120ms ease;
  }
  .vz-roll-zoom-key:hover,
  .vz-roll-help:hover { filter: brightness(1.18); }
  .vz-roll-zoom-key:active,
  .vz-roll-help:active { transform: translateY(1px); }
  /* ALC-358 : crans de zoom de la fenêtre — même facture que la touche SUIVI du même ruban. */
  /* ALC-368 : rail SEGMENTÉ LAITON des crans de zoom (même facture que le rail ZOOM du Beatgrid) —
     28 px de haut, corps 11 px, laiton au repos / or clair sur le cran actif. */
  /* ALC-389 : la bascule de mode de suivi passe EN TÊTE de la ligne d'en-tête — au bord droit elle
     était rognée par le cadre (« SUIVI · C… »). Le libellé garde la place centrale, le zoom l'ancre. */
  .vz-roll-follow-mode { order: -1; flex: 0 0 auto; }
  .vz-roll-zoom { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto;
    padding: 1px;
    border-radius: 5px;
    border: 1px solid rgba(140, 109, 63, 0.55);
    background: linear-gradient(180deg, #241d18 0%, #120d0a 100%);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.12);
  }
  .vz-roll-zoom-key {
    height: 28px;
    min-width: 44px;
    padding: 0 0.45rem;
    border-radius: 3px;
    border: 1px solid rgba(140, 109, 63, 0.6);
    background: #120d0a;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #b8a68a;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .vz-roll-zoom-key.on { border-color: rgba(237, 191, 122, 0.75); background: rgba(237, 191, 122, 0.14); color: #f3dfbd; }
  .vz-roll-zoom-key:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }

  .vz-roll-body { position: relative; display: flex; flex-direction: column; min-height: 0; cursor: crosshair; outline: none; }
  .vz-roll-body:focus-visible { box-shadow: inset 0 0 0 2px rgba(237, 191, 122, 0.6); }
  /* ══ ALC-424 — COUCHE « PHRASE & SOUFFLE » ═══════════════════════════════════════════════════════
     Conteneur de la piste narrative, au-dessus des registres du carton (hors rAF réactif : elle suit
     l'état, pas le temps). Charte Venezia 1889, plancher typographique 11 px (ALC-385). */
  .phrase-breath-layer {
    position: relative;
    flex: none;
    height: 54px;
    background: #120d0a;
    border-bottom: 1px solid #4f4539;
    overflow: hidden;
    user-select: none;
  }
  /* Bandes de fonction (Socle / Voix / Respiration / Final) — une travée = une zone de la loi pure. */
  .phrase-zone {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    align-items: flex-start;
    padding: 4px 8px;
    border-right: 1px solid rgba(237, 191, 122, 0.16);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .phrase-zone[data-role='base']    { background: rgba(16, 185, 129, 0.06); color: #a7f3d0; }
  .phrase-zone[data-role='vocal-a'] { background: rgba(16, 185, 129, 0.10); color: #a7f3d0; }
  .phrase-zone[data-role='vocal-b'] { background: rgba(59, 130, 246, 0.10); color: #bfdbfe; }
  .phrase-zone[data-role='breath']  { background: rgba(237, 191, 122, 0.05); color: #e5d5b5; }
  .phrase-zone[data-role='outro']   { background: rgba(32, 26, 23, 0.85);   color: #c8b9a6; }

  /* Sas d'entrée / sortie vocale : une rampe lisible, jamais une arête sèche. */
  .phrase-sas {
    position: absolute;
    top: 0;
    bottom: 0;
    pointer-events: none;
    background: linear-gradient(
      90deg,
      rgba(59, 130, 246, 0) 0%,
      rgba(59, 130, 246, 0.24) 50%,
      rgba(59, 130, 246, 0) 100%
    );
  }

  /* Enveloppe vocale réelle (SVG miroir RMS : émeraude = A, bleu = B). Une travée = une zone chantée :
     la courbe ne peut pas glisser d'un repère à l'autre. */
  .vocal-envelope-svg {
    position: absolute;
    top: 0;
    height: 100%;
    pointer-events: none;
  }
  .vocal-env-a { fill: rgba(16, 185, 129, 0.28); stroke: #10b981; stroke-width: 1.25; }
  .vocal-env-b { fill: rgba(59, 130, 246, 0.34); stroke: #3b82f6; stroke-width: 1.35; }

  /* ALC-426 — ATTAQUE ET QUEUE : la crête chantée se marque au début, la retombée s'éteint à la fin. */
  /* ALC-429 — RÉGIME LÉGER (partition en lecture) : les rampes de transition, purement décoratives
     (l'information reste dans la teinte des zones et l'infobulle), sont figées pour libérer le thread
     UI/GPU ; la couche Phrase & Souffle, l'enveloppe vocale et la lame dorée restent intactes. */
  .vz-roll[data-perf='lite'] .phrase-sas {
    display: none;
  }
  .vz-roll[data-perf='lite'] .vz-perf-silence::after {
    display: none;
  }

  .phrase-attack {
    position: absolute;
    top: 4px;
    bottom: 4px;
    border-radius: 2px;
    pointer-events: none;
  }
  .phrase-attack.a { background: linear-gradient(90deg, rgba(16, 185, 129, 0.55), rgba(16, 185, 129, 0.05)); }
  .phrase-attack.b { background: linear-gradient(90deg, rgba(59, 130, 246, 0.6), rgba(59, 130, 246, 0.05)); }
  /* ALC-429 — attaque LOCALE : un trait net et court, la seule marque « dure » de la couche. */
  .phrase-transient {
    position: absolute;
    top: 3px;
    bottom: 3px;
    min-width: 1.5px;
    pointer-events: none;
    border-radius: 1px;
  }
  .phrase-transient.a { background: #10b981; box-shadow: 0 0 6px rgba(16, 185, 129, 0.75); }
  .phrase-transient.b { background: #00A3FF; box-shadow: 0 0 6px rgba(0, 163, 255, 0.75); }
  .phrase-transient[data-strength='1.00'],
  .phrase-transient[data-strength^='0.9'] { opacity: 1; }
  /* La force mesurée commande l'éclat : une attaque franche se voit, une attaque de passage se devine. */
  .phrase-transient { opacity: 0.72; }
  .phrase-transient[data-strength='1.00'],
  .phrase-transient[data-strength^='0.9'],
  .phrase-transient[data-strength^='0.8'] { opacity: 1; }
  .phrase-transient[data-strength^='0.3'],
  .phrase-transient[data-strength^='0.4'] { opacity: 0.55; }

  .phrase-tail {
    position: absolute;
    top: 0;
    bottom: 0;
    pointer-events: none;
    opacity: 0.75;
  }
  .phrase-tail.a { background: repeating-linear-gradient(-45deg, rgba(16, 185, 129, 0.16) 0 3px, transparent 3px 9px); }
  .phrase-tail.b { background: repeating-linear-gradient(-45deg, rgba(59, 130, 246, 0.18) 0 3px, transparent 3px 9px); }

  /* ALC-425 — VOIX FAIBLE : crête réelle sous le seuil de présence (queue de réverbération, retombée,
     souffle de fin). La courbe reste, la présence baisse : on ne lit plus un « bloc plein ». */
  .phrase-zone[data-weak='true'] {
    color: #cbbfa8;
    background-blend-mode: soft-light;
  }
  /* ALC-430 (lot 2) — SCULPTURE lue sur le profil MESURÉ de la fenêtre :
     · `decay` : l'attaque porte l'énergie et la queue s'effondre → coin qui s'éteint vers la droite ;
     · `swell` : la voix monte → le dégradé s'allume vers la droite (crescendo) ;
     · `bed`   : nappe plate → une ligne pointillée, aucun relief inventé ;
     · `flat`  : voix pleine → rien de plus (l'enveloppe parle).
     Aucune de ces écritures n'ajoute de courbe : elles nuancent la teinte, l'enveloppe reste celle des
     points réels du stem. */
  .phrase-zone[data-shape='decay'] {
    background-image: linear-gradient(90deg, rgba(237, 191, 122, 0.16), rgba(237, 191, 122, 0) 78%);
  }
  .phrase-zone[data-shape='swell'] {
    background-image: linear-gradient(90deg, rgba(237, 191, 122, 0.04), rgba(237, 191, 122, 0.18));
  }
  .phrase-zone[data-shape='bed'] {
    background-image: repeating-linear-gradient(90deg, rgba(200, 185, 166, 0.22) 0 2px, transparent 2px 7px);
  }
  .phrase-zone[data-weak='true'] ~ .vocal-envelope-svg .vocal-env-a { fill: rgba(16, 185, 129, 0.16); }
  .phrase-zone[data-weak='true'] ~ .vocal-envelope-svg .vocal-env-b { fill: rgba(59, 130, 246, 0.18); }

  /* État « bloc menteur » : partition active mais RMS quasi nul, ou stem muté par le DJ. */
  .phrase-zone[data-rms-empty='true'],
  .phrase-zone[data-dj-muted='true'] {
    opacity: 0.32;
    background-image: repeating-linear-gradient(
      -45deg,
      transparent,
      transparent 6px,
      rgba(237, 191, 122, 0.08) 6px,
      rgba(237, 191, 122, 0.08) 7px
    );
  }

  /* Lame dorée fixe (pilotée en transform, sur la position réelle de l'horloge audio). */
  .playhead-blade {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: #edbf7a;
    box-shadow: 0 0 10px rgba(237, 191, 122, 0.65);
    transform: translate3d(var(--playhead-x, 0px), 0, 0);
    will-change: transform;
    pointer-events: none;
  }

  /* ── ALC-352 : CARTON PERFORÉ — grille, cartouches, huit registres, picots ────────────────── */
  .vz-reg-grid {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: var(--roll-paper, 100%);
    transform: translate3d(var(--roll-shift-direct, var(--roll-shift, 0px)), 0, 0);
    pointer-events: none;
    will-change: transform;
  }
  .vz-reg-gridline {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(140, 109, 63, 0.22);
  }
  /* Cartouches de blocs : une travée par chapitre, au-dessus des registres. */
  .vz-reg-cartouches {
    position: relative;
    flex: 0 0 auto;
    height: 20px;
    min-width: 0;
    border-bottom: 1px solid #2a211a;
  }
  /* ALC-353 : rail des pastilles de filtre — 11 px, AU-DESSUS de la pile des registres. */
  .vz-reg-filters {
    position: relative;
    flex: 0 0 auto;
    height: 14px;
    min-width: 0;
    overflow: hidden;
    background: linear-gradient(180deg, #14100d 0%, #120d0a 100%);
    border-bottom: 1px solid #2a211a;
  }
  /* Les huit registres : 4 pistes A, filet de laiton, 4 pistes B — hauteurs égales, jamais de débordement. */
  .vz-reg-stack {
    position: relative;
    /* ALC-368 : CONTENEUR ROULEAU — valeurs exactes de la maquette (`.roll`) : filet de laiton,
       rayon 10 px, papier #241d16 et ombre intérieure de 60 px qui creuse le cylindre. */
    border: 1px solid var(--vz-gold-deep, #8c6a2f);
    border-radius: 10px;
    background: var(--vz-paper, #241d16);
    box-shadow: inset 0 0 60px #000;
    flex: 1 1 auto;
    min-height: 0;
    display: grid;
    grid-template-rows: repeat(4, minmax(0, 1fr)) 3px repeat(4, minmax(0, 1fr));
    overflow: hidden;
    /* ALC-360 (correctif) : la pile des huit registres déborde d'UNE largeur d'en-tête vers la gauche,
       pour que la colonne d'en-tête (icône + badge de platine) occupe cette largeur et que l'axe des
       picots commence EXACTEMENT sur celui de la grille, du cadre doré et de la tête de lecture. Sans
       ce débordement, la colonne se dessinait dans l'axe et les picots tombaient 40 px trop à droite. */
    margin-left: calc(-1 * var(--orgue-head-w));
    width: calc(100% + var(--orgue-head-w));
  }
  .vz-reg-sep {
    /* ALC-356 : le séparateur des deux groupes (A au-dessus, B au-dessous) devient une BANDE de
       laiton lisible — un simple #4f4539 de 2 px se confondait avec les filets de piste. */
    background: linear-gradient(
      90deg,
      rgba(237, 191, 122, 0.55) 0%,
      rgba(237, 191, 122, 0.14) 35%,
      rgba(237, 191, 122, 0.14) 65%,
      rgba(237, 191, 122, 0.45) 100%
    );
    box-shadow: 0 1px 0 rgba(0, 0, 0, 0.85), 0 -1px 0 rgba(0, 0, 0, 0.85);
  }
  /* ALC-360 : CONTENEUR D'AXE UNIQUE — grille, bande de structure, rail de filtres, cadre doré et tête
     de lecture partagent cette origine et cette largeur : ils ne peuvent pas se désynchroniser. */
  /* ══ ALC-368-11 — ÉDITION DIRECTE : poignées, boucle ══════════════════════════════════════════ */
  /* Poignées de 8 px — laiton, pleine hauteur de la travée, jamais dans le flux du bloc. */
  .vz-edit-grip {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 8px;
    z-index: 3;
    pointer-events: auto;
    cursor: ew-resize;
    touch-action: none;
    border-radius: 2px;
    background: linear-gradient(180deg, #f0d79a, #c9a24a 45%, #8c6a2f);
    box-shadow: 0 0 6px rgba(201, 162, 74, 0.55), inset 0 1px 0 rgba(255, 246, 214, 0.7);
  }
  .vz-edit-grip.left { left: 0; }
  .vz-edit-grip.right { right: 0; }
  .vz-edit-grip.dragging {
    background: linear-gradient(180deg, #fff2c8, #edbf7a 60%, #a67c32);
    box-shadow: 0 0 12px #edbf7a;
  }
  /* Zone de boucle — bande de laiton à deux poignées, elle défile avec le papier. */
  .vz-loop-band {
    position: absolute;
    top: 0;
    bottom: 0;
    z-index: 2;
    pointer-events: none;
    border-left: 2px solid #c9a24a;
    border-right: 2px solid #c9a24a;
    background: linear-gradient(90deg, rgba(201, 162, 74, 0.16), rgba(201, 162, 74, 0.05));
    box-shadow: inset 0 0 0 1px rgba(201, 162, 74, 0.22);
  }
  .vz-loop-band.dragging { background: linear-gradient(90deg, rgba(233, 200, 119, 0.28), rgba(201, 162, 74, 0.12)); }
  .vz-loop-grip {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 8px;
    pointer-events: auto;
    cursor: ew-resize;
    touch-action: none;
    background: linear-gradient(180deg, #e9c877, #8c6a2f);
    box-shadow: 0 0 8px rgba(201, 162, 74, 0.6);
  }
  .vz-loop-grip.left { left: -4px; }
  .vz-loop-grip.right { right: -4px; }
  .vz-loop-tag {
    position: absolute;
    top: 2px;
    left: 12px;
    padding: 1px 4px;
    border-radius: 3px;
    border: 1px solid rgba(140, 106, 47, 0.6);
    background: rgba(14, 11, 9, 0.88);
    color: #c9a24a;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
    pointer-events: none;
  }
  .vz-roll-edit-notice {
    margin-left: auto;
    color: #e9c877;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    white-space: nowrap;
  }

  /* ALC-378 : infobulle de survol — laiton sur fond de cuir, elle suit le curseur sans le gêner. */
  .vz-roll-tip {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    z-index: 7;
    padding: 2px 6px;
    border-radius: 3px;
    border: 1px solid rgba(140, 106, 47, 0.75);
    background: rgba(14, 11, 9, 0.94);
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.6);
    color: #c9a24a;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.02em;
    white-space: nowrap;
    pointer-events: none;
  }
  .vz-roll-axis {
    position: absolute;
    top: 0;
    bottom: 0;
    left: var(--orgue-head-w);
    right: 0;
    pointer-events: none;
    /* ALC-360 (correctif) : l'axe est une COLONNE — sans cela la pile des huit registres
       (`flex: 1 1 auto`) n'a aucun parent flex, s'écrase sur son contenu (≈ 11 px) et les huit
       pistes tombent à 1 px de haut : picots invisibles et pistes non cliquables. La bande de
       structure et le rail de filtres gardent leur hauteur propre au-dessus. */
    display: flex;
    flex-direction: column;
  }
  /* AXE TEMPOREL D'UNE PISTE : les picots commencent après la colonne d'en-tête fixe. */
  .vz-reg-axis {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    left: var(--orgue-head-w);
    overflow: hidden;
  }
  /* ALC-361 : PAPIER DE LA PISTE — les picots défilent, la colonne d'en-tête reste immobile. */
  .vz-reg-paper {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: var(--roll-paper, 100%);
    transform: translate3d(var(--roll-shift-direct, var(--roll-shift, 0px)), 0, 0);
    will-change: transform;
  }
  /* ALC-365 : LE LIBELLÉ DU REGISTRE — texte net (VOIX A · BATT A · BASSE A · INSTRU A), 10 px
     minimum, jamais tronqué (colonne d'en-tête de 4,35 rem), et BOUTON du registre : audible →
     muet → solo. Relief biseauté sobre, filet lumineux supérieur, états hover / active / focus. */
  /* ALC-368 : MARQUEUR « COUPÉE PAR LA PARTITION » — discret, dans la colonne du libellé, il dit
     pourquoi la ligne est silencieuse (le rouleau et le moteur lisent la même autorité). */
  .vz-reg-cut {
    flex: 0 0 auto;
    font-size: 12px;
    line-height: 1;
    color: var(--vz-alert, #b5483a);
    text-shadow: 0 0 4px rgba(181, 72, 58, 0.45);
  }
  /* ALC-368 : COLONNE DU REGISTRE — deux rangées : l'identité (pastille de couleur + badge de platine
     + icône de type + nom) puis les commandes EXPLICITES (`M`, `S`, volume en dB). */
  .vz-reg-ctl {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    width: var(--orgue-head-w);
    padding: 1px 3px;
    border-right: 1px solid rgba(140, 106, 47, 0.7);
    background: linear-gradient(180deg, #241d18 0%, #16110e 100%);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.1);
    font-family: 'JetBrains Mono', monospace;
    font-weight: 700;
    letter-spacing: 0.04em;
    line-height: 1;
    white-space: nowrap;
    overflow: hidden;
  }
  .vz-reg-id { display: flex; align-items: center; gap: 3px; min-width: 0; }
  /* Double codage pour les daltoniens : pastille de couleur (8 px) + badge de platine + icône de type. */
  .vz-reg-dot {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: var(--vz-a, #3fb58a);
    box-shadow: 0 0 5px rgba(63, 181, 138, 0.5);
  }
  .vz-reg-ctl.b .vz-reg-dot { background: var(--vz-b, #3e8fc4); box-shadow: 0 0 5px rgba(62, 143, 196, 0.5); }
  .vz-reg-badge {
    flex: 0 0 auto;
    min-width: 11px;
    padding: 0 2px;
    border: 1px solid rgba(140, 106, 47, 0.75);
    border-radius: 3px;
    background: rgba(14, 11, 9, 0.7);
    color: var(--vz-ivory, #eadbb8);
    font-size: 11px;
    text-align: center;
  }
  .vz-reg-ico { flex: 0 0 auto; font-size: 13px; color: var(--vz-gold, #c9a24a); }
  .vz-reg-name-txt { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
  .vz-reg-ctl.a .vz-reg-name-txt { color: #6ee7b7; }
  .vz-reg-ctl.b .vz-reg-name-txt { color: #93c5fd; }
  .vz-reg-ctl.muted .vz-reg-name-txt { color: #8f8271; text-decoration: line-through; }
  .vz-reg-ctl.solo { box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.2), inset 0 0 0 1px rgba(237, 191, 122, 0.55); }
  /* ALC-371 : la rangée des commandes ne peut plus déborder. Un `<input type=range>` porte une largeur
     INTRINSÈQUE de ~100 px : en `flex: 1 1 auto` il poussait la valeur hors du cadre, d'où le « +0,0 d »
     tronqué que l'élargissement de la colonne seul ne corrigeait pas. */
  .vz-reg-acts { display: flex; align-items: center; gap: 2px; min-width: 0; width: 100%; }
  /* Boutons `M` / `S` explicites — valeurs de la maquette : padding 2 px 6 px, corps 11 px, état actif
     en laiton #8c6a2f sur #0e0b09. */
  .vz-reg-ms {
    flex: 0 0 auto;
    /* ALC-389 : cible de 24 px (WCAG 2.2 AA) — M et S étaient des pastilles de ~18 px. */
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 1px solid rgba(140, 106, 47, 0.75);
    border-radius: 3px;
    background: linear-gradient(180deg, #241d18 0%, #120d0a 100%);
    color: #c9b79a;
    font-family: inherit;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
  }
  .vz-reg-ms[aria-pressed='true'] { background: #8c6a2f; color: #0e0b09; border-color: var(--vz-gold, #c9a24a); }
  .vz-reg-ms:hover:not([aria-disabled='true']) { filter: brightness(1.18); }
  .vz-reg-ms:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
  .vz-reg-ms[aria-disabled='true'] { opacity: 0.45; cursor: not-allowed; }
  /* ALC-389 : la glissière de gain était réduite à `width: 0` — elle existait mais personne ne la voyait.
     Elle garde une largeur mini de 44 px et une cible de 14 px de haut (double-clic = retour à 0 dB). */
  .vz-reg-gain { flex: 1 1 0%; min-width: 44px; width: 44px; height: 14px; margin: 0; accent-color: var(--vz-gold, #c9a24a); cursor: ew-resize; }
  /* ALC-371 : valeur en dB — largeur RÉSERVÉE (3,7 em) et jamais rétrécie : « +0,0 dB » tient en entier. */
  .vz-reg-db { flex: 0 0 auto; min-width: 3.7em; text-align: right; font-size: 11px; color: var(--vz-muted, #9c8c70); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .vz-reg-lane.empty { opacity: 0.62; }
  .vz-reg-lane { position: relative; overflow: hidden; container-type: size; pointer-events: auto; }
  /* BANDEAU D'EN-TÊTE de la piste : fond d'ébène + filet de laiton, posé SOUS l'icône et le badge de
     platine, pour que la colonne d'en-tête se lise comme une colonne et non comme du temps. */
  .vz-reg-lane::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: var(--orgue-head-w);
    background: linear-gradient(90deg, rgba(18, 13, 10, 0.92), rgba(18, 13, 10, 0.55));
    border-right: 1px solid rgba(79, 69, 57, 0.7);
    z-index: 1;
  }
  .vz-reg-lane.a {
    background: linear-gradient(90deg, rgba(16, 185, 129, 0.07), rgba(16, 185, 129, 0.02));
    border-bottom: 1px solid rgba(34, 26, 20, 0.9);
  }
  .vz-reg-lane.b {
    background: linear-gradient(90deg, rgba(0, 163, 255, 0.04), rgba(0, 163, 255, 0.08));
    border-bottom: 1px solid rgba(34, 26, 20, 0.9);
  }
  /* ALC-357 : un registre SANS picot s'efface pour que les blocs actifs dominent la lecture. */
  .vz-reg-lane.empty.a { background: linear-gradient(90deg, rgba(16, 185, 129, 0.022), rgba(16, 185, 129, 0.006)); }
  .vz-reg-lane.empty.b { background: linear-gradient(90deg, rgba(0, 163, 255, 0.012), rgba(0, 163, 255, 0.026)); }
  .vz-reg-lane:last-child { border-bottom: none; }
  /* Piste SANS picot : elle s'efface pour guider le regard vers les zones jouées (elle garde son
     infobulle et son nom accessible — rien n'est perdu). */
  .vz-reg-lane.on::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 2px; z-index: 3; }
  .vz-reg-lane.a.on::before { background: #34d399; }
  .vz-reg-lane.b.on::before { background: #00a3ff; }
  /* Un picot par travée : émeraude sur A, bleu sur B ; « off » = registre muet (creux du carton). */
  /* ALC-357 : le picot du carton devient une CAPSULE : coins pleins, dégradé vertical, liseré
     lumineux, et une micro-ondulation intérieure (fine ligne d'enveloppe) sur les registres
     RÉELLEMENT posés. Un registre muet garde sa capsule mais sans motif et à faible contraste. */
  /* ALC-360 : TRAVÉE RETENUE (clic) — contour ambré du carton (or Venezia `#edbf7a`), jamais la
     couleur de la platine : la sélection reste lisible sur les deux moitiés émeraude et bleue.
     ALC-360 (correctif de cascade) : le sélecteur porte DEUX classes (`.vz-perf.a.sel` /
     `.vz-perf.b.sel`) pour ne plus perdre contre `.vz-perf.a.off` / `.vz-perf.b.off` / `.breath`
     (TROIS classes) — sinon le halo de sélection n'était jamais peint sur une travée muette ou en
     respiration, exactement le défaut de spécificité déjà relevé pour la trame de respiration. */
  .vz-perf.a.sel,
  .vz-perf.b.sel {
    outline: 2px solid #edbf7a;
    outline-offset: 1px;
    box-shadow: 0 0 6px rgba(237, 191, 122, 0.55);
    opacity: 1;
  }
  /* ALC-361 : ALLUMAGE — la travée qui vient de franchir la barre de lecture s'illumine (bord clair,
     halo doré, perforations estompées), puis poursuit son défilement et s'éteint dès que sa durée du
     JSON est écoulée. C'est le seul effet lié au temps : il ne modifie ni la géométrie ni la mise en page. */
  .vz-perf.lit {
    opacity: 1;
    filter: brightness(1.55) saturate(1.1);
    box-shadow:
      0 0 8px rgba(237, 191, 122, 0.75),
      inset 0 0 6px rgba(255, 243, 220, 0.35);
  }
  .vz-perf.lit::after { opacity: 0.2; }
  .vz-perf.sel { outline: 2px solid #edbf7a; outline-offset: 1px; opacity: 1; }
  .vz-perf {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    height: 58%;
    min-height: 3px;
    /* ALC-368 : FENTE ARRONDIE du carton perforé (rayon 15 px de la maquette) — plus la capsule. */
    border-radius: 15px;
    pointer-events: none;
    overflow: hidden;
  }
  /* ALC-368 : RELIEF DE LA PERFORATION — `--p` court de 0 % (toute la travée est à venir) à 100 %
     (elle est passée sous la lame dorée) et assombrit la part DÉJÀ LUE, exactement comme la maquette
     (`.blk`). Il est écrit par la même boucle rAF que le défilement, et SEULEMENT quand sa valeur
     change : quelques écritures par trame, jamais une par perforation. */
  .vz-perf:hover { filter: brightness(1.15); }
  /* ALC-371 : SILHOUETTE D'ONDE RÉELLE du stem, clippée au rayon de la fente (`overflow: hidden` +
     `border-radius` du bloc). Clarté semi-transparente : elle se lit sur le dégradé émeraude / bleu
     sans jamais masquer la barre dorée, qui passe au-dessus du papier. */
  .vz-perf-wave {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    opacity: 0.62;
  }
  /* ALC-374 : barres verticales (un seul `<path>` par bloc) — trait plein, 1,5 px non mis à l'échelle. */
  .vz-perf-wave path { stroke: rgba(255, 255, 255, 0.72); }
  .vz-perf.b .vz-perf-wave path { stroke: rgba(255, 255, 255, 0.66); }
  .vz-perf.lit .vz-perf-wave path { stroke: rgba(255, 255, 255, 0.9); }
  /* Enveloppe de repli (mode mono / Vocal Only) : la courbe n'est pas celle d'un stem — teinte distincte,
     plus sourde, pour qu'on ne la confonde pas avec une voix séparée. */
  .vz-perf-wave.proxy path { stroke: rgba(201, 162, 74, 0.55); }
  /* Aucune courbe sur un registre coupé ou une respiration : le filet de 1 px reste seul (ALC-352). */
  /* ALC-390 : `.vz-perf.cut` n'existe plus — la marque « coupée par la partition » valait pour le bloc
     COURANT mais était appliquée à TOUT le registre : la voix de la platine B perdait sa silhouette sur
     les blocs où elle chante pourtant. Un bloc muet est déjà `.off`, un point c'est tout. */
  .vz-perf.off .vz-perf-wave, .vz-perf.breath .vz-perf-wave { display: none; }
  /* ALC-375 (BLOQUANT) : un registre COUPÉ PAR LA PARTITION ne dessine plus de pavé. Il ne montrait
     qu'un fantôme gris (grayscale d'une piste mutée) qui se lisait « il y a du contenu ici » alors que
     `deckGate` est fermé. Il reste un filet oxblood de 1 px + l'icône `content_cut`. */
  .vz-perf.a.off.cut, .vz-perf.b.off.cut { background: transparent; box-shadow: inset 0 0 0 1px rgba(181, 72, 58, 0.42); }
  /* ALC-368 : états de piste de la maquette — piste muette (grayscale + atténuation) et piste
     atténuée parce qu'une autre est en solo. */
  .vz-reg-lane.mute .vz-perf { filter: grayscale(1) brightness(0.6); opacity: 0.5; }
  .vz-reg-lane.dim { opacity: 0.3; }
  .vz-perf.a::after, .vz-perf.b::after {
    content: '';
    position: absolute;
    inset: 0;
    background: repeating-linear-gradient(90deg, rgba(18, 13, 10, 0.5) 0 1px, rgba(255, 255, 255, 0.06) 1px 4px);
    opacity: 0.55;
  }
  .vz-perf.a.off::after, .vz-perf.b.off::after, .vz-perf.breath::after { opacity: 0; }
  .vz-perf {
    --c: var(--vz-a, #3fb58a);
    --p: 0%;
    background:
      linear-gradient(90deg, rgba(14, 11, 9, 0.62) var(--p), transparent var(--p)),
      linear-gradient(180deg, rgba(255, 255, 255, 0.35), transparent 45%, rgba(0, 0, 0, 0.35)),
      var(--c);
    box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.4), 0 2px 6px rgba(0, 0, 0, 0.6);
  }
  /* ALC-352 : un registre MUET ne dessine plus de pavé — seulement un filet de 1 px, qui dit « il y a
     une travée ici, elle est vide ». Les blocs bleu sombre de `BATT B` / `BASSE B` / `INSTRU B` sur une
     acapella se lisaient comme des notes jouées. */
  .vz-perf.a.off { background: transparent; box-shadow: inset 0 0 0 1px rgba(52, 211, 153, 0.16); }
  .vz-perf.b { --c: var(--vz-b, #3e8fc4); }
  .vz-perf.b.off { background: transparent; box-shadow: inset 0 0 0 1px rgba(125, 211, 252, 0.16); }
  /* Respiration instrumentale : trame ambrée, jamais confondue avec un stem actif.
     ALC-352b — CAUSE RÉELLE du défaut mesuré (trame à 1,07:1 contre un creux, invisible) : la règle
     `.vz-perf.breath` ne portait que DEUX classes, donc elle perdait la cascade contre
     `.vz-perf.a.off` / `.vz-perf.b.off` (TROIS classes) qui écrasaient fond ET liseré. La trame
     n'était jamais peinte. Les sélecteurs portent désormais la même force (`.a.breath` / `.b.breath`)
     et sont déclarés juste après les creux : la respiration garde une MOYENNE sombre (bien sous le
     picot émeraude, ~2,9:1) mais son tissage lui-même passe à ~2,1:1 — on lit une texture ambrée. */
  .vz-perf.a.breath,
  .vz-perf.b.breath {
    background: repeating-linear-gradient(90deg, rgba(224, 168, 96, 0.4) 0 3px, transparent 3px 6px);
    box-shadow: inset 0 0 0 1px rgba(224, 168, 96, 0.55);
  }
  /* ALC-389 : trame du silence — deux tons discernables, jamais un NOIR sur noir. Le mot ne
     s'affiche que si la largeur le permet (overflow hidden, ellipse hors-jeu). */
  .vz-perf-silence {
    position: absolute;
    top: 2px;
    bottom: 2px;
    border-radius: 2px;
    overflow: hidden;
    pointer-events: none;
    background: repeating-linear-gradient(45deg, rgba(27, 21, 17, 0.9) 0 4px, rgba(46, 37, 28, 0.9) 4px 8px);
    box-shadow: inset 0 0 0 1px rgba(59, 49, 37, 0.75);
  }
  /* ALC-426 : le silence se lit à la trame et au TRAIT POINTILLÉ, plus par un mot répété sur chaque
     ligne. Aucun libellé n'est perdu : l'infobulle de la travée dit la mesure et le registre. */
  .vz-perf-silence.a { border-top: 1px dashed rgba(63, 181, 138, 0.34); }
  .vz-perf-silence.b { border-top: 1px dashed rgba(62, 143, 196, 0.34); }
  .vz-perf-silence::after {
    content: '';
    position: absolute;
    right: 4px;
    top: 50%;
    width: 12px;
    height: 1px;
    transform: translateY(-50%);
    background: repeating-linear-gradient(90deg, #6b5c49 0 2px, transparent 2px 5px);
    opacity: 0.7;
  }
  .vz-perf-silence-txt {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px;
    letter-spacing: 0.08em;
    color: #a8987a;
    white-space: nowrap;
  }
  .vz-perf:hover { filter: brightness(1.14); }
  .vz-perf-filter {
    position: absolute;
    top: 1px;
    height: 12px;
    line-height: 10px;
    text-align: center;
    overflow: hidden;
    padding: 0 2px;
    border: 1px solid rgba(224, 168, 96, 0.45);
    /* ALC-357 : les pastilles LPF / HPF sont des capsules elles aussi. */
    border-radius: 999px;
    background: rgba(18, 13, 10, 0.78);
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #e0a860;
    pointer-events: none;
  }
  /* Cartouche d'accueil de l'état vide : aucun picot trompeur, deux actions directes. */
  .vz-reg-welcome {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0 8px;
    text-align: center;
    pointer-events: none;
  }
  .vz-reg-welcome > * { pointer-events: auto; }
  /* ALC-365 : cartouche unique — une boîte biseautée, filet lumineux supérieur, aucune action
     dupliquée (celles de la barre de l'Orgue sont les seules). */
  .vz-reg-welcome-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    padding: 8px 16px;
    border: 1px solid #544738;
    border-radius: 6px;
    background: linear-gradient(180deg, rgba(36, 29, 24, 0.95) 0%, rgba(18, 13, 10, 0.95) 100%);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.14), 0 2px 10px rgba(0, 0, 0, 0.55);
  }
  .vz-reg-welcome-ico { font-size: 22px; color: #8c6d3f; }
  .vz-reg-welcome-text {
    font-family: 'Space Grotesk', sans-serif;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #cdbfa6;
    white-space: nowrap;
  }
  .vz-reg-welcome-sub { font-size: 11px; color: #8f8271; white-space: nowrap; }

  /* Cadre doré : fenêtre zoomée du Beatgrid */
  /* Chapitres de la partition IA */
  .vz-roll-chapter {
    position: absolute;
    top: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 1px 6px;
    /* ALC-357 : le bloc n'est plus un rectangle sec mais une CAPSULE (coins généreux, dégradé
       vertical et liseré doré) ; les blocs inactifs baissent en contraste pour laisser dominer
       celui qui joue. Le liseré remplace l'ancienne arête gauche franche. */
    border-radius: 10px;
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.105), rgba(237, 191, 122, 0.03));
    box-shadow: inset 0 0 0 1px rgba(237, 191, 122, 0.32), inset 0 -1px 0 rgba(18, 13, 10, 0.6);
    overflow: hidden;
    pointer-events: none;
  }
  .vz-roll-chapter:not(.on) {
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.045), rgba(237, 191, 122, 0.012));
    box-shadow: inset 0 0 0 1px rgba(140, 109, 63, 0.28);
  }
  /* ALC-353 : tour de parole signalé par une arête supérieure colorée (émeraude = Voix A,
     bleu = Voix B), le texte du tour restant dans l'infobulle du bloc et sur la ligne de conduite. */
  .vz-roll-chapter.turn-a { border-top: 2px solid rgba(52, 211, 153, 0.6); }
  .vz-roll-chapter.turn-b { border-top: 2px solid rgba(125, 211, 252, 0.6); }
  .vz-roll-chapter.on {
    /* ALC-303 : chapitre en cours de lecture — bordure dorée nette + fond doré translucide + lueur */
    border: 1px solid #edbf7a;
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.18), rgba(237, 191, 122, 0.06));
    box-shadow: 0 0 10px rgba(237, 191, 122, 0.4), inset 0 0 8px rgba(237, 191, 122, 0.12);
    z-index: 2;
  }
  /* ALC-347 : libellé de chapitre — `M{bar}` fixe (jamais tronqué), libellé court élidé proprement,
     tour de parole à droite. Toutes les parties restent dans une seule ligne de 10 px, sans hauteur
     ajoutée au Rouleau (le bloc est en `position: absolute`, top 0 / bottom 0). */
  .vz-roll-chapter-label {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-width: 0;
    padding: 0 5px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #ecd9ad;
    white-space: nowrap;
  }
  .vz-roll-chapter-bar { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
  /* ALC-320 : ligne de STRUCTURE du plan OST × vocal — libellés humains, bornes en mesures.
     ALC-323 : largeur FIXE (46 % de la zone utile du bandeau) et non compressible — c'est la seule
     façon d'avoir un cadre de mesure déterministe : les pastilles qui n'y tiennent pas sont
     retirées du flux, jamais rognées, et le `+N` reste épinglé à droite. */
  .vz-roll-struct {
    flex: 0 0 auto;
    width: 46%;
    max-width: 46%;
    min-width: 0;
    overflow: hidden;
  }
  .vz-roll-struct-lead {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.1em;
    color: #7d6b52;
    white-space: nowrap;
  }
  /* ALC-323 : seul élément compressible de la ligne — les pastilles se rognent ici, jamais le
     compteur `+N` qui reste épinglé à droite (une pastille partiellement coupée est le pire cas). */
  .vz-roll-struct-chips {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 3px;
    overflow: hidden;
  }
  /* ALC-323 : pastilles hors du cadre mesuré — sorties du flux mais toujours mesurables (largeur
     naturelle conservée), donc jamais de pastille rognée à moitié. */
  .vz-roll-struct-chip.off {
    position: absolute;
    left: -9999px;
    visibility: hidden;
    pointer-events: none;
  }
  .vz-roll-struct-chip {
    position: relative;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.03em;
    white-space: nowrap;
    padding: 0 4px;
    border-radius: 2px;
    border: 1px solid #4f4539;
    background: #1b1512;
    color: #d6c8b8;
  }
  /* ALC-326 : réglette de TRANSITION avant chaque pastille — 1 px de large, 8 px de haut, dessinée
     en ABSOLU (aucune largeur ni hauteur ajoutée à la ligne, aucune mesure de pastille perturbée).
     La couleur dit la nature : ouverture (or), fondu (cuivre), respiration (sourdine), fermeture (or). */
  .vz-roll-struct-chip::before {
    content: '';
    position: absolute;
    left: -3px;
    top: 50%;
    width: 1px;
    height: 8px;
    margin-top: -4px;
    background: #7a5a1f;
  }
  .vz-roll-struct-chip[data-transition='open']::before { background: #ffddb0; }
  .vz-roll-struct-chip[data-transition='breath']::before { background: #7d6b52; }
  .vz-roll-struct-chip[data-transition='close']::before { background: #edbf7a; }
  .vz-roll-struct-chip[data-kind='intro'] {
    color: #ffddb0;
    border-color: #6b542c;
  }
  .vz-roll-struct-chip[data-kind='vocal'] {
    color: #34d399;
    border-color: #1d6b4c;
  }
  .vz-roll-struct-chip[data-kind='chorus'] {
    color: #7fb6ff;
    border-color: #1f4a7a;
  }
  .vz-roll-struct-chip[data-kind='respiration'] {
    color: #edbf7a;
    border-color: #7a5a1f;
    background: #221a10;
  }
  .vz-roll-struct-chip[data-kind='outro'] {
    color: #a4937f;
    border-color: #4f4539;
  }
  /* ALC-323 : compteur des repères non affichés (ligne de structure bornée à 6). */
  .vz-roll-struct-more {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: #a4937f;
    padding: 0 4px;
    border-radius: 2px;
    border: 1px dashed #4f4539;
  }
  /* ALC-329 : indicateur d'alternance appel-réponse. Hauteur BORNÉE à la ligne de caption (12 px,
     border-box) — un élément inline-flex posé dans `.vz-group-head` fixe sinon la hauteur de la
     ligne `flex` à la sienne et le bandeau grandit (cf. ALC-326). */
  .vz-roll-relay {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    height: 12px;
    line-height: 10px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: #e0a860;
    padding: 0 4px;
    border-radius: 2px;
    border: 1px solid #8c6d3f;
    background: #1a1410;
  }
  .vz-roll-relay[data-kind='breath'] {
    color: #a4937f;
    border-color: #4f4539;
  }
  /* ALC-336 : badge ÉCHO VOIX A (hauteur bornée à 12 px border-box, zéro hauteur ajoutée) + créneaux sur piste A. */
  .vz-roll-echo {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    height: 12px;
    line-height: 10px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: #34d399;
    padding: 0 4px;
    border-radius: 2px;
    border: 1px solid #1d6b4c;
    background: #0e221b;
  }
  .vz-roll-echo[data-active='true'] {
    color: #ffddb0;
    border-color: #edbf7a;
    background: #221a10;
  }
  .vz-roll-echo-slot {
    position: absolute;
    top: 2px;
    height: 13px;
    pointer-events: none;
    z-index: 4;
    display: flex;
    align-items: center;
    overflow: hidden;
    padding: 0 3px;
    border-radius: 2px;
    border: 1px solid #1d6b4c;
    background: rgba(16, 185, 129, 0.16);
  }
  /* ALC-337 : badge discret et repères de doublage A/B (tous absolus, aucun débordement/hauteur). */
  .vz-roll-double {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    appearance: none;
    cursor: pointer;
    height: 12px;
    line-height: 10px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    color: #d6c8b8;
    padding: 0 4px;
    border-radius: 2px;
    border: 1px solid #4f4539;
    background: #1b1512;
  }
  .vz-roll-double[data-active='A'] { color: #34d399; border-color: #1d6b4c; }
  .vz-roll-double[data-active='B'] { color: #7fb6ff; border-color: #1f4a7a; }
  .vz-roll-double .material-symbols-outlined { font-size: 11px; line-height: 10px; }
  .vz-roll-double-slot {
    position: absolute;
    top: 19px;
    height: 13px;
    z-index: 4;
    display: flex;
    align-items: center;
    overflow: hidden;
    pointer-events: none;
    padding: 0 3px;
    border-radius: 2px;
    border: 1px solid #1d6b4c;
    background: rgba(16, 185, 129, 0.13);
  }
  .vz-roll-double-slot[data-speaker='B'] {
    border-color: #1f4a7a;
    background: rgba(59, 130, 246, 0.14);
  }
  .vz-roll-double-slot[data-active='true'] { border-color: #edbf7a; background: rgba(237, 191, 122, 0.18); }

  /* Graduations dorées haut / bas */
  .vz-roll-grad { position: absolute; left: 0; right: 0; height: 4px; pointer-events: none; }
  .vz-roll-grad.top { top: 0; background: repeating-linear-gradient(90deg, rgba(237, 191, 122, 0.45) 0 1px, transparent 1px 10px); }
  .vz-roll-grad.bottom { bottom: 0; background: repeating-linear-gradient(90deg, rgba(237, 191, 122, 0.3) 0 1px, transparent 1px 10px); }

  /* Tête de lecture panoramique */
  /* ── ALC-306 : bandeau de génération IA sur le corps du rouleau ────────────────────────────── */
  .vz-roll-generating {
    position: absolute;
    inset: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    background: rgb(18 13 10 / 80%);
    backdrop-filter: blur(1px);
    pointer-events: none;
  }
  .vz-roll-gen-ico {
    font-size: 16px;
    color: #edbf7a;
    animation: vz-roll-gen-spin 1.6s linear infinite;
  }
  @keyframes vz-roll-gen-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  .vz-roll-gen-text {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    white-space: nowrap;
    color: #ecd9ad;
  }
  .vz-roll-gen-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    overflow: hidden;
    background: rgba(15, 11, 9, 0.6);
    box-shadow: 0 0 8px rgba(237, 191, 122, 0.75);
  }
  .vz-roll-gen-beam {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 35%;
    background: linear-gradient(90deg, transparent, #edbf7a, transparent);
    animation: vz-roll-gen-sweep 1.4s linear infinite;
  }
  @keyframes vz-roll-gen-sweep {
    from { transform: translateX(-110%); }
    to { transform: translateX(320%); }
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-roll-gen-ico { animation: none; }
    .vz-roll-gen-beam { animation: none; width: 100%; opacity: 0.4; }
  }
  /* ALC-360 : BANDE DE STRUCTURE musicale — titre du repère (travées ≥ 4 mesures) et provenance lue
     sur les stems du JSON ; les bornes complètes restent dans l'infobulle du bloc. */
  .vz-roll-chapter-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: var(--vz-caption-strong, #b9a68c);
  }
  .vz-roll-chapter-prov {
    flex: 0 0 auto;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #edcf9a;
  }
  /* Bouton de relâchement de la travée retenue, dans le bandeau (cible 16 px, focus visible). */
  /* ALC-364 : puce d'ÉTAT DE LA PARTITION — elle cède avant la conduite, jamais tronquée en plein mot
     (l'infobulle porte la phrase complète). */
  /* ALC-364 : bouton d'aide « ? » et sa liste — mêmes valeurs que les autres pastilles du bandeau. */
  .vz-roll-help {
    flex: 0 0 auto;
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    font-weight: 700;
    color: var(--vz-caption-strong, #b9a68c);
    background: rgba(18, 13, 10, 0.6);
    border: 1px solid rgba(140, 109, 63, 0.5);
    border-radius: 3px;
    cursor: pointer;
  }
  .vz-roll-help:hover,
  .vz-roll-help[aria-expanded='true'] {
    color: var(--vz-gold, #edbf7a);
    border-color: rgba(237, 191, 122, 0.6);
  }
  .vz-roll-help:focus-visible {
    outline: 2px solid var(--vz-gold, #edbf7a);
    outline-offset: 1px;
  }
  .vz-roll-help-list {
    position: fixed;
    z-index: 60;
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 10px;
    margin: 0;
    padding: 8px 10px;
    font-family: ui-monospace, monospace;
    font-size: 11px;
    color: var(--vz-caption-strong, #b9a68c);
    background: rgba(18, 13, 10, 0.97);
    border: 1px solid rgba(140, 109, 63, 0.6);
    border-radius: 4px;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.5);
    max-height: calc(100vh - 16px);
    overflow-y: auto;
  }
  .vz-roll-help-list dt {
    color: var(--vz-gold, #edbf7a);
    font-weight: 700;
    white-space: nowrap;
  }
  .vz-roll-help-list dd {
    margin: 0;
    white-space: nowrap;
  }
  /* ALC-352 : pastille « aucune respiration » — même facture que les autres puces du bandeau. */
  .vz-roll-breath {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 14px;
    padding: 0 4px;
    border: 1px solid rgba(224, 168, 96, 0.55);
    border-radius: 3px;
    background: rgba(224, 168, 96, 0.12);
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #e0a860;
    white-space: nowrap;
  }
  .vz-roll-breath .material-symbols-outlined { font-size: 11px; line-height: 1; }
  .vz-roll-hover-clear {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    border: 1px solid #4f4539;
    border-radius: 3px;
    background: transparent;
    color: var(--vz-text, #d6c8b8);
    cursor: pointer;
  }
  .vz-roll-hover-clear .material-symbols-outlined { font-size: 12px; }
  .vz-roll-hover-clear:hover { border-color: #edbf7a; color: #ffddb0; }
  .vz-roll-hover-clear:focus-visible { outline: 2px solid #edbf7a; outline-offset: 1px; }
</style>
