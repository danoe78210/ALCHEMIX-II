// ALC-357 : lois du MINI-RUBAN PANORAMIQUE du Rouleau (fenêtre visible, suivi de la tête, pouce,
// aperçu des zones actives). Ces lois sont bornées : aucune position hors axe n'est produite, donc
// la synchronisation entre la piste, le pouce et le défilement tient au redimensionnement comme au
// changement de zoom (tout est en mesures, la vue convertit en %).
// Lancement : node --import ./tests/loader.mjs --test tests/rollViewport.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampRollWindowStart,
  rollFollowStart,
  rollOverviewSpans,
  rollStartFromRatio,
  rollThumbGeometry,
  rollWheelStart,
  rollWindowBars,
  rollWindowStartFor,
  scoreChapterBounds,
  scoreRegisterRows,
  type RegisterRow,
  type RollCueLike,
} from '$lib/utils/rollDisplay';

// Partition de référence : 4 blocs de 4 mesures (M1→M16), registres variés.
const TIMELINE: RollCueLike[] = [
  { bar: 1, label: 'Intro instrumentale A', deckA: ['other'], deckB: [] },
  { bar: 5, label: 'Tour 1 — voix A sur socle', deckA: ['other', 'vocals'], deckB: [] },
  { bar: 9, label: 'Réponse — voix B seule', deckA: [], deckB: ['vocals'] },
  { bar: 13, label: 'Alternance — socle A + voix B', deckA: ['other'], deckB: ['vocals'] },
];
const BOUNDS = scoreChapterBounds(TIMELINE, { totalBars: 16 });
const ROWS = scoreRegisterRows(BOUNDS);

test('ALC-357 : la fenêtre ne dépasse jamais l’axe (zoom 4/8/16 sur 96 mesures)', () => {
  assert.equal(rollWindowBars(96, 16), 16);
  assert.equal(rollWindowBars(96, 8), 8);
  assert.equal(rollWindowBars(12, 16), 12, 'un zoom plus grand que l’axe est ramené à l’axe');
  assert.equal(rollWindowBars(0, 0), 1, 'jamais une fenêtre nulle');
  assert.equal(clampRollWindowStart(1, 96, 16), 1);
  assert.equal(clampRollWindowStart(81, 96, 16), 81, 'dernière position possible : M81–M96');
  assert.equal(clampRollWindowStart(97, 96, 16), 81, 'au-delà : borné au dernier cran');
  assert.equal(clampRollWindowStart(-5, 96, 16), 1);
  assert.equal(clampRollWindowStart(Number.NaN, 96, 16), 1);
});

test('ALC-357 : centrer la fenêtre sur une mesure reste borné aux deux extrémités', () => {
  assert.equal(rollWindowStartFor(1, 96, 16), 1, 'M1 : la fenêtre ne peut pas reculer');
  assert.equal(rollWindowStartFor(48, 96, 16), 41, 'milieu : M41–M56 autour de M48 (arrondi au cran)');
  assert.equal(rollWindowStartFor(96, 96, 16), 81, 'M96 : la fenêtre ne peut pas avancer');
  assert.equal(rollWindowStartFor(9, 96, 8, 'left'), 9, 'alignement gauche pour un clic sur la piste');
});

test('ALC-357 : le SUIVI avance d’UNE PAGE quand la tête sort, et ne bouge pas sinon', () => {
  const axis = 96;
  const window = 16;
  // Tête dans la fenêtre (M20 dans M17–M32) : la fenêtre ne bouge pas — aucune saccade.
  assert.equal(rollFollowStart(20, axis, window, 17), 17);
  // Tête à la dernière mesure VISIBLE tolérée (keepAhead = 2 → M27) : toujours immobile.
  assert.equal(rollFollowStart(27, axis, window, 17, { keepAhead: 2 }), 17);
  // Tête sortie (M31 > M30 toléré) : la fenêtre se recentre sur la tête → M24–M39.
  assert.equal(rollFollowStart(31, axis, window, 17, { keepAhead: 2 }), 24);
  // Tête AVANT la fenêtre (retour M1) : recentrage franc, jamais de fenêtre négative.
  assert.equal(rollFollowStart(1, axis, window, 41), 1);
  assert.equal(rollFollowStart(96, axis, window, 81), 81);
  // Un keepAhead trop grand est RAMENÉ dans la fenêtre (jamais un suivi bloqué) : la marge devient
  // la dernière mesure visible, la tête sort donc de la fenêtre et la page se recale sur elle.
  assert.equal(rollFollowStart(20, axis, window, 17, { keepAhead: 99 }), 13);
});

test('ALC-357 : géométrie du pouce en % de l’axe — cohérente à toute largeur', () => {
  const g = rollThumbGeometry(81, 96, 16);
  assert.equal(g.leftPct, (80 / 96) * 100, 'position = (début − 1) / axe');
  assert.equal(g.widthPct, (16 / 96) * 100, 'largeur = fenêtre / axe');
  assert.equal(Math.round(g.leftPct + g.widthPct), 100, 'le pouce atteint le bord droit au dernier cran');
  const zoomedOut = rollThumbGeometry(1, 12, 16);
  assert.equal(zoomedOut.widthPct, 100, 'fenêtre ≥ axe → pouce plein, aucun défilement possible');
  assert.equal(zoomedOut.leftPct, 0);
});

test('ALC-357 : clic, glisser et molette déplacent la fenêtre dans les bornes', () => {
  // Clic au milieu de la piste : la fenêtre se CENTRE sur le point visé.
  assert.equal(rollStartFromRatio(0.5, 96, 16), 42, 'centrage au cran le plus proche');
  assert.equal(rollStartFromRatio(0, 96, 16), 1);
  assert.equal(rollStartFromRatio(1, 96, 16), 81);
  // Glisser le pouce : le décalage de saisie est conservé (le pouce ne « saute » pas sous le curseur).
  assert.equal(rollStartFromRatio(0.5, 96, 8, 0), 49, 'saisie au bord gauche du pouce');
  assert.equal(rollStartFromRatio(0.5, 96, 8, 7), 42, 'saisie au 8e cran du pouce');
  // Molette : pas d’un quart de page, borné aux extrémités.
  assert.equal(rollWheelStart(41, 1, 96, 16, 4), 45);
  assert.equal(rollWheelStart(41, -1, 96, 16, 4), 37);
  assert.equal(rollWheelStart(1, -1, 96, 16, 4), 1, 'pas de dépassement à gauche');
  assert.equal(rollWheelStart(81, 1, 96, 16, 4), 81, 'pas de dépassement à droite');
});

test('ALC-357 : l’aperçu ne montre QUE les blocs qui portent au moins un registre', () => {
  const spans = rollOverviewSpans(ROWS, 16);
  assert.equal(ROWS.length, 8, 'les huit registres du carton');
  assert.equal(spans.length, 4, 'quatre blocs, un par travée de la partition');
  assert.deepEqual(spans.map((s) => s.start), [1, 5, 9, 13]);
  // Densité = registres actifs / 8 — le bloc M9 ne porte que la voix de B (1 registre).
  assert.equal(spans[0].active, 1);
  assert.equal(spans[1].active, 2, 'M5 : instrumental + voix sur A');
  assert.equal(spans[2].active, 1, 'M9 : voix de B seulement');
  assert.equal(spans[3].active, 2, 'M13 : instrumental de A + voix de B');
  assert.ok(spans.every((s) => s.intensity > 0 && s.intensity <= 1), 'densité bornée 0..1');
  assert.equal(spans[0].intensity, 1 / 8);
  assert.ok(spans[0].label.includes('1 registre sur 8 posé'), spans[0].label);
  assert.ok(spans[1].label.includes('2 registres sur 8 posés'), spans[1].label);
  // Aucune barre décorative : sans registre posé, aucune travée.
  const empty = ROWS.map((r: RegisterRow) => ({ ...r, segments: r.segments.map((s) => ({ ...s, active: false })) }));
  assert.deepEqual(rollOverviewSpans(empty, 16), []);
  assert.deepEqual(rollOverviewSpans([], 16), []);
  assert.deepEqual(rollOverviewSpans(null, 16), []);
});
