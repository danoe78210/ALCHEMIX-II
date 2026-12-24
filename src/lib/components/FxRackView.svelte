<script lang="ts">
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import VzKey from './VzKey.svelte'; // ALC-483 : socle skeuomorphique
  import VzRail from './VzRail.svelte'; // ALC-483 : rail encastré portant la valeur
  import { SLOT1_MODE_UI, SLOT2_MODE_UI } from '$lib/audio/fxRack';
  import type { FxDeckTarget, FxStemTarget, FxDelayDivision } from '$lib/audio/fxRack';

  const STEM_TARGETS: FxStemTarget[] = ['vocals', 'drums', 'bass', 'other', 'all'];
  const STEM_LABEL: Record<FxStemTarget, string> = {
    vocals: 'VOIX', drums: 'BATTERIE', bass: 'BASSE', other: 'INSTRUMENTS', all: 'TOUT CANAL',
  };
  const DIVISIONS: FxDelayDivision[] = ['1/4', '1/2', '3/4', '1 T'];

  const fx = $derived(mixerStore.fxRack);
  const dur = $derived(
    `${Math.floor(mixerStore.fxRack.fxRecordingDurationSec / 60)}:${String(Math.floor(mixerStore.fxRack.fxRecordingDurationSec % 60)).padStart(2, '0')}.${String(Math.round((mixerStore.fxRack.fxRecordingDurationSec % 1) * 10)).padStart(2, '0')}`
  );
  const vuL = $derived(mixerStore.fxRack.isRecordingFx ? 0.72 + Math.random() * 0.22 : 0.12);
  const vuR = $derived(mixerStore.fxRack.isRecordingFx ? 0.7 + Math.random() * 0.24 : 0.1);

  function setDeck(d: FxDeckTarget) {
    mixerStore.setFxTarget(d, mixerStore.fxRack.stemTarget);
  }
  function setStem(s: FxStemTarget) {
    mixerStore.setFxTarget(mixerStore.fxRack.deck, s);
  }
</script>

<style>
  .fx-minus,
  .fx-plus {
    width: 18px;
    height: 20px;
    border-radius: 4px;
    border: 1px solid #4f4539;
    background: linear-gradient(180deg, #2b221c, #120d0a);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.8), inset 0 1px 0 rgba(255, 221, 176, 0.12);
    color: #e0a860;
    font-size: 13px;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
  }
  .fx-minus:active,
  .fx-plus:active {
    transform: translateY(1px);
    box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.85);
  }
  /* ALC-276-1 : libellés de paramètres lisibles (contraste >= 4.5:1 sur fond #201a17/#17120f). */
  .fx-param-label {
    color: #b39a70;
    white-space: nowrap;
  }
</style>

<div class="flex flex-col gap-1 flex-1 min-h-0 overflow-hidden">
  <!-- Matrice d'assignation DSP : deck (A / B / MASTER) puis cible stem -->
  <div class="rounded-lg border border-[#4f4539]/50 bg-[#17120f] p-1.5 shadow-[inset_0_2px_8px_rgba(0,0,0,0.9)]">
    <div class="flex items-center gap-1 text-[12px] font-mono uppercase tracking-widest text-outline">
      <span class="material-symbols-outlined text-[13px] text-[#edbf7a]">router</span>
      <span class="whitespace-nowrap">Matrice d'Assignation DSP</span>
      <span class="ml-auto">
        <VzKey size="sm" cap="brass" tier="ghost" icon="restart_alt" testid="fx-reset"
          ariaLabel="Remettre les 3 effets à zéro" title="Remettre les 3 effets à zéro (bypass)"
          onclick={() => mixerStore.resetFxRack()}>Réinitialiser FX</VzKey>
      </span>
    </div>
    <div class="mt-1 flex flex-wrap items-center gap-1">
      <!-- Bus maître / platines -->
      {#each (['A', 'B', 'MASTER'] as const) as d (d)}
        <button
          type="button"
          onclick={() => setDeck(d)}
          aria-pressed={fx.deck === d}
          data-testid="fx-deck-{d}"
          class="vz-chip px-2 py-0.5 font-mono text-[12px] font-bold tracking-wider whitespace-nowrap {fx.deck === d
            ? (d === 'A' ? 'border-emerald-400 text-emerald-300' : d === 'B' ? 'border-sky-400 text-sky-300' : 'text-[#edbf7a]')
            : 'text-on-surface-variant hover:text-on-surface'}"
        >
          {d === 'MASTER' ? 'BUS MASTER' : `PLATINE ${d}`}
        </button>
      {/each}
      <span class="mx-1 h-4 w-px bg-[#4f4539]/50"></span>
      <!-- Cible stem -->
      {#each STEM_TARGETS as s (s)}
        <button
          type="button"
          onclick={() => setStem(s)}
          aria-pressed={fx.stemTarget === s}
          data-testid="fx-stem-{s}"
          class="vz-chip px-1.5 py-0.5 font-mono text-[12px] font-bold tracking-wider whitespace-nowrap {fx.stemTarget === s
            ? 'text-[#ffddb0]'
            : 'text-on-surface-variant hover:text-on-surface'}"
        >
          {STEM_LABEL[s]}
        </button>
      {/each}
    </div>
  </div>

  <!-- 3 tranches d'effets côte à côte -->
  <div class="grid grid-cols-3 gap-1 flex-1 min-h-0">
<div class="flex flex-col min-h-0 rounded-xl border border-[#4f4539]/40 bg-[#201a17] p-1.5 shadow-[inset_0_2px_8px_rgba(0,0,0,0.8)] overflow-x-hidden overflow-y-auto">
      <div class="flex items-center justify-between gap-1">
        <span class="flex items-center gap-1.5 min-w-0">
          <!-- ALC-276-1 : pictogramme vectoriel — courbe de filtre passe-bas -->
          <svg width="22" height="14" viewBox="0 0 22 14" fill="none" class="shrink-0" aria-hidden="true"
            style="filter:drop-shadow(0 0 2px rgba(237,191,122,0.35))">
            <path d="M1 11 H7 C9.2 11 10.8 3 13 3 H21" stroke="#c9a468" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span class="font-label-sm text-[12px] font-bold uppercase tracking-widest text-[#c9a468]">FILTRE • GRAVES / AIGUS</span>
        </span>
      </div>
      <label class="flex cursor-pointer items-center gap-1">
        <button type="button" aria-label="Activer / désactiver SLOT 01" aria-pressed={fx.slot1.active}
          data-testid="fx-slot1-led" style="--led:#10b981"
          class="vz-led shrink-0" onclick={() => mixerStore.toggleFxSlot('slot1')}></button>
        <button type="button" data-testid="fx-autoactivate-slot1"
          aria-label="Activer le SLOT 01 du rack" aria-pressed={fx.slot1.active}
          class="vz-chip px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide whitespace-nowrap {fx.slot1.active ? 'text-emerald-300' : 'text-outline'}"
          onclick={() => { if (!fx.slot1.active) mixerStore.toggleFxSlot('slot1'); }}>{fx.slot1.active ? 'ACTIF' : 'INACTIF — CLIQUER POUR ACTIVER'}</button>
      </label>
      <div class="mt-0.5 flex flex-wrap items-center gap-0.5">
        {#each SLOT1_MODE_UI as m (m.mode)}
          <button type="button" onclick={() => mixerStore.setFxSlot('slot1', { mode: m.mode })}
            aria-pressed={fx.slot1.mode === m.mode} data-testid={`fx-slot1-mode-${m.mode}`}
            class="vz-chip px-1 py-0.5 font-mono text-[11px] font-bold tracking-wide whitespace-nowrap {fx.slot1.mode === m.mode ? 'text-[#ffddb0]' : 'text-on-surface-variant'}">{m.symbol} {m.label}</button>
        {/each}
      </div>
      <div class="mt-1 flex flex-col gap-0.5">
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Fréquence</span><span class="text-[#e0a860]">{Math.round(fx.slot1.cutoff)} Hz</span></div>
        <VzRail min={40} max={16000} step={10} value={fx.slot1.cutoff}
            label="Fréquence du filtre (SLOT 01)" format={(v) => `${Math.round(v)} Hz`} testid="fx-rail-slot1-cutoff"
            onchange={(v) => mixerStore.setFxSlot('slot1', { cutoff: v })} />
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Résonance</span><span class="text-[#e0a860]">{fx.slot1.resonance.toFixed(1)}</span></div>
        <VzRail min={0.2} max={12} step={0.1} value={fx.slot1.resonance}
            label="Résonance du filtre (SLOT 01)" format={(v) => v.toFixed(1)} testid="fx-rail-slot1-resonance"
            onchange={(v) => mixerStore.setFxSlot('slot1', { resonance: v })} />
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Mix</span><span class="text-[#e0a860]">{Math.round(fx.slot1.dryWet * 100)}%</span></div>
        <div class="flex items-center gap-1">
          <button type="button" class="vz-pad fx-minus shrink-0" data-testid="fx-slot1-minus" aria-label="Baisser le dosage (SLOT 01)" onclick={() => mixerStore.setFxSlot('slot1', { dryWet: Number(Math.max(0, fx.slot1.dryWet - 0.05).toFixed(2)) })}>−</button>
          <VzRail min={0} max={1} step={0.01} value={fx.slot1.dryWet}
            label="Dosage du filtre (SLOT 01)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot1-drywet"
            onchange={(v) => mixerStore.setFxSlot('slot1', { dryWet: v })} />
          <button type="button" class="vz-pad fx-plus shrink-0" data-testid="fx-slot1-plus" aria-label="Monter le dosage (SLOT 01)" onclick={() => mixerStore.setFxSlot('slot1', { dryWet: Number(Math.min(1, fx.slot1.dryWet + 0.05).toFixed(2)) })}>+</button>
        </div>
        <div class="mt-0.5 flex gap-[2px]">
          {#each [1, 2, 3, 4, 5, 6, 7, 8] as i (i)}
            <div class="h-1 flex-1 rounded-sm {fx.slot1.dryWet >= i / 8 ? 'bg-[#edbf7a]' : 'bg-[#120d0a]'}"></div>
          {/each}
        </div>
      </div>
    </div>

    <!-- SLOT 02 : Saturation & Modulation -->
    <div class="flex flex-col min-h-0 rounded-xl border border-[#4f4539]/40 bg-[#201a17] p-1.5 shadow-[inset_0_2px_8px_rgba(0,0,0,0.8)] overflow-x-hidden overflow-y-auto">
      <div class="flex items-center justify-between gap-1">
        <span class="flex items-center gap-1.5 min-w-0">
          <!-- ALC-276-1 : pictogramme vectoriel — onde de modulation -->
          <svg width="22" height="14" viewBox="0 0 22 14" fill="none" class="shrink-0" aria-hidden="true"
            style="filter:drop-shadow(0 0 2px rgba(237,191,122,0.35))">
            <path d="M1 7 Q3.2 2 5.4 7 T9.8 7 T14.2 7 T18.6 7 H21" stroke="#c9a468" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span class="font-label-sm text-[12px] font-bold uppercase tracking-widest text-[#c9a468]">CHALEUR & VAGUE</span>
        </span>
      </div>
      <label class="flex cursor-pointer items-center gap-1">
        <button type="button" aria-label="Activer / désactiver SLOT 02" aria-pressed={fx.slot2.active}
          data-testid="fx-slot2-led" style="--led:#3b82f6"
          class="vz-led shrink-0" onclick={() => mixerStore.toggleFxSlot('slot2')}></button>
        <button type="button" data-testid="fx-autoactivate-slot2"
          aria-label="Activer le SLOT 02 du rack" aria-pressed={fx.slot2.active}
          class="vz-chip px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide whitespace-nowrap {fx.slot2.active ? 'text-sky-300' : 'text-outline'}"
          onclick={() => { if (!fx.slot2.active) mixerStore.toggleFxSlot('slot2'); }}>{fx.slot2.active ? 'ACTIF' : 'INACTIF — CLIQUER POUR ACTIVER'}</button>
      </label>
      <div class="mt-0.5 flex flex-wrap items-center gap-0.5">
        {#each SLOT2_MODE_UI as m (m.mode)}
          <button type="button" onclick={() => mixerStore.setFxSlot('slot2', { mode: m.mode })}
            aria-pressed={fx.slot2.mode === m.mode} data-testid={`fx-slot2-mode-${m.mode}`}
            class="vz-chip px-1 py-0.5 font-mono text-[11px] font-bold tracking-wide whitespace-nowrap {fx.slot2.mode === m.mode ? 'text-[#ffddb0]' : 'text-on-surface-variant'}">{m.symbol} {m.label}</button>
        {/each}
      </div>
      <div class="mt-1 flex flex-col gap-0.5">
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Chaleur</span><span class="text-[#e0a860]">{Math.round(fx.slot2.drive * 100)}%</span></div>
        <VzRail min={0} max={1} step={0.01} value={fx.slot2.drive}
            label="Chaleur de saturation (SLOT 02)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot2-drive"
            onchange={(v) => mixerStore.setFxSlot('slot2', { drive: v })} />
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Modulation</span><span class="text-[#e0a860]">{Math.round(fx.slot2.modulate * 100)}%</span></div>
        <VzRail min={0} max={1} step={0.01} value={fx.slot2.modulate}
            label="Modulation (SLOT 02)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot2-modulate"
            onchange={(v) => mixerStore.setFxSlot('slot2', { modulate: v })} />
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Mix</span><span class="text-[#e0a860]">{Math.round(fx.slot2.dryWet * 100)}%</span></div>
        <div class="flex items-center gap-1">
          <button type="button" class="vz-pad fx-minus shrink-0" data-testid="fx-slot2-minus" aria-label="Baisser le dosage (SLOT 02)" onclick={() => mixerStore.setFxSlot('slot2', { dryWet: Number(Math.max(0, fx.slot2.dryWet - 0.05).toFixed(2)) })}>−</button>
          <VzRail min={0} max={1} step={0.01} value={fx.slot2.dryWet}
            label="Dosage de la saturation (SLOT 02)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot2-drywet"
            onchange={(v) => mixerStore.setFxSlot('slot2', { dryWet: v })} />
          <button type="button" class="vz-pad fx-plus shrink-0" data-testid="fx-slot2-plus" aria-label="Monter le dosage (SLOT 02)" onclick={() => mixerStore.setFxSlot('slot2', { dryWet: Number(Math.min(1, fx.slot2.dryWet + 0.05).toFixed(2)) })}>+</button>
        </div>
        <div class="mt-0.5 flex gap-[2px]">
          {#each [1, 2, 3, 4, 5, 6, 7, 8] as i (i)}
            <div class="h-1 flex-1 rounded-sm {fx.slot2.dryWet >= i / 8 ? 'bg-[#3b82f6]' : 'bg-[#120d0a]'}"></div>
          {/each}
        </div>
      </div>
    </div>
<!-- SLOT 03 : Écho Bande Sync BPM & Réverbération -->
    <div class="flex flex-col min-h-0 rounded-xl border border-[#4f4539]/40 bg-[#201a17] p-1.5 shadow-[inset_0_2px_8px_rgba(0,0,0,0.8)] overflow-x-hidden overflow-y-auto">
      <div class="flex items-center justify-between gap-1">
        <span class="flex items-center gap-1.5 min-w-0">
          <!-- ALC-276-1 : pictogramme vectoriel — répétitions d'écho décroissantes / réverb -->
          <svg width="22" height="14" viewBox="0 0 22 14" fill="none" class="shrink-0" aria-hidden="true"
            style="filter:drop-shadow(0 0 2px rgba(237,191,122,0.35))">
            <path d="M2 11 V4 M6 11 V5.5 M10 11 V6.6 M14 11 V7.5 M18 11 V8.6" stroke="#c9a468" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span class="font-label-sm text-[12px] font-bold uppercase tracking-widest text-[#c9a468]">ÉCHO & RÉVERB • TRAÎNÉE</span>
        </span>
      </div>
      <label class="flex cursor-pointer items-center gap-1">
        <button type="button" aria-label="Activer / désactiver SLOT 03" aria-pressed={fx.slot3.active}
          data-testid="fx-slot3-led" style="--led:#edbf7a"
          class="vz-led shrink-0" onclick={() => mixerStore.toggleFxSlot('slot3')}></button>
        <button type="button" data-testid="fx-autoactivate-slot3"
          aria-label="Activer le SLOT 03 du rack" aria-pressed={fx.slot3.active}
          class="vz-chip px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide whitespace-nowrap {fx.slot3.active ? 'text-[#ffddb0]' : 'text-outline'}"
          onclick={() => { if (!fx.slot3.active) mixerStore.toggleFxSlot('slot3'); }}>{fx.slot3.active ? 'ACTIF' : 'INACTIF — CLIQUER POUR ACTIVER'}</button>
      </label>
      <div class="mt-0.5 flex flex-wrap items-center gap-0.5">
        {#each DIVISIONS as d (d)}
          <button type="button" onclick={() => mixerStore.setFxSlot('slot3', { division: d })}
            aria-pressed={fx.slot3.division === d} data-testid={`fx-slot3-div-${d}`}
            class="vz-chip px-1 py-0.5 font-mono text-[11px] font-bold tracking-wide whitespace-nowrap {fx.slot3.division === d ? 'text-[#ffddb0]' : 'text-on-surface-variant'}">{d}</button>
        {/each}
      </div>
      <div class="mt-1 flex flex-col gap-0.5">
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Répétitions</span><span class="text-[#e0a860]">{Math.round(fx.slot3.feedback * 100)}%</span></div>
        <VzRail min={0} max={0.9} step={0.01} value={fx.slot3.feedback}
            label="Répétitions de l’écho (SLOT 03)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot3-feedback"
            onchange={(v) => mixerStore.setFxSlot('slot3', { feedback: v })} />
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Amortissement</span><span class="text-[#e0a860]">{Math.round(fx.slot3.dampen)} Hz</span></div>
        <VzRail min={200} max={12000} step={100} value={fx.slot3.dampen}
            label="Amortissement de l’écho (SLOT 03)" format={(v) => `${Math.round(v)} Hz`} testid="fx-rail-slot3-dampen"
            onchange={(v) => mixerStore.setFxSlot('slot3', { dampen: v })} />
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums"><span class="fx-param-label">Reverb Salle</span><span class="text-[#e0a860]">{Math.round(fx.slot3.reverbMix * 100)}%</span></div>
        <VzRail min={0} max={1} step={0.01} value={fx.slot3.reverbMix}
            label="Réverbération de salle (SLOT 03)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot3-reverbmix"
            onchange={(v) => mixerStore.setFxSlot('slot3', { reverbMix: v })} />
        <VzKey size="sm" cap="brass" tier={fx.slot3.tailHold ? 'hero' : 'ghost'} pressed={fx.slot3.tailHold}
          icon="lock" testid="fx-slot3-tailhold" ledColor="#edbf7a"
          ariaLabel="Maintenir la traînée de l’écho et de la réverbération après l’arrêt"
          title="Maintenir la traînée de l'écho/réverb après l'arrêt"
          onclick={() => mixerStore.setFxSlot('slot3', { tailHold: !fx.slot3.tailHold })}
        >{fx.slot3.tailHold ? 'TRAÎNÉE MAINTENUE' : 'MAINTIEN DE LA TRAÎNÉE'}</VzKey>
        <div class="flex items-center justify-between text-[11px] font-mono tabular-nums mt-0.5"><span class="fx-param-label">Mix</span><span class="text-[#e0a860]">{Math.round(fx.slot3.dryWet * 100)}%</span></div>
        <div class="flex items-center gap-1">
          <button type="button" class="vz-pad fx-minus shrink-0" data-testid="fx-slot3-minus" aria-label="Baisser le dosage (SLOT 03)" onclick={() => mixerStore.setFxSlot('slot3', { dryWet: Number(Math.max(0, fx.slot3.dryWet - 0.05).toFixed(2)) })}>−</button>
          <VzRail min={0} max={1} step={0.01} value={fx.slot3.dryWet}
            label="Dosage de l’écho (SLOT 03)" format={(v) => `${Math.round(v * 100)}%`} testid="fx-rail-slot3-drywet"
            onchange={(v) => mixerStore.setFxSlot('slot3', { dryWet: v })} />
          <button type="button" class="vz-pad fx-plus shrink-0" data-testid="fx-slot3-plus" aria-label="Monter le dosage (SLOT 03)" onclick={() => mixerStore.setFxSlot('slot3', { dryWet: Number(Math.min(1, fx.slot3.dryWet + 0.05).toFixed(2)) })}>+</button>
        </div>
        <div class="mt-0.5 flex gap-[2px]">
          {#each [1, 2, 3, 4, 5, 6, 7, 8] as i (i)}
            <div class="h-1 flex-1 rounded-sm {fx.slot3.dryWet >= i / 8 ? 'bg-[#edbf7a]' : 'bg-[#120d0a]'}"></div>
          {/each}
        </div>
      </div>
    </div>
  </div>

  <!-- Banc d'enregistrement .WAV (au-dessus du Crossfader Master) -->
  <div class="rounded-lg border border-[#4f4539]/50 bg-[#17120f] px-2 py-1.5 shadow-[inset_0_1px_4px_rgba(0,0,0,0.8)]">
    <div class="flex items-center gap-2">
      <VzKey size="sm" cap={mixerStore.fxRack.isRecordingFx ? 'oxblood' : 'ivory'} pressed={mixerStore.fxRack.isRecordingFx}
        icon={mixerStore.fxRack.isRecordingFx ? 'stop' : 'fiber_manual_record'}
        ledColor={mixerStore.fxRack.isRecordingFx ? '#ff5f56' : '#10b981'}
        testid="fx-rec" ariaLabel="Enregistrer les stems et les effets dans un fichier WAV"
        title="Enregistrer la sortie stems + FX dans un fichier .WAV"
        onclick={() => mixerStore.setFxRecording(!mixerStore.fxRack.isRecordingFx)}
      >{mixerStore.fxRack.isRecordingFx ? 'STOP & SAUVER' : 'REC STEM + FX (.WAV)'}</VzKey>
      <span class="font-mono text-[13px] tabular-nums text-outline whitespace-nowrap">DURÉE <span class="text-[#e0a860]">{dur}</span></span>
      <!-- VU-mètre L/R -->
      <div class="flex items-end gap-px" role="img" aria-label="Indicateur L/R simulé" title="Indicateur L/R simulé, sans mesure du signal">
        <div class="w-1.5 h-4 rounded-sm bg-[#120d0a] overflow-hidden"><div class="w-full bg-emerald-400" style="height:{Math.max(4, vuL * 16)}px"></div></div>
        <div class="w-1.5 h-4 rounded-sm bg-[#120d0a] overflow-hidden"><div class="w-full bg-sky-400" style="height:{Math.max(4, vuR * 16)}px"></div></div>
      </div>
      <VzKey size="sm" cap="brass" tier="secondary" icon="bolt" testid="fx-send-live-pad"
        disabled={!mixerStore.fxRack.lastRecordedFxBlobUrl}
        reason={mixerStore.fxRack.lastRecordedFxBlobUrl ? undefined : 'Aucun enregistrement FX à envoyer : lancez d’abord REC STEM + FX'}
        ariaLabel="Envoyer le dernier enregistrement vers le pad Live"
        onclick={() => mixerStore.sendLastFxRecordingToLivePad()}
      >ENVOYER VERS PAD LIVE</VzKey>
      {#if mixerStore.fxRack.lastRecordedFxName}
        <span class="ml-auto font-mono text-[11px] text-outline truncate whitespace-nowrap">✓ {mixerStore.fxRack.lastRecordedFxName}</span>
      {/if}
    </div>
  </div>
</div>