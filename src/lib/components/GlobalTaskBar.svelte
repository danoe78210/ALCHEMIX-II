<script lang="ts">
  // ALC-301 — Fil de Laiton & cartouche de tâches : affichage GLOBAL de l'avancement des tâches
  // longues (Analyse MIR, Extraction Stems HTDemucs, Chef d'Orchestre IA, Oracle Créatif IA,
  // Import de dossier). Monté dans l'en-tête : aucune modification de la logique métier.
  //
  // · Fil de Laiton — 3 px, `position:absolute` collé sous la barre d'en-tête : jamais de décalage
  //   de mise en page, il est simplement invisible (`opacity:0`) quand rien ne tourne.
  //   Progression déterminée → remplissage `{progress}%` (couleur d'accent) ; indéterminée →
  //   balayage lumineux CSS pur (`@keyframes`, aucune boucle `requestAnimationFrame`).
  // · Cartouche compact — `h-7`, `tabular-nums`, `whitespace-nowrap` : icône Material, libellé
  //   court, pourcentage ou compteur `mm:ss`, pastille `+n` si plusieurs tâches tournent.
  //   Il n'est monté QUE s'il y a une tâche : aucune place réservée, donc zéro décalage au repos.
  import { mixerStore, type DeckId } from '$lib/stores/mixer.svelte';
  import { taskProgressStore } from '$lib/stores/taskProgress.svelte';
  import {
    formatElapsed,
    formatPercent,
    parallelExtraCount,
    tasksTitle,
    type TaskAccent,
  } from '$lib/utils/taskProgress';

  const DECKS: DeckId[] = ['A', 'B'];

  /** Couleur du Fil de Laiton selon l'accent de la tâche principale. */
  const ACCENT_COLORS: Record<TaskAccent, string> = {
    gold: '#edbf7a',
    deckA: '#10b981',
    deckB: '#3b82f6',
  };

  const primary = $derived(taskProgressStore.primaryTask);
  const activeCount = $derived(taskProgressStore.count);
  const extraCount = $derived(parallelExtraCount(taskProgressStore.activeTasks));
  const percentLabel = $derived(primary ? formatPercent(primary.progress) : null);

  // Horloge du compteur `mm:ss` : un seul intervalle d'une seconde, uniquement tant qu'une tâche
  // indéterminée est affichée (aucun `requestAnimationFrame`, aucune boucle à vide).
  let nowMs = $state(Date.now());
  $effect(() => {
    const needsClock = !!primary && primary.progress === null;
    if (!needsClock) return;
    nowMs = Date.now();
    const timer = window.setInterval(() => (nowMs = Date.now()), 1000);
    return () => window.clearInterval(timer);
  });

  // ── Pont depuis l'état des platines ──────────────────────────────────────────────────────────
  // Analyse MIR (indéterminée, un indicateur par platine) et Extraction Stems HTDemucs (avec le
  // pourcentage RÉEL `deck.stemsProgress`, donc lisible même tiroir Stems replié). Le contrat des
  // platines n'est pas touché : on MIROITE un état déjà réactif. `syncMirror` lit la liste hors
  // suivi (`untrack`) : cet effet ne dépend QUE des platines — aucune boucle de réactivité.
  $effect(() => {
    for (const id of DECKS) {
      const deck = mixerStore.getDeck(id);
      const accent: TaskAccent = id === 'A' ? 'deckA' : 'deckB';
      taskProgressStore.syncMirror(`mir-${id}`, !!deck.isAnalyzing, {
        label: `Analyse MIR • ${id}`,
        accent,
        progress: null,
      });
      taskProgressStore.syncMirror(`stems-${id}`, deck.stemsStatus === 'separating', {
        label: `Stems ${id}`,
        accent,
        progress: deck.stemsProgress,
      });
    }
  });
</script>

{#if primary}
  <!-- Cartouche compact (monté seulement s'il y a une tâche : zéro décalage de layout au repos) -->
  <div
    class="vz-task-cart"
    role="status"
    aria-live="polite"
    aria-label={tasksTitle(taskProgressStore.activeTasks)}
    title={tasksTitle(taskProgressStore.activeTasks)}
  >
    <span class="material-symbols-outlined vz-task-ico" aria-hidden="true">progress_activity</span>
    <span class="vz-task-label">{primary.label}</span>
    {#if percentLabel}
      <span class="vz-task-value tabular-nums">{percentLabel}</span>
    {:else}
      <span class="vz-task-value tabular-nums">{formatElapsed(primary.startedAt, nowMs)}</span>
    {/if}
    {#if activeCount > 1}
      <span class="vz-task-more tabular-nums" title={tasksTitle(taskProgressStore.activeTasks)}>+{extraCount}</span>
    {/if}
  </div>
{/if}

<!-- Fil de Laiton : 3 px collés sous la barre d'en-tête (absolu → jamais de décalage) -->
<div class="vz-task-wire" class:on={!!primary} aria-hidden="true">
  {#if primary}
    {#if primary.progress !== null}
      <div
        class="vz-task-fill"
        style="width:{primary.progress}%;background:{ACCENT_COLORS[primary.accent]};box-shadow:0 0 8px {ACCENT_COLORS[primary.accent]};"
      ></div>
    {:else}
      <div class="vz-task-sweep" style="background:linear-gradient(90deg, transparent, {ACCENT_COLORS[primary.accent]}, transparent);"></div>
    {/if}
  {/if}
</div>

<style>
  /* ── Cartouche de tâche ─────────────────────────────────────────────────────────────────────── */
  .vz-task-cart {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 1.75rem; /* h-7 */
    padding: 0 10px; /* px-2.5 */
    border: 1px solid rgba(237, 191, 122, 0.6);
    border-radius: 4px;
    background: #201a17;
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.22), 0 0 10px rgba(237, 191, 122, 0.22), 0 1px 4px rgba(0, 0, 0, 0.7);
    animation: vz-task-appear 160ms ease-out;
  }
  @keyframes vz-task-appear {
    from { opacity: 0; transform: translateY(-2px); }
    to { opacity: 1; transform: none; }
  }
  .vz-task-ico {
    font-size: 14px;
    color: #edbf7a;
    flex: 0 0 auto;
    animation: vz-task-spin 1.6s linear infinite;
  }
  @keyframes vz-task-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  .vz-task-label {
    font-family: ui-monospace, monospace;
    font-size: 11px; /* text-xs */
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #ecd9ad;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 14rem;
    flex: 0 1 auto;
  }
  .vz-task-value {
    font-family: ui-monospace, monospace;
    font-size: 12px; /* text-xs */
    font-weight: 700;
    color: #edbf7a;
    white-space: nowrap;
    flex: 0 0 auto;
  }
  .vz-task-more {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 15px;
    padding: 0 3px;
    border: 1px solid rgba(237, 191, 122, 0.5);
    border-radius: 8px;
    background: rgba(237, 191, 122, 0.14);
    font-family: ui-monospace, monospace;
    font-size: 9px;
    font-weight: 700;
    color: #edbf7a;
    flex: 0 0 auto;
  }

  /* ── Fil de Laiton ─────────────────────────────────────────────────────────────────────────── */
  /* ALC-304 : le fil occupe TOUTE la largeur du bandeau, au-dessus de son contenu, et reste
     repérable même à 0 % grâce à son liseré laiton ; il porte une lueur dorée de 8 px. */
  .vz-task-wire {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 3px;
    border-radius: 2px;
    overflow: hidden;
    opacity: 0;
    transition: opacity 240ms ease;
    pointer-events: none;
    z-index: 40;
  }
  .vz-task-wire.on { opacity: 1; }
  .vz-task-wire::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 2px;
    border: 1px solid rgba(237, 191, 122, 0.35);
    background: rgba(15, 11, 9, 0.85);
  }
  .vz-task-fill {
    position: relative;
    height: 100%;
    border-radius: 2px;
    transition: width 320ms ease;
    box-shadow: 0 0 8px rgba(237, 191, 122, 0.75);
  }
  .vz-task-sweep {
    position: relative;
    width: 35%;
    height: 100%;
    animation: vz-task-sweep 1.5s linear infinite;
    filter: drop-shadow(0 0 6px rgba(237, 191, 122, 0.85));
  }
  @keyframes vz-task-sweep {
    from { transform: translateX(-110%); }
    to { transform: translateX(360%); }
  }

  /* Mouvement réduit : balayage et rotations figés, remplissage sans transition. */
  @media (prefers-reduced-motion: reduce) {
    .vz-task-ico { animation: none; }
    .vz-task-sweep { animation: none; width: 100%; opacity: 0.35; }
    .vz-task-fill { transition: none; }
    .vz-task-cart { animation: none; }
  }
</style>
