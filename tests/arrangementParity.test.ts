// ALC-421 §3 — Parité stricte JSON ↔ éditeur ↔ rouleau : une seule source de vérité
// (`activeArrangementScore`), une seule échelle de mesures (1..axe) et un aller-retour sans perte.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementParity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  arrangementBlockSpans,
  arrangementBlocksFromTimeline,
  arrangementPreviewSummary,
  arrangementTimelineFromBlocks,
  isOrphanCueFilter,
  parseAndValidateArrangementScore,
  resolveArrangementStateAtBar,
  serializeArrangementScore,
} from '$lib/audio/stemMix';
import { axisBarsForScore, nominalChapterBars, scoreExtentBars } from '$lib/utils/rollDisplay';

const SCORE_JSON = JSON.stringify({
  version: '1.0',
  title: 'Mashup 8A × 11B — Depeche Mode × The Stranglers',
  archetype: 'Ancrage Club',
  masterBpm: 90.6,
  crossfader: 0.5,
  eq: { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -4.5, duckQ: 1.0, hpfHz: { A: 115, B: 115 } },
  deckA: { role: 'instrumental', startBar: 1 },
  deckB: { role: 'vocal', startBar: 1, entryBar: 9, sourceStartBar: 23 },
  timeline: [
    { bar: 1, deckA: ['drums', 'bass', 'other'], deckB: [], crossfader: 0.9, label: 'Intro & Build (8 mes)' },
    {
      bar: 9,
      deckA: ['drums', 'bass', 'other'],
      deckB: ['vocals'],
      crossfader: 0.6,
      label: 'Refrain B (8 mes)',
      filterB: { type: 'hpf', freqHz: 115, rampBeats: 2 },
    },
    { bar: 17, deckA: ['drums', 'bass'], deckB: [], crossfader: 0.5, label: 'Sas neutre anti-clash (9 mes)', filterB: { type: 'hpf', freqHz: 280, rampBeats: 2 } },
    { bar: 26, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], crossfader: 0.7, label: 'Climax (M26–M35)' },
    { bar: 36, deckA: ['drums', 'bass', 'other'], deckB: [], crossfader: 0.8, label: 'Outro', filterA: { type: 'lpf', freqHz: 1400, rampBeats: 16 } },
  ],
});

const loaded = () => {
  const r = parseAndValidateArrangementScore(SCORE_JSON);
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  if (!r.ok) throw new Error('partition de test invalide');
  return r.score;
};

test('ALC-421 — JSON reçu et blocs de l’éditeur décrivent la même partition, mesure par mesure', () => {
  const score = loaded();
  const blocks = arrangementBlocksFromTimeline(score.timeline);
  const back = arrangementTimelineFromBlocks(blocks);
  // L'aller-retour éditeur ↔ JSON ne perd ni mesure, ni stems, ni filtre, ni libellé.
  assert.deepEqual(back.map((c) => c.bar), score.timeline.map((c) => c.bar));
  assert.deepEqual(back.map((c) => c.deckA), score.timeline.map((c) => c.deckA));
  assert.deepEqual(back.map((c) => c.deckB), score.timeline.map((c) => c.deckB));
  assert.deepEqual(back.map((c) => c.label), score.timeline.map((c) => c.label));
  // Filtre EFFECTIF : `undefined` et `{type:'none'}` sont la même chose (bypass neutre) — l'éditeur
  // matérialise toujours l'objet, la partition reçue peut l'omettre.
  const eff = (f?: { type: string; freqHz: number; rampBeats?: number }) =>
    f && f.type !== 'none' ? [f.type, f.freqHz, f.rampBeats ?? 4] : ['none', 1000, 4];
  assert.deepEqual(
    back.map((c) => eff(c.filterA)),
    score.timeline.map((c) => eff(c.filterA)),
    'filtres A identiques (bypass neutre compris)'
  );
  back.forEach((c, i) => {
    const src = score.timeline[i];
    assert.ok(src);
    if (c.deckB.length > 0) {
      assert.deepEqual(eff(c.filterB), eff(src.filterB), `filtre B de M${c.bar} conservé`);
    }
  });

  // En-tête (creux, calage de la source) intact après le passage par les blocs.
  const edited = { ...score, timeline: back };
  assert.equal(edited.eq?.duckGainDb, -4.5);
  assert.equal(edited.deckB?.sourceStartBar, 23);
  assert.equal(edited.deckB?.entryBar, 9);
});

test('ALC-421 — le rouleau lit la partition par la même loi que le JSON, à chaque mesure', () => {
  const score = loaded();
  const back = arrangementTimelineFromBlocks(arrangementBlocksFromTimeline(score.timeline));
  const after = { ...score, timeline: back };
  const axis = scoreExtentBars(score.timeline, Number.POSITIVE_INFINITY);
  assert.ok(axis >= 36, `axe couvrant la partition : ${axis}`);

  for (let bar = 1; bar <= axis; bar++) {
    const a = resolveArrangementStateAtBar(score, bar);
    const b = resolveArrangementStateAtBar(after, bar);
    assert.deepEqual(a.stemsA, b.stemsA, `stems A identiques à M${bar}`);
    assert.deepEqual(a.stemsB, b.stemsB, `stems B identiques à M${bar}`);
    assert.equal(a.cue?.bar ?? null, b.cue?.bar ?? null, `repère actif identique à M${bar}`);
    // La tête de lecture du rouleau et le compteur de l'éditeur lisent la MÊME mesure de repère.
    const expected = [...score.timeline].reverse().find((c) => c.bar <= bar) ?? null;
    assert.equal(a.cue?.bar ?? null, expected?.bar ?? null, `repère du JSON à M${bar}`);
    assert.deepEqual(a.stemsB, expected?.deckB ?? [], `vocal de M${bar} conforme au JSON`);
  }
  // Hors partition : aucune mesure n'est inventée.
  assert.equal(resolveArrangementStateAtBar(score, axis + 40).cue?.bar, score.timeline.at(-1)?.bar);
});

test('ALC-421 — l’axe est le MÊME des deux côtés : 1..axe, sans rembourrage parasite', () => {
  const score = loaded();
  const blocks = arrangementBlocksFromTimeline(score.timeline);
  // L'éditeur calcule sa nominale de dernier bloc avec LA loi du Rouleau (deux passes pures)…
  const sharedNominal = nominalChapterBars(
    arrangementBlockSpans(blocks)
      .filter((sp) => !sp.last)
      .map((sp) => sp.bars)
  );
  const summary = arrangementPreviewSummary(blocks, score.masterBpm ?? 120, sharedNominal);
  // …donc l'échelle affichée par l'éditeur EST celle du rouleau.
  const editorAxis = summary.totalBars;
  // …et échelle du rouleau (même loi : étendue de la timeline, dernier bloc de durée nominale).
  const rollAxis = axisBarsForScore({
    lastChapterEnd: scoreExtentBars(score.timeline, Number.POSITIVE_INFINITY),
    barsA: 104,
    barsB: 104,
    totalBars: 104,
    hasScore: true,
  });
  assert.equal(editorAxis, rollAxis, `éditeur ${editorAxis} mesures / rouleau axe ${rollAxis}`);

  // Aucun bloc n'est affiché au-delà de l'axe, et l'axe ne dépasse jamais la portée du duo.
  assert.ok(
    blocks.every((b) => b.bar >= 1 && b.bar <= rollAxis),
    `toutes les mesures dans 1..${rollAxis}`
  );
  // Garde de câblage : la modale passe bien la nominale partagée des deux côtés (spans + résumé).
  const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/ArrangementEditorModal.svelte', import.meta.url)), 'utf8');
  assert.ok(MODAL.includes("import { nominalChapterBars } from '$lib/utils/rollDisplay'"), 'loi d’axe partagée importée');
  assert.ok(MODAL.includes('arrangementBlockSpans(blocks, sharedNominalBars)'), 'spans sur la nominale partagée');
  assert.ok(MODAL.includes('arrangementPreviewSummary(blocks, masterBpm, sharedNominalBars)'), 'résumé sur la nominale partagée');

  const clamped = axisBarsForScore({
    lastChapterEnd: scoreExtentBars(score.timeline, 30),
    barsA: 30,
    barsB: 30,
    totalBars: 30,
    hasScore: true,
  });
  assert.equal(clamped, 30, 'la portée de la platine borne l’axe (jamais au-delà du morceau)');
});

test('ALC-421 — le garde-fou de passe-haut orphelin est le même dans l’éditeur et sur le rouleau', () => {
  const score = loaded();
  const sas = score.timeline.find((c) => c.bar === 17);
  assert.ok(sas, 'repère de sas présent');
  assert.deepEqual(sas.deckB, [], 'sas sans aucune voix');
  assert.equal(sas.filterB?.type, 'hpf', 'la partition reçue garde le passe-haut du moteur');

  // La loi est partagée : un `hpf` sur une platine vide est orphelin (l'éditeur l'affiche neutre),
  // un `hpf` sur une platine qui porte du contenu reste un choix légitime (jamais censuré).
  assert.equal(isOrphanCueFilter('hpf', []), true);
  assert.equal(isOrphanCueFilter('hpf', ['other']), false);
  assert.equal(isOrphanCueFilter('lpf', []), false);
  assert.equal(isOrphanCueFilter('none', []), false);

  const blocks = arrangementBlocksFromTimeline(score.timeline);
  const sasBlock = blocks.find((b) => b.bar === 17);
  assert.equal(sasBlock?.filterB, 'none', 'l’éditeur affiche le passe-haut orphelin comme neutre');
  // La partition REÇUE n'est pas réécrite par cette garde : seuls stems et mesures comptent pour la parité.
  assert.deepEqual(
    arrangementTimelineFromBlocks(blocks).map((c) => [c.bar, c.deckA, c.deckB]),
    score.timeline.map((c) => [c.bar, c.deckA, c.deckB])
  );
  // Aller-retour complet : la partition sérialisée depuis l'éditeur reste valide.
  const round = parseAndValidateArrangementScore(
    serializeArrangementScore({ ...score, timeline: arrangementTimelineFromBlocks(blocks) })
  );
  assert.equal(round.ok, true, round.ok ? '' : round.error);
});
