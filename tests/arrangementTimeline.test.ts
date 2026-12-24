// ALC-346 (suite) — chronologie VERTICALE du panneau « Aperçu graphique du mashup ».
// Les lois sont pures (`$lib/utils/arrangementTimeline`) : hauteur ∝ durée réelle avec plancher et
// plafond, graduations toutes les 4 mesures, fenêtre réellement visible (dégradé de fin + compteur
// « blocs hors champ »). La vue ne fait que rendre ces nombres.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementTimeline.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  arrangementVerticalTimeline,
  timelineBarTopPx,
  timelineRowHeight,
  timelineRulerTicks,
  timelineVisibleWindow,
  TIMELINE_ROW_COMPACT_PX,
  TIMELINE_ROW_MAX_PX,
  TIMELINE_ROW_MIN_PX,
  TIMELINE_ROW_ROOMY_PX,
  TIMELINE_RULER_EVERY_BARS,
} from '$lib/utils/arrangementTimeline';
import { arrangementBlockSpans, type ArrangementEditorBlock } from '$lib/audio/stemMix';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MODAL = read('../src/lib/components/ArrangementEditorModal.svelte');

/** Tour A (8 mes) → réponse B (8 mes) → respiration (8 mes, fin ouverte). */
const BLOCKS: ArrangementEditorBlock[] = [
  { bar: 1, label: 'Tour 1 Voix A', deckA: ['vocals', 'drums', 'bass', 'other'], deckB: [], filterA: 'none', filterB: 'none' },
  { bar: 9, label: 'Réponse Voix B', deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], filterA: 'none', filterB: 'hpf' },
  { bar: 17, label: 'Respiration', deckA: ['drums', 'bass', 'other'], deckB: [], filterA: 'lpf', filterB: 'none' },
];

test('hauteur d’une ligne : proportionnelle à la durée, jamais sous 34 px ni au-dessus de 120 px', () => {
  const tl = arrangementVerticalTimeline(arrangementBlockSpans(BLOCKS));
  // 3 blocs de 8 mesures : durée identique → hauteurs identiques, et la plus longue atteint le plafond.
  assert.deepEqual(tl.rows.map((r) => r.bars), [8, 8, 8]);
  assert.deepEqual(tl.rows.map((r) => r.heightPx), [TIMELINE_ROW_MAX_PX, TIMELINE_ROW_MAX_PX, TIMELINE_ROW_MAX_PX]);

  // Un bloc court garde le plancher, un bloc long le plafond, un bloc intermédiaire se place entre eux.
  const long: ArrangementEditorBlock[] = [
    { bar: 1, label: 'Intro', deckA: ['other'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 33, label: 'Court', deckA: ['other'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 35, label: 'Moyen', deckA: ['other'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 43, label: 'Fin', deckA: ['other'], deckB: [], filterA: 'none', filterB: 'none' },
  ];
  const rows = arrangementVerticalTimeline(arrangementBlockSpans(long)).rows;
  assert.deepEqual(rows.map((r) => r.bars), [32, 2, 8, 8]);
  assert.equal(rows[0].heightPx, TIMELINE_ROW_MAX_PX, 'le bloc le plus long atteint le plafond');
  assert.ok(rows[1].heightPx >= TIMELINE_ROW_MIN_PX && rows[1].heightPx < rows[2].heightPx, 'un bloc court reste au-dessus du plancher, plus petit qu’un bloc moyen');
  assert.ok(rows[2].heightPx < rows[0].heightPx, 'entre plancher et plafond, la durée gouverne');
  assert.ok(rows.every((r) => r.heightPx >= TIMELINE_ROW_MIN_PX && r.heightPx <= TIMELINE_ROW_MAX_PX), 'toutes les lignes restent dans les bornes');

  // Loi de hauteur seule : monotone en mesures, bornée aux deux extrémités, jamais NaN.
  const h = (bars: number) => timelineRowHeight(bars, 10);
  assert.ok(h(1) <= h(2) && h(2) <= h(20));
  assert.ok(h(0) >= TIMELINE_ROW_MIN_PX, 'durée absente : une mesure, jamais zéro pixel');
  assert.ok(h(Number.NaN) >= TIMELINE_ROW_MIN_PX);
  assert.equal(h(999), TIMELINE_ROW_MAX_PX);
  assert.equal(timelineRowHeight(4, 0), TIMELINE_ROW_MIN_PX, 'échelle nulle : repli au plancher');
});

test('lignes empilées : ordre des mesures, positions sans trou et hauteur totale exacte', () => {
  const tl = arrangementVerticalTimeline(arrangementBlockSpans(BLOCKS));
  assert.deepEqual(tl.rows.map((r) => r.bar), [1, 9, 17]);
  assert.deepEqual(tl.rows.map((r) => r.index), [0, 1, 2], 'index du bloc d’origine conservé (surbrillance partagée)');
  // Chaque ligne démarre sous la précédente, gouttière comprise.
  for (let i = 1; i < tl.rows.length; i++) {
    const prev = tl.rows[i - 1];
    const gap = tl.rows[i].topPx - (prev.topPx + prev.heightPx);
    assert.ok(gap >= 0 && gap <= 4, `gouttière régulière (${gap} px)`);
  }
  const last = tl.rows[tl.rows.length - 1];
  assert.equal(tl.totalPx, last.topPx + last.heightPx, 'la hauteur du canevas épouse la dernière ligne');
  assert.equal(tl.totalBars, 24);

  // Une ligne « dense » n'apparaît qu'en dessous du seuil de lisibilité.
  assert.equal(tl.rows[0].compact, false);
  assert.ok(TIMELINE_ROW_ROOMY_PX > TIMELINE_ROW_COMPACT_PX, 'seuil « haute » au-dessus du seuil dense');
  const dense = arrangementVerticalTimeline(arrangementBlockSpans(BLOCKS), { maxPx: 40 });
  assert.equal(dense.rows[0].heightPx <= TIMELINE_ROW_COMPACT_PX, true);
  assert.equal(dense.rows.every((r) => r.compact), true);
});

test('règle de temps : graduation toutes les 4 mesures, majeure toutes les 16', () => {
  const tl = arrangementVerticalTimeline(arrangementBlockSpans(BLOCKS));
  assert.deepEqual(tl.ticks.map((t) => t.bar), [4, 8, 12, 16, 20, 24], 'toutes les 4 mesures, dans la portée réelle');
  assert.equal(TIMELINE_RULER_EVERY_BARS, 4);
  assert.deepEqual(tl.ticks.map((t) => t.major), [false, false, false, true, false, false], 'M16 est majeure');
  // Les graduations descendent strictement avec la mesure et restent dans le canevas.
  for (const t of tl.ticks) assert.ok(t.topPx >= 0 && t.topPx <= tl.totalPx, `M${t.bar} dans le canevas`);
  for (let i = 1; i < tl.ticks.length; i++) assert.ok(tl.ticks[i].topPx > tl.ticks[i - 1].topPx);

  // Position d'une mesure : début de sa ligne, fin de la précédente, jamais hors bornes.
  assert.equal(timelineBarTopPx(tl.rows, 1), tl.rows[0].topPx);
  assert.ok(Math.abs(timelineBarTopPx(tl.rows, 5)! - (tl.rows[0].topPx + tl.rows[0].heightPx / 2)) < 0.5);
  assert.equal(timelineBarTopPx(tl.rows, 9), tl.rows[1].topPx);
  assert.equal(timelineBarTopPx([], 3), null);

  // Un bloc de 4 mesures commence sur M1 : la première graduation tombe sur M4, pas M1.
  const ticks = timelineRulerTicks(arrangementVerticalTimeline(arrangementBlockSpans(BLOCKS)).rows, 24);
  assert.equal(ticks[0].bar, 4);
});

test('blocs hors champ : comptés au-dessus et en dessous, jamais devinés', () => {
  const tl = arrangementVerticalTimeline(arrangementBlockSpans(BLOCKS));
  const [, middle] = tl.rows;
  // Fenêtre calée sur la 2ᵉ ligne : une au-dessus, une en dessous, une entièrement visible.
  const w = timelineVisibleWindow(tl.rows, middle.topPx, middle.heightPx);
  assert.equal(w.firstVisible, 1);
  assert.equal(w.lastVisible, 1);
  assert.equal(w.hiddenAbove, 1);
  assert.equal(w.hiddenBelow, 1);

  // Vue complète : rien hors champ, aucune chute à signaler.
  const all = timelineVisibleWindow(tl.rows, 0, tl.totalPx);
  assert.equal(all.hiddenAbove, 0);
  assert.equal(all.hiddenBelow, 0);
  assert.equal(all.firstVisible, 0);
  assert.equal(all.lastVisible, tl.rows.length - 1);

  // Vue en haut du canevas : tout ce qui suit est hors champ.
  const head = timelineVisibleWindow(tl.rows, 0, tl.rows[0].heightPx);
  assert.equal(head.hiddenAbove, 0);
  assert.equal(head.hiddenBelow, 2);

  // Entrées dégénérées : ni NaN ni négatif.
  assert.deepEqual(timelineVisibleWindow([], 0, 100), { firstVisible: -1, lastVisible: -1, hiddenAbove: 0, hiddenBelow: 0 });
  const nan = timelineVisibleWindow(tl.rows, Number.NaN, Number.NaN);
  assert.equal(nan.hiddenBelow, tl.rows.length);
});

test('modale : une seule vue — la mini-carte remplace les deux orientations (ALC-385)', () => {
  // Le choix d'orientation disparaît AVEC la seconde vue : il n'y a plus deux affichages à tenir.
  assert.ok(!MODAL.includes('previewMode'), 'plus d’état d’orientation dans le composant');
  assert.ok(!MODAL.includes('data-testid={`preview-mode-${mode.id}`}'), 'plus de bascule à deux états');
  assert.ok(MODAL.includes('class="vz-strip"') && MODAL.includes('class="vz-map-seg"'), 'une seule vue : la mini-carte');
  // Les segments restent issus de la loi pure : aucune durée recalculée dans la vue.
  assert.ok(MODAL.includes('#each spans as span (span.index)'), 'les segments viennent de la loi pure');
  assert.ok(MODAL.includes('class="vz-bar-chip"') && MODAL.includes('class="vz-dur"'), 'mesure et durée dans la même cellule');
  assert.ok(/\{ deck: 'A' as const, tone: 'a' \}, \{ deck: 'B' as const, tone: 'b' \}/.test(MODAL), 'A puis B, émeraude puis bleu');
  // Le lien carte ↔ liste est un clic, pas une synchronisation à l’œil.
  assert.ok(MODAL.includes('onclick={() => selectFromMap(span.index)}'), 'clic sur la carte = aller au bloc');
  assert.ok(MODAL.includes("data-active={activeIndex === i ? 'true' : 'false'}"), 'la rangée montre qu’elle est sélectionnée');
});