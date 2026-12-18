<!--
  MechanicalCounter — compteur à rouleaux type odomètre Hi-Fi « Venezia 1889 ».

  Châssis à fente creusée (#0a0705, bordure laiton oxydé #4f4539, ombre interne
  profonde). Un tambour par chiffre, séparés par une cloison métallique de 1 px,
  chacun coiffé d'un dégradé cylindrique vertical (sombre aux extrémités, lumineux
  au centre) qui simule le cylindre rotatif. La bande de chiffres se déplace en
  translateY() sur 180 ms cubic-bezier(0.22, 1, 0.36, 1) — et seulement quand le
  chiffre change : les tambours inchangés ne reçoivent aucun transform nouveau,
  donc aucune transition. Sous prefers-reduced-motion (matchMedia + écouteur
  « change »), le transform est appliqué d'un coup.

  Les deux-points sont statiques et gravés (ombre sombre + liseré clair).
  Hauteur du châssis : 38 px — identique au bouton « ROLL » mesuré dans DeckA.svelte
  (l. 524 : text-base 16 px / line-height 24 px + py-1.5 (12 px) + 1 px de bordure).
  La fenêtre de tambour fait 26 px : 38 - 2 (bordures) - 10 (padding 5 px haut/bas).

  Les couleurs viennent de src/app.css via var() : --vz-ch-a, --vz-ch-b,
  --vz-brass-text, --vz-ease, --vz-text-hi, --vz-chassis-edge, --vz-well.
  Aucun token --vz-* n'est créé ici.
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte';

  let {
    value = '00:00',
    accent = 'brass',
  }: {
    /** Heure au format MM:SS (« 00:00 », « 03:42 »). */
    value: string;
    /** Teinte du liseré lumineux et du séparateur des tambours. */
    accent?: 'emerald' | 'blue' | 'brass';
  } = $props();

  /** Teinte d'accent : tokens --vz-* réutilisés, jamais redéfinis. */
  const ACCENT_VAR: Record<'emerald' | 'blue' | 'brass', string> = {
    emerald: 'var(--vz-ch-a, #10b981)',
    blue: 'var(--vz-ch-b, #00A3FF)',
    brass: 'var(--vz-brass-text, #edbf7a)',
  };

  /** 20 cellules = deux cycles 0-9 : permet un roulage ascendant sur 9 → 0. */
  const CELLS = Array.from({ length: 20 }, (_, i) => String(i % 10));
  const DIGIT = /^[0-9]$/;

  const chars = $derived(Array.from(value ?? ''));

  /**
   * Index de bande par position de caractère. -1 = colon statique.
   * Les tambours roulent toujours vers le haut (step 0..9) ; au-delà de la
   * seconde copie, on recule d'un cycle entier — même chiffre affiché, donc
   * le saut est invisible.
   */
  let strips = $state<number[]>(
    untrack(() => Array.from(value ?? '').map((c) => (DIGIT.test(c) ? Number(c) : -1))),
  );

  let reduced = $state(false);

  $effect(() => {
    const next = strips.slice();
    let changed = false;
    for (let i = 0; i < chars.length; i += 1) {
      const c = chars[i];
      if (!DIGIT.test(c)) continue;
      const d = Number(c);
      const cur = next[i];
      if (cur === undefined || cur < 0) {
        next[i] = d;
        changed = true;
        continue;
      }
      const step = (d - (cur % 10) + 10) % 10;
      if (step === 0) continue;
      let to = cur + step;
      if (to >= CELLS.length) to -= 10;
      next[i] = to;
      changed = true;
    }
    if (changed) strips = next;
  });

  onMount(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduced = mq.matches;
    const onChange = (e: MediaQueryListEvent) => {
      reduced = e.matches;
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  });
</script>

<span
  class="mc"
  role="img"
  aria-label={value}
  data-accent={accent}
  style="--mc-accent: {ACCENT_VAR[accent]};"
>
  <span class="mc-slot" aria-hidden="true">
    {#each chars as ch, i (i)}
      {#if DIGIT.test(ch)}
        <span class="mc-drum">
          <span
            class="mc-strip"
            class:mc-roll={!reduced}
            style="--mc-i: {Math.max(0, strips[i] ?? 0)};"
          >
            {#each CELLS as c, k (k)}
              <span class="mc-cell">{c}</span>
            {/each}
          </span>
          <span class="mc-curve"></span>
        </span>
      {:else}
        <span class="mc-colon">{ch}</span>
      {/if}
    {/each}
  </span>
</span>

<style>
  .mc {
    /* Fenêtre de tambour : 38 px de châssis - 2 px de bordure - 10 px de padding. */
    --mc-cell: 26px;

    display: inline-flex;
    align-items: center;
    box-sizing: border-box;
    height: 38px;
    padding: 5px 6px;
    border: 1px solid var(--vz-chassis-edge, #4f4539);
    border-radius: 4px;
    background:
      linear-gradient(180deg, #0a0705 0%, #130d09 52%, #0a0705 100%);
    box-shadow:
      inset 0 2px 5px rgba(0, 0, 0, 0.95),
      inset 0 -1px 0 rgba(0, 0, 0, 0.9),
      inset 0 1px 0 rgba(237, 191, 122, 0.08),
      0 1px 0 rgba(0, 0, 0, 0.65);
    vertical-align: middle;
  }

  .mc-slot {
    display: flex;
    align-items: center;
    height: var(--mc-cell);
    gap: 0;
  }

  /* Un tambour : fenêtre creusée + cloison métallique à droite. */
  .mc-drum {
    position: relative;
    display: block;
    width: 13px;
    height: var(--mc-cell);
    overflow: hidden;
    background: var(--vz-well, #0f0b09);
  }

  .mc-drum + .mc-drum::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 1px;
    background: linear-gradient(
      180deg,
      transparent 0%,
      color-mix(in srgb, var(--mc-accent) 50%, #4f4539) 22%,
      color-mix(in srgb, var(--mc-accent) 70%, #4f4539) 50%,
      color-mix(in srgb, var(--mc-accent) 40%, #4f4539) 78%,
      transparent 100%
    );
    opacity: 0.7;
    z-index: 2;
    pointer-events: none;
  }

  /* Bande de chiffres : colonne de 20 cellules, translation d'une cellule par cran. */
  .mc-strip {
    display: flex;
    flex-direction: column;
    transform: translateY(calc(var(--mc-i, 0) * -1 * var(--mc-cell)));
    will-change: transform;
  }

  .mc-strip.mc-roll {
    transition: transform 180ms var(--vz-ease, cubic-bezier(0.22, 1, 0.36, 1));
  }

  .mc-cell {
    display: block;
    height: var(--mc-cell);
    line-height: var(--mc-cell);
    font-family: var(--font-label-sm, 'JetBrains Mono', ui-monospace, monospace);
    font-size: 16px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    text-align: center;
    color: var(--vz-text-hi, #f3dfbd);
    text-shadow:
      0 0 6px color-mix(in srgb, var(--mc-accent) 35%, transparent),
      0 1px 0 rgba(0, 0, 0, 0.85);
  }

  /* Dégradé cylindrique : sombre aux extrémités, lumineux au centre, liseré d'accent. */
  .mc-curve {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    background: linear-gradient(
      180deg,
      rgba(6, 4, 3, 0.97) 0%,
      rgba(6, 4, 3, 0.62) 10%,
      rgba(255, 255, 255, 0.06) 26%,
      rgba(255, 255, 255, 0.18) 46%,
      rgba(255, 255, 255, 0.22) 52%,
      rgba(255, 255, 255, 0.08) 66%,
      rgba(6, 4, 3, 0.6) 88%,
      rgba(6, 4, 3, 0.97) 100%
    );
    box-shadow:
      inset 0 1px 0 color-mix(in srgb, var(--mc-accent) 45%, transparent),
      inset 0 -1px 0 color-mix(in srgb, var(--mc-accent) 28%, transparent);
  }

  /* Deux-points statiques, gravés dans le châssis. */
  .mc-colon {
    display: block;
    width: 7px;
    font-family: var(--font-label-sm, 'JetBrains Mono', ui-monospace, monospace);
    font-size: 15px;
    font-weight: 700;
    line-height: var(--mc-cell);
    text-align: center;
    color: #5e5344;
    text-shadow:
      0 1px 0 rgba(0, 0, 0, 0.9),
      0 -1px 0 rgba(237, 191, 122, 0.16);
    user-select: none;
  }

  /* Ceinture et bretelles : le JS coupe déjà la classe, la media query la neutralise. */
  @media (prefers-reduced-motion: reduce) {
    .mc-strip,
    .mc-strip.mc-roll {
      transition: none;
    }
  }
</style>