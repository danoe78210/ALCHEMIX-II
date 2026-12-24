// ALC-459 — ERGONOMIE DE LA PLAYLIST : le panneau ASSISTANTS IA réellement affiché (fixed, hors
// `overflow: hidden`), la coupe et le déplacement sans alternance d'outil, la lame de prévisualisation,
// les zones de préhension élargies, le zoom sous le curseur et le défilement horizontal.
// Lancement : node --import ./tests/loader.mjs --test tests/alc459Ergonomics.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { panByPixels, zoomWindowForClip } from '$lib/utils/editorPlaylist';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');
const CSS = MODAL.slice(MODAL.indexOf('<style>'));

// ── 1. ZOOM SUR UN CLIP ──────────────────────────────────────────────────────────────────────────
test('ALC-459 — le zoom sur un clip choisit la plus petite fenêtre qui le contient avec de l’air', () => {
  const w = zoomWindowForClip(5, 4, 32);
  assert.equal(w.zoom, 8, '4 mesures → fenêtre de 8 (la plus petite ≥ 1,6 × la durée)');
  assert.equal(w.viewStartBar, 3, 'le clip est centré : M5 → M9 dans une fenêtre M3 → M11');

  const big = zoomWindowForClip(1, 40, 32);
  assert.equal(big.zoom, 'global', 'aucune fenêtre ne le contient : on retombe sur la vue d’ensemble');
  assert.equal(big.viewStartBar, 1);

  const atEnd = zoomWindowForClip(31, 2, 32);
  assert.ok(atEnd.viewStartBar + (atEnd.zoom === 'global' ? 32 : (atEnd.zoom as number)) <= 33.0001, 'la fenêtre ne sort pas de la séquence');
});

// ── 2. DÉFILEMENT HORIZONTAL ────────────────────────────────────────────────────────────────────
test('ALC-459 — la molette horizontale défile la timeline, bornée à la séquence', () => {
  assert.equal(panByPixels(1, 100, 10, 8, 32), 11, '100 px à 10 px/mesure = 10 mesures');
  assert.equal(panByPixels(1, -500, 10, 8, 32), 1, 'jamais avant M1');
  assert.equal(panByPixels(25, 999, 10, 8, 32), 25, 'jamais au-delà du dernier départ possible');
  assert.equal(panByPixels(4, 0, 10, 8, 32), 4, 'un geste nul ne déplace rien');
  assert.equal(panByPixels(4, 50, 0, 8, 32), 25, 'pas de mesure inconnu : borné au dernier départ, jamais NaN');
});

// ── 3. LE PANNEAU DES ASSISTANTS ────────────────────────────────────────────────────────────────
test('ALC-459 — ASSISTANTS IA s’affiche hors du parent `overflow: hidden` (fixed + z-index élevé)', () => {
  assert.match(MODAL, /\.etools \{[^}]*overflow: hidden/s, 'la cause du défaut est toujours là — la barre ne doit rien rogner');
  assert.match(CSS, /\.eaibody \{\s*position: fixed; z-index: 2000;/, 'le panneau est FIXÉ à la vue, au-dessus des pistes');
  assert.match(CSS, /\.eaibody \{[^}]*overflow-y: auto;/, 'et borné en hauteur (défilement interne)');
  assert.match(MODAL, /style="top:\{aiPos\.top\}px;left:\{aiPos\.left\}px;width:\{aiPos\.width\}px;max-height:\{aiPos\.maxHeight\}px"/, 'sa position vient du calcul, pas d’un `calc(100%)`');
  assert.match(MODAL, /bind:this=\{aiSummary\}/, 'le bouton est mesuré');
  assert.match(MODAL, /function placeAssistants\(\): void \{[\s\S]{0,400}?getBoundingClientRect\(\)/, 'position calculée depuis le rectangle du bouton');
  assert.match(MODAL, /window\.addEventListener\('keydown', onKey, true\);/, 'Échap est écouté en CAPTURE (avant la fermeture de l’éditeur)');
  assert.match(MODAL, /if \(aiOpen && !\(aiPanel\?\.contains\(t\) \|\| aiSummary\?\.contains\(t\)\)\) aiOpen = false;/, 'un clic extérieur referme');
  assert.match(MODAL, /use:closeAssistantsOnAction/, 'un assistant déclenché referme le menu (délégation, pas de div cliquable)');
});

test('ALC-459 — chaque assistant du menu est branché sur son handler', () => {
  for (const [id, handler] of [
    ['sample-auto-cut-vocals', 'onclick={autoCutToClips}'],
    ['sample-first-syllable', 'onclick={alignFirstSyllable}'],
    ['sample-negative-space', 'onclick={negativeSpace}'],
    ['sample-json-toggle', 'onclick={() => (jsonOpen = !jsonOpen)}'],
  ] as const) {
    const at = MODAL.indexOf(`data-testid="${id}"`);
    assert.ok(at > 0, `le bouton existe : ${id}`);
    assert.ok(MODAL.slice(at, at + 900).includes(handler), `et il appelle son handler : ${id}`);
  }
});

// ── 4. COUPE SANS ALTERNANCE D'OUTIL ────────────────────────────────────────────────────────────
test('ALC-459 — la flèche est l’outil par défaut et le corps d’un clip se déplace directement', () => {
  // ALC-478 (Cahier v2) : le 4e outil MUET est rétabli — FLÈCHE reste l'outil par défaut.
  assert.ok(MODAL.includes("let playlistTool = $state<'fleche' | 'ciseau' | 'cloner' | 'muet'>('fleche');"),
    'FLÈCHE par défaut, MUET disponible comme 4e outil');
  assert.match(MODAL, /if \(mode === 'fleche'\) \{[\s\S]{0,200}?selectClip\(clip\);/, 'un clic choisit le clip sans rien couper');
  assert.match(MODAL, /onpointerdown=\{\(e\) => \{ if \(tool === 'plage' \|\| e\.shiftKey\) return; beginClipDrag\(e, clip\); \}\}/, 'attraper le corps déplace le clip (contrat ALC-432 conservé)');
  assert.match(MODAL, /dragging\.snapOff = e\.ctrlKey \|\| e\.metaKey;/, 'Ctrl désactive l’aimant pour tout le geste (Maj reste la plage)');
});

test('ALC-459 — couper sous le curseur sans changer d’outil : C, Ctrl+B et le menu du clic droit', () => {
  assert.match(MODAL, /if \(key === 'b'\) \{ e\.preventDefault\(\); cutAtBlade\(\); return; \}/, 'Ctrl+B coupe au curseur');
  assert.match(MODAL, /\(e\.key === 'c' \|\| e\.key === 'C'\)/, 'C coupe au curseur sans changer d’outil');
  assert.match(MODAL, /function cutAtBlade\(\): void \{/, 'la coupe au curseur reste la même loi');
  assert.match(MODAL, /data-testid="sample-clip-menu"/, 'le clic droit ouvre un menu');
  assert.match(MODAL, /data-testid="sample-clipmenu-cut"[\s\S]{0,200}?clipMenuAction\('cut'\)/, 'qui propose « Couper ici »');
  assert.match(MODAL, /function clipMenuAction\(action: [^)]+\): void \{[\s\S]{0,160}?clipMenu = null;/, 'et se referme toujours après l’action');
});

test('ALC-459 — la lame de prévisualisation s’affirme au ciseau', () => {
  assert.match(MODAL, /<span class="eblade" class:cut=\{activeTool\(\) === 'ciseau'\}/, 'la lame suit le pointeur et signale l’outil');
  assert.match(CSS, /\.eblade\.cut \{ width: 2px; background: #edbf7a;/, 'trait doré de 2 px : on voit où la coupe tombera');
  assert.match(MODAL, /data-testid="sample-blade-tip"/, 'et sa position est écrite');
});

// ── 5. ZONES DE PRÉHENSION ─────────────────────────────────────────────────────────────────────
test('ALC-459 — poignées de rognage à 10 px et libellé dans une bande de 14 px hors de la zone de clic', () => {
  assert.match(CSS, /\.egrip \{ position: absolute; top: 14px; bottom: 0; width: 10px;/, 'poignées élargies et sous la bande');
  assert.match(CSS, /\.eclip:hover \.egrip, \.eclip\.sel \.egrip \{ opacity: 1;/, 'visibles au survol et sur le clip sélectionné');
  assert.match(CSS, /\.etag \{\s*\n?\s*position: absolute; left: 0; right: 0; top: 0; height: 14px;/, 'libellé dans une bande fixe');
  assert.match(CSS, /\.etag \{[^}]*pointer-events: none;/, 'jamais cliquable : il ne vole pas le geste');
  assert.match(CSS, /\.esrc \{[^}]*pointer-events: none;/, 'la ligne SEQ/SRC non plus');
  assert.ok(MODAL.includes('.etag, .esrc, .efade, .emute { z-index: 2; }'), 'contrat ALC-442 conservé');
});

// ── 6. ZOOM ET DÉFILEMENT À LA SOURIS ──────────────────────────────────────────────────────────
test('ALC-459 — Ctrl + molette zoome sous le curseur, molette horizontale défile', () => {
  assert.match(MODAL, /viewStartBar = panStartForZoom\(cursorBar, fraction, nextBars, totalBars\);/, 'le zoom est centré sous le pointeur');
  assert.match(MODAL, /viewStartBar = panByPixels\(viewStart, e\.deltaX \|\| e\.deltaY, pxPerBar, zoomBars, totalBars\);/, 'la molette horizontale défile la timeline');
  assert.match(MODAL, /if \(!\(e\.shiftKey \|\| Math\.abs\(e\.deltaX\) > Math\.abs\(e\.deltaY\)\)\) return;/, 'le défilement vertical des voies n’est pas détourné');
  assert.match(MODAL, /ondblclick=\{\(e\) => \{ e\.stopPropagation\(\); zoomOnClip\(clip\); \}\}/, 'double-clic = zoom sur le clip');
});