// ALC-335 : tests `node --test` de l'EXÉCUTION AUDIBLE de l'alternance `Voix A` ↔ `Voix B` (la voix A
// prend réellement la parole au lieu que seule la voix B chante) et de l'absence de micro-coupures en
// fin de séquence (aucun relais tardif, aucune bascule de stems sèche en lecture, mutes rendus).
//
// Le store n'est pas importable hors navigateur : on rejoue donc sa BOUCLE EXACTE (le pas pur
// `callResponseStep` appliqué mesure par mesure, comme `tickCallResponse`) sur l'état de mutes réel.
// Lancement : node --import ./tests/loader.mjs --test tests/callResponseAudio.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CALL_RESPONSE,
  SEQUENCE_SOFT_RAMP_MS,
  callResponseFinalHold,
  callResponseStep,
  canArmCallResponse,
  effectiveStemRampMs,
  planVocalCallResponse,
  sequenceTeardownReset,
} from '$lib/audio/stemMix';

type Deck = 'A' | 'B';

/** Plan d'alternance réel (loi ALC-329) sur M1 → M65 : tours A/B + respiration. */
const planOfReference = () =>
  planVocalCallResponse({ startBar: 1, endBar: 65, stanzaStarts: { A: [1, 9, 33], B: [17, 41] } });

/**
 * Rejoue la boucle du store (`tickCallResponse`) sur toute l'étendue du plan et rend, pour chaque
 * mesure, la voix réellement AUDIBLE (les deux stems `vocals` ne peuvent pas chanter ensemble et une
 * respiration ne fait chanter personne). `startMutes` = état des mutes AVANT la séquence (ex. recette
 * de mashup `instA_vocB` : voix de A coupée par preset).
 */
const simulateAlternance = (plan: ReturnType<typeof planOfReference>, startMutes: Record<Deck, boolean>) => {
  const mutes: Record<Deck, boolean> = { ...startMutes };
  let speaker: Deck | null = mutes.A ? 'B' : 'A';
  let lastBar = 0;
  const audible: (Deck | null)[] = [];
  const written: boolean[] = []; // un mute a-t-il été écrit à cette mesure ? (0 = pas de bascule sèche)
  const ramps: number[] = [];
  const endBar = plan.windows[plan.windows.length - 1].endBar;

  for (let bar = 1; bar <= endBar; bar++) {
    if (bar === lastBar) {
      audible.push(mutes.A ? (mutes.B ? null : 'B') : 'A');
      written.push(false);
      ramps.push(0);
      continue;
    }
    if (bar < lastBar) {
      lastBar = bar;
      audible.push(mutes.A ? (mutes.B ? null : 'B') : 'A');
      written.push(false);
      ramps.push(0);
      continue;
    }
    lastBar = bar;
    const step = callResponseStep({
      plan,
      bar,
      currentSpeaker: speaker,
      djCut: { A: false, B: false },
      finalHold: callResponseFinalHold({ plan, bar }), // ALC-335 : phase de tenue finale
    });
    let w = false;
    if (step.handover && step.speaker) {
      if (step.closeDeck) {
        mutes[step.closeDeck] = true;
        w = true;
      }
      if (step.openVocals) {
        mutes[step.speaker] = false;
        w = true;
      }
      speaker = step.speaker;
      ramps.push(step.rampMs);
    } else {
      ramps.push(0);
    }
    written.push(w);
    audible.push(mutes.A ? (mutes.B ? null : 'B') : 'A');
  }
  return { audible, written, ramps, endBar, mutes };
};

test('ALC-335 : la voix A PREND la parole — l’alternance est réellement audible des deux côtés', () => {
  const plan = planOfReference();
  // État initial = la recette de mashup qui coupe la voix de la platine instrumentale : c'est
  // EXACTEMENT la configuration où « seule la voix B s'entendait ».
  const sim = simulateAlternance(plan, { A: true, B: false });
  const aBars = sim.audible.filter((x) => x === 'A').length;
  const bBars = sim.audible.filter((x) => x === 'B').length;

  assert.ok(aBars > 0, 'la voix A ne chante JAMAIS (régression : seule la voix B s’entend)');
  assert.ok(bBars > 0, 'la voix B ne chante jamais');
  assert.ok(
    aBars >= CALL_RESPONSE.minTurnMeasures,
    `la voix A chante trop peu (${aBars} mesures < tour minimum ${CALL_RESPONSE.minTurnMeasures})`
  );

  // L'alternance est un vrai appel-réponse : la voix audible CHANGE de côté au moins une fois.
  const order = sim.audible.filter((x, i, all) => i > 0 && x !== all[i - 1] && x !== null);
  assert.ok(
    order.includes('A') && order.includes('B'),
    `l’ordre audible ne passe pas par les deux voix : ${sim.audible.join('')}`
  );

  // ALC-335 : le relais n'est plus perdu après une RESPIRATION (cause de silence en cascade) : dès la
  // première mesure qui suit la respiration, une voix est de nouveau audible — le tour suivant est
  // bien rouvert (avant le correctif, l'état passait au chanteur à venir et sa voix ne rouvrait jamais).
  for (const w of plan.windows.filter((x) => x.kind === 'breath')) {
    const afterBreath = sim.audible.slice(w.endBar - 1, w.endBar - 1 + CALL_RESPONSE.minTurnMeasures);
    assert.ok(
      afterBreath.some((x) => x !== null),
      `plus aucune voix ne reprend après la respiration M${w.startBar}–M${w.endBar} — l’alternance se perd`
    );
  }
});

test('ALC-335 : la respiration ne vole plus le tour suivant (l’état reste sur la platine qui vient de chanter)', () => {
  const plan = planOfReference();
  const breath = plan.windows.find((w) => w.kind === 'breath');
  assert.ok(breath, 'le plan de référence doit comporter une respiration');
  // Avant le correctif, le pas renvoyait `speaker = w.speaker` (le chanteur à venir) : au tour suivant,
  // « il tient déjà la parole » était vrai et sa voix n'était jamais rouverte.
  const step = callResponseStep({
    plan,
    bar: breath!.startBar,
    currentSpeaker: 'A',
    djCut: { A: false, B: false },
  });
  assert.equal(step.handover, true);
  assert.equal(step.openVocals, false, 'une respiration ne fait chanter personne');
  assert.equal(step.closeDeck, 'A', 'la voix qui se retire est bien fermée');
  assert.equal(step.speaker, 'A', 'l’état doit rester sur la platine qui vient de chanter, pour rouvrir le suivant');
  assert.ok(step.rampMs >= 100, `rampe trop courte pour un mute différé : ${step.rampMs} ms (ALC-320)`);

  // Le tour suivant, tenu par B, déclenche donc un VRAI échange et rouvre la voix de B.
  const next = callResponseStep({
    plan,
    bar: breath!.endBar,
    currentSpeaker: step.speaker,
    djCut: { A: false, B: false },
  });
  assert.equal(next.handover, true, 'le tour suivant doit être un vrai échange (voix rouverte)');
  assert.equal(next.speaker, 'B');
  assert.equal(next.openVocals, true, 'la voix de B doit être OUVERTE (avant le correctif : jamais rouverte)');
});

test('ALC-335 : fin de séquence — plus aucun relais dans les dernières mesures (aucune coupure finale)', () => {
  const plan = planOfReference();
  const endBar = plan.windows[plan.windows.length - 1].endBar;
  const hold = CALL_RESPONSE.finalHoldMeasures;

  assert.equal(callResponseFinalHold({ plan, bar: endBar }), true);
  assert.equal(callResponseFinalHold({ plan, bar: endBar - hold }), true, 'la tenue commence dans les N dernières mesures');
  assert.equal(callResponseFinalHold({ plan, bar: endBar - hold - 1 }), false, 'au-delà, l’alternance vit normalement');
  assert.equal(callResponseFinalHold({ plan, bar: 1 }), false);
  assert.equal(callResponseFinalHold({ plan: null, bar: endBar }), false, 'sans plan, aucune tenue');
  assert.equal(callResponseFinalHold({ plan, bar: endBar, holdMeasures: 1 }), true, 'seuil paramétrable');

  // Le pas PUR en tenue finale : aucune fermeture, aucune ouverture, même dans une fenêtre de
  // RESPIRATION (c'est là que la voix encore audible se faisait couper juste avant la fin).
  const breathLast = plan.windows[plan.windows.length - 1].kind === 'breath';
  const step = callResponseStep({
    plan,
    bar: endBar,
    currentSpeaker: 'B',
    djCut: { A: false, B: false },
    finalHold: true,
  });
  assert.equal(step.handover, false, `aucun échange en fin de séquence (fenêtre finale : ${breathLast ? 'respiration' : 'tour'})`);
  assert.equal(step.closeDeck, null, 'aucune voix coupée en fin de séquence');
  assert.equal(step.openVocals, false);
  assert.equal(step.speaker, 'B', 'le tour en cours est tenu jusqu’au bout');

  // Preuve par la boucle complète : AUCUNE écriture de mute dans les dernières mesures.
  const sim = simulateAlternance(plan, { A: true, B: false });
  const tail = sim.written.slice(-CALL_RESPONSE.finalHoldMeasures);
  assert.deepEqual(tail, tail.map(() => false), 'une bascule de voix survient encore dans les dernières mesures');
  // Et la voix audible au dernier échantillon n'est ni coupée ni remplacée par du silence.
  assert.notEqual(sim.audible[sim.audible.length - 1], null, 'la séquence se termine sur du silence de voix (coupure finale)');
});

test('ALC-335 : aucune bascule de stems sèche en lecture (rampe plancher) — l’arrêt garde sa bascule nette', () => {
  // Le lancement de partition applique `rampMs = 0` (rien ne joue) : à l'ARRÊT la valeur demandée est
  // conservée, mais EN LECTURE elle est remontée au plancher — c'était la porte d'une bascule sèche en
  // plein morceau (fin de partition / reprise après auto-stop), donc d'une micro-coupure.
  assert.equal(effectiveStemRampMs(0, false), 0);
  assert.equal(effectiveStemRampMs(0, true), SEQUENCE_SOFT_RAMP_MS);
  assert.ok(effectiveStemRampMs(0, true) >= 90, 'le plancher doit valoir au moins la rampe de transition du lecteur');
  assert.equal(effectiveStemRampMs(CALL_RESPONSE.handoverRampMs, true), CALL_RESPONSE.handoverRampMs, 'une rampe longue est conservée');
  assert.equal(effectiveStemRampMs(15, true), SEQUENCE_SOFT_RAMP_MS, 'une rampe trop courte est remontée');
  assert.equal(effectiveStemRampMs(0, true, 120), 120, 'plancher paramétrable');
  assert.equal(effectiveStemRampMs(Number.NaN, true), SEQUENCE_SOFT_RAMP_MS, 'valeur non finie : jamais 0 en lecture');
  assert.equal(effectiveStemRampMs(Number.NaN, false), 0);
});

test('ALC-335 : l’armement couvre la cause « seule la voix B s’entend » et respecte le geste du DJ', () => {
  const plan = planOfReference();
  // Recette de mashup : voix de A coupée par PRESET (pas par le DJ) → l’alternance DOIT s’armer, sinon
  // la voix A ne prendrait jamais la parole (c’était le défaut).
  assert.equal(
    canArmCallResponse({
      plan,
      aVocalsAvailable: true,
      bVocalsAvailable: true,
      aVocalsDjCut: false,
      bVocalsDjCut: false,
      sequenceActive: true,
    }).armed,
    true
  );
  // Le geste du DJ reste souverain : sa voix ne sera pas rouverte par l’automate.
  assert.equal(
    canArmCallResponse({
      plan,
      aVocalsAvailable: true,
      bVocalsAvailable: true,
      aVocalsDjCut: true,
      bVocalsDjCut: false,
      sequenceActive: true,
    }).armed,
    false
  );
  // Hors séquence (simple enchaînement DJ), aucune bascule automatique de voix.
  assert.equal(
    canArmCallResponse({
      plan,
      aVocalsAvailable: true,
      bVocalsAvailable: true,
      aVocalsDjCut: false,
      bVocalsDjCut: false,
      sequenceActive: false,
    }).armed,
    false
  );

  // Fin de séquence PROPRE : la loi pure d'état canonique désarme et efface le plan, donc plus aucune
  // bascule de voix ne peut être calculée (`callResponseStep` sans plan = aucun mouvement).
  const reset = sequenceTeardownReset();
  assert.equal(reset.vocalCallResponsePlan, null);
  assert.equal(reset.callResponseEnabled, false);
  const after = callResponseStep({
    plan: reset.vocalCallResponsePlan,
    bar: 1,
    currentSpeaker: 'A',
    djCut: { A: false, B: false },
    finalHold: callResponseFinalHold({ plan: reset.vocalCallResponsePlan, bar: 1 }),
  });
  assert.equal(after.handover, false);
  assert.equal(after.closeDeck, null);
});
