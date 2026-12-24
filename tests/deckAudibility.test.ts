// ALC-414 : tests `node --test` du HALO LUMINEUX conditionné au deck qui produit RÉELLEMENT du son
// (loi PURE `isDeckAudiblyPlaying`, utils/deckAudibility) — transport, gains (volume × crossfader ×
// dosage d'arrangement) et mutes effectifs des stems, jamais le seul `transport`.
// Lancement : node --import ./tests/loader.mjs --test tests/deckAudibility.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AUDIBILITY_MIN_LINEAR,
  AUDIBILITY_SILENT_DB,
  isDeckAudiblyPlaying,
  type DeckAudibilityInput,
} from '$lib/utils/deckAudibility';

/** Platine « nominale » : en lecture, volume plein, crossfader ouvert, 4 stems montés et audibles. */
const nominal = (over: Partial<DeckAudibilityInput> = {}): DeckAudibilityInput => ({
  transport: 'playing',
  volumeDb: 0,
  crossfaderGain: 1,
  arrangementTrimDb: 0,
  stemMutes: { vocals: false, drums: false, bass: false, other: false },
  stemsReady: true,
  ...over,
});

test('ALC-414 : une platine annoncée audible est en lecture ET ouverte côté gains', () => {
  assert.equal(isDeckAudiblyPlaying(nominal()), true);

  // Transports : seul `playing` produit du son (pause et arrêt = veille).
  assert.equal(isDeckAudiblyPlaying(nominal({ transport: 'paused' })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ transport: 'stopped' })), false);

  // Volume : au plancher de silence (ou en deçà) le gain du canal est strictement nul.
  assert.equal(isDeckAudiblyPlaying(nominal({ volumeDb: AUDIBILITY_SILENT_DB })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ volumeDb: -60 })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ volumeDb: -3 })), true);

  // Crossfader : un fader fermé de l'autre côté coupe la platine, même en lecture.
  assert.equal(isDeckAudiblyPlaying(nominal({ crossfaderGain: 0 })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ crossfaderGain: 0.4 })), true);
  assert.equal(isDeckAudiblyPlaying(nominal({ crossfaderGain: Number.NaN })), false);

  // Dosage d'arrangement (ALC-364) : il se MULTIPLIE au gain — un repère qui coupe (≤ −24 dB) éteint
  // le halo, un repère qui accompagne ne le touche pas.
  assert.equal(isDeckAudiblyPlaying(nominal({ arrangementTrimDb: -24 })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ arrangementTrimDb: -24.5 })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ arrangementTrimDb: -6 })), true);

  // Seuil de gain linéaire : le produit volume × crossfader × dosage est comparé à la borne.
  const below = Math.sqrt(AUDIBILITY_MIN_LINEAR) / 2; // produit = AUDIBILITY_MIN_LINEAR / 4
  assert.equal(isDeckAudiblyPlaying(nominal({ volumeDb: 20 * Math.log10(below), crossfaderGain: below })), false);
});

test('ALC-414 : une platine dont TOUS les stems sont muets reste éteinte (mutes DJ + veto de partition)', () => {
  assert.equal(
    isDeckAudiblyPlaying(
      nominal({ stemMutes: { vocals: true, drums: true, bass: true, other: true } })
    ),
    false,
    'quatre stems coupés = aucun son : le halo ne s’allume pas'
  );
  // Un seul stem audible suffit (le socle rythmique sans voix reste une platine qui joue).
  assert.equal(
    isDeckAudiblyPlaying(nominal({ stemMutes: { vocals: true, drums: false, bass: true, other: true } })),
    true,
    'drums seul suffit'
  );
  assert.equal(
    isDeckAudiblyPlaying(nominal({ stemMutes: { vocals: false, drums: true, bass: true, other: true } })),
    true,
    'voix seule suffit (sortie a cappella)'
  );
  // Fichier NON séparé : le mix complet joue, aucun mute de stem n'existe — la lecture suffit.
  assert.equal(isDeckAudiblyPlaying(nominal({ stemsReady: false })), true);
  assert.equal(
    isDeckAudiblyPlaying(
      nominal({ stemsReady: false, stemMutes: { vocals: true, drums: true, bass: true, other: true } })
    ),
    true,
    'sans stems montés, les mutes de stems ne s’appliquent pas'
  );
});

test('ALC-414 : platine « vocal only » — seule la voix décide du halo', () => {
  const vocalOnly = (over: Partial<DeckAudibilityInput> = {}) =>
    nominal({ stems: ['vocals'], ...over });
  assert.equal(isDeckAudiblyPlaying(vocalOnly()), true);
  // La voix coupée éteint la platine même si les trois autres stems sont « ouverts » (inexistants ici).
  assert.equal(
    isDeckAudiblyPlaying(vocalOnly({ stemMutes: { vocals: true, drums: false, bass: false, other: false } })),
    false,
    'en « vocal only », une voix coupée = platine muette'
  );
});

test('ALC-414 : valeurs non finies jamais annoncées comme audibles', () => {
  assert.equal(isDeckAudiblyPlaying(nominal({ volumeDb: Number.NaN })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ crossfaderGain: Number.NEGATIVE_INFINITY })), false);
  assert.equal(isDeckAudiblyPlaying(nominal({ arrangementTrimDb: Number.NaN })), true, 'dosage absent = 0 dB');
});
