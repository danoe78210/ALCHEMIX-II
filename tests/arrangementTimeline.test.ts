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

test('modale : chronologie verticale, bascule conservée vers les pistes horizontales', () => {
  // Bascule : verticale par défaut, horizontale toujours disponible.
  assert.ok(MODAL.includes("let previewMode = $state<'vertical' | 'horizontal'>('vertical')"), 'vue verticale par défaut');
  assert.ok(MODAL.includes('data-testid={`preview-mode-${mode.id}`}') && MODAL.includes("id: 'vertical' as const") && MODAL.includes("id: 'horizontal' as const"), 'bascule à deux états');
  assert.ok(MODAL.includes('aria-pressed={previewMode === mode.id}'), 'état de la bascule exposé');
  assert.ok(MODAL.includes('data-testid="preview-chrono"'), 'vue horizontale conservée (aucune commande retirée)');
  // Ligne par bloc : hauteur issue de la loi, gouttière mesure + durée + libellé.
  assert.ok(MODAL.includes('data-testid="preview-vertical"') && MODAL.includes('data-testid="preview-vertical-scroll"'));
  assert.ok(MODAL.includes('style="top:{row.topPx}px; height:{row.heightPx}px"'), 'position et hauteur posées depuis la loi pure');
  assert.ok(MODAL.includes('class="vz-row-gutter"') && MODAL.includes('>M{row.bar}<') && MODAL.includes('>{row.bars} mes<'), 'gouttière : mesure et durée');
  assert.ok(MODAL.includes('<span class="vz-row-label" title={row.label}>{row.label}</span>'), 'libellé du bloc dans la gouttière, texte entier dans le title');
  // Moitiés A / B côte à côte, dans une seule ligne.
  assert.ok(MODAL.includes('class="vz-half {side.tone}"'), 'deux moitiés par ligne (Platine A / Platine B)');
  assert.ok(/\{ deck: 'A' as const, tone: 'a' \}, \{ deck: 'B' as const, tone: 'b' \}/.test(MODAL), 'A à gauche (émeraude), B à droite (bleu)');
  // Règle de temps et fin de liste.
  assert.ok(MODAL.includes('{#each vertical.ticks as tick (tick.bar)}') && MODAL.includes('class="vz-tick-label">M{tick.bar}<'), 'règle de temps graduée');
  assert.ok(MODAL.includes('class="vz-vert-fade"') && MODAL.includes('hiddenBelow > 0'), 'dégradé de fin conditionné au dépassement');
  assert.ok(MODAL.includes('data-testid="preview-more"') && MODAL.includes('bloc{hiddenBelow > 1 ? \'s\' : \'\'} hors champ'), 'indicateur des blocs hors champ');
  // Gouttière progressive : heure de départ et libellé sur deux lignes seulement si la ligne est haute.
  assert.ok(/\.vz-row-clock \{\s*display:\s*none/s.test(MODAL), 'heure de départ masquée par défaut');
  assert.ok(/\.vz-row\.is-roomy \.vz-row-clock \{\s*display:\s*block/s.test(MODAL), 'heure de départ rendue sur une ligne haute');
  assert.ok(MODAL.includes('class:is-roomy={row.heightPx >= TIMELINE_ROW_ROOMY_PX}'), 'seuil de densité issu de la loi');

  // En-tête collant des deux moitiés : la moitié gauche est NOMMÉE Platine A, sans survol.
  assert.ok(MODAL.includes('class="vz-vert-head"'), 'en-tête de colonnes');
  assert.ok(MODAL.includes('A · Platine A') && MODAL.includes('B · Platine B'), 'colonnes A / B nommées');
  assert.ok(/\.vz-vert-head \{[^}]*position:\s*sticky/s.test(MODAL), 'en-tête collant pendant le défilement');
  // Dépassement signalé DANS LES DEUX SENS (haut et bas), jamais une estimation.
  assert.ok(MODAL.includes('data-testid="preview-above"') && MODAL.includes("bloc{hiddenAbove > 1 ? 's' : ''} au-dessus"), 'compteur de blocs au-dessus du cadre');
  assert.ok(/\.vz-vert-fade\.top\s*\{/.test(MODAL), 'dégradé de tête symétrique');

  // Plancher 34 px : la ligne bascule en UNE rangée (trois lignes empilées débordent et sont rognées).
  assert.ok(MODAL.includes(".vz-row.is-compact .vz-row-gutter {"), 'gouttière dense sur une rangée');
  assert.ok(/\.vz-row\.is-compact \.vz-row-gutter \{[^}]*flex-direction:\s*row/s.test(MODAL), 'mesure, durée et libellé côte à côte au plancher');
  assert.ok(/\.vz-row\.is-compact \.vz-half \{[^}]*flex-direction:\s*row/s.test(MODAL), 'capsule et couches côte à côte au plancher');
  assert.ok(/\.vz-row\.is-compact \.vz-row-label \{[^}]*text-overflow:\s*ellipsis/s.test(MODAL), 'libellé dense tronqué à l’ellipse, texte entier dans le title');

  // Surbrillance partagée par rang avec la liste de gauche.
  assert.ok(MODAL.includes("data-active={activeIndex === row.index ? 'true' : 'false'}"), 'même index actif que la liste');
  assert.ok(MODAL.includes('onclick={() => focusBlock(row.index)}') && MODAL.includes('onmouseenter={() => focusBlock(row.index, false)}'), 'liaison dans les deux sens');
});