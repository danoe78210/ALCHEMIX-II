// ALC-419 — Fidélité de la partition entre la sortie IPC Rust (`[chef_llm][ipc-out]`) et l'état
// frontend : aucune couche (réception IPC, normalisation, éditeur visuel, sérialisation) ne doit
// réécrire les valeurs scellées par Rust (`eq.duckGainDb`, `deckB.sourceStartBar`, filtre de fermeture).
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementScoreFidelity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  arrangementBlocksFromTimeline,
  arrangementTimelineFromBlocks,
  buildEditedArrangementScore,
  parseAndValidateArrangementScore,
  serializeArrangementScore,
} from '$lib/audio/stemMix';
import { resolveArrangementImport } from '$lib/utils/arrangementImport';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MODAL = read('../src/lib/components/ArrangementEditorModal.svelte');

/** Partition telle qu'elle sort réellement de l'IPC : creux scellé `-4.5`, source calée à M23
 *  (premier couplet réel à M9), outro fermée par `filterA` `lpf` 1400 Hz / rampe 16, et un passe-haut
 *  de nettoyage `filterB` 280 Hz sur un repère SANS voix. */
const IPC_JSON = JSON.stringify({
  version: '1.0',
  title: 'Mashup 8A × 11B — Depeche Mode × The Stranglers',
  source: 'openrouter',
  archetype: 'Ancrage Club',
  creativeConcept: 'Vocal-swap assumé — voix portée par la platine B',
  masterBpm: 90.6,
  crossfader: 0.5,
  gainA: -1.5,
  eq: {
    duckTarget: 'A.other',
    duckFreqHz: 2000,
    duckGainDb: -4.5,
    duckQ: 1.0,
    hpfHz: { A: 115, B: 115 },
  },
  deckA: { role: 'instrumental', startBar: 1 },
  deckB: { role: 'vocal', startBar: 1, entryBar: 9, sourceStartBar: 23 },
  timeline: [
    {
      bar: 1,
      deckA: ['drums', 'bass', 'other'],
      deckB: [],
      crossfader: 0.9,
      label: 'Intro',
      filterB: { type: 'hpf', freqHz: 280, rampBeats: 2 },
    },
    {
      bar: 9,
      deckA: ['drums', 'bass', 'other'],
      deckB: ['vocals'],
      crossfader: 0.6,
      label: 'Refrain B',
      gainB: -2,
    },
    {
      bar: 41,
      deckA: ['drums', 'bass', 'other'],
      deckB: [],
      crossfader: 0.8,
      label: 'Outro',
      filterA: { type: 'lpf', freqHz: 1400, rampBeats: 16 },
    },
  ],
});

const META = { titleA: 'Depeche Mode', titleB: 'The Stranglers', bpmA: 89.6, bpmB: 91.6 };

test('ALC-419 — la réception IPC conserve les valeurs scellées (creux, calage, filtre de fermeture)', () => {
  const verdict = resolveArrangementImport(IPC_JSON, null);
  assert.equal(verdict.ok, true, verdict.error ?? 'import refusé');
  const score = verdict.score;
  assert.ok(score, 'partition validée');
  // Creux d'égalisation scellé par Rust : -4.5 n'est jamais rebasculé à -3.0.
  assert.equal(score.eq?.duckGainDb, -4.5, 'duckGainDb conservé');
  assert.equal(score.eq?.duckFreqHz, 2000, 'fréquence de ducking conservée');
  // Calage de la platine vocale : 23 n'est jamais rebasculé à 1.
  assert.equal(score.deckB?.sourceStartBar, 23, 'sourceStartBar conservé');
  assert.equal(score.deckB?.entryBar, 9, 'entryBar conservé');
  // Fermeture : `lpf` 1400 Hz / rampe 16 n'est jamais ramenée à 3200 Hz / 4.
  const last = score.timeline.at(-1);
  assert.ok(last, 'dernier repère présent');
  assert.equal(last.filterA?.type, 'lpf');
  assert.equal(last.filterA?.freqHz, 1400);
  assert.equal(last.filterA?.rampBeats, 16);

  // La sérialisation puis la relecture (chemin « SAUVER » puis rechargement) ne perdent rien.
  const round = parseAndValidateArrangementScore(serializeArrangementScore(score));
  assert.equal(round.ok, true, round.ok ? '' : round.error);
  const re = round.score;
  assert.ok(re);
  assert.equal(re.eq?.duckGainDb, -4.5);
  assert.equal(re.deckB?.sourceStartBar, 23);
  assert.equal(re.eq?.hpfHz?.A, 115);
  assert.equal(re.timeline.at(-1)?.filterA?.freqHz, 1400);
  assert.equal(re.timeline.at(-1)?.filterA?.rampBeats, 16);
  assert.deepEqual(re.timeline.map((c) => c.bar), [1, 9, 41]);
});

test('ALC-419 — l’éditeur visuel ne réécrit que la timeline : en-tête, EQ et filtres restent intacts', () => {
  const parsed = parseAndValidateArrangementScore(IPC_JSON);
  assert.equal(parsed.ok, true);
  const base = parsed.score;
  assert.ok(base);

  // Ouvrir la partition dans l'éditeur : blocs dérivés de la timeline ACTIVE.
  const blocks = arrangementBlocksFromTimeline(base.timeline);
  // Le filtre de fermeture est conservé avec ses valeurs réelles (le bloc ne stocke plus un simple
  // état « none/hpf/lpf » qui faisait perdre la fréquence et la rampe).
  const outroBlock = blocks.find((b) => b.bar === 41);
  assert.equal(outroBlock?.filterA, 'lpf');
  assert.equal(outroBlock?.filterAFreqHz, 1400);
  assert.equal(outroBlock?.filterARampBeats, 16);

  // Appliquer sans rien changer : la partition reconstruite garde TOUT ce que les blocs n'expriment pas.
  const applied = buildEditedArrangementScore(
    blocks,
    { ...META, masterBpm: base.masterBpm, title: base.title },
    base
  );
  assert.equal(applied.eq?.duckGainDb, -4.5, 'le creux scellé survit à l’éditeur');
  assert.equal(applied.eq?.duckFreqHz, 2000);
  assert.equal(applied.eq?.hpfHz?.B, 115);
  assert.equal(applied.deckB?.sourceStartBar, 23, 'le calage de source survit à l’éditeur');
  assert.equal(applied.deckB?.entryBar, 9);
  assert.equal(applied.deckB?.role, 'vocal');
  assert.equal(applied.deckA?.role, 'instrumental');
  assert.equal(applied.masterBpm, base.masterBpm);
  assert.equal(applied.crossfader, base.crossfader);
  assert.equal(applied.gainA, base.gainA);
  assert.equal(applied.creativeConcept, base.creativeConcept);
  assert.equal(applied.title, base.title);
  assert.equal(applied.timeline.at(-1)?.filterA?.type, 'lpf');
  assert.equal(applied.timeline.at(-1)?.filterA?.freqHz, 1400);
  assert.equal(applied.timeline.at(-1)?.filterA?.rampBeats, 16);
  // Dosages et fondu par repère : conservés à mesure inchangée (l'éditeur ne les affiche pas).
  assert.equal(applied.timeline.find((c) => c.bar === 1)?.crossfader, 0.9);
  assert.equal(applied.timeline.find((c) => c.bar === 1)?.gainB, undefined);
  assert.equal(applied.timeline.find((c) => c.bar === 9)?.gainB, -2);

  // Le cycle complet JSON → blocs → JSON est accepté par le parseur (donc par « APPLIQUER AU BEATGRID »).
  assert.equal(parseAndValidateArrangementScore(serializeArrangementScore(applied)).ok, true);

  // Sans base, le constructeur reste celui des motifs (l'ancienne signature ne change pas de sens).
  const preset = buildEditedArrangementScore(blocks, { ...META, masterBpm: 100, title: 'Ma partition' });
  assert.equal(preset.eq?.duckGainDb, -3.0);
  assert.equal(preset.deckB?.sourceStartBar, 1);
});

test('ALC-419 — un passe-haut orphelin sur une platine vide est neutralisé (affichage et application)', () => {
  const blocks = [
    { bar: 1, label: 'Respiration', deckA: ['drums', 'bass'], deckB: [], filterA: 'none', filterB: 'hpf' },
    {
      bar: 17,
      label: 'Tissage',
      deckA: ['drums', 'bass', 'other'],
      deckB: ['other'],
      filterA: 'none',
      filterB: 'hpf',
      filterBFreqHz: 280,
      filterBRampBeats: 2,
    },
    { bar: 33, label: 'Chant B', deckA: ['drums', 'bass'], deckB: ['vocals'], filterA: 'none', filterB: 'none' },
  ] as Parameters<typeof arrangementTimelineFromBlocks>[0];
  const timeline = arrangementTimelineFromBlocks(blocks);
  const at = (bar: number) => timeline.find((c) => c.bar === bar);
  assert.equal(at(1)?.filterB?.type, 'none', 'platine vide : aucun passe-haut résiduel');
  assert.equal(at(1)?.filterA?.type, 'none');
  // Une platine qui porte du contenu (`other`) garde son passe-haut de nettoyage : la garde ne vise que
  // la platine vide, elle ne censure pas un choix de mixage.
  assert.equal(at(17)?.filterB?.type, 'hpf');
  assert.equal(at(17)?.filterB?.freqHz, 280);
  assert.equal(at(17)?.filterB?.rampBeats, 2);

  // Et la relecture d'une partition reçue portant ce résidu ne l'affiche pas comme un filtre actif.
  const parsed = parseAndValidateArrangementScore(IPC_JSON);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const fromScore = arrangementBlocksFromTimeline(parsed.score.timeline);
    assert.equal(fromScore.find((b) => b.bar === 1)?.filterB, 'none');
    assert.equal(fromScore.find((b) => b.bar === 1)?.filterBFreqHz, undefined);
  }
});

test('ALC-419 — la modale transmet la partition ACTIVE comme référence (garde anti-régression)', () => {
  // Chaque reconstruction depuis les blocs doit porter la base : sans elle, `buildEditedArrangementScore`
  // repart des défauts de l'éditeur et écrase l'en-tête scellé (régression d'origine).
  const calls = MODAL.split('buildEditedArrangementScore(').length - 1;
  assert.ok(calls >= 2, `appels du constructeur repérés : ${calls}`);
  assert.equal(
    MODAL.split('}, baseScore)').length - 1,
    calls,
    'chaque appel de `buildEditedArrangementScore` reçoit `baseScore`'
  );
  assert.ok(
    MODAL.includes('const existing = mixerStore.activeArrangementScore') &&
      MODAL.includes('baseScore = existing'),
    'la partition active est posée comme référence à l’ouverture'
  );
  assert.ok(
    MODAL.includes('baseScore = r.score'),
    'un JSON validé dans la modale devient la référence de la session'
  );
});
