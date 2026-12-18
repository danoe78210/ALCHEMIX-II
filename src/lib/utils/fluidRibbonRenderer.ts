// ALC-ribbon : moteur de rendu du RUBAN FLUIDE (Bézier + trame dot-matrix) du Beatgrid.
// Canvas 2D pur, SANS dépendance npm, SANS import Svelte/DOM au chargement : testable
// hors navigateur sous `node --test` (le DPR est géré par l'appelant — le `ctx` reçu est
// déjà mis à l'échelle). Aucune écriture WebAudio, aucun couplage au calage DJ.
//
// Charte Venezia 1889 :
//   - Platine A → cœur sombre, bords émeraude / cuivre / or ;
//   - Platine B → cœur sombre, bords bleu électrique / cuivre / or.
//
// Contrat de robustesse : toutes les grandeurs renvoyées sont FINIES. Durée nulle,
// largeur nulle, pas de pas, enveloppe vide/absente → aucun NaN, aucune division par zéro.

export interface FluidRibbonNode {
  /** Position horizontale en px (grille fixe, indépendante du temps réel). */
  x: number;
  /** Demi-hauteur en px, toujours dans [RIBBON_MIN_HALF, RIBBON_MAX_HALF]. */
  halfHeight: number;
  /** Énergie lissée normalisée [0, 1]. */
  energy: number;
  /** Proxy basse fréquence (moyenne lissée large) [0, 1]. */
  bassEnergy: number;
  /** Pic local marqué (au-dessus du seuil et maximum local) → étincelles. */
  isPeak: boolean;
}

/** Plancher minimal discret : garde un ruban continu même sur les silences. */
export const RIBBON_MIN_HALF = 3;
/** Demi-hauteur maximale (énergie = 1). */
export const RIBBON_MAX_HALF = 22;
/** Seuil d'énergie pour qu'un maximum local devienne un pic (étincelle). */
export const RIBBON_PEAK_MIN = 0.55;
/** Espacement de la trame dot-matrix (px). */
export const RIBBON_DOT_SPACING = 6;
/** Taille d'un micro-point (px). */
export const RIBBON_DOT_SIZE = 2;
/** Vitesse de défilement par défaut de la trame (px/s) si non fournie. */
export const RIBBON_DEFAULT_PPS = 120;

// Noyau de lissage triangulaire pour la moyenne pondérée (somme des poids > 0 → jamais ÷0).
const SMOOTH_KERNEL = [1, 2, 3, 2, 1] as const;
// Rayon du proxy basse fréquence (moyenne large = passe-bas).
const BASS_RADIUS = 6;

function finite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Agrège une enveloppe (tableau normalisé [0,1] réparti uniformément sur `durationSec`,
 * ou somme pondérée de stems déjà composée par l'appelant) en nœuds du ruban.
 *
 * - Grille X fixe : `x = i * stepPx`, dernier nœud = `widthPx` (mapping temps ↔ X stable).
 * - Chaque nœud échantillonne `t = start + (x / width) * (end - start)` puis un bin de
 *   l'enveloppe, lissé par moyenne pondérée triangulaire ; `bassEnergy` par moyenne large.
 * - `halfHeight = MIN + energy * (MAX - MIN)` → plancher continu sur les silences.
 * - Entrées dégénérées (largeur/pas ≤ 0, enveloppe vide, durée nulle) → résultat sûr.
 */
export function sampleFluidRibbonNodes(
  envelope: ArrayLike<number> | null | undefined,
  startTimeSec: number,
  endTimeSec: number,
  durationSec: number,
  widthPx: number,
  stepPx: number,
): FluidRibbonNode[] {
  if (!envelope || envelope.length === 0) return [];

  const width = finite(widthPx, 0);
  const step = finite(stepPx, 0);
  if (!(width > 0) || !(step > 0)) return [];

  const bins = envelope.length;
  const start = finite(startTimeSec, 0);
  const end = finite(endTimeSec, start);
  const dur = finite(durationSec, 0);
  const durOk = dur > 0;
  const span = end - start;

  const raw = (b: number): number => {
    const v = envelope[clampInt(b, 0, bins - 1)];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const smooth = (b: number): number => {
    let sum = 0;
    let wsum = 0;
    for (let k = 0; k < SMOOTH_KERNEL.length; k++) {
      const w = SMOOTH_KERNEL[k];
      sum += raw(b + k - 2) * w;
      wsum += w;
    }
    return wsum > 0 ? sum / wsum : 0;
  };
  const bass = (b: number): number => {
    let sum = 0;
    let wsum = 0;
    for (let off = -BASS_RADIUS; off <= BASS_RADIUS; off++) {
      const w = BASS_RADIUS + 1 - Math.abs(off);
      sum += raw(b + off) * w;
      wsum += w;
    }
    return wsum > 0 ? sum / wsum : 0;
  };

  const xs: number[] = [];
  const count = Math.floor(width / step);
  for (let i = 0; i <= count; i++) xs.push(Math.min(width, i * step));
  if (xs[xs.length - 1] !== width) xs.push(width);

  const nodes: FluidRibbonNode[] = xs.map((x) => {
    const t = start + (x / width) * span;
    const tt = durOk ? (t < 0 ? 0 : t > dur ? dur : t) : 0;
    const bin = durOk ? clampInt(Math.round((tt / dur) * (bins - 1)), 0, bins - 1) : 0;
    const energy = clamp01(smooth(bin));
    const bassEnergy = clamp01(bass(bin));
    const halfHeight = RIBBON_MIN_HALF + energy * (RIBBON_MAX_HALF - RIBBON_MIN_HALF);
    return { x, halfHeight, energy, bassEnergy, isPeak: false };
  });

  // Pics locaux : seuil + maximum strict (un plateau constant ne produit aucun pic).
  const n = nodes.length;
  for (let i = 0; i < n; i++) {
    const e = nodes[i].energy;
    if (e < RIBBON_PEAK_MIN) continue;
    const prev = i > 0 ? nodes[i - 1].energy : -Infinity;
    const next = i < n - 1 ? nodes[i + 1].energy : -Infinity;
    const localMax = e >= prev && e >= next && (e > prev || e > next);
    nodes[i].isPeak = n === 1 ? true : localMax;
  }

  // Garde finale : aucune grandeur non finie ne sort de la fonction.
  for (const node of nodes) {
    node.x = finite(node.x, 0);
    node.halfHeight = finite(node.halfHeight, RIBBON_MIN_HALF);
    node.energy = finite(node.energy, 0);
    node.bassEnergy = finite(node.bassEnergy, 0);
  }
  return nodes;
}

export interface RibbonOutlinePoint {
  x: number;
  y: number;
}

/**
 * Contour symétrique (haut/bas) : pour chaque nœud, `top = centerY - halfHeight`,
 * `bottom = centerY + halfHeight`, même X — donc miroir exact autour de `centerY`.
 */
export function ribbonOutline(
  nodes: FluidRibbonNode[],
  centerY: number,
): { top: RibbonOutlinePoint[]; bottom: RibbonOutlinePoint[] } {
  const cy = finite(centerY, 0);
  const top: RibbonOutlinePoint[] = [];
  const bottom: RibbonOutlinePoint[] = [];
  for (const node of nodes) {
    if (!Number.isFinite(node.x) || !Number.isFinite(node.halfHeight)) continue;
    const h = Math.abs(node.halfHeight);
    top.push({ x: node.x, y: cy - h });
    bottom.push({ x: node.x, y: cy + h });
  }
  return { top, bottom };
}

/**
 * Trace le contour fermé du ruban (haut + bas) en courbes de Bézier cubiques.
 * Les points de contrôle suivent une tangente Catmull-Rom (÷6) : aucun angle cassé
 * interne ; les extrémités sont refermées par des « nez » arrondis tangents.
 */
export function buildSmoothRibbonPath(
  ctx: CanvasRenderingContext2D,
  nodes: FluidRibbonNode[],
  centerY: number,
): void {
  const { top, bottom } = ribbonOutline(nodes, centerY);
  const n = top.length;
  if (n === 0) return;

  ctx.beginPath();

  if (n === 1) {
    const x = top[0].x;
    const yt = top[0].y;
    const yb = bottom[0].y;
    const r = Math.max(0.5, Math.abs(yb - yt) * 0.55);
    ctx.moveTo(x, yt);
    ctx.bezierCurveTo(x + r, yt, x + r, yb, x, yb);
    ctx.bezierCurveTo(x - r, yb, x - r, yt, x, yt);
    ctx.closePath();
    return;
  }

  ctx.moveTo(top[0].x, top[0].y);

  // Chaîne haute, gauche → droite.
  for (let i = 0; i < n - 1; i++) {
    const a = top[i];
    const b = top[i + 1];
    const p0 = top[Math.max(0, i - 1)];
    const p3 = top[Math.min(n - 1, i + 2)];
    ctx.bezierCurveTo(
      a.x + (b.x - p0.x) / 6,
      a.y + (b.y - p0.y) / 6,
      b.x - (p3.x - a.x) / 6,
      b.y - (p3.y - a.y) / 6,
      b.x,
      b.y,
    );
  }

  // Nez droit : cap arrondi haut → bas (tangente horizontale continue).
  {
    const a = top[n - 1];
    const pa = top[n - 2];
    const b = bottom[n - 1];
    const pb = bottom[n - 2];
    ctx.bezierCurveTo(
      a.x + (a.x - pa.x) / 3,
      a.y + (a.y - pa.y) / 3,
      b.x + (b.x - pb.x) / 3,
      b.y + (b.y - pb.y) / 3,
      b.x,
      b.y,
    );
  }

  // Chaîne basse, droite → gauche.
  for (let i = n - 1; i > 0; i--) {
    const a = bottom[i];
    const b = bottom[i - 1];
    const p0 = bottom[Math.min(n - 1, i + 1)];
    const p3 = bottom[Math.max(0, i - 2)];
    ctx.bezierCurveTo(
      a.x + (b.x - p0.x) / 6,
      a.y + (b.y - p0.y) / 6,
      b.x - (p3.x - a.x) / 6,
      b.y - (p3.y - a.y) / 6,
      b.x,
      b.y,
    );
  }

  // Nez gauche : cap arrondi bas → haut.
  {
    const a = bottom[0];
    const pa = bottom[1];
    const b = top[0];
    const pb = top[1];
    ctx.bezierCurveTo(
      a.x + (a.x - pa.x) / 3,
      a.y + (a.y - pa.y) / 3,
      b.x + (b.x - pb.x) / 3,
      b.y + (b.y - pb.y) / 3,
      b.x,
      b.y,
    );
  }

  ctx.closePath();
}

export interface FluidRibbonPalette {
  core: string;
  edgeTop: string;
  edgeMid: string;
  edgeBottom: string;
  /** Composantes « r,g,b » pour les micro-points (alpha appliqué à l'exécution). */
  dotRgb: string;
  spark: string;
  pulse: string;
  guide: string;
  rim: string;
}

const PALETTES: Record<'A' | 'B', FluidRibbonPalette> = {
  A: {
    core: '#07120d',
    edgeTop: '#34d399',
    edgeMid: '#b87333',
    edgeBottom: '#edbf7a',
    dotRgb: '52, 211, 153',
    spark: '#edbf7a',
    pulse: '#e0a860',
    guide: 'rgba(237, 191, 122, 0.16)',
    rim: 'rgba(52, 211, 153, 0.9)',
  },
  B: {
    core: '#06101c',
    edgeTop: '#7dd3fc',
    edgeMid: '#3b82f6',
    edgeBottom: '#edbf7a',
    dotRgb: '125, 211, 252',
    spark: '#e0a860',
    pulse: '#b87333',
    guide: 'rgba(237, 191, 122, 0.16)',
    rim: 'rgba(125, 211, 252, 0.9)',
  },
};

export interface FluidRibbonDrawOptions {
  /** Platine : détermine la palette (A = émeraude, B = bleu électrique). */
  deck: 'A' | 'B';
  /** Nœuds déjà échantillonnés (via sampleFluidRibbonNodes). */
  nodes: FluidRibbonNode[];
  widthPx: number;
  heightPx: number;
  /** Ligne médiane du ruban (px, dans le repère déjà mis à l'échelle DPR). */
  centerY: number;
  /** Position de la tête de lecture (s) — ancre du défilement de la trame. */
  elapsedSeconds: number;
  /** Battement (s) pour les guides de mesure (mesure = 4 temps). */
  beatSec: number;
  /** Atténue/fige les étincelles et supprime les halos lourds. */
  reducedMotion?: boolean;
  /** Vitesse de défilement de la trame (px/s) ; défaut RIBBON_DEFAULT_PPS. */
  pxPerSecond?: number;
  /** Positions X explicites des impulsions de kick ; défaut = pics marqués. */
  kickPulses?: number[];
  /** Surcharge partielle de palette (tests / thèmes). */
  palette?: Partial<FluidRibbonPalette>;
}

function nearestNode(nodes: FluidRibbonNode[], x: number): FluidRibbonNode | null {
  if (nodes.length === 0) return null;
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].x < x) lo = mid + 1;
    else hi = mid;
  }
  const a = nodes[lo];
  const b = nodes[Math.max(0, lo - 1)];
  return Math.abs(a.x - x) <= Math.abs(b.x - x) ? a : b;
}

interface DotParams {
  width: number;
  centerY: number;
  elapsed: number;
  pps: number;
  reducedMotion: boolean;
  palette: FluidRibbonPalette;
}

function drawDotMatrix(
  ctx: CanvasRenderingContext2D,
  nodes: FluidRibbonNode[],
  d: DotParams,
): void {
  const spacing = RIBBON_DOT_SPACING;
  const size = RIBBON_DOT_SIZE;
  // Ancrage sur elapsedSeconds → la trame défile avec la piste.
  const scroll = d.reducedMotion
    ? 0
    : (((d.elapsed * d.pps) % spacing) + spacing) % spacing;
  const yTop = d.centerY - RIBBON_MAX_HALF;
  const yBot = d.centerY + RIBBON_MAX_HALF;

  for (let y = yTop; y <= yBot; y += spacing) {
    for (let x = -scroll; x <= d.width; x += spacing) {
      const node = nearestNode(nodes, x);
      const energy = node ? node.energy : 0;
      const alpha = 0.08 + energy * 0.42;
      ctx.fillStyle = `rgba(${d.palette.dotRgb}, ${alpha.toFixed(3)})`;
      ctx.fillRect(x, y, size, size);
    }
  }

  // Étincelles sur les pics locaux (figées : aucune animation temporelle).
  for (const node of nodes) {
    if (!node.isPeak) continue;
    const y = d.centerY - Math.max(2, node.halfHeight * 0.35);
    ctx.save();
    ctx.globalAlpha = d.reducedMotion ? 0.5 : 0.9;
    ctx.fillStyle = d.palette.spark;
    ctx.fillRect(node.x - 1, y - 1, 2, 2);
    ctx.fillRect(node.x + 3, d.centerY + 2, 1, 1);
    ctx.restore();
    if (!d.reducedMotion) {
      // Halo léger — supprimé en reducedMotion.
      ctx.save();
      ctx.shadowBlur = 4;
      ctx.shadowColor = d.palette.spark;
      ctx.fillStyle = d.palette.spark;
      ctx.fillRect(node.x, d.centerY - 2, 1.5, 1.5);
      ctx.restore();
    }
  }
}

function drawSectionGuides(
  ctx: CanvasRenderingContext2D,
  width: number,
  centerY: number,
  elapsed: number,
  beatSec: number,
  pps: number,
  palette: FluidRibbonPalette,
): void {
  if (!(pps > 0) || !(width > 0)) return;
  const measureSec = beatSec * 4;
  if (!(measureSec > 0) || !Number.isFinite(measureSec)) return;

  const halfSpan = width / 2 / pps;
  const t0 = elapsed - halfSpan;
  const t1 = elapsed + halfSpan;
  const k0 = Math.ceil(t0 / measureSec - 1e-9);
  const k1 = Math.floor(t1 / measureSec + 1e-9);
  const top = centerY - RIBBON_MAX_HALF;
  const bottom = centerY + RIBBON_MAX_HALF;

  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.guide;
  for (let k = k0; k <= k1; k++) {
    const x = width / 2 + (k * measureSec - elapsed) * pps;
    if (!Number.isFinite(x) || x < 0 || x > width) continue;
    // Guide de section vertical (frontière de mesure).
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    // Pointillé intérieur aux frontières de mesures principales.
    ctx.save();
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(x, centerY - RIBBON_MAX_HALF * 0.5);
    ctx.lineTo(x, centerY + RIBBON_MAX_HALF * 0.5);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Bandeau de sécurité identique à celui du Beatgrid (double-clip + fill + liseré).
 */
export function drawFluidEnergyRibbon(
  ctx: CanvasRenderingContext2D,
  opts: FluidRibbonDrawOptions,
): void {
  const nodes = (opts.nodes ?? []).filter(
    (n) => Number.isFinite(n.x) && Number.isFinite(n.halfHeight),
  );
  const width = finite(opts.widthPx, 0);
  if (nodes.length === 0 || !(width > 0)) return;

  const height = finite(opts.heightPx, RIBBON_MAX_HALF * 2);
  const centerY = finite(opts.centerY, height / 2);
  const elapsed = finite(opts.elapsedSeconds, 0);
  const beatSec =
    Number.isFinite(opts.beatSec) && opts.beatSec > 0 ? opts.beatSec : 0.5;
  const pps =
    Number.isFinite(opts.pxPerSecond) && (opts.pxPerSecond ?? 0) > 0
      ? (opts.pxPerSecond as number)
      : RIBBON_DEFAULT_PPS;
  const reducedMotion = opts.reducedMotion === true;
  const palette: FluidRibbonPalette = {
    ...PALETTES[opts.deck === 'B' ? 'B' : 'A'],
    ...opts.palette,
  };

  // 1) Remplissage : dégradé vertical cœur sombre → bords colorés.
  buildSmoothRibbonPath(ctx, nodes, centerY);
  const grad = ctx.createLinearGradient(
    0,
    centerY - RIBBON_MAX_HALF,
    0,
    centerY + RIBBON_MAX_HALF,
  );
  grad.addColorStop(0, palette.edgeTop);
  grad.addColorStop(0.28, palette.edgeMid);
  grad.addColorStop(0.5, palette.core);
  grad.addColorStop(0.72, palette.edgeMid);
  grad.addColorStop(1, palette.edgeBottom);
  ctx.fillStyle = grad;
  ctx.fill();

  // 2) Trame dot-matrix clippée sur le contour.
  ctx.save();
  buildSmoothRibbonPath(ctx, nodes, centerY);
  ctx.clip();
  drawDotMatrix(ctx, nodes, {
    width,
    centerY,
    elapsed,
    pps,
    reducedMotion,
    palette,
  });
  ctx.restore();

  // 3) Impulsions centrales (kicks) : traits fins cuivre/or dans la bande centrale.
  const pulses =
    opts.kickPulses && opts.kickPulses.length
      ? opts.kickPulses
      : nodes.filter((n) => n.isPeak).map((n) => n.x);
  const bandLo = width * 0.35;
  const bandHi = width * 0.65;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.pulse;
  ctx.globalAlpha = 0.8;
  for (const px of pulses) {
    if (!Number.isFinite(px) || px < bandLo || px > bandHi) continue;
    const node = nearestNode(nodes, px);
    const h = node ? Math.max(3, node.halfHeight * 0.6) : RIBBON_MIN_HALF;
    ctx.beginPath();
    ctx.moveTo(px, centerY - h);
    ctx.lineTo(px, centerY + h);
    ctx.stroke();
  }
  ctx.restore();

  // 4) Liseré haut + bas (trait 1.5 px, halo léger sauf reducedMotion).
  buildSmoothRibbonPath(ctx, nodes, centerY);
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = palette.rim;
  if (!reducedMotion) {
    ctx.shadowBlur = 6;
    ctx.shadowColor = palette.rim;
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.restore();

  // 5) Guides de sections verticaux + pointillés (frontières de mesures).
  drawSectionGuides(ctx, width, centerY, elapsed, beatSec, pps, palette);
}