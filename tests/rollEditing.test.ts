// ALC-368-11 (LOT 4) — ÉDITION DIRECTE DU ROULEAU : lois pures.
// Une partition est une liste de REPÈRES ; un repère court jusqu'au suivant, M1 est l'ancre.
// Ces lois rendent toujours une NOUVELLE liste, ou `null` quand le geste est impossible — jamais une
// valeur « corrigée en silence ».
// Lancement : node --import ./tests/loader.mjs --test tests/rollEditing.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  addCueAt,
  clampLoop,
  cueBarSpan,
  cueEndBar,
  cueIndexAt,
  followModeNext,
  isEmptyBar,
  loopFromDrag,
  pageViewStart,
  removeCueAt,
  resizeEnd,
  resizeStart,
  shouldLoopSeek,
} from '$lib/utils/rollEditing';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte').replace(/\r\n/g, '\n');

const cue = (bar: number, a: string[] = [], b: string[] = []) => ({ bar, deckA: a, deckB: b });
const T0 = [cue(1, ['other']), cue(9, ['vocals']), cue(17, ['drums']), cue(25, [])];
const AXIS = 80;

test('ALC-368-11 : un repère couvre jusqu’au suivant, borné par l’axe', () => {
  assert.equal(cueIndexAt(T0, 1), 0);
  assert.equal(cueIndexAt(T0, 8), 0);
  assert.equal(cueIndexAt(T0, 9), 1);
  assert.equal(cueIndexAt(T0, 20), 2);
  assert.equal(cueIndexAt(T0, 999), 3);
  assert.equal(cueIndexAt([], 5), -1);
  assert.equal(cueEndBar(T0, 1, AXIS), 16);
  assert.equal(cueEndBar(T0, 3, AXIS), AXIS, 'le dernier bloc court jusqu’à la fin de l’axe');
  assert.equal(cueBarSpan(T0, 0, AXIS), 8);
});

test('ALC-368-11 : étirer le DÉBUT déplace le repère, entre son voisin et le suivant', () => {
  const t = resizeStart(T0, 1, 12, AXIS);
  assert.ok(t);
  assert.equal(t[1].bar, 12);
  // M1 est l'ancre du cylindre : refus explicite, jamais un déplacement silencieux
  assert.equal(resizeStart(T0, 0, 3, AXIS), null);
  // au-delà du repère suivant : refus
  assert.equal(resizeStart(T0, 1, 17, AXIS), null);
  // sur le voisin précédent : refus
  assert.equal(resizeStart(T0, 1, 1, AXIS), null);
  // aucun déplacement : refus (pas de nouvelle liste inutile)
  assert.equal(resizeStart(T0, 1, 9, AXIS), null);
});

test('ALC-368-11 : étirer la FIN déplace la frontière du repère suivant', () => {
  const t = resizeEnd(T0, 0, 12, AXIS);
  assert.ok(t);
  assert.equal(t[1].bar, 13, 'la fin M12 implique le repère suivant à M13');
  assert.equal(t[0].bar, 1, 'le repère étiré ne bouge pas');
  // le dernier bloc n'a pas de poignée droite : sa fin est ouverte
  assert.equal(resizeEnd(T0, 3, 40, AXIS), null);
  // fin avant le début du bloc : refus
  assert.equal(resizeEnd(T0, 0, 0, AXIS), null);
  // fin au-delà de l'axe − 1 : refus (il faut une mesure pour le suivant)
  assert.equal(resizeEnd(T0, 0, AXIS, AXIS), null);
});

test('ALC-368-11 : aucune loi ne mute la timeline d’entrée', () => {
  const before = JSON.stringify(T0);
  resizeStart(T0, 1, 12, AXIS);
  resizeEnd(T0, 0, 12, AXIS);
  addCueAt(T0, 5, { deckA: ['vocals'], deckB: [] }, AXIS);
  removeCueAt(T0, 9, AXIS);
  assert.equal(JSON.stringify(T0), before, 'la partition source reste intacte');
});

test('ALC-368-11 : création sur zone vide, remplacement sur zone occupée', () => {
  assert.equal(isEmptyBar(T0, 5), true);
  assert.equal(isEmptyBar(T0, 9), false);
  const added = addCueAt(T0, 5, { deckA: ['vocals'], deckB: ['drums'] }, AXIS);
  assert.ok(added);
  assert.equal(added.length, 5);
  assert.deepEqual(
    added.map((c) => c.bar),
    [1, 5, 9, 17, 25],
    'inséré à sa place, liste triée'
  );
  assert.deepEqual(added[1].deckB, ['drums']);
  // une mesure déjà repérée : les stems du modèle remplacent les anciens
  const replaced = addCueAt(T0, 9, { deckA: [], deckB: ['bass'] }, AXIS);
  assert.ok(replaced);
  assert.equal(replaced.length, T0.length);
  assert.deepEqual(replaced[1].deckB, ['bass']);
  // hors axe : refusé
  assert.equal(addCueAt(T0, AXIS + 1, { deckA: [], deckB: [] }, AXIS), null);
});

test('ALC-368-11 : suppression, sauf M1 qui est l’ancre', () => {
  const t = removeCueAt(T0, 9, AXIS);
  assert.ok(t);
  assert.deepEqual(t.map((c) => c.bar), [1, 17, 25]);
  assert.equal(removeCueAt(T0, 1, AXIS), null, 'M1 ne se supprime pas');
  assert.equal(removeCueAt(T0, 12, AXIS), null, 'aucun repère à cette mesure');
});

test('ALC-368-11 : boucle tracée — ordre rétabli, une mesure minimum, bornée à l’axe', () => {
  assert.deepEqual(loopFromDrag(20, 12, AXIS), { start: 12, end: 20 });
  assert.deepEqual(loopFromDrag(12, 20, AXIS), { start: 12, end: 20 });
  assert.deepEqual(loopFromDrag(7, 7, AXIS), { start: 7, end: 7 }, 'un clic simple = une mesure');
  assert.deepEqual(loopFromDrag(-5, 3, AXIS), { start: 1, end: 3 });
  assert.deepEqual(loopFromDrag(70, 500, AXIS), { start: 70, end: AXIS });
  // recalage d'une boucle enregistrée après changement d'axe
  assert.deepEqual(clampLoop({ start: 30, end: 10 }, AXIS), { start: 10, end: 30 });
  assert.equal(clampLoop(null, AXIS), null);
});

test('ALC-368-11 : la boucle relance la tête SEULEMENT quand elle a dépassé la fin', () => {
  const l = { start: 9, end: 16 };
  assert.equal(shouldLoopSeek(l, 8), false);
  assert.equal(shouldLoopSeek(l, 16), false, 'la dernière mesure de la boucle se joue encore');
  assert.equal(shouldLoopSeek(l, 17), true);
  assert.equal(shouldLoopSeek(null, 40), false, 'sans boucle, aucun rappel');
});

test('ALC-368-11 : suivi CONTINU ↔ PAR PAGE, et pages alignées', () => {
  assert.equal(followModeNext('continu'), 'page');
  assert.equal(followModeNext('page'), 'continu');
  // fenêtre de 16 mesures : la page suivante démarre sur un multiple de 16, jamais au pixel
  assert.equal(pageViewStart(0, 16, AXIS, 1), 16);
  assert.equal(pageViewStart(15, 16, AXIS, 1), 16);
  assert.equal(pageViewStart(32, 16, AXIS, -1), 16);
  // jamais au-delà de `axis − fenêtre`
  assert.equal(pageViewStart(64, 16, AXIS, 1), AXIS - 16);
  assert.equal(pageViewStart(0, 16, AXIS, -1), 0);
});

test('ALC-368-11 : le Rouleau câble les quatre gestes et passe par la porte unique', () => {
  // étirement : deux poignées de 8 px, mesurées par la même loi que le clic
  assert.match(ROLL, /data-testid="organ-edit-grip-start"/);
  assert.match(ROLL, /data-testid="organ-edit-grip-end"/);
  assert.match(ROLL, /\.vz-edit-grip \{[\s\S]{0,220}?width: 8px;/);
  // création (double-clic hors bloc/colonne) et suppression (clic droit, touche Suppr)
  assert.match(ROLL, /ondblclick=\{\(e\) => \{/);
  assert.match(ROLL, /const next = addCueAt\(t, b, \{ deckA: cur\.deckA, deckB: cur\.deckB \}, axisEnd\);/);
  assert.match(ROLL, /oncontextmenu=\{\(e\) => \{/);
  assert.match(ROLL, /else if \(e\.key === 'Delete' \|\| e\.key === 'Backspace'\)/);
  // toute édition repasse par la porte de l'éditeur JSON (validation + moteur)
  assert.match(ROLL, /mixerStore\.importArrangementScoreText\(JSON\.stringify\(\{ \.\.\.s, timeline: next \}\)\)/);
  // boucle : bande + deux poignées + rappel en fin de tour
  assert.match(ROLL, /data-testid="organ-loop-band"/);
  assert.match(ROLL, /data-testid="organ-loop-grip-start"/);
  assert.match(ROLL, /data-testid="organ-loop-grip-end"/);
  assert.match(ROLL, /if \(shouldLoopSeek\(l, playMeasure\)\) seekToBar\(l\.start\);/);
  // suivi : bascule exposée et quantifiée par pages entières
  assert.match(ROLL, /data-testid="roll-follow-mode"/);
  assert.match(ROLL, /Math\.floor\(viewStartContinu \/ Math\.max\(1, windowBars\)\) \* Math\.max\(1, windowBars\)/);
});
