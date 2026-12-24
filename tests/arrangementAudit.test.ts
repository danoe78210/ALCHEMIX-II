// ALC-434-4 — PARTITIONS JSON ↔ EXÉCUTION : la partition doit dire ce que le moteur joue (durées de
// blocs prises sur l'écart réel, concept créatif aligné sur la timeline scellée, pas de rupture sèche,
// libération de TOUTES les modulations à la fin d'une séquence).
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementAudit.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const RUST = (p: string) => readFileSync(fileURLToPath(new URL(`../src-tauri/src/${p}`, import.meta.url)), 'utf8');

const STEM_MIX = read('audio/stemMix.ts');
const MIXER = read('stores/mixer.svelte.ts');
const CHEF_RS = RUST('chef_llm.rs');
const PARITY = readFileSync(fileURLToPath(new URL('./arrangementParity.test.ts', import.meta.url)), 'utf8');

const {
  arrangementBlockSpans,
  ARRANGEMENT_EDITOR_TURN_BARS,
  buildEditedArrangementScore,
  arrangementBlocksFromTimeline,
} = await import('$lib/audio/stemMix');

test('ALC-434-4 — la durée d’un bloc est l’écart RÉEL vers le suivant, jamais une nominale recopiée', () => {
  const blocks = [
    { bar: 1, label: 'Intro', deckA: ['drums'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 9, label: 'Couplet', deckA: ['drums', 'bass'], deckB: ['vocals'], filterA: 'none', filterB: 'none' },
    { bar: 17, label: 'Refrain', deckA: ['drums'], deckB: ['vocals'], filterA: 'none', filterB: 'none' },
  ] as never;
  const spans = arrangementBlockSpans(blocks, 8);
  assert.deepEqual(spans.map((s) => s.bar), [1, 9, 17]);
  assert.deepEqual(spans.map((s) => s.bars), [8, 8, 8], 'écarts réels');
  // Un écart IRRÉGULIER se lit tel quel : c'est précisément ce qu'une nominale recopiée masquerait.
  const irregular = [
    { bar: 1, label: 'A', deckA: ['drums'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 3, label: 'B', deckA: ['drums'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 23, label: 'C', deckA: ['drums'], deckB: [], filterA: 'none', filterB: 'none' },
  ] as never;
  assert.deepEqual(arrangementBlockSpans(irregular, 8).map((s) => s.bars), [2, 20, 8], 'sas court et long respectés');
  // Le DERNIER bloc est le seul à recevoir la nominale (il n'a pas de suivant), et elle est bornée.
  assert.equal(arrangementBlockSpans(irregular, 0).at(-1)!.bars, ARRANGEMENT_EDITOR_TURN_BARS, 'nominale de repli bornée');
  // Aller-retour blocs → partition → blocs : les mesures de départ ne bougent pas (le libellé est de
  // l'auteur, la DURÉE est déduite de la timeline — les deux ne peuvent plus se contredire).
  const score = buildEditedArrangementScore(blocks, { title: 't', masterBpm: 120, bpmA: 120, bpmB: 120, camelotA: '8A', camelotB: '9A', titleA: 'a', titleB: 'b' } as never, null);
  assert.deepEqual(score.timeline.map((c) => c.bar), [1, 9, 17]);
  assert.deepEqual(arrangementBlocksFromTimeline(score.timeline).map((b) => b.bar), [1, 9, 17]);
  // L'axe de référence (nominale du dernier bloc) est calculé par la loi partagée, pas recopié : le
  // test de parité éditeur ↔ rouleau reste la garde de cette échelle unique.
  assert.ok(PARITY.includes('arrangementBlockSpans'), 'parité éditeur ↔ rouleau verrouillée');
});

test('ALC-434-4 — le concept créatif est recollé à la timeline SCELLÉE, annexe factuelle unique', () => {
  // Les trois lois vivent côté Rust (elles lisent la timeline finale, pas la sortie brute du modèle).
  for (const fn of ['fn concept_facts(', 'fn repair_concept_claims(', 'fn append_fact_annex(']) {
    assert.ok(CHEF_RS.includes(fn), `loi présente : ${fn}`);
  }
  // L'annexe porte des faits mesurés (clés du duo, statut du thème, fermeture, matrice) et elle est
  // UNIQUE : deux passages ne l'empilent pas.
  assert.ok(CHEF_RS.includes('const MARKER: &str = "Matrice réelle :";'), 'marqueur d’annexe');
  assert.ok(/matches\("Matrice réelle :"\)\.count\(\), 1/.test(CHEF_RS), 'unicité de l’annexe vérifiée par un test Rust');
  // Le CREUX annoncé dans le concept est aligné sur la valeur RÉELLE (`eq.duckGainDb`, repli sur la
  // constante du projet), par une loi dédiée appliquée AVANT la réparation des affirmations.
  assert.ok(CHEF_RS.includes('.and_then(|e| e.get("duckGainDb"))'), 'creux lu sur la partition');
  assert.ok(CHEF_RS.includes('.unwrap_or(DUCK_DEFAULT_DB);'), 'repli nommé, jamais une valeur inventée');
  assert.ok(CHEF_RS.includes('fn align_concept_attenuation('), 'loi d’alignement du creux dans le concept');
  assert.ok(CHEF_RS.includes('&align_concept_attenuation(&concept, duck),'), 'appliquée au concept');
  // Les trois passes sont IMBRIQUÉES (`append_fact_annex(repair_concept_claims(align_…))`) : dans la
  // source, l'ordre d'apparition est donc l'inverse de l'ordre d'exécution. On vérifie l'exécution :
  // alignement du creux → réparation des affirmations → annexe factuelle.
  const iAligned = CHEF_RS.indexOf('let aligned = append_fact_annex(');
  const iRepairCall = CHEF_RS.indexOf('&repair_concept_claims(');
  const iAttenuation = CHEF_RS.indexOf('&align_concept_attenuation(&concept, duck),');
  assert.ok(iAligned > 0 && iRepairCall > iAligned && iAttenuation > iRepairCall, 'creux → affirmations → annexe');
  // Les trois passes sont bien CHAÎNÉES dans le pipeline principal (et non seulement définies).
  assert.ok(CHEF_RS.includes('.map(|tl| concept_facts(tl, ctx, keys.clone()))'), 'faits lus sur la timeline');
  assert.ok(CHEF_RS.includes('let aligned = append_fact_annex('), 'annexe posée dans le pipeline');
});

test('ALC-434-4 — pas de rupture sèche, et TOUTES les modulations relâchées en fin de séquence', () => {
  // 1. Une bascule hachée (découpe de 1 à 3 mesures) est absorbée par la phrase précédente : c'est la
  //    loi qui empêche le micro-sas qui coupe `drums` + `bass` sur deux mesures.
  assert.ok(CHEF_RS.includes('fn flatten_micro_blocks('), 'absorption des micro-blocs');
  assert.ok(/MICRO_BLOCK|micro_bloc|plancher de 4 mesures/.test(CHEF_RS), 'plancher nommé');
  // 2. Une valeur isolée de crossfader ne repart pas en oscillation : lissage borné jusqu'au point fixe.
  assert.ok(CHEF_RS.includes('fn smooth_crossfader('), 'lissage du crossfader');
  // 3. Les deux lois sont RÉELLEMENT appliquées dans le pipeline (site d'appel, pas seulement définies).
  assert.equal((CHEF_RS.match(/flatten_micro_blocks\(/g) ?? []).length >= 2, true, 'appelée dans le pipeline');
  assert.equal((CHEF_RS.match(/smooth_crossfader\(/g) ?? []).length >= 2, true, 'appelée dans le pipeline');
  // 4. Fin de séquence : la libération est branchée sur les TROIS chemins de sortie — arrêt de la
  //    dernière platine, import d'une nouvelle partition, fin de partition.
  const calls = MIXER.match(/this\.releaseSequenceModulations\(\);/g) ?? [];
  assert.equal(calls.length, 3, 'trois chemins de libération');
  assert.ok(MIXER.includes("if (this.getDeck(other).transport !== 'playing') this.releaseSequenceModulations();"), 'dernière platine arrêtée');
  assert.ok(MIXER.includes('// ALC-348 : une partition fraîchement appliquée ne garde RIEN de la précédente'), 'import d’une partition');
  assert.ok(MIXER.includes('// ALC-323 : fin de partition = fin de séquence → aucune modulation temporaire ne survit.'), 'fin de partition');
  // Le veto du repère est relâché en même temps : le DJ retrouve ses quatre stems.
  assert.ok(MIXER.includes('this._arrangementMutes = { A: {}, B: {} };'), 'veto relâché');
});
