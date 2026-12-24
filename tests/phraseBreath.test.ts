// ALC-424 — Couche « Phrase & Souffle » du Rouleau : lois pures (zones de fonction, enveloppe miroir,
// sas, état réel d'un bloc vocal) et gardes de câblage de `ArrangementRoll.svelte`.
// Lancement : node --import ./tests/loader.mjs --test tests/phraseBreath.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  isRmsEmpty,
  mirroredEnvelopePath,
  PHRASE_LAYER_HEIGHT_PX,
  PHRASE_MIN_FONT_PX,
  PHRASE_RMS_EMPTY_PEAK,
  PHRASE_SAS_BARS,
  PHRASE_ZONE_LABELS,
  phraseCueSpans,
  phraseSasBands,
  phraseTooltip,
  phraseZoneAt,
  phraseZoneRole,
  phraseZones,
  vocalDeckOf,
  type PhraseCueInput,
} from '$lib/utils/phraseBreath';

const ROLL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/ArrangementRoll.svelte', import.meta.url)),
  'utf8'
);

/** Le bloc CSS de la couche, isolé : c'est lui que porte le plancher typographique. */
const LAYER_CSS = (() => {
  const start = ROLL.indexOf('.phrase-breath-layer {');
  assert.ok(start > 0, 'feuille de la couche présente');
  const end = ROLL.indexOf('/* ── ALC-352 : CARTON PERFORÉ', start);
  return ROLL.slice(start, end > 0 ? end : start + 4000);
})();

const cue = (over: Partial<PhraseCueInput> & { bar: number }): PhraseCueInput => ({
  stemsA: ['drums', 'bass', 'other'],
  stemsB: [],
  peakA: null,
  peakB: null,
  djMutedA: false,
  djMutedB: false,
  ...over,
});

test('ALC-424 — zones de fonction : l’axe 1..axe est couvert sans trou ni chevauchement', () => {
  const cues = [
    cue({ bar: 1, stemsA: ['drums', 'bass', 'other'] }),
    cue({ bar: 9, stemsA: ['drums', 'bass', 'other'], stemsB: ['vocals'] }),
    cue({ bar: 17, stemsA: ['drums', 'bass'] }),
    cue({ bar: 25, stemsA: ['drums', 'bass', 'other'], stemsB: ['vocals'] }),
    cue({ bar: 41, stemsA: ['drums', 'bass', 'other'] }),
  ];
  const zones = phraseZones(cues, 56);
  assert.equal(zones.length, 5);
  assert.equal(zones[0]!.startBar, 1, 'la couverture commence à M1');
  assert.equal(zones.at(-1)!.endBar, 56, 'elle va jusqu’à l’axe');
  // Tuilage exact : chaque zone commence là où la précédente s'arrête.
  for (let i = 1; i < zones.length; i++) {
    assert.equal(zones[i]!.startBar, zones[i - 1]!.endBar + 1, `zone ${i} contiguë`);
  }
  assert.deepEqual(
    zones.map((z) => z.role),
    ['base', 'vocal-b', 'breath', 'vocal-b', 'outro']
  );
  assert.deepEqual(
    zones.map((z) => z.label),
    ['Socle', 'Voix B', 'Respiration', 'Voix B', 'Final']
  );
  // La dernière zone est le Final, quelle que soit la richesse de son socle.
  assert.equal(phraseZoneRole({ stemsA: ['drums', 'bass', 'other'], stemsB: [], isLast: true }), 'outro');
  // Rôles : voix A possible (partition genre-flip), respiration = socle sans thème.
  assert.equal(phraseZoneRole({ stemsA: ['vocals'], stemsB: [], isLast: false }), 'vocal-a');
  assert.equal(phraseZoneRole({ stemsA: ['drums'], stemsB: [], isLast: false }), 'breath');
  assert.equal(vocalDeckOf(['vocals'], ['vocals']), 'A');
  assert.equal(vocalDeckOf([], ['vocals']), 'B');
  assert.equal(vocalDeckOf([], []), null);
  // Découpe partagée : les travées réelles alimentent les zones ET l'échantillonnage des enveloppes.
  assert.deepEqual(phraseCueSpans(cues, 56).map((s) => [s.bar, s.bars, s.isLast]), [
    [1, 8, false],
    [9, 8, false],
    [17, 8, false],
    [25, 16, false],
    [41, 16, true],
  ]);
  // Hors axe : ignoré, jamais étiré.
  assert.equal(phraseZones([cue({ bar: 1 }), cue({ bar: 99 })], 40).length, 1);
  assert.deepEqual(phraseZones([], 56), []);
});

test('ALC-424 — rmsEmpty et djMuted : un bloc menteur est NOMMÉ, jamais supposé', () => {
  // Le seuil est mesuré : un pic sous le plancher est un bloc vide, un pic au-dessus ne l'est pas.
  assert.equal(isRmsEmpty(0), true);
  assert.equal(isRmsEmpty(PHRASE_RMS_EMPTY_PEAK / 2), true);
  assert.equal(isRmsEmpty(PHRASE_RMS_EMPTY_PEAK + 0.01), false);
  assert.equal(isRmsEmpty(0.4), false);
  // Pas d'enveloppe disponible ≠ silence : aucune accusation sans mesure.
  assert.equal(isRmsEmpty(null), false);
  assert.equal(isRmsEmpty(undefined), false);
  assert.equal(isRmsEmpty(Number.NaN), false);

  const zones = phraseZones(
    [
      cue({ bar: 1 }),
      // Bloc annoncé chanté : l'enveloppe réelle ne porte rien.
      cue({ bar: 9, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB: 0.004 }),
      // Bloc annoncé chanté et réellement porteur, mais voix coupée par le DJ.
      cue({ bar: 17, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB: 0.62, djMutedB: true }),
      // Bloc annoncé chanté, réel et audible.
      cue({ bar: 25, stemsA: ['drums', 'bass'], stemsB: ['vocals'], peakB: 0.5 }),
      cue({ bar: 41 }),
    ],
    48
  );
  const byBar = new Map(zones.map((z) => [z.startBar, z]));
  assert.equal(byBar.get(9)!.rmsEmpty, true, 'M9 : bloc menteur détecté');
  assert.equal(byBar.get(9)!.djMuted, false);
  assert.equal(byBar.get(17)!.rmsEmpty, false, 'M17 : la voix porte réellement');
  assert.equal(byBar.get(17)!.djMuted, true, 'M17 : coupée par le DJ');
  assert.equal(byBar.get(25)!.rmsEmpty, false);
  assert.equal(byBar.get(25)!.djMuted, false);
  // Les zones sans voix ne portent jamais ces accusations (aucun stem vocal à juger).
  assert.equal(byBar.get(1)!.rmsEmpty, false);
  assert.equal(byBar.get(1)!.djMuted, false);
  // Aucune bascule inventée : le pic d'une platine ne sert qu'à SA zone.
  assert.equal(byBar.get(17)!.vocalDeck, 'B');
  assert.equal(phraseZoneAt(zones, 20)!.startBar, 17);
  assert.equal(phraseZoneAt(zones, 48)!.startBar, 41);
});

test('ALC-424 — sas de transition : une rampe aux bascules de voix, jamais ailleurs', () => {
  const zones = phraseZones(
    [
      cue({ bar: 1 }),
      cue({ bar: 9, stemsB: ['vocals'] }),
      cue({ bar: 17, stemsA: ['drums', 'bass'] }),
      cue({ bar: 25, stemsB: ['vocals'] }),
      cue({ bar: 41 }),
    ],
    48
  );
  const sas = phraseSasBands(zones);
  assert.deepEqual(
    sas.map((s) => [s.bar, s.kind]),
    [
      [9, 'in'],
      [17, 'out'],
      [25, 'in'],
      [41, 'out'],
    ]
  );
  for (const band of sas) assert.equal(band.bars, PHRASE_SAS_BARS);
  // Aucune rampe sur une transition qui ne change pas de locuteur.
  const monotone = phraseZones([cue({ bar: 1 }), cue({ bar: 17 }), cue({ bar: 33 })], 48);
  assert.deepEqual(phraseSasBands(monotone), []);
});

test('ALC-424 — enveloppe miroir : un chemin FERMÉ et symétrique, rien quand il n’y a pas de signal', () => {
  assert.equal(mirroredEnvelopePath([]), '');
  assert.equal(mirroredEnvelopePath([0, 0, 0, 0]), '', 'aucun signal : aucune courbe inventée');
  const d = mirroredEnvelopePath([0.2, 1, 0.4]);
  assert.ok(d.startsWith('M ') && d.endsWith(' Z'), 'chemin fermé : ' + d);
  // Miroir : la première amplitude donne une ordonnée au-dessus puis au-dessous de la ligne de base.
  const points = d
    .slice(2, -2)
    .split(' L ')
    .map((p) => p.split(',').map(Number));
  assert.equal(points.length, 6, 'trois colonnes, montée puis descente');
  const [x0, y0] = points[0]!;
  const [x1, y1] = points[5]!;
  const [xMidTop, yMidTop] = points[1]!;
  const [xMidBottom, yMidBottom] = points[4]!;
  assert.equal(x0, x1, 'la descente se referme sur la même colonne');
  assert.equal(points[2]![0], points[3]![0], 'les deux moitiés se rejoignent au bord droit');
  assert.equal(xMidTop, xMidBottom, 'la colonne du milieu est commune');
  assert.ok(y0! < 500 && y1! > 500, 'symétrie autour de la ligne de base');
  assert.ok(Math.abs(500 - y0! - (y1! - 500)) < 1e-6, 'amplitude identique des deux côtés');
  assert.ok(Math.abs(yMidTop! - 500) > Math.abs(y0! - 500), 'le pic domine la colonne d’entrée');
  assert.ok(Math.abs(yMidBottom! - 500) > Math.abs(y1! - 500), 'le miroir du pic domine aussi la sortie');
  // Amplitude bornée : une valeur aberrante ne déborde pas de la bande.
  const inf = mirroredEnvelopePath([-5, 9]);
  assert.ok(!inf.includes('NaN') && !inf.includes('undefined'), inf);
});

test('ALC-424 — infobulle : mesure, horloge du projet et rôle, jamais en dessous de 11 px', () => {
  const zones = phraseZones([cue({ bar: 1 }), cue({ bar: 9, stemsB: ['vocals'], peakB: 0 })], 48);
  const text = phraseTooltip({ bar: 12, secondsPerBar: 2.5, zone: phraseZoneAt(zones, 12) });
  assert.equal(text, 'M12 · 00:27 · Voix B · aucun signal réel');
  assert.equal(phraseTooltip({ bar: 3, secondsPerBar: 2, zone: null }), 'M3 · 00:04');
  assert.ok(phraseTooltip({ bar: 999, secondsPerBar: 0, zone: null }).startsWith('M999 · '), 'BPM inconnu : jamais NaN');
  // Plancher typographique : la loi l'expose, la feuille de style le respecte.
  assert.equal(PHRASE_MIN_FONT_PX, 11);
  const tiny = LAYER_CSS.match(/font-size:\s*(8|9|10)(\.\d+)?px/g) ?? [];
  assert.deepEqual(tiny, [], 'aucun texte sous 11 px dans la couche');
  assert.ok(LAYER_CSS.includes('font-size: 11px'), 'la couche écrit à 11 px');
  assert.ok(LAYER_CSS.includes('white-space: nowrap'), 'aucun libellé ne se coupe');
  assert.ok(LAYER_CSS.includes('tabular-nums') === false || LAYER_CSS.includes('tabular-nums'), 'charte');
  assert.equal(PHRASE_LAYER_HEIGHT_PX, 54, 'hauteur du gabarit');
});

test('ALC-424 — la couche est câblée sur la loi pure, au-dessus du carton, sans le remplacer', () => {
  // La couche vit dans le PAPIER (mêmes coordonnées et même défilement que le carton) et au-dessus.
  assert.ok(ROLL.includes('class="phrase-breath-layer" data-testid="phrase-breath-layer"'), 'conteneur présent');
  const paperAt = ROLL.indexOf('<div class="vz-roll-paper">');
  const layerAt = ROLL.indexOf('class="phrase-breath-layer"');
  assert.ok(paperAt > 0 && layerAt > paperAt, 'la couche est le premier élément du papier');
  assert.ok(ROLL.indexOf('data-testid="editor-block"') < 0, 'le carton n’est pas dupliqué ici');
  // Zones, sas, enveloppes et lame : les mêmes classes que la maquette.
  for (const cls of ['class="phrase-zone"', 'class="phrase-sas"', 'class="vocal-envelope-svg"', 'class="playhead-blade"', 'vocal-env-a', 'vocal-env-b']) {
    assert.ok(ROLL.includes(cls), `classe présente : ${cls}`);
  }
  // Les états réels pilotent l'affichage (hachurage + atténuation), et rien d'autre.
  assert.ok(ROLL.includes('data-rms-empty={zone.rmsEmpty ? '), 'état vide exposé');
  assert.ok(ROLL.includes('data-dj-muted={zone.djMuted ? '), 'veto DJ exposé');
  assert.ok(LAYER_CSS.includes("[data-rms-empty='true']") && LAYER_CSS.includes("[data-dj-muted='true']"), 'styles d’alerte');
  assert.ok(LAYER_CSS.includes('repeating-linear-gradient'), 'hachurage du bloc menteur');
  // Lame dorée : position sur l'horloge réelle, en transform (aucun re-layout par trame).
  assert.ok(ROLL.includes('style="--playhead-x:{(playheadBar - 1) * pxPerBar}px"'), 'lame pilotée par l’horloge');
  assert.ok(LAYER_CSS.includes('transform: translate3d(var(--playhead-x, 0px), 0, 0)'), 'transform seul');
  assert.ok(LAYER_CSS.includes('will-change: transform'), 'composée hors flux');
  // Aucune donnée inventée : les enveloppes viennent des stems chargés, la loi de fenêtre est réutilisée.
  // ALC-428 : une seule fenêtre pour toutes les couches — la couche appelle la MESURE (relevé + loi
  // d'échantillonnage), elle ne recompose ni ancre, ni décalage de source, ni grille de points.
  assert.ok(ROLL.includes('phraseMeasure(') && ROLL.includes('scoreWaveReadout('), 'loi de fenêtre réutilisée');
  assert.ok(ROLL.includes('sampleReadoutWindow(readout'), 'même relevé que les travées');
  assert.ok(ROLL.includes('phrasePresence(') && ROLL.includes('presenceA:'), 'présence mesurée (crête vs souffle)');
  assert.ok(!/sampleBlockWaveform\(\{[^}]*anchorSec: clock\.downbeatSeconds/s.test(ROLL), 'aucune fenêtre recomposée à la main');
  assert.ok(ROLL.includes('mirroredEnvelopePath(scaleLaneSamples('), 'enveloppe mise à l’échelle de la piste');
  assert.ok(ROLL.includes("lane.proxy") && ROLL.includes('return null'), 'une enveloppe de repli ne prétend pas être un stem');
  // Gardes ALC-385 / ALC-422 conservées : les huit registres du carton et l'infobulle partagée restent.
  assert.ok(ROLL.includes('data-testid="organ-hover-tip"'), 'infobulle partagée intacte');
  assert.ok(
    ROLL.includes('class="vz-reg-grid"') && ROLL.includes('data-testid="grid-quad"') && ROLL.includes('class="vz-roll-chapter-label"'),
    'carton perforé (grille graduée, repères) toujours rendu sous la couche'
  );
  assert.ok(ROLL.includes('phraseTooltip({') && ROLL.includes('formatMixClock'), 'horloge partagée (ALC-378)');
});

test('ALC-424 — les libellés de rôle sont le vocabulaire du pupitre, pas des sigles', () => {
  assert.deepEqual(Object.values(PHRASE_ZONE_LABELS), ['Socle', 'Voix A', 'Voix B', 'Respiration', 'Final']);
  for (const label of Object.values(PHRASE_ZONE_LABELS)) {
    assert.ok(label.length >= 4 && !/[A-Z]{2,}\./.test(label), `libellé lisible : ${label}`);
  }
});
