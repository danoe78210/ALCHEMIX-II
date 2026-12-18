// ALC-376 — CONSOLE VENEZIA : les touches sont des objets, pas des rectangles.
// Toute touche est faite de quatre pièces — le puits, le jeu de 3 px, le capot (face bombée +
// paroi + porte-à-faux) et la LED en verre. Trois matières, une par rôle : ivoire (fonction),
// laiton (performance), cuir sang-de-bœuf (action destructive). Et le transport de chaque platine
// se scinde en deux rangées physiques : le cluster sous le pouce, la session à l'écart.
// Lancement : node --import ./tests/loader.mjs --test tests/alc376ConsoleKeys.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const norm = (s: string) => s.replace(/\r\n/g, '\n');
const APP_CSS = norm(read('../src/app.css'));
const VZKEY = norm(read('../src/lib/components/VzKey.svelte'));
const ORGAN = norm(read('../src/lib/components/BarrelOrganView.svelte'));
const DECK_A = norm(read('../src/lib/components/DeckA.svelte'));
const DECK_B = norm(read('../src/lib/components/DeckB.svelte'));
const XFADER = norm(read('../src/lib/components/CrossfaderBar.svelte'));

test('ALC-376 : les trois familles de capots sont des TOKENS, jamais des valeurs locales', () => {
  for (const token of [
    '--vz-cap-ivory-hi',
    '--vz-cap-ivory-mid',
    '--vz-cap-ivory-lo',
    '--vz-cap-ivory-wall',
    '--vz-cap-brass-hi',
    '--vz-cap-brass-mid',
    '--vz-cap-brass-lo',
    '--vz-cap-brass-wall',
    '--vz-cap-oxblood-hi',
    '--vz-cap-oxblood-mid',
    '--vz-cap-oxblood-lo',
    '--vz-cap-oxblood-wall',
    '--vz-cap-gap',
  ]) {
    assert.match(APP_CSS, new RegExp(`${token}:`), `token manquant : ${token}`);
  }
  // le jeu mécanique entre le puits et le capot est une valeur du système, pas un 3px en dur
  assert.match(APP_CSS, /--vz-cap-gap:\s*3px/);
});

test('ALC-376 : VzKey expose une prop `cap` typée et la pose en attribut', () => {
  assert.match(VZKEY, /cap\?: 'ivory' \| 'brass' \| 'oxblood'/);
  assert.match(VZKEY, /capShape\?: 'round'/);
  assert.match(VZKEY, /data-cap=\{cap\}/);
  assert.match(VZKEY, /data-cap-shape=\{capShape\}/);
  // rétrocompatibilité : sans `cap`, aucune règle de capot ne s'applique
  assert.match(VZKEY, /\.vz-key\[data-cap\]/);
});

test('ALC-376 : le capot repose dans son puits (jeu de 3 px) et descend de 2 px à l’appui', () => {
  assert.match(VZKEY, /\.vz-key\[data-cap\]::before,\n\s*\.vz-key\[data-cap\]::after \{\n\s*inset: var\(--vz-cap-gap\);/);
  // face bombée : reflet en haut à gauche + dégradé hi → mid → lo
  assert.match(VZKEY, /radial-gradient\(130% 100% at 32% 14%/);
  assert.match(VZKEY, /linear-gradient\(180deg, var\(--cap-hi\) 0%, var\(--cap-mid\) 52%, var\(--cap-lo\) 100%\)/);
  // épaisseur visible du capot (la paroi) : c'est elle qui fait l'objet
  assert.match(VZKEY, /0 2px 0 var\(--cap-wall\)/);
  // l'appui enfonce le capot : sans ce déplacement, la touche ne « se sent » pas
  assert.match(VZKEY, /\.vz-key\[data-cap\]:active::before \{ transform: translateY\(2px\); \}/);
  // le puits est plus sombre que la plaque et porte un liseré de laiton en bas
  assert.match(VZKEY, /inset 0 2px 5px rgba\(0, 0, 0, 0\.92\)/);
  assert.match(VZKEY, /inset 0 -1px 0 rgba\(233, 200, 119, 0\.13\)/);
  // la légende est GRAVÉE (arête claire dessous) sur les capots clairs
  assert.match(VZKEY, /text-shadow: 0 1px 0 rgba\(255, 255, 255, 0\.34\), 0 -1px 0 rgba\(0, 0, 0, 0\.35\)/);
});

test('ALC-376 : chaque rôle de l’Orgue porte sa matière', () => {
  // ÉCOUTER — touche de performance
  assert.match(ORGAN, /<VzKey\n\s*expand\n\s*cap="brass"\n\s*tier=\{arrScore \? 'hero' : 'secondary'\}/);
  // ARRÊT M1 — action destructive
  assert.match(ORGAN, /<VzKey\n\s*tier="secondary"\n\s*cap="oxblood"\n\s*icon="stop"/);
  // ÉDITER / ZOOM — la touche mise en avant du bloc cylindre
  assert.match(ORGAN, /<VzKey\n\s*tier="secondary"\n\s*cap="brass"\n\s*icon="zoom_in"/);
  // COLLER — fonction courante
  assert.match(ORGAN, /<VzKey\n\s*tier="secondary"\n\s*cap="ivory"\n\s*icon="content_paste"/);
  // GÉNÉRER PARTITION — performance
  assert.match(ORGAN, /cap="brass"\n\s*icon=\{isGeneratingArrangement \? 'progress_activity' : 'auto_awesome'\}/);
});

for (const [file, deck] of [
  ['DeckA', DECK_A],
  ['DeckB', DECK_B],
] as const) {
  test(`ALC-376 (${file}) : le transport se scinde en deux rangées physiques`, () => {
    // la grille de six touches à plat est supprimée : plus personne ne cède la même largeur
    assert.doesNotMatch(deck, /deck-transport-well grid grid-cols-6/);
    assert.match(deck, /<div class="deck-transport-main">/);
    assert.match(deck, /<div class="deck-transport-session">/);
    assert.match(deck, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
    assert.match(deck, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  });

  test(`ALC-376 (${file}) : chaque touche déclare son rôle`, () => {
    const ch = file === 'DeckA' ? 'a' : 'b';
    const roles = [...deck.matchAll(new RegExp(`data-channel="${ch}" data-role="(\\w+)"`, 'g'))].map(
      (m) => m[1]
    );
    assert.deepEqual(roles, ['cue', 'cue', 'play', 'stop', 'session', 'session']);
    // une seule touche de lecture et une seule d'arrêt par platine
    assert.equal(roles.filter((r) => r === 'play').length, 1);
    assert.equal(roles.filter((r) => r === 'stop').length, 1);
  });

  test(`ALC-376 (${file}) : LECTURE laiton ronde 56, ARRÊT cuir 44, sauts en creux`, () => {
    // LECTURE : cercle parfait + laiton + triangle gravé (arête claire sous le glyphe)
    assert.match(deck, /\.deck-key\[data-role='play'\] \{\n\s*height: 56px;\n\s*width: 56px;/);
    assert.match(deck, /\.deck-key\[data-role='play'\] \{[^}]*border-radius: 50%;/);
    assert.match(deck, /linear-gradient\(180deg, #f8e3ab, #cfa851 55%, #8f6d31\)/);
    assert.match(deck, /filter: drop-shadow\(0 1\.5px 0 rgba\(255, 246, 214, 0\.45\)\)/);
    // ARRÊT : carré oxblood, 44 px
    assert.match(deck, /\.deck-key\[data-role='stop'\] \{\n\s*height: 44px;\n\s*width: 44px;/);
    assert.match(deck, /linear-gradient\(180deg, #8e3a36, #5f2125 55%, #41171b\)/);
    // RECUL / AVANCE : capot en creux (ombre portée vers le haut)
    assert.match(deck, /\.deck-key\[data-role='cue'\] \{[^}]*height: 34px;[^}]*inset 0 3px 6px rgba\(0, 0, 0, 0\.95\)/);
    // CHARGER / ÉJECTER : ivoire, à l'écart du cluster
    assert.match(deck, /\.deck-key\[data-role='session'\] \{[^}]*height: 28px;[^}]*linear-gradient\(180deg, #f8eeda, #e6d4ad 52%, #c9b184\)/);
    // les deux touches rondes perdent leur libellé À L'ŒIL mais le gardent pour les lecteurs d'écran
    assert.match(deck, /\.deck-key\[data-role='play'\] \.deck-key-label,\n\s*\.deck-key\[data-role='stop'\] \.deck-key-label \{\n\s*position: absolute;/);
    assert.match(deck, /clip-path: inset\(50%\)/);
  });
}

test('ALC-376 : le crossfader a un capot laiton et un cran de détente au centre', () => {
  assert.match(XFADER, /cran de détente au centre/);
  assert.match(XFADER, /left-1\/2[^>]*w-\[2px\] h-3/);
  // le capot n'est plus un bloc sombre : c'est du laiton, avec l'index ivoire
  assert.match(XFADER, /from-\[#f6e2ae\] via-\[#c9a24a\] to-\[#8c6a2f\]/);
  assert.match(XFADER, /bg-\[#f4e8cc\]/);
  // la sémantique du curseur n'a pas bougé (rôle, bornes, valeur textuelle)
  assert.match(XFADER, /role="slider"/);
  assert.match(XFADER, /aria-valuetext=\{[^}]*mixCrossfaderAria|aria-label=\{UI_LABELS\.mixCrossfaderAria\}/);
});
