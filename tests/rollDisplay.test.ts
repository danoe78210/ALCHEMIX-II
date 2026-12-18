// ALC-314 : tests `node --test` du formatage HUMAIN du Rouleau de Partition — module PUR
// (`src/lib/utils/rollDisplay.ts`), donc testable hors compilation Svelte 5 (les runes ne se
// compilent pas sous `node --test`, conformément à la convention du dépôt).
// Lancement : node --import ./tests/loader.mjs --test tests/rollDisplay.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  axisBarsForScore,
  beatSecOf,
  deckBarsOf,
  formatDeckStemsSummary,
  formatRollCommentary,
} from '$lib/utils/rollDisplay';

test('ALC-314 : les stems sont annoncés en français lisible (plus aucun sigle V / B / Bs / I)', () => {
  // Cas imposés par le ticket.
  assert.equal(formatDeckStemsSummary(['drums', 'bass', 'other']), 'Batterie + Basse + Instru');
  assert.equal(formatDeckStemsSummary(['vocals']), 'Voix A');

  // Ordre stable : voix d'abord, puis batterie, basse, instruments — quel que soit l'ordre reçu.
  assert.equal(formatDeckStemsSummary(['other', 'drums', 'bass', 'vocals']), 'Voix A + Batterie + Basse + Instru');

  // ALC-334 : la voix est nommée des DEUX côtés (« Voix A » / « Voix B ») — un « Voix » nu sur la
  // platine A rendait toute alternance A ↔ B illisible sur le Rouleau (l'utilisateur ne voyait que
  // « Voix B », répété sur la majorité des sections).
  assert.equal(formatDeckStemsSummary(['vocals'], { deck: 'A' }), 'Voix A');
  assert.equal(formatDeckStemsSummary(['vocals'], { deck: 'B' }), 'Voix B');
  assert.equal(formatDeckStemsSummary(['drums', 'vocals'], { deck: 'B' }), 'Voix B + Batterie');

  // Instrumental seul et filtres programmés par le Chef IA.
  assert.equal(formatDeckStemsSummary(['other']), 'Instru seule');
  assert.equal(formatDeckStemsSummary(['other'], { deck: 'B' }), 'Instru');
  assert.equal(formatDeckStemsSummary(['other'], { filter: 'lpf' }), 'Instru filtrée (LPF)');
  assert.equal(formatDeckStemsSummary(['other'], { deck: 'B', filter: 'lpf' }), 'Instru filtré (LPF)');
  assert.equal(formatDeckStemsSummary(['drums', 'other'], { filter: 'hpf' }), 'Batterie + Instru (HPF)');
  // Un filtre neutre (`none`) ou absent n'annote rien.
  assert.equal(formatDeckStemsSummary(['drums'], { filter: 'none' }), 'Batterie');
  assert.equal(formatDeckStemsSummary(['drums'], { filter: null }), 'Batterie');

  // Platine muette : « Silence » côté A (le DJ lit ce qu'il n'entend pas), « — » côté B.
  assert.equal(formatDeckStemsSummary([], { emptyLabel: 'Silence' }), 'Silence');
  assert.equal(formatDeckStemsSummary([]), '—');
  assert.equal(formatDeckStemsSummary(null), '—');
  // Un stem inconnu (partition exotique) est ignoré plutôt qu'affiché en sigle.
  assert.equal(formatDeckStemsSummary(['vocals', 'kazoo']), 'Voix A');
});

test('ALC-314 : la phrase de conduite annonce la section courante et la prochaine transition', () => {
  assert.equal(
    formatRollCommentary('Intro instrumentale A', 1, 'Entrée Voix B', 9),
    'Maintenant : Intro instrumentale A • À M9 : Entrée Voix B'
  );
  // Dernière section de la partition : plus de transition à annoncer.
  assert.equal(
    formatRollCommentary('Outro commune', 96, null, null),
    'Maintenant : Outro commune • Dernière section'
  );
  // Libellé manquant : repli sur le numéro de mesure, jamais une phrase amputée.
  assert.equal(formatRollCommentary(null, 7, null, null), 'Maintenant : M7 • Dernière section');
  assert.equal(formatRollCommentary('   ', 3, 'Climax', 40), 'Maintenant : M3 • À M40 : Climax');
});

test('ALC-314 : l’échelle du Rouleau et le compteur partagent le même calcul que le bandeau', () => {
  // Sans partition : panoramique complète du morceau.
  assert.equal(axisBarsForScore({ lastChapterEnd: 40, barsA: 227, barsB: 96, totalBars: 227, hasScore: false }), 227);
  // Avec partition : l'axe EST l'étendue réelle du score — aucun rembourrage, aucune largeur de platine
  // ne vient gonfler l'axe et tasser la partition (ALC-349).
  assert.equal(axisBarsForScore({ lastChapterEnd: 60, barsA: 227, barsB: 96, totalBars: 227, hasScore: true }), 60);
  // L'étendue du score ne dépasse jamais la durée du morceau (borne haute absolue).
  assert.equal(axisBarsForScore({ lastChapterEnd: 95, barsA: 227, barsB: 227, totalBars: 227, hasScore: true }), 95);
  // Timeline sans repère exploitable (`lastChapterEnd <= 1`) : repli sur la plus courte des deux platines.
  assert.equal(axisBarsForScore({ lastChapterEnd: 1, barsA: 227, barsB: 96, totalBars: 227, hasScore: true }), 96);
  // Jamais au-delà du morceau, jamais en dessous de 1 mesure.
  assert.equal(axisBarsForScore({ lastChapterEnd: 400, barsA: 120, barsB: 90, totalBars: 120, hasScore: true }), 120);
  // Entrées dégénérées (aucune durée connue) : jamais 0 ni NaN — le plafond `totalBars` ramène à 1.
  assert.equal(axisBarsForScore({ lastChapterEnd: 0, barsA: 0, barsB: 0, totalBars: 0, hasScore: true }), 1);

  // Tempo / octave de grille : mêmes garde-fous que le Beatgrid.
  assert.equal(beatSecOf(120), 0.5);
  assert.equal(beatSecOf(120, 2), 0.25);
  assert.equal(beatSecOf(0), 0.5); // BPM absent → 120 BPM de repli, jamais NaN
  assert.equal(deckBarsOf(240, 0.5), 120);
  assert.equal(deckBarsOf(0, 0.5), 1);
  assert.equal(deckBarsOf(240, 0), 120); // temps dégénéré → repli 0.5 s, pas d'Infinity
});
