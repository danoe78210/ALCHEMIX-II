<script lang="ts">
  // Oracle Créatif IA — grande fenêtre pop-up (Venezia 1889).
  // Composant purement piloté par props : ne connaît ni store, ni IPC, ni Tauri.
  // L'appelant possède l'état (`open`, `loading`, `error`, `suggestions`) et les effets.

  /** Piste de référence (Platine A) telle qu'affichée dans l'en-tête. */
  interface OracleModalReference {
    title: string;
    artist: string;
    camelotKey: string;
    bpm: number;
  }

  /** Une suggestion argumentée de l'Oracle Créatif (même forme que `OracleSuggestion` IPC). */
  interface OracleModalSuggestion {
    trackId: number;
    category: string;
    badgeLabel: string;
    archetype: string;
    roleRef: string;
    roleCandidate: string;
    pitch: string;
    creativityScore: number;
  }

  /** Identité + télémétrie d'un candidat proposé, résolue par l'appelant depuis la bibliothèque. */
  interface OracleModalCandidate {
    title: string;
    artist: string;
    bpm: number;
    camelotKey: string;
    keyLabel?: string;
    tempoLabel?: string;
  }

  type OracleModalSource = 'openrouter' | 'deterministic-fallback';

  interface Props {
    open: boolean;
    reference: OracleModalReference | null;
    suggestions: OracleModalSuggestion[];
    /** Candidats indexés par `trackId` — permet de réafficher l'identité du morceau proposé. */
    candidates?: Record<number, OracleModalCandidate>;
    /** Platine qui recevra le morceau proposé (opposée à la référence). */
    targetDeck?: 'A' | 'B';
    /** Platine portant la référence affichée dans l'en-tête. */
    referenceDeck?: 'A' | 'B';
    source: OracleModalSource;
    loading: boolean;
    error: string | null;
    onClose: () => void;
    onRelance: () => void;
    onConfigure: () => void;
    onSelect: (index: number) => void;
  }

  let {
    open,
    reference,
    suggestions,
    candidates = {},
    targetDeck = 'B',
    referenceDeck = 'A',
    source,
    loading,
    error,
    onClose,
    onRelance,
    onConfigure,
    onSelect,
  }: Props = $props();

  /** Identité affichée en tête de carte : le candidat résolu, sinon un repli neutre. */
  const candidateFor = (trackId: number): OracleModalCandidate | null =>
    candidates[trackId] ?? null;

  const cardTitle = (trackId: number): string => {
    const c = candidateFor(trackId);
    const t = c?.title?.trim();
    return t && t.length > 0 ? t : `Piste #${trackId}`;
  };

  /** Télémétrie compacte sans séparateur orphelin : `128.0 BPM • 8A • ...`. */
  const cardTelemetry = (trackId: number): string => {
    const c = candidateFor(trackId);
    if (!c) return '';
    const parts: string[] = [];
    if (Number.isFinite(c.bpm) && c.bpm > 0) parts.push(`${c.bpm.toFixed(1)} BPM`);
    if (c.camelotKey?.trim()) parts.push(c.camelotKey.trim());
    if (c.keyLabel?.trim()) parts.push(c.keyLabel.trim());
    if (c.tempoLabel?.trim()) parts.push(c.tempoLabel.trim());
    return parts.join(' • ');
  };

  // Badges de catégorie : mêmes teintes que la liste du Beatgrid, dupliquées ici
  // pour rester autonome vis-à-vis de LibraryView (aucun import de store/vue).
  const CATEGORY_CLASSES: Record<string, string> = {
    'club-safe': 'border-[#e0a860]/60 bg-[#b87333]/20 text-[#ffd9a0]',
    'genre-flip': 'border-[#c4b5fd]/60 bg-[#5b21b6]/35 text-[#e9ddff]',
    narrative: 'border-[#34d399]/60 bg-[#065f46]/45 text-[#bbf7d0]',
    wildcard: 'border-[#f9a8d4]/60 bg-[#831843]/45 text-[#ffe0ee]',
  };

  const categoryClass = (category: string): string =>
    CATEGORY_CLASSES[category] ?? 'border-[#b87333]/50 bg-[#b87333]/15 text-[#e0a860]';

  // Référence lisible dans le sous-titre, même si la piste n'est pas encore connue.
  const referenceLine = $derived(
    reference
      ? `${reference.title} — ${reference.artist} • ${reference.camelotKey} • ${reference.bpm} BPM`
      : 'Aucune piste de référence'
  );

  const sourced = $derived(source === 'openrouter');

  let dialogEl = $state<HTMLDivElement | null>(null);

  // À l'ouverture, le focus entre dans la modale : Échap et la tabulation
  // fonctionnent sans exiger un clic préalable sur le panneau.
  $effect(() => {
    if (open) dialogEl?.focus();
  });

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      onClose();
    }
  }

  function handleBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) onClose();
  }
</script>

{#if open}
  <div
    bind:this={dialogEl}
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md"
    role="dialog"
    aria-modal="true"
    aria-labelledby="oracle-creative-title"
    tabindex={-1}
    onclick={handleBackdrop}
    onkeydown={handleKeydown}
  >
    <div class="vz-oracle-panel flex w-[min(92vw,960px)] max-h-[84vh] min-h-0 flex-col overflow-hidden rounded-xl border border-[#665643] bg-[#17120f] shadow-[0_24px_80px_rgba(0,0,0,0.85)]">
      <!-- En-tête fixe : titre, badge de source, référence, actions. -->
      <header class="shrink-0 border-b border-[#665643]/60 bg-[#120d0a] px-6 pt-4 pb-4">
        <div class="flex items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <span class="material-symbols-outlined text-[22px] text-[#edbf7a]" aria-hidden="true">auto_awesome</span>
            <h2 id="oracle-creative-title" class="font-mono text-[17px] font-bold uppercase tracking-widest text-[#edbf7a] whitespace-nowrap">
              Oracle Créatif IA
            </h2>
            <span
              class="shrink-0 rounded-[3px] border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest whitespace-nowrap tabular-nums {sourced
                ? 'border-[#edbf7a]/60 bg-[#edbf7a]/10 text-[#edbf7a]'
                : 'border-[#665643] bg-[#2b231d]/60 text-[#cdbfa6]'}"
            >
              {sourced ? 'DeepSeek V4.1' : 'Mode hors-ligne'}
            </span>
          </div>

          <div class="flex shrink-0 items-center gap-2">
            <button
              type="button"
              class="vz-btn h-9 gap-1.5 px-3 font-mono text-xs font-bold uppercase tracking-widest whitespace-nowrap text-[#e0a860] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
              title="Relancer l'analyse créative"
              disabled={loading}
              onclick={onRelance}
            >
              <span class="material-symbols-outlined text-[16px]" aria-hidden="true">refresh</span>
              Relancer
            </button>
            <button
              type="button"
              class="vz-btn h-9 gap-1.5 px-3 font-mono text-xs font-bold uppercase tracking-widest whitespace-nowrap text-[#cdbfa6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
              title="Configurer l'IA OpenRouter"
              onclick={onConfigure}
            >
              <span class="material-symbols-outlined text-[16px]" aria-hidden="true">tune</span>
              Config IA
            </button>
            <button
              type="button"
              class="vz-btn h-9 w-9 justify-center text-[#cdbfa6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
              aria-label="Fermer l'Oracle Créatif"
              title="Fermer (Échap)"
              onclick={onClose}
            >
              <span class="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
            </button>
          </div>
        </div>

        <p class="mt-2 text-[13px] leading-snug text-[#ecd9ad]">
          Référence (Platine {referenceDeck}) : <span class="font-semibold text-[#f3e3bf]">{referenceLine}</span>
        </p>
      </header>

      <!-- Zone centrale défilante : hauteur = 84vh − en-tête (flex-1 min-h-0). -->
      <div class="vz-oracle-scroll min-h-0 flex-1 overflow-y-auto px-6 py-6">
        {#if loading}
          <div class="flex min-h-[240px] flex-col items-center justify-center gap-3 text-center" role="status" aria-live="polite">
            <span class="material-symbols-outlined animate-spin text-[30px] text-[#edbf7a]" aria-hidden="true">progress_activity</span>
            <span class="text-[14px] font-medium text-[#ecd9ad]">Analyse créative DeepSeek V4.1 en cours…</span>
            <span class="font-mono text-[11px] uppercase tracking-widest text-[#8f8271] whitespace-nowrap">Sélection des duos compatibles</span>
          </div>
        {:else if error}
          <div class="flex flex-col gap-4 rounded-lg border border-red-500/45 bg-red-500/10 px-4 py-4" role="alert">
            <div class="flex items-start gap-2">
              <span class="material-symbols-outlined text-[18px] text-[#ffb4ab]" aria-hidden="true">error</span>
              <div class="flex min-w-0 flex-col gap-1">
                <span class="font-mono text-[11px] font-bold uppercase tracking-widest text-[#ffb4ab] whitespace-nowrap">Analyse interrompue</span>
                <span class="text-[13px] leading-relaxed text-[#f3d9d4]">{error}</span>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                class="vz-btn h-9 gap-1.5 px-3 font-mono text-xs font-bold uppercase tracking-widest whitespace-nowrap text-[#120d0a] bg-gradient-to-b from-[#edbf7a] to-[#9a6f2f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
                onclick={onRelance}
              >
                <span class="material-symbols-outlined text-[16px]" aria-hidden="true">refresh</span>
                Réessayer
              </button>
              <button
                type="button"
                class="vz-btn h-9 gap-1.5 px-3 font-mono text-xs font-bold uppercase tracking-widest whitespace-nowrap text-[#e0a860] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
                onclick={onConfigure}
              >
                <span class="material-symbols-outlined text-[16px]" aria-hidden="true">settings</span>
                Configurer OpenRouter
              </button>
            </div>
          </div>
        {:else if suggestions.length === 0}
          <div class="flex min-h-[240px] flex-col items-center justify-center gap-2 text-center">
            <span class="material-symbols-outlined text-[26px] text-[#8f8271]" aria-hidden="true">music_off</span>
            <span class="text-[14px] text-[#cdbfa6]">Aucun duo proposé pour cette piste</span>
          </div>
        {:else}
          <ul class="flex flex-col gap-3">
            {#each suggestions as suggestion, index (suggestion.trackId + '-' + index)}
              <li class="rounded-lg border border-[#665643]/70 bg-[#120d0a] px-4 py-3 shadow-[inset_0_1px_0_rgba(237,191,122,0.08)]">
                <!-- Étage 1 : identité du morceau proposé + action de chargement -->
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0 flex-1">
                    <p class="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[15.5px] leading-snug font-bold text-[#f3ece4]">
                      <span class="font-mono text-[13px] font-bold tabular-nums text-[#c8b8a6]">#{index + 1}</span>
                      <span aria-hidden="true" class="text-[#8f8271]">•</span>
                      <span class="min-w-0 truncate">{cardTitle(suggestion.trackId)}</span>
                      <span class="font-normal text-[#c8b8a6]">—</span>
                      <span class="min-w-0 truncate">{candidateFor(suggestion.trackId)?.artist || 'Artiste inconnu'}</span>
                    </p>
                    {#if cardTelemetry(suggestion.trackId)}
                      <p class="mt-0.5 font-mono text-[12.5px] tabular-nums text-[#c8b8a6]">
                        {cardTelemetry(suggestion.trackId)}
                      </p>
                    {/if}
                  </div>

                  <div class="flex shrink-0 items-center gap-2">
                    <div class="flex shrink-0 items-baseline gap-1 rounded-[3px] border border-[#10b981]/45 bg-[#10b981]/10 px-2 py-0.5">
                      <span class="font-mono text-[9px] uppercase tracking-widest text-[#7ee2b8] whitespace-nowrap">Créativité</span>
                      <span class="font-mono text-[14px] font-bold tabular-nums text-[#10b981]">{suggestion.creativityScore}</span>
                    </div>
                    <button
                      type="button"
                      class="inline-flex h-9 items-center gap-1.5 rounded-[3px] border border-[#edbf7a] bg-[#edbf7a] px-3.5 font-mono text-xs font-bold uppercase tracking-wider whitespace-nowrap text-[#120d0a] shadow-[0_2px_6px_rgba(0,0,0,0.6)] transition-colors hover:bg-[#ffddb0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffddb0]"
                      aria-label={`Charger ${cardTitle(suggestion.trackId)} sur la platine ${targetDeck}`}
                      title={`Charger sur la platine ${targetDeck}`}
                      onclick={() => onSelect(index)}
                    >
                      <span class="material-symbols-outlined text-[16px]" aria-hidden="true">playlist_add</span>
                      Charger sur {targetDeck} →
                    </button>
                  </div>
                </div>

                <!-- Étage 2 : catégorie, archétype et rôles A/B sur une seule ligne -->
                <div class="mt-2.5 flex flex-wrap items-center gap-2">
                  <span class="shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest whitespace-nowrap {categoryClass(suggestion.category)}">
                    {suggestion.badgeLabel || suggestion.category}
                  </span>
                  <span class="font-mono text-[10px] uppercase tracking-widest text-[#cdbfa6] whitespace-nowrap">{suggestion.archetype}</span>
                  <span class="rounded-[2px] border border-[#10b981]/60 bg-[#10b981]/15 px-2 py-0.5 font-mono text-xs font-bold whitespace-nowrap text-[#a7f3d0]">
                    A • {suggestion.roleRef}
                  </span>
                  <span class="rounded-[2px] border border-[#3b82f6]/60 bg-[#3b82f6]/15 px-2 py-0.5 font-mono text-xs font-bold whitespace-nowrap text-[#bfdbfe]">
                    B • {suggestion.roleCandidate}
                  </span>
                </div>

                <!-- Étage 3 : argumentaire, séparé de l'en-tête -->
                <p class="mt-2.5 border-t border-[#4f4539]/40 pt-2.5 text-[13.5px] leading-relaxed text-[#e5d8c8]">{suggestion.pitch}</p>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .vz-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border-radius: 3px;
    background: linear-gradient(180deg, #2b231d 0%, #17120e 100%);
    border: 1px solid #665643;
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.32), 0 2px 4px rgba(0, 0, 0, 0.75);
    transition: transform 0.05s ease, filter 0.1s ease;
    cursor: pointer;
  }
  .vz-btn:hover:not(:disabled) { filter: brightness(1.12); }
  .vz-btn:active { transform: translateY(1px); }
  .vz-btn:disabled { opacity: 0.45; cursor: not-allowed; filter: saturate(0.4); }

  /* Rail de défilement sombre, jamais la scrollbar native claire. */
  .vz-oracle-scroll {
    scrollbar-width: thin;
    scrollbar-color: #665643 #0f0b09;
  }
  .vz-oracle-scroll::-webkit-scrollbar { width: 10px; }
  .vz-oracle-scroll::-webkit-scrollbar-track { background: #0f0b09; }
  .vz-oracle-scroll::-webkit-scrollbar-thumb { background: #665643; border-radius: 5px; }
  .vz-oracle-scroll::-webkit-scrollbar-thumb:hover { background: #8c6d3f; }
</style>