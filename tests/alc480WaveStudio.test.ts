// ALC-480 — WAVE STUDIO : vue de lecture à trois colonnes, Beatgrid gelé et hors navigation.
//
// Contrats de VUE (les lois sont testées ailleurs) :
//   · trois colonnes — Platine A · vue de lecture · Platine B ;
//   · l'atelier (SampleEditorModal) est MONTÉ ici, jamais modifié ;
//   · le Beatgrid ne figure plus dans la navigation visible, et rien n'y renvoie automatiquement ;
//   · le relevé diagnostic reste en lecture seule.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc480WaveStudio.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CENTER_MODULES } from '$lib/utils/viewNav';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const MIXER = lire('src/lib/components/MixerCenter.svelte');
const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const CENTER = lire('src/lib/components/MixerCenter.svelte');
const NAV = lire('src/lib/components/HorologicalBarrelNav.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');
const BEATGRID = lire('src/lib/components/BeatgridView.svelte');
const EDITEUR = lire('src/lib/components/SampleEditorModal.svelte');

test('ALC-480 — trois colonnes : Platine A · vue de lecture · Platine B', () => {
  assert.ok(STUDIO.includes('data-testid="wave-studio"'), 'la vue existe et se nomme');
  assert.ok(STUDIO.includes('data-testid="wave-deck-A"') && STUDIO.includes('data-testid="wave-deck-B"'), 'les deux platines');
  assert.ok(STUDIO.includes('data-testid="wave-center"'), 'et la colonne centrale de lecture');
  assert.ok(STUDIO.includes('grid-cols-[minmax(240px,1fr)_minmax(320px,1.4fr)_minmax(240px,1fr)]'), 'trois colonnes, la centrale plus large');
  // ALC-493 : la vue ne peut plus porter `h-screen` — elle vit dans une CELLULE de la console
  // (350 px de large, 407 px de haut) et un `h-screen` la faisait déborder de 494 px, rognant le
  // pied MIXAGE. L'invariant d'écran reste porté par la coque de l'app (`main.h-screen.overflow-hidden`).
  assert.ok(STUDIO.includes('absolute inset-0 flex flex-col overflow-hidden'), 'la vue remplit sa cellule');
  assert.equal(STUDIO.includes('h-screen'), false, 'et ne redéclare plus la hauteur d’écran');
  assert.ok(lire('src/routes/+layout.svelte').includes('h-screen') || MIXER.includes('h-screen'), 'l’invariant d’écran reste porté par la coque');
  assert.ok(STUDIO.includes('tabular-nums') && STUDIO.includes('whitespace-nowrap'), 'les invariants typographiques');
  for (const teinte of ['#10b981', '#00A3FF', '#edbf7a']) assert.ok(STUDIO.includes(teinte) || COLONNE.includes(teinte), `charte Venezia : ${teinte}`);
});

test('ALC-480 — la colonne centrale ne porte QUE la lecture (pas d’outils d’édition)', () => {
  for (const id of ['wave-play', 'wave-stop', 'wave-clic', 'wave-diagnostic']) {
    assert.ok(STUDIO.includes(`testid="${id}"`), `contrôle de lecture : ${id}`);
  }
  assert.ok(STUDIO.includes('mixerStore.toggleMashupPlayPause()'), 'LECTURE / PAUSE passe par le store');
  assert.ok(STUDIO.includes('mixerStore.stopMashupToZero()'), 'STOP-ZÉRO ramène M01.1');
  assert.ok(STUDIO.includes('data-testid="wave-preview"'), 'aperçu compact du montage');
  // ALC-481 : les contrôles passent par le socle VzKey, qui porte lui-même les identifiants de test.
  assert.ok(STUDIO.includes("import VzKey"), 'les contrôles de lecture sont skeuomorphiques');
  // Aucun outil d'édition (ciseau, cloner, muet, aimant) dans la vue de lecture.
  for (const interdit of ['sample-tool-cut', 'sample-tool-clone', 'sample-tool-mute', 'AIMANT']) {
    assert.ok(!STUDIO.includes(interdit), `pas d’outil d’édition dans la vue : ${interdit}`);
  }
});

test('ALC-480 — les platines : transport réflexe, stems compacts, tiroirs FERMÉS', () => {
  // ALC-496 : la colonne de platine ne porte plus de BOUTON de lecture — un témoin, pas une touche.
  // La lecture individuelle reste à DeckA/DeckB, la lecture du montage au transport central.
  assert.ok(COLONNE.includes('data-testid={`wave-deck-status-${deck}`}'), 'témoin de lecture par platine');
  assert.equal(COLONNE.includes('wave-deck-play-'), false, 'plus de bouton de lecture local en doublon');
  assert.ok(COLONNE.includes('data-testid={`wave-stems-${deck}`}'), 'stems compacts');
  assert.ok(COLONNE.includes('mixerStore.soundingStemMute(deck, s.key)'), 'l’état MUET vient de ce qui SONNE (ALC-472)');
  assert.ok(COLONNE.includes('<details'), 'les détails sont un tiroir');
  assert.ok(!COLONNE.includes('<details open'), 'et il est FERMÉ par défaut');
});

test('ALC-480 — ÉDITER (FL STUDIO) ouvre l’atelier plein écran, sans le modifier', () => {
  assert.ok(STUDIO.includes('testid="wave-edit-open"'), 'le bouton existe');
  // ALC-489 : l'atelier appartient désormais à Wave Studio. Le bouton ne monte plus l'ancien
  // éditeur multipiste — c'est précisément la régression que ce ticket corrige.
  assert.ok(STUDIO.includes('ÉDITER (FL STUDIO)'), 'et sa pop-up porte son libellé');
  assert.ok(STUDIO.includes("import WaveStudioWorkshop from './WaveStudioWorkshop.svelte'"), 'l’atelier propre à Wave Studio est monté ici');
  assert.ok(STUDIO.includes('<WaveStudioWorkshop bind:open={editionOuverte} />'), 'en plein écran, piloté par son état d’ouverture');
  assert.equal(STUDIO.includes('import SampleEditorModal'), false, 'l’ancien éditeur multipiste n’est plus importé');
  assert.equal(STUDIO.includes('<SampleEditorModal'), false, 'ni monté');
  assert.ok(STUDIO.includes('let editionOuverte = $state(false)'), 'fermé au départ');
  // La logique de l'ancien éditeur reste intacte, mais il n'est plus atteignable depuis Wave Studio.
  assert.ok(BEATGRID.includes('<SampleEditorModal bind:open={sampleEditorOpen} />'), 'BeatgridView inchangé');
  assert.ok(EDITEUR.includes('let { open = $bindable(false) }'), 'et l’ancien éditeur n’a pas bougé');
});

test('ALC-480 — le Beatgrid quitte la navigation visible, sans renvoi automatique', () => {
  assert.equal(CENTER_MODULES.length, 7, 'toujours sept crans');
  assert.ok(!CENTER_MODULES.some((m) => m.id === 'beatgrid'), 'aucun cran Beatgrid');
  assert.equal(CENTER_MODULES[3].id, 'wave_studio', 'le crân 04 est Wave Studio');
  assert.match(NAV, /F4: 'wave_studio'/, 'aucun raccourci ne vise le Beatgrid');
  assert.ok(!/F\d: 'beatgrid'/.test(NAV), 'ni F1..F7');
  assert.match(STORE, /centerView = \$state<CenterView>\('wave_studio'\)/, 'Wave Studio est la vue d’ouverture');
  // ALC-489 : la garde ponctuelle devient un POINT DE PASSAGE UNIQUE — toute affectation de la vue
  // centrale y passe, donc aucun chemin oublié ne peut ramener l'ancien Beatgrid.
  assert.match(STORE, /private _vueCentraleSure\(v: CenterView\): CenterView \{/, 'un point de passage unique existe');
  assert.match(STORE, /return v === 'beatgrid' \? 'wave_studio' : v;/, 'et il refuse le Beatgrid');
  assert.match(STORE, /this\.centerView = this\._vueCentraleSure\(tab\);/, 'le guide y passe');
  assert.equal(/this\.centerView = (?!this\._vueCentraleSure)/.test(STORE), false, 'aucune affectation ne contourne le point de passage');
  assert.ok(CENTER.includes('<WaveStudio />'), 'la vue est bien rendue par la console centrale');
});

test('ALC-480 — le relevé diagnostic reste en lecture seule', () => {
  const fn = STUDIO.slice(STUDIO.indexOf('async function copierDiagnostic'), STUDIO.indexOf('function fermer'));
  assert.ok(fn.includes('buildDiagnosticJson({'), 'il passe par la loi pure');
  assert.ok(fn.includes('rate: mixerStore.getPlayer(') && fn.includes('stemsRate:'), 'vitesses réellement jouées');
  assert.ok(fn.includes('driftPct') === false, 'l’écart est calculé par la loi, pas recopié');
  assert.ok(!/toggleMashupPlayPause|stopMashupToZero|setPlaybackRate/.test(fn), 'aucune écriture');
  assert.ok(STUDIO.includes('console.info('), 'et le relevé part aussi dans la console');
});
