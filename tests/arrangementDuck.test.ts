// ALC-363 : loi du DUCKING de partition — un socle n'est atténué que par une voix QU'ON ENTEND.
// Défaut d'origine, relevé sur la vidéo de la session du 15 déc. 2026 : aux cinq reprises
// instrumentales, la voix B est coupée par la partition mais son ENVELOPPE continuait de piloter le
// ducking → le socle A restait à −4,5 dB et le morceau tombait de 7 dB (mesuré : 4 308 → 2 552 sur la
// bande grave, puis 1 900). Les réponses sonnaient donc comme des trous.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementDuck.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { duckEnvelopeValue, duckStateText } from '$lib/utils/arrangementDuck';

test('ALC-363 : le ducking RELÂCHE le socle dès que la voix opposée est coupée', () => {
  // Voix audible et socle audible : l'enveloppe pilote l'atténuation.
  assert.equal(duckEnvelopeValue({ envelopeValue: 0.8, oppositeVocalsMuted: false, duckTargetMuted: false }), 0.8);
  // LE défaut : voix coupée → plus AUCUNE atténuation, même si son enveloppe est forte.
  assert.equal(duckEnvelopeValue({ envelopeValue: 0.9, oppositeVocalsMuted: true, duckTargetMuted: false }), 0);
  // Rien à atténuer (le socle visé est muet) : le ducking est inactif.
  assert.equal(duckEnvelopeValue({ envelopeValue: 0.9, oppositeVocalsMuted: false, duckTargetMuted: true }), 0);
  assert.equal(duckEnvelopeValue({ envelopeValue: 1, oppositeVocalsMuted: true, duckTargetMuted: true }), 0);
});

test('ALC-363 : une enveloppe aberrante ne produit jamais une atténuation arbitraire', () => {
  const base = { oppositeVocalsMuted: false, duckTargetMuted: false };
  assert.equal(duckEnvelopeValue({ ...base, envelopeValue: Number.NaN }), 0);
  assert.equal(duckEnvelopeValue({ ...base, envelopeValue: Number.POSITIVE_INFINITY }), 0);
  assert.equal(duckEnvelopeValue({ ...base, envelopeValue: -3 }), 0, 'jamais de valeur négative');
  assert.equal(duckEnvelopeValue({ ...base, envelopeValue: 4 }), 1, 'borné à 1');
  assert.equal(duckEnvelopeValue({ ...base, envelopeValue: 0 }), 0);
});

test('ALC-363 : l’état du ducking est DIT (l’interface peut expliquer le niveau du socle)', () => {
  assert.equal(duckStateText({ envelopeValue: 0.5, oppositeVocalsMuted: true, duckTargetMuted: false }), 'ducking relâché — la voix opposée est coupée');
  assert.equal(duckStateText({ envelopeValue: 0.5, oppositeVocalsMuted: false, duckTargetMuted: true }), 'ducking inactif — le socle visé est muet');
  assert.equal(duckStateText({ envelopeValue: 0.5, oppositeVocalsMuted: false, duckTargetMuted: false }), 'ducking actif — la voix opposée chante');
  assert.equal(duckStateText({ envelopeValue: 0, oppositeVocalsMuted: false, duckTargetMuted: false }), 'ducking armé — la voix opposée est silencieuse');
});

test('ALC-363 : le store CONSOMME la loi (et non sa propre copie)', () => {
  const MIXER = readFileSync(fileURLToPath(new URL('../src/lib/stores/mixer.svelte.ts', import.meta.url)), 'utf8');
  const DUCK = MIXER.slice(MIXER.indexOf('private _applyArrangementDuck()'), MIXER.indexOf('private _applyArrangementDuck()') + 1800);
  assert.ok(DUCK.includes('duckEnvelopeValue({'), 'la décision passe par la loi pure');
  assert.ok(DUCK.includes('oppositeVocalsMuted: !!this.getDeck(opp).stemMutes?.vocals'), 'l’état de mute de la voix opposée est lu');
  assert.ok(DUCK.includes('duckTargetMuted: !!this.getDeck(duckDeck).stemMutes?.other'), 'l’état du stem visé est lu');
  assert.ok(DUCK.includes('duckStateText(') && MIXER.includes('_arrDuck.state'), 'l’état du ducking est exposé pour l’interface');
  // La lecture de l'enveloppe reste indexée sur la position réelle du morceau opposé.
  assert.ok(DUCK.includes('getStemEnvelopes()?.vocals') && DUCK.includes('deck.elapsedSeconds'), 'enveloppe lue à la position du morceau opposé');
});
