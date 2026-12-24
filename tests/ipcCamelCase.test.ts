// ALC-272 : vérifie que `chefLlmIpc` et `libraryIpc` (src/lib/ipc/client.ts) envoient à Tauri v2
// des clés d'arguments en **camelCase** (`deckAMeta`, `trackAId`, `bpmA`, `destPath`, …) et aucune
// clé en `snake_case` — cause racine du bug « missing required key deckAMeta » au clic GÉNÉRER IA.
//
// `@tauri-apps/api/core` est remplacé par `tests/mocks/tauri-core.mjs` via `tests/loader.mjs`,
// ce qui permet d'espionner chaque appel `invoke(command, args)`.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getChefAiConfig,
  saveChefAiConfig,
  testOpenrouterConnection,
  generateChefArrangementScore,
  suggestCreativeMashups,
  libraryIpc,
  type VocalSpan,
} from '$lib/ipc/client';
// ALC-294 : parseur canonique des partitions d'arrangement (types + champs enrichis optionnels).
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';
import { __setInvoke, __getCalls, __reset } from './mocks/tauri-core.mjs';

beforeEach(() => __reset());

/** Vérifie le dernier appel enregistré : commande exacte + aucune clé top-level `snake_case`. */
function lastCall(): { command: string; args: Record<string, unknown> } {
  const calls = __getCalls();
  assert.ok(calls.length > 0, 'aucun appel invoke() émis');
  return calls[calls.length - 1];
}

function assertNoSnakeKeys(args: Record<string, unknown>): void {
  const bat = Object.keys(args).filter((k) => k.includes('_'));
  assert.deepEqual(bat, [], `clé(s) snake_case indésirable(s): ${bat.join(', ')}`);
}

test('generateChefArrangementScore → deckAMeta / deckBMeta (camelCase)', async () => {
  const deckA = { bpm: 128, camelotKey: '8A', genre: 'house' };
  const deckB = { bpm: 120, camelotKey: '7A', genre: 'disco' };
  __setInvoke(async () => '{}');
  await generateChefArrangementScore(deckA, deckB);

  const { command, args } = lastCall();
  assert.equal(command, 'generate_chef_arrangement_score');
  assert.deepEqual(Object.keys(args).sort(), ['deckAMeta', 'deckBMeta']);
  assertNoSnakeKeys(args);
  assert.strictEqual(args.deckAMeta, deckA);
  assert.strictEqual(args.deckBMeta, deckB);
});

test('saveChefAiConfig → apiKey / model / mode (clés plates, camelCase)', async () => {
  __setInvoke(async () => ({ configured: true, keyHint: 'sk-or...a1b2', model: 'm', mode: 'openrouter' }));
  await saveChefAiConfig({ apiKey: 'sk-or-v1-secret', model: 'deepseek/deepseek-v4.1-flash', mode: 'openrouter' });
  const { command, args } = lastCall();
  assert.equal(command, 'save_chef_ai_config');
  assert.deepEqual(Object.keys(args).sort(), ['apiKey', 'mode', 'model']);
  assertNoSnakeKeys(args);
  assert.equal(args.model, 'deepseek/deepseek-v4.1-flash');
  assert.equal(args.mode, 'openrouter');
});

test('getChefAiConfig & testOpenrouterConnection → aucune charge utile', async () => {
  __setInvoke(async () => ({ configured: false, keyHint: null, model: 'deepseek/deepseek-v4.1-flash', mode: 'offline' }));
  await getChefAiConfig();
  let { command, args } = lastCall();
  assert.equal(command, 'get_chef_ai_config');
  assert.deepEqual(Object.keys(args ?? {}), []);
  assertNoSnakeKeys(args ?? {});

  __setInvoke(async () => ({ ok: true, status: 'ok', model: 'deepseek/deepseek-v4.1-flash', message: '' }));
  await testOpenrouterConnection();
  ({ command, args } = lastCall());
  assert.equal(command, 'test_openrouter_connection');
  assert.deepEqual(Object.keys(args ?? {}), []);
  assertNoSnakeKeys(args ?? {});
});

test('libraryIpc.listArrangementScores → trackAId / trackBId (camelCase)', async () => {
  __setInvoke(async () => []);
  await libraryIpc.listArrangementScores('9A', '8B');
  const { command, args } = lastCall();
  assert.equal(command, 'list_arrangement_scores');
  assert.deepEqual(Object.keys(args).sort(), ['trackAId', 'trackBId']);
  assertNoSnakeKeys(args);
  assert.equal(args.trackAId, '9A');
  assert.equal(args.trackBId, '8B');
});

test('libraryIpc.findSimilarArrangementScores → bpmA / bpmB (camelCase)', async () => {
  __setInvoke(async () => []);
  await libraryIpc.findSimilarArrangementScores('pop-rock', 126, 128, 5);
  const { command, args } = lastCall();
  assert.equal(command, 'find_similar_arrangement_scores');
  assert.deepEqual(Object.keys(args).sort(), ['bpmA', 'bpmB', 'limit', 'specialty']);
  assertNoSnakeKeys(args);
  assert.equal(args.bpmA, 126);
  assert.equal(args.bpmB, 128);
  assert.equal(args.limit, 5);
  assert.equal(args.specialty, 'pop-rock');
});

test('libraryIpc.exportTrainingDatasetJsonl → destPath (camelCase)', async () => {
  __setInvoke(async () => 0);
  await libraryIpc.exportTrainingDatasetJsonl('C:/tmp/dataset.jsonl');
  const { command, args } = lastCall();
  assert.equal(command, 'export_training_dataset_jsonl');
  assert.deepEqual(Object.keys(args), ['destPath']);
  assertNoSnakeKeys(args);
  assert.equal(args.destPath, 'C:/tmp/dataset.jsonl');
});

test('libraryIpc.upsertMashupRule & saveArrangementScore → rule / score (clé simple)', async () => {
  __setInvoke(async () => null);
  await libraryIpc.upsertMashupRule({
    id: 'r1',
    name: 'OST × OST',
    specialty: 'crossover',
    conditionsJson: '{}',
    dspParamsJson: '{}',
    enabled: true,
  });
  let { command, args } = lastCall();
  assert.equal(command, 'upsert_mashup_rule');
  assert.deepEqual(Object.keys(args), ['rule']);
  assertNoSnakeKeys(args);
  assert.equal((args.rule as { id: string }).id, 'r1');

  await libraryIpc.saveArrangementScore({
    title: 'Score test',
    specialty: 'pop-rock',
    masterBpm: 124,
    scoreJson: '{}',
    rating: 5,
  });
  ({ command, args } = lastCall());
  assert.equal(command, 'save_arrangement_score');
  assert.deepEqual(Object.keys(args), ['score']);
  assertNoSnakeKeys(args);
  assert.equal((args.score as { specialty: string }).specialty, 'pop-rock');
});

test('suggestCreativeMashups → reference / candidates (camelCase)', async () => {
  const reference = {
    id: 7, title: 'Blue Monday', artist: 'New Order', genre: 'synthpop',
    camelotKey: '8A', bpm: 124, durationSec: 450,
  };
  const candidates = [
    {
      id: 9, title: 'Le Freak', artist: 'Chic', genre: 'disco', camelotKey: '9A', bpm: 118,
      durationSec: 330, technicalScore: 88, keyLabel: '+1 FIFTH', tempoLabel: 'RATIO ÷2', isValidatedDuo: false,
    },
  ];
  __setInvoke(async () => ({ source: 'openrouter', model: 'deepseek/deepseek-v4.1-flash', suggestions: [] }));
  await suggestCreativeMashups(reference, candidates);

  const { command, args } = lastCall();
  assert.equal(command, 'suggest_creative_mashups');
  assert.deepEqual(Object.keys(args).sort(), ['candidates', 'reference']);
  assertNoSnakeKeys(args);
  assert.strictEqual(args.reference, reference);
  assert.strictEqual(args.candidates, candidates);
});

// ── ALC-294 : champs optionnels (rétrocompatibles) — barEnergyMap / archetype / creativeConcept / filtres ──

test('generateChefArrangementScore → barEnergyMap optionnel PRÉSENT (transmis tel quel, camelCase)', async () => {
  const barEnergyMap = [
    { barStart: 1, barEnd: 8, drums: 80, bass: 60, other: 40, vocals: 0, tag: 'groove-inst' },
    { barStart: 9, barEnd: 16, drums: 70, bass: 55, other: 50, vocals: 90, tag: 'climax' },
  ];
  const deckA = { bpm: 128, camelotKey: '8A', genre: 'house', barEnergyMap };
  const deckB = { bpm: 120, camelotKey: '7A', genre: 'disco' };
  __setInvoke(async () => '{}');
  await generateChefArrangementScore(deckA, deckB);

  const { command, args } = lastCall();
  assert.equal(command, 'generate_chef_arrangement_score');
  assertNoSnakeKeys(args);
  assert.strictEqual((args.deckAMeta as { barEnergyMap: unknown }).barEnergyMap, barEnergyMap);
  assert.equal('barEnergyMap' in (args.deckBMeta as object), false, 'deckB sans barEnergyMap reste valide');
});

test('generateChefArrangementScore → barEnergyMap optionnel ABSENT (rétrocompatibilité : aucun champ requis)', async () => {
  const deckA = { bpm: 128, camelotKey: '8A', genre: 'house' };
  const deckB = { bpm: 120, camelotKey: '7A', genre: 'disco' };
  __setInvoke(async () => '{}');
  await generateChefArrangementScore(deckA, deckB);

  const { args } = lastCall();
  assertNoSnakeKeys(args);
  assert.equal('barEnergyMap' in (args.deckAMeta as object), false);
  assert.equal('barEnergyMap' in (args.deckBMeta as object), false);
});

// ── ALC-412 : vocalSpans (plages chantées réelles) + title / artist — champs optionnels camelCase ──

test('generateChefArrangementScore → vocalSpans + title / artist PRÉSENTS (transmis tels quels, camelCase, entiers)', async () => {
  const vocalSpans = [
    { startBar: 1, endBar: 8 },
    { startBar: 17, endBar: 24 },
  ];
  const deckA = {
    bpm: 89.6,
    camelotKey: '8A',
    genre: 'new wave',
    title: 'Never Let Me Down Again',
    artist: 'Depeche Mode',
    vocalSpans,
  };
  const deckB = { bpm: 91.6, camelotKey: '11B', genre: 'punk', vocalSpans: [{ startBar: 9, endBar: 16 }] };
  __setInvoke(async () => '{}');
  await generateChefArrangementScore(deckA, deckB);

  const { command, args } = lastCall();
  assert.equal(command, 'generate_chef_arrangement_score');
  assertNoSnakeKeys(args);
  assert.strictEqual((args.deckAMeta as { vocalSpans: unknown }).vocalSpans, vocalSpans);
  assert.equal((args.deckAMeta as { title: string }).title, 'Never Let Me Down Again');
  assert.equal((args.deckAMeta as { artist: string }).artist, 'Depeche Mode');
  // Mesures ENTIÈRES >= 1 : le contrat Rust (`u32`) refuse un flottant ou une mesure 0.
  for (const deck of [args.deckAMeta, args.deckBMeta] as { vocalSpans: VocalSpan[] }[]) {
    for (const s of deck.vocalSpans) {
      assert.ok(Number.isInteger(s.startBar) && s.startBar >= 1, `startBar: ${s.startBar}`);
      assert.ok(Number.isInteger(s.endBar) && s.endBar >= s.startBar, `endBar: ${s.endBar}`);
    }
  }
});

test('generateChefArrangementScore → vocalSpans / title / artist ABSENTS (rétrocompatibilité totale)', async () => {
  const deckA = { bpm: 128, camelotKey: '8A', genre: 'house' };
  const deckB = { bpm: 120, camelotKey: '7A', genre: 'disco' };
  __setInvoke(async () => '{}');
  await generateChefArrangementScore(deckA, deckB);

  const { args } = lastCall();
  assertNoSnakeKeys(args);
  for (const deck of [args.deckAMeta, args.deckBMeta] as object[]) {
    assert.equal('vocalSpans' in deck, false, 'vocalSpans optionnel');
    assert.equal('title' in deck, false, 'title optionnel');
    assert.equal('artist' in deck, false, 'artist optionnel');
  }
});

test('partition → archetype / creativeConcept / filterA / filterB PRÉSENTS (none/hpf/lpf + rampBeats conservés)', () => {
  const json = JSON.stringify({
    version: '1.0',
    title: 'Grimoire DJ',
    archetype: 'genre-flip-rock-hiphop',
    creativeConcept: 'Intro beat seul. Climax hybride.',
    timeline: [
      { bar: 1, deckA: ['drums', 'bass'], deckB: ['vocals'], filterA: { type: 'hpf', freqHz: 400, rampBeats: 4 } },
      { bar: 9, deckA: ['drums'], deckB: ['vocals'], filterB: { type: 'lpf', freqHz: 1200, rampBeats: 2 } },
      { bar: 17, deckA: ['drums'], deckB: ['vocals'], filterA: { type: 'none', freqHz: 1000 } },
    ],
  });
  const r = parseAndValidateArrangementScore(json);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.score.archetype, 'genre-flip-rock-hiphop');
  assert.equal(r.score.creativeConcept, 'Intro beat seul. Climax hybride.');
  assert.deepEqual(r.score.timeline[0].filterA, { type: 'hpf', freqHz: 400, rampBeats: 4 });
  assert.deepEqual(r.score.timeline[1].filterB, { type: 'lpf', freqHz: 1200, rampBeats: 2 });
  assert.deepEqual(r.score.timeline[2].filterA, { type: 'none', freqHz: 1000 }, 'type none conservé (bypass neutre)');
});

test('partition → champs enrichis ABSENTS (rétrocompatibilité des partitions sauvegardées)', () => {
  const json = JSON.stringify({
    version: '1.0',
    title: 'Ancienne partition',
    timeline: [{ bar: 1, deckA: ['drums'], deckB: ['vocals'] }],
  });
  const r = parseAndValidateArrangementScore(json);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.score.archetype, undefined);
  assert.equal(r.score.creativeConcept, undefined);
  assert.equal(r.score.timeline[0].filterA, undefined);
  assert.equal(r.score.timeline[0].filterB, undefined);
});

test('partition → filtre lpf/hpf SANS rampBeats inchangé (rétrocompatibilité des partitions existantes)', () => {
  const json = JSON.stringify({
    version: '1.0',
    title: 'x',
    timeline: [{ bar: 1, deckA: ['drums'], deckB: ['vocals'], filterA: { type: 'lpf', freqHz: 900 } }],
  });
  const r = parseAndValidateArrangementScore(json);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.score.timeline[0].filterA, { type: 'lpf', freqHz: 900 });
  assert.equal('rampBeats' in (r.score.timeline[0].filterA as object), false);
});

// ── ALC-415 : Mode STUDIO — commandes du modèle vocal MDX-Net + caches Studio (camelCase strict) ──

test('ALC-415 : audioIpc Mode STUDIO — statut, téléchargement, désinstallation et cache studio', async () => {
  const { audioIpc } = await import('$lib/ipc/client');
  __setInvoke(async (cmd: string) => {
    if (cmd === 'get_mdx_vocal_status' || cmd === 'download_mdx_vocal_model' || cmd === 'uninstall_mdx_vocal_model') {
      return { installed: true, modelPath: 'C:\models\mdx_vocal.onnx', modelSizeBytes: 66_800_000 };
    }
    return null;
  });

  const status = await audioIpc.getMdxVocalStatus();
  let call = lastCall();
  assert.equal(call.command, 'get_mdx_vocal_status');
  assert.equal(status.installed, true);
  assert.equal(status.modelSizeBytes, 66_800_000);
  assert.equal('model_path' in (status as object), false, 'le statut est rendu en camelCase');

  // ALC-415 : le client ne fait que TRANSMETTRE le canal — un objet `onmessage` suffit ici (aucun
  // WebView dans les tests `node --test`).
  type ProgressChannel = Parameters<typeof audioIpc.downloadMdxVocalModel>[0];
  const ch = { onmessage: () => {} } as unknown as ProgressChannel;
  const dl = await audioIpc.downloadMdxVocalModel(ch);
  call = lastCall();
  assert.equal(call.command, 'download_mdx_vocal_model');
  assert.equal(call.args.onProgress, ch, 'le canal de progression est transmis tel quel');
  assertNoSnakeKeys(call.args);
  assert.equal(dl.installed, true);

  await audioIpc.uninstallMdxVocalModel();
  call = lastCall();
  assert.equal(call.command, 'uninstall_mdx_vocal_model');
  assert.equal(call.args, undefined, 'aucun argument attendu');

  await audioIpc.checkCachedStemsStudio('C:\musique\titre.flac');
  call = lastCall();
  assert.equal(call.command, 'check_cached_stems_studio');
  assert.deepEqual(call.args, { path: 'C:\musique\titre.flac' });

  const ch2 = { onmessage: () => {} } as unknown as Parameters<typeof audioIpc.separateStemsStudio>[1];
  await audioIpc.separateStemsStudio('C:\musique\titre.flac', ch2);
  call = lastCall();
  assert.equal(call.command, 'separate_stems_studio');
  assert.equal(call.args.path, 'C:\musique\titre.flac');
  assert.equal(call.args.onProgress, ch2);
  assertNoSnakeKeys(call.args);
});
