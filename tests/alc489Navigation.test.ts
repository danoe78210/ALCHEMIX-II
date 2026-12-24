// ALC-489 — Navigation : l'éditeur de Wave Studio n'ouvre QUE l'atelier Wave Studio.
//
// Régression corrigée : le bouton ÉDITER (FL STUDIO) ouvrait `SampleEditorModal` — l'ancien éditeur
// multipiste (5 281 lignes, 137 contrôles), exactement ce que Wave Studio devait remplacer.
//
// Ce que ce contrat verrouille :
//   · Wave Studio ne monte plus AUCUNE vue de l'ancien monde (SampleEditorModal, BeatgridView,
//     ArrangementEditorModal) ;
//   · l'atelier s'ouvre même sans montage compilé, avec un état vide propre — jamais de repli ;
//   · APPLIQUER republie l'état du montage avant de refermer (pas de `clipWindows.actives: 0` après
//     un aller-retour) et ÉCHAP referme sans laisser de couche ;
//   · la vue centrale a UN SEUL point de passage, et il refuse l'ancien Beatgrid.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc489Navigation.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');
const GUIDE = lire('src/lib/components/MashupGuideView.svelte');
const NAV = lire('src/lib/utils/viewNav.ts');

test('ALC-489 — Wave Studio ne monte plus aucune vue de l’ancien monde', () => {
  for (const ancien of ['SampleEditorModal', 'BeatgridView', 'ArrangementEditorModal']) {
    assert.equal(STUDIO.includes(`import ${ancien}`), false, `Wave Studio n’importe plus ${ancien}`);
    assert.equal(new RegExp(`<${ancien}[\\s/>]`).test(STUDIO), false, `et ne monte plus ${ancien}`);
  }
  assert.ok(STUDIO.includes("import WaveStudioWorkshop from './WaveStudioWorkshop.svelte'"), 'l’atelier propre est importé');
  assert.ok(STUDIO.includes('<WaveStudioWorkshop bind:open={editionOuverte} />'), 'et monté, piloté par son état d’ouverture');
  assert.ok(STUDIO.includes('testid="wave-edit-open"'), 'le bouton ÉDITER reste en place');
  assert.ok(STUDIO.includes('onclick={() => (editionOuverte = true)}'), 'et il ouvre CET atelier, sans détour');
});

test('ALC-489 — l’atelier s’ouvre même sans montage : état vide propre, jamais de repli', () => {
  assert.ok(ATELIER.includes('{#if open}'), 'l’atelier se monte sur son état d’ouverture');
  assert.ok(ATELIER.includes('data-testid="workshop-empty"'), 'un état vide explicite existe');
  assert.ok(ATELIER.includes('Aucun montage compilé'), 'et il dit ce qui manque');
  assert.ok(ATELIER.includes('{#if clips.length}'), 'le corps bascule entre montage et état vide');
  // Aucun renvoi vers une autre vue : l'atelier ne MONTE ni le Beatgrid ni l'ancien éditeur.
  // (Le commentaire d'en-tête a le droit de les nommer pour expliquer ce qui a été retiré.)
  for (const ancien of ['SampleEditorModal', 'BeatgridView', 'ArrangementEditorModal']) {
    assert.equal(ATELIER.includes(`import ${ancien}`), false, `l’atelier n’importe pas ${ancien}`);
    assert.equal(new RegExp(`<${ancien}[\\s/>]`).test(ATELIER), false, `et ne le monte pas`);
  }
  assert.equal(ATELIER.includes('centerView'), false, 'et ne touche pas à la navigation centrale');
});

test('ALC-489 — plein écran borné, APPLIQUER pousse le montage, ÉCHAP referme', () => {
  assert.ok(ATELIER.includes('fixed inset-0 z-50'), 'couche plein écran');
  assert.ok(ATELIER.includes('h-screen overflow-hidden'), 'sans barre de défilement');
  assert.ok(ATELIER.includes('role="dialog"') && ATELIER.includes('aria-modal="true"'), 'dialogue modal annoncé');
  // ALC-491 : APPLIQUER compile les clips et ÉCRIT la partition dans le moteur — plus fort que
  // republier un montage existant : c'est ce qui rend `partitionState: 'appliquée'` atteignable.
  assert.ok(ATELIER.includes('compileClipsToArrangementScore(clips'), 'APPLIQUER compile le montage');
  assert.ok(ATELIER.includes('mixerStore.importArrangementScoreText('), 'et écrit la partition dans le moteur');
  assert.ok(ATELIER.includes('open = false'), 'et referme l’atelier');
  assert.ok(ATELIER.includes("if (e.key === 'Escape')"), 'ÉCHAP est traité');
  assert.ok(ATELIER.includes('testid="workshop-apply"') && ATELIER.includes('testid="workshop-close"'), 'les deux touches existent');
  // Le store expose aussi la republication, sur le MÊME chemin que le tick d'arrangement.
  assert.ok(STORE.includes('republierMontage(): boolean'), 'le store expose republierMontage');
  assert.ok(STORE.includes('const state = this.applyArrangementStateAtPosition(score, posA, barDur);'), 'qui repasse par le chemin du tick');
  assert.ok(STORE.includes('if (!score) return false;'), 'et refuse proprement sans montage');
});

test('ALC-489 — la vue centrale a un point de passage unique, et il refuse l’ancien Beatgrid', () => {
  assert.ok(STORE.includes('private _vueCentraleSure(v: CenterView): CenterView'), 'le point de passage existe');
  assert.ok(STORE.includes("return v === 'beatgrid' ? 'wave_studio' : v;"), 'et il refuse le Beatgrid');
  assert.equal(/this\.centerView = (?!this\._vueCentraleSure)/.test(STORE), false, 'aucune affectation ne le contourne');
  assert.equal(STORE.includes("centerView === 'beatgrid'"), false, 'plus aucune garde morte sur l’ancien Beatgrid');
  // Le guide ne propose plus l'ancien atelier.
  assert.equal(GUIDE.includes("'beatgrid'"), false, 'le guide n’a plus d’onglet beatgrid');
  assert.ok(GUIDE.includes("tab: 'wave_studio'"), 'son étape 05 ouvre Wave Studio');
  assert.ok(GUIDE.includes('Atelier WAVE STUDIO'), 'et elle le nomme');
  // La navigation visible n'a jamais proposé le Beatgrid.
  assert.equal(NAV.includes("id: 'beatgrid'"), false, 'aucun cran Beatgrid dans le Barillet');
});
