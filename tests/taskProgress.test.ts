// ALC-301 : tests `node --test` du suivi centralisé des tâches longues.
// Lancement : node --import ./tests/loader.mjs --test tests/taskProgress.test.ts
// Le store Svelte 5 (`taskProgress.svelte.ts`, runes `$state` / `$derived`) n'est pas importable
// sous Node : on vérifie ici le CONTRAT exact du module pur dont il délègue **toutes** les
// mutations (ajout / mise à jour / retrait, bornage, coexistence, retour à l'état vide).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeTasks,
  clampProgress,
  endTask,
  formatElapsed,
  formatPercent,
  mirrorTask,
  parallelExtraCount,
  primaryTask,
  startTask,
  tasksTitle,
  updateTask,
} from '$lib/utils/taskProgress';

const T0 = 1_700_000_000_000;

test('ALC-301 : startTask ajoute une tâche normalisée (libellé majuscules, accent par défaut)', () => {
  const list = startTask([], { id: 'mir-A', label: '  Analyse mir • platine a  ' }, T0);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'mir-A');
  assert.equal(list[0].label, 'ANALYSE MIR • PLATINE A');
  assert.equal(list[0].accent, 'gold');
  assert.equal(list[0].progress, null, 'progression absente -> indéterminée');
  assert.equal(list[0].startedAt, T0);
});

test('ALC-301 : startTask relancé sur le même id remplace sans doublon', () => {
  let list = startTask([], { id: 'chef-ia', label: 'CHEF IA', accent: 'gold' }, T0);
  list = startTask(list, { id: 'chef-ia', label: 'CHEF IA • DEEPSEEK V4.1' }, T0 + 5_000);
  assert.equal(list.length, 1, 'toujours une seule entrée');
  assert.equal(list[0].label, 'CHEF IA • DEEPSEEK V4.1');
  assert.equal(list[0].startedAt, T0 + 5_000, 'horodatage rafraîchi');
});

test('ALC-301 : updateTask met à jour libellé et progression, ignore un id inconnu', () => {
  let list = startTask([], { id: 'stems-A', label: 'EXTRACTION STEMS', progress: 0, accent: 'deckA' }, T0);
  list = updateTask(list, 'stems-A', { label: 'Extraction Stems • Platine A', progress: 42 });
  assert.equal(list[0].label, 'EXTRACTION STEMS • PLATINE A');
  assert.equal(list[0].progress, 42);
  assert.equal(list[0].accent, 'deckA', 'accent conservé');

  const unchanged = updateTask(list, 'inconnu', { progress: 90 });
  assert.deepEqual(unchanged, list, 'id inconnu -> liste strictement inchangée');
});

test('ALC-301 : endTask retire la tâche et ramène proprement à l état vide', () => {
  let list = startTask([], { id: 'stems-A', label: 'A' }, T0);
  list = startTask(list, { id: 'stems-B', label: 'B' }, T0 + 1);
  list = endTask(list, 'stems-A');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'stems-B');
  list = endTask(list, 'stems-B');
  assert.equal(list.length, 0);
  assert.equal(primaryTask(list), null, 'plus de tâche principale');
  assert.equal(parallelExtraCount(list), 0);
  assert.equal(endTask(list, 'fantôme').length, 0, 'id inconnu -> aucun effet');
});

test('ALC-301 : clampProgress borne 0..100 et rejette les valeurs non finies', () => {
  assert.equal(clampProgress(-30), 0);
  assert.equal(clampProgress(0), 0);
  assert.equal(clampProgress(42.6), 43, 'arrondi');
  assert.equal(clampProgress(100), 100);
  assert.equal(clampProgress(1_000), 100);
  assert.equal(clampProgress(Number.NaN), null);
  assert.equal(clampProgress(Number.POSITIVE_INFINITY), null);
  assert.equal(clampProgress(null), null);
  assert.equal(clampProgress(undefined), null);
  assert.equal(clampProgress('42'), null, 'chaîne refusée : la valeur doit être un nombre');
});

test('ALC-301 : bornage appliqué à la source par startTask et updateTask', () => {
  let list = startTask([], { id: 'import', label: 'IMPORT', progress: 280 }, T0);
  assert.equal(list[0].progress, 100);
  list = updateTask(list, 'import', { progress: -5 });
  assert.equal(list[0].progress, 0);
  list = updateTask(list, 'import', { progress: Number.NaN });
  assert.equal(list[0].progress, null, 'NaN -> retour à l indéterminé');
});

test('ALC-301 : deux tâches coexistent et primaryTask privilégie la plus récente DÉTERMINÉE', () => {
  let list = startTask([], { id: 'mir-A', label: 'ANALYSE MIR • A', progress: null, accent: 'deckA' }, T0);
  assert.equal(primaryTask(list)?.id, 'mir-A', 'seule tâche -> principale');

  list = startTask(list, { id: 'stems-B', label: 'STEMS • B', progress: 37, accent: 'deckB' }, T0 + 1_000);
  assert.equal(list.length, 2, 'coexistence de 2 tâches');
  assert.equal(parallelExtraCount(list), 1, 'pastille +1');
  assert.equal(primaryTask(list)?.id, 'stems-B', 'la plus récente déterminée passe devant');
  assert.equal(activeTasks(list)[0].id, 'stems-B', 'ordre : plus récente d abord');

  // Une tâche indéterminée plus récente ne doit pas détrôner une progression réelle.
  list = startTask(list, { id: 'oracle', label: 'ORACLE IA', progress: null }, T0 + 2_000);
  assert.equal(primaryTask(list)?.id, 'stems-B', 'priorité au pourcentage réel');
  assert.equal(parallelExtraCount(list), 2);

  // Elle reprend la main dès que la tâche déterminée se termine.
  list = endTask(list, 'stems-B');
  assert.equal(primaryTask(list)?.id, 'oracle');
});

test('ALC-301 : activeTasks départage deux démarrages du même horodatage (plus récent d abord)', () => {
  let list = startTask([], { id: 'stems-A', label: 'A' }, T0);
  list = startTask(list, { id: 'stems-B', label: 'B' }, T0);
  assert.equal(activeTasks(list)[0].id, 'stems-B', 'dernier ajouté en tête');
});

test('ALC-301 : formatElapsed / formatPercent / tasksTitle', () => {
  assert.equal(formatElapsed(T0, T0), '00:00');
  assert.equal(formatElapsed(T0, T0 + 7_000), '00:07');
  assert.equal(formatElapsed(T0, T0 + 62_000), '01:02');
  assert.equal(formatElapsed(T0, T0 - 5_000), '00:00', 'jamais négatif');
  assert.equal(formatElapsed(T0, Number.NaN), '00:00');

  assert.equal(formatPercent(42), '42%');
  assert.equal(formatPercent(null), null);
  assert.equal(formatPercent(140), '100%');

  const list = startTask([], { id: 'chef-ia', label: 'CHEF IA', progress: null }, T0);
  assert.equal(tasksTitle(list), 'TÂCHES EN COURS : CHEF IA · en cours');
  assert.equal(tasksTitle([]), 'Aucune tâche en cours');
});

test('ALC-304 : chaque mutation renvoie un NOUVEAU tableau (aucune perte de réactivité Svelte 5)', () => {
  // En Svelte 5, un tableau réassigné déclenche la réactivité ; une mutation en place (`push`,
  // affectation d'un élément) ne la déclenche pas de façon fiable. On vérifie donc que les
  // mutateurs ne touchent JAMAIS la liste d'origine et renvoient toujours une nouvelle référence.
  const base = startTask([], { id: 'mir-A', label: 'Analyse MIR' }, T0);
  const started = startTask(base, { id: 'stems-B', label: 'Stems B' }, T0 + 1);
  const updated = updateTask(base, 'mir-A', { progress: 50 });
  const ended = endTask(base, 'mir-A');

  assert.notEqual(started, base, 'startTask réassigne un nouveau tableau');
  assert.notEqual(updated, base, 'updateTask réassigne un nouveau tableau');
  assert.notEqual(ended, base, 'endTask réassigne un nouveau tableau');
  assert.notEqual(updateTask(base, 'inconnu', { progress: 10 }), base, 'même sans effet, aucune alias');

  assert.equal(base.length, 1, 'la liste d’origine est intacte');
  assert.equal(base[0].progress, null, 'l’entrée d’origine n’a pas été modifiée en place');
  assert.deepEqual(activeTasks(base).map((t) => t.id), ['mir-A'], 'activeTasks ne mute pas la liste');
});

// ── ALC-303 : pont « miroir » depuis un état réactif (Analyse MIR, Extraction Stems) ────────────
// C'est la seule fonction que le Fil de Laiton appelle depuis un `$effect` : elle doit démarrer
// UNE fois, suivre la progression réelle sans remettre le compteur à zéro, puis retirer la tâche.

test('ALC-301 : mirrorTask démarre une fois, suit la progression, puis retire', () => {
  const mirrored = new Set<string>();
  let list = mirrorTask(mirrored, [], 'stems-A', true, {
    label: 'Extraction Stems • Platine A', accent: 'deckA', progress: 4,
  }, T0);
  assert.equal(list.length, 1);
  assert.equal(list[0].progress, 4);
  assert.equal(list[0].accent, 'deckA');
  assert.equal(list[0].startedAt, T0);
  assert.ok(mirrored.has('stems-A'), 'identifiant marqué comme miroré');

  list = mirrorTask(mirrored, list, 'stems-A', true, {
    label: 'Extraction Stems • Platine A', accent: 'deckA', progress: 71,
  }, T0 + 9_000);
  assert.equal(list.length, 1, 'aucun doublon');
  assert.equal(list[0].progress, 71, 'progression réelle suivie');
  assert.equal(list[0].startedAt, T0, 'horodatage conservé — compteur continu');

  list = mirrorTask(mirrored, list, 'stems-A', false, { label: 'peu importe' }, T0 + 10_000);
  assert.equal(list.length, 0, 'condition retombée -> tâche retirée');
  assert.equal(mirrored.has('stems-A'), false, 'marque remise à zéro');

  list = mirrorTask(mirrored, list, 'stems-A', true, {
    label: 'Extraction Stems • Platine A', progress: 0,
  }, T0 + 20_000);
  assert.equal(list[0].startedAt, T0 + 20_000, 'un vrai redémarrage repart d un horodatage neuf');
});

test('ALC-301 : mirrorTask inactif sans marque ne touche pas la liste (Analyse MIR au repos)', () => {
  const mirrored = new Set<string>();
  const base = startTask([], { id: 'chef-ia', label: 'CHEF IA' }, T0);
  const unchanged = mirrorTask(mirrored, base, 'mir-A', false, { label: 'Analyse MIR • Platine A' }, T0 + 1);
  assert.deepEqual(unchanged, base, 'liste strictement inchangée');
  assert.equal(mirrored.size, 0, 'aucune marque créée pour une tâche au repos');
  assert.equal(primaryTask(unchanged)?.id, 'chef-ia', 'la tâche en cours n a pas bougé');
});
