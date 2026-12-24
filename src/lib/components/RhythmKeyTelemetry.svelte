<script lang="ts">
  import { computeEffectiveBpm, mixerStore, type DeckState } from '$lib/stores/mixer.svelte';
  import { octaveFactorLabel, stableTempoDisplay as stableDisplayBpm, tempoDisplaySource, tempoLabel } from '$lib/utils/tempoDisplay'; // ALC-426
  // ALC-354 : libellés FR centralisés + libellé de clé français de la Roue.
  import { camelotLabelFromKey } from '$lib/audio/harmony';
  import { UI_LABELS } from '$lib/utils/uiLabels';

  interface Props {
    deck: DeckState;
  }

  let { deck = $bindable() }: Props = $props();

  // Thème du canal : émeraude (Deck A) ou bleu électrique (Deck B).
  const isEmerald = $derived(deck.theme === 'emerald');
  // Rythme effectif (BPM) calculé de la même façon que la console centrale (cohérence Roue/Oracle).
  const measuredBpm = $derived(computeEffectiveBpm(deck.baseBpm, deck.pitchPercent));
  /**
   * ALC-426 — BPM AFFICHÉ : pendant la lecture de la partition, la valeur VERROUILLÉE (celle qui sonne)
   * tient l'afficheur ; hors lecture, la mesure reprend la main. Loi pure `stableTempoDisplay` — plus de
   * saut 163,0 → 172,4 BPM à l'écran sans qu'une seconde d'audio ait bougé.
   */
  const effectiveBpm = $derived(
    stableDisplayBpm({
      incoming: measuredBpm,
      held: mixerStore.lockedBpmFor(deck.id),
      playing: mixerStore.arrangementDisplayActive,
    })
  );
  const bpmSource = $derived(
    tempoDisplaySource({
      incoming: measuredBpm,
      held: mixerStore.lockedBpmFor(deck.id),
      playing: mixerStore.arrangementDisplayActive,
    })
  );
  const pitchSign = $derived(deck.pitchPercent >= 0 ? '+' : '');

  // ALC-354 : les clés se lisent en FRANÇAIS, via la loi unique de la Roue (`camelotLabelFromKey`
  // rend « 8A (La mineur) ») — fini le mélange « CLÉ A minor » à côté de « CLÉ CAMELOT 8A · Mineur ».
  const keyUpper = $derived((deck.camelotKey || '').trim().toUpperCase());
  const keyName = $derived(camelotLabelFromKey(keyUpper) || deck.camelotLabel || deck.camelotKey || '');
  const modeLabel = $derived(keyUpper.endsWith('A') ? UI_LABELS.keyModeMinor : UI_LABELS.keyModeMajor);
  // ALC-141 : micro-indicateur de source de la clé (DSP / DSP+API ✓ / ARBITRÉ) + infobulle comparée.
  const sourceLabel = $derived(
    deck.keySource === 'consensus' ? UI_LABELS.telemetrySourceConsensus
      : deck.keySource === 'arbitred' ? UI_LABELS.telemetrySourceArbitred
      : UI_LABELS.telemetrySourceDsp
  );
  const sourceTitle = $derived(
    `DSP local : ${deck.camelotKey} (confiance ${Math.round((deck.keyConfidence || 0) * 100)}%)` +
    (deck.externalKey && deck.keySource !== 'dsp' ? ` · Réf. externe : ${deck.externalKey}` : '')
  );

  // Palette d'accent du canal (ALC-120-2) : appliquée aux badges BPM & Camelot.
  const accentText = $derived(isEmerald ? 'text-emerald-400' : 'text-[#00A3FF]');
  const accentSoft = $derived(isEmerald ? 'text-emerald-300' : 'text-[#38bdf8]');
  const accentBg = $derived(
    isEmerald ? 'border-emerald-500/30' : 'border-[#00A3FF]/30'
  );
  const glowColor = $derived(isEmerald ? '#10b981' : '#00A3FF');
</script>

<!-- Télémétrie Rythme & Clef (ALC-106 · refonte ALC-120) : bloc compact sous chaque platine -->
<div
  class="bg-surface-container-lowest/90 border border-surface-variant/40 rounded-xl p-space-sm shadow-[inset_0_2px_8px_rgba(0,0,0,0.7)] flex flex-col gap-space-xs"
>
  <div class="flex items-center justify-between pb-1 border-b border-surface-variant/40">
    <div class="flex items-center gap-space-xs">
      <span class="material-symbols-outlined text-[14px] {accentText}">speed</span>
      <span class="font-label-sm text-label-sm font-bold uppercase tracking-wider {accentText}">
        TÉLÉMÉTRIE RYTHME &amp; CLÉ
      </span>
    </div>
  </div>

  {#if deck.isAnalyzing}
    <!-- ALC-124 : badge d'analyse MIR en cours -->
    <div
      class="flex items-center gap-3 px-space-sm py-2 rounded-lg border {accentBg} {isEmerald ? 'bg-emerald-400/10' : 'bg-[#00A3FF]/10'} animate-pulse"
    >
      <span class="material-symbols-outlined text-[22px] animate-spin {accentText}">autorenew</span>
      <div class="flex flex-col min-w-0">
        <span class="font-label-sm text-[11px] text-[#b9a68c] uppercase tracking-wider">{UI_LABELS.telemetryAnalyzingCaption}</span>
        <span class="font-mono text-[12px] font-bold {accentText} truncate">ANALYSE MIR EN COURS…</span>
      </div>
    </div>
  {:else if !deck.filePath}
    <!-- ALC-126-3 : état initial vide — aucun fichier chargé -->
    <!-- ALC-364 : deux tuiles comme à l'arrivée d'un morceau (BPM, CLÉ) — l'ancienne troisième tuile
         répétait la clé sous un second nom (« CLÉ CAMELOT »), ce qui laissait croire à deux mesures. -->
    <div class="grid grid-cols-2 gap-space-xs pt-1 items-stretch">
      <div class="bg-surface-container-low px-space-sm py-2 rounded-lg border {accentBg} flex flex-col min-w-0">
        <span class="font-label-sm text-[11px] text-[#b9a68c] uppercase tracking-wider">{UI_LABELS.telemetryCellBpm}</span>
        <span class="font-mono text-xl font-extrabold {accentSoft}">—.–</span>
      </div>
      <div class="bg-surface-container-low px-space-sm py-2 rounded-lg border {accentBg} flex flex-col items-center text-center min-w-0"
        title={UI_LABELS.telemetryCellCamelot}>
        <span class="font-label-sm text-[11px] text-[#b9a68c] uppercase tracking-wider">{UI_LABELS.telemetryCellKey}</span>
        <span class="font-mono text-xl font-extrabold {accentSoft}">—</span>
        <span class="font-mono text-[11px] {accentSoft}">En attente</span>
      </div>
    </div>
  {:else}
    <div class="grid grid-cols-2 gap-space-xs pt-1 items-stretch">
      <!-- BPM -->
      <div class="bg-surface-container-low px-space-sm py-2 rounded-lg border {accentBg} flex flex-col min-w-0">
        <span class="font-label-sm text-[11px] text-[#b9a68c] uppercase tracking-wider">{UI_LABELS.telemetryCellBpm}</span>
        <span
          class="font-title-md text-xl md:text-2xl font-extrabold font-mono leading-tight {accentText} truncate"
          style="text-shadow:0 0 10px {glowColor};"
        >
          {effectiveBpm.toFixed(1)}
        </span>
        <span
          class="font-label-sm text-[11px] font-mono {accentSoft} truncate"
          title={`${tempoLabel(deck.baseBpm)} au fichier • pitch ${pitchSign}${deck.pitchPercent}% • octave ${octaveFactorLabel(mixerStore.octaveFactorDisplayB)} — valeur ${bpmSource === 'verrouille' ? 'verrouillée par la lecture' : 'mesurée'}`}
        >
          {tempoLabel(deck.baseBpm)} • {pitchSign}{deck.pitchPercent}%
          {#if deck.id === 'B'}<span class="text-[11px] leading-none"> • {octaveFactorLabel(mixerStore.octaveFactorDisplayB)}</span>{/if}
          {#if deck.stemsCalibrated}
            <span
              class="text-[11px] leading-none text-[#e0a860]"
              title="BPM (drums) & clé Camelot (other+bass) recalibrés par HTDemucs"
            >✦</span>
          {/if}
        </span>
      </div>
      <!-- ALC-364 : UNE SEULE TUILE DE CLÉ. Deux tuiles disaient la même chose (« CLÉ CAMELOT 8A » puis
           « CLÉ · La mineur ») : l'utilisateur cherchait laquelle est LA clé. Ici : le code Camelot en
           grand (le repère des DJ), le nom de la note juste en dessous, la source et le mode ensuite —
           et le vocabulaire technique (« clé Camelot ») reste dans l'infobulle. -->
      <div class="bg-surface-container-low px-space-sm py-2 rounded-lg border {accentBg} flex flex-col items-center text-center min-w-0"
        title={`${UI_LABELS.telemetryCellCamelot} ${deck.camelotKey ?? '—'} · ${UI_LABELS.telemetryCellKey} ${keyName ?? '—'}`}>
        <span class="font-label-sm text-[11px] text-[#b9a68c] uppercase tracking-wider">{UI_LABELS.telemetryCellKey}</span>
        <span
          class="font-title-md text-xl md:text-2xl font-extrabold font-mono leading-tight {accentText} truncate"
          style="text-shadow:0 0 10px {glowColor};"
        >
          {deck.camelotKey}
        </span>
        <span class="font-label-sm text-[11px] font-mono {accentSoft} truncate">{keyName}</span>
        <span title={sourceTitle} class="font-mono text-[11px] tracking-wider uppercase {deck.keySource === 'dsp' || deck.keySource === 'dsp-priority' ? accentSoft : 'text-[#b9a68c]'} truncate"
        >{sourceLabel ?? '—'}</span>
        <span class="font-label-sm text-[11px] font-mono {accentSoft}">{modeLabel}</span>
      </div>
    </div>
  {/if}
</div>