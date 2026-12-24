// ALC-360 : lois de la COUCHE D'ADAPTATION de l'éditeur « Orgue de Barbarie » — géométrie (mesure → px),
// tête de lecture, constat d'axe, huit pistes et bande de sections lues sur un ROULEAU JSON réel.
// Contrats tenus : une seule échelle pour la règle / les pistes / la tête / la mini-carte ; aucune
// donnée inventée (champ absent = absent) ; la couche ne réécrit PAS le format JSON.
// Lancement : node --import ./tests/loader.mjs --test tests/orgueAdapter.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  measureToPixels,
  spanToPixels,
  playheadPixels,
  orgueAxisReport,
  orgueLanes,
  orgueSections,
  orgueZoomWindowBars,
  orgueZoomLabel,
  orgueEventDetail,
  ORGUE_ZOOM_LEVELS,
  orgueBarAtViewportX,
  orgueLitAlignment,
  orgueLitEventKeys,
  orguePaperTransform,
  orguePaperWidthPx,
  orguePxPerBar,
  orgueReadLinePx,
  orgueReadLineAt,
  orgueViewStart,
} from '$lib/components/orgue/orgueAdapter';

/** Rouleau JSON minimal, mêmes clés que les fichiers de `partitions/`. */
const SCORE = {
  version: '1.0',
  title: 'Test × Test',
  masterBpm: 96,
  deckA: { role: 'theme', startBar: 1 },
  deckB: { role: 'vocal', entryBar: 5 },
  timeline: [
    { bar: 1, deckA: ['other'], deckB: [], label: 'Intro instrumentale A' },
    { bar: 5, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], label: 'Entrée Voix B' },
    { bar: 9, deckA: ['drums', 'bass'], deckB: ['vocals', 'other'], label: '' },
    { bar: 13, deckA: [], deckB: ['vocals', 'drums', 'bass', 'other'] },
  ],
};
const TOTAL_BARS = 64;

test('ALC-360 : « measureToPixels » tient UNE échelle — M1 à gauche, axe+1 au bord droit', () => {
  assert.equal(measureToPixels(1, 56, 840), 0);
  assert.equal(measureToPixels(29, 56, 840), 420, 'la moitié de l’axe tombe au milieu de la largeur');
  assert.equal(measureToPixels(57, 56, 840), 840, 'la mesure juste après l’axe est au bord droit');
  assert.equal(measureToPixels(999, 56, 840), 840, 'jamais hors champ à droite');
  assert.equal(measureToPixels(0, 56, 840), 0, 'jamais hors champ à gauche');
  assert.equal(measureToPixels(1, 0, 840), 0, 'axe dégénéré : aucune division par zéro');
});

test('ALC-360 : « spanToPixels » donne le rectangle exact d’une travée, jamais vide', () => {
  const s = spanToPixels(1, 4, 56, 840);
  assert.equal(s.left, 0);
  assert.equal(s.width, 60, '4 mesures sur 56 à 840 px = 60 px');
  const mid = spanToPixels(5, 4, 56, 840);
  assert.equal(mid.left, 60);
  assert.equal(mid.width, 60);
  assert.ok(spanToPixels(56, 1, 56, 840).width >= 1, 'plancher de 1 px : un bloc reste visible');
});

test('ALC-360 : la tête de lecture n’est JAMAIS posée sans position réelle', () => {
  assert.equal(playheadPixels(null, 56, 840), null, 'aucune partition jouée → aucune tête');
  assert.equal(playheadPixels(1, 56, 840), 0);
  assert.equal(playheadPixels(1.5, 56, 840), 7.5, 'milieu de la mesure 1 = un demi-pas');
  assert.equal(playheadPixels(999, 56, 840), 840, 'bornée au bord droit de l’axe');
});

test('ALC-360 : « orgueAxisReport » résout l’incohérence JSON / grille / mini-carte', () => {
  const ok = orgueAxisReport({ score: SCORE, deckBarsA: 64, deckBarsB: 64, totalBars: TOTAL_BARS });
  // ALC-430 (lot 2) : le dernier repère tient la queue qu'il peut réellement jouer, bornée par la durée
  // effective des platines (TOTAL_BARS) et par le plafond de queue — plus la nominale d'un chapitre.
  const expectedTail = Math.max(1, Math.min(32, TOTAL_BARS - 13 + 1));
  assert.equal(ok.scoreBars, 13 + expectedTail - 1, `fin du dernier repère + sa queue réelle (M13 → M${13 + expectedTail - 1})`);
  assert.equal(ok.axis, ok.scoreBars, 'l’axe EST l’étendue de la partition quand elle tient dans le morceau');
  assert.equal(ok.coherent, true, 'règle, pistes et mini-carte partagent cet axe');
  // Partition plus longue que les platines : le désaccord est DIT, jamais masqué.
  const long = orgueAxisReport({
    score: { timeline: [{ bar: 1, deckA: ['other'], deckB: [] }, { bar: 80, deckA: ['drums'], deckB: [] }] },
    deckBarsA: 32,
    deckBarsB: 32,
    totalBars: 32,
  });
  assert.equal(long.coherent, false);
  assert.ok(long.notes.some((n) => n.includes('au-delà')), 'le dépassement est nommé');
  const noScore = orgueAxisReport({ score: null, deckBarsA: 64, deckBarsB: 40, totalBars: TOTAL_BARS });
  assert.equal(noScore.axis, TOTAL_BARS, 'sans partition : axe panoramique complet');
  assert.equal(noScore.coherent, true);
});

test('ALC-360 : les HUIT pistes sont lues sur le JSON — événements aux mesures exactes', () => {
  const lanes = orgueLanes(SCORE, TOTAL_BARS);
  assert.equal(lanes.length, 8, '4 registres par platine');
  assert.deepEqual(lanes.map((l) => `${l.deck}-${l.stem}`), [
    'A-vocals', 'A-drums', 'A-bass', 'A-other', 'B-vocals', 'B-drums', 'B-bass', 'B-other',
  ], 'ordre du carton : platine A puis platine B');
  const otherA = lanes.find((l) => l.key === 'A-other')!;
  assert.deepEqual(otherA.events.map((e) => [e.startBar, e.endBar, e.bars, e.state]), [
    [1, 4, 4, 'active'],
    [5, 8, 4, 'active'],
    [9, 12, 4, 'silent'],
    [13, 16, 4, 'silent'],
  ], 'une travée par repère : bornes et durées réelles, y compris les travées muettes');
  assert.equal(otherA.active, true);
  const vocalsB = lanes.find((l) => l.key === 'B-vocals')!;
  assert.deepEqual(vocalsB.events.map((e) => e.startBar), [1, 5, 9, 13], 'toutes les travées du repère, y compris muettes');
  assert.deepEqual(vocalsB.events.map((e) => e.state), ['silent', 'active', 'active', 'active'], 'la voix B est muette avant son entrée (M5)');
  assert.equal(vocalsB.events[1].source, 'stem Voix · platine B', 'source audio nommée, jamais devinée');
  assert.equal(vocalsB.events[3].openEnd, true, 'dernier repère de la partition : fin ouverte');
  // Aucune partition : huit pistes présentes, mais AUCUN événement fabriqué.
  const empty = orgueLanes(null, TOTAL_BARS);
  assert.equal(empty.length, 8);
  assert.ok(empty.every((l) => l.events.length === 0 && l.active === false));
  assert.equal(empty[0].label, 'Voix', 'les pistes vides gardent leur vocabulaire');
  assert.ok(empty.every((l) => l.symbol.length > 0 && l.accent.startsWith('#')), 'icône et accent disponibles même à vide');
});

test('ALC-360 : la bande de sections porte titre, bornes et provenance du JSON', () => {
  const secs = orgueSections(SCORE, TOTAL_BARS);
  assert.equal(secs.length, 4);
  assert.deepEqual(secs.map((s) => [s.title, s.startBar, s.endBar]), [
    ['Intro instrumentale A', 1, 4],
    ['Entrée Voix B', 5, 8],
    ['repère sans nom', 9, 12],
    ['repère sans nom', 13, 16],
  ], 'un libellé vide est DIT « repère sans nom », jamais remplacé par une invention');
  assert.deepEqual(secs.map((s) => s.decks), ['A', 'A+B', 'A+B', 'B'], 'provenance lue sur les stems écrits');
  assert.equal(secs[3].last, true);
  assert.deepEqual(orgueSections(null, TOTAL_BARS), [], 'sans partition : aucune section inventée');
});

test('ALC-360 : quatre niveaux de zoom, dont l’ajustement global', () => {
  assert.deepEqual([...ORGUE_ZOOM_LEVELS], [16, 8, 4, 'global']);
  assert.equal(orgueZoomWindowBars(16, 56), 16);
  assert.equal(orgueZoomWindowBars(4, 56), 4);
  assert.equal(orgueZoomWindowBars('global', 56), 56, '« global » = tout l’axe affiché');
  assert.equal(orgueZoomWindowBars(16, 8), 8, 'jamais une fenêtre plus large que l’axe');
  // ALC-389 : un cran de zoom est un NOMBRE, pas une durée (plus de collision avec « 4 mesures »).
  assert.equal(orgueZoomLabel('global'), 'TOUT');
  assert.equal(orgueZoomLabel(8), '8');
});

test('ALC-360 : l’inspection d’un événement donne les champs demandés', () => {
  const ev = orgueLanes(SCORE, TOTAL_BARS).find((l) => l.key === 'A-drums')!.events[1];
  const d = orgueEventDetail(ev);
  assert.deepEqual(d.map((r) => r.code), ['stem', 'deck', 'source', 'start', 'end', 'duration', 'state', 'turn'], 'les 7 champs exigés par la mission, plus le tour de parole quand le repère en porte un');
  const byCode = Object.fromEntries(d.map((r) => [r.code, r.value]));
  assert.equal(byCode.stem, 'Batterie (drums)');
  assert.equal(byCode.deck, 'Platine A');
  assert.equal(byCode.source, 'stem Batterie · platine A — fichier non chargé', 'aucun nom de fichier inventé');
  assert.equal(byCode.start, 'M5');
  assert.equal(byCode.end, 'M8');
  assert.equal(byCode.duration, '4 mesures');
  assert.equal(byCode.state, 'joué');
  assert.equal(d.length, 8, 'la ligne « tour de parole » n’apparaît que quand le repère en porte un');
  const withFile = orgueEventDetail(ev, { deckFile: 'C:\\musique\\street-spirit.wav' });
  assert.equal(withFile.find((r) => r.code === 'source')!.value, 'stem Batterie · platine A — street-spirit.wav');
  assert.equal(d.find((r) => r.code === 'state')!.value, 'joué');
  const silent = orgueLanes(SCORE, TOTAL_BARS).find((l) => l.key === 'A-other')!.events[2]!;
  assert.equal(orgueEventDetail(silent).find((r) => r.code === 'state')!.value, 'muet');
});

test('ALC-360 : « measureToPixels » et la tête ne peuvent pas diverger de « spanToPixels »', () => {
  // Même échelle pour tout le monde : la borne gauche d’une travée EST la position de sa mesure.
  for (const bar of [1, 2, 7, 16, 29, 56]) {
    const span = spanToPixels(bar, 1, 56, 1000);
    assert.equal(span.left, measureToPixels(bar, 56, 1000), `M${bar} : règle, piste et tête partagent la même origine`);
    assert.equal(playheadPixels(bar, 56, 1000), span.left);
  }
});

test('ALC-361 : le rouleau défile — la note sous la barre de lecture est EXACTE, pour toute mesure', () => {
  // Partition de 32 mesures, une note de 4 mesures tous les 4 repères, sur les huit registres.
  const cues: { bar: number; deckA: string[]; deckB: string[]; label: string }[] = [];
  for (let b = 1; b <= 29; b += 4) {
    cues.push({ bar: b, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], label: `Bloc M${b}` });
  }
  const score = { masterBpm: 96, timeline: cues };
  const lanes = orgueLanes(score, 64);
  const AXIS = 32;
  const AXIS_W = 900;
  // Balayage complet de l'axe, au pas d'un quart de mesure (la barre de lecture est continue).
  for (let playBar = 1; playBar <= AXIS; playBar += 0.25) {
    // 1) la géométrie : la travée qui contient la position DOIT chevaucher la barre de lecture...
    const dot = lanes.find((l) => l.key === 'A-drums')!.events.find(
      (e) => playBar >= e.startBar && playBar < e.startBar + e.bars
    );
    if (dot) {
      const g = orgueLitAlignment(dot, playBar, AXIS_W, 8, AXIS);
      assert.ok(g.ok, `M${playBar} : la travée M${dot.startBar}–${dot.endBar} doit être sous la barre de lecture (écart ${(g.readLine - g.left).toFixed(2)} px)`);
    }
    // 2) l'allumage : exactement les travées dont la durée contient la position, jamais « au voisinage ».
    const lit = orgueLitEventKeys(lanes, playBar);
    for (const lane of lanes) {
      for (const ev of lane.events) {
        // Allumée si (et seulement si) la durée du JSON contient la position ET que la travée est une
        // NOTE écrite : un creux du carton ne s'illumine pas.
        const expectedLit = ev.state === 'active' && playBar >= ev.startBar && playBar < ev.startBar + ev.bars;
        assert.equal(lit.has(ev.key), expectedLit, `M${playBar} : allumage de ${ev.key} (M${ev.startBar}–${ev.endBar}, ${ev.state})`);
      }
    }
  }
});

test('ALC-361 : position, durée et déclenchement viennent du JSON, au pixel et à la mesure près', () => {
  const score = { masterBpm: 96, timeline: [{ bar: 5, deckA: ['drums'], deckB: [], label: 'Entrée' }, { bar: 9, deckA: ['drums'], deckB: [], label: '' }] };
  const ev = orgueLanes(score, 64).find((l) => l.key === 'A-drums')!.events[0];
  assert.deepEqual([ev.startBar, ev.endBar, ev.bars], [5, 8, 4], 'bornes et durée lues sur le JSON');
  const per = orguePxPerBar(900, 8);
  const width = orguePaperWidthPx(16, per);
  const paper = { left: (ev.startBar - 1) * per, width: ev.bars * per };
  assert.equal(per, 112.5, 'unité de conversion : fenêtre / mesures visibles');
  assert.equal(width, 1800, 'papier = axe × pxParMesure');
  assert.equal(paper.left, 450, 'M5 commence à 4 mesures du début du papier');
  assert.equal(paper.width, 450, '4 mesures de durée = 4 × pxParMesure, exactement');
  // Allumage aux bornes EXACTES de la durée (clé de la travée, pas un nombre global) : à M5 oui,
  // à M8,999 oui, à M9 non — et un creux du carton (registre muet) ne s'allume jamais.
  const lit = (bar: number) => orgueLitEventKeys(orgueLanes(score, 64), bar).has(ev.key);
  assert.equal(lit(5), true, 'allumée à sa mesure de début');
  assert.equal(lit(8.999), true, 'encore allumée juste avant sa fin');
  assert.equal(lit(9), false, 'éteinte dès que sa durée est écoulée');
  const gap = orgueLanes(
    { masterBpm: 96, timeline: [{ bar: 1, deckA: ['drums'], deckB: [], label: 'A' }, { bar: 9, deckA: [], deckB: ['vocals'], label: 'B' }] },
    64
  );
  const hole = gap.find((l) => l.key === 'A-drums')!.events.find((e) => e.startBar === 9)!;
  assert.equal(hole.state, 'silent', 'la travée muette existe bel et bien sur le carton');
  assert.equal(orgueLitEventKeys(gap, 10).has(hole.key), false, 'un creux (registre muet) ne s’allume pas');
});

test('ALC-361 : défilement et clic sont des inverses exacts', () => {
  const AXIS = 56;
  const AXIS_W = 820;
  const VISIBLE = 8;
  const per = orguePxPerBar(AXIS_W, VISIBLE);
  assert.equal(per, 102.5);
  const readLine = orgueReadLinePx(AXIS_W);
  assert.equal(readLine, 287, 'barre de lecture fixe à 35 % de la fenêtre');
  // En suivi, la barre de lecture tombe EXACTEMENT sur la position, à toute mesure.
  for (let bar = 1; bar <= AXIS; bar += 0.5) {
    const viewStart = orgueViewStart(bar, AXIS, VISIBLE, { follow: true });
    const shift = orguePaperTransform(viewStart, per);
    const x = (bar - 1) * per + shift;
    // ALC-366 : la barre de lecture est FIXE et la mesure lue tombe TOUJOURS dessous — M1 dès t = 0.
    assert.ok(Math.abs(x - readLine) < 1e-6, `M${bar} : mesure sous la barre fixe (${x.toFixed(1)} px)`);
    // `orgueReadLineAt` reste la loi du chemin SANS suivi (la tête y voyage encore jusqu'à la barre).
    assert.ok(Math.abs(orgueReadLineAt(bar, per, AXIS_W) - Math.min(readLine, (bar - 1) * per)) < 1e-6, `M${bar} : tête lue par orgueReadLineAt`);
    // ALC-366 : plus de phase d'amorce — à M1 le papier est DÉJÀ avancé de la marge (fenêtre × ratio).
    assert.ok(Math.abs(orguePaperTransform(orgueViewStart(1, AXIS, VISIBLE, { follow: true }), per) - readLine) < 1e-6, 'M1 sous la barre : marge d’amorce à sa gauche');
  }
  // Le clic rejoue le défilement à l'envers : pour chaque abscisse, la mesure relue redonne la même x.
  const viewStart = orgueViewStart(20, AXIS, VISIBLE, { follow: true });
  const shift = orguePaperTransform(viewStart, per);
  for (let x = 0; x <= AXIS_W; x += 10) {
    const bar = orgueBarAtViewportX(x, viewStart, per, AXIS)!;
    assert.ok(Math.abs((bar - 1) * per + shift - x) < 1e-6, `abscisse ${x} : mesure relue sans décalage`);
  }
  // Ajustement global : le papier fait EXACTEMENT la largeur de la fenêtre, donc il n'y a rien à
  // défiler (la vue garde le papier à sa place et c'est la barre de lecture qui voyage).
  assert.equal(orguePaperWidthPx(AXIS, orguePxPerBar(AXIS_W, AXIS)), AXIS_W, 'global : le papier remplit la fenêtre');
  assert.ok(orguePaperWidthPx(AXIS, orguePxPerBar(AXIS_W, VISIBLE)) > AXIS_W, 'zoom serré : le papier dépasse la fenêtre (il défile)');
  // Geste manuel : le bord gauche est celui posé, borné par l'axe.
  assert.equal(orgueViewStart(20, AXIS, VISIBLE, { follow: false, manualStart: 30 }), 30);
  assert.equal(orgueViewStart(20, AXIS, VISIBLE, { follow: false, manualStart: 999 }), AXIS - VISIBLE + 1);
});
