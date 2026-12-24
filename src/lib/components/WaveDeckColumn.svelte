<!--
  ALC-480 — Colonne d'une platine dans WAVE STUDIO (lecture réflexe, pas d'édition).
  Composant à part plutôt qu'un snippet : la colonne est utilisée deux fois avec un paramètre typé.
-->
<script lang="ts">
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import { audioIpc } from '$lib/ipc/client'; // ALC-484 : accès rapide au chargement
  import VzKey from './VzKey.svelte'; // ALC-481 : socle skeuomorphique

  let { deck }: { deck: 'A' | 'B' } = $props();

  const STEMS = [
    { key: 'vocals', label: 'VOIX', icon: 'mic' },
    { key: 'drums', label: 'BATT', icon: 'graphic_eq' },
    { key: 'bass', label: 'BASSE', icon: 'piano' },
    { key: 'other', label: 'AUTRE', icon: 'auto_awesome' },
  ] as const;

  const d = $derived(deck === 'A' ? mixerStore.deckA : mixerStore.deckB);
  const accent = $derived(deck === 'A' ? '#10b981' : '#00A3FF');
  const bpm = $derived(Math.round(deck === 'A' ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB));
  /** ALC-484 : platine vide = aucun tempo, aucune clé. Une constante de machine n'est pas une mesure. */
  const chargee = $derived(Boolean(d.filePath));

  /** ALC-484 : accès rapide au chargement — le même geste que la platine, sans quitter Wave Studio. */
  async function charger(): Promise<void> {
    const chemin = await audioIpc.openAudioFile();
    if (chemin) await mixerStore.loadTrackFromPath(deck, chemin);
  }
</script>

<div class="flex items-center gap-2 px-2 h-[26px] shrink-0 border-b border-white/10 min-w-0 overflow-hidden">
  <span class="font-mono text-[10px] font-bold tracking-widest whitespace-nowrap min-w-0 truncate"
    style="color:{accent}" title="PLATINE {deck}">PLATINE {deck}</span>
  <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap" data-testid={`wave-bpm-${deck}`}
    title={chargee ? 'Tempo effectif de la platine' : 'Aucune piste chargée sur cette platine'}>{chargee ? `${bpm} BPM` : '--.- BPM · --'}</span>
  <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">{chargee ? d.camelotKey : '--'}</span>
  <span class="flex-1 min-w-[4px]"></span>
  <!-- ALC-484/486 : libellé court, jamais comprimé — l'en-tête lui réserve sa place. -->
  <span class="font-mono text-[10px] whitespace-nowrap shrink-0 {d.stemsStatus === 'ready' ? 'text-[#34d399]' : 'text-[#9b8f80]'}"
    title={d.stemsStatus === 'ready' ? 'Les 4 stems sont séparés et prêts' : 'Les stems ne sont pas séparés : la platine joue le fichier entier'}>{d.stemsStatus === 'ready' ? 'stems prêts' : 'stems absents'}</span>
</div>

<!-- ALC-497 — TITRE puis ARTISTE sur deux lignes, hauteur FIXE : les deux colonnes restent alignées
     au pixel même quand une platine n'a pas d'artiste (pas de ligne morte, pas de décalage). -->
<div class="px-2 py-1 shrink-0 h-[46px] flex flex-col justify-center gap-0.5 min-w-0" data-testid={`wave-title-${deck}`}>
  <p class="font-mono text-[11px] leading-none text-[#ece0da] truncate min-w-0"
    title={d.trackTitle || 'Aucune piste chargée'}>{d.trackTitle || '— aucune piste chargée —'}</p>
  {#if d.artist}
    <p class="font-mono text-[9px] leading-none text-[#9b8f80] truncate min-w-0"
      title={d.artist}>{d.artist}</p>
  {/if}
</div>

<div class="flex items-center gap-1.5 px-2 pb-2 shrink-0">
  <!-- ALC-496 — TÉMOIN « LUXE HORLOGER », plus un bouton.
       La lecture individuelle appartient à DeckA/DeckB, la lecture du montage au transport de la
       colonne centrale : un TROISIÈME bouton de lecture ici ne pouvait que doubler les deux autres.
       Ce qui reste est ce qu'un cadran de montre dit : une cuve, une lunette, un cabochon. -->
  <span
    role="status"
    aria-live="polite"
    class="vz-jewel relative inline-flex items-center gap-1.5 h-[22px] px-2 rounded-[7px] shrink-0"
    data-testid={`wave-deck-status-${deck}`}
    title={d.transport === 'playing' ? `Platine ${deck} — en lecture` : chargee ? `Platine ${deck} — à l’arrêt` : `Platine ${deck} — aucune piste chargée`}
  >
    <span
      class="vz-jewel-lamp"
      data-tone={d.transport === 'playing' ? (deck === 'A' ? 'a' : 'b') : 'off'}
      aria-hidden="true"
    ></span>
    <span class="font-mono text-[9px] tracking-[0.12em] whitespace-nowrap {d.transport === 'playing' ? (deck === 'A' ? 'text-[#34d399]' : 'text-[#6cc4ff]') : 'text-[#9b8f80]'}">
      {d.transport === 'playing' ? 'EN LECTURE' : chargee ? 'ARRÊT' : 'EN ATTENTE'}
    </span>
  </span>
  <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap shrink-0">{Math.floor(d.elapsedSeconds / 60)}:{String(Math.floor(d.elapsedSeconds % 60)).padStart(2, '0')}</span>
  <span class="flex-1 min-w-[4px]"></span>
  {#if !chargee}
    <VzKey size="sm" cap="dark" icon="folder_open" testid={`wave-load-${deck}`}
      ariaLabel={`Charger une piste sur la platine ${deck}`}
      title={`CHARGER — ouvrir le sélecteur de fichier pour la platine ${deck}`}
      onclick={() => void charger()}></VzKey>
  {/if}
</div>

<!-- Stems compacts : l'état MUET vient de la couche qui SONNE (ALC-472), jamais du seul geste. -->
<ul class="px-2 pb-2 flex flex-col gap-1" data-testid={`wave-stems-${deck}`}>
  {#each STEMS as s (s.key)}
    <!-- ALC-484 : sans piste chargée, MUET/ACTIF ne veut rien dire — la voie est ÉTEINTE, pas muette. -->
    <li class="flex items-center gap-2 rounded border px-2 h-[26px] {chargee ? 'border-white/10' : 'border-white/5 opacity-60'}"
      data-testid={`wave-stem-${deck}-${s.key}`}>
      <span class="material-symbols-outlined text-[14px]" style="color:{chargee ? accent : '#4f4539'}" aria-hidden="true">{s.icon}</span>
      <span class="font-mono text-[10px] whitespace-nowrap">{s.label}</span>
      <span class="flex-1"></span>
      {#if chargee}
        <span class="font-mono text-[10px] whitespace-nowrap {mixerStore.soundingStemMute(deck, s.key) ? 'text-[#ffb4ab]' : 'text-[#34d399]'}">{mixerStore.soundingStemMute(deck, s.key) ? 'MUET' : 'ACTIF'}</span>
      {:else}
        <span class="font-mono text-[10px] whitespace-nowrap text-[#6b6152]" title="Aucune piste chargée sur cette platine">éteint</span>
      {/if}
    </li>
  {/each}
</ul>

<!-- ALC-492 (lot 2 d'ALC-485) : la hauteur restante n'est plus un vide abandonné — elle porte un
     repère centré qui dit quoi faire, comme la colonne centrale. -->
{#if !chargee}
  <div class="flex-1 min-h-0 flex flex-col items-center justify-center gap-1.5 px-3 text-center" data-testid={`wave-deck-empty-${deck}`}>
    <span class="material-symbols-outlined text-[24px] text-[#4f4539]" aria-hidden="true">album</span>
    <p class="font-mono text-[10px] text-[#9b8f80] leading-relaxed">
      Platine {deck} vide — chargez une piste pour voir ses 4 registres et son tempo.
    </p>
  </div>
{/if}

<!-- Tiroir fermé par défaut : rien n'encombre la lecture. -->
<details class="px-2 pb-2 {chargee ? 'mt-auto' : ''}">
  <summary class="font-mono text-[10px] text-[#9b8f80] cursor-pointer whitespace-nowrap" data-testid={`wave-drawer-${deck}`}>DÉTAILS PLATINE {deck}</summary>
  <div class="font-mono text-[10px] text-[#9b8f80] pt-1 flex flex-col gap-0.5">
    <span>tempo fichier : {Math.round(d.baseBpm)} BPM</span>
    <span>vitesse demandée : {d.pitchPercent >= 0 ? '+' : ''}{d.pitchPercent.toFixed(1)} %</span>
    <span>vitesse jouée : ×{(mixerStore.getPlayer(deck)?.rate ?? 1).toFixed(3)}</span>
  </div>
</details>
