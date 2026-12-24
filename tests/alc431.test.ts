// ALC-431 — ERGONOMIE DES PLATINES : la fenêtre de SÉPARATION (qualité STD | STUDIO, barre de
// progression d'extraction, ACAPELLA / SANS VOIX) et la fenêtre des STEMS EN COURS (VOIX / BATT /
// BASSE / AUTRE + « Clic = mute · Clic droit = solo ») vivent dans UN SEUL tiroir « STEMS IA •
// SÉPARATION & MIXAGE » : un seul chevron (`stemsDrawerOpen`) les pilote, aucun bloc de commande ne
// s'intercale entre les deux, l'état reste en miroir de `mixerStore` et les deux platines ont la
// même structure (symétrie verticale A/B).
// Lancement : node --import ./tests/loader.mjs --test tests/alc431.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Les composants sont enregistrés en CRLF : on lit en LF pour pouvoir trancher par sous-chaîne.
const read = (u: URL) => readFileSync(fileURLToPath(u), 'utf8').replace(/\r\n/g, '\n');
const src = (p: string) => read(new URL(`../src/lib/${p}`, import.meta.url));
const DECKS = { A: src('components/DeckA.svelte'), B: src('components/DeckB.svelte') };
// La hauteur verrouillée des panneaux de stems vit dans la feuille globale.
const APP_CSS = read(new URL('../src/app.css', import.meta.url));

const TITLE = 'STEMS IA • SÉPARATION &amp; MIXAGE';

/** Le tiroir unique d'une platine : du châssis élastique qui le porte à sa fermeture. */
function stemsDrawer(deck: string): string {
  const drawerAt = deck.indexOf('<HorologicalDrawer\n    bind:open={stemsDrawerOpen}');
  assert.ok(drawerAt > 0, 'un tiroir STEMS IA piloté par `stemsDrawerOpen`');
  const chassisAt = deck.lastIndexOf('<div class="deck-faders deck-stem-bank', drawerAt);
  assert.ok(chassisAt > 0, 'le tiroir est porté par le châssis élastique de la platine');
  const end = deck.indexOf('</HorologicalDrawer>', drawerAt) + '</HorologicalDrawer>'.length;
  assert.ok(end > drawerAt, 'le tiroir se referme');
  return deck.slice(chassisAt, end);
}

/** Sous-bloc d'un tiroir : de son intitulé à la fermeture de son conteneur. */
function subBlock(drawer: string, name: 'separation' | 'mixage'): string {
  const at = drawer.indexOf(`data-block="${name}"`);
  assert.ok(at > 0, `sous-bloc ${name} présent`);
  const next = drawer.indexOf('data-block="', at + 1);
  return drawer.slice(at, next > at ? next : drawer.length);
}

test('ALC-431 — UN SEUL tiroir par platine : chevron unique, en-tête unique, volet vers le haut', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    // Le chevron qui pilote l'ensemble : UN seul état d'ouverture pour les deux fenêtres.
    assert.equal((deck.match(/bind:open=\{stemsDrawerOpen\}/g) ?? []).length, 1, `un seul chevron (${letter})`);
    assert.equal((deck.match(/let stemsDrawerOpen = \$state\(false\)/g) ?? []).length, 1, 'un seul état d’ouverture');
    // L'en-tête porte les DEUX fenêtres dans son intitulé.
    assert.ok(deck.includes(`title="${TITLE}"`), `en-tête « STEMS IA • SÉPARATION & MIXAGE » (${letter})`);
    assert.equal((deck.match(/HorologicalDrawer/g) ?? []).length >= 2, true, 'le tiroir de métadonnées reste distinct');
    // Un seul tiroir STEMS IA : plus de seconde trappe de stems, plus de barre hors tiroir.
    assert.equal((deck.match(/class="deck-faders deck-stem-bank/g) ?? []).length, 1, `un seul banc (${letter})`);
    // Le volet se déploie vers le HAUT en superposition : rien n'est poussé, rien n'est rogné.
    const drawer = stemsDrawer(deck);
    assert.ok(drawer.includes('direction="up"'), 'déploiement vers le haut (transport immobilisé)');
    assert.ok(drawer.includes("mode={stemsOverflow ? 'overlay' : 'flow'}"), 'repli overlay conservé (ALC-255 WP14)');
    // Bordure / halo du canal : émeraude en A, bleu électrique en B — jamais l'un pour l'autre.
    assert.ok(drawer.includes(`accent="${letter === 'A' ? 'emerald' : 'blue'}"`), `accent de canal (${letter})`);
  }
});

test('ALC-431 — les DEUX fenêtres sont dans le même tiroir, dans cet ordre, sans interposition', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    const drawer = stemsDrawer(deck);
    const sepAt = drawer.indexOf('data-block="separation"');
    const mixAt = drawer.indexOf('data-block="mixage"');
    assert.ok(sepAt > 0 && mixAt > sepAt, `SÉPARATION puis STEMS EN COURS (${letter})`);
    // Rien ne s'intercale entre les deux fenêtres : ni les commandes de platine, ni le transport.
    const between = drawer.slice(sepAt, mixAt);
    for (const forbiden of ['COMMANDES DE PLATINE', 'deck-transport', 'deck-pot-row', '</HorologicalDrawer>']) {
      assert.ok(!between.includes(forbiden), `aucune interposition « ${forbiden} » (${letter})`);
    }
    // …et le tiroir entier ne contient AUCUN bloc de commande de platine : il ne porte que les stems.
    for (const outside of ['COMMANDES DE PLATINE', 'deck-transport-well', 'MÉTADONNÉES & SPECS AUDIO']) {
      assert.ok(!drawer.includes(outside), `hors du tiroir : ${outside} (${letter})`);
    }
    // Les deux intitulés lisibles sont bien ceux de la consigne.
    assert.ok(drawer.includes('class="vz-stems-block-title">Séparation<'), 'intitulé SÉPARATION');
    assert.ok(drawer.includes('class="deck-stem-cap">Stems en cours<'), 'intitulé STEMS EN COURS');
  }
});

test('ALC-431 — fenêtre SÉPARATION : qualité, extraction et préréglages réunis', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    const sep = subBlock(stemsDrawer(deck), 'separation');
    // Qualité du modèle (STD | STUDIO) : le sélecteur partagé, avec l'accent du canal.
    assert.ok(sep.includes('StemQualitySwitch'), 'sélecteur STD | STUDIO');
    assert.ok(sep.includes(`deckId="${letter}"`), 'sélecteur adressé à SA platine');
    // Extraction et sa barre de progression.
    assert.ok(sep.includes('mixerStore.extractDeckStems(deck.id)'), 'déclencheur d’extraction');
    assert.ok(sep.includes('Extraction {deck.stemsProgress}%…'), 'progression lisible dans le tiroir');
    assert.ok(sep.includes('class="vz-stem-progress"'), 'barre de progression');
    // Préréglages et leur état de store.
    assert.ok(sep.includes("mixerStore.setStemPreset(deck.id, 'acapella')"), 'ACAPELLA');
    assert.ok(sep.includes("mixerStore.setStemPreset(deck.id, 'instrumental')"), 'SANS VOIX');
    assert.ok(sep.includes('ACAPELLA') && sep.includes('SANS VOIX'), 'libellés des préréglages');
    // Piste (vocal only) : aucun bouton d'extraction, la seule indication VOIX.
    assert.ok(sep.includes('stem-vocal-only'), 'repli « vocal only » conservé');
  }
});

test('ALC-431 — fenêtre STEMS EN COURS : les quatre registres et leur geste, dans le même tiroir', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    const mix = subBlock(stemsDrawer(deck), 'mixage');
    assert.ok(mix.includes('stemKeyRows()'), 'les quatre registres viennent de la table partagée');
    assert.ok(mix.includes('mixerStore.hitStem(deck.id, stem)'), 'clic = mute');
    assert.ok(mix.includes('mixerStore.soloStem(deck.id, stem)'), 'clic droit = solo');
    assert.ok(mix.includes('class="deck-stem-keys"'), 'puits des quatre touches');
    assert.ok(mix.includes('<span class="deck-stem-hint">Clic = mute · Clic droit = solo</span>'), 'légende du geste');
    // L'état de séparation est annoncé dans la fenêtre (jamais une barre menteuse).
    assert.ok(mix.includes('data-status={deck.stemsStatus}'), 'état de séparation exposé');
    assert.ok(mix.includes('NON SÉPARÉ') && mix.includes('PRÊTS') && mix.includes('EN COURS'), 'les trois états');
    // Une seule rangée de touches dans tout le MARKUP de la platine : aucun doublon hors tiroir
    // (les règles CSS de ces classes restent, elles, dans la feuille du composant).
    const markup = deck.slice(0, deck.indexOf('<style>'));
    const drawer = stemsDrawer(deck);
    const outside = markup.replace(drawer, '');
    assert.ok(!outside.includes('stemKeyRows()'), 'aucune rangée de stems hors du tiroir');
    assert.ok(!outside.includes('deck-stem-rack'), 'aucun puits de stems hors du tiroir');
  }
});

test('ALC-431 — miroir de `mixerStore` : les quatre états sont lus, aucun état parallèle', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    const drawer = stemsDrawer(deck);
    for (const state of ['deck.stemsStatus', 'deck.stemsProgress', 'deck.stemMutes[', 'deck.stemGains[']) {
      assert.ok(drawer.includes(state), `état du store lu dans le tiroir : ${state} (${letter})`);
    }
    // Aucune copie locale : les touches comme les préréglages passent par le store.
    assert.ok(drawer.includes('mixerStore.setStemPreset(') && drawer.includes('mixerStore.hitStem('), 'store seul maître');
    assert.ok(!/let\s+stemMutes|let\s+stemsProgress/.test(deck), 'aucun état de stems dupliqué dans la vue');
  }
});

test('ALC-431 — symétrie A/B : même tiroir, même structure, même hauteur verrouillée', () => {
  const canon = (deck: string) =>
    stemsDrawer(deck)
      .replace(/platine [AB]/g, 'platine X')
      .replace(/deckId="[AB]"/g, 'deckId="X"')
      .replace(/accent="(emerald|blue)"/g, 'accent="ACC"');
  assert.equal(canon(DECKS.A), canon(DECKS.B), 'les deux platines portent le MÊME tiroir, au caractère près');
  // La hauteur du panneau reste verrouillée et UNIQUE : c'est elle qui aligne le bas des deux platines.
  assert.equal((APP_CSS.match(/--vz-stems-panel-h:/g) ?? []).length, 1, 'une seule hauteur de panneau');
  assert.ok(APP_CSS.includes('--vz-stems-panel-h: 246px;'), 'hauteur du tiroir fusionné (SÉPARATION + STEMS EN COURS)');
  for (const deck of [DECKS.A, DECKS.B]) {
    assert.ok(deck.includes('height: var(--vz-stems-panel-h, 246px)'), 'hauteur verrouillée (height)');
    assert.ok(deck.includes('min-height: var(--vz-stems-panel-h, 246px)'), 'hauteur verrouillée (min-height)');
    assert.ok(deck.includes('max-height: var(--vz-stems-panel-h, 246px)'), 'hauteur verrouillée (max-height)');
    assert.equal((deck.match(/^  \.vz-stems-block \{/gm) ?? []).length, 1, 'un seul gabarit de sous-bloc par platine');
    assert.equal((deck.match(/data-block="/g) ?? []).length, 2, 'deux sous-blocs, pas trois');
  }
});

test('ALC-431 — charte et plancher : 11 px dans les sous-blocs, invariants de la vue tenus', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    const css = deck.slice(deck.indexOf('.vz-stems-block {'), deck.indexOf('.deck-stem-bank {'));
    assert.ok(css.includes('.vz-stems-block-title {'), 'intitulé gravé du sous-bloc');
    const title = css.slice(css.indexOf('.vz-stems-block-title {'), css.indexOf('.vz-stems-block + .vz-stems-block {'));
    assert.ok(title.includes('font-size: 11px'), `plancher 11 px respecté (${letter})`);
    assert.ok(title.includes('text-transform: uppercase') && title.includes('white-space: nowrap'), 'intitulé gravé, jamais cassé');
    // Les deux en-têtes du tiroir s'alignent : même filet laiton sur l'intitulé et sur le capot.
    assert.ok(/\.vz-stems-block-title \{[^}]*border-bottom: 1px solid rgba\(237, 191, 122, 0\.14\)/s.test(css), 'filet de l’intitulé');
    assert.ok(/\.deck-stem-head \{[^}]*border-bottom: 1px solid rgba\(237, 191, 122, 0\.14\)/s.test(deck), 'filet du capot');
    // Contraintes d'écran de la vue 03, inchangées.
    assert.ok(deck.includes('h-screen overflow-hidden'), 'h-screen overflow-hidden');
    assert.ok(deck.includes('tabular-nums') && deck.includes('whitespace-nowrap'), 'tabular-nums + nowrap');
    assert.deepEqual(deck.match(/text-\[(8|9|10)px\]/g) ?? [], [], `plancher utilitaire (${letter})`);
    assert.deepEqual(deck.match(/font-size: (8|9|10)px/g) ?? [], [], `plancher CSS (${letter})`);
  }
});
