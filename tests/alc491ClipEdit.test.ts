// ALC-491 — Étape 2 : lois pures d'édition de clips et pile annuler/rétablir.
//
// Les gestes d'édition sont des RÈGLES, pas des événements de souris. Ce contrat les exerce sans DOM,
// sans audio et sans navigateur : c'est la condition pour qu'un geste soit reproductible.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc491ClipEdit.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileClipsToArrangementScore, sampleClipEndBar, type SampleClip } from '$lib/audio/stemMix';
import {
  EDIT_LIMITS, clipAtBar, cloneClip, createEditHistory, cutClipsAtBar, montageBars,
  setClipFade, slipClip, toggleClipMute, trimClip,
} from '$lib/utils/clipEdit';
import { clipWindowsFromScore, buildDiagnosticObject } from '$lib/utils/diagnostic';

const clip = (id: string, deck: 'A' | 'B', stem: SampleClip['stem'], start: number, dur: number, muted = false): SampleClip => ({
  id, deck, stem, label: `${stem} ${deck}`, sourceStartBar: 1, durationBars: dur,
  targetStartBar: start, muted, gain: 0,
});

const base = (): SampleClip[] => [
  clip('a1', 'A', 'other', 1, 16),
  clip('a2', 'A', 'drums', 1, 16),
  clip('b1', 'B', 'vocals', 1, 16),
];

test('ALC-491 — rognage : borné, jamais de fragment sous le plancher', () => {
  const c = clip('a1', 'A', 'other', 1, 8);
  // Rogner le début avance le point d'entrée dans la SOURCE et raccourcit d'autant.
  const r = trimClip(c, 'start', 3);
  assert.equal(r.targetStartBar, 3);
  assert.equal(r.durationBars, 6);
  assert.equal(r.sourceStartBar, 3, 'la source avance avec la borne');
  assert.equal(sampleClipEndBar(r), 9, 'la fin ne bouge pas');
  // Rogner la fin ne touche pas la source.
  const f = trimClip(c, 'end', 5);
  assert.equal(f.durationBars, 4);
  assert.equal(f.sourceStartBar, 1, 'la source est intacte');
  // Le plancher tient : un rognage absurde rend un clip jouable, pas un clip vide.
  const trop = trimClip(c, 'start', 999);
  assert.ok(trop.durationBars >= EDIT_LIMITS.minSegmentBars, `durée ${trop.durationBars} ≥ plancher`);
  const trop2 = trimClip(c, 'end', -50);
  assert.ok(trop2.durationBars >= EDIT_LIMITS.minSegmentBars, 'et la fin aussi');
  // Pureté : le clip d'origine n'a pas bougé.
  assert.equal(c.targetStartBar, 1);
  assert.equal(c.durationBars, 8);
});

test('ALC-491 — slip : le clip reste, la source glisse', () => {
  const c = clip('a1', 'A', 'other', 5, 8);
  const s = slipClip(c, 4);
  assert.equal(s.targetStartBar, 5, 'le clip ne bouge pas');
  assert.equal(s.durationBars, 8, 'sa durée non plus');
  assert.equal(s.sourceStartBar, 5, 'seule la source glisse');
  // Borné par le bas : la source ne passe pas avant la mesure 1.
  assert.equal(slipClip(c, -99).sourceStartBar, 1, 'borné à la mesure 1');
  assert.equal(c.sourceStartBar, 1, 'et le clip d’origine est intact');
});

test('ALC-491 — coupe 4-stems : scinde ce qui enjambe, épargne les miettes', () => {
  const clips = base();
  const coupe = cutClipsAtBar(clips, 9);
  assert.equal(coupe.length, 6, 'trois clips enjambés → six fragments');
  const gauche = coupe.filter((c) => c.targetStartBar === 1);
  const droite = coupe.filter((c) => c.targetStartBar === 9);
  assert.equal(gauche.length, 3);
  assert.equal(droite.length, 3);
  assert.ok(gauche.every((c) => c.durationBars === 8), 'la gauche va de 1 à 9');
  assert.ok(droite.every((c) => c.durationBars === 8), 'la droite va de 9 à 17');
  assert.ok(droite.every((c) => c.sourceStartBar === 9), 'et sa source reprend au bon endroit');
  // Une coupe trop près du bord ne fabrique pas de miette.
  assert.equal(cutClipsAtBar(clips, 1.1).length, 3, 'trop près du début : rien n’est coupé');
  assert.equal(cutClipsAtBar(clips, 16.9).length, 3, 'trop près de la fin : rien non plus');
  // Restreinte aux registres demandés (Maj + clic ciseau sur les 4 registres).
  const voixSeule = cutClipsAtBar(clips, 9, ['vocals']);
  assert.equal(voixSeule.length, 4, 'seule la voix est coupée');
  assert.equal(voixSeule.filter((c) => c.stem === 'other').length, 1, 'l’instrumental reste entier');
});

test('ALC-491 — clonage et mute : réversibles par construction', () => {
  const clips = base();
  const clone = cloneClip(clips, 'a1');
  assert.equal(clone.length, 4);
  const nouveau = clone[clone.length - 1];
  assert.equal(nouveau.targetStartBar, 17, 'le clone se pose après le dernier clip de SA platine');
  assert.equal(nouveau.durationBars, 16, 'et garde la durée de sa source');
  assert.equal(nouveau.sourceStartBar, 1, 'et sa fenêtre de source');
  assert.equal(cloneClip(clips, 'inconnu').length, 3, 'un identifiant inconnu ne crée rien');
  // Mute : deux bascules rendent l'état initial.
  const muet = toggleClipMute(clips, 'b1');
  assert.equal(muet.find((c) => c.id === 'b1')?.muted, true);
  assert.equal(toggleClipMute(muet, 'b1').find((c) => c.id === 'b1')?.muted, false, 'réversible');
  assert.equal(clips.find((c) => c.id === 'b1')?.muted, false, 'et la liste d’origine est intacte');
});

test('ALC-491 — fondus : bornés par la protection anti-clic', () => {
  const c = clip('a1', 'A', 'other', 1, 8);
  assert.equal(setClipFade(c, 'in', 60).fadeInMs, 60);
  assert.equal(setClipFade(c, 'out', 60).fadeOutMs, 60);
  assert.equal(setClipFade(c, 'in', -10).fadeInMs, EDIT_LIMITS.minFadeMs, 'jamais négatif');
  assert.equal(setClipFade(c, 'in', 9999).fadeInMs, EDIT_LIMITS.maxFadeMs, 'jamais au-delà du plafond');
  assert.equal(c.fadeInMs, undefined, 'le clip d’origine est intact');
});

test('ALC-491 — pile annuler/rétablir : pure, bornée, et le rétablissement s’invalide au geste suivant', () => {
  const h = createEditHistory<SampleClip[]>(base());
  assert.equal(h.canUndo(), false, 'rien à annuler au départ');
  assert.equal(h.canRedo(), false);

  h.push(cutClipsAtBar(h.present, 9));
  assert.equal(h.present.length, 6, 'la coupe est empilée');
  assert.equal(h.canUndo(), true);

  h.push(toggleClipMute(h.present, 'b1'));
  assert.equal(h.present.find((c) => c.id === 'b1')?.muted, true);

  h.undo();
  assert.equal(h.present.find((c) => c.id === 'b1')?.muted, false, 'le mute est annulé');
  assert.equal(h.canRedo(), true, 'et il est rétablissable');

  h.redo();
  assert.equal(h.present.find((c) => c.id === 'b1')?.muted, true, 'le rétablissement rend le même état');

  // Un nouveau geste invalide la pile de rétablissement — comme tout éditeur.
  h.push(cloneClip(h.present, 'a1'));
  assert.equal(h.canRedo(), false, 'le rétablissement est invalidé');

  // Un geste sans effet ne crée pas de point de retour.
  const avant = h.depth().past;
  h.push(h.present);
  assert.equal(h.depth().past, avant, 'aucun point de retour pour un geste vide');

  // La profondeur est bornée.
  const borne = createEditHistory<number>(0, 3);
  for (let i = 1; i <= 10; i++) borne.push(i);
  assert.ok(borne.depth().past <= 3, `profondeur bornée (${borne.depth().past})`);
});

test('ALC-491 — le montage édité se compile et le relevé cesse d’être vide', () => {
  // Le scénario du brief : on édite, on compile, on relève.
  const clips = cutClipsAtBar(toggleClipMute(base(), 'b1'), 9);
  const score = compileClipsToArrangementScore(clips, { masterBpm: 122.4 });
  const o = buildDiagnosticObject({
    masterBpm: 122.4, partitionMasterBpm: score.masterBpm ?? null, effectiveBpmA: 122.4, effectiveBpmB: 81.7,
    ratioLabel: '3:2', transport: 'stopped', counter: { bar: 1, measure: 'M01.1', elapsedSeconds: 0 },
    clipWindows: clipWindowsFromScore(score),
    decks: { A: { baseBpm: 122.4, pitchPercent: 0, rate: 1 }, B: { baseBpm: 81.7, pitchPercent: 0, rate: 1 } },
  });
  assert.equal(o.partitionState, 'appliquée', 'la partition est appliquée');
  assert.ok(o.clipWindows.actives > 0, `actives > 0 (${o.clipWindows.actives})`);
  assert.deepEqual(o.driftPct, { A: 0, B: 0 }, 'et le drift reste nul');
  assert.equal(o.counter.measure, 'M01.1', 'retour à M01.1');
  // Le clip muet n'écrit rien dans la partition : c'est la règle du montage.
  assert.equal(clips.find((c) => c.id === 'b1')?.muted, true);
});

test('ALC-491 — les aides de lecture : clip sous la mesure, portée du montage', () => {
  const clips = base();
  assert.equal(clipAtBar(clips, 'A', 5)?.id, 'a1', 'la mesure 5 est dans le clip A');
  assert.equal(clipAtBar(clips, 'B', 5)?.id, 'b1');
  assert.equal(clipAtBar(clips, 'A', 20), null, 'au-delà, plus rien');
  assert.equal(montageBars(clips), 17, 'la portée couvre la fin du dernier clip');
  assert.equal(montageBars([]), 1, 'un montage vide couvre au moins une mesure');
});
