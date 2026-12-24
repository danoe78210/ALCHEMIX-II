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

for (const [file, deck, suf, accent] of [
  ['DeckA', DECK_A, 'a', 'emerald'],
  ['DeckB', DECK_B, 'b', 'sky'],
] as const) {
  test(`ALC-428 (${file}) : QUATRE potentiomètres rotatifs remplacent les faders`, () => {
    // LOW EQ, HIGH EQ, VOLUME, CADENCE — un par platine par platine, nommés, repérables.
    assert.equal((deck.match(/<VzPot\b/g) ?? []).length, 4, 'quatre potentiomètres par platine');
    for (const id of [`deck-pot-low-${suf}`, `deck-pot-high-${suf}`, `deck-pot-volume-${suf}`, `deck-pot-pitch-${suf}`]) {
      assert.ok(deck.includes(`testId="${id}"`), `repère ${id}`);
    }
    // Plus aucun fader linéaire : ni rail glissant, ni capot de curseur.
    assert.ok(!/VzSliderRail/.test(deck), 'aucun rail de fader dans la vue');
    assert.ok(!/deck-vslot|deck-vcap|deck-vtrack|deck-vindex|vz-fader-slot/.test(deck), 'aucun reste de fader');
    // La loi est PARTAGÉE et rien n'est recalculé dans la vue.
    assert.ok(deck.includes("from './VzPot.svelte'"), 'composant partagé');
    assert.ok(!/volumeNormalized|pitchNormalized|pctFromEventV|clamp01/.test(deck), 'aucune conversion locale');
    // Volume = taper NON LINÉAIRE (0,0 dB au milieu), cadence linéaire, EQ linéaire.
    assert.match(deck, /bind:value=\{deck\.volumeDb\}[^>]*taper="fader"/s, 'volume au taper fader');
    assert.match(deck, /bind:value=\{deck\.lowEqDb\}/, 'LOW EQ lié au store');
    assert.match(deck, /bind:value=\{deck\.highEqDb\}/, 'HIGH EQ lié au store');
    assert.match(deck, /bind:value=\{deck\.pitchPercent\}/, 'cadence liée au store');
    // ALC-169 conservé : le réglage MANUEL du LOW EQ interrompt l'AUTO-MIX.
    // ALC-169 conservé : le geste MANUEL sur le LOW EQ interrompt l'AUTO-MIX (bloc du pot LOW EQ).
    const lowAt = deck.indexOf(`testId="deck-pot-low-${suf}"`);
    const nextPot = deck.indexOf('<VzPot', lowAt + 1);
    const lowBlock = deck.slice(lowAt, nextPot > lowAt ? nextPot : lowAt + 600);
    assert.ok(lowBlock.includes('mixerStore.cancelAutoMix()'), 'AUTO-MIX coupé au geste EQ');
    // Couleur de canal : émeraude en A, bleu électrique en B — et jamais l'une pour l'autre.
    assert.ok(deck.includes(`accent="${accent}"`), `accent ${accent}`);
    assert.ok(!deck.includes('accent="emerald"') || accent === 'emerald');
    // L'élasticité du banc est CONSERVÉE : elle absorbe la hauteur libre.
    // ALC-429 : les quatre commandes tiennent sur UNE rangée ; la hauteur libre porte la barre de stems.
    assert.match(deck, /\.deck-faders \{[^}]*flex: 1;/, 'élasticité conservée');
    assert.match(deck, /class="deck-faders deck-stem-bank/);
    assert.equal((deck.match(/<VzPot\b/g) ?? []).length, 4, 'quatre pots, une seule rangée');
    assert.ok(!/deck-pot-bank/.test(deck), 'aucun second banc de potentiomètres');
  });
}
