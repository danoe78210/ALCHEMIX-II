// ALC-313 : tests `node --test` du démarrage garanti de `▶ EXÉCUTER` — normalisation d'octave + bornage
// du ratio de lecture, et capture d'un échec de démarrage sans partition bloquée.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementLaunch.test.ts
//
// Les décisions testables vivent dans des modules PURS (`src/lib/utils/tempo.ts`,
// `src/lib/utils/arrangementLaunch.ts`) : le store `*.svelte.ts` n'est pas importable hors compilation
// Svelte 5 (runes), conformément à la convention du dépôt.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
  TEMPO_NATIVE_WARN_PCT,
  computeBoundedTempoRatio,
} from '$lib/utils/tempo';
import {
  ARRANGEMENT_LAUNCH_GENERIC_ERROR,
  ARRANGEMENT_LAUNCH_MISSING_DECKS,
  ARRANGEMENT_PREPARE_TIMEOUT_MS,
  arrangementClickAction,
  arrangementLaunchErrorMessage,
  arrangementLaunchFailure,
  arrangementLaunchPrecheck,
  arrangementLaunchSettled,
  arrangementPlaybackLabel,
  arrangementPlaybackLabelCompact,
  arrangementPrepareTimeout,
  withTimeout,
} from '$lib/utils/arrangementLaunch';

test('ALC-313 : octave normalisée (165 vs 107 → ÷2 vers 82.5 BPM) et ratio borné [0.75 ; 1.35]', () => {
  // Cas du ticket : 165 BPM face à 107 BPM. Sans normalisation, le calage naïf donnerait 0.648×
  // (voix dénaturée) : on divise le tempo source par 2 (82.5 BPM) → ratio jouable 1.297×.
  const cas = computeBoundedTempoRatio(165, 107);
  assert.equal(cas.effectiveSourceBpm, 82.5, 'octave ÷2 appliquée');
  assert.equal(cas.ratio, 1.297, 'ratio tempo normalisé');
  assert.equal(cas.playedRatio, 1.297, 'aucun bornage nécessaire ici : le ratio reste dans la fenêtre');
  assert.equal(cas.clamped, false);
  assert.ok(cas.playedRatio >= PLAYBACK_RATE_MIN && cas.playedRatio <= PLAYBACK_RATE_MAX);
  assert.equal(cas.nativeDeltaPct, 35.2, 'écart NATIF (référence = tempo le plus rapide)');
  assert.ok(cas.warning && /35\.2 %/.test(cas.warning), 'écart natif > 25 % → avertissement explicite');
  assert.equal(TEMPO_NATIVE_WARN_PCT, 25);

  // Aucun avertissement quand les tempos natifs sont proches (128 vs 126 : 1.6 % d'écart).
  const proche = computeBoundedTempoRatio(128, 126);
  assert.equal(proche.warning, null, 'repli silencieux : pas d’alerte inutile');
  assert.ok(proche.nativeDeltaPct < TEMPO_NATIVE_WARN_PCT);

  // Cas extrême : après normalisation d'octave le ratio tombe hors fenêtre → bornage dur appliqué.
  const extreme = computeBoundedTempoRatio(155, 230);
  assert.equal(extreme.clamped, true, 'garde-fou dur déclenché (jamais de ratio dénaturant)');
  assert.equal(extreme.playedRatio, PLAYBACK_RATE_MIN, 'ratio ramené à la borne basse 0.75');
  assert.ok(extreme.playedRatio >= PLAYBACK_RATE_MIN && extreme.playedRatio <= PLAYBACK_RATE_MAX);

  // Un BPM absent/absurde ne doit jamais produire NaN ni un ratio hors bornes.
  for (const [s, t] of [
    [0, 120],
    [120, 0],
    [Number.NaN, 120],
  ] as Array<[number, number]>) {
    const r = computeBoundedTempoRatio(s, t);
    assert.ok(Number.isFinite(r.playedRatio), `ratio fini pour ${s}→${t}`);
    assert.ok(r.playedRatio >= PLAYBACK_RATE_MIN && r.playedRatio <= PLAYBACK_RATE_MAX);
  }
});

test('ALC-313 : échec de démarrage capturé en motif visible, sans état « en cours » bloqué', () => {
  // Pré-conditions : les deux platines doivent être chargées, avec le message exact attendu.
  assert.equal(arrangementLaunchPrecheck({ hasA: true, hasB: true }), null, 'pré-conditions remplies');
  for (const guard of [
    { hasA: false, hasB: true },
    { hasA: true, hasB: false },
    { hasA: false, hasB: false },
  ]) {
    assert.equal(arrangementLaunchPrecheck(guard), ARRANGEMENT_LAUNCH_MISSING_DECKS);
  }
  assert.match(ARRANGEMENT_LAUNCH_MISSING_DECKS, /Chargez les deux platines A et B/);

  // Échec typique du bug « bloqué à 00:00 en silence » : `play()` refusé par le moteur audio.
  const refused = arrangementLaunchFailure(new Error('Playback refused by user agent'));
  assert.equal(refused.arrangementError, 'Playback refused by user agent', 'motif d’origine conservé');
  assert.equal(refused.arrangementScorePlaying, false, 'jamais d’état « en cours » après un échec');
  assert.equal(refused.cancelRaf, true, 'boucle de partition à annuler');

  // Motif exploitable : chaîne non vide acceptée telle quelle, sinon repli générique lisible.
  assert.equal(arrangementLaunchErrorMessage('stems non montés'), 'stems non montés');
  for (const err of [new Error('   '), new Error(''), undefined, null, 42, { message: '' }]) {
    assert.equal(arrangementLaunchErrorMessage(err), ARRANGEMENT_LAUNCH_GENERIC_ERROR);
    assert.equal(
      arrangementLaunchFailure(err).arrangementScorePlaying,
      false,
      'aucun échec ne laisse la partition « en cours » à 00:00'
    );
  }
});

test('ALC-315 : « Démarrage… » est TOUJOURS relâché, et un clic pendant le démarrage annule', async () => {
  // 1) Contrat de sortie de `launchArrangementScore` : l'état transitoire ne survit à AUCUNE issue
  //    (succès, erreur, dépassement du garde-fou de temps, annulation) — c'est le `finally` du store.
  assert.deepEqual(arrangementLaunchSettled(true), { starting: false, playing: true });
  for (const playing of [true, false]) {
    assert.equal(arrangementLaunchSettled(playing).starting, false, 'starting toujours libéré');
  }
  assert.equal(arrangementLaunchSettled(false).playing, false, 'un échec ne laisse jamais la lecture active');

  // 2) Un clic pendant le démarrage ou la lecture est un ORDRE D'ANNULATION — jamais ignoré.
  assert.equal(arrangementClickAction({ starting: true, playing: false }), 'cancel');
  assert.equal(arrangementClickAction({ starting: true, playing: true }), 'cancel');
  assert.equal(arrangementClickAction({ starting: false, playing: true }), 'cancel');
  assert.equal(arrangementClickAction({ starting: false, playing: false }), 'start');

  // 3) Libellés alignés sur l'état réel (jamais un libellé optimiste qui masquerait le blocage).
  //    ALC-342 : la bascule lecture/pause est explicite — PAUSE PARTITION pendant la lecture.
  assert.equal(arrangementPlaybackLabel({ starting: true, playing: false, hasScore: true }), 'Démarrage…');
  assert.equal(arrangementPlaybackLabel({ starting: false, playing: true, hasScore: true }), 'PAUSE PARTITION');
  assert.equal(arrangementPlaybackLabel({ starting: false, playing: false, hasScore: true }), 'ÉCOUTER LA PARTITION');
  //    ALC-352b : variante COMPACTE du même libellé, pour le gabarit étroit (vue de 643 px) — le
  //    mot-clé de tête est conservé, seul l'objet de la phrase est retiré.
  assert.equal(arrangementPlaybackLabelCompact({ starting: true, playing: false, hasScore: true }), 'Démarrage…');
  assert.equal(arrangementPlaybackLabelCompact({ starting: false, playing: true, hasScore: true }), 'PAUSE');
  assert.equal(arrangementPlaybackLabelCompact({ starting: false, playing: false, hasScore: true }), 'ÉCOUTER');
  assert.equal(arrangementPlaybackLabelCompact({ starting: false, playing: false, hasScore: false }), 'ÉCOUTER (ABSENTE)');
  for (const st of [
    { starting: true, playing: false, hasScore: true },
    { starting: false, playing: true, hasScore: true },
    { starting: false, playing: false, hasScore: true },
  ]) {
    const long = arrangementPlaybackLabel(st);
    const short = arrangementPlaybackLabelCompact(st);
    assert.ok(long.startsWith(short.replace(' (ABSENTE)', '')) || short.endsWith('…'), `libellé compact contenu dans le complet : ${short} / ${long}`);
  }

  // 4) Garde-fou de temps : la préparation normale passe, une préparation qui ne rend jamais la main
  //    échoue avec un motif nommant l'étape (au lieu d'un bouton figé indéfiniment).
  assert.equal(ARRANGEMENT_PREPARE_TIMEOUT_MS, 8000, '8 s demandés par le ticket');
  assert.match(arrangementPrepareTimeout('montage des stems de la platine A'), /8 s/);
  assert.equal(await withTimeout(Promise.resolve(42), 'test', 500), 42);
  const slow = new Promise<string>((resolve) => setTimeout(() => resolve('trop tard'), 80));
  await assert.rejects(
    () => withTimeout(slow, 'montage des stems de la platine A', 20),
    (err: Error) => {
      assert.match(err.message, /Préparation trop longue \(20 ms\) : montage des stems de la platine A/);
      return true;
    }
  );
});

test('ALC-315 : 165.0 BPM face à 107.3 BPM → octave ÷2 vers 82.5 BPM, ratio borné au démarrage', () => {
  const cas = computeBoundedTempoRatio(165.0, 107.3);
  assert.equal(cas.effectiveSourceBpm, 82.5, 'octave descendue : 165 ÷ 2 = 82.5 BPM');
  assert.ok(Math.abs(cas.ratio - 1.3006) < 0.001, `ratio tempo 1.3006 attendu (obtenu ${cas.ratio})`);
  assert.equal(cas.clamped, false, 'dans la fenêtre de lecture : aucun bornage nécessaire');
  // Invariant dur : le `playbackRate` posé sur la platine reste TOUJOURS dans [0.75 ; 1.35].
  for (const [a, b] of [
    [165.0, 107.3],
    [165.0, 107.0],
    [107.3, 165.0],
    [90, 190],
    [200, 100],
  ] as Array<[number, number]>) {
    const r = computeBoundedTempoRatio(a, b);
    assert.ok(
      r.playedRatio >= PLAYBACK_RATE_MIN && r.playedRatio <= PLAYBACK_RATE_MAX,
      `ratio borné pour ${a} → ${b} (obtenu ${r.playedRatio})`
    );
    assert.ok(Number.isFinite(Number(((r.playedRatio - 1) * 100).toFixed(2))), 'pitch fini pour l’IPC/UI');
  }
  // L'écart natif reste signalé (35 %) sans jamais bloquer le démarrage : avertissement, pas erreur.
  assert.ok(cas.nativeDeltaPct > TEMPO_NATIVE_WARN_PCT);
  assert.ok(cas.warning && /35/.test(cas.warning));
});
