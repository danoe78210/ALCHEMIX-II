// ALC-333 : tests `node --test` du lancement d'une partition quand une platine est « (vocal only) »
// — disponibilité de la platine selon ce qu'elle PORTE (un seul stem VOIX, ou lecture mono), absence
// de blocage « Stems non montés », message adapté, et lois de mixage qui ignorent les stems absents.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalOnlyLaunch.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  arrangementDeckReady,
  arrangementStemsMissingMessage,
} from '$lib/utils/arrangementLaunch';
import {
  applyStemPreset,
  bothVocalsActive,
  freshStemMutes,
  modifiedStemGain,
  unitStemGains,
} from '$lib/audio/stemMix';
import { detectVocalOnlyTag, shouldSkipStemSeparation, stemKeysToDisplay } from '$lib/utils/trackTags';

const VOCAL_ONLY_META = { title: 'Creep (Vocal Only)' };

test('ALC-333 : une platine (vocal only) est PRÊTE sans les 4 stems — la garde ne bloque plus', () => {
  // Cœur du bug : la platine B porte une piste voix seule, un seul stem monté (VOIX) → prête.
  assert.equal(
    arrangementDeckReady({ vocalOnly: true, stemsLoaded: false, playbackReady: true }),
    true,
    'lecture mono prête : le lancement doit passer'
  );
  assert.equal(
    arrangementDeckReady({ vocalOnly: true, stemsLoaded: true, playbackReady: false }),
    true,
    'stem VOIX monté : le lancement doit passer'
  );
  // Elle ne devient bloquante que si RIEN n'est jouable (ni stem VOIX, ni source audio).
  assert.equal(arrangementDeckReady({ vocalOnly: true, stemsLoaded: false, playbackReady: false }), false);

  // Non-régression : une platine NORMALE reste tenue aux 4 stems — aucun assouplissement.
  assert.equal(arrangementDeckReady({ vocalOnly: false, stemsLoaded: true, playbackReady: false }), true);
  assert.equal(
    arrangementDeckReady({ vocalOnly: false, stemsLoaded: false, playbackReady: true }),
    false,
    'une platine normale sans stems montés reste bloquée (comportement ALC-316 conservé)'
  );
  assert.equal(arrangementDeckReady({ vocalOnly: false, stemsLoaded: false, playbackReady: false }), false);
  // Absence de marqueur « vocal only » : la garde est stricte (défaut sûr).
  assert.equal(arrangementDeckReady({ stemsLoaded: false, playbackReady: true }), false);
});

test('ALC-333 : le message ne réclame plus une extraction impossible sur une piste (vocal only)', () => {
  const vocal = arrangementStemsMissingMessage('B', true);
  assert.equal(vocal.toLowerCase().includes('relancez l’extraction'), false, `message trompeur : ${vocal}`);
  assert.ok(vocal.includes('(vocal only)'), 'la nature de la piste doit être nommée');
  assert.ok(vocal.includes('rechargez le morceau'), 'la seule action utile est le rechargement');
  assert.ok(vocal.includes('▶ Écouter la partition'), 'la suite du geste reste indiquée');

  // Non-régression : le message historique reste inchangé pour une platine normale.
  const normal = arrangementStemsMissingMessage('B');
  assert.ok(normal.includes('Stems non montés sur la platine B'));
  assert.ok(normal.includes('relancez l’extraction des stems'));
});

test('ALC-333 : les lois de mixage IGNORENT les stems absents (aucune erreur, aucun blocage)', () => {
  // Une platine voix seule n'aura jamais drums/bass/other : les presets et les gains doivent rester
  // calculables — un `acapella` coupe les trois stems absents et garde la VOIX.
  const preset = applyStemPreset(freshStemMutes(), 'acapella');
  assert.equal(preset.vocals, false, 'la voix reste ouverte');
  assert.equal(preset.drums, true);
  assert.equal(preset.bass, true);
  assert.equal(preset.other, true);
  // Loi de gain consommée par `applyStemMutes` : les 4 stems rendent un gain FINI (jamais NaN),
  // y compris ceux qui n'existent pas physiquement sur la platine.
  const gains = unitStemGains();
  for (const stem of ['vocals', 'drums', 'bass', 'other'] as const) {
    const g = modifiedStemGain(stem, preset[stem], gains[stem] ?? 1);
    assert.ok(Number.isFinite(g), `gain non fini pour ${stem}`);
    assert.ok(g >= 0 && g <= 1, `gain hors bornes pour ${stem} : ${g}`);
  }
  assert.equal(modifiedStemGain('vocals', false, 1), 1, 'la VOIX reste à son gain nominal');
  assert.equal(modifiedStemGain('drums', true, 1), 0, 'un stem absent et coupé vaut 0 (jamais une erreur)');

  // Et le court-circuit de séparation (ALC-332) reste actif : rien n'est extrait, donc rien à attendre.
  assert.equal(shouldSkipStemSeparation(VOCAL_ONLY_META).skip, true);
  assert.deepEqual(stemKeysToDisplay(VOCAL_ONLY_META, ['vocals', 'drums', 'bass', 'other']), ['vocals']);
  assert.equal(detectVocalOnlyTag(VOCAL_ONLY_META).vocalOnly, true);
});

test('ALC-333 : la voix d’une platine (vocal only) est reconnue (collision vocale juste)', () => {
  const mutes = freshStemMutes();
  // Sans reconnaissance, une piste voix seule (status `idle` : aucune séparation) était vue « muette ».
  assert.equal(bothVocalsActive('idle', 'ready', mutes, mutes), false);
  assert.equal(
    bothVocalsActive('idle', 'ready', mutes, mutes, { aVocalOnly: true }),
    true,
    'la platine A voix seule chante pourtant'
  );
  assert.equal(bothVocalsActive('idle', 'idle', mutes, mutes, { aVocalOnly: true, bVocalOnly: true }), true);
  // Les mutes restent souverains sur les deux côtés.
  const mVocal = { ...mutes, vocals: true };
  assert.equal(bothVocalsActive('ready', 'ready', mVocal, mutes), false);
  assert.equal(bothVocalsActive('ready', 'ready', mutes, mVocal), false);
  assert.equal(bothVocalsActive('idle', 'ready', mVocal, mutes, { aVocalOnly: true }), false);
  // Non-régression stricte : sans option, le comportement d'origine est conservé.
  assert.equal(bothVocalsActive('ready', 'ready', mutes, mutes), true);
  assert.equal(bothVocalsActive('idle', 'ready', mutes, mutes), false);
});
