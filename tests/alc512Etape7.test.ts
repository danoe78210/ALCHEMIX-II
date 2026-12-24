import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appliquerBedSection, compileClipsToArrangementScore, raisonMuteStem,
  serializeArrangementScore, type SampleClip,
} from '$lib/audio/stemMix';
import { cutClipsAtBar, setClipFade } from '$lib/utils/clipEdit';
import { buildDiagnosticObject, clipWindowsFromScore, type DiagnosticInput } from '$lib/utils/diagnostic';
import { measureLabel } from '$lib/utils/editorPlaylist';

const masterBpm = 120;
const clipA: SampleClip = {
  id: 'a', deck: 'A', stem: 'bass', label: 'Basse', sourceStartBar: 1,
  targetStartBar: 1, durationBars: 8, muted: false, gain: 0,
};
const clipB: SampleClip = { ...clipA, id: 'b', deck: 'B', stem: 'drums', label: 'Batterie' };
const appliquer = () => compileClipsToArrangementScore([clipA, clipB], { masterBpm });

function diagnostic(
  score: ReturnType<typeof appliquer> | null,
  transport: DiagnosticInput['transport'], bar: number, elapsedSeconds: number,
) {
  return buildDiagnosticObject({
    masterBpm, partitionMasterBpm: score?.masterBpm ?? null,
    effectiveBpmA: masterBpm, effectiveBpmB: masterBpm, ratioLabel: '1:1', transport,
    counter: { bar, measure: measureLabel(bar), elapsedSeconds },
    clipWindows: clipWindowsFromScore(score),
    decks: {
      A: { baseBpm: masterBpm, pitchPercent: 0, rate: 1 },
      B: { baseBpm: 100, pitchPercent: 20, rate: 1.2 },
    },
  });
}

test('ALC-512-1 — AMORCER puis compiler : deux fenêtres actives de huit mesures au tempo maître', () => {
  const score = appliquer();
  assert.equal(score.masterBpm, masterBpm);
  assert.deepEqual(clipWindowsFromScore(score).map(({ deck, from, to, muted, silentLane }) =>
    ({ deck, from, to, muted, silentLane })).sort((a, b) => a.deck.localeCompare(b.deck)), [
    { deck: 'A', from: 1, to: 9, muted: false, silentLane: false },
    { deck: 'B', from: 1, to: 9, muted: false, silentLane: false },
  ]);
});

test('ALC-512-2 — APPLIQUER : le diagnostic passe de « aucune » à « appliquée », deux fenêtres actives', () => {
  assert.equal(diagnostic(null, 'stopped', 1, 0).partitionState, 'aucune');
  const releve = diagnostic(appliquer(), 'stopped', 1, 0);
  assert.equal(releve.partitionState, 'appliquée');
  assert.equal(releve.clipWindows.actives, 2);
});

test('ALC-512-3 — LECTURE → STOP-ZÉRO : M01.1 et dérive nulle sur les deux platines synchronisées', () => {
  const score = appliquer();
  // La loi pure reçoit le compteur remis à zéro par le transport ; elle ne commande pas le moteur.
  const lecture = diagnostic(score, 'playing', 3.25, 4.5);
  assert.equal(lecture.counter.measure, 'M03.2');
  assert.equal(lecture.counter.transport, 'playing');
  const stop = diagnostic(score, 'stopped', 1, 0);
  assert.deepEqual(stop.counter, { measure: 'M01.1', bar: 1, beat: 1, elapsedSeconds: 0, transport: 'stopped' });
  assert.deepEqual(stop.driftPct, { A: 0, B: 0 });
});

test('ALC-512-4 — ALC-505 : le veto manuel prime sur le lit avant et après compilation', () => {
  const mutes = { vocals: true, drums: true, bass: true, other: false };
  const vetos = { bass: true };
  const bedAvant = [clipA.stem, 'vocals'];
  const score = compileClipsToArrangementScore([clipA, { ...clipB, deck: 'A', stem: 'vocals' }], { masterBpm });
  const bedApres = score.timeline[0].deckA;
  for (const bed of [bedAvant, bedApres]) {
    assert.ok(bed.includes('bass'), 'le lit demande bien de rouvrir la basse');
    assert.deepEqual(appliquerBedSection(mutes, bed, vetos), { vocals: false, drums: true, bass: true, other: true });
  }
});

test('ALC-512-5 — ALC-510 : solo prioritaire, puis seuls les vetos explicites restent signalés', () => {
  const pendant = { mute: true, soloArme: true, manuel: true, phraseCoupee: true };
  assert.equal(raisonMuteStem(pendant), 'solo');
  assert.equal(raisonMuteStem({ ...pendant, soloArme: false }), 'manuel');
  assert.equal(raisonMuteStem({ ...pendant, soloArme: false, manuel: false }), 'phrase');
  assert.equal(raisonMuteStem({ mute: false, soloArme: false, manuel: false }), 'aucune');
});

test('ALC-512-6 — limite ALC-508/509 : aucun fondu ni gain individuel sérialisé, seulement le gain par platine', () => {
  const premier = { ...clipA, gain: -6, fadeInMs: 60, fadeOutMs: 250 };
  const autre = { ...clipB, deck: 'A' as const, gain: -12, fadeInMs: 80, fadeOutMs: 100 };
  const serialiser = (clips: SampleClip[]) => serializeArrangementScore(compileClipsToArrangementScore(clips, { masterBpm }));
  const cles = new Set<string>();
  const sortie = serialiser([premier, autre]);
  const score = JSON.parse(sortie, (cle, valeur) => { cles.add(cle); return valeur; });
  for (const cle of ['fadeInMs', 'fadeOutMs', 'gain']) assert.equal(cles.has(cle), false, cle);
  assert.deepEqual([...cles].filter((cle) => /gain/i.test(cle)), ['gainA']);
  assert.equal(score.timeline[0].gainA, premier.gain);
  assert.equal(sortie, serialiser([premier, { ...autre, gain: -18 }]));
});

test('ALC-512-7 — coupe minimale à 0,25 mesure et fondu de 250 ms indépendant du tempo', () => {
  const clips = [clipA];
  assert.deepEqual(cutClipsAtBar(clips, 1.249), clips);
  assert.deepEqual(cutClipsAtBar(clips, 8.751), clips);
  const fragments = cutClipsAtBar(clips, 1.25);
  assert.deepEqual(fragments.map((clip) => clip.durationBars), [0.25, 7.75]);
  const [fragment] = fragments;
  assert.equal(fragment.fadeOutMs, 60);
  const dureeMs = fragment.durationBars * 4 * 60_000 / 300;
  assert.equal(dureeMs, 200);
  const avecFondu = setClipFade(fragment, 'out', 250);
  assert.equal(avecFondu.fadeOutMs, 250);
  assert.equal(avecFondu.durationBars, fragment.durationBars);
});
