// ALC-455 — REPÈRES DE CALAGE VOCAL : lois pures du calage Voix A → Voix B.
// Contrats : les repères vivent en MESURES (jamais en secondes — pas de seconde formule de temps),
// poser deux fois au même endroit remplace, les gestes d'alignement refusent au lieu de déplacer pour rien.
// Lancement : node --import ./tests/loader.mjs --test tests/alc455Markers.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  alignLaneDeltaBars,
  fitLaneToWindow,
  laneEndBar,
  laneStartBar,
  markerDeltaText,
  markerOfKind,
  markerPair,
  placeVocalMarker,
  removeVocalMarker,
  type VocalMarker,
} from '$lib/utils/sampleMarkers';

const voieB = { deck: 'B' as const, stem: 'vocals', clips: [{ targetStartBar: 9, durationBars: 8 }] };
const voieA = { deck: 'A' as const, stem: 'vocals', clips: [{ targetStartBar: 1, durationBars: 32 }] };
const vide = { deck: 'B' as const, stem: 'vocals', clips: [] as Array<{ targetStartBar: number; durationBars: number }> };

test('ALC-455 : un repère se pose, se remplace au même endroit, se trie par mesure', () => {
  let m: VocalMarker[] = [];
  m = placeVocalMarker(m, { deck: 'A', stem: 'vocals', bar: 5, kind: 'start' }, 'm1');
  m = placeVocalMarker(m, { deck: 'A', stem: 'vocals', bar: 2, kind: 'end' }, 'm2');
  assert.deepEqual(m.map((x) => x.bar), [2, 5], 'trié par mesure');

  m = placeVocalMarker(m, { deck: 'A', stem: 'vocals', bar: 5, kind: 'start' }, 'm3');
  assert.equal(m.filter((x) => x.kind === 'start').length, 1, 'poser deux fois au même endroit remplace');
  assert.equal(m.find((x) => x.kind === 'start')!.id, 'm3', 'le dernier posé gagne');

  m = removeVocalMarker(m, 'A', 'vocals', 5);
  assert.equal(m.length, 1, 'retirer enlève le repère de la mesure demandée');
  assert.deepEqual(removeVocalMarker(m, 'A', 'vocals', 42), m, 'retirer une mesure sans repère ne change rien');
});

test('ALC-455 : la paire DÉBUT/FIN se lit par voie, sans confondre les platines', () => {
  let m: VocalMarker[] = [];
  m = placeVocalMarker(m, { deck: 'A', stem: 'vocals', bar: 4, kind: 'start' }, 'a1');
  m = placeVocalMarker(m, { deck: 'A', stem: 'vocals', bar: 20, kind: 'end' }, 'a2');
  m = placeVocalMarker(m, { deck: 'B', stem: 'vocals', bar: 8, kind: 'start' }, 'b1');
  const pa = markerPair(m, 'A', 'vocals');
  assert.equal(pa.start?.bar, 4);
  assert.equal(pa.end?.bar, 20);
  assert.equal(markerPair(m, 'B', 'vocals').start?.bar, 8, 'les repères de B ne sont pas ceux de A');
  assert.equal(markerPair(m, 'A', 'drums').start, null, 'un stem sans repère rend null');
  assert.equal(markerOfKind([], 'A', 'vocals', 'start'), null, 'vote vide → null');
});

test('ALC-455 : les bornes d’une voie se lisent sur ses clips (départ le plus à gauche, fin la plus à droite)', () => {
  assert.equal(laneStartBar(voieA), 1);
  assert.equal(laneEndBar(voieA), 33);
  assert.equal(laneStartBar(vide), null);
  assert.equal(laneEndBar(vide), null);
});

test('ALC-455 : aligner le début d’une voix sur un repère rend le DÉCALAGE, jamais un geste vide', () => {
  assert.equal(alignLaneDeltaBars(voieB, 1), -8, 'B part à M9, on le cale sur M1 : on recule de 8 mesures');
  assert.equal(alignLaneDeltaBars(voieB, 12), 3, 'on avance de 3 mesures');
  assert.equal(alignLaneDeltaBars(voieB, 9), 0, 'déjà alignée = décalage nul, annoncé comme tel');
  assert.equal(alignLaneDeltaBars(vide, 1), null, 'voie vide : aucun geste possible');
  assert.equal(alignLaneDeltaBars(voieB, Number.NaN), null, 'repère non fini : refus');
});

test('ALC-455 : cadrer une voix dans la fenêtre [début, fin] dit si elle TIENT', () => {
  const tient = fitLaneToWindow(voieB, 1, 12);
  assert.equal(tient!.deltaBars, -8);
  assert.equal(tient!.laneBars, 8);
  assert.equal(tient!.windowBars, 11);
  assert.equal(tient!.fits, true);
  assert.equal(tient!.overflowBars, 0);

  const depasse = fitLaneToWindow(voieB, 1, 6);
  assert.equal(depasse!.fits, false, 'B mesure 8 mesures pour une fenêtre de 5 : elle dépasse');
  assert.equal(depasse!.overflowBars, 3);

  const fenetreOuverte = fitLaneToWindow(voieB, 1, null);
  assert.equal(fenetreOuverte!.windowBars, null, 'sans repère de fin, l’entrée se cale quand même');
  assert.equal(fenetreOuverte!.fits, true);
  assert.equal(fitLaneToWindow(vide, 1, 6), null, 'voie vide : aucun cadrage');
});

test('ALC-455 : la phrase de décalage est lisible (signe, décimale, jamais NaN)', () => {
  assert.equal(markerDeltaText(0), 'déjà alignée');
  assert.equal(markerDeltaText(3), '+3 mesure(s)');
  assert.equal(markerDeltaText(-2.5), '-2.5 mesure(s)');
  assert.equal(markerDeltaText(Number.NaN), 'décalage indéterminé');
});

test('ALC-455-7 / ALC-468 : le repérage manuel de calage a été RETIRÉ de la vue', () => {
  const modal = readFileSync(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  // ALC-468 : « poser un repère DÉBUT sur la VOIX A puis ALIGNER B SUR A-DÉBUT » faisait le même travail
  // que « CALER SUR LA VOIX A » en demandant un geste de plus. Les deux commandes se contredisaient dès
  // que le repère n'était pas posé : l'une est restée (elle lit le début AUDIBLE de la voix), l'autre est
  // partie avec tout son appareillage (sélecteur, pose, retrait, rendu sur les voies).
  for (const mort of ['sample-marker-kind', 'sample-marker-place', 'sample-marker-remove', 'sample-markers',
    'sample-align-b-on-marker', 'sample-fit-b-in-window', 'alignVoiceBOnMarkerStart', 'fitVoiceBInVoiceAWindow']) {
    assert.ok(!modal.includes(mort), `retiré de la vue : ${mort}`);
  }
  // Le geste UNIQUE reste, et il est bien branché.
  assert.ok(modal.includes('data-testid="sample-align-on-voice"'), 'CALER SUR LA VOIX est le seul geste');
  assert.ok(modal.includes('onclick={() => alignOnVoice()}'), 'et il est branché');
  // La clé de phrase numérotée par platine (défaut `each_key_duplicate` vécu) reste tenue :
  assert.ok(modal.includes('{#each phraseMarkers as mark (`pm${mark.deck}${mark.id}`)}'), 'clé de repère de phrase = platine + identifiant');
  assert.ok(!modal.includes('as mark (`pm${mark.id}`)'), 'la clé sans platine est retirée');
  // Les LOIS de repérage restent dans la bibliothèque (elles servent au calage et sont testées plus haut).
  assert.ok(readFileSync(new URL('../src/lib/utils/sampleMarkers.ts', import.meta.url), 'utf8').includes('export function placeVocalMarker'), 'les lois de repérage restent dans la bibliothèque');
});

