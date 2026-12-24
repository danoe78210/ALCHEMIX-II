// ALC-390 — la voix d'un registre ne disparaît plus du rouleau à cause de l'état du bloc COURANT.
//
// Défaut constaté sur capture (1772×1372, vue 03 · ORGUE, partition Greensleeves × Street Spirit) :
// la travée B · VOIX s'affichait avec un liseré rouge de « coupée » et SANS silhouette sur TOUTE sa
// largeur, y compris sur les mesures où la partition écrit la voix. Cause : `cutByScore`, qui décrit
// le bloc courant (M13 sans voix B), était appliqué à CHAQUE bloc du registre — la classe `.cut`
// masquait alors la courbe de toutes les travées, et le cadre rouge se lisait comme « la voix de la
// platine B est coupée ».
//
// Loi retenue : la marque d'un bloc se juge SUR LE BLOC (`seg.active`), jamais sur l'état du registre
// au bloc courant. Un bloc muet est déjà `.off` ; `.cut` ne peut plus effacer une silhouette.
// Lancement : node --import ./tests/loader.mjs --test tests/rollVoiceLane.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROLL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/ArrangementRoll.svelte', import.meta.url)),
  'utf8'
);

/** Classe d'UN bloc de travée, telle qu'elle est écrite dans le gabarit. */
const blockClassLine = ROLL.split('\n').find((l) => l.includes('class="vz-perf {')) ?? '';

test('ALC-390 : la marque d’un bloc ne dépend plus de l’état du registre au bloc courant', () => {
  assert.ok(blockClassLine.length > 0, 'la classe des travées est retrouvée');
  assert.ok(
    !blockClassLine.includes('cutByScore'),
    `un bloc ne porte plus la marque « coupée » du registre entier : ${blockClassLine.trim()}`
  );
  assert.ok(blockClassLine.includes("seg.active ? '' : ' off'"), 'le bloc muet reste signalé par `.off`');
});

test('ALC-390 : la silhouette n’est plus effacée par l’état du bloc courant', () => {
  assert.ok(
    !ROLL.includes('{#if wave.d && seg.active && !cutByScore'),
    'la condition de dessin ne consulte plus `cutByScore`'
  );
  assert.ok(ROLL.includes('{#if wave.d && seg.active && laneState !== '), 'un bloc réellement écrit dessine sa courbe');
});

test('ALC-390 : le CSS ne masque plus la courbe d’un bloc « coupé », seulement d’un bloc muet', () => {
  assert.ok(
    !/\.vz-perf\.cut \.vz-perf-wave\s*\{\s*display:\s*none/.test(ROLL),
    'plus de règle qui efface la courbe via `.cut`'
  );
  assert.ok(
    /\.vz-perf\.off \.vz-perf-wave[^{]*\{[^}]*display:\s*none/.test(ROLL),
    'un bloc muet (`.off`) garde bien sa courbe masquée'
  );
  assert.ok(
    /\.vz-perf\.breath \.vz-perf-wave[^{]*\{[^}]*display:\s*none/.test(ROLL),
    'une respiration reste sans courbe'
  );
});

test('ALC-390 : la marque « coupée par la partition » ne se peint plus sur toutes les travées', () => {
  assert.ok(
    !/^\.vz-perf\.cut \{/m.test(ROLL),
    'la règle globale `.vz-perf.cut { … }` a disparu (elle repeignait tout le registre)'
  );
  assert.ok(
    ROLL.includes('.vz-perf.a.off.cut') || ROLL.includes('.vz-perf.b.off.cut'),
    'le cadre rouge reste réservé à un bloc réellement muet'
  );
});
