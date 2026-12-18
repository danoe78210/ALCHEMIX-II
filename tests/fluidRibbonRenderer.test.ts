// ALC-ribbon : tests `node --test` du moteur de rendu du ruban fluide.
// Module pur `src/lib/utils/fluidRibbonRenderer.ts` (Canvas 2D uniquement, aucun Svelte/DOM).
// Vérifie : bornes, absence de NaN, plancher minimal, symétrie, stabilité du mapping temps↔X,
// Bézier sans segment droit, trame clippée, prise en compte de reducedMotion.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sampleFluidRibbonNodes,
  buildSmoothRibbonPath,
  drawFluidEnergyRibbon,
  ribbonOutline,
  RIBBON_MIN_HALF,
  RIBBON_MAX_HALF,
  type FluidRibbonNode,
  type FluidRibbonDrawOptions,
} from '$lib/utils/fluidRibbonRenderer';

// ── Contexte Canvas 2D instrumenté (aucun DOM) ────────────────────────────────────
class MockGradient {
  stops: string[] = [];
  addColorStop(offset: number, color: string): void {
    if (!Number.isFinite(offset)) throw new Error(`offset non fini: ${offset}`);
    this.stops.push(`${offset}:${color}`);
  }
}

class MockCtx {
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  globalAlpha = 1;
  shadowColor = '';
  maxShadowBlur = 0;
  private shadow = 0;

  saveDepth = 0;
  maxSaveDepth = 0;
  saveCount = 0;
  restoreCount = 0;
  clipCount = 0;
  fillCount = 0;
  strokeCount = 0;
  fillRectCount = 0;
  bezierCount = 0;
  lineCount = 0;
  closeCount = 0;
  dashCount = 0;

  get shadowBlur(): number {
    return this.shadow;
  }
  set shadowBlur(v: number) {
    this.shadow = v;
    if (v > this.maxShadowBlur) this.maxShadowBlur = v;
  }

  private nums(...vals: number[]): void {
    for (const v of vals) {
      if (!Number.isFinite(v)) throw new Error(`coordonnée non finie: ${v}`);
    }
  }

  save(): void {
    this.saveCount += 1;
    this.saveDepth += 1;
    if (this.saveDepth > this.maxSaveDepth) this.maxSaveDepth = this.saveDepth;
  }
  restore(): void {
    this.restoreCount += 1;
    this.saveDepth -= 1;
  }
  beginPath(): void {
    /* noop */
  }
  closePath(): void {
    this.closeCount += 1;
  }
  moveTo(x: number, y: number): void {
    this.nums(x, y);
  }
  lineTo(x: number, y: number): void {
    this.nums(x, y);
    this.lineCount += 1;
  }
  bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.nums(a, b, c, d, e, f);
    this.bezierCount += 1;
  }
  fill(): void {
    this.fillCount += 1;
  }
  stroke(): void {
    this.strokeCount += 1;
  }
  clip(): void {
    this.clipCount += 1;
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.nums(x, y, w, h);
    this.fillRectCount += 1;
  }
  setLineDash(_segments: number[]): void {
    this.dashCount += 1;
  }
  createLinearGradient(...vals: number[]): MockGradient {
    this.nums(...vals);
    return new MockGradient();
  }
}

function ctx(): CanvasRenderingContext2D {
  return new MockCtx() as unknown as CanvasRenderingContext2D;
}
function asMock(c: CanvasRenderingContext2D): MockCtx {
  return c as unknown as MockCtx;
}

function fillEnvelope(bins: number, value: number): Float32Array {
  const env = new Float32Array(bins);
  env.fill(value);
  return env;
}

function allFinite(nodes: FluidRibbonNode[]): boolean {
  return nodes.every(
    (n) =>
      Number.isFinite(n.x) &&
      Number.isFinite(n.halfHeight) &&
      Number.isFinite(n.energy) &&
      Number.isFinite(n.bassEnergy),
  );
}

// ── Enveloppe vide / entrées dégénérées ───────────────────────────────────────────
test('ALC-ribbon : enveloppe vide → aucun nœud', () => {
  assert.deepEqual(sampleFluidRibbonNodes(new Float32Array(0), 0, 10, 60, 640, 4), []);
  assert.deepEqual(sampleFluidRibbonNodes([], 0, 10, 60, 640, 4), []);
});

test('ALC-ribbon : enveloppe absente / null → aucun nœud', () => {
  assert.deepEqual(sampleFluidRibbonNodes(null, 0, 10, 60, 640, 4), []);
  assert.deepEqual(sampleFluidRibbonNodes(undefined, 0, 10, 60, 640, 4), []);
});

test('ALC-ribbon : largeur nulle ou pas nul → aucun nœud (pas de division par zéro)', () => {
  const env = fillEnvelope(32, 0.5);
  assert.deepEqual(sampleFluidRibbonNodes(env, 0, 10, 60, 0, 4), []);
  assert.deepEqual(sampleFluidRibbonNodes(env, 0, 10, 60, 640, 0), []);
  assert.deepEqual(sampleFluidRibbonNodes(env, 0, 10, 60, -10, 4), []);
  assert.deepEqual(sampleFluidRibbonNodes(env, 0, 10, 60, 640, -4), []);
});

test('ALC-ribbon : durée nulle → nœuds finis, aucun NaN', () => {
  const env = fillEnvelope(32, 0.7);
  const nodes = sampleFluidRibbonNodes(env, 0, 10, 0, 100, 10);
  assert.ok(nodes.length > 0);
  assert.equal(allFinite(nodes), true);
  for (const n of nodes) assert.ok(n.halfHeight >= RIBBON_MIN_HALF);
});

test('ALC-ribbon : temps/entrées non finis → nœuds finis', () => {
  const env = fillEnvelope(32, 0.4);
  const nodes = sampleFluidRibbonNodes(env, NaN, Infinity, 60, 100, 10);
  assert.equal(allFinite(nodes), true);
});

// ── Enveloppe constante ───────────────────────────────────────────────────────────
test('ALC-ribbon : enveloppe constante → énergie uniforme, bornes respectées', () => {
  const env = fillEnvelope(64, 0.5);
  const nodes = sampleFluidRibbonNodes(env, 0, 60, 60, 600, 6);
  assert.ok(nodes.length >= 2);
  for (const n of nodes) {
    assert.ok(Math.abs(n.energy - 0.5) < 1e-6, `énergie attendue 0.5, reçu ${n.energy}`);
    assert.ok(n.halfHeight >= RIBBON_MIN_HALF && n.halfHeight <= RIBBON_MAX_HALF);
    assert.equal(n.isPeak, false, 'un plateau constant ne produit aucun pic');
  }
  assert.equal(allFinite(nodes), true);
});

// ── Enveloppe à pics : bornes, plancher, symétrie ─────────────────────────────────
test('ALC-ribbon : enveloppe à pics → bornes, plancher minimal, pics détectés', () => {
  const bins = 200;
  const env = new Float32Array(bins);
  // Bosse centrale réaliste (largeur ~9 bins) : silences à 0, sommet à 1.
  const spike = 100;
  for (let i = 0; i < bins; i++) {
    const d = Math.abs(i - spike);
    if (d <= 4) env[i] = 1 - d / 5;
  }
  const nodes = sampleFluidRibbonNodes(env, 0, 100, 100, 1000, 5);
  assert.equal(allFinite(nodes), true);

  let sawPeak = false;
  let minHalf = Infinity;
  let maxHalf = -Infinity;
  for (const n of nodes) {
    assert.ok(n.halfHeight >= RIBBON_MIN_HALF - 1e-9, 'plancher minimal discret respecté');
    assert.ok(n.halfHeight <= RIBBON_MAX_HALF + 1e-9, 'plafond respecté');
    assert.ok(n.energy >= 0 && n.energy <= 1);
    assert.ok(n.bassEnergy >= 0 && n.bassEnergy <= 1);
    if (n.isPeak) sawPeak = true;
    minHalf = Math.min(minHalf, n.halfHeight);
    maxHalf = Math.max(maxHalf, n.halfHeight);
  }
  assert.equal(sawPeak, true, 'le pic central doit être marqué isPeak');
  assert.ok(Math.abs(minHalf - RIBBON_MIN_HALF) < 0.05, 'le silence retombe au plancher');
  assert.ok(maxHalf > RIBBON_MAX_HALF * 0.8, 'le pic monte vers le plafond');
});

test('ALC-ribbon : contour haut/bas symétrique autour de centerY', () => {
  const env = fillEnvelope(64, 0.6);
  const nodes = sampleFluidRibbonNodes(env, 0, 60, 60, 240, 8);
  const centerY = 57.5;
  const { top, bottom } = ribbonOutline(nodes, centerY);
  assert.equal(top.length, nodes.length);
  assert.equal(bottom.length, nodes.length);
  for (let i = 0; i < top.length; i++) {
    assert.equal(top[i].x, bottom[i].x, 'même X pour haut et bas');
    assert.ok(Math.abs(top[i].y + bottom[i].y - 2 * centerY) < 1e-9, 'miroir exact');
  }
});

// ── Mapping temps ↔ X stable autour de la tête de lecture centrale ────────────────
test('ALC-ribbon : X suit une grille fixe indépendante du temps', () => {
  const env = fillEnvelope(64, 0.5);
  const nodes = sampleFluidRibbonNodes(env, 10, 30, 60, 100, 10);
  for (let i = 0; i < nodes.length; i++) {
    const expected = Math.min(100, i * 10);
    assert.equal(nodes[i].x, expected, 'x = i * step (dernier = largeur)');
  }
});

test('ALC-ribbon : temps à X central = tête de lecture (fenêtre symétrique)', () => {
  // Enveloppe rampe : env[i] = i/(bins-1) ≈ t/dur → l'énergie reflète le temps.
  const bins = 1000;
  const env = new Float32Array(bins);
  for (let i = 0; i < bins; i++) env[i] = i / (bins - 1);

  const dur = 100;
  const span = 20;
  const ph = 50;
  const width = 600;
  const nodes = sampleFluidRibbonNodes(env, ph - span / 2, ph + span / 2, dur, width, 6);
  const center = nodes[Math.floor(nodes.length / 2)];
  assert.ok(Math.abs(center.energy - ph / dur) < 0.02, 'le centre échantillonne t = ph');

  const rightEdge = nodes[nodes.length - 1];
  assert.ok(
    Math.abs(rightEdge.energy - (ph + span / 2) / dur) < 0.02,
    'le bord droit échantillonne t = ph + span/2',
  );
});

test('ALC-ribbon : décaler la tête de lecture décale linéairement le temps par X', () => {
  const bins = 1000;
  const env = new Float32Array(bins);
  for (let i = 0; i < bins; i++) env[i] = i / (bins - 1);
  const dur = 100;
  const span = 20;
  const width = 600;

  const a = sampleFluidRibbonNodes(env, 40, 60, dur, width, 6);
  const b = sampleFluidRibbonNodes(env, 42, 62, dur, width, 6);
  assert.equal(a.length, b.length, 'même nombre de nœuds');
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].x, b[i].x, 'la grille X est identique');
    // Δt = 2 s sur une durée de 100 s → Δénergie ≈ 0.02 à chaque X.
    assert.ok(Math.abs(b[i].energy - a[i].energy - 2 / dur) < 0.01, 'décalage linéaire et stable');
  }
});

// ── Bézier : courbes uniquement, contour fermé ────────────────────────────────────
test('ALC-ribbon : buildSmoothRibbonPath — Bézier cubiques, zéro segment droit, fermé', () => {
  const env = new Float32Array(80);
  for (let i = 0; i < env.length; i++) env[i] = 0.3 + 0.6 * Math.abs(Math.sin(i / 7));
  const nodes = sampleFluidRibbonNodes(env, 0, 80, 80, 200, 10);
  const c = ctx();
  buildSmoothRibbonPath(c, nodes, 40);
  const m = asMock(c);

  // n nœuds → (n-1) haut + 1 nez droit + (n-1) bas + 1 nez gauche = 2n Béziers.
  assert.equal(m.bezierCount, 2 * nodes.length, 'une courbe cubique par segment');
  assert.equal(m.lineCount, 0, 'aucun segment droit : pas d’angle cassé');
  assert.ok(m.closeCount >= 1, 'contour fermé');
  assert.equal(m.saveDepth, 0);
});

test('ALC-ribbon : buildSmoothRibbonPath — nœuds vides / un seul nœud sûrs', () => {
  const c0 = ctx();
  buildSmoothRibbonPath(c0, [], 30);
  assert.equal(asMock(c0).bezierCount, 0);

  const single: FluidRibbonNode[] = [
    { x: 50, halfHeight: 10, energy: 0.4, bassEnergy: 0.3, isPeak: false },
  ];
  const c1 = ctx();
  buildSmoothRibbonPath(c1, single, 30);
  const m1 = asMock(c1);
  assert.ok(m1.bezierCount >= 2, 'lentille fermée pour un nœud unique');
  assert.ok(m1.closeCount >= 1);
});

// ── drawFluidEnergyRibbon : trame clippée, liseré, reducedMotion ─────────────────
function baseOpts(nodes: FluidRibbonNode[]): FluidRibbonDrawOptions {
  return {
    deck: 'A',
    nodes,
    widthPx: 640,
    heightPx: 115,
    centerY: 57.5,
    elapsedSeconds: 12.3,
    beatSec: 0.5,
  };
}

test('ALC-ribbon : drawFluidEnergyRibbon — trame clippée, remplissage et liseré', () => {
  const env = new Float32Array(120);
  for (let i = 0; i < env.length; i++) env[i] = 0.2 + 0.7 * Math.abs(Math.cos(i / 9));
  const nodes = sampleFluidRibbonNodes(env, 0, 120, 120, 640, 4);
  const c = ctx();
  drawFluidEnergyRibbon(c, baseOpts(nodes));
  const m = asMock(c);

  assert.ok(m.clipCount >= 1, 'la trame dot-matrix est clippée sur le contour');
  assert.ok(m.fillRectCount > 50, 'micro-points dessinés');
  assert.ok(m.fillCount >= 1, 'remplissage dégradé');
  assert.ok(m.strokeCount >= 1, 'liseré haut/bas');
  assert.equal(m.saveDepth, 0, 'save/restore équilibrés');
  assert.ok(m.maxShadowBlur > 0, 'halo léger présent hors reducedMotion');
});

test('ALC-ribbon : drawFluidEnergyRibbon — platine B sans erreur', () => {
  const nodes = sampleFluidRibbonNodes(fillEnvelope(64, 0.5), 0, 60, 60, 640, 8);
  const c = ctx();
  drawFluidEnergyRibbon(c, { ...baseOpts(nodes), deck: 'B' });
  const m = asMock(c);
  assert.equal(m.saveDepth, 0);
  assert.ok(m.fillRectCount > 50);
});

test('ALC-ribbon : reducedMotion supprime les halos lourds, trame toujours tracée', () => {
  const env = new Float32Array(120);
  for (let i = 0; i < env.length; i++) env[i] = 0.2 + 0.7 * Math.abs(Math.cos(i / 9));
  const nodes = sampleFluidRibbonNodes(env, 0, 120, 120, 640, 4);
  const c = ctx();
  drawFluidEnergyRibbon(c, { ...baseOpts(nodes), reducedMotion: true });
  const m = asMock(c);
  assert.equal(m.maxShadowBlur, 0, 'aucun halo lourd en reducedMotion');
  assert.ok(m.fillRectCount > 50, 'la trame reste dessinée');
  assert.equal(m.saveDepth, 0);
});

test('ALC-ribbon : drawFluidEnergyRibbon — nœuds vides = no-op', () => {
  const c = ctx();
  drawFluidEnergyRibbon(c, baseOpts([]));
  const m = asMock(c);
  assert.equal(m.saveCount, 0);
  assert.equal(m.fillRectCount, 0);
  assert.equal(m.fillCount, 0);
});