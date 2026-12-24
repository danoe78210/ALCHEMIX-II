<script lang="ts">
  /**
   * ALC-428 — POTENTIOMÈTRE ROTATIF VENEZIA 1889.
   *
   * Un seul composant pour les quatre commandes de chaque platine (LOW EQ, HIGH EQ, VOLUME CANAL,
   * CADENCE) : corps usiné laiton/ébène, couronne de graduations gravée, index lumineux à la couleur du
   * canal, micro-LED centrale qui ne s'allume QUE sur la valeur affichée au neutre. Aucune physique
   * dupliquée : la course, le taper de volume, le neutre et l'angle viennent tous de `faderAxis.ts`.
   *
   * Ergonomie cabine : glissement vertical (Maj = réglage fin), molette (Maj = pas large), flèches,
   * double-clic pour recentrer. Valeur TOUJOURS en chiffres tabulaires à 11 px minimum (ALC-385).
   */
  import {
    potAngleDeg,
    potDragFraction,
    potFractionOfValue,
    potIsAtNeutral,
    potTickAngles,
    potValueAt,
    potWheelStep,
    potAriaValueText,
    POT_DRAG_PIXELS,
    type PotTaper,
  } from '$lib/utils/faderAxis';

  interface Props {
    value: number;
    min?: number;
    max?: number;
    /** Pas de réglage (molette, flèches, glissement). */
    step?: number;
    decimals?: number;
    label: string;
    unit?: string;
    /** Loi de la course : `fader` pour le volume (neutre au milieu), `linear` partout ailleurs. */
    taper?: PotTaper;
    /** Couleur de canal : émeraude (A), bleu (B), laiton pour les commandes transverses. */
    accent?: 'emerald' | 'sky' | 'brass';
    /** Diamètre du corps en pixels. */
    size?: number;
    /** Nombre de graduations gravées sur la couronne. */
    ticks?: number;
    disabled?: boolean;
    /** Repère de test stable. */
    testId?: string;
    /** Effet de bord du réglage MANUEL (ex. interruption de l'AUTO-MIX sur le LOW EQ, ALC-169). */
    oninput?: () => void;
    /**
     * Formateur AFFICHÉ (et annoncé) de la valeur. Le volume passe `deckVolumeDbText` : la seule unité,
     * le seul signe et la seule virgule du projet (ALC-375) — jamais un second format dans une vue.
     */
    valueText?: (v: number) => string;
    /** Infobulle du cadran : ce que le chiffre ne dit pas (chaîne base → effectif, seuil, unité). */
    hint?: string;
  }
  let {
    value = $bindable(),
    min = -6,
    max = 6,
    step = 0.5,
    decimals = 1,
    label,
    unit = 'dB',
    taper = 'linear',
    accent = 'brass',
    size = 56,
    ticks = 11,
    disabled = false,
    testId,
    oninput,
    valueText,
    hint,
  }: Props = $props();

  const fraction = $derived(potFractionOfValue(value, min, max, taper));
  const angle = $derived(potAngleDeg(fraction));
  const atNeutral = $derived(potIsAtNeutral(value, decimals));
  const angles = $derived(potTickAngles(ticks));
  const accentVar = $derived(
    accent === 'emerald' ? 'var(--vz-ch-a, #10b981)' : accent === 'sky' ? 'var(--vz-ch-b, #00A3FF)' : 'var(--vz-brass-text, #edbf7a)'
  );
  // Affichage : le formateur partagé s'il est fourni (volume), sinon la valeur signée de la loi.
  const readout = $derived(
    valueText ? valueText(value) : `${value >= 0 ? '+' : ''}${value.toFixed(decimals)}${unit ? ` ${unit}` : ''}`
  );

  let startY = 0;
  let startFraction = 0;
  let dragging = $state(false);

  /** Écrit la valeur en respectant l'arrondi et les bornes de la loi (jamais un flottant nu). */
  function commit(next: number) {
    if (disabled) return;
    const bounded = potValueAt(potFractionOfValue(next, min, max, taper), min, max, taper, decimals);
    if (bounded === value) return;
    value = bounded;
    oninput?.();
  }
  function setFraction(f: number) {
    commit(potValueAt(f, min, max, taper, decimals));
  }
  function capture(e: PointerEvent) {
    if (disabled) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    dragging = true;
    startY = e.clientY;
    startFraction = fraction;
  }
  function move(e: PointerEvent) {
    if (disabled || (e.buttons & 1) === 0) return;
    setFraction(potDragFraction(startFraction, startY, e.clientY, e.shiftKey ? 0.25 : 1));
  }
  function onWheel(e: WheelEvent) {
    if (disabled) return;
    e.preventDefault();
    const delta = potWheelStep(step, e.shiftKey);
    commit(value + (e.deltaY < 0 ? delta : -delta));
  }
  function onKeydown(e: KeyboardEvent) {
    if (disabled) return;
    const fine = e.shiftKey ? step / 5 : step;
    const coarse = e.shiftKey ? step * 5 : step;
    const map: Record<string, number> = {
      ArrowUp: fine,
      ArrowRight: fine,
      ArrowDown: -fine,
      ArrowLeft: -fine,
      PageUp: coarse,
      PageDown: -coarse,
    };
    if (e.key in map) {
      e.preventDefault();
      commit(value + map[e.key]!);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setFraction(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setFraction(1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      commit(0);
    }
  }
</script>

<div class="vz-pot" class:disabled style="--vz-pot-size:{size}px; --vz-pot-accent:{accentVar};" title={hint}>
  <span class="vz-pot-label">{label}</span>
  <div
    class="vz-pot-dial"
    class:dragging
    class:neutral={atNeutral}
    role="slider"
    tabindex={disabled ? -1 : 0}
    aria-label={label}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={Number(value.toFixed(decimals))}
    aria-valuetext={valueText ? valueText(value) : potAriaValueText(value, unit, decimals)}
    aria-disabled={disabled}
    data-testid={testId}
    data-neutral={atNeutral ? 'true' : 'false'}
    onpointerdown={capture}
    onpointermove={move}
    onpointerup={() => (dragging = false)}
    onpointercancel={() => (dragging = false)}
    onwheel={onWheel}
    onkeydown={onKeydown}
    ondblclick={() => commit(0)}
  >
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <!-- Ombre portée du corps (le potentiomètre est vissé sur le châssis) -->
      <ellipse cx="33.5" cy="35" rx="24" ry="23" fill="rgba(0,0,0,0.55)" />

      <!-- Couronne de graduations gravées -->
      {#each angles as t (t)}
        <line
          x1={32 + 25 * Math.sin((t * Math.PI) / 180)}
          y1={32 - 25 * Math.cos((t * Math.PI) / 180)}
          x2={32 + 28 * Math.sin((t * Math.PI) / 180)}
          y2={32 - 28 * Math.cos((t * Math.PI) / 180)}
          stroke={t === 0 ? 'var(--vz-brass-text, #edbf7a)' : 'var(--vz-chassis-edge, #544738)'}
          stroke-width={t === 0 ? 1.6 : 1.1}
          stroke-linecap="round"
        />
      {/each}

      <!-- Corps : ébène sablé, chant laiton -->
      <circle cx="32" cy="32" r="22" fill="url(#vz-pot-body-{label.replace(/[^a-z0-9]/gi, '')})" stroke="var(--vz-brass-lo, #b98a42)" stroke-width="1.4" />
      <defs>
        <radialGradient id="vz-pot-body-{label.replace(/[^a-z0-9]/gi, '')}" cx="36%" cy="30%" r="78%">
          <stop offset="0%" stop-color="var(--vz-key-top, #2b231d)" />
          <stop offset="62%" stop-color="var(--vz-chassis-bg, #16110e)" />
          <stop offset="100%" stop-color="var(--vz-well, #0f0b09)" />
        </radialGradient>
      </defs>

      <!-- Molette crantée du pourtour -->
      {#each Array.from({ length: 24 }, (_, i) => i * 15) as k (k)}
        <circle
          cx={32 + 20.5 * Math.sin((k * Math.PI) / 180)}
          cy={32 - 20.5 * Math.cos((k * Math.PI) / 180)}
          r="1.1"
          fill="var(--vz-chassis-edge, #544738)"
        />
      {/each}

      <!-- Index lumineux du canal : se déplace avec la rotation (jamais une couleur seule) -->
      <g class="vz-pot-index" style="transform: rotate({angle}deg);">
        <line x1="32" y1="20" x2="32" y2="12.5" stroke="var(--vz-pot-accent)" stroke-width="3" stroke-linecap="round" />
      </g>

      <!-- Micro-LED centrale : allumée UNIQUEMENT sur la valeur affichée au neutre -->
      <circle cx="32" cy="32" r="4.6" fill="var(--vz-well, #0f0b09)" stroke="var(--vz-chassis-edge, #544738)" stroke-width="1" />
      <circle class="vz-pot-led" cx="32" cy="32" r="2.4" fill={atNeutral ? 'var(--vz-pot-accent)' : '#241d17'} />
    </svg>
  </div>
  <span class="vz-pot-value" class:neutral={atNeutral}>{readout}</span>
</div>

<style>
  .vz-pot {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    user-select: none;
    touch-action: none;
  }
  .vz-pot.disabled {
    opacity: 0.45;
    pointer-events: none;
  }
  .vz-pot-label {
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 11px; /* ALC-385 : plancher typographique */
    line-height: 1.1;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--vz-text-caption, #a89880);
    white-space: nowrap;
  }
  .vz-pot-dial {
    width: var(--vz-pot-size);
    height: var(--vz-pot-size);
    cursor: ns-resize;
    border-radius: 50%;
    display: grid;
    place-items: center;
    outline: none;
  }
  .vz-pot-dial:focus-visible {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--vz-pot-accent) 70%, transparent);
  }
  .vz-pot-dial.dragging {
    cursor: grabbing;
  }
  /* L'index tourne avec la valeur : seule animation du composant, coupée si l'utilisateur la refuse. */
  .vz-pot-index {
    transform-origin: 32px 32px;
    transition: transform 120ms ease-out;
  }
  .vz-pot-led {
    transition: fill 120ms ease-out;
  }
  .vz-pot-dial.neutral .vz-pot-led {
    filter: drop-shadow(0 0 4px var(--vz-pot-accent));
  }
  .vz-pot-value {
    font-family: var(--font-label-md, ui-monospace, monospace);
    font-size: 11px; /* ALC-385 : jamais de valeur de réglage sous 11 px */
    line-height: 1.1;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--vz-pot-accent);
    white-space: nowrap;
  }
  .vz-pot-value.neutral {
    color: var(--vz-text-hi, #f3dfbd);
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-pot-index,
    .vz-pot-led {
      transition: none;
    }
  }
</style>
