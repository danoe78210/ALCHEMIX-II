// ALC-389 — Passe ERGO sur le rouleau de partition : ce que le rapport a demandé, et ce qui
// l'a été. Chaque assertion protège un INVARIANT (pas une mise en forme) : la règle se numérote
// par phrase, la tête de lecture dit sa mesure, le silence se distingue de l'absence, les cibles
// tactiles tiennent 24 px, la barre de l'Orgue est une seule rangée.
// Lancement : node --import ./tests/loader.mjs --test tests/ergoPasse.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');

test('ALC-389 : la règle se numérote par PHRASE de 4 mesures, jamais seulement à ses bords', () => {
  // L'ancienne loi partait du plus petit pas possible : sur une fenêtre étroite, M1 et M8 seuls.
  assert.ok(
    ROLL.includes('return needed <= 4 ? 4 : needed <= 8 ? 8 : needed <= 16 ? 16 : needed <= 32 ? 32 : 64;'),
    'le pas démarre à 4 mesures'
  );
  assert.ok(!ROLL.includes('const raw = Math.ceil(total / maxLabels);'), 'plus de pas minimal par défaut');
});

test('ALC-389 : la tête de lecture ÉCRIT sa mesure', () => {
  assert.ok(ROLL.includes('class="vz-roll-head-bar"'), 'pastille de mesure présente');
  assert.ok(ROLL.includes('data-testid="roll-head-bar"'), 'pastille repérable en test');
  assert.ok(/\.vz-roll-head-bar \{[^}]*font-size: 11px;/.test(ROLL), 'lisible à 11 px, pas 9');
  assert.ok(/\.vz-roll-head-bar \{[^}]*pointer-events: none;/.test(ROLL), 'ne vole aucun clic au rouleau');
});

test('ALC-389 : un silence de registre se VOIT, il ne se confond plus avec l’absence', () => {
  assert.ok(ROLL.includes('class="vz-perf-silence {row.deck === \'A\' ? \'a\' : \'b\'}"'), 'bande de silence par registre');
  assert.ok(ROLL.includes("((row.deck === 'A' ? c.stemsA : c.stemsB) ?? []).length === 0"), 'condition : aucune voix ni instrument du côté du bloc');
  assert.ok(/\.vz-perf-silence \{[^}]*repeating-linear-gradient\(45deg/.test(ROLL), 'trame diagonale, pas un noir');
  // ALC-426 : le silence ne se RÉPÈTE plus mot à mot sur chaque registre inactif — il se lit à la trame
  // diagonale, au trait pointillé et à l'infobulle de la travée (l'information reste accessible).
  assert.ok(!ROLL.includes('>SILENCE<'), 'plus de mot répété sur chaque ligne');
  assert.ok(ROLL.includes(".vz-perf-silence::after") && ROLL.includes('border-top: 1px dashed'), 'marque sobre de silence');
  assert.ok(ROLL.includes('ce registre ne joue rien (silence écrit par la partition)'), 'le silence se dit en infobulle');
});

test('ALC-389 : les cibles de piste tiennent 24 px et le gain reste réglable', () => {
  assert.ok(/\.vz-reg-ms \{[^}]*width: 24px;[^}]*height: 24px;/.test(ROLL), 'M et S à 24 × 24 px');
  assert.ok(/\.vz-reg-gain \{[^}]*min-width: 44px;/.test(ROLL), 'la glissière de gain garde 44 px');
  assert.ok(ROLL.includes('consoleState.setStemGainDb(row.deck, row.stem, 0);'), 'double-clic = retour à 0 dB');
  assert.ok(ROLL.includes('--orgue-head-w: 9.5rem'), 'colonne de 152 px pour porter ces cibles');
});

test('ALC-389 : la barre de l’Orgue est UNE rangée, avec UNE seule action laiton', () => {
  assert.equal((ORGAN.match(/class="vz-organ-line /g) ?? []).length, 1, 'une seule rangée');
  assert.ok(!ORGAN.includes('vz-organ-line-2'), 'plus de seconde rangée');
  // ÉDITER est ivoire (secondaire) ; le laiton ne reste qu'à GÉNÉRER PARTITION.
  // La fenêtre se prend AUTOUR de la touche (les props précèdent l'ariaLabel dans le markup).
  const editAt = ORGAN.indexOf('icon="edit_note"');
  const edit = ORGAN.slice(Math.max(0, editAt - 260), editAt + 120);
  assert.ok(edit.includes('cap="ivory"'), 'ÉDITER en ivoire');
  const genAt = ORGAN.indexOf('onclick={() => void genererChef()}');
  const gen = ORGAN.slice(Math.max(0, genAt - 900), genAt + 20);
  assert.ok(gen.includes('cap="brass"'), 'GÉNÉRER garde le laiton');
  assert.ok(!ORGAN.includes('ÉDITER / ZOOM'), 'plus de libellé « ÉDITER / ZOOM » (le zoom vit dans la règle)');
});

test('ALC-389 : le suivi ne se commande plus à deux endroits à la fois', () => {
  // La bascule de MODE (CONTINU / PAR PAGE) ne paraît que si le suivi est actif.
  assert.ok(ROLL.includes('{#if follow}\n    <button'), 'la bascule de mode est conditionnée par le suivi');
  assert.ok(ORGAN.includes('data-testid="organ-follow"'), 'l’interrupteur ON/OFF reste l’autorité');
});

test('ALC-389 : les quatre actions restent dans la rangée et ne peuvent plus être rognées', () => {
  // Le bug signalé : la fusion des rangées a rendu la ligne plus large que le rail, et
  // `overflow: hidden` coupait cylindre / importer / coller / éditer / générer SANS RIEN DIRE.
  assert.ok(/import\.meta/.test('import.meta') && ORGAN.includes('onchange={onPartitionFile}'), 'IMPORTER est câblé');
  assert.ok(ORGAN.includes('onclick={() => void collerPartition()}'), 'COLLER est câblé');
  assert.ok(ORGAN.includes('onclick={() => (arrEditorOpen = true)}'), 'ÉDITER est câblé');
  assert.ok(ORGAN.includes('onclick={() => void genererChef()}'), 'GÉNÉRER est câblé');
  // La rangée se replie au lieu d'être coupée, et les blocs ne se compriment plus.
  assert.ok(/\.vz-organ-line \{[^}]*flex-wrap: wrap;/.test(ORGAN), 'la rangée se replie');
  assert.ok(/\.vz-organ-block \{[^}]*flex: 0 0 auto;/.test(ORGAN), 'un bloc d’actions ne cède plus sa largeur');
  // Le rappel clavier est borné : il ne peut plus chasser les actions hors du cadre.
  assert.ok(/\.vz-organ-keys \{[^}]*max-width: 18rem;/.test(ORGAN), 'le rappel clavier est borné');
  // Il sort carrément du flux sous 1600 px : il repoussait les actions hors du cadre.
  assert.ok(/@media \(max-width: 1600px\)[\s\S]*?\.vz-organ-keys \{ display: none; \}/.test(ORGAN), 'le rappel sort du flux sous 1600 px');
  // L'IMPORTEUR est une ACTION : il porte la matière ivoire d'une touche, pas un fond sombre.
  assert.ok(/\.vz-organ-mini \{[^}]*linear-gradient\(180deg, #f8eeda/.test(ORGAN), 'IMPORTER a la facture d’une touche ivoire');
  assert.ok(/\.vz-organ-mini \{[^}]*height: 30px;/.test(ORGAN), 'hauteur de touche (30 px)');
});
