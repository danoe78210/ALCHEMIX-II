// ALC-330 : tests `node --test` de l'EXÉCUTION de l'alternance appel-réponse pendant la lecture
// (pas d'exécution à une mesure, idempotence, jamais de coupure sèche), de son ALIGNEMENT STRICT sur
// les repères du Rouleau, et de la netteté du vocal du Deck B (artefacts de séparation + présence
// plafonnée).
// Lancement : node --import ./tests/loader.mjs --test tests/callResponseExecution.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CALL_RESPONSE,
  VOCAL_POLISH,
  alignCallResponseToMarkers,
  callResponseFollowsRows,
  callResponseStep,
  nextCallResponseEvent,
  planVocalCallResponse,
  vocalPolishSpec,
} from '$lib/audio/stemMix';

const plan = () =>
  planVocalCallResponse({
    startBar: 1,
    endBar: 65,
    stanzaStarts: { A: [1, 17, 33], B: [9, 25, 41, 57] },
  });

test('ALC-330 : le pas d’exécution change de voix EXACTEMENT aux mesures du plan (et pas avant)', () => {
  const p = plan();
  // Pendant le premier tour (A), l'automate n'a rien à faire : aucun échange demandé.
  for (const bar of [1, 5, 8]) {
    const s = callResponseStep({ plan: p, bar, currentSpeaker: 'A' });
    assert.equal(s.handover, false, `échange prématuré à M${bar}`);
    assert.equal(s.speaker, 'A');
    assert.equal(s.rampMs, 0);
  }
  // À la mesure d'échange (9), l'automate bascule vers B — par rampe, jamais instantanément.
  const at = callResponseStep({ plan: p, bar: 9, currentSpeaker: 'A' });
  assert.equal(at.handover, true);
  assert.equal(at.speaker, 'B');
  assert.equal(at.openVocals, true, 'un tour de PAROLE ouvre la voix du nouveau locuteur');
  assert.equal(at.closeDeck, 'A');
  assert.equal(at.rampMs, CALL_RESPONSE.handoverRampMs);
  assert.ok(at.rampMs >= 100, 'rampe assez longue pour un mute DIFFÉRÉ — aucune coupure sèche');
  // Idempotence : une fois B en place, plus aucun échange (le tick de position repasse souvent).
  const again = callResponseStep({ plan: p, bar: 12, currentSpeaker: 'B' });
  assert.equal(again.handover, false);
  assert.equal(again.rampMs, 0);
});

test('ALC-330 : une respiration ne fait chanter PERSONNE (accompagnement seul) puis rouvre', () => {
  const breathy = planVocalCallResponse({ startBar: 1, endBar: 65, stanzaStarts: { A: [1, 5], B: [20, 40] } });
  const idx = breathy.windows.findIndex((w) => w.kind === 'breath');
  assert.ok(idx > 0, 'le plan testé doit contenir une respiration');
  const b = breathy.windows[idx];
  const step = callResponseStep({ plan: breathy, bar: b.startBar, currentSpeaker: breathy.windows[idx - 1].speaker });
  assert.equal(step.handover, true);
  assert.equal(step.openVocals, false, 'pendant la respiration, aucune voix ne s’ouvre');
  assert.notEqual(step.closeDeck, null, 'la voix courante se retire (par rampe)');
  assert.ok(step.rampMs >= 100);
  assert.ok(step.reason.includes('respiration'));
  // Le tour suivant rouvre la voix (celle de l'autre platine).
  const after = callResponseStep({ plan: breathy, bar: b.endBar, currentSpeaker: breathy.windows[idx - 1].speaker });
  assert.equal(after.openVocals, true);
  assert.equal(after.speaker, breathy.windows[idx + 1].speaker);
});

test('ALC-330 : le geste du DJ prime — un tour dont la voix est coupée à la main est sauté', () => {
  const p = plan();
  const blocked = callResponseStep({ plan: p, bar: 9, currentSpeaker: 'A', djCut: { B: true } });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.handover, false);
  assert.equal(blocked.speaker, 'A', 'la voix courante reste en place, aucune réouverture forcée');
  assert.equal(blocked.openVocals, false);
  assert.ok(blocked.reason.includes('DJ'));

  // Plan absent / dégénéré : jamais d'exception, jamais d'échange.
  for (const bar of [0, 1, -5, NaN]) {
    const s = callResponseStep({ plan: null, bar, currentSpeaker: 'A' });
    assert.equal(s.handover, false);
    assert.equal(s.window, null);
  }
});

test('ALC-330 : alignement strict sur les repères du Rouleau (±1 mesure) et verdict', () => {
  // Un plan dont une borne tombe entre deux repères (16 au lieu de 17) est recalé sur le repère.
  const off = planVocalCallResponse({
    startBar: 1,
    endBar: 65,
    stanzaStarts: { A: [1, 17, 33], B: [9, 25, 41, 57] },
  });
  const shifted = { ...off, windows: off.windows.map((w, i) => (i === 2 ? { ...w, startBar: w.startBar - 1 } : w)) };
  const markers = [1, 9, 17, 25, 33, 41, 49, 57];
  const aligned = alignCallResponseToMarkers(shifted, markers, CALL_RESPONSE.markerToleranceMeasures);
  const verdict = callResponseFollowsRows(aligned, markers);
  assert.equal(verdict.aligned, true, `échanges hors repères : ${verdict.unaligned.join(', ')}`);
  // Toutes les bornes restent ordonnées et les créneaux non vides (aucune régression par le recalage).
  for (let i = 1; i < aligned.windows.length; i++) {
    assert.ok(aligned.windows[i].startBar >= aligned.windows[i - 1].endBar, 'recouvrement après recalage');
    assert.ok(aligned.windows[i].endBar > aligned.windows[i].startBar, 'créneau vide après recalage');
  }
  // Sans repères (aucune partition chargée), le plan est rendu tel quel — jamais de plantage.
  assert.deepEqual(alignCallResponseToMarkers(off, [], 1).handoverBars, off.handoverBars);

  // Prochain événement : strictement après la mesure demandée.
  const ev = nextCallResponseEvent(aligned, 1);
  assert.ok(ev && ev.bar > 1);
  assert.equal(nextCallResponseEvent(aligned, 10_000), null);
  assert.equal(nextCallResponseEvent(null, 3), null);
});

test('ALC-330 : netteté du vocal — artefacts de séparation creusés, présence PLAFONNÉE', () => {
  const on = vocalPolishSpec('vocal', true, true);
  assert.ok(on);
  // Creux des artefacts d'étirement/séparation : atténuatif, discret, dans la bande du « bruit musical ».
  assert.ok(on!.artifactGainDb <= 0 && on!.artifactGainDb >= -2, `creux d’artefacts hors bornes : ${on!.artifactGainDb}`);
  assert.ok(on!.artifactNotchHz >= 4000 && on!.artifactNotchHz <= 6500, 'bande des artefacts HTDemucs');
  // Présence : BOSSE positive mais plafonnée — la netteté ne devient jamais une dureté.
  assert.ok(on!.presenceGainDb >= 0 && on!.presenceGainDb <= VOCAL_POLISH.presenceBoostDbMax);
  assert.equal(on!.presenceWithinCeiling, true);
  assert.ok(on!.presenceHz >= 1800 && on!.presenceHz <= 4000, 'zone d’intelligibilité de la voix');
  assert.ok(on!.presenceGainDb <= VOCAL_POLISH.presenceBoostDbMax, 'présence jamais au-delà du plafond');
  // Réverbération toujours bornée (« sans noyer la voix »).
  assert.equal(on!.sendWithinCeiling, true);

  // Hors mode renforcé : aucune bande ajoutée (le simple lissage d’ALC-328 reste inchangé).
  const simple = vocalPolishSpec('vocal', true, false);
  assert.ok(simple);
  assert.equal(simple!.artifactGainDb, 0);
  assert.equal(simple!.presenceGainDb, 0);

  // Désactivé : retour EXACT au nominal, aucune bande résiduelle, même en mode renforcé.
  for (const reinforced of [false, true]) {
    const off = vocalPolishSpec('vocal', false, reinforced);
    assert.ok(off);
    assert.equal(off!.artifactGainDb, 0);
    assert.equal(off!.presenceGainDb, 0);
    assert.equal(off!.targetLowPassHz, on!.nominalLowPassHz);
  }

  // Hors rôle `'vocal'` : toujours aucune spec.
  assert.equal(vocalPolishSpec('ost-instrumental', true, true), null);
});
