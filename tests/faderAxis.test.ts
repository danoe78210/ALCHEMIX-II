// ALC-377 — FADERS VERTICAUX : une seule loi de curseur, et le sens physique du potentiomètre.
// 0 = bas du rail (valeur minimale), 1 = haut (valeur maximale). La conversion (1 − y) vit dans la
// loi, jamais dans un composant : la saisie, le capot et la valeur affichée sortent de la même fraction.
// Lancement : node --import ./tests/loader.mjs --test tests/faderAxis.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ariaOrientation,
  faderCapPercent,
  faderValueAt,
  fractionOfValue,
  pointerFraction,
  type RailRect,
} from '$lib/utils/faderAxis';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const norm = (s: string) => s.replace(/\r\n/g, '\n');
const DECK_A = norm(read('../src/lib/components/DeckA.svelte'));
const DECK_B = norm(read('../src/lib/components/DeckB.svelte'));
const RAIL = norm(read('../src/lib/components/VzSliderRail.svelte'));

const RAIL_V: RailRect = { left: 100, top: 10, width: 26, height: 100 };

test('ALC-377 : en vertical, le HAUT est la valeur maximale (1 − y, jamais y)', () => {
  assert.equal(pointerFraction(0, 10, RAIL_V, 'vertical'), 1, 'bord haut = 1');
  assert.equal(pointerFraction(0, 110, RAIL_V, 'vertical'), 0, 'bord bas = 0');
  assert.equal(pointerFraction(0, 60, RAIL_V, 'vertical'), 0.5, 'milieu = 0.5');
  // le X est ignoré : une main qui glisse de 20 px ne change pas la valeur
  assert.equal(pointerFraction(500, 60, RAIL_V, 'vertical'), 0.5);
});

test('ALC-377 : l’horizontAL est inchangé (rétrocompatibilité des faders EQ)', () => {
  const rail: RailRect = { left: 0, top: 0, width: 200, height: 20 };
  assert.equal(pointerFraction(0, 999, rail, 'horizontal'), 0);
  assert.equal(pointerFraction(100, 0, rail, 'horizontal'), 0.5);
  assert.equal(pointerFraction(200, 0, rail, 'horizontal'), 1);
  // la valeur par défaut reste l'horizontale : aucun appelant existant ne change de sens
  assert.equal(pointerFraction(150, 0, rail), 0.75);
});

test('ALC-377 : hors du rail la fraction est bornée, et un rail dégénéré ne rend jamais NaN', () => {
  assert.equal(pointerFraction(0, -400, RAIL_V, 'vertical'), 1);
  assert.equal(pointerFraction(0, 900, RAIL_V, 'vertical'), 0);
  assert.equal(pointerFraction(0, 60, { left: 0, top: 0, width: 0, height: 0 }, 'vertical'), 0);
  assert.equal(pointerFraction(0, 60, { left: 0, top: 0, width: 0, height: 10 }, 'horizontal'), 0);
  assert.ok(Number.isFinite(faderCapPercent(NaN)), 'aucun pourcentage non fini');
});

test('ALC-377 : capot et valeur sortent de la MÊME fraction (aller-retour exact)', () => {
  // cadence : −8 % .. +8 %
  assert.equal(faderValueAt(0, -8, 8, 2), -8);
  assert.equal(faderValueAt(0.5, -8, 8, 2), 0);
  assert.equal(faderValueAt(1, -8, 8, 2), 8);
  assert.equal(faderValueAt(0.625, -8, 8, 2), 2);
  // l'inverse ramène la fraction d'origine
  for (const f of [0, 0.1, 0.5, 0.75, 1]) {
    assert.ok(Math.abs(fractionOfValue(faderValueAt(f, -8, 8, 2), -8, 8) - f) < 0.01, `aller-retour ${f}`);
  }
  assert.equal(faderCapPercent(0.5), 50);
  assert.equal(faderCapPercent(2), 100);
  assert.equal(faderCapPercent(-1), 0);
  // un intervalle dégénéré ne divise pas par zéro
  assert.equal(fractionOfValue(3, 3, 3), 0);
});

test('ALC-377 : le sens est annoncé aux lecteurs d’écran', () => {
  assert.equal(ariaOrientation('vertical'), 'vertical');
  assert.equal(ariaOrientation('horizontal'), 'horizontal');
});

for (const [file, deck] of [
  ['DeckA', DECK_A],
  ['DeckB', DECK_B],
] as const) {
  test(`ALC-377 (${file}) : deux faders VERTICAUX, capot en bas%, sens annoncé`, () => {
    // les deux rails déclarent leur orientation, une fois chacun
    assert.equal((deck.match(/VzSliderRail orientation="vertical"/g) ?? []).length, 2);
    assert.equal((deck.match(/role="slider" aria-orientation="vertical"/g) ?? []).length, 2);
    // le capot est posé par le BAS, plus par la gauche
    assert.match(deck, /style="bottom: \{volumeNormalized\}%;"/);
    assert.match(deck, /style="bottom: \{pitchNormalized\}%;"/);
    assert.doesNotMatch(deck, /style="left: \{volumeNormalized\}%"/);
    assert.doesNotMatch(deck, /style="left: \{pitchNormalized\}%"/);
    // la saisie passe par la loi verticale, jamais par l'horizontale
    assert.match(deck, /const pctFromEventV = \(e: PointerEvent, el: HTMLElement\) =>\n\s*pointerFraction\(e\.clientX, e\.clientY, el\.getBoundingClientRect\(\), 'vertical'\)/);
    assert.match(deck, /const p = pctFromEventV\(e, el\);/);
    assert.match(deck, /deck\.pitchPercent = Number\(\(-8 \+ pctFromEventV\(e, el\) \* 16\)\.toFixed\(2\)\)/);
    // la course est ÉLASTIQUE : elle absorbe la hauteur libre, elle ne pousse pas le transport
    assert.match(deck, /\.deck-faders \{[^}]*flex: 1;/);
    assert.match(deck, /\.deck-vslot \{[^}]*flex: 1;[^}]*min-height: 96px;/);
    // le capot est de la même matière que les touches de transport (laiton, index gravé)
    assert.match(deck, /\.deck-vcap \{[^}]*linear-gradient\(180deg, #f0d79a, #c9a24a 45%, #8c6a2f\)/);
    assert.match(deck, /\.deck-vindex \{[^}]*repeating-linear-gradient/);
  });
}

test('ALC-377 : VzSliderRail porte une orientation, repères à droite et rampe en colonne', () => {
  assert.match(RAIL, /orientation = 'horizontal' as 'horizontal' \| 'vertical'/);
  assert.match(RAIL, /data-orientation=\{orientation\}/);
  // les repères passent en `bottom:%` quand le rail est vertical (l'inline ne peut pas être en CSS)
  assert.match(RAIL, /style=\{isVertical \? `bottom:\$\{t\.at \* 100\}%;` : `left:\$\{t\.at \* 100\}%;`\}/);
  // la rampe de LEDs devient une colonne inversée : index 0 en bas
  assert.match(RAIL, /\.vz-rail\[data-orientation='vertical'\] \.vz-leds \{[^}]*flex-direction: column-reverse;/);
  // l'échelle sort à droite du rail (26 px de large : elle ne peut pas tenir dedans)
  assert.match(RAIL, /\.vz-rail\[data-orientation='vertical'\] \.vz-scal \{[^}]*right: -30px;/);
});
