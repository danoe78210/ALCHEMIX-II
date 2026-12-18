// ALC-340 : import JSON de partition rétabli au niveau du pupitre Mashup, pilotage complet des quatre
// stems sur A et B (voix A / voix B distinctes par mesure), et suppression du message de pont sur la
// Roue de Camelot.
// Lancement : node --import ./tests/loader.mjs --test tests/partitionStemControl.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseAndValidateArrangementScore,
  resolveArrangementStateAtBar,
  arrangementStemMutes,
  sequenceTeardownReset,
} from '$lib/audio/stemMix';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Partition minimale mais complète : duo vocal alterné + instruments sur les deux platines. */
const SCORE = {
  version: '1.0',
  title: 'Duo vocal A/B',
  timeline: [
    { bar: 1, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], label: 'Inst A · Voix B' },
    { bar: 17, deckA: ['vocals'], deckB: ['drums', 'bass', 'other'], label: 'Voix A · Inst B' },
    { bar: 33, deckA: ['drums', 'bass', 'other', 'vocals'], deckB: ['vocals'], label: 'Duo' },
    { bar: 49, deckA: [], deckB: [], label: 'Silence' },
  ],
};

test('import JSON : les quatre stems sont acceptés tels quels sur A ET sur B', () => {
  const r = parseAndValidateArrangementScore(JSON.stringify(SCORE));
  assert.equal(r.ok, true, r.ok ? '' : `parse refusé : ${r.error}`);
  if (!r.ok) return;
  const bars = r.score.timeline.map((c) => c.bar);
  assert.deepEqual(bars, [1, 17, 33, 49], 'timeline triée et conservée');
  // `vocals` n'est jamais retiré d'office : il est présent sur les DEUX platines au repère 33.
  assert.deepEqual(r.score.timeline[2].deckA, ['drums', 'bass', 'other', 'vocals']);
  assert.deepEqual(r.score.timeline[2].deckB, ['vocals']);
  // Et la voix seule est une partition valide (voix A seule / voix B seule).
  const solo = parseAndValidateArrangementScore(
    JSON.stringify({ version: '1.0', timeline: [{ bar: 1, deckA: ['vocals'], deckB: ['vocals'] }] })
  );
  assert.equal(solo.ok, true, 'voix seule acceptée sur les deux platines');
});

test('voix A et voix B sont activées distinctement selon les mesures de la timeline', () => {
  const r = parseAndValidateArrangementScore(JSON.stringify(SCORE));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const at = (bar: number) => {
    const st = resolveArrangementStateAtBar(r.score, bar);
    return { a: arrangementStemMutes(st.stemsA), b: arrangementStemMutes(st.stemsB) };
  };
  // Mesures 1..16 : instruments sur A, voix seule sur B.
  assert.deepEqual(at(1).a, { vocals: true, drums: false, bass: false, other: false });
  assert.deepEqual(at(16).b, { vocals: false, drums: true, bass: true, other: true });
  // Mesures 17..32 : bascule — voix seule sur A, instruments seuls sur B (voix B coupée).
  assert.deepEqual(at(17).a, { vocals: false, drums: true, bass: true, other: true });
  assert.deepEqual(at(17).b, { vocals: true, drums: false, bass: false, other: false });
  assert.deepEqual(at(32).a, at(17).a, 'l’état du repère se prolonge jusqu’au suivant');
  assert.deepEqual(at(32).b, at(17).b);
  // Chaque platine porte une voix distincte : jamais les deux mêmes stems aux deux repères.
  assert.notDeepEqual(at(1).b, at(17).b, 'la voix change de platine entre les deux occurrences');
  // Mesures 33..48 : les deux voix chantent (aucune voix coupée d'office).
  const duo = at(33);
  assert.equal(duo.a.vocals, false, 'voix A audible');
  assert.equal(duo.b.vocals, false, 'voix B audible');
  // Mesure 49 : tout est coupé (fin de partition).
  assert.deepEqual(at(49).a, { vocals: true, drums: true, bass: true, other: true });
  assert.deepEqual(at(60).a, at(49).a, 'l’état du dernier repère se prolonge');
});

test('loi des mutes : les quatre stems à égalité, aucune voix privilégiée', () => {
  assert.deepEqual(arrangementStemMutes(['vocals']), { vocals: false, drums: true, bass: true, other: true });
  assert.deepEqual(arrangementStemMutes(['vocals', 'drums', 'bass', 'other']), {
    vocals: false,
    drums: false,
    bass: false,
    other: false,
  });
  assert.deepEqual(arrangementStemMutes([]), { vocals: true, drums: true, bass: true, other: true });
  assert.deepEqual(arrangementStemMutes(['other']), { vocals: true, drums: true, bass: true, other: false });
  // Un stem inconnu ne fait rien basculer (tolérance de lecture).
  assert.deepEqual(arrangementStemMutes(['vocals', 'kazoo']), arrangementStemMutes(['vocals']));
});

test('aucune régression sur la remise à zéro de fin de séquence', () => {
  const reset = sequenceTeardownReset({ reverbWet: 0.3 });
  assert.equal(reset.djStemOverride.A.vocals, undefined, 'override voix A oublié');
  assert.equal(reset.djStemOverride.B.vocals, undefined, 'override voix B oublié');
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} }, 'modificateurs de gains vidés');
  assert.equal(reset.callResponseEnabled, false);
  assert.equal(reset.vocalEchoActive, false);
  assert.equal(reset.vocalEchoPlan, null);
  assert.equal(reset.sequenceVocalDoublePlan, null);
  assert.equal(reset.sequenceVocalDoubleSpeaker, null);
  assert.equal(reset.reverbWet, 0.3, 'réverbération rendue au nominal demandé');
  assert.equal(reset.contextualDuckActive, false);
  assert.deepEqual(reset.contextualDuckWindows, []);
  assert.equal(reset.playing, false);
  assert.equal(reset.starting, false);
});

test('plus de message de pont sur la Roue de Camelot', () => {
  const harmony = read('../src/lib/audio/harmony.ts');
  const center = read('../src/lib/components/MixerCenter.svelte');
  assert.equal(harmony.includes('UTILISER UN PONT'), false, 'le verdict ne renvoie plus vers un pont');
  assert.ok(harmony.includes("'ÉCART HARMONIQUE IMPORTANT'"), 'le constat d’écart subsiste');
  assert.equal(center.includes('VOIR LES PONTS'), false, 'plus de bouton de pont dans le bandeau');
  assert.equal(center.includes('Pont harmonique'), false, 'plus de libellé de pont sur la roue');
  assert.ok(center.includes('Arc de modulation harmonique de la platine A vers la platine B'), 'l’arc de modulation reste décrit');
});

test('import JSON : zone de collage dans le panneau Mashup, retour d’erreur au bon endroit', () => {
  const bg = read('../src/lib/components/BeatgridView.svelte');
  // ALC-351 : import/collage + édition de partition ont migré du Beatgrid vers 03 • ORGUE.
  const organ = read('../src/lib/components/BarrelOrganView.svelte');
  const drawer = bg.slice(bg.indexOf('id="vz-advanced-panel"'), bg.indexOf('id="vz-panel-cues"'));
  assert.equal(/Coller Partition/.test(drawer), false, 'le collage n’est plus enfoui dans le tiroir');
  assert.ok(organ.includes('COLLER PARTITION</span>'), 'un bouton COLLER PARTITION visible dans la barre (ALC-365)');
  assert.ok(organ.includes('data-testid="partition-paste-zone"'), 'zone de collage dans le panneau');
  assert.ok(organ.includes('data-testid="partition-paste-error"'), 'erreur affichée dans la zone (role=alert)');
  assert.ok(organ.includes('role="alert"'), 'retour accessible en cas d’erreur');
  assert.ok(organ.includes('accept=".json,application/json"'), 'chargement d’un fichier .json possible');
  assert.ok(organ.includes('onchange={onPartitionFile}'), 'le fichier est lu localement (FileReader)');
  assert.ok(bg.includes('switchToFullDeckAVocalsCutB'), 'le bouton direct reste sur la même ligne');
});
