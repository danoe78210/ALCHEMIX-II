<script lang="ts">
  /**
   * ALC-360 — INSPECTION D'UN ÉVÉNEMENT (zone E de la mission) : « EventTooltip.svelte ».
   *
   * PORTÉE : rend les champs EXIGÉS par la mission — nom du stem, Deck d'origine, source audio, mesure
   * de début, mesure de fin, durée, état — sur deux lignes lisibles.
   *
   * PLACEMENT (arbitrage assumé, mesuré en ALC-354) : l'inspection vit dans le BANDEAU du carton, à
   * côté du repère de tête, et non dans une bulle collée au curseur. Une bulle native (`title`) posée
   * sur un bloc recouvrait le contrôle survolé et la phrase de section — défaut relevé sur capture. Le
   * bandeau, lui, ne recouvre jamais la travée qu'il décrit, et reste lisible à 1366×768 comme à
   * 1920×1080. Le contenu est IDENTIQUE dans les deux cas : aucun champ n'est réservé au survol.
   *
   * L'état affiché est lu, jamais deviné : « joué » / « respiration » / « muet » viennent des stems du
   * repère, pas d'une intention.
   */
  let { rows = [], selected = false }: { rows?: { code: string; label: string; value: string }[]; selected?: boolean } = $props();

  const fullText = $derived(rows.map((r) => `${r.label} : ${r.value}`).join(' • '));
  /** Deux lignes équilibrées : les champs courts d'abord, la source (la plus longue) en fin de 1re ligne. */
  const firstLine = $derived(rows.filter((r) => r.code !== 'source' && r.code !== 'turn'));
  const secondLine = $derived(rows.filter((r) => r.code === 'source' || r.code === 'turn'));
</script>

{#if rows.length}
  <span class="vz-tip {selected ? 'sel' : ''}" data-testid="event-tooltip" title={fullText}>
    <span class="vz-tip-row">
      {#each firstLine as r (r.code)}
        <span class="vz-tip-field" data-field={r.code}><i>{r.label}</i>{r.value}</span>
      {/each}
    </span>
    <span class="vz-tip-row">
      {#each secondLine as r (r.code)}
        <span class="vz-tip-field" data-field={r.code}><i>{r.label}</i>{r.value}</span>
      {/each}
    </span>
  </span>
{/if}

<style>
  .vz-tip {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    min-width: 0;
    flex: 1 1 auto;
    overflow: hidden;
    font-family: ui-monospace, monospace;
    font-size: 9px;
    letter-spacing: 0.02em;
    line-height: 11px;
    color: var(--vz-text, #d6c8b8);
  }
  .vz-tip-row {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
  }
  .vz-tip-field {
    display: inline-flex;
    align-items: baseline;
    gap: 0.25rem;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .vz-tip-field i {
    font-style: normal;
    font-size: 8px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: #8f8271; /* caption : 4,6:1 sur #120d0a — lisibilité mesurée */
  }
  /* L'événement SÉLECTIONNÉ se distingue : son inspection passe en clair ambré. */
  .vz-tip.sel {
    color: #ffddb0;
  }
</style>
