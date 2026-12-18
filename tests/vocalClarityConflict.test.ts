// ALC-331 : tests `node --test` de la CLARTÉ de la voix du Deck B (le lissage ne doit jamais
// assourdir), de la compensation d'étirement temporel bornée, de la COUPE de l'instrumental de la
// platine SECONDAIRE sur conflit harmonique franc (8A vs 11B) avec priorité au geste du DJ, de
// l'auto-armement de l'alternance et de la remise à zéro en fin de séquence.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalClarityConflict.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DICTION_STRETCH,
  OTHER_COST_MIN_FACTOR,
  SECONDARY_OTHER_DEEPEN,
  STEM_VOCAL_LOWPASS_HZ,
  VOCAL_POLISH,
  canArmCallResponse,
  dictionStretchCompensationDb,
  mashupClashVerdict,
  modifiedStemGain,
  planVocalCallResponse,
  secondaryInstrumentalPolicy,
  sequenceTeardownReset,
  vocalClarityGuard,
  vocalPolishSpec,
} from '$lib/audio/stemMix';

test('ALC-331 : la voix du Deck B n’est JAMAIS assourdie par le lissage (garde-fou de clarté)', () => {
  // Le défaut signalé : quatre bandes atténuatrices empilées (passe-bas 9,5 kHz, air −1,5 dB,
  // nasal −1,5 dB, artefacts −1,0 dB) rendaient la voix sourde.
  assert.ok(VOCAL_POLISH.softLowPassHz >= 10000, `passe-bas encore trop bas : ${VOCAL_POLISH.softLowPassHz}`);
  assert.ok(VOCAL_POLISH.softLowPassHz < STEM_VOCAL_LOWPASS_HZ, 'le lissage doit rester un lissage (sous le nominal)');
  assert.ok(VOCAL_POLISH.airBoostDb >= 0, 'l’air ne doit plus être atténué');

  const spec = vocalPolishSpec('vocal', true, true);
  assert.ok(spec);
  const guard = vocalClarityGuard(spec!);
  assert.equal(guard.dulling, false, guard.reason);
  assert.ok(guard.articulationDb > 0, `bande d’articulation atténuée : ${guard.articulationDb} dB`);
  assert.ok(guard.airDb > 0, `bande d’air atténuée : ${guard.airDb} dB`);
  assert.ok(guard.reason.includes('clarté préservée'));

  // Contrat vaut aussi SANS étirement, avec un très fort étirement, et au plancher de présence.
  for (const rate of [1, 1.2, 0.85, 0.5]) {
    const s = vocalPolishSpec('vocal', true, true, rate);
    assert.ok(s);
    assert.equal(vocalClarityGuard(s!).dulling, false, `assourdissement à ${rate}×`);
    assert.ok(s!.presenceGainDb <= VOCAL_POLISH.presenceBoostDbMax, 'présence jamais au-delà du plafond');
  }
});

test('ALC-331 : étirement temporel — compensation nulle tant que la diction est intacte, bornée ensuite', () => {
  assert.equal(dictionStretchCompensationDb(1), 0, 'aucune correction sur un vocal joué à son tempo');
  assert.equal(dictionStretchCompensationDb(undefined), 0);
  assert.equal(dictionStretchCompensationDb(0), 0, 'entrée dégénérée inoffensive');
  assert.equal(dictionStretchCompensationDb(1 + DICTION_STRETCH.deadbandRatio / 2), 0, 'zone morte respectée');
  assert.equal(dictionStretchCompensationDb(1 - DICTION_STRETCH.deadbandRatio / 2), 0);
  // Au-delà de la zone morte : compensation positive (au prorata), toujours PLAFONNÉE.
  const modere = dictionStretchCompensationDb(1.1);
  assert.ok(modere > 0 && modere <= DICTION_STRETCH.maxBoostDb);
  assert.equal(dictionStretchCompensationDb(1.5), DICTION_STRETCH.maxBoostDb, 'plafond atteint');
  assert.equal(dictionStretchCompensationDb(0.6), DICTION_STRETCH.maxBoostDb, 'symétrique au ralenti');
  // La compensation se retrouve dans la présence, sans jamais franchir le plafond.
  const fort = vocalPolishSpec('vocal', true, true, 1.3);
  assert.ok(fort);
  assert.ok(fort!.presenceGainDb > VOCAL_POLISH.presenceBoostDb);
  assert.ok(fort!.presenceGainDb <= VOCAL_POLISH.presenceBoostDbMax);
});

test('ALC-331 : sur conflit franc (8A vs 11B), l’instrumental de la platine SECONDAIRE est coupé', () => {
  // Signal RÉEL : le verdict du duo 8A × 11B est bien un conflit franc (3 quintes hors voisinage).
  const clash = mashupClashVerdict({ camelotA: '8A', camelotB: '11B', bpmA: 120, bpmB: 120 });
  assert.equal(clash.severity, 'clash');
  assert.equal(clash.ring, 3);

  const policy = secondaryInstrumentalPolicy({ severity: clash.severity });
  assert.equal(policy.cutOther, true, 'l’accompagnement secondaire est coupé sur un conflit franc');
  assert.equal(policy.blocked, false);
  assert.ok(policy.factor <= OTHER_COST_MIN_FACTOR, `facteur hors plancher : ${policy.factor}`);
  assert.ok(policy.reason.includes('coupé'));

  // Une simple tension CREUSE sans couper.
  const tension = secondaryInstrumentalPolicy({ severity: 'tension' });
  assert.equal(tension.cutOther, false);
  assert.ok(tension.factor < 1 && tension.factor >= OTHER_COST_MIN_FACTOR);
  assert.ok(tension.factor < 0.65, `la platine secondaire doit être creusée plus fort (×${SECONDARY_OTHER_DEEPEN})`);

  // Aucun conflit : rien n’est touché.
  const none = secondaryInstrumentalPolicy({ severity: 'none' });
  assert.equal(none.cutOther, false);
  assert.equal(none.factor, 1);

  // Le geste du DJ prime : `other` coupé à la main → AUCUNE automatisation.
  const dj = secondaryInstrumentalPolicy({ severity: 'clash', djOverrideOther: true });
  assert.equal(dj.blocked, true);
  assert.equal(dj.cutOther, false);
  assert.equal(dj.factor, 1, 'aucune modulation sur un stem coupé par le DJ');

  // Et la loi de gain confirme que l’allègement ne touche QUE `other` :
  // drums / bass / vocals gardent leur gain nominal, même avec un facteur écrasé.
  assert.equal(modifiedStemGain('drums', false, 1, { factor: 0.2 }), 1);
  assert.equal(modifiedStemGain('bass', false, 1, { factor: 0.2 }), 1);
  assert.equal(modifiedStemGain('vocals', false, 1, { factor: 0.2 }), 1);
  assert.ok(modifiedStemGain('other', false, 1, { factor: 0.2 }) < 1, 'seul `other` est allégé');
});

test('ALC-331/335 : l’alternance s’arme toute seule sur une séquence à deux voix exploitables — et jamais sinon', () => {
  const plan = planVocalCallResponse({ startBar: 1, endBar: 65, stanzaStarts: { A: [1, 17, 33], B: [9, 25, 41] } });
  const base = {
    plan,
    aVocalsAvailable: true,
    bVocalsAvailable: true,
    aVocalsDjCut: false,
    bVocalsDjCut: false,
    sequenceActive: true,
  };
  const armed = canArmCallResponse(base);
  assert.equal(armed.armed, true, armed.reason);
  assert.ok(armed.reason.includes('deux voix exploitables'));

  // ALC-335 : LE cas qui bloquait la voix A — la recette de mashup coupe la voix de la platine
  // instrumentale (`instA_vocB`) : ce N’EST PAS un geste du DJ, donc l’alternance DOIT s’armer et
  // rouvrir la voix A à son tour. La loi ne regarde plus « les deux voix audibles ».
  assert.equal(
    canArmCallResponse({ ...base, aVocalsPresetMuted: true } as typeof base).armed,
    true,
    'un mute posé par preset ne doit plus interdire l’armement (c’était la cause « seule la voix B s’entend »)'
  );

  // Jamais sans plan, ni avec une seule voix exploitable, ni si une voix a été coupée À LA MAIN
  // (geste du DJ : l’automate ne rouvre pas un stem fermé par le DJ, cf. ALC-328/331).
  assert.equal(canArmCallResponse({ ...base, plan: null }).armed, false);
  assert.equal(canArmCallResponse({ ...base, plan: { ...plan, alternations: 0, handoverBars: [] } }).armed, false);
  assert.equal(canArmCallResponse({ ...base, bVocalsAvailable: false }).armed, false);
  assert.equal(canArmCallResponse({ ...base, aVocalsDjCut: true }).armed, false);
  assert.equal(canArmCallResponse({ ...base, bVocalsDjCut: true }).armed, false);
  assert.ok(canArmCallResponse({ ...base, aVocalsDjCut: true }).reason.includes('à la main'));
  // ALC-335 : l’automatisme ne concerne QUE le mashup/la partition — un simple enchaînement DJ garde
  // ses deux voix intactes (aucune bascule automatique de voix).
  assert.equal(canArmCallResponse({ ...base, sequenceActive: false }).armed, false);
  assert.ok(canArmCallResponse({ ...base, sequenceActive: false }).reason.includes('aucune séquence'));
});

test('ALC-331 : fin de séquence — l’état canonique remet aussi l’alternance à zéro', () => {
  const reset = sequenceTeardownReset({ reverbWet: 0.04 });
  assert.equal(reset.callResponseEnabled, false, 'l’alternance doit être désarmée en fin de séquence');
  assert.equal(reset.vocalCallResponsePlan, null, 'plus aucun plan d’alternance hors séquence');
  // Non-régression : l’état canonique continue de relâcher tout le reste (ALC-323/324/328).
  assert.equal(reset.contextualDuckActive, false);
  assert.deepEqual(reset.contextualDuckWindows, []);
  assert.deepEqual(reset.respirationComplements, []);
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} });
  assert.deepEqual(reset.djStemOverride, { A: {}, B: {} });
  assert.equal(reset.playing, false);
  assert.equal(reset.starting, false);
  assert.equal(reset.reverbWet, 0.04);
  // Deux appels donnent le même état (idempotence d’un nettoyage de fin de séquence).
  assert.deepEqual(sequenceTeardownReset({ reverbWet: 0.04 }), reset);
});
