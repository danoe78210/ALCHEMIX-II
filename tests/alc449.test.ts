// ALC-449 (sous-tâches ALC-446 LOT 4) — LE MONTAGE LUI-MÊME : alternance « B répond à A », série (le hook
// toutes les N mesures), raccords par fondus croisés, et la garde des voix principales. Quatre lois pures,
// rejouées ici : c'est elles qui écrivent le mashup, elles doivent être justes avant que la vue s'y appuie.
// Lancement : node --import ./tests/loader.mjs --test tests/alc449.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileClipsToArrangementScore } from '$lib/audio/stemMix';
import {
  findVoiceConflicts,
  normalizeSampleClip,
  planVocalAnswer,
  planCrossfade,
  planSeries,
  sampleClipEndBar,
  type SampleClip,
} from '$lib/audio/stemMix';

const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8');

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 4,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

/** Ce qu'on lit sur la piste : qui parle, et quand. */
const partition = (list: readonly SampleClip[]) =>
  list
    .slice()
    .sort((a, b) => a.targetStartBar - b.targetStartBar)
    .map((c) => `${c.deck}:${c.stem}@${c.targetStartBar}-${sampleClipEndBar(c)}`);

test('ALC-449 — « B RÉPOND À A » : chaque appel reçoit sa réponse juste après lui', () => {
  const source = [
    clip({ id: 'a1', deck: 'A', targetStartBar: 1, sourceStartBar: 1 }), // M1 → M5
    clip({ id: 'b1', deck: 'B', targetStartBar: 5, sourceStartBar: 5 }), // M5 → M9 (la matière)
    clip({ id: 'a2', deck: 'A', targetStartBar: 9, sourceStartBar: 9 }), // M9 → M13
  ];
  const plan = planVocalAnswer(source, { fromBar: 1, toBar: 13 }, { call: 'A', response: 'B' });
  assert.equal(plan.pairs, 2, 'les deux appels de A ont reçu une réponse');
  assert.equal(plan.addedBars, 8, 'et la séquence s’est allongée de DEUX réponses de 4 mesures');
  assert.deepEqual(
    partition(plan.clips),
    ['A:vocals@1-5', 'B:vocals@5-9', 'A:vocals@13-17', 'B:vocals@17-21'],
    'l’alternance est stricte : A appelle, B répond, A rappelle, B répond — sans chevauchement',
  );
  // La matière a QUITTÉ sa place : elle a été posée là où elle sert de réponse (même identifiant).
  assert.equal(plan.clips.filter((c) => c.id === 'b1').length, 1, 'la phrase de réponse n’existe qu’une fois à l’origine');
  assert.equal(
    plan.clips.find((c) => c.id === 'b1')!.targetStartBar,
    5,
    'la première réponse est la matière elle-même, posée après le premier appel',
  );
  const seconde = plan.clips.find((c) => c.id.startsWith('b1#rep'));
  assert.ok(seconde, 'la seconde réponse est une COPIE de la matière (identifiant distinct)');
  assert.equal(seconde!.targetStartBar, 17, 'posée après le second appel');
  assert.equal(new Set(plan.clips.map((c) => c.id)).size, plan.clips.length, 'aucun identifiant en double');
});

test('ALC-449 — « B RÉPOND À A » sait REFUSER et le dit : pas d’appel, pas de matière', () => {
  const sansAppel = [clip({ id: 'b1', deck: 'B', targetStartBar: 1, sourceStartBar: 1 })];
  const refus = planVocalAnswer(sansAppel, { fromBar: 1, toBar: 5 }, { call: 'A', response: 'B' });
  assert.equal(refus.pairs, 0, 'rien n’est écrit');
  assert.match(refus.reason ?? '', /Aucune phrase de la platine A/, 'on nomme ce qui manque');
  assert.match(refus.reason ?? '', /AUTO-DÉCOUPER LES VOCAUX/, 'et le geste qui le fournit');
  assert.deepEqual(planVocalAnswer(sansAppel, { fromBar: 1, toBar: 5 }, { call: 'A', response: 'B' }).clips, sansAppel, 'et les clips sont rendus intacts');
  const sansMatiere = [clip({ id: 'a1', deck: 'A', targetStartBar: 1, sourceStartBar: 1 })];
  const refus2 = planVocalAnswer(sansMatiere, { fromBar: 1, toBar: 5 }, { call: 'A', response: 'B' });
  assert.match(refus2.reason ?? '', /il n’y a rien pour répondre/, 'sans matière, la loi refuse en l’expliquant');
  // Un clip MUTÉ ne chante pas : il ne peut pas servir de matière.
  const muette = [
    clip({ id: 'a1', deck: 'A', targetStartBar: 1, sourceStartBar: 1 }),
    clip({ id: 'b1', deck: 'B', targetStartBar: 5, sourceStartBar: 5, muted: true }),
  ];
  assert.equal(planVocalAnswer(muette, { fromBar: 1, toBar: 9 }, { call: 'A', response: 'B' }).pairs, 0, 'une réponse muette n’est pas une réponse');
});

test('ALC-449 — « DUPLIQUER EN SÉRIE » pose N copies à intervalle régulier, en écrasant chaque emplacement', () => {
  const source = [
    clip({ id: 'hook', deck: 'A', targetStartBar: 1, sourceStartBar: 1, label: 'hook' }), // M1 → M5
    clip({ id: 'vieux', deck: 'A', targetStartBar: 9, sourceStartBar: 9 }), // M9 → M13, sera écrasé
  ];
  const plan = planSeries(source, { fromBar: 1, toBar: 5 }, { count: 3, everyBars: 4 });
  assert.equal(plan.copies, 3, 'trois copies posées (l’originale ne compte pas)');
  assert.deepEqual(
    partition(plan.clips),
    ['A:vocals@1-5', 'A:vocals@5-9', 'A:vocals@9-13', 'A:vocals@13-17'],
    'le hook toutes les 4 mesures : la série est régulière',
  );
  assert.ok(!plan.clips.some((c) => c.id === 'vieux'), 'l’emplacement écrasé ne laisse pas de résidu');
  assert.equal(plan.clips.find((c) => c.id === 'hook')!.targetStartBar, 1, 'la matière reste à sa place');
  assert.equal(new Set(plan.clips.map((c) => c.id)).size, plan.clips.length, 'aucun identifiant en double');
  // Zéro copie = aucune copie ; et une plage vide s'explique.
  assert.equal(planSeries(source, { fromBar: 1, toBar: 5 }, { count: 0, everyBars: 4 }).copies, 0, 'zéro copie demandée, zéro copie posée');
  const vide = planSeries([], { fromBar: 1, toBar: 5 }, { count: 4, everyBars: 4 });
  assert.equal(vide.copies, 0, 'une plage vide ne se répète pas');
  assert.match(vide.reason ?? '', /Rien à répéter/, 'et la loi le dit');
});

test('ALC-449 — le RACCORD : fondus croisés sur la jointure, et rien sur ce qui n’est pas jointif', () => {
  const source = [
    clip({ id: 'g', deck: 'A', targetStartBar: 1, sourceStartBar: 1, durationBars: 4 }), // finit à M5
    clip({ id: 'd', deck: 'A', targetStartBar: 5, sourceStartBar: 5, durationBars: 4 }), // commence à M5 → JOINTIF
    clip({ id: 'loin', deck: 'A', targetStartBar: 12, sourceStartBar: 12, durationBars: 4 }), // trou de 3 mesures
    clip({ id: 'b', deck: 'B', targetStartBar: 5, sourceStartBar: 5, durationBars: 4 }),
  ];
  const plan = planCrossfade(source, { ms: 60 });
  assert.equal(plan.joints, 1, 'une seule jointure réelle');
  assert.equal(plan.clips.find((c) => c.id === 'g')!.fadeOutMs, 60, 'la sortie de la gauche');
  assert.equal(plan.clips.find((c) => c.id === 'd')!.fadeInMs, 60, 'l’entrée de la droite — le raccord est croisé');
  assert.equal(plan.clips.find((c) => c.id === 'g')!.fadeInMs, undefined, 'et seulement sur la jointure');
  assert.equal(plan.clips.find((c) => c.id === 'loin')!.fadeInMs, undefined, 'un trou n’est pas une jointure');
  assert.equal(plan.clips.find((c) => c.id === 'b')!.fadeInMs, undefined, 'une autre voie n’est pas touchée');
  // Sur une SEULE voie, quand on le demande (le « égaliser les raccords » d'une piste).
  const uneVoie = planCrossfade(source, { ms: 30, lane: { deck: 'B', stem: 'vocals' } });
  assert.equal(uneVoie.joints, 0, 'la voie B n’a qu’un clip : rien à raccorder');
  assert.equal(uneVoie.clips.find((c) => c.id === 'g')!.fadeOutMs, undefined, 'et la voie A n’est pas touchée');
  // Borné : le fondu ne peut pas dépasser ce que la loi des fondus autorise.
  assert.equal(planCrossfade(source, { ms: 99999 }).clips.find((c) => c.id === 'g')!.fadeOutMs, 250, 'borné par le plafond des fondus');
});

test('ALC-449 — la GARDE « une seule voix principale » dit OÙ les deux univers chantent ensemble', () => {
  const source = [
    clip({ id: 'a1', deck: 'A', targetStartBar: 1, durationBars: 8 }), // M1 → M9
    clip({ id: 'b1', deck: 'B', targetStartBar: 5, durationBars: 8 }), // M5 → M13 : chevauche de M5 à M9
    clip({ id: 'a2', deck: 'A', targetStartBar: 20, durationBars: 4 }),
    clip({ id: 'b2', deck: 'B', targetStartBar: 24, durationBars: 4 }),
  ];
  const conflits = findVoiceConflicts(source);
  assert.equal(conflits.length, 1, 'un seul passage à problème');
  assert.deepEqual(
    { from: conflits[0].fromBar, to: conflits[0].toBar, bars: conflits[0].bars, a: conflits[0].aId, b: conflits[0].bId },
    { from: 5, to: 9, bars: 4, a: 'a1', b: 'b1' },
    'la loi cite la plage ET les deux clips en cause',
  );
  // Ce qui n'est PAS un conflit : deux voix qui se suivent, une voix muette, un autre registre.
  assert.equal(findVoiceConflicts([source[2], source[3]]).length, 0, 'deux voix qui se SUIVENT ne se chevauchent pas');
  const muette = [clip({ id: 'x', deck: 'A', targetStartBar: 1, durationBars: 8 }), clip({ id: 'y', deck: 'B', targetStartBar: 5, durationBars: 8, muted: true })];
  assert.equal(findVoiceConflicts(muette).length, 0, 'une voix muette ne chante pas : aucun conflit');
  const autreRegistre = [clip({ id: 'x', deck: 'A', targetStartBar: 1, durationBars: 8 }), clip({ id: 'y', deck: 'B', targetStartBar: 5, durationBars: 8, stem: 'other' })];
  assert.equal(findVoiceConflicts(autreRegistre).length, 0, 'la garde ne regarde que les voix principales');
  // Deux conflits : rendus dans l'ordre du temps, pour se lire comme une partition.
  const deux = [
    clip({ id: 'a1', deck: 'A', targetStartBar: 1, durationBars: 4 }),
    clip({ id: 'b1', deck: 'B', targetStartBar: 1, durationBars: 4 }),
    clip({ id: 'a2', deck: 'A', targetStartBar: 8, durationBars: 4 }),
    clip({ id: 'b2', deck: 'B', targetStartBar: 8, durationBars: 4 }),
  ];
  assert.deepEqual(findVoiceConflicts(deux).map((c) => c.fromBar), [1, 8], 'les conflits se lisent dans l’ordre');
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════
// LA VUE du lot 4 : chaque commande du montage est atteignable, nommée dans l'historique, et ses refus
// disent le mode d'emploi. Et une LIMITE EST ÉCRITE ICI, pas cachée : voir le dernier test.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════

test('ALC-449 — les quatre commandes du montage sont atteignables, et branchées sur les lois', () => {
  for (const id of ['sample-answer', 'sample-answer-call-a', 'sample-answer-call-b', 'sample-series', 'sample-raccord', 'sample-check-voice']) {
    assert.ok(MODAL.includes(`data-testid="${id}"`), `commande présente : ${id}`);
  }
  assert.match(MODAL, /const plan = planVocalAnswer\(clips, range, \{ call: answerCall, response: answerResponse, stem: 'vocals' \}\);/, 'l’alternance passe par la loi');
  assert.match(MODAL, /const plan = planSeries\(clips, range, \{ count: seriesCount, everyBars: seriesEvery \}\);/, 'la série aussi');
  assert.match(MODAL, /const plan = planCrossfade\(clips, \{ ms: raccordMs, range: range \?\? undefined, lane:/, 'les raccords aussi');
  assert.match(MODAL, /conflicts = findVoiceConflicts\(clips\);/, 'et la garde constate par la loi');
  // La direction est un choix explicite, borné aux deux platines.
  assert.match(MODAL, /let answerCall = \$state<SampleClipDeck>\('A'\);/, 'on choisit qui appelle');
  assert.match(MODAL, /const answerResponse = \$derived<SampleClipDeck>\(answerCall === 'A' \? 'B' : 'A'\);/, 'l’autre platine est la réponse — jamais la même');
  assert.match(MODAL, /if \(plan\.reason\) \{\s*notice = plan\.reason;\s*return;/, 'une loi qui refuse parle par sa raison');
  assert.ok(MODAL.includes('VÉRIFIER'), 'la garde des voix est atteignable');
});

test('ALC-449 — la garde MONTRE ce qu’elle constate, et son compteur est annoncé aux lecteurs d’écran', () => {
  assert.ok(MODAL.includes('data-testid="sample-conflict-band"'), 'chaque superposition est dessinée sur la règle');
  assert.match(MODAL, /title=\{`Une seule voix principale à la fois : \$\{mal\.aId\} \(A\) et \$\{mal\.bId\} \(B\)/, 'et l’infobulle NOMME les deux clips');
  assert.match(MODAL, /chantent ensemble de M\$\{mal\.fromBar\} à M\$\{mal\.toBar\}/, 'avec la plage exacte');
  assert.ok(MODAL.includes('data-testid="sample-conflicts" aria-live="polite"'), 'le compteur est une zone annoncée');
  assert.match(MODAL, /Voix principales superposées : \$\{conflicts\.length\} passage/, 'et le compte rendu cite les passages');
  assert.match(MODAL, /C’est la règle « une seule voix principale à la fois » qui est en défaut\./, 'en nommant la règle — un constat, pas un reproche');
  assert.match(MODAL, /Voix principales : aucune superposition — A et B ne chantent jamais ensemble\./, 'et le cas sain se dit aussi');
});

test('ALC-449 — chaque commande du montage est une OPÉRATION annulable et nommée', () => {
  assert.ok(MODAL.includes('snapshot(`alternance ${answerCall} → ${answerResponse} sur M${range.fromBar} → M${range.toBar}`)'), 'l’alternance dit qui répond à qui');
  assert.ok(MODAL.includes('snapshot(`série de ${plan.copies} copies de M${range.fromBar} → M${range.toBar}`)'), 'la série dit combien de copies');
  assert.ok(MODAL.includes('snapshot(`raccords par fondus croisés (${plan.joints})`)'), 'le raccord dit combien de jointures');
  // La garde, elle, N'ÉCRIT RIEN : elle n'a donc aucun point de retour — et c'est voulu.
  const corps = MODAL.slice(MODAL.indexOf('function checkMainVoice()'), MODAL.indexOf('function checkMainVoice()') + 900);
  assert.ok(!corps.includes('snapshot('), 'vérifier n’est pas modifier : la garde n’écrit rien dans le montage');
  assert.match(corps, /conflicts = findVoiceConflicts\(clips\);/, 'elle constate, elle ne répare pas');
});

test('ALC-449 — les refus du montage disent le mode d’emploi, jamais seulement la cause', () => {
  assert.match(MODAL, /Survolez d’abord la voie à égaliser : M et S agissent sur la voie sous le pointeur\./, 'égaliser une voie sans la survoler s’explique');
  assert.match(MODAL, /il faut deux clips JOINTIFS \(moins d’un quart de mesure d’écart\)/, 'on dit ce qu’est un raccord');
  assert.match(MODAL, /Aucun raccord jointif\$\{range \? ` dans la plage M\$\{range\.fromBar\} → M\$\{range\.toBar\}` : ''\}/, 'et on situe la plage cherchée');
  assert.match(MODAL, /Sans plage, un refus PORTE LE MODE D'EMPLOI/, 'la règle est écrite dans le code, pas seulement appliquée');
  // La raison est écrite par la LOI, et l'écran la reprend telle quelle (`notice = plan.reason`) : on la
  // cherche donc dans la loi, pas dans la vue — c'est là qu'elle est décidée.
  const LOIS = readFileSync(fileURLToPath(new URL('../src/lib/audio/stemMix.ts', import.meta.url)), 'utf8');
  assert.match(LOIS, /Aucune phrase de la platine \$\{options\.call\} dans la plage/, 'le refus de l’alternance dit quelle platine manque');
  assert.match(LOIS, /Aucune phrase de la platine \$\{options\.response\} dans la plage : il n’y a rien pour répondre/, 'et l’autre le dit aussi, avec le geste qui le fournit');
  assert.match(LOIS, /Rien à répéter : la plage M\$\{range\.fromBar\} → M\$\{range\.toBar\} est vide\./, 'la série vide s’explique');
});

test('ALC-449 — LIMITE ÉCRITE : les fondus du clip ne sont pas encore portés par la partition compilée', () => {
  // Ce test ne juge pas un défaut : il EMPÊCHE de croire qu'un raccord réglé dans l'éditeur est déjà
  // audible par le moteur. Aujourd'hui `compileClipsToArrangementScore` porte les registres, le gain,
  // le filtre et le libellé — mais PAS les fondus (fadeInMs / fadeOutMs), qui restent la convention
  // anti-clic de l'éditeur. Le jour où la partition les portera, ce test devra changer ET le libellé
  // du bouton RACCORDS devra dire ce que le moteur fait vraiment.
  const score = compileClipsToArrangementScore(
    [clip({ id: 'a', deck: 'A', targetStartBar: 1, durationBars: 4, fadeInMs: 60, fadeOutMs: 60 })],
    { title: 'essai', masterBpm: 120, base: null }
  );
  const champs = new Set(score.timeline.flatMap((cue) => Object.keys(cue)));
  for (const porte of ['deckA', 'deckB']) assert.ok(champs.has(porte), `la partition porte ${porte}`);
  for (const manque of ['fadeInMs', 'fadeOutMs', 'fadeA', 'fadeB']) {
    assert.ok(!champs.has(manque), `les fondus ne sont PAS portés par la partition (constaté : ${manque} absent) — le raccord est préparé, pas encore entendu par le score`);
  }
  // Ce qui EST porté par la partition, et donc réellement audible : les registres, le gain et le filtre.
  const score2 = compileClipsToArrangementScore(
    [clip({ id: 'a', deck: 'A', targetStartBar: 1, durationBars: 4, gain: -3, filter: { type: 'hpf', freqHz: 280 } })],
    { title: 'essai', masterBpm: 120, base: null }
  );
  const cue0 = score2.timeline[0];
  assert.equal(cue0.gainA, -3, 'le dosage, lui, est bien porté par la partition');
  assert.deepEqual(cue0.filterA, { type: 'hpf', freqHz: 280 }, 'et le filtre');
});
