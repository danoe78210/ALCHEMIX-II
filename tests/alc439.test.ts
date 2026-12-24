// ALC-439 : « la voix B n'apparaît pas » — la piste était PLATE et la détection rendait 0 phrase non
// parce que la voix manquait, mais parce que le Player de cette platine n'avait jamais été créé (création
// paresseuse au premier PLAY, ALC-178) : sans Player, pas de stems décodés, donc pas d'enveloppe.
// L'éditeur PRÉPARE désormais les deux platines à l'ouverture, redessine les enveloppes, dit son attente,
// et si une enveloppe reste indisponible il le dit au lieu d'afficher une ligne plate muette.
// Lancement : node --import ./tests/loader.mjs --test tests/alc439.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeSampleClip, sampleClipEnvelopeSamples, type SampleClip } from '$lib/audio/stemMix';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');
const PLAYER = lire('src/lib/audio/player.ts');

const clip = (): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'B',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    fadeInMs: 60,
    fadeOutMs: 60,
  });

test('ALC-439 — l’enveloppe d’un stem n’existe QU’APRÈS décodage : c’est la cause de la piste plate', () => {
  assert.ok(
    /getStemEnvelopes\(\): Record<StemName, Float32Array> \| null \{\s*return Object\.keys\(this\.stemEnvelopes\)\.length/.test(
      PLAYER,
    ),
    'le Player ne rend ses enveloppes QUE si ses stems sont décodés — sinon `null`',
  );
  assert.match(
    PLAYER,
    /Retourne `null` tant que les stems ne sont pas chargés/,
    'et il le documente : aucune enveloppe inventée, aucun signal fabriqué',
  );
  // Contrat de la loi : sans enveloppe, aucun échantillon (le tracé retombe sur le repli, jamais du bruit).
  assert.deepEqual(
    sampleClipEnvelopeSamples(null, clip(), { bpm: 120, sourceSeconds: 240, samples: 40 }),
    [],
    'pas d’enveloppe ⇒ pas de tracé inventé',
  );
});

test('ALC-439 — le store ouvre une porte d’ÉDITION : Player créé, stems décodés, phrases détectées', () => {
  assert.match(
    STORE,
    /async prepareStemsForEdit\(id: DeckId\): Promise<boolean> \{/,
    'la porte existe et rend un verdict (une enveloppe existe vraiment, ou non)',
  );
  assert.match(
    STORE,
    /prepareStemsForEdit[\s\S]{0,400}?this\.ensureDeckPlayer\(id\);[\s\S]{0,200}?await this\.ensureStemsLoaded\(id\);[\s\S]{0,200}?this\.deriveVocalSegments\(id\);[\s\S]{0,120}?return !!this\.getPlayer\(id\)\?\.getStemEnvelopes\(\);/,
    'elle crée le Player AVANT de charger les stems (sinon le chargement est un no-op, ALC-178)',
  );
  assert.ok(
    !/prepareStemsForEdit[\s\S]{0,600}?\bplay\(\)/.test(STORE),
    'et elle ne lance aucune lecture : préparer n’est pas jouer',
  );
});

test('ALC-439 — l’éditeur PRÉPARE les deux platines à l’ouverture et redessine les enveloppes', () => {
  // ALC-443 : l’AFFICHAGE ne décode plus RIEN — les formes d’onde se lisent dans les fichiers de stems
  // (`stemEnvelope`). La préparation du moteur (décodage) ne sert plus qu’à la DÉTECTION DES PHRASES, et
  // elle est déclenchée par les gestes qui en ont besoin (`ensurePrepared`), jamais à l’ouverture.
  assert.ok(
    MODAL.includes("const cibles: ('A' | 'B')[] = [];"),
    'aucune platine n’est préparée à l’ouverture : ni les deux, ni « celles qui sont dessinées »',
  );
  for (const marque of [
    'loadStemEnvelope(',
    'fileEnvelopes = { ...fileEnvelopes, [key]: env };',
    'stemsTick += 1; // chaque forme',
  ]) {
    assert.ok(MODAL.includes(marque), `les tracés viennent des FICHIERS : ${marque}`);
  }
  assert.ok(
    /stemsTick \+= 1;/.test(MODAL) && /void stemsTick;/.test(MODAL),
    'un jeton force le recalcul des tracés quand les enveloppes arrivent enfin',
  );
  assert.ok(
    MODAL.includes('const ok = await mixerStore.prepareStemsForEdit(id);') &&
      MODAL.includes('if (!ok) missing.push(id);'),
    'un verdict négatif est retenu',
  );
});

test('ALC-439 — l’attente est dite, et l’échec aussi (jamais une ligne plate muette)', () => {
  assert.ok(
    MODAL.includes('data-testid="sample-stems-preparing"') && MODAL.includes('PRÉPARATION DES STEMS'),
    'pendant la préparation, le ruban le dit',
  );
  assert.match(
    MODAL,
    /Enveloppe indisponible sur la platine/,
    'si une enveloppe reste indisponible, l’utilisateur lit la cause ET la sortie (relancer l’extraction)',
  );
  assert.ok(
    /if \(missing\.length\) \{[\s\S]{0,320}?notice = `Enveloppe indisponible/.test(MODAL),
    'le message n’apparaît que dans le cas mesuré',
  );
  assert.ok(
    MODAL.includes('stemsPreparing = false;') && MODAL.includes('phraseCounts = { ...phraseCounts, ...counts };'),
    'l’état de préparation est refermé et les compteurs versés DÈS la première platine prête',
  );
});
