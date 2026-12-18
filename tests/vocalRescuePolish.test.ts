// ALC-328 : tests `node --test` du repli vocal intelligent (respiration plutôt que chant prolongé),
// du lissage/enrobage du stem vocal et de sa LIBÉRATION en fin de séquence. Logique PURE partagée avec
// `mixer.svelte.ts` (politique) et `player.ts` (spec appliquée à la chaîne WebAudio).
// Lancement : node --import ./tests/loader.mjs --test tests/vocalRescuePolish.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  OWNER_FILL_MAX_MEASURES,
  STEM_VOCAL_LOWPASS_HZ,
  VOCAL_POLISH,
  resolveVocalFallback,
  vocalFallbackStemPlan,
  vocalPolishSpec,
} from '$lib/audio/stemMix';

test('ALC-328 : voix calée ou non — la titulaire ne sert JAMAIS de bouche-trou par défaut', () => {
  // Voix secondaire calée : aucune modulation de repli, et surtout AUCUN comblement.
  const aligned = resolveVocalFallback({ vocalAligned: true });
  assert.equal(aligned.mode, 'aligned');
  assert.equal(aligned.fillOwnerVocals, false);
  assert.equal(aligned.instrumentalBreath, false);
  assert.equal(aligned.ownerFillMaxMeasures, 0);

  // Voix NON calée mais respiration possible → RESPIRATION INSTRUMENTALE, jamais le chant prolongé.
  const breath = resolveVocalFallback({ vocalAligned: false, breathAvailable: true, ownerVocalUsable: true });
  assert.equal(breath.mode, 'instrumental-breath');
  assert.equal(breath.fillOwnerVocals, false, 'le défaut visé : ne PAS prolonger le chant de la titulaire');
  assert.equal(breath.instrumentalBreath, true);

  // `breathAvailable` absent = respiration supposée possible (elle est toujours synthétisable, ALC-320).
  assert.equal(resolveVocalFallback({ vocalAligned: false, ownerVocalUsable: true }).mode, 'instrumental-breath');

  // Titulaire sans voix exploitable → respiration également (jamais un comblement vide).
  assert.equal(
    resolveVocalFallback({ vocalAligned: false, breathAvailable: false, ownerVocalUsable: false }).mode,
    'instrumental-breath'
  );

  // Dernier recours SEULEMENT : aucune respiration ET voix titulaire exploitable → comblement BORNÉ.
  const fill = resolveVocalFallback({ vocalAligned: false, breathAvailable: false, ownerVocalUsable: true });
  assert.equal(fill.mode, 'owner-fill');
  assert.equal(fill.fillOwnerVocals, true);
  assert.equal(fill.instrumentalBreath, false);
  assert.ok(fill.ownerFillMaxMeasures > 0 && fill.ownerFillMaxMeasures <= OWNER_FILL_MAX_MEASURES, 'comblement strictement borné');
  assert.ok(OWNER_FILL_MAX_MEASURES <= 4, 'plafond de comblement court (jamais une section entière)');
});

test('ALC-328 : mutes de stems induits par le repli (la voix titulaire reste coupée)', () => {
  const aligned = vocalFallbackStemPlan(resolveVocalFallback({ vocalAligned: true }));
  assert.equal(aligned.muteOwnerVocals, true, 'voix de la titulaire coupée (la voix vient de la seconde)');
  assert.equal(aligned.openSecondaryVocals, true);
  assert.equal(aligned.instrumentalBreath, false);

  const breath = vocalFallbackStemPlan(resolveVocalFallback({ vocalAligned: false, breathAvailable: true, ownerVocalUsable: true }));
  assert.equal(breath.muteOwnerVocals, true, 'respiration : la voix titulaire N’EST PAS ouverte pour combler');
  assert.equal(breath.openSecondaryVocals, false, 'voix secondaire fermée tant qu’elle n’est pas calée');
  assert.equal(breath.instrumentalBreath, true);

  const fill = vocalFallbackStemPlan(resolveVocalFallback({ vocalAligned: false, breathAvailable: false, ownerVocalUsable: true }));
  assert.equal(fill.muteOwnerVocals, false, 'seul le comblement borné ouvre la voix titulaire');
  assert.equal(fill.openSecondaryVocals, false);
});

test('ALC-328 : lissage du vocal — pose, valeurs bornées, et libération EXACTE au nominal', () => {
  // Hors rôle `'vocal'` : aucune spec (une platine instrumentale n'est jamais lissée).
  assert.equal(vocalPolishSpec('ost-instrumental', true), null);
  assert.equal(vocalPolishSpec(null, true), null);

  // Activé : passe-bas DOUX (< nominal) et léger surcroît de réverbération (> 1).
  const on = vocalPolishSpec('vocal', true);
  assert.ok(on);
  assert.equal(on!.enabled, true);
  assert.equal(on!.nominalLowPassHz, STEM_VOCAL_LOWPASS_HZ);
  assert.equal(on!.targetLowPassHz, VOCAL_POLISH.softLowPassHz);
  assert.ok(on!.targetLowPassHz < STEM_VOCAL_LOWPASS_HZ, 'lissage = on coupe des aigus, jamais on en ajoute');
  assert.ok(on!.targetLowPassHz >= 8000 && on!.targetLowPassHz <= 11000, 'lissage discret (pas de voix étouffée)');
  assert.ok(on!.reverbSendFactor > 1 && on!.reverbSendFactor <= 2.5, 'réverbération légère et contrôlée');

  // Libération : la spec désactivée vaut EXACTEMENT le nominal — aucun résidu en fin de séquence.
  const off = vocalPolishSpec('vocal', false);
  assert.ok(off);
  assert.equal(off!.targetLowPassHz, off!.nominalLowPassHz, 'retour exact au nominal');
  assert.equal(off!.reverbSendFactor, 1, 'envoi de réverbération exactement nominal');
  assert.equal(off!.lowPassQ, on!.lowPassQ, 'même Q — aucune bosse résiduelle');

  // Idempotence de la loi : réévaluer désactivé redonne la même spec (aucune dérive).
  assert.deepEqual(vocalPolishSpec('vocal', false), off);
});
