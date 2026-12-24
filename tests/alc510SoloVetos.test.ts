// ALC-510 — La sortie de Solo : lever les vetos qu'il a INDUITS, jamais ceux du DJ.
//
// Défaut constaté (vigilance d'ALC-505) : `setStemSolo` notait un veto manuel pour les QUATRE
// registres — à l'armement comme au désarmement. Deux fautes symétriques en résultaient :
//   · à l'armement, le registre SOLO lui-même recevait un veto inutile ;
//   · au désarmement, TOUS les vetos étaient effacés — y compris un mute manuel posé AVANT le solo.
//
// La loi `vetosSolo` ne rend que la DIFFÉRENCE à appliquer, et le store fige l'état d'avant le solo
// pour distinguer un veto induit d'une décision explicite.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc510SoloVetos.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { vetosSolo, soloStemControl } from '$lib/utils/consoleDisplay';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const CONSOLE = lire('src/lib/stores/consoleState.svelte.ts');

const aucun = { vocals: false, drums: false, bass: false, other: false } as const;

test('ALC-510 — à l’armement, seuls les TROIS AUTRES reçoivent un veto induit', () => {
  const v = vetosSolo('vocals', aucun, true);
  assert.deepEqual(v, { drums: true, bass: true, other: true }, 'la voix n’est jamais vetoée par son propre solo');
});

test('ALC-510 — un mute manuel antérieur n’est ni touché à l’armement ni effacé au désarmement', () => {
  // Le DJ avait coupé la basse à la main AVANT le solo de la voix.
  const avant = { vocals: false, drums: false, bass: true, other: false };
  const arme = vetosSolo('vocals', avant, true);
  assert.equal(arme.bass, undefined, 'la basse déjà coupée n’est pas re-marquée');
  assert.deepEqual(arme, { drums: true, other: true }, 'seuls les registres ouverts sont refermés');
  const desarme = vetosSolo('vocals', avant, false);
  assert.equal(desarme.bass, undefined, 'le veto de la basse survit à la sortie de solo');
  assert.deepEqual(desarme, { drums: false, other: false }, 'les seuls vetos induits sont levés');
});

test('ALC-510 — solo puis sortie : l’état revient, la section reprend la main', () => {
  // Cycle complet, avec la loi et la loi de mute du solo.
  const depart = { ...aucun };
  const enSolo = soloStemControl(depart, 'drums', true);
  assert.deepEqual(enSolo, { vocals: true, drums: false, bass: true, other: true }, 'seule la batterie sonne');
  const sortie = soloStemControl(enSolo, 'drums', false);
  assert.deepEqual(sortie, { ...aucun }, 'tous les registres redeviennent audibles');
  // Les vetos induits sont levés : la section suivante peut rouvrir ce qu'elle veut.
  const v = vetosSolo('drums', { ...aucun }, false);
  assert.deepEqual(v, { vocals: false, bass: false, other: false }, 'aucun veto résiduel');
});

test('ALC-510 — `resetStems` (TOUT) lève tout, y compris un veto antérieur', () => {
  // La règle est celle d'ALC-505 : « TOUT » est un geste qui dit que rien n'est coupé à la main.
  assert.ok(CONSOLE.includes('resetStems(id: DeckId): void'), 'la fonction existe');
  const bloc = CONSOLE.slice(CONSOLE.indexOf('resetStems(id: DeckId): void'), CONSOLE.indexOf('resetStems(id: DeckId): void') + 500);
  assert.ok(bloc.includes('noterMuteManuel(id, k, false)'), 'elle efface les vetos');
  assert.ok(bloc.includes('stemMutes = { vocals: false, drums: false, bass: false, other: false }'), 'et remet tout audible');
});

test('ALC-510 — le store fige l’état d’avant le solo et n’écrit que la différence', () => {
  assert.ok(CONSOLE.includes('private _avantSolo'), 'un instantané par platine');
  assert.ok(CONSOLE.includes('const avant = solo ? { ...mixerStore.mutesManuels[id] } : (this._avantSolo[id]?.avant ?? {});'), 'figé à l’armement');
  assert.ok(CONSOLE.includes('for (const [k, v] of Object.entries(vetosSolo(stem, avant, solo)))'), 'seule la différence est appliquée');
  assert.ok(CONSOLE.includes('this._avantSolo[id] = solo ? { stem, avant } : null;'), 'l’instantané est libéré à la sortie');
  // Plus d'écriture en boucle sur les quatre registres.
  assert.equal(CONSOLE.includes("for (const k of ['vocals', 'drums', 'bass', 'other'] as const) mixerStore.noterMuteManuel(id, k, d.stemMutes[k]);"), false, 'l’ancienne écriture globale a disparu');
});

test('ALC-510 — la loi est pure : deux appels identiques donnent le même objet', () => {
  const a = vetosSolo('bass', { drums: true }, true);
  const b = vetosSolo('bass', { drums: true }, true);
  assert.deepEqual(a, b, 'aucun état interne');
  assert.deepEqual(a, { vocals: true, other: true }, 'la batterie déjà coupée reste hors du calcul');
  assert.deepEqual(vetosSolo('bass', {}, false), { vocals: false, drums: false, other: false }, 'désarmement complet');
});
