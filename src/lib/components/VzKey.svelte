<!--
  ALC-230 — VzKey : touche mécanique « Venezia 1889 » réutilisable.
  Une seule primitive pour tout le pupitre Beatgrid.
  data-tier : hero | secondary | ghost. États : hover / pressed / focus-visible /
  latched (aria-pressed + LED) / disabled (aria-disabled + raison) / loading
  (barre de progression + aspect enclenché).
  On n'anime JAMAIS box-shadow directement : deux pseudo-éléments empilés
  (::before = relief relevé, ::after = relief enfoncé) sont croisés en opacité.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    tier = 'secondary',
    /**
     * ALC-376 — matière du CAPOT (console Venezia) :
     * `ivory` = fonctions (ivoire laqué), `brass` = performance (laiton massif),
     * `oxblood` = action destructive (cuir sang-de-bœuf). `undefined` = plaque peinte
     * d'origine (aucun changement de rendu : rétrocompatible).
     */
    cap = undefined as 'ivory' | 'brass' | 'oxblood' | 'dark' | 'copper' | undefined,
    /** Forme du capot : `round` = touche de performance (cercle parfait). */
    capShape = undefined as 'round' | undefined,
    pressed = undefined,
    disabled = false,
    reason = '',
    reasonId = undefined,
    icon = undefined,
    ledColor = undefined,
    ariaLabel = undefined,
    /** ALC-481 : identifiant de test — le socle doit rester testable comme un bouton nu. */
    testid = undefined,
    expand = false,
    size = 'md',
    loading = false,
    title = undefined,
    loadingValue = 0,
    sweep = false,
    ready = false,
    onclick = undefined,
    children,
  }: {
    tier?: 'hero' | 'secondary' | 'ghost';
    /** ALC-376 — matière du capot : ivoire (fonction), laiton (performance), cuir (destructif). */
    cap?: 'ivory' | 'brass' | 'oxblood' | 'dark' | 'copper';
    /** ALC-376 — `round` : capot circulaire (touche de performance). */
    capShape?: 'round';
    /** Cible d'un verrouillage (undefined = touche momentanée). */
    pressed?: boolean;
    /** Désactivée (aria-disabled, jamais l'attribut disabled : focus + infobulle conservés). */
    disabled?: boolean;
    /** Raison affichée en title quand désactivée. */
    reason?: string;
    /** id du libellé de groupe « REQUIERT A + B » référencé par aria-describedby. */
    reasonId?: string;
    /** Glyphe Material Symbols (16 px, currentColor). */
    icon?: string;
    /** Couleur de la LED (var(--vz-ch-a) émeraude, --vz-ch-b bleu, sinon laiton). */
    ledColor?: string;
    /** Nom accessible (bouton icône seule, ex. « Sortir de la boucle »). */
    ariaLabel?: string;
    testid?: string;
    /** Occupe 100 % de la largeur du parent (héro / colonne). */
    expand?: boolean;
    /** Taille compacte ('sm' = --vz-key-h-sm, 32 px / 28 px compact) — boucles. */
    size?: 'md' | 'sm';
    /** État chargement (aspect enclenché + barre de progression 3 px). */
    loading?: boolean;
    /** ALC-315 : infobulle explicite — utile quand la touche reste CLIQUABLE pendant le chargement
     *  (ex. « Démarrage… — cliquer pour annuler »), cas que `disabled` + `reason` ne couvre pas. */
    title?: string;
    /** Progression 0..1 de la barre (transform: scaleX uniquement). */
    loadingValue?: number;
    /** ALC-306 : progression INDÉTERMINÉE — la barre de 3 px balaie au lieu de se remplir. */
    sweep?: boolean;
    /** Pulse LED « prêt » (hero prêt : A+B chargées, pipeline inactif). */
    ready?: boolean;
    onclick?: (e: MouseEvent) => void;
    children?: Snippet;
  } = $props();
</script>

<button
  type="button"
  class="vz-key"
  data-tier={tier}
  data-cap={cap}
  data-cap-shape={capShape}
  data-size={size}
  data-icon-only={!children || undefined}
  data-loading={loading || undefined}
  data-spin={loading && sweep ? true : undefined}
  data-ready={ready || undefined}
  aria-pressed={pressed}
  aria-disabled={disabled || undefined}
  aria-describedby={disabled && reasonId ? reasonId : undefined}
  title={title ?? (disabled && reason ? reason : undefined)}
  aria-label={ariaLabel}
  data-testid={testid}
  style={ledColor || expand ? `${ledColor ? `--vz-led:${ledColor}` : ''}${expand ? 'width:100%;' : ''}` : undefined}
  onclick={(e) => {
    if (!disabled) onclick?.(e);
  }}
>
  {#if pressed !== undefined || loading || ready}
    <span class="vz-led" data-on={pressed === true || loading || ready || undefined}></span>
  {/if}
  {#if icon}
    <span class="vz-icon material-symbols-outlined" aria-hidden="true">{icon}</span>
  {/if}
  {#if children}
    <span class="vz-label">{@render children()}</span>
  {/if}
{#if loading}
    {#if sweep}
      <span class="vz-progress vz-progress-sweep"><span class="vz-progress-beam"></span></span>
    {:else}
      <span
        class="vz-progress"
        style="transform: scaleX({Math.max(0, Math.min(1, loadingValue))});"
      ></span>
    {/if}
  {/if}
</button>

<style>
  .vz-key {
    position: relative;
    isolation: isolate;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    /* ALC-486 : le capot CLIPPE sa légende. Sans cela, une touche comprimée laissait ses lettres
       dépasser du bouton et recouvrir la touche voisine — le défaut le plus visible de la vue. */
    overflow: hidden;
    padding: 0 10px;
    border: 1px solid var(--vz-key-edge);
    border-radius: var(--vz-radius);
    background: transparent;
    color: var(--vz-brass-text);
    font-family: var(--font-label-sm, ui-monospace, monospace);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.06em;
    line-height: 1;
    white-space: nowrap;
    text-transform: uppercase;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition: transform var(--vz-t-press) var(--vz-ease), filter var(--vz-t-hover) var(--vz-ease);
  }
  /* ALC-376 : z-index -1 DANS le contexte isolé de la touche — le capot se pose SOUS la légende.
     (à z-index 0, le pseudo-élément peint par-dessus le texte inline et tous les libellés disparaissent) */
  .vz-key > * { position: relative; z-index: 1; min-width: 0; }
  /* ALC-487 : touche à ICÔNE SEULE — carrée, sans le rembourrage d'une légende. L'icône dit le
     geste, la pop-up (title) dit sa signification. */
  .vz-key[data-icon-only] {
    padding: 0 8px;
    min-width: var(--vz-key-h-sm, 32px);
  }
  /* La légende se coupe proprement plutôt que de sortir du capot. */
  .vz-key .vz-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vz-key:hover { filter: brightness(1.08); }

  /* Relief relevé / enfoncé : cross-fade d'opacité, jamais box-shadow animé. */
  .vz-key::before,
  .vz-key::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    z-index: 0;
    transition: opacity var(--vz-t-release) var(--vz-ease);
  }
  .vz-key:active::before,
  .vz-key:active::after {
    transition: opacity var(--vz-t-press) var(--vz-ease);
  }
  .vz-key::before { opacity: 1; box-shadow: var(--vz-sh-raised); }
  .vz-key::after { opacity: 0; box-shadow: var(--vz-sh-pressed); }

  /* −−− Tier hero (unique AUTO-MASHUP 1-CLIC) −−− */
  .vz-key[data-tier='hero'] {
    height: var(--vz-key-h-hero);
    border-color: #8c6d3f;
    color: var(--vz-ink-on-brass);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.08em;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.55);
  }
  .vz-key[data-tier='hero']::before {
    background: linear-gradient(
      180deg,
      var(--vz-brass-hi) 0%,
      var(--vz-brass-mid) 50%,
      var(--vz-brass-lo) 100%
    );
  }
  .vz-key[data-tier='hero']::after {
    background: linear-gradient(180deg, var(--vz-brass-mid) 0%, var(--vz-brass-lo) 100%);
  }

  /* −−− Tier secondary −−− */
  .vz-key[data-tier='secondary'] {
    height: var(--vz-key-h-lg);
    color: var(--vz-brass-text);
  }
  .vz-key[data-tier='secondary']::before {
    background: linear-gradient(180deg, var(--vz-key-top) 0%, var(--vz-key-bottom) 100%);
  }
  .vz-key[data-tier='secondary']::after {
    background: linear-gradient(180deg, var(--vz-key-bottom) 0%, #100b08 100%);
  }

  /* −−− Tier ghost (transparent, bordure sombre) −−− */
  .vz-key[data-tier='ghost'] {
    height: var(--vz-key-h);
    border-color: #3a3027;
    color: var(--vz-text-mid);
  }
  /* Taille sm (boucles 32 px / 28 px compact) */
  .vz-key[data-size='sm'] { height: var(--vz-key-h-sm); padding: 0 6px; font-size: 11px; }
  .vz-key[data-tier='ghost']::before {
    background: transparent;
    box-shadow: inset 0 1px 0 rgba(237, 191, 122, 0.06);
  }
  .vz-key[data-tier='ghost']::after {
    background: linear-gradient(180deg, #120d0a 0%, #1d1611 100%);
  }
/* −−− Enfoncement momentané (translateY + relief enfoncé) −−− */
  .vz-key:active:not([aria-disabled='true']) {
    transform: translateY(1px);
  }
  .vz-key:active:not([aria-disabled='true'])::before { opacity: 0; }
  .vz-key:active:not([aria-disabled='true'])::after { opacity: 1; }

  /* −−− Verrouillé / on (aria-pressed=true) −−− */
  .vz-key[aria-pressed='true'],
  .vz-key[data-loading='true'] {
    color: var(--vz-text-hi);
  }
  .vz-key[aria-pressed='true']::before,
  .vz-key[data-loading='true']::before { opacity: 0; }
  .vz-key[aria-pressed='true']::after,
  .vz-key[data-loading='true']::after {
    opacity: 1;
    background: linear-gradient(180deg, #120d0a 0%, #1d1611 100%);
  }

  /* −−− Focus clavier visible −−− */
  .vz-key:focus-visible { outline: 2px solid var(--vz-brass-text); outline-offset: 2px; }

  /* −−− Désactivée : plat (ni biseau, ni specular) · LED éteinte −−− */
  .vz-key[aria-disabled='true'] {
    cursor: not-allowed;
    color: var(--vz-text-disabled);
    background: var(--vz-disabled-bg);
    border-color: var(--vz-disabled-edge);
    filter: saturate(0.5);
    box-shadow: none;
  }
  .vz-key[aria-disabled='true']::before,
  .vz-key[aria-disabled='true']::after {
    opacity: 0;
    box-shadow: none;
  }
  .vz-key[aria-disabled='true']:active { transform: none; }

  /* −−− LED serti 6 px −−− */
  .vz-led {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
    background: #241d17;
    border: 1px solid #3d3328;
    box-shadow: inset 0 0 2px rgba(0, 0, 0, 0.9);
    transition: background-color var(--vz-t-led) var(--vz-ease), opacity var(--vz-t-led) var(--vz-ease);
  }
  .vz-led[data-on='true'] {
    background: var(--vz-led, var(--vz-brass-text));
    border-color: var(--vz-led, var(--vz-brass-text));
    box-shadow: 0 0 6px var(--vz-led, var(--vz-brass-text));
  }

  /* −−− Pulse LED « prêt » du hero (0.55 ↔ 1 sur 2.4 s), coupé en reduced-motion −−− */
  @keyframes vz-led-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.55; }
  }
  .vz-key[data-ready='true'] .vz-led {
    animation: vz-led-pulse 2.4s var(--vz-ease) infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-key[data-ready='true'] .vz-led { animation: none; }
  }

  /* −−− Barre de progression (hero, pendant le pipeline) : scaleX seul −−− */
  .vz-progress {
    position: absolute;
    left: 1px;
    right: 1px;
    bottom: 0;
    height: 3px;
    border-radius: 0 0 var(--vz-radius) var(--vz-radius);
    background: linear-gradient(90deg, var(--vz-brass-hi), var(--vz-brass-mid));
    transform-origin: left;
    transform: scaleX(0);
    transition: transform 180ms var(--vz-ease);
    z-index: 2;
    /* ALC-306 : lueur dorée demandée sur la barre de progression du bouton. */
    box-shadow: 0 0 8px rgba(237, 191, 122, 0.75);
  }

  /* ALC-306 : mode INDÉTERMINÉ — la barre de 3 px balaie au lieu de se remplir (aucun rAF). */
  .vz-progress-sweep {
    transform: none;
    transition: none;
    background: rgba(15, 11, 9, 0.55);
    overflow: hidden;
  }
  .vz-progress-beam {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 35%;
    background: linear-gradient(90deg, transparent, var(--vz-brass-hi), transparent);
    animation: vz-progress-beam 1.3s linear infinite;
  }
  @keyframes vz-progress-beam {
    from { transform: translateX(-110%); }
    to { transform: translateX(320%); }
  }

  /* Rotation douce de l'icône pendant une progression indéterminée (progress_activity). */
  .vz-key[data-spin] .vz-icon { animation: vz-icon-spin 1.6s linear infinite; }
  @keyframes vz-icon-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .vz-key[data-spin] .vz-icon { animation: none; }
    .vz-progress-beam { animation: none; width: 100%; opacity: 0.4; }
  }

  /* Icône Material Symbols unifiée : 16 px, currentColor */
  .vz-icon { font-size: 16px; flex: none; line-height: 1; }

  /* Écrans < 1440 px : cache les icônes non essentielles des ghost keys
     pour que les libellés whitespace-nowrap ne débordent jamais. */
  @media (max-width: 1440px) {
    .vz-key[data-tier='ghost'] .vz-icon { display: none; }
  }

  /* ══ ALC-376 — CAPOT MATÉRIEL (console Venezia) ═══════════════════════════════════════════════
     Quatre pièces : le puits (la touche), le jeu de 3 px, le capot (::before), la LED (verre).
     `::after` reste le relief enfoncé : son opacité est déjà croisée avec ::before à l'appui. */
  .vz-key[data-cap] {
    border-color: var(--cap-wall);
    background: linear-gradient(180deg, #0a0705, #171009);
    box-shadow:
      inset 0 2px 5px rgba(0, 0, 0, 0.92),
      inset 0 -1px 0 rgba(233, 200, 119, 0.13),
      0 1px 0 rgba(0, 0, 0, 0.55);
  }
  .vz-key[data-cap]::before,
  .vz-key[data-cap]::after {
    inset: var(--vz-cap-gap);
    border-radius: calc(var(--vz-radius) - 2px);
  }
  .vz-key[data-cap]::before {
    background:
      radial-gradient(130% 100% at 32% 14%, rgba(255, 255, 255, 0.42), rgba(255, 255, 255, 0) 46%),
      linear-gradient(180deg, var(--cap-hi) 0%, var(--cap-mid) 52%, var(--cap-lo) 100%);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.85),
      inset 0 -2px 3px rgba(0, 0, 0, 0.42),
      0 2px 0 var(--cap-wall),
      0 3px 6px rgba(0, 0, 0, 0.6);
  }
  .vz-key[data-cap]::after {
    box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.3);
  }
  /* l'appui fait DESCENDRE le capot de 2 px dans son puits : c'est ce qui se sent */
  .vz-key[data-cap]:active::before { transform: translateY(2px); }

  .vz-key[data-cap='ivory'] {
    --cap-hi: var(--vz-cap-ivory-hi);
    --cap-mid: var(--vz-cap-ivory-mid);
    --cap-lo: var(--vz-cap-ivory-lo);
    --cap-wall: var(--vz-cap-ivory-wall);
    color: #2a1d10;
  }
  .vz-key[data-cap='brass'] {
    --cap-hi: var(--vz-cap-brass-hi);
    --cap-mid: var(--vz-cap-brass-mid);
    --cap-lo: var(--vz-cap-brass-lo);
    --cap-wall: var(--vz-cap-brass-wall);
    color: #241a10;
  }
  /* ALC-484 — capot SOMBRE BISEAUTÉ : châssis anthracite, arête supérieure douce, filet clair.
     C'est la touche d'outil de la planche de référence (image_07b7c0). */
  .vz-key[data-cap='dark'] {
    --cap-hi: var(--vz-key-slate-bevel-hi);
    --cap-mid: var(--vz-key-slate-bevel-mid);
    --cap-lo: var(--vz-key-slate-bevel-lo);
    --cap-wall: var(--vz-key-slate-bevel-wall);
    color: var(--vz-key-slate-bevel-ink);
  }
  /* ALC-484 — capot CUIVRE : l'action PRINCIPALE, seule touche colorée de la barre. */
  .vz-key[data-cap='copper'] {
    --cap-hi: var(--vz-key-copper-hi);
    --cap-mid: var(--vz-key-copper-mid);
    --cap-lo: var(--vz-key-copper-lo);
    --cap-wall: var(--vz-key-copper-wall);
    color: var(--vz-key-copper-ink);
  }
  .vz-key[data-cap='oxblood'] {
    --cap-hi: var(--vz-cap-oxblood-hi);
    --cap-mid: var(--vz-cap-oxblood-mid);
    --cap-lo: var(--vz-cap-oxblood-lo);
    --cap-wall: var(--vz-cap-oxblood-wall);
    color: #f2ddca;
  }
  /* légende GRAVÉE : arête claire sous le trait sur les capots clairs */
  .vz-key[data-cap='ivory'] .vz-label,
  .vz-key[data-cap='ivory'] .vz-icon,
  .vz-key[data-cap='brass'] .vz-label,
  .vz-key[data-cap='brass'] .vz-icon {
    text-shadow: 0 1px 0 rgba(255, 255, 255, 0.34), 0 -1px 0 rgba(0, 0, 0, 0.35);
  }
  .vz-key[data-cap='oxblood'] .vz-label,
  .vz-key[data-cap='oxblood'] .vz-icon {
    text-shadow: 0 1px 0 rgba(0, 0, 0, 0.7), 0 -1px 0 rgba(255, 220, 190, 0.16);
  }
  /* capot rond (touche de performance) */
  .vz-key[data-cap][data-cap-shape='round'] {
    border-radius: 50%;
    padding: 0;
  }
  .vz-key[data-cap][data-cap-shape='round']::before,
  .vz-key[data-cap][data-cap-shape='round']::after {
    border-radius: 50%;
  }

</style>