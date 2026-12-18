// ALC-332 : tests `node --test` du tag « (vocal only) » — détection (casse, crochets, variantes,
// accents, ambiguïté instrumentale), court-circuit PUR de la séparation de stems et affichage
// « VOIX » seule (aucune bande BATT / BASSE / AUTRE).
// Lancement : node --import ./tests/loader.mjs --test tests/vocalOnlyTag.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  INSTRUMENTAL_MARKERS,
  VOCAL_ONLY_MARKERS,
  detectVocalOnlyTag,
  shouldSkipStemSeparation,
  stemKeysToDisplay,
} from '$lib/utils/trackTags';

const STEMS = ['vocals', 'drums', 'bass', 'other'] as const;

test('ALC-332 : détection « (vocal only) » — variantes, casse, crochets, accents', () => {
  const marquants = [
    'Creep (Vocal Only)',
    'Radiohead - Street Spirit [vocal only]',
    'CREEP — VOCAL ONLY',
    'Karma Police (Vocal Only Mix)',
    'Paranoid Android (vocals only)',
    'True Love Waits (Acapella)',
    'Fake Plastic Trees (A Cappella)',
    'How to Disappear (a cappella)',
    'No Surprises (Voix seule)',
    'Voix Seules — Thom',
  ];
  for (const title of marquants) {
    const v = detectVocalOnlyTag({ title });
    assert.equal(v.vocalOnly, true, `non détecté : « ${title} »`);
    assert.ok(v.matched, `marqueur manquant pour « ${title} »`);
    assert.equal(v.field, 'title');
  }
  // Les marqueurs normalisés ne conservent QUE des formes plates (minuscules, sans accent/crochet).
  for (const m of VOCAL_ONLY_MARKERS) {
    assert.equal(m, m.toLowerCase(), `marqueur non normalisé : ${m}`);
    assert.equal(detectVocalOnlyTag({ title: `Titre (${m.toUpperCase()})` }).vocalOnly, true);
  }
  // Le champ trouvé est rapporté (album, genre, puis nom de fichier en dernier recours).
  assert.equal(detectVocalOnlyTag({ title: 'Creep', album: 'Pablo Honey (Vocal Only)' }).field, 'album');
  assert.equal(detectVocalOnlyTag({ title: 'Creep', genre: 'Acapella' }).field, 'genre');
  assert.equal(detectVocalOnlyTag({ filePath: 'C:\\m\\07 - Creep (vocal only).mp3' }).field, 'filename');
  // Un marqueur plus tardif ne masque pas un marqueur du titre.
  assert.equal(
    detectVocalOnlyTag({ title: 'Creep (vocal only)', album: 'Elsewhere' }).field,
    'title'
  );
});

test('ALC-332 : aucune détection à tort — titres normaux, mots proches et cas ambigu', () => {
  for (const title of ['Creep', 'Street Spirit (Fade Out)', 'Vocal Mix', 'Vocally Yours', 'Voix', 'Only You']) {
    const v = detectVocalOnlyTag({ title });
    assert.equal(v.vocalOnly, false, `détection abusive sur « ${title} »`);
    assert.equal(v.matched, null);
  }
  // Ambiguïté : le MÊME champ porte aussi un marqueur instrumental → on ne court-circuite pas
  // (la séparation reste la voie sûre : elle ne produit jamais de stems inexistants).
  const ambigu = detectVocalOnlyTag({ title: 'Karma Police (Vocal Only Instrumental Demix)' });
  assert.equal(ambigu.vocalOnly, false, 'ambiguïté ignorée : risque de sauter une vraie séparation');
  assert.ok(ambigu.matched, 'le marqueur doit être rapporté même en cas d’ambiguïté');
  assert.ok(ambigu.reason.includes('ambigu'));
  for (const m of INSTRUMENTAL_MARKERS) {
    assert.equal(detectVocalOnlyTag({ title: `Creep (vocal only) ${m}` }).vocalOnly, false, `ambiguïté non vue : ${m}`);
  }
  // Entrées vides / dégénérées : verdict neutre, jamais d'exception.
  assert.equal(detectVocalOnlyTag({}).vocalOnly, false);
  assert.equal(detectVocalOnlyTag({ title: '', album: null, filePath: undefined }).vocalOnly, false);
});

test('ALC-332 : court-circuit de la séparation — la loi pure dit ce que le store applique', () => {
  const skip = shouldSkipStemSeparation({ title: 'Creep (Vocal Only)' });
  assert.equal(skip.skip, true, 'la séparation DOIT être sautée');
  assert.ok(skip.reason.includes('sautée'));
  assert.equal(skip.verdict.vocalOnly, true);

  const run = shouldSkipStemSeparation({ title: 'Creep' });
  assert.equal(run.skip, false, 'une piste normale est séparée comme avant');
  assert.ok(run.reason.includes('normale'));
  // Le court-circuit ne se déclenche QUE sur le marqueur : aucun autre tag ne l'active.
  for (const title of ['', 'Creep', 'Street Spirit', 'Instrumental']) {
    assert.equal(shouldSkipStemSeparation({ title }).skip, false, `saut indu sur « ${title} »`);
  }
});

test('ALC-332 : affichage « VOIX » uniquement — ni BATT, ni BASSE, ni INST./AUTRE', () => {
  const vocal = stemKeysToDisplay({ title: 'Creep (Vocal Only)' }, STEMS);
  assert.deepEqual(vocal, ['vocals'], `bandes affichées : ${vocal.join(', ')}`);
  assert.equal(vocal.includes('drums'), false);
  assert.equal(vocal.includes('bass'), false);
  assert.equal(vocal.includes('other'), false);

  // Piste normale : les 4 bandes restent affichées, dans l'ordre déclaré (aucune régression).
  const normal = stemKeysToDisplay({ title: 'Creep' }, STEMS);
  assert.deepEqual(normal, ['vocals', 'drums', 'bass', 'other']);

  // Le nom de fichier suffit à lui seul (le tag peut manquer dans le fichier).
  assert.deepEqual(stemKeysToDisplay({ filePath: 'C:\\m\\xx - Acapella take.flac' }, STEMS), ['vocals']);
  // Et sur une piste ambiguë, on garde l'affichage complet (cohérent avec le court-circuit refusé).
  assert.deepEqual(stemKeysToDisplay({ title: 'Karma Police (Vocal Only Instrumental)' }, STEMS), [
    'vocals',
    'drums',
    'bass',
    'other',
  ]);
});
