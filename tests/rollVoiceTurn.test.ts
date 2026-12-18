// ALC-334 : tests `node --test` de l'ALTERNANCE `Voix A` ↔ `Voix B` sur le Rouleau de Partition —
// libellé de voix explicite par platine, tour de parole lu dans le plan RÉELLEMENT exécuté (donc
// jamais verrouillé sur `Voix B`), respirations nommées, et remise à zéro propre en fin de séquence.
// Lancement : node --import ./tests/loader.mjs --test tests/rollVoiceTurn.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planVocalCallResponse, sequenceTeardownReset } from '$lib/audio/stemMix';
import {
  VOICE_TURN_LABELS,
  alternationSummary,
  formatDeckStemsSummary,
  formatRollCommentary,
  voiceLabelFor,
  voiceTurnLabelAtBar,
} from '$lib/utils/rollDisplay';

/** Plan d'alternance réel (même loi que l'audio — ALC-329), sur M1 → M65 : tours A et B + respiration. */
const planOfReference = () =>
  planVocalCallResponse({ startBar: 1, endBar: 65, stanzaStarts: { A: [1, 9, 33], B: [17, 41] } });

test('ALC-334 : la VOIX est nommée des deux côtés — « Voix A » et « Voix B », jamais un « Voix » nu', () => {
  assert.equal(voiceLabelFor('A'), 'Voix A');
  assert.equal(voiceLabelFor('B'), 'Voix B');

  // Cause du défaut signalé : la platine A rendait « Voix » (donc aucune trace de la voix A sur le
  // Rouleau) tandis que la B disait « Voix B » — l'alternance restait illisible.
  assert.equal(formatDeckStemsSummary(['vocals'], { deck: 'A' }), 'Voix A');
  assert.equal(formatDeckStemsSummary(['vocals'], { deck: 'B' }), 'Voix B');
  assert.equal(formatDeckStemsSummary(['drums', 'vocals'], { deck: 'A' }), 'Voix A + Batterie');
  assert.equal(formatDeckStemsSummary(['drums', 'vocals'], { deck: 'B' }), 'Voix B + Batterie');
  assert.equal(
    formatDeckStemsSummary(['other', 'drums', 'bass', 'vocals'], { deck: 'A' }),
    'Voix A + Batterie + Basse + Instru'
  );
  // Non-régression : aucun autre stem n'est touché par ce libellé.
  assert.equal(formatDeckStemsSummary(['drums', 'bass', 'other']), 'Batterie + Basse + Instru');
  assert.equal(formatDeckStemsSummary(['other']), 'Instru seule');
  assert.equal(formatDeckStemsSummary(['other'], { deck: 'B', filter: 'lpf' }), 'Instru filtré (LPF)');
  assert.equal(formatDeckStemsSummary([], { emptyLabel: 'Silence' }), 'Silence');
});

test('ALC-334 : tour de parole à une mesure donnée — bornes incluses/exclues et respirations nommées', () => {
  const plan = {
    windows: [
      { speaker: 'A' as const, kind: 'vocal' as const, startBar: 1, endBar: 9 },
      { speaker: 'B' as const, kind: 'breath' as const, startBar: 9, endBar: 13 },
      { speaker: 'B' as const, kind: 'vocal' as const, startBar: 13, endBar: 21 },
    ],
  };
  assert.equal(voiceTurnLabelAtBar(plan, 1), VOICE_TURN_LABELS.vocalA, 'début de créneau : inclus');
  assert.equal(voiceTurnLabelAtBar(plan, 8), VOICE_TURN_LABELS.vocalA, 'dernière mesure du créneau');
  assert.equal(voiceTurnLabelAtBar(plan, 9), VOICE_TURN_LABELS.breath, 'fin de créneau : exclue au profit du suivant');
  assert.equal(voiceTurnLabelAtBar(plan, 12), VOICE_TURN_LABELS.breath);
  assert.equal(voiceTurnLabelAtBar(plan, 13), VOICE_TURN_LABELS.vocalB);
  assert.equal(voiceTurnLabelAtBar(plan, 20), VOICE_TURN_LABELS.vocalB);
  assert.equal(voiceTurnLabelAtBar(plan, 21), null, 'hors du plan : la mesure suivante n’annonce rien');
  // Plan absent ou vide : aucun tour de parole inventé (le Rouleau n'affiche pas d'alternance).
  assert.equal(voiceTurnLabelAtBar(null, 5), null);
  assert.equal(voiceTurnLabelAtBar(undefined, 5), null);
  assert.equal(voiceTurnLabelAtBar({ windows: [] }, 5), null);
  // Mesure non finie : repli sur M1 (jamais de `NaN` affiché).
  assert.equal(voiceTurnLabelAtBar(plan, Number.NaN), VOICE_TURN_LABELS.vocalA);
});

test('ALC-334 : le Rouleau ne montre plus QUE « Voix B » — les deux voix et les respirations sortent', () => {
  const plan = planOfReference();
  assert.ok(plan.windows.length >= 4, `plan trop pauvre : ${plan.windows.length} créneaux`);

  // Ce que le Rouleau affichera, mesure par mesure, sur toute l'étendue du plan.
  const labels = new Map<number, string>();
  for (let bar = 1; bar <= 65; bar++) {
    const l = voiceTurnLabelAtBar(plan, bar);
    if (l) labels.set(bar, l);
  }
  const countA = [...labels.values()].filter((l) => l === VOICE_TURN_LABELS.vocalA).length;
  const countB = [...labels.values()].filter((l) => l === VOICE_TURN_LABELS.vocalB).length;
  const countBreath = [...labels.values()].filter((l) => l === VOICE_TURN_LABELS.breath).length;

  // Régression signalée : « uniquement Voix B de manière répétitive sur la majorité des sections ».
  assert.ok(countA > 0, 'aucune mesure affichée « Voix A » : le Rouleau resterait verrouillé sur B');
  assert.ok(countB > 0, 'aucune mesure affichée « Voix B »');
  assert.ok(countBreath > 0, 'aucune respiration affichée (l’instrumental doit respirer entre les tours)');
  // Les tours CHANTÉS alternent réellement entre A et B (dans l'ordre du plan).
  const sungOrder = [...labels.entries()]
    .filter(([, l]) => l !== VOICE_TURN_LABELS.breath)
    .map(([, l]) => l)
    .filter((l, i, all) => i === 0 || l !== all[i - 1]);
  assert.ok(sungOrder.includes(VOICE_TURN_LABELS.vocalA) && sungOrder.includes(VOICE_TURN_LABELS.vocalB));
  assert.ok(
    sungOrder.length >= 2 && sungOrder[0] !== sungOrder[1],
    `l’alternance ne change pas de voix : ${sungOrder.join(' → ')}`
  );
  // Aucune mesure affichée ne peut être ambiguë : uniquement les trois libellés convenus.
  for (const l of labels.values()) {
    assert.ok(Object.values(VOICE_TURN_LABELS).includes(l as (typeof VOICE_TURN_LABELS)[keyof typeof VOICE_TURN_LABELS]));
  }
});

test('ALC-334 : résumé de l’alternance borné et ordonné (pastille, aucun ajout de hauteur)', () => {
  const plan = planOfReference();
  const summary = alternationSummary(plan, 3);
  assert.ok(summary, 'le résumé doit exister dès qu’un plan existe');
  const parts = summary!.split(' · ');
  assert.equal(parts.length, 3, `résumé non borné : ${summary}`);
  assert.ok(parts[2].endsWith('…'), 'le résumé doit signaler qu’il est tronqué');
  for (let i = 0; i < 3; i++) {
    const w = plan.windows[i];
    const expected = w.kind === 'breath' ? VOICE_TURN_LABELS.breath : w.speaker === 'B' ? VOICE_TURN_LABELS.vocalB : VOICE_TURN_LABELS.vocalA;
    assert.equal(parts[i].replace(/ …$/, ''), `${expected} M${w.startBar}`, 'résumé désordonné ou mal étiqueté');
  }
  // Plan complet plus court que la borne : aucun « … » parasite.
  assert.equal(alternationSummary(plan, 99)!.endsWith('…'), false);
  assert.equal(alternationSummary(null), null);
  assert.equal(alternationSummary({ windows: [] }), null);
});

test('ALC-334 : fin de séquence — le plan est remis à zéro (aucun tour de parole fantôme)', () => {
  const teardown = sequenceTeardownReset();
  assert.equal(teardown.vocalCallResponsePlan, null, 'la fin de séquence doit relâcher le plan');
  // Le Rouleau lit CE plan : après remise à zéro, plus aucune mesure n'annonce de tour de parole.
  for (const bar of [1, 9, 17, 25, 41, 65]) {
    assert.equal(voiceTurnLabelAtBar(teardown.vocalCallResponsePlan, bar), null);
  }
  assert.equal(alternationSummary(null), null);

  // Non-régression : la phrase de conduite du Rouleau reste inchangée par cette passe.
  assert.equal(
    formatRollCommentary('Intro instrumentale A', 1, 'Entrée Voix B', 9),
    'Maintenant : Intro instrumentale A • À M9 : Entrée Voix B'
  );
});
