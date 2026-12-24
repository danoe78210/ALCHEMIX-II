<script lang="ts">
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import MarqueeText from '$lib/components/MarqueeText.svelte';
  // ALC-354 : état réactif unique (écart de tempo nommé + compatibilité harmonique de la Roue).
  import { consoleState } from '$lib/stores/consoleState.svelte';
  import { UI_LABELS } from '$lib/utils/uiLabels';
  import { deckVolumeDbText, ecartHorsLecture, ECART_HORS_LECTURE_LABEL } from '$lib/utils/consoleDisplay'; // ALC-375 / ALC-516

  /**
   * ALC-355 : le bandeau est un PUR AFFICHEUR — la valeur lui est DONNÉE et remonte par `onChange`.
   * Il n'écrit jamais le store lui-même : le propriétaire (MixerCenter) applique la seule voie
   * autorisée (`setCrossfader`, qui interrompt l'orchestration et l'AUTO-MIX — ALC-169/269).
   */
  interface Props {
    value: number;
    onChange?: (value: number) => void;
  }

  let { value = 50, onChange }: Props = $props();

  const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
  const pctA = $derived(100 - value);
  const pctB = $derived(value);
  // ALC-355 : la clé n'est lue QUE si la platine porte une piste — `camelotKey` a une valeur par
  // défaut de machine ('4B' / '8B') qui produirait un verdict harmonique fictif sur une platine vide.
  const titleA = $derived(mixerStore.deckA.trackTitle || 'Vide');
  const keyA = $derived(mixerStore.deckA.filePath ? mixerStore.deckA.camelotKey || '' : '');
  // ALC-375 : le volume s'affiche en dB (loi partagée), jamais en % — le % a été retiré du bandeau.
  const volDbA = $derived(deckVolumeDbText(mixerStore.deckA.volumeDb));
  const volDbB = $derived(deckVolumeDbText(mixerStore.deckB.volumeDb));
  const titleB = $derived(mixerStore.deckB.trackTitle || 'Vide');
  const keyB = $derived(mixerStore.deckB.filePath ? mixerStore.deckB.camelotKey || '' : '');

  /** Toute mutation passe par ici : le composant ne garde aucune copie de la valeur. */
  function setValue(n: number) {
    onChange?.(Math.round(clamp01(n / 100) * 100));
  }

  function applyValue(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    setValue(clamp01((e.clientX - rect.left) / rect.width) * 100);
  }

  function capture(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    applyValue(e);
  }

  function move(e: PointerEvent) {
    if ((e.buttons & 1) !== 0) applyValue(e);
  }

  function reset() {
    setValue(50);
  }

  // ALC-105-1 : réagit aux touches fléchées / Home / End sur le curseur.
  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); setValue(value - 2); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setValue(value + 2); }
    else if (e.key === 'Home') { e.preventDefault(); setValue(0); }
    else if (e.key === 'End') { e.preventDefault(); setValue(100); }
  }
</script>

<!-- ALC-354 : bandeau inférieur du mixage en BLOCS NOMMÉS — DECK A (volume), BALANCE (crossfader
     + indicateurs de tempo et d'harmonie), DECK B (volume). Chaque valeur numérique est étiquetée.
     ALC-355 : la rangée se compose DANS le panneau de la console (aucun cadre propre) — sinon deux
     panneaux s'imbriquaient. Ce composant était monté NULLE PART depuis v0.2.0 : la console le
     rend désormais dans MixerCenter.svelte (voir le commentaire d'import là-bas). -->
<div class="flex flex-col md:flex-row items-center justify-between gap-space-md w-full">
  <!-- Bloc DECK A — volume réel de la platine A (clic = plein canal A) -->
  <button
    type="button"
    onclick={() => setValue(0)}
    data-testid="mix-block-deck-a"
    aria-label={`${UI_LABELS.mixDeckA} · ${volDbA} — cliquer pour envoyer toute la sortie sur la platine A`}
    class="flex flex-col items-start gap-1 px-2 py-1 rounded-lg border text-left transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a] {value <= 10 ? 'bg-emerald-500/20 border-emerald-500/60 shadow-[0_0_12px_#10b981]' : 'bg-surface-container-high border-surface-variant/40'}"
  >
    <!-- ALC-375 : PLATINE, jamais DECK ; et le nom n'est plus répété deux fois dans le même bloc. -->
    <span class="font-label-sm text-[10px] uppercase tracking-widest text-[#b9a68c]">{UI_LABELS.mixDeckA}</span>
    <span class="font-mono text-[11px] font-bold text-emerald-400 tabular-nums whitespace-nowrap">{volDbA}</span>
    <div class="w-full min-w-0 max-w-[8rem]">
        <MarqueeText text={titleA + (keyA ? ` — ${keyA}` : '')} title={titleA + (keyA ? ` — ${keyA}` : '')} innerClass="text-[10px] text-on-surface-variant" />
      </div>
  </button>

  <!-- Bloc BALANCE & MASTER — crossfader + écart de tempo + compatibilité harmonique -->
  <div class="w-full max-w-xl flex flex-col gap-space-xs min-w-0">
    <div class="flex items-center justify-between gap-2 text-[11px] font-mono text-[#b9a68c] tabular-nums" data-testid="mix-block-balance">
      <!-- ALC-364 : les extrémités ne portent plus « 100 % » (deux « 100 % · DECK » encadraient la valeur
           vivante et se lisaient comme deux positions contradictoires). Ce sont des REPÈRES de côté, la
           seule valeur affichée est celle du milieu, et elle dit l'ordre A/B. -->
      <span class="text-emerald-400 font-bold whitespace-nowrap text-[10px] tracking-wider uppercase">{UI_LABELS.mixBalanceEndA}</span>
      <button
        type="button"
        onclick={() => setValue(50)}
        class="text-primary font-bold cursor-pointer rounded px-1 whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#edbf7a]"
        aria-label={UI_LABELS.mixBalanceCenter}
        title={UI_LABELS.mixBalanceCenter}
      >{UI_LABELS.mixBalance} · A {100 - value} / B {value}</button>
      <span class="text-cyan-400 font-bold whitespace-nowrap text-[10px] tracking-wider uppercase">{UI_LABELS.mixBalanceEndB}</span>
    </div>
    <div
      role="slider" tabindex={0} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}
      aria-label={UI_LABELS.mixCrossfaderAria}
      aria-valuetext={`${UI_LABELS.mixDeckA} ${pctA} % · ${UI_LABELS.mixDeckB} ${pctB} %`}
      data-testid="mix-crossfader"
      onpointerdown={capture}
      onpointermove={move}
      onkeydown={onKey}
      ondblclick={reset}
      class="relative h-10 bg-surface-container-lowest rounded-lg flex items-center px-space-md shadow-[inset_0_3px_8px_rgba(0,0,0,0.95)] cursor-ew-resize touch-none select-none"
    >
      <div class="w-full h-1.5 bg-surface-variant rounded-full"></div>
      <!-- ALC-376 : cran de détente au centre — la main retrouve le 50/50 sans regarder -->
      <span
        aria-hidden="true"
        class="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-[calc(50%+3px)] w-[2px] h-3 rounded-full bg-[#8c6a2f] shadow-[0_0_4px_rgba(201,162,74,0.5)]"
      ></span>
      <!-- Crossfader Brass Knurled Handle (laiton rainuré + trait central or) -->
      <div
        class="pointer-events-none absolute -translate-x-1/2 w-14 h-8 rounded-[4px] overflow-hidden border border-[#6b5222] bg-gradient-to-b from-[#f6e2ae] via-[#c9a24a] to-[#8c6a2f] shadow-[0_4px_10px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,248,220,0.75),inset_0_-3px_5px_rgba(0,0,0,0.45)] flex items-center justify-center"
        style="left: {Math.max(8, Math.min(92, value))}%;"
      >
        <span class="pointer-events-none absolute inset-0 opacity-50" style="background:repeating-linear-gradient(0deg,rgba(0,0,0,0.45) 0 1px,transparent 1px 3px);"></span>
        <!-- ALC-376 : index ivoire insculpé (le laiton du capot porte la lumière, l'index dit la position) -->
        <span class="relative w-[2px] h-5 rounded-full bg-[#f4e8cc] shadow-[0_0_6px_rgba(244,232,204,0.75),0_0_1px_#000]"></span>
      </div>
    </div>
    <!-- ALC-354 : deux indicateurs NOMMÉS, lus sur l'état unique — l'écart de tempo dit de quoi il
         est l'écart, et la compatibilité harmonique porte le verdict mot pour mot de la vue Camelot.
         ALC-355 : les deux libellés sont EMPILÉS et JAMAIS tronqués (mesuré à 1366×768 : sur une
         seule ligne, chacun perdait 150 px et la coupure tombait en plein mot — avec une infobulle
         native par-dessus, exactement le défaut que l'audit reprochait). Le verdict complet reste
         en infobulle et en nom accessible ; l'écran porte la clé, l'intervalle et le pictogramme. -->
    <div class="flex flex-col gap-0.5 text-[10px] font-mono tabular-nums min-w-0" data-testid="mix-sync-indicators">
      <span class="text-[#b9a68c] whitespace-nowrap" title={consoleState.syncGapLabel} data-testid="mix-gap">{!consoleState.syncKnown
          ? 'ÉCART DE TEMPO — EN ATTENTE'
          : ecartHorsLecture({ transportA: mixerStore.deckA.transport, transportB: mixerStore.deckB.transport, partition: !!mixerStore.activeArrangementScore })
            ? ECART_HORS_LECTURE_LABEL
            : consoleState.syncGapLabel}</span>
      <span
        class="font-bold whitespace-nowrap {consoleState.syncGap.verdict?.cls ?? 'text-[#b9a68c]'}"
        title={consoleState.harmonyLabel}
        aria-label={consoleState.harmonyKnown ? consoleState.harmonyLabel : 'Harmonie : clés indisponibles'}
        data-testid="mix-harmony"
        data-dissonant={consoleState.syncGap.dissonant ? 'true' : 'false'}
      >{consoleState.harmonyKnown ? consoleState.harmonyBadge : 'HARMONIE — CLÉS INDISPONIBLES'}</span>
    </div>
  </div>

  <!-- Bloc DECK B — volume réel de la platine B (clic = plein canal B) -->
  <button
    type="button"
    onclick={() => setValue(100)}
    data-testid="mix-block-deck-b"
    aria-label={`${UI_LABELS.mixDeckB} · ${volDbB} — cliquer pour envoyer toute la sortie sur la platine B`}
    class="flex flex-col items-end gap-1 px-2 py-1 rounded-lg border text-right transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a] {value >= 90 ? 'bg-[#00A3FF]/20 border-[#00A3FF]/60 shadow-[0_0_12px_#00A3FF]' : 'bg-surface-container-high border-surface-variant/40'}"
  >
    <span class="font-label-sm text-[10px] uppercase tracking-widest text-[#b9a68c]">{UI_LABELS.mixDeckB}</span>
    <span class="font-mono text-[11px] font-bold text-[#38bdf8] tabular-nums whitespace-nowrap">{volDbB}</span>
    <div class="w-full min-w-0 max-w-[8rem] ml-auto">
        <MarqueeText text={titleB + (keyB ? ` — ${keyB}` : '')} title={titleB + (keyB ? ` — ${keyB}` : '')} innerClass="text-[10px] text-on-surface-variant" />
      </div>
  </button>
</div>
