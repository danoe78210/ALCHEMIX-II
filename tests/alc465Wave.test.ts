// ALC-465 — ZOOM VERTICAL DE LA FORME D'ONDE : ce qui manquait pour lire une attaque.
// Contrat : les quatre crans, l'ajustement à la piste, le plancher de 1 px, et la borne à la piste.
// Lancement : node --import ./tests/loader.mjs --test tests/alc465Wave.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');
const MARKUP = MODAL.slice(MODAL.lastIndexOf('</script>'), MODAL.indexOf('<style>'));

test('ALC-465 — quatre crans de hauteur (×0,5 · ×1 · ×2 · ×4) et un ajustement', () => {
  assert.match(MODAL, /const WAVE_GAINS = \[0\.5, 1, 2, 4\] as const;/, 'les crans sont une constante nommée');
  // Le testid est CONSTRUIT à partir du cran : on vérifie le gabarit, pas une valeur figée.
  assert.match(MARKUP, /data-testid=\{`sample-wave-gain-\$\{String\(g\)\.replace\('\.', '_'\)\}`\}/, 'les crans portent leur valeur dans le testid');
  assert.match(MARKUP, /\(\{WAVE_GAINS as g \(g\)\}\)|\{#each WAVE_GAINS as g \(g\)\}/, 'la vue boucle sur la constante des crans');
  assert.match(MARKUP, /data-testid="sample-wave-fit"/, 'ajuster à la piste');
  assert.match(MARKUP, /role="group" aria-label="Hauteur de la forme d’onde"/, 'le groupe est nommé pour les lecteurs d’écran');
  assert.match(MARKUP, /aria-pressed=\{waveGain === g\}/, 'l’état est exposé, pas seulement coloré');
});

test('ALC-465 — le gain et l’ajustement descendent jusqu’au moteur de tracé', () => {
  assert.match(MODAL, /return \{ peaks: w\.peaks, rms, deck: clip\.deck, gain: waveGain, fit: waveFit \};/, 'le paquet de tracés porte les deux réglages');
  assert.match(MODAL, /type WavePaint = \{[\s\S]{0,400}?gain: number;[\s\S]{0,120}?fit: boolean;/, 'le type du tracé les déclare');
  assert.match(MODAL, /const gain = \(Number\.isFinite\(current\.gain\) && current\.gain > 0 \? current\.gain : 1\) \/ ref;/, 'gain appliqué, jamais NaN');
  assert.match(MODAL, /const ref = current\.fit \? Math\.max\(0\.06, maxPeak\) : 1;/, 'l’ajustement rapporte le maximum du CLIP, avec un plancher');
});

test('ALC-465 — le tracé est BORNÉ à la piste (le zoom écrête comme une Playlist, il ne déborde pas)', () => {
  assert.match(MODAL, /const scale = \(v: number\): number => Math\.min\(1, Math\.max\(0, v \* gain\)\);/, 'échelle bornée 0..1');
  assert.match(MODAL, /ctx\.lineTo\(i, mid - scale\(rms\[i\]\) \* amp\);/, 'le corps RMS passe par l’échelle');
  assert.match(MODAL, /const v = Math\.max\(0\.5, scale\(peaks\[i\]\) \* amp\);/, 'les pics aussi');
});

test('ALC-465 — plancher de 1 px : une attaque faible reste visible', () => {
  assert.match(MODAL, /if \(!\(peaks\[i\] > 0\)\) continue;/, 'seul le vrai silence est sauté');
  assert.ok(!MODAL.includes('if (v <= 0.35) continue;'), 'plus de seuil qui effaçait les attaques faibles');
  assert.match(MODAL, /ctx\.fillRect\(i, mid - v, bar, Math\.max\(1, v \* 2\)\);/, 'la barre de crête fait au moins 1 px');
});

test('ALC-465 — le réglage est dans la rangée du zoom horizontal, pas dans un menu', () => {
  const panrow = MARKUP.slice(MARKUP.indexOf('class="epanrow"'), MARKUP.indexOf('class="erulerrow"'));
  assert.ok(panrow.includes('sample-wave-gain'), 'les crans vivent avec le panoramique');
  assert.ok(panrow.includes('sample-pan-window'), 'et la fenêtre panoramique est toujours là');
});