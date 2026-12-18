<script lang="ts">
  // ALC-270 / OpenRouter : configuration de l'IA Chef d'Orchestre (Venezia 1889).
  // Modale ouverte à la demande (bouton de configuration du Beatgrid, ou GÉNÉRER IA sans clé).
  // Aucune popup au démarrage : le mode hors-ligne est un choix explicite et silencieux.
  // La clé saisie reste LOCALE au composant (type=password), n'est jamais stockée dans le store
  // ni journalisée, et n'est transmise qu'à `save_chef_ai_config`.

  import { DEFAULT_CHEF_AI_MODEL } from '$lib/ipc/client';
  import {
    chefAiState,
    closeChefAiModal,
    persistChefAiConfig,
    runChefAiConnectionTest,
  } from '$lib/stores/chefAi.svelte';

  let keyDraft = $state('');
  let modelDraft = $state(DEFAULT_CHEF_AI_MODEL);
  let modeDraft = $state<'openrouter' | 'offline'>('openrouter');

  // Resynchronise les brouillons à chaque ouverture (jamais la clé).
  $effect(() => {
    if (!chefAiState.open) return;
    modelDraft = chefAiState.model || DEFAULT_CHEF_AI_MODEL;
    modeDraft = chefAiState.mode;
    keyDraft = '';
  });

  const busy = $derived(chefAiState.testing || chefAiState.saving);
  const offline = $derived(modeDraft === 'offline');

  // Pastille d'état en direct : suit le mode brouillon et la clé réellement enregistrée.
  const statusPill = $derived.by(() => {
    if (modeDraft === 'offline') {
      return {
        dot: '○',
        label: 'MODE HORS-LIGNE',
        tone: 'text-[#b8a68a] border-[#4f4539] bg-[#120d0a]',
      };
    }
    if (chefAiState.configured) {
      return {
        dot: '●',
        label: 'OPENROUTER ACTIF',
        tone: 'text-[#34d399] border-[#10b981]/55 bg-[#10b981]/10',
      };
    }
    return {
      dot: '●',
      label: 'CLÉ REQUISE',
      tone: 'text-[#f0cf8d] border-[#e0a860]/55 bg-[#e0a860]/10',
    };
  });

  // Changements non enregistrés : clé saisie, modèle édité ou mode changé.
  const dirty = $derived(
    keyDraft.trim().length > 0 ||
      modelDraft !== chefAiState.model ||
      modeDraft !== chefAiState.mode
  );

  interface TestView {
    label: string;
    icon: string;
    tone: string;
  }

  const testView = $derived.by((): TestView | null => {
    const s = chefAiState.testStatus;
    if (!s) return null;
    switch (s) {
      case 'ok':
        return { label: 'Connexion réussie', icon: 'task_alt', tone: 'text-emerald-300 border-emerald-500/45 bg-emerald-500/10' };
      case 'invalid_key':
        return { label: 'Clé invalide', icon: 'key_off', tone: 'text-[#ffb4ab] border-red-500/45 bg-red-500/10' };
      case 'unknown_model':
        return { label: 'Modèle inconnu', icon: 'help', tone: 'text-[#f0cf8d] border-[#e0a860]/50 bg-[#e0a860]/10' };
      case 'not_configured':
        return {
          label: offline ? 'Mode hors-ligne actif — aucun appel réseau' : 'Aucune clé enregistrée',
          icon: 'power_settings_new',
          tone: 'text-[#f0cf8d] border-[#e0a860]/50 bg-[#e0a860]/10',
        };
      case 'network':
        return { label: 'Réseau indisponible', icon: 'cloud_off', tone: 'text-[#ffb4ab] border-red-500/45 bg-red-500/10' };
      case 'insufficient_credits':
        return { label: 'Crédits insuffisants', icon: 'account_balance_wallet', tone: 'text-[#ffb4ab] border-red-500/45 bg-red-500/10' };
      case 'rate_limited':
        return { label: 'Débit limité — réessayer', icon: 'hourglass_top', tone: 'text-[#f0cf8d] border-[#e0a860]/50 bg-[#e0a860]/10' };
      default:
        return { label: 'Erreur HTTP', icon: 'error', tone: 'text-[#ffb4ab] border-red-500/45 bg-red-500/10' };
    }
  });

  async function tester() {
    await runChefAiConnectionTest(keyDraft, modelDraft, modeDraft);
    if (!chefAiState.error) keyDraft = '';
  }

  async function enregistrer() {
    const ok = await persistChefAiConfig(keyDraft, modelDraft, modeDraft);
    if (ok) {
      keyDraft = '';
      closeChefAiModal();
    }
  }
</script>

{#if chefAiState.open}
  <div
    class="fixed inset-0 z-[100] flex h-screen w-screen items-center justify-center overflow-hidden bg-black/60 p-4 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    aria-labelledby="chef-ai-title"
    tabindex={-1}
    onclick={(e) => { if (e.target === e.currentTarget && !busy) closeChefAiModal(); }}
    onkeydown={(e) => { if (e.key === 'Escape' && !busy) closeChefAiModal(); }}
  >
    <div class="vz-modal-panel w-[580px] max-w-[94vw] max-h-[92vh] overflow-y-auto rounded-xl border border-[#4f4539] bg-[#17120f] p-5 shadow-2xl">
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-[#4f4539]/70 pb-3">
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <span id="chef-ai-title" class="flex items-center gap-2 font-mono text-[13px] font-bold uppercase tracking-widest text-[#edbf7a] whitespace-nowrap">
            <span class="material-symbols-outlined text-[18px]" aria-hidden="true">smart_toy</span>
            IA Chef d'Orchestre
          </span>
          <span
            class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[12px] font-bold uppercase tracking-wider tabular-nums whitespace-nowrap {statusPill.tone}"
            role="status"
            aria-live="polite"
          >
            <span aria-hidden="true">{statusPill.dot}</span>{statusPill.label}
          </span>
        </div>
        <button
          type="button"
          class="venezia-key h-8 w-8 text-[13px] text-[#cdbfa6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
          aria-label="Fermer la configuration OpenRouter"
          disabled={busy}
          onclick={closeChefAiModal}
        ><span class="material-symbols-outlined text-[16px]" aria-hidden="true">close</span></button>
      </div>

      <p class="mt-3 font-mono text-[13px] leading-relaxed text-[#e8d6b0]">
        Modèle <span class="font-bold text-[#edbf7a] whitespace-nowrap">DeepSeek V4 Flash</span> via l'API
        OpenRouter. En mode hors-ligne, la partition est générée localement par le repli
        déterministe (aucun appel réseau).
      </p>

      <!-- Clé API : type=password uniquement, valeur jamais conservée hors de ce champ. -->
      <label class="mt-4 flex flex-col gap-1.5" for="chef-ai-key">
        <span class="flex flex-wrap items-center gap-x-2 font-mono text-[12px] font-bold uppercase tracking-wider text-[#cdbfa6] whitespace-nowrap">
          <span class="material-symbols-outlined text-[15px]" aria-hidden="true">key</span>
          Clé API OpenRouter
          {#if chefAiState.configured}
            <span class="tabular-nums text-[#edbf7a] whitespace-nowrap">• enregistrée {chefAiState.keyHint ?? '••••'}</span>
          {:else}
            <span class="text-[#a89880] whitespace-nowrap">• non configurée</span>
          {/if}
        </span>
        <input
          id="chef-ai-key"
          type="password"
          class="h-10 w-full rounded border border-[#4f4539] bg-[#0f0b09] px-3 font-mono text-[13px] text-[#e8d6b0] placeholder:text-[#8f8271] autofill:bg-[#0f0b09] focus-visible:border-[#edbf7a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#edbf7a]"
          placeholder={chefAiState.configured ? 'Laisser vide pour conserver la clé enregistrée' : 'sk-or-…'}
          autocomplete="off"
          spellcheck="false"
          bind:value={keyDraft}
        />
      </label>

      <div class="mt-3 grid grid-cols-[1fr_auto] items-end gap-2">
        <label class="flex min-w-0 flex-col gap-1.5" for="chef-ai-model">
          <span class="font-mono text-[12px] font-bold uppercase tracking-wider text-[#cdbfa6] whitespace-nowrap">Modèle</span>
          <input
            id="chef-ai-model"
            type="text"
            class="h-10 w-full rounded border border-[#4f4539] bg-[#0f0b09] px-3 font-mono text-[13px] text-[#e8d6b0] focus-visible:border-[#edbf7a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#edbf7a]"
            list="chef-ai-models"
            autocomplete="off"
            spellcheck="false"
            bind:value={modelDraft}
          />
          <datalist id="chef-ai-models">
            <option value="deepseek/deepseek-v4.1-flash"></option>
          </datalist>
        </label>
        <button
          type="button"
          class="venezia-key h-10 gap-1.5 px-3 font-mono text-[12px] font-bold uppercase tracking-wider text-[#edbf7a] whitespace-nowrap tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
          title="Revenir au modèle par défaut"
          disabled={busy}
          onclick={() => (modelDraft = DEFAULT_CHEF_AI_MODEL)}
        ><span class="material-symbols-outlined text-[16px]" aria-hidden="true">restart_alt</span>Défaut</button>
      </div>
      <p class="mt-1 font-mono text-[12px] uppercase tracking-wider text-[#a89880] whitespace-nowrap">Défaut : deepseek/deepseek-v4.1-flash</p>

      <!-- Contrôle segmenté du mode : deux choix explicites, écrits dans `modeDraft`. -->
      <div class="mt-4 rounded-lg border border-[#4f4539] bg-[#120d0a] p-1.5">
        <span class="mb-1.5 block px-1 font-mono text-[12px] font-bold uppercase tracking-wider text-[#a89880] whitespace-nowrap">Mode de génération</span>
        <div role="radiogroup" aria-label="Mode de génération de la partition" class="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            role="radio"
            aria-checked={modeDraft === 'openrouter'}
            class="flex h-11 items-center justify-center gap-2 rounded px-2 font-mono text-[12px] font-bold uppercase tracking-wide whitespace-nowrap tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a] {modeDraft === 'openrouter' ? 'border border-[#edbf7a] bg-gradient-to-b from-[#edbf7a] to-[#b0802f] text-[#120d0a] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]' : 'border border-[#4f4539] bg-[#17120f] text-[#cdbfa6] hover:text-[#e8d6b0]'}"
            disabled={busy}
            onclick={() => (modeDraft = 'openrouter')}
          >
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">cloud_done</span>
            OPENROUTER • IA EN LIGNE
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={modeDraft === 'offline'}
            class="flex h-11 items-center justify-center gap-2 rounded px-2 font-mono text-[12px] font-bold uppercase tracking-wide whitespace-nowrap tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a] {modeDraft === 'offline' ? 'border border-[#edbf7a] bg-gradient-to-b from-[#edbf7a] to-[#b0802f] text-[#120d0a] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]' : 'border border-[#4f4539] bg-[#17120f] text-[#cdbfa6] hover:text-[#e8d6b0]'}"
            disabled={busy}
            onclick={() => (modeDraft = 'offline')}
          >
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">wifi_off</span>
            HORS-LIGNE • DÉTERMINISTE
          </button>
        </div>
        <p class="mt-2 px-1 font-mono text-[12px] leading-relaxed text-[#a89880]">
          En ligne, l'Oracle interroge OpenRouter. Hors-ligne, tout est calculé localement — aucun appel réseau.
        </p>
      </div>

      {#if chefAiState.error}
        <div class="mt-3 flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2">
          <span class="material-symbols-outlined text-[16px] text-[#ffb4ab]" aria-hidden="true">error</span>
          <span class="font-mono text-[12px] font-bold uppercase tracking-wider text-[#ffb4ab]">{chefAiState.error}</span>
        </div>
      {/if}

      {#if testView}
        <div class="mt-3 flex items-start gap-2 rounded border px-3 py-2 {testView.tone}" role="status" aria-live="polite">
          <span class="material-symbols-outlined text-[16px]" aria-hidden="true">{testView.icon}</span>
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="font-mono text-[12px] font-bold uppercase tracking-wider whitespace-nowrap">{testView.label}</span>
            {#if chefAiState.testResult?.message}
              <span class="font-mono text-[12px] leading-snug text-[#e8d6b0]/90">{chefAiState.testResult.message}</span>
            {/if}
          </div>
        </div>
      {/if}

      <!-- Pied d'action : test réel à gauche, action principale sans état grisé ambigu à droite. -->
      <div class="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#4f4539]/70 pt-4">
        <button
          type="button"
          class="venezia-key h-11 gap-2 px-4 font-mono text-[12px] font-bold uppercase tracking-wider text-[#edbf7a] whitespace-nowrap tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
          disabled={busy}
          onclick={() => void tester()}
        >
          <span class="material-symbols-outlined text-[17px]" aria-hidden="true">{chefAiState.testing ? 'progress_activity' : 'network_check'}</span>
          {chefAiState.testing ? 'TEST EN COURS…' : 'TESTER LA CONNEXION'}
        </button>

        {#if dirty}
          <button
            type="button"
            class="venezia-key h-11 gap-2 px-4 font-mono text-[12px] font-bold uppercase tracking-wider text-[#120d0a] bg-gradient-to-b from-[#edbf7a] to-[#b0802f] whitespace-nowrap tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
            disabled={busy}
            onclick={() => void enregistrer()}
          >
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">{chefAiState.saving ? 'progress_activity' : 'save'}</span>
            {chefAiState.saving ? 'ENREGISTREMENT…' : 'ENREGISTRER & FERMER'}
          </button>
        {:else}
          <button
            type="button"
            class="venezia-key h-11 gap-2 px-4 font-mono text-[12px] font-bold uppercase tracking-wider text-[#120d0a] bg-gradient-to-b from-[#10b981] to-[#047857] whitespace-nowrap tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#edbf7a]"
            disabled={busy}
            onclick={closeChefAiModal}
          >
            <span class="material-symbols-outlined text-[17px]" aria-hidden="true">check_circle</span>
            TERMINÉ • FERMER
          </button>
        {/if}
      </div>
      <p class="mt-2 font-mono text-[12px] uppercase tracking-wider text-[#a89880]">
        Le test enregistre d'abord la configuration courante.
      </p>
    </div>
  </div>
{/if}

<style>
  .venezia-key {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border-radius: 3px;
    background: linear-gradient(180deg, var(--vz-key-top) 0%, var(--vz-key-bottom) 100%);
    border: 1px solid var(--vz-key-edge);
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.32), 0 2px 4px rgba(0, 0, 0, 0.75);
    transition: transform 0.05s ease, filter 0.1s ease;
    cursor: pointer;
  }
  .venezia-key:hover:not(:disabled) { filter: brightness(1.1); }
  .venezia-key:active { transform: translateY(1px); }
  .venezia-key:disabled { opacity: 0.45; cursor: not-allowed; filter: saturate(0.4); }

  /* Zone défilante éventuelle : rail sombre, jamais la scrollbar native blanche. */
  .vz-modal-panel {
    scrollbar-width: thin;
    scrollbar-color: var(--vz-key-edge) var(--vz-well);
  }
  .vz-modal-panel::-webkit-scrollbar { width: 8px; }
  .vz-modal-panel::-webkit-scrollbar-track { background: var(--vz-well); }
  .vz-modal-panel::-webkit-scrollbar-thumb { background: var(--vz-key-edge); border-radius: 4px; }
  .vz-modal-panel::-webkit-scrollbar-thumb:hover { background: #8c6d3f; }
</style>