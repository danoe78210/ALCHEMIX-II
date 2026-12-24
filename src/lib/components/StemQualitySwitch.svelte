<script lang="ts">
  /**
   * ALC-415 — **sélecteur de qualité des stems** du tiroir STEMS IA : `STD` (HTDemucs local) ou
   * `STUDIO` (MDX-Net + ensembling pondéré). Contrôle compact de la charte Venezia 1889 : icônes
   * Material Symbols uniquement, `whitespace-nowrap`, chiffres en `tabular-nums`.
   *
   * Trois états utiles y sont réunis :
   * - `STUDIO` demandé sans modèle installé → bouton inline `TÉLÉCHARGER MODÈLE (67 MO)` qui devient une
   *   barre de progression dorée pendant le téléchargement, puis bascule le mode en Studio ;
   * - la platine joue encore une séparation STANDARD alors que Studio est actif → `AFFINER VOIX` ;
   * - un échec de téléchargement se dit en clair, jamais en silence.
   */
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import { STEM_QUALITY_LABELS, mdxDownloadLabel } from '$lib/utils/stemQuality';
  // ALC-415 : crédit licence MIT du modèle MDX-Net / UVR (registre tiers — source unique du crédit).
  import { thirdPartyLicenseById } from '$lib/data/thirdPartyLicenses';
  import VzTip from '$lib/components/VzTip.svelte';

  interface Props {
    deckId: 'A' | 'B';
    accent?: 'emerald' | 'blue';
  }

  let { deckId, accent = 'emerald' }: Props = $props();

  /** Crédit licence du composant tiers, composé depuis le REGISTRE (jamais dupliqué en dur). */
  const license = thirdPartyLicenseById('mdx-net-uvr');
  const downloadTip = license
    ? `Télécharger ${license.name} (~66,8 Mo) — publié sous licence ${license.license} par ${license.authors}. ${license.notice}`
    : 'Télécharger le modèle vocal MDX-Net (~66,8 Mo) — calcul 100 % local ensuite';

  const mode = $derived(mixerStore.stemQualityMode);
  const installed = $derived(mixerStore.mdxModelInstalled);
  const downloading = $derived(mixerStore.mdxDownloadStatus === 'downloading');
  const progress = $derived(mixerStore.mdxDownloadProgress);
  const needsModel = $derived(mixerStore.stemQualityNeedsModel);
  const deckStatus = $derived(mixerStore.getDeck(deckId).stemsStatus);
  const alreadyStudio = $derived(mixerStore.deckStemsAreStudio(deckId));
  /** AFFINER VOIX : Studio effectif + modèle installé + stems prêts mais encore en cache standard. */
  const canRefine = $derived(
    mixerStore.effectiveStemQualityMode === 'studio' && installed && deckStatus === 'ready' && !alreadyStudio
  );
  const errorText = $derived(mixerStore.mdxDownloadStatus === 'error' ? mixerStore.mdxDownloadError : null);
</script>

<div class="vz-quality" data-accent={accent} role="group" aria-label="Qualité de séparation des stems">
  <div class="vz-q-seg" role="radiogroup" aria-label="Qualité de séparation">
    <button
      type="button"
      role="radio"
      aria-checked={mode === 'standard'}
      class="vz-q-btn"
      class:on={mode === 'standard'}
      data-testid={`stem-quality-std-${deckId}`}
      title={STEM_QUALITY_LABELS.standard.full}
      onclick={() => mixerStore.setStemQualityMode('standard')}>STD</button
    >
    <button
      type="button"
      role="radio"
      aria-checked={mode === 'studio'}
      class="vz-q-btn"
      class:on={mode === 'studio'}
      data-testid={`stem-quality-studio-${deckId}`}
      title={installed
        ? STEM_QUALITY_LABELS.studio.full
        : 'Studio — modèle vocal MDX-Net requis (~66,8 Mo, licence MIT)'}
      onclick={() => mixerStore.setStemQualityMode('studio')}>STUDIO</button
    >
  </div>

  {#if needsModel}
    {#if downloading}
      <div
        class="vz-q-prog"
        role="progressbar"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={progress}
        data-testid={`mdx-download-progress-${deckId}`}
        title={mdxDownloadLabel('downloading', progress)}
      >
        <span class="vz-q-bar" style="width:{Math.max(0, Math.min(100, progress))}%"></span>
        <span class="vz-q-pct">{progress}%</span>
      </div>
    {:else}
      <VzTip text={downloadTip}>
        <button
          type="button"
          class="vz-q-dl"
          data-testid={`mdx-download-${deckId}`}
          title={errorText ?? mdxDownloadLabel('idle', 0)}
          onclick={() => void mixerStore.installMdxVocalModel()}
        >
          <span class="material-symbols-outlined" aria-hidden="true">download</span>
          <span>{errorText ? mdxDownloadLabel('error', 0) : mdxDownloadLabel('idle', 0)}</span>
        </button>
      </VzTip>
    {/if}
  {/if}

  {#if canRefine}
    <VzTip text="Ré-extrait cette piste en Mode STUDIO (MDX-Net + ensembling) — la voix est affinée">
      <button
        type="button"
        class="vz-q-refine"
        data-testid={`stem-refine-${deckId}`}
        onclick={() => void mixerStore.reextractDeckStemsStudio(deckId)}
      >
        <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
        <span>AFFINER VOIX</span>
      </button>
    </VzTip>
  {/if}
</div>

<style>
  .vz-quality {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    white-space: nowrap;
    font-family: var(--font-label-sm, ui-monospace, monospace);
  }
  .vz-q-seg {
    display: flex;
    align-items: stretch;
    flex: none;
    border: 1px solid #665643;
    border-radius: var(--vz-radius, 6px);
    overflow: hidden;
    background: linear-gradient(180deg, #1a1410, #120d0a);
  }
  .vz-q-btn {
    appearance: none;
    border: 0;
    padding: 2px 7px;
    height: 18px;
    line-height: 1;
    background: transparent;
    color: #b8a68a;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    transition: filter 140ms var(--vz-ease, cubic-bezier(0.22, 1, 0.36, 1));
  }
  .vz-q-btn:hover {
    filter: brightness(1.15);
  }
  .vz-q-btn.on {
    color: var(--q-acc, #34d399);
    background: linear-gradient(180deg, #120d0a, #1d1611);
    box-shadow: inset 0 0 6px color-mix(in srgb, var(--q-acc, #10b981) 35%, transparent);
  }
  .vz-quality[data-accent='blue'] .vz-q-btn.on {
    color: #38bdf8;
  }
  .vz-q-dl,
  .vz-q-refine {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    height: 18px;
    padding: 0 7px;
    border: 1px solid var(--vz-key-edge, #665643);
    border-radius: var(--vz-radius, 6px);
    background: linear-gradient(180deg, var(--vz-key-top, #2b231d), var(--vz-key-bottom, #17120e));
    color: #edbf7a;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .vz-q-dl:hover,
  .vz-q-refine:hover {
    filter: brightness(1.12);
  }
  .vz-q-dl .material-symbols-outlined,
  .vz-q-refine .material-symbols-outlined {
    font-size: 12px;
    line-height: 1;
  }
  /* Barre de progression dorée : le seul indicateur animé du panneau, jamais un néon. */
  .vz-q-prog {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 1 1 auto;
    min-width: 84px;
    height: 18px;
    border: 1px solid var(--vz-key-edge, #665643);
    border-radius: var(--vz-radius, 6px);
    background: #0c0908;
    overflow: hidden;
  }
  .vz-q-bar {
    position: absolute;
    inset: 0 auto 0 0;
    background: linear-gradient(90deg, rgba(237, 191, 122, 0.55), rgba(237, 191, 122, 0.9));
    transition: width 180ms linear;
  }
  .vz-q-pct {
    position: relative;
    z-index: 1;
    color: #1c1611;
    font-size: 9px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    text-shadow: 0 0 3px rgba(255, 245, 225, 0.6);
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-q-bar {
      transition: none;
    }
  }
</style>
