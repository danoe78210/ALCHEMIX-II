<!--
  ALC-491 — BANDE DE FORME D'ONDE, Canvas 2D double couche.

  Une seule lecture disque par (chemin, finesse) : l'enveloppe vient du cache partagé `loadStemWaves`,
  le même que celui de l'ancien éditeur. Le composant ne lit jamais un fichier lui-même.

  Rendu, dans cet ordre :
    1. corps RMS translucide — la masse du signal ;
    2. pics crête en traits de 1 px — la crête, jamais lissée ;
    3. repli explicite `.eflat` quand l'enveloppe est absente (aucune mesure, fichier illisible) :
       une ligne plate et une infobulle qui dit pourquoi. On n'invente jamais de signal.

  `devicePixelRatio` est borné à 3 (loi `pixelRatio`). Le tracé est STATIQUE : aucune animation, donc
  rien à couper sous `prefers-reduced-motion` — et aucune ombre animée.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { loadStemWaves, type StemWaves } from '$lib/audio/stemEnvelope';
  import { columnHeight, envelopeColumns, pixelRatio, calibrerColonnes, indiceTransitoire } from '$lib/utils/waveform';

  interface Props {
    /** Chemin du fichier audio de la bande (null = aucune piste chargée). */
    path?: string | null;
    /** Fenêtre visible, en fractions de l'enveloppe (0 → 1). */
    from?: number;
    to?: number;
    /** Couleur d'accent de la bande (émeraude A, bleu B). */
    accent?: string;
    height?: number;
    /** ALC-515 — remplit la hauteur de sa boîte (l'atelier distribue le vide entre les 8 pistes). */
    fill?: boolean;
    /** ALC-504 — cible de calibration du registre (1 = normalisation plate, historique). */
    cible?: number;
    testid?: string;
    /** Nom accessible de la bande. */
    label?: string;
  }
  let {
    path = null,
    from = 0,
    to = 1,
    accent = '#10b981',
    height = 44,
    fill = false,
    cible = 0,
    testid = undefined,
    label = 'Forme d’onde',
  }: Props = $props();

  let canvas: HTMLCanvasElement | undefined;
  let waves = $state<StemWaves | null>(null);
  let etat = $state<'vide' | 'chargement' | 'pret' | 'absent'>('vide');

  /** Le tracé : deux couches, aucune animation, borné au cadre. */
  function tracer(): void {
    const el = canvas;
    if (!el) return;
    const dpr = pixelRatio(typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
    const largeur = el.clientWidth || 320;
    // ALC-515 : en mode `fill`, la hauteur est celle de la BOÎTE (mesurée), pas une constante —
    // le rendu haute densité suit donc la place réellement accordée par l'atelier.
    const hCourante = fill ? Math.max(8, el.clientHeight || height) : height;
    el.width = Math.max(1, Math.round(largeur * dpr));
    el.height = Math.max(1, Math.round(hCourante * dpr));
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, largeur, hCourante);

    // Repli explicite : une ligne plate, et rien d'autre.
    if (!waves) {
      ctx.strokeStyle = '#4f4539';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, hCourante / 2 + 0.5);
      ctx.lineTo(largeur, hCourante / 2 + 0.5);
      ctx.stroke();
      return;
    }

    // ALC-504 — calibration PAR REGISTRE : la silhouette est ramenée vers la cible du registre
    // (gain plafonné, silence réel laissé tel quel). Une normalisation plate écrasait la Platine B
    // et laissait la A en bâtons plats.
    const brutes = envelopeColumns(waves, from, to, largeur);
    const colonnes = cible > 0 ? calibrerColonnes(brutes, cible) : brutes;
    const milieu = hCourante / 2;

    // 1. Corps RMS translucide — la masse.
    // ALC-515 — GAIN VISUEL déclaré (×1,30 sur le corps, ×1,15 sur les crêtes, borné à 1) : sur une
    // piste de 20 px l'amplitude utile tombait à quelques pixels, et une attaque de batterie ne se
    // lisait plus. Le gain est monotone — il n'invente aucun signal, il étale ce qui existe — et il
    // s'applique APRÈS la calibration par registre.
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.42;
    for (let x = 0; x < colonnes.length; x++) {
      const h = columnHeight(Math.min(1, colonnes[x].rms * 1.3), milieu);
      if (h <= 0) continue;
      ctx.fillRect(x, milieu - h, 1, h * 2);
    }

    // 2. Pics crête — traits de 1 px, jamais lissés. Un TRANSITOIRE (crête très au-dessus du corps
    // RMS) est tracé à pleine opacité : c'est lui qui donne l'attaque, la respiration, les silences.
    for (let x = 0; x < colonnes.length; x++) {
      const h = columnHeight(Math.min(1, colonnes[x].peak * 1.15), milieu);
      if (h <= 0) continue;
      ctx.globalAlpha = indiceTransitoire(colonnes[x]) > 0.45 ? 1 : 0.85;
      ctx.fillRect(x, milieu - h, 1, 1);
      ctx.fillRect(x, milieu + h - 1, 1, 1);
    }
    ctx.globalAlpha = 1;
  }

  onMount(() => {
    const redessiner = () => tracer();
    redessiner();
    if (typeof ResizeObserver !== 'undefined' && canvas) {
      const ro = new ResizeObserver(() => redessiner());
      ro.observe(canvas);
      return () => ro.disconnect();
    }
    return undefined;
  });

  // Une nouvelle piste → une nouvelle enveloppe, par le cache partagé.
  $effect(() => {
    const p = path;
    if (!p) {
      waves = null;
      etat = 'vide';
      tracer();
      return;
    }
    etat = 'chargement';
    let vivant = true;
    void loadStemWaves(p).then((w) => {
      if (!vivant) return;
      waves = w;
      etat = w ? 'pret' : 'absent';
      tracer();
    });
    return () => {
      vivant = false;
    };
  });

  // La fenêtre visible change → on retrace (le tracé est statique, donc bon marché).
  $effect(() => {
    void from;
    void to;
    tracer();
  });

  const titre = $derived(
    etat === 'absent'
      ? 'Enveloppe indisponible : le fichier n’a pas pu être lu, ou il n’est pas un WAV PCM 16 bits.'
      : etat === 'vide'
        ? 'Aucune piste chargée sur cette platine.'
        : etat === 'chargement'
          ? 'Lecture de l’enveloppe…'
          : 'Forme d’onde : corps RMS translucide, crête en traits de 1 px.',
  );
</script>

<canvas
  bind:this={canvas}
  class="block w-full {fill ? 'h-full min-h-0' : ''} {etat === 'absent' || etat === 'vide' ? 'eflat' : ''}"
  style={fill ? 'height:100%' : `height:${height}px`}
  data-testid={testid}
  data-etat={etat}
  aria-label={label}
  title={titre}
></canvas>
