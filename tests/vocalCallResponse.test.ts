// ALC-329 : tests `node --test` de l'alternance vocale appel-réponse (tour de parole + respirations
// instrumentales, échanges par rampes — aucun à-coup), du renfort qualité du vocal du Deck B et du
// plafond d'envoi de réverbération (« sans noyer la voix »).
// Lancement : node --import ./tests/loader.mjs --test tests/vocalCallResponse.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CALL_RESPONSE,
  STEM_VOCAL_LOWPASS_HZ,
  VOCAL_POLISH,
  callResponseHandover,
  planVocalCallResponse,
  vocalPolishSpec,
} from '$lib/audio/stemMix';

const contigu = (windows: { startBar: number; endBar: number }[]) => {
  for (let i = 0; i + 1 < windows.length; i++) {
    // Aucun recouvrement : la fin d'un créneau ne dépasse jamais le début du suivant (jamais deux
    // voix qui se chevauchent — c'est le « chevauchement confus » que l'appel-réponse supprime).
    assert.ok(
      windows[i].endBar <= windows[i + 1].startBar,
      `recouvrement détecté en ${i} : ${windows[i].endBar} > ${windows[i + 1].startBar}`
    );
    assert.ok(windows[i].endBar > windows[i].startBar, `créneau vide en ${i}`);
  }
};

test('ALC-329 : alternance appel-réponse — les deux voix se répondent tour à tour, sans recouvrement', () => {
  const plan = planVocalCallResponse({
    startBar: 1,
    endBar: 65,
    stanzaStarts: { A: [1, 17, 33], B: [9, 25, 41, 57] },
  });
  contigu(plan.windows);
  const vocals = plan.windows.filter((w) => w.kind === 'vocal');
  assert.ok(vocals.length >= 4, `trop peu de tours de parole : ${vocals.length}`);
  // L'alternance est RÉELLE : les tours chantés passent de A à B puis reviennent (jamais une seule
  // voix qui tient tout le morceau — le « repli rigide » que la loi interdit).
  const speakers = vocals.map((w) => w.speaker);
  assert.ok(speakers.includes('A') && speakers.includes('B'), 'les deux platines doivent chanter');
  assert.ok(plan.alternations >= 2, `alternances insuffisantes : ${plan.alternations}`);
  // Chaque tour respecte la durée minimale d'un tour de parole.
  for (const w of vocals.slice(0, -1)) {
    assert.ok(
      w.endBar - w.startBar >= CALL_RESPONSE.minTurnMeasures,
      `tour trop court (${w.endBar - w.startBar} mesures)`
    );
  }
  // Les mesures d'échange sont exactement celles où la parole change de platine.
  const expected: number[] = [];
  for (let i = 1; i < plan.windows.length; i++) {
    if (plan.windows[i].speaker !== plan.windows[i - 1].speaker) expected.push(plan.windows[i].startBar);
  }
  assert.deepEqual(plan.handoverBars, expected);
  assert.equal(plan.alternations, expected.length);
  assert.equal(plan.rampMs, CALL_RESPONSE.handoverRampMs);
  assert.ok(plan.rampMs >= 100, 'la rampe d’échange doit être assez longue pour que le mute soit différé');
});

test('ALC-329 : les respirations instrumentales séparent les tours quand la place le permet', () => {
  const plan = planVocalCallResponse({
    startBar: 1,
    endBar: 65,
    stanzaStarts: { A: [1, 5], B: [20, 40] },
  });
  contigu(plan.windows);
  const breaths = plan.windows.filter((w) => w.kind === 'breath');
  assert.ok(breaths.length >= 1, 'aucune respiration instrumentale ménagée entre deux tours');
  assert.equal(breaths[0].startBar, 5);
  assert.equal(breaths[0].endBar, 20); // la respiration occupe exactement l'attente entre les deux voix
  assert.ok(breaths[0].endBar - breaths[0].startBar >= CALL_RESPONSE.minBreathMeasures);
  // Une respiration n'est JAMAIS posée sur la fin du morceau (elle avalerait le dernier tour).
  for (const b of breaths) assert.ok(b.endBar <= 65);
  // Et elle est bien suivie par un tour de l'AUTRE platine (c'est un appel-réponse, pas un silence).
  const firstBreathIdx = plan.windows.findIndex((w) => w.kind === 'breath');
  assert.equal(plan.windows[firstBreathIdx + 1].kind, 'vocal');
  assert.notEqual(plan.windows[firstBreathIdx + 1].speaker, plan.windows[firstBreathIdx - 1].speaker);
});

test('ALC-329 : cas dégénérés — jamais d’explosion, jamais de créneau vide, jamais de boucle', () => {
  // Aucune strophe détectée : un tour par platine (alternance neutre) plutôt qu’un plan vide.
  const vide = planVocalCallResponse({ startBar: 1, endBar: 33, stanzaStarts: { A: [], B: [] } });
  assert.equal(vide.windows.length, 2);
  assert.deepEqual(vide.windows.map((w) => w.speaker), ['A', 'B']);
  assert.equal(vide.alternations, 1);
  assert.ok(vide.reason.includes('aucune strophe'));

  // Une seule platine a des strophes : l’autre garde un tour (pas d’effondrement sur une voix).
  const asym = planVocalCallResponse({ startBar: 1, endBar: 33, stanzaStarts: { A: [1, 9, 17], B: [] } });
  contigu(asym.windows);
  assert.ok(new Set(asym.windows.map((w) => w.speaker)).size === 2);

  // Portée dégénérée et entrées corrompues : sortie finie, bornée, sans créneau inversé.
  for (const args of [
    { startBar: 5, endBar: 5, stanzaStarts: {} },
    { startBar: 12, endBar: 3, stanzaStarts: { A: [NaN, -4], B: [7, 99] } },
    { startBar: 1, endBar: 9, stanzaStarts: { A: [1], B: [1] } },
  ]) {
    const p = planVocalCallResponse(args as never);
    assert.ok(Number.isFinite(p.rampMs));
    for (const w of p.windows) {
      assert.ok(Number.isFinite(w.startBar) && Number.isFinite(w.endBar));
      assert.ok(w.endBar > w.startBar, `créneau inversé : ${w.startBar} → ${w.endBar}`);
      assert.ok(w.startBar >= 1);
    }
    contigu(p.windows);
  }

  // Borne du nombre de tours : jamais un plan interminable.
  const borne = planVocalCallResponse({
    startBar: 1,
    endBar: 400,
    stanzaStarts: { A: [1, 3, 5, 7, 9, 11, 13, 15], B: [2, 4, 6, 8, 10, 12, 14, 16] },
    maxTurns: 3,
  });
  assert.ok(borne.windows.length <= 3);
});

test('ALC-329 : échange par rampes, jamais une coupure sèche — et le geste du DJ prime', () => {
  const normal = callResponseHandover({ from: 'A', to: 'B' });
  assert.equal(normal.blocked, false);
  assert.equal(normal.openDeck, 'B');
  assert.equal(normal.closeDeck, 'A');
  assert.equal(normal.rampMs, CALL_RESPONSE.handoverRampMs);
  assert.ok(normal.rampMs > 0, 'jamais une bascule instantanée');
  assert.equal(normal.deferredMute, true, 'la sortie doit être assez longue pour un mute différé');

  // La voix cible a été coupée À LA MAIN par le DJ : l’échange est abandonné (aucune réouverture).
  const bloque = callResponseHandover({ from: 'A', to: 'B', targetVocalsDjCut: true });
  assert.equal(bloque.blocked, true);
  assert.equal(bloque.rampMs, 0);
  assert.equal(bloque.deferredMute, false);
  assert.ok(bloque.reason.toLowerCase().includes('dj'));

  // Premier échange (aucune voix active au départ) : rien à fermer.
  assert.equal(callResponseHandover({ to: 'B' }).closeDeck, null);
});

test('ALC-329 : renfort qualité du vocal du Deck B — bandes hors du corps de la voix, envoi borné', () => {
  // Mode renforcé : creux nasal et shelf d’air posés, tous deux ATTÉNUATIFS et discrets.
  const fort = vocalPolishSpec('vocal', true, true);
  assert.ok(fort);
  assert.ok(fort!.nasalGainDb < 0 && fort!.nasalGainDb >= -3, `creux nasal hors bornes : ${fort!.nasalGainDb}`);
  // ALC-331 : la bande d'air est une BOSSE bornée (l'atténuation étouffait la diction) — la clarté
  // est désormais garantie par construction (`vocalClarityGuard`).
  assert.ok(fort!.airGainDb >= 0 && fort!.airGainDb <= VOCAL_POLISH.airBoostDb, `bosse d’air hors bornes : ${fort!.airGainDb}`);
  // Équilibre spectral sans ternir : les bandes travaillent AU-DESSUS du corps de la voix.
  assert.ok(fort!.nasalNotchHz >= 1200 && fort!.nasalNotchHz <= 3000, 'creux nasal dans la zone de dureté, pas dans le timbre');
  assert.ok(fort!.airShelfHz >= 7000, 'shelf d’air réservé au métal/sibilances');
  // « Sans noyer la voix » : le surcroît d’envoi ne dépasse jamais le plafond et reste modéré.
  assert.ok(fort!.reverbSendFactor <= VOCAL_POLISH.reverbSendFactorMax);
  assert.equal(fort!.sendWithinCeiling, true);
  assert.ok(fort!.reverbSendFactor > 1 && fort!.reverbSendFactor <= 2);

  // Mode simple (ALC-328) : aucune bande de renfort — seuls le passe-bas doux et l’envoi s’appliquent.
  const simple = vocalPolishSpec('vocal', true, false);
  assert.ok(simple);
  assert.equal(simple!.nasalGainDb, 0);
  assert.equal(simple!.airGainDb, 0);
  assert.equal(simple!.targetLowPassHz, VOCAL_POLISH.softLowPassHz);

  // Désactivé : retour EXACT au nominal, aucune bande résiduelle (même en mode renforcé).
  for (const reinforced of [false, true]) {
    const off = vocalPolishSpec('vocal', false, reinforced);
    assert.ok(off);
    assert.equal(off!.targetLowPassHz, STEM_VOCAL_LOWPASS_HZ);
    assert.equal(off!.reverbSendFactor, 1);
    assert.equal(off!.nasalGainDb, 0);
    assert.equal(off!.airGainDb, 0);
    assert.equal(off!.sendWithinCeiling, true);
  }

  // Hors rôle `'vocal'` : toujours aucune spec (une platine instrumentale n’est jamais lissée).
  assert.equal(vocalPolishSpec('ost-instrumental', true, true), null);
});
