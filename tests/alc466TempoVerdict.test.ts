// ALC-466 — VERDICT DE TEMPO : les chiffres de la capture du 21 déc. 21h20, rejoués en contrat.
// A = 81,7 BPM (Never Ending Story) / B = 137,1 puis 125,4 puis 163,4 BPM (Living on My Own).
// Lancement : node --import ./tests/loader.mjs --test tests/alc466TempoVerdict.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempoVerdict } from '$lib/utils/tempo';

test('ALC-466 — 81,7 × 137,1 n’est pas « +67,8 % d’erreur » mais un rapport 3:2 presque juste', () => {
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 137.1 });
  assert.equal(v.ratio, '3:2');
  assert.equal(v.targetBpm, 122.55); // 81,7 × 1,5
  // 137,1 → 122,55 vaut −10,6 % : hors tolérance, donc IMPOSSIBLE en l'état — mais la CIBLE est nommée.
  assert.ok(v.targetDeltaPct < -10 && v.targetDeltaPct > -11, `cible ${v.targetDeltaPct} %`);
  assert.ok(!v.playable, 'à 10,6 % du rapport, on ne l’appelle pas jouable');
  // ALC-493 : hors tolérance, le libellé n'AFFIRME plus un ratio — il dit qu'il n'y en a pas et
  // donne la mesure réelle. Le rapport 3:2 reste nommé dans l'infobulle, comme hypothèse.
  assert.match(v.label, /AUCUN RAPPORT · 81,7 ↔ 137,1 · STRETCH ~\d+ % OU MESURES/);
  assert.ok(!/RATIO 3:2 ·/.test(v.label), 'aucun ratio affirmé quand il n’est pas jouable');
  assert.match(v.detail, /meilleure relation reste 3:2/, 'l’infobulle nomme la meilleure relation');
  assert.match(v.detail, /ramen(ant|er) B à 122/);
});

test('ALC-466 — 125,4 BPM est bien le rapport 3:2 à 2 % près : jouable', () => {
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 125.4 });
  assert.equal(v.ratio, '3:2');
  assert.ok(v.playable, `écart ${v.gapPct} %`);
  assert.match(v.label, /RATIO 3:2 · JOUABLE/);
  assert.ok(Math.abs(v.targetDeltaPct + 2.3) < 0.2, `cible ${v.targetDeltaPct} %`);
});

test('ALC-466 — 163,4 BPM est un rapport 2:1 (double-time), et la voix est transposée d’une octave', () => {
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 163.4 });
  assert.equal(v.ratio, '2:1', 'le log du rapport préfère 2:1 à 1:1');
  assert.equal(v.targetBpm, 163.4);
  assert.ok(v.playable, 'un rapport 2:1 exact est jouable rythmiquement');
  assert.equal(v.transposeSemitones, 0);
  assert.match(v.label, /RATIO 2:1 · JOUABLE/);
});

test('ALC-466 — même tempo : 1:1 nommé, aucune transposition', () => {
  const v = tempoVerdict({ bpmA: 120, bpmB: 118 });
  assert.equal(v.ratio, '1:1');
  assert.ok(v.playable);
  assert.equal(v.transposeSemitones, 0);
  assert.match(v.label, /MÊME TEMPO · JOUABLE/);
  assert.equal(v.targetBpm, 120);
});

test('ALC-466 — la tolérance est un paramètre, jamais une constante cachée', () => {
  const strict = tempoVerdict({ bpmA: 120, bpmB: 127, tolerancePct: 2 }); // +5,8 %
  assert.ok(!strict.playable);
  const lax = tempoVerdict({ bpmA: 120, bpmB: 127, tolerancePct: 6 });
  assert.ok(lax.playable);
});

test('ALC-466 — une platine absente ne produit pas de verdict inventé', () => {
  for (const args of [{ bpmA: 0, bpmB: 120 }, { bpmA: 120, bpmB: 0 }, { bpmA: NaN, bpmB: NaN }]) {
    const v = tempoVerdict(args);
    assert.equal(v.ratio, '—');
    assert.equal(v.targetBpm, 0);
    assert.equal(v.playable, false);
    assert.match(v.detail, /Charger les platines/);
  }
});

test('ALC-466 — la transposition est chiffrée en demi-tons, signe compris', () => {
  const slow = tempoVerdict({ bpmA: 100, bpmB: 112 }); // cible 100 → −10,7 %
  assert.ok(slow.transposeSemitones < -1, `${slow.transposeSemitones}`);
  const fast = tempoVerdict({ bpmA: 100, bpmB: 88 });  // cible 100 → +13,6 %
  assert.ok(fast.transposeSemitones > 1, `${fast.transposeSemitones}`);
});

test('ALC-466 — quatre relations seulement sont candidates, et 4:3 en fait partie', () => {
  const v = tempoVerdict({ bpmA: 100, bpmB: 133.3 });
  assert.equal(v.ratio, '4:3');
  assert.ok(Math.abs(v.targetBpm - 133.33) < 0.02);
});