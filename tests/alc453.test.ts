// ALC-453 (ticket ALC-427) — CONTREPOINT DE SILENCES : juste avant une entrée vocale de B, le socle
// rythmique de B se retire pendant deux mesures. Le silence devient un événement — la voix qui arrive
// s'entend d'autant plus. Loi pure, rejouée ici, plus les contrats de la vue.
// Lancement : node --import ./tests/loader.mjs --test tests/alc453.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  normalizeSampleClip,
  planNegativeSpace,
  sampleClipEndBar,
  validateArrangementScore,
  type MashupArrangementScore,
  type SampleClip,
} from '$lib/audio/stemMix';

const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8');

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'B',
    stem: 'drums',
    label: 'D1',
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

const duree = (list: readonly SampleClip[]) => Math.round(list.reduce((n, c) => n + c.durationBars, 0) * 100) / 100;

/** Une partition minimale, pour interroger la loi de conformité (elle ne lit que la timeline). */
const score = (timeline: MashupArrangementScore['timeline']): MashupArrangementScore => ({
  version: '1.0',
  title: 'essai',
  masterBpm: 120,
  timeline,
});

test('ALC-453 — le contrepoint retire le socle de B avant son entrée, et RIEN d’autre', () => {
  const source = [
    clip({ id: 'socle', deck: 'B', stem: 'drums', targetStartBar: 1, sourceStartBar: 1, durationBars: 16 }), // 1 → 17
    clip({ id: 'basse', deck: 'B', stem: 'bass', targetStartBar: 1, sourceStartBar: 1, durationBars: 16 }),
    clip({ id: 'voixB', deck: 'B', stem: 'vocals', targetStartBar: 13, sourceStartBar: 13, durationBars: 8 }), // entre à M13
    clip({ id: 'voixA', deck: 'A', stem: 'vocals', targetStartBar: 1, sourceStartBar: 1, durationBars: 24 }),
  ];
  const plan = planNegativeSpace(source, { deck: 'B', bars: 2 });
  assert.equal(plan.holes.length, 1, 'une entrée, donc un contrepoint');
  assert.deepEqual(
    { deck: plan.holes[0].deck, from: plan.holes[0].fromBar, to: plan.holes[0].toBar },
    { deck: 'B', from: 11, to: 13 },
    'les deux mesures QUI PRÉCÈDENT l’entrée, pas l’entrée elle-même',
  );
  // Le socle est découpé aux bornes : ce qui reste tient, le trou est réel.
  assert.deepEqual(
    plan.clips
      .filter((c) => c.deck === 'B' && c.stem === 'drums')
      .map((c) => `${c.id}@${c.targetStartBar}-${sampleClipEndBar(c)}`),
    // Le morceau RETIRÉ ne laisse pas d'identifiant : restent l'avant (le clip d'origine) et l'après, qui
    // porte le nom de sa coupe au bord droit du trou.
    ['socle@1-11', 'socle@13@13-17'],
    'le socle est coupé aux DEUX bornes du trou, et sa fenêtre source suit',
  );
  assert.equal(
    duree(plan.clips.filter((c) => c.deck === 'B' && c.stem === 'drums')),
    14,
    'deux mesures de socle ont disparu, exactement',
  );
  // Ce qui NE doit pas être touché.
  assert.equal(
    plan.clips.find((c) => c.id === 'voixB')!.durationBars,
    8,
    'la voix de B n’est jamais retirée : c’est elle qu’on met en valeur',
  );
  assert.equal(
    duree(plan.clips.filter((c) => c.deck === 'A')),
    24,
    'et l’autre platine continue : le mashup ne s’arrête pas de l’autre côté',
  );
  assert.equal(duree(plan.clips), duree(source) - 2 * 2, 'le montage a perdu exactement les deux mesures retirées');
});

test('ALC-453 — une voix qui CONTINUE n’est pas une entrée : aucun contrepoint', () => {
  const continu = [
    clip({ id: 'v1', deck: 'B', stem: 'vocals', targetStartBar: 1, sourceStartBar: 1, durationBars: 8 }), // 1 → 9
    clip({ id: 'v2', deck: 'B', stem: 'vocals', targetStartBar: 9, sourceStartBar: 9, durationBars: 8 }), // enchaîne
    clip({ id: 'socle', deck: 'B', stem: 'drums', targetStartBar: 1, sourceStartBar: 1, durationBars: 24 }),
  ];
  const plan = planNegativeSpace(continu, { deck: 'B', bars: 2 });
  assert.equal(plan.holes.length, 0, 'aucune entrée à mettre en valeur : la voix ne s’arrête jamais');
  assert.match(plan.reason ?? '', /ne fait que continuer/, 'et la loi le dit');
  // Sans voix du tout : on explique le geste qui la fournirait.
  const vide = planNegativeSpace([clip({ id: 's', deck: 'B', stem: 'drums' })], { deck: 'B' });
  assert.match(vide.reason ?? '', /Aucune phrase chantée de la platine B/, 'on nomme ce qui manque');
  assert.match(vide.reason ?? '', /AUTO-DÉCOUPEZ|AUTO-DÉCOUPER LES VOCAUX/, 'et le geste qui le fournit');
  // Un socle déjà vide dans la fenêtre : rien à retirer, et on le dit.
  const dejaVide = planNegativeSpace(
    [
      clip({ id: 's', deck: 'B', stem: 'drums', targetStartBar: 1, sourceStartBar: 1, durationBars: 9 }), // 1 → 10
      clip({ id: 'v', deck: 'B', stem: 'vocals', targetStartBar: 13, sourceStartBar: 13, durationBars: 4 }),
    ],
    { deck: 'B', bars: 2 }
  );
  assert.equal(dejaVide.holes.length, 0, 'rien à retirer : la fenêtre est déjà un silence');
  assert.match(dejaVide.reason ?? '', /Aucun accompagnement à retirer/, 'et la loi le dit plutôt que de ne rien faire en silence');
});

test('ALC-453 — le contrepoint est borné, cumulable, et ne creuse jamais avant M1', () => {
  const deuxEntrees = [
    clip({ id: 'socle', deck: 'B', stem: 'drums', targetStartBar: 1, sourceStartBar: 1, durationBars: 40 }),
    clip({ id: 'v1', deck: 'B', stem: 'vocals', targetStartBar: 9, sourceStartBar: 9, durationBars: 8 }),
    clip({ id: 'v2', deck: 'B', stem: 'vocals', targetStartBar: 25, sourceStartBar: 25, durationBars: 8 }),
    clip({ id: 'incruste', deck: 'B', stem: 'bass', targetStartBar: 23, sourceStartBar: 23, durationBars: 2 }),
  ];
  const plan = planNegativeSpace(deuxEntrees, { deck: 'B', bars: 2 });
  assert.equal(plan.holes.length, 2, 'chaque entrée reçoit son contrepoint');
  assert.deepEqual(
    plan.holes.map((h) => [h.fromBar, h.toBar]),
    [
      [7, 9],
      [23, 25],
    ],
    'les deux mesures qui précèdent chaque entrée',
  );
  assert.ok(plan.holes[0].removedIds.length >= 1, 'et la loi dit CE QU’ELLE A RETIRÉ, morceau par morceau');
  // Une entrée à M1 ne peut pas creuser avant M1 : rien à faire, sans erreur ni trou négatif.
  const aLaUne = planNegativeSpace(
    [
      clip({ id: 's', deck: 'B', stem: 'drums', targetStartBar: 1, sourceStartBar: 1, durationBars: 8 }),
      clip({ id: 'v', deck: 'B', stem: 'vocals', targetStartBar: 1, sourceStartBar: 1, durationBars: 4 }),
    ],
    { deck: 'B', bars: 2 }
  );
  assert.equal(aLaUne.holes.length, 0, 'une entrée sur la première mesure n’a pas d’avant');
  // La profondeur est bornée par la loi : pas de trou de 30 mesures.
  const borne = planNegativeSpace(
    [
      clip({ id: 's', deck: 'B', stem: 'drums', targetStartBar: 1, sourceStartBar: 1, durationBars: 40 }),
      clip({ id: 'v', deck: 'B', stem: 'vocals', targetStartBar: 20, sourceStartBar: 20, durationBars: 4 }),
    ],
    { deck: 'B', bars: 99 }
  );
  assert.equal(borne.holes[0].toBar - borne.holes[0].fromBar, 8, 'le trou est borné à huit mesures');
});

test('ALC-453 — la commande existe dans la vue et passe par la loi', () => {
  assert.ok(MODAL.includes('data-testid="sample-negative-space"'), 'la commande est atteignable');
  assert.ok(
    MODAL.includes("const plan = planNegativeSpace(clips, { deck: 'B', bars: 2 });"),
    'la loi décide, la vue applique',
  );
  // Contrats de source : comparaisons de CHAÎNES, jamais de motifs échappés — un test illisible ne protège rien.
  assert.ok(MODAL.includes('if (plan.reason) {'), 'un refus est testé');
  assert.ok(MODAL.includes('notice = plan.reason;'), 'un refus se dit, jamais silencieux');
  assert.ok(MODAL.includes('snapshot(`contrepoint de silences (${plan.holes.length})`)'), 'et le geste est annulable, nommé');
  assert.ok(MODAL.includes('clips = plan.clips;'), 'une seule écriture, celle de la loi');
  assert.ok(MODAL.includes('d’abord M${premier.fromBar} → M${premier.toBar}'), 'et le compte rendu situe le premier trou');
});

test('ALC-454 — la conformité SIGNALE une entrée de B sans contrepoint, sans la compter comme une faute', () => {
  // L'entrée de B arrive sur son propre accompagnement : c'est un AVERTISSEMENT, avec la mesure et le correctif.
  // BIS porte « other » avant son entrée (jamais drums ni bass : ce serait une double assise, faute d'une
  // AUTRE loi) — c'est bien l'accompagnement de SA platine qui empêche le contraste.
  const dense = score([
    { bar: 1, deckA: ['drums', 'bass'], deckB: ['other'] },
    // Le passe-haut sous la voix est une AUTRE loi (R6) : on la respecte, pour n'éprouver QUE le contrepoint.
    { bar: 9, deckA: ['drums', 'bass'], deckB: ['other', 'vocals'], filterB: { type: 'hpf', freqHz: 280 } },
  ]);
  const rapport = validateArrangementScore(dense);
  const check = rapport.checks.find((c) => c.rule === 'Contrepoint de silences')!;
  assert.ok(check, 'la loi de conformité connaît le contrepoint de silences');
  assert.equal(check.warning, true, 'c’est un AVERTISSEMENT : un montage dense n’est pas un montage fautif');
  assert.equal(check.ok, false, 'mais il se voit');
  assert.match(check.summary, /1 entrée\(s\) de la voix B sur son propre accompagnement/, 'et il compte les entrées concernées');
  const constat = rapport.findings.find((f) => f.rule === 'Contrepoint de silences')!;
  assert.equal(constat.bar, 9, 'la mesure de l’entrée est citée');
  assert.match(constat.detail, /arrive sur l’accompagnement de sa propre platine/, 'le fait est décrit');
  assert.match(constat.fix, /CONTREPOINT DE SILENCES/, 'et le correctif nomme le bouton de l’éditeur');
  assert.match(constat.fix, /jamais sa voix/, 'en disant ce que la commande ne touche pas');
  // La conséquence qui compte : l'avertissement NE rend PAS le montage non conforme.
  assert.equal(rapport.ok, true, 'un avertissement n’invalide pas un montage');
  assert.ok(
    !rapport.checks.filter((c) => !c.warning).some((c) => c.rule === 'Contrepoint de silences'),
    'et il n’entre pas dans les contrôles durs',
  );
  // Avec deux mesures de socle en moins avant l'entrée : plus rien à signaler.
  const contraste = score([
    { bar: 1, deckA: ['drums', 'bass'], deckB: ['drums', 'bass'] },
    { bar: 7, deckA: ['drums', 'bass'], deckB: [] },
    { bar: 9, deckA: ['drums', 'bass'], deckB: ['vocals'] },
  ]);
  assert.ok(
    validateArrangementScore(contraste).checks.find((c) => c.rule === 'Contrepoint de silences')!.ok,
    'deux mesures sans socle avant l’entrée : le contraste est là',
  );
  // Une voix qui CONTINUE n'est pas une entrée : rien à signaler non plus.
  const continu = score([
    { bar: 1, deckA: ['drums'], deckB: ['drums', 'bass', 'vocals'] },
    { bar: 9, deckA: ['drums'], deckB: ['drums', 'bass', 'vocals'] },
  ]);
  assert.ok(
    validateArrangementScore(continu).checks.find((c) => c.rule === 'Contrepoint de silences')!.ok,
    'une voix déjà en place ne demande aucun contrepoint',
  );
});
