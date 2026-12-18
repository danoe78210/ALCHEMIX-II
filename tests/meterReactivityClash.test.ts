// ALC-326 : tests `node --test` de la réactivité VISUELLE des galvanomètres (échelle musicale),
// de l'allègement renforcé sur conflit harmonique fort / montée finale, et de la lisibilité des
// transitions du Rouleau de Partition.
// Lancement : node --import ./tests/loader.mjs --test tests/meterReactivityClash.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  METER_FLOOR_DB,
  METER_LEGACY_FLOOR_DB,
  METER_REST_DB,
  NEEDLE_MIN_DEG,
  NEEDLE_MAX_DEG,
  NEEDLE_DEG_PER_DB,
  meterRestState,
  meterZoneForDb,
  needleAngleForDb,
  needleTravelDeg,
} from '$lib/utils/meterLevels';
import {
  CHAPTER_TRANSITION_LABELS,
  CLASH_VOCAL_DEEPEN,
  FINAL_BUILD_PROGRESS,
  HARMONIC_CLASH_FACTOR,
  HARMONIC_TENSION_FACTOR,
  OTHER_COST_MIN_FACTOR,
  chapterTransitionKind,
  clashOtherFactor,
  mashupClashVerdict,
  modifiedStemGain,
  sequenceTeardownReset,
} from '$lib/audio/stemMix';

test('ALC-326 : l’aiguille bouge vraiment — l’échelle couvre une fenêtre MUSICALE', () => {
  // ① Le défaut observé : l'ancien plancher (-20 dBFS) servait de butée gauche ET de plancher
  //    d'affichage, donc une musique à niveau modéré (RMS -24…-18) était écrasée sur la butée.
  assert.equal(METER_REST_DB, -40, 'butée gauche = plancher musical, plus -20');
  assert.equal(METER_LEGACY_FLOOR_DB, -20, 'ancien plancher conservé pour mémoire');
  // ② Un passage CALME (-24 dBFS) ne colle plus à la butée : il est visiblement engagé sur l'échelle.
  assert.ok(
    needleTravelDeg(METER_REST_DB, -24) > 18,
    `un passage calme quitte la butée (${needleTravelDeg(METER_REST_DB, -24).toFixed(1)}°)`
  );
  // ③ Un passage FORT (-9 dBFS) est nettement plus haut dans l'échelle : le balayage calme→fort est
  //    très visible (c'est ce qui manquait : « aiguilles quasi immobiles pendant la lecture »).
  const swing = needleTravelDeg(-24, -9);
  assert.ok(swing > 15, `balayage calme → fort bien visible (${swing.toFixed(1)}°)`);
  // ④ Sensibilité constante et documentée : ~1,38°/dB sur 45 dB (chaque dB du programme s'entend à l'œil).
  assert.ok(Math.abs(NEEDLE_DEG_PER_DB - (NEEDLE_MAX_DEG - NEEDLE_MIN_DEG) / 45) < 1e-9);
  assert.ok(Math.abs(needleTravelDeg(-20, -10) - 10 * NEEDLE_DEG_PER_DB) < 0.6, 'linéarité en dB');
  // ⑤ Niveaux hors échelle : bornés des deux côtés, jamais de rotation invalide.
  assert.equal(needleAngleForDb(METER_REST_DB - 20), NEEDLE_MIN_DEG);
  assert.equal(needleAngleForDb(Number.NaN), NEEDLE_MIN_DEG);
  assert.equal(needleAngleForDb(99), NEEDLE_MAX_DEG);
  // ⑥ Repos : l'aiguille revient RÉELLEMENT en butée gauche (valeur du repos = butée de l'échelle).
  const rest = meterRestState();
  assert.equal(rest.displayDb, METER_REST_DB);
  assert.equal(rest.angle, NEEDLE_MIN_DEG, 'butée gauche exacte au repos');
  assert.equal(needleAngleForDb(METER_FLOOR_DB), NEEDLE_MIN_DEG);
});

test('ALC-326 : zones d’échelle pour colorer l’aiguille et l’arc', () => {
  assert.equal(meterZoneForDb(-45), 'quiet');
  assert.equal(meterZoneForDb(-30), 'nominal');
  assert.equal(meterZoneForDb(-18), 'nominal');
  assert.equal(meterZoneForDb(-9), 'hot');
  assert.equal(meterZoneForDb(-1), 'hot', 'juste sous la pleine échelle : zone chaude, pas de saturation');
  assert.equal(meterZoneForDb(0), 'clip');
  assert.equal(meterZoneForDb(3), 'clip');
  assert.equal(meterZoneForDb(Number.NaN), 'quiet', 'entrée corrompue → zone calme, jamais d’exception');
  // La zone « nominal » est bien celle de la musique : c'est elle qui doit occuper le centre de l'échelle.
  assert.ok(needleAngleForDb(-18) > NEEDLE_MIN_DEG + 0.4 * (NEEDLE_MAX_DEG - NEEDLE_MIN_DEG), 'nominal au centre');
});

test('ALC-326 : conflit harmonique franc — allègement renforcé sous le chant et plafonné en montée', () => {
  // ① Cas réel du ticket : 8A vs 11B (3 quintes hors relatif) → conflit franc.
  const greensleeves = mashupClashVerdict({ camelotA: '8A', camelotB: '11B', bpmA: 96, bpmB: 100 });
  assert.equal(greensleeves.severity, 'clash', '8A vs 11B = conflit harmonique');
  assert.equal(greensleeves.factor, HARMONIC_CLASH_FACTOR, `facteur de base (${greensleeves.factor})`);
  // ② Sans voix active, ni montée : facteur de base.
  assert.equal(clashOtherFactor({ severity: 'clash' }), HARMONIC_CLASH_FACTOR);
  // ③ Voix réellement active sous le conflit → on creuse davantage (place du chant).
  const withVoice = clashOtherFactor({ severity: 'clash', vocalActive: true });
  assert.equal(withVoice, Math.round(HARMONIC_CLASH_FACTOR * CLASH_VOCAL_DEEPEN * 10000) / 10000);
  assert.ok(withVoice < HARMONIC_CLASH_FACTOR, 'la voix creuse l’allègement');
  // ④ Montée finale (dernier quart) → empilement plafonné au plancher commun, voix active ou non.
  const finalBuild = clashOtherFactor({ severity: 'clash', vocalActive: true, sequenceProgress: FINAL_BUILD_PROGRESS });
  assert.equal(finalBuild, OTHER_COST_MIN_FACTOR, 'montée finale → plancher, jamais d’empilement');
  assert.equal(clashOtherFactor({ severity: 'clash', sequenceProgress: 0.99 }), OTHER_COST_MIN_FACTOR);
  assert.ok(
    clashOtherFactor({ severity: 'clash', vocalActive: true, sequenceProgress: FINAL_BUILD_PROGRESS - 0.01 }) >=
      OTHER_COST_MIN_FACTOR,
    'juste avant la montée : facteur du verdict, pas le plancher'
  );
  // ⑤ Tension : allègement plus doux, mais même logique (voix puis plancher en montée).
  assert.equal(clashOtherFactor({ severity: 'tension' }), HARMONIC_TENSION_FACTOR);
  assert.ok(clashOtherFactor({ severity: 'tension', vocalActive: true }) < HARMONIC_TENSION_FACTOR);
  assert.equal(clashOtherFactor({ severity: 'tension', sequenceProgress: 1 }), OTHER_COST_MIN_FACTOR);
  // ⑥ Aucun conflit : MIX NOMINAL, aucune modulation ni en montée ni sous la voix.
  assert.equal(clashOtherFactor({ severity: 'none' }), 1);
  assert.equal(clashOtherFactor({ severity: 'none', vocalActive: true, sequenceProgress: 1 }), 1);
  // ⑦ Bornes : jamais sous le plancher, jamais au-dessus de 1, entrées corrompues inoffensives.
  for (const f of [
    clashOtherFactor({ severity: 'clash' }),
    clashOtherFactor({ severity: 'clash', vocalActive: true, sequenceProgress: 2 }),
    clashOtherFactor({ severity: 'tension', sequenceProgress: Number.NaN }),
  ]) {
    assert.ok(f >= OTHER_COST_MIN_FACTOR && f <= 1, `facteur borné (${f})`);
  }
  // ⑧ drums / bass / vocals ne sont JAMAIS allégés : seul `other` reçoit le facteur.
  const mod = { factor: clashOtherFactor({ severity: 'clash', sequenceProgress: 1 }) };
  assert.equal(modifiedStemGain('drums', false, 1, mod), 1);
  assert.equal(modifiedStemGain('bass', false, 1, mod), 1);
  assert.equal(modifiedStemGain('vocals', false, 1, mod), 1);
  assert.ok(modifiedStemGain('other', false, 1, mod) <= OTHER_COST_MIN_FACTOR + 1e-9);
  // ⑨ Les mutes manuels du DJ restent rois, même en conflit franc et en montée finale.
  assert.equal(modifiedStemGain('other', true, 1, mod), 0, 'mute manuel jamais rouvert');
  assert.equal(modifiedStemGain('drums', true, 1, mod), 0);
});

test('ALC-326 : transitions des chapitres lisibles et sans coupure sèche', () => {
  const chapters = [
    { kind: 'intro', instrumental: true },
    { kind: 'vocal', instrumental: false },
    { kind: 'respiration', instrumental: true },
    { kind: 'chorus', instrumental: false },
    { kind: 'outro', instrumental: true },
  ];
  assert.equal(chapterTransitionKind(chapters, 0), 'open', 'entrée du programme');
  assert.equal(chapterTransitionKind(chapters, 1), 'fade', 'fondu doux vers l’entrée voix');
  assert.equal(chapterTransitionKind(chapters, 2), 'breath', 'respiration : voix coupée en fondu');
  assert.equal(chapterTransitionKind(chapters, 3), 'fade', 'retour du chant en fondu');
  assert.equal(chapterTransitionKind(chapters, 4), 'close', 'sortie de programme');
  // Jamais de « coupure sèche » : toute transition a un libellé de fondu documenté.
  for (const k of ['open', 'fade', 'breath', 'close'] as const) {
    assert.ok(CHAPTER_TRANSITION_LABELS[k].length > 0, `libellé de transition ${k}`);
  }
  assert.match(CHAPTER_TRANSITION_LABELS.fade, /fondu/);
  assert.match(CHAPTER_TRANSITION_LABELS.breath, /fondu/);
  // Hors bornes / liste vide : repli neutre, aucune exception.
  assert.equal(chapterTransitionKind([], 0), 'fade');
  assert.equal(chapterTransitionKind(chapters, -1), 'fade');
  assert.equal(chapterTransitionKind(chapters, 9), 'fade');
  // Un chapitre isolé est à la fois ouverture et fermeture : l'ouverture prime (aucune ambiguïté UI).
  assert.equal(chapterTransitionKind([{ kind: 'intro' }], 0), 'open');
  // ⑩ Fin de séquence : état canonique inchangé (aucun résidu, réverbération au nominal, aucun mute).
  const reset = sequenceTeardownReset({ reverbWet: 0.1 });
  assert.equal(reset.playing, false);
  assert.equal(reset.contextualDuckActive, false);
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} });
  assert.ok(reset.reverbWet > 0, 'jamais d’asséchement au repos');
});
