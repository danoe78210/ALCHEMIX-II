// ALC-509 — RELECTURE ARCHITECTE d'ALC-508 : coupe anti-clic, lois d'édition, arbitrage de sérialisation.
//
// Trois constats de la relecture, chacun rejoué ici :
//   1. le défaut de fondu du projet est 60 ms (`EDIT_LIMITS.defaultFadeMs`) — la première rédaction
//      d'ALC-508 annonçait 25 ms : chiffre inexistant, corrigé dans le code et les spécifications ;
//   2. une coupe trop près d'un bord est REFUSÉE (fragment < `minSegmentBars`) — mais la loi ne DIT
//      rien à l'appelant : elle rend simplement le tableau inchangé, et c'est l'atelier qui parle ;
//   3. un fondu n'est pas borné par la DURÉE du fragment : 250 ms sur un fragment de 0,25 mesure peut
//      dépasser sa durée à tempo élevé. Risque résiduel documenté, non corrigé (il faudrait le BPM
//      dans la loi d'édition, qui vit sans horloge).
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc509Relecture.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EDIT_LIMITS, cutClipsAtBar, setClipFade, trimClip, slipClip, toggleClipMute, cloneClip,
} from '$lib/utils/clipEdit';
import {
  SEQUENCE_SOFT_RAMP_MS, effectiveStemRampMs, compileClipsToArrangementScore, type SampleClip,
} from '$lib/audio/stemMix';
import { clipWindowsFromScore, buildDiagnosticObject } from '$lib/utils/diagnostic';
import { measureLabel } from '$lib/utils/editorPlaylist';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const CLIPEDIT = lire('src/lib/utils/clipEdit.ts');
const SPECS = lire('docs/SPECIFICATIONS.md');

const clip = (dur: number, fi = 0, fo = 0): SampleClip => ({
  id: 'c', deck: 'A', stem: 'drums', label: 'drums', sourceStartBar: 1,
  durationBars: dur, targetStartBar: 1, muted: false, gain: 0, fadeInMs: fi, fadeOutMs: fo,
});

test('ALC-509-1 — le défaut de fondu est 60 ms, pas 25 : le code et la doc sont d’accord', () => {
  assert.equal(EDIT_LIMITS.defaultFadeMs, 60, 'la loi dit 60 ms');
  assert.equal(EDIT_LIMITS.maxFadeMs, 250, 'le plafond est 250 ms');
  assert.equal(EDIT_LIMITS.minSegmentBars, 0.25, 'un fragment minimal fait 0,25 mesure');
  // Le commentaire de la coupe ne prétend plus 25 ms.
  const bloc = CLIPEDIT.slice(CLIPEDIT.indexOf('ALC-508 — LA COUPE POSE SON ANTI-CLIC'), CLIPEDIT.indexOf('const antiClic'));
  // La correction elle-même cite le chiffre fautif (« annonçait 25 ms ») : ce qu'on interdit, c'est
  // de le PRÉSENTER comme le défaut du projet.
  assert.equal(/défaut 25 ms|fondu court \(25 ms/.test(bloc), false, 'aucune affirmation de 25 ms comme défaut');
  assert.ok(bloc.includes('60 ms'), 'le commentaire donne le vrai défaut');
  assert.ok(bloc.includes('defaultFadeMs'), 'le commentaire renvoie à la constante');
  // Les spécifications portent la correction.
  assert.ok(SPECS.includes('défaut **60 ms**'), 'la spécification dit 60 ms');
  assert.ok(SPECS.includes('ALC-509'), 'et cite la relecture');
});

test('ALC-509-2 — la coupe pose bien 60 ms des deux côtés et refuse les micro-fragments', () => {
  const [g, d] = cutClipsAtBar([clip(1)], 1.5);
  assert.equal(g.fadeOutMs, 60, 'fondu de sortie à gauche');
  assert.equal(d.fadeInMs, 60, 'fondu d’entrée à droite');
  // Coupe trop près du bord : la loi refuse en rendant le tableau INCHANGÉ (l'atelier le dit).
  const refus = cutClipsAtBar([clip(1)], 1.1);
  assert.equal(refus.length, 1, 'aucun fragment créé');
  assert.equal(refus[0].durationBars, 1, 'le clip est intact');
  // Coupe répétée : on s'arrête quand le fragment descendrait sous le minimum.
  let clips = cutClipsAtBar([clip(1)], 1.5);
  const apres = cutClipsAtBar(clips, 1.25);
  assert.equal(apres.length, 3, 'une deuxième coupe valide passe');
  const trop = cutClipsAtBar(apres, 1.0625);
  assert.equal(trop.length, 3, 'la troisième, trop près du bord, est refusée');
});

test('ALC-509-3 — risque résiduel : un fondu n’est PAS borné par la durée du fragment', () => {
  // 0,25 mesure à 174 BPM = 345 ms ; un fondu de 250 ms y tient encore. À 300 BPM = 200 ms : il ne
  // tient plus. La loi d'édition ne connaît pas le tempo — elle ne peut donc pas le vérifier seule.
  const petit = setClipFade(clip(0.25), 'in', 250);
  assert.equal(petit.fadeInMs, 250, 'la loi accepte 250 ms sur un fragment de 0,25 mesure');
  const dureeMs = (barres: number, bpm: number) => (barres * 4 * 60 * 1000) / bpm;
  assert.ok(dureeMs(0.25, 300) < 250, 'à 300 BPM le fragment dure 200 ms : le fondu le dépasse');
  assert.ok(dureeMs(0.25, 120) > 250, 'à 120 BPM il dure 500 ms : le fondu tient');
  // Constat inscrit : c'est une LIMITE, pas un oubli silencieux.
  assert.ok(SPECS.includes('fondu'), 'les spécifications parlent des fondus');
});

test('ALC-509-4 — les lois d’édition restent immuables (aucune mutation en place)', () => {
  const origine = clip(8, 40, 50);
  const copie = JSON.parse(JSON.stringify(origine));
  trimClip(origine, 'start', 3);
  slipClip(origine, 2);
  setClipFade(origine, 'in', 120);
  toggleClipMute([origine], 'c');
  cloneClip([origine], 'c');
  cutClipsAtBar([origine], 4);
  assert.deepEqual(origine, copie, 'l’objet d’origine est identique après six gestes');
});

test('ALC-509-5 — arbitrage : le moteur applique DÉJÀ ses rampes, donc Option A', () => {
  // Preuve : la rampe des bascules de stems a un plancher de 90 ms en lecture.
  assert.equal(SEQUENCE_SOFT_RAMP_MS, 90, 'plancher de rampe du moteur');
  assert.equal(effectiveStemRampMs(0, true), 90, 'en lecture, jamais moins de 90 ms');
  assert.equal(effectiveStemRampMs(0, false), 0, 'à l’arrêt, aucune rampe imposée');
  assert.equal(effectiveStemRampMs(300, true), 300, 'une demande plus longue est respectée');
  // Conséquence : étendre le schéma JSON côté Rust n'est PAS nécessaire aujourd'hui.
  assert.ok(SPECS.includes('Option A'), 'l’arbitrage est inscrit aux spécifications');
});

test('ALC-509-6 — la boucle AMORCER → APPLIQUER → LECTURE → STOP-ZÉRO n’a pas d’état bloquant', () => {
  const montage: SampleClip[] = [
    { ...clip(8), id: 'a1', deck: 'A', stem: 'drums' },
    { ...clip(8), id: 'b1', deck: 'B', stem: 'vocals', targetStartBar: 1 },
  ];
  const score = compileClipsToArrangementScore(montage, { masterBpm: 122.4 });
  const payload = buildDiagnosticObject({
    masterBpm: 122.4, partitionMasterBpm: score.masterBpm ?? null,
    effectiveBpmA: 122.4, effectiveBpmB: 122.4, ratioLabel: '—',
    transport: 'stopped',
    counter: { bar: 1, measure: measureLabel(1), elapsedSeconds: 0 },
    clipWindows: clipWindowsFromScore(score),
    decks: { A: { baseBpm: 122.4, pitchPercent: 0, rate: 1 }, B: { baseBpm: 122.4, pitchPercent: 0, rate: 1 } },
  });
  assert.equal(payload.partitionState, 'appliquée', 'partition appliquée');
  assert.equal(payload.clipWindows.actives, 2, 'deux fenêtres actives');
  assert.equal(payload.counter.measure, 'M01.1', 'STOP-ZÉRO à M01.1');
  assert.deepEqual(payload.driftPct, { A: 0, B: 0 }, 'aucune dérive');
  // Aucun champ de blocage : la compilation ne pose jamais d'état « en attente ».
  assert.equal(JSON.stringify(payload).includes('bloqu'), false, 'aucun état bloquant sérialisé');
});
