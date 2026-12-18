<script lang="ts">
  /**
   * ALC-360 — TÊTE DE LECTURE de l'éditeur « Orgue de Barbarie » (zone F de la mission).
   *
   * Une SEULE ligne verticale, tracée à l'intérieur du conteneur d'axe de la timeline : elle traverse
   * donc la règle et les huit pistes, jamais la colonne d'en-tête des registres.
   *
   * Performance : la position vient du moteur audio (position fractionnaire posée à 60 fps par la
   * boucle rAF du store) et n'est appliquée qu'en `transform: translateX(...)` — accélération GPU,
   * aucune reprise de mise en page des pistes. `contain: layout style paint` et `will-change` isolent
   * la tête du reste du carton. Aucun minuteur propre : elle ne peut pas dériver du compteur `M<n>`.
   */
  let { x = null, lit = false }: { x?: number | null; lit?: boolean } = $props();
</script>

{#if x != null}
  <span
    class="vz-roll-playhead{lit ? ' lit' : ''}"
    data-testid="roll-playhead"
    data-lit={lit ? 'true' : 'false'}
    aria-hidden="true"
    style="transform:translateX({x}px)"
  >
    <span class="vz-roll-playhead-tip"></span>
  </span>
{/if}

<style>
  .vz-roll-playhead {
    position: absolute;
    /* ALC-360 (correctif) : la tête traverse la RÈGLE *et* les huit pistes (exigence §F). Elle vit dans
       le corps du Rouleau, donc elle remonte d'une hauteur de règle (`--vz-roll-ruler-h`) pour couvrir
       aussi la bande graduée, sans jamais empiéter sur la colonne d'en-tête (elle démarre sur l'axe). */
    top: calc(-1 * var(--vz-roll-ruler-h, 0px));
    bottom: 0;
    left: 0;
    width: 2px;
    pointer-events: none;
    contain: layout style paint;
    will-change: transform;
    /* Charte Venezia 1889 : trait d'or du carton, avec un halo discret — jamais un néon. */
    background: linear-gradient(180deg, #ffddb0 0%, #edbf7a 45%, #e0a860 100%);
    box-shadow:
      0 0 6px rgba(237, 191, 122, 0.45),
      0 0 14px rgba(237, 191, 122, 0.18);
    z-index: 6;
  }
  /* ALC-361 : la barre de lecture s'embrase dès qu'une note passe sous elle (témoin d'allumage) —
     même vocabulaire chromatique que l'or du carton, jamais une couleur de platine. */
  .vz-roll-playhead.lit {
    box-shadow:
      0 0 10px rgba(237, 191, 122, 0.85),
      0 0 22px rgba(237, 191, 122, 0.40);
  }
  .vz-roll-playhead.lit .vz-roll-playhead-tip {
    background: #fff3dc;
    box-shadow: 0 0 10px rgba(255, 243, 220, 0.9);
  }
  .vz-roll-playhead-tip {
    position: absolute;
    top: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 7px;
    height: 7px;
    border-radius: 1px 1px 3px 3px;
    background: #ffddb0;
    box-shadow: 0 0 6px rgba(237, 191, 122, 0.7);
  }
</style>
