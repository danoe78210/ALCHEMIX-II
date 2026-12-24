// ALC-420 — Cohérence des durées annoncées dans les libellés de partition côté affichage : la loi pure
// qui détecte une annonce contredisant l'écart réel, sans jamais réécrire un libellé saisi (la remise
// d'aplomb appartient au moteur Rust, à la génération).
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementLabelDurations.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  arrangementBlockSpans,
  arrangementBlocksFromTimeline,
  arrangementLabelMismatches,
  labelAnnouncedBars,
  labelDurationMismatch,
  parseAndValidateArrangementScore,
  type ArrangementEditorBlock,
} from '$lib/audio/stemMix';

const IB = (bar: number, label: string): ArrangementEditorBlock => ({
  bar,
  label,
  deckA: ['drums', 'bass', 'other'],
  deckB: [],
  filterA: 'none',
  filterB: 'none',
});

test('ALC-420 — la durée annoncée se lit dans le libellé, quelle que soit l’unité', () => {
  assert.equal(labelAnnouncedBars('Intro & Build (8 mes)'), 8);
  assert.equal(labelAnnouncedBars('Couplet (16 mesures)'), 16);
  assert.equal(labelAnnouncedBars('Climax (M41–M56)'), null, 'une plage n’est pas une durée');
  assert.equal(labelAnnouncedBars('Outro'), null);
  assert.equal(labelAnnouncedBars(''), null);
  assert.equal(labelAnnouncedBars(undefined), null);
  assert.equal(labelAnnouncedBars('Sas (0 mes)'), null, 'aucune durée annulée ou nulle n’est prise pour une durée');
});

test('ALC-420 — un libellé qui annonce une durée fausse est détecté, un libellé sans durée jamais', () => {
  assert.equal(labelDurationMismatch('Couplet (8 mes)', 8), false);
  assert.equal(labelDurationMismatch('Couplet (32 mes)', 16), true);
  assert.equal(labelDurationMismatch('Couplet (32 mesures)', 16), true);
  assert.equal(labelDurationMismatch('Outro', 8), false, 'sans annonce, aucun défaut');
  assert.equal(labelDurationMismatch('Climax (M41–M56)', 16), false, 'une plage n’est pas une durée');
});

test('ALC-420 — le rapport de cohérence suit les écarts réels de la timeline', () => {
  // 8 mesures, puis 24 mesures (32 annoncées), puis l'outro (fin ouverte : jamais jugée).
  const blocks = [IB(1, 'Intro (8 mes)'), IB(9, 'Couplet & Refrain (32 mes)'), IB(33, 'Outro (8 mes)')];
  const spans = arrangementBlockSpans(blocks);
  assert.deepEqual(
    spans.map((s) => s.bars),
    [8, 24, 8],
    'les durées réelles viennent de l’écart entre mesures'
  );
  const mismatches = arrangementLabelMismatches(blocks);
  assert.equal(mismatches.length, 1, `un seul libellé fautif : ${JSON.stringify(mismatches)}`);
  assert.equal(mismatches[0]?.bar, 9);
  assert.equal(mismatches[0]?.announced, 32);
  assert.equal(mismatches[0]?.real, 24);

  // Un libellé corrigé sur l'écart réel ne remonte plus aucun défaut.
  const fixed = [IB(1, 'Intro (8 mes)'), IB(9, 'Couplet & Refrain (24 mes)'), IB(33, 'Outro (8 mes)')];
  assert.deepEqual(arrangementLabelMismatches(fixed), []);
});

test('ALC-420 — une partition reçue se contrôle sans être modifiée par l’affichage', () => {
  const score = parseAndValidateArrangementScore(
    JSON.stringify({
      version: '1.0',
      title: 'Mashup 8A × 11B — Depeche Mode × The Stranglers',
      timeline: [
        { bar: 1, deckA: ['drums', 'bass', 'other'], deckB: [], label: 'Intro & Build (8 mes)' },
        { bar: 9, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], label: 'Refrain (M9–M32)' },
        { bar: 33, deckA: ['drums', 'bass', 'other'], deckB: [], label: 'Outro' },
      ],
    })
  );
  assert.equal(score.ok, true, score.ok ? '' : score.error);
  if (!score.ok) return;
  const blocks = arrangementBlocksFromTimeline(score.score.timeline);
  // Le libellé reçu est repris TEL QUEL (aucune réécriture côté affichage)…
  assert.deepEqual(
    blocks.map((b) => b.label),
    ['Intro & Build (8 mes)', 'Refrain (M9–M32)', 'Outro']
  );
  // …et cohérent avec l'écart réel : le contrôle ne remonte rien.
  assert.deepEqual(arrangementLabelMismatches(blocks), []);
  // Contre-épreuve : un libellé reçu qui annonce 32 mesures sur un bloc de 24 est signalé.
  const drift = parseAndValidateArrangementScore(
    JSON.stringify({
      version: '1.0',
      title: 't',
      timeline: [
        { bar: 1, deckA: ['drums'], deckB: [], label: 'Intro (32 mes)' },
        { bar: 25, deckA: ['drums'], deckB: [], label: 'Outro' },
      ],
    })
  );
  assert.equal(drift.ok, true);
  if (!drift.ok) return;
  const driftBlocks = arrangementBlocksFromTimeline(drift.score.timeline);
  assert.equal(arrangementLabelMismatches(driftBlocks).length, 1);
});
