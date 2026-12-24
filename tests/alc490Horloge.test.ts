// ALC-490 — Étape 1 : horloge unique et persistance du relevé après l'aller-retour.
//
// Symptôme relevé sur le terrain : après APPLIQUER → LECTURE → STOP-ZÉRO → { }, le JSON montrait
// `bpm.partition: null` et `clipWindows.actives: 0`, alors que `driftPct: { A: 0, B: 0 }` et le retour
// à M01.1 étaient bons.
//
// Deux causes distinctes, et une seule était un défaut :
//   · `clipWindows.actives: 0` ÉTAIT un défaut : le tableau était construit VIDE, en dur, dans Wave
//     Studio — il annonçait zéro fenêtre même avec un montage en place. Corrigé par la loi pure
//     `clipWindowsFromScore`, qui lit la MÊME source que l'éditeur.
//   · `bpm.partition: null` n'était pas un défaut : aucun montage n'était compilé. Mais un `null` sans
//     explication se lit comme une panne — le relevé porte désormais `partitionState`.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc490Horloge.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compileClipsToArrangementScore, type SampleClip } from '$lib/audio/stemMix';
import { clipWindowsFromScore, buildDiagnosticObject } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const DIAG = lire('src/lib/utils/diagnostic.ts');

/** Un montage réel : instrumental A + voix B, plus une basse B muette. */
function montage() {
  const clip = (deck: 'A' | 'B', stem: SampleClip['stem'], start: number, dur: number, muted = false): SampleClip => ({
    id: `${deck}-${stem}-${start}`, deck, stem, label: `${stem} ${deck}`,
    sourceStartBar: 1, durationBars: dur, targetStartBar: start, muted, gain: 0,
  });
  return compileClipsToArrangementScore(
    [clip('A', 'other', 1, 16), clip('A', 'drums', 1, 16), clip('B', 'vocals', 1, 16), clip('B', 'drums', 9, 8, true)],
    { masterBpm: 122.4 },
  );
}

test('ALC-490 — les fenêtres du relevé sont RÉELLES, plus un tableau vide', () => {
  const score = montage();
  const fenetres = clipWindowsFromScore(score, (d, s) => d === 'B' && s === 'vocals');
  assert.ok(fenetres.length > 0, 'un montage produit des fenêtres');
  const o = buildDiagnosticObject({
    masterBpm: 122.4, partitionMasterBpm: score.masterBpm ?? null, effectiveBpmA: 122.4, effectiveBpmB: 81.7,
    ratioLabel: '3:2', transport: 'stopped', counter: { bar: 1, measure: 'M01.1', elapsedSeconds: 0 },
    clipWindows: fenetres,
    decks: { A: { baseBpm: 122.4, pitchPercent: 0, rate: 1 }, B: { baseBpm: 81.7, pitchPercent: 0, rate: 1 } },
  });
  assert.ok(o.clipWindows.actives > 0, `actives > 0 (relevé : ${o.clipWindows.actives})`);
  assert.ok(o.clipWindows.detail.length > 0, 'et le détail nomme les fenêtres');
  assert.ok(o.clipWindows.detail.some((l) => l.includes('voie_muette')), 'la voie muette est nommée');
  assert.equal(o.bpm.partition, 122.4, 'la partition est datée de son tempo');
  assert.deepEqual(o.driftPct, { A: 0, B: 0 }, 'et le drift reste nul');
});

test('ALC-490 — sans montage, le relevé DIT pourquoi la partition est nulle', () => {
  assert.deepEqual(clipWindowsFromScore(null), [], 'aucun montage → aucune fenêtre');
  assert.deepEqual(clipWindowsFromScore(undefined), [], 'et rien ne casse si le score est absent');
  const vide = buildDiagnosticObject({
    masterBpm: 0, partitionMasterBpm: null, effectiveBpmA: 0, effectiveBpmB: 0, ratioLabel: '--',
    transport: 'stopped', counter: { bar: 1, measure: 'M01.1', elapsedSeconds: 0 },
    clipWindows: clipWindowsFromScore(null),
  });
  assert.equal(vide.partitionState, 'aucune', 'l’état est dit');
  assert.equal(vide.bpm.partition, null, 'et la valeur reste honnêtement nulle');
  assert.equal(vide.clipWindows.actives, 0, 'zéro fenêtre, comme il se doit');
});

test('ALC-490 — Wave Studio lit la source unique, il ne fabrique plus ses fenêtres', () => {
  assert.equal(STUDIO.includes('const fenetres: DiagnosticClipWindow[] = [];'), false, 'plus de tableau vide en dur');
  assert.ok(STUDIO.includes('clipWindowsFromScore('), 'il appelle la loi pure');
  assert.ok(STUDIO.includes('mixerStore.activeArrangementScore'), 'sur le montage APPLIQUÉ');
  assert.ok(STUDIO.includes('mixerStore.soundingStemMute('), 'et lit la couche qui SONNE pour la voie');
  assert.ok(DIAG.includes('export function clipWindowsFromScore('), 'la loi vit dans diagnostic.ts');
  assert.ok(DIAG.includes('sampleClipsFromArrangementScore(score)'), 'et passe par la MÊME source que l’éditeur');
  assert.ok(DIAG.includes("partitionState: input.partitionMasterBpm === null ? 'aucune' : 'appliquée'"), 'l’état de partition est calculé, pas supposé');
});

test('ALC-490 — une seule horloge : masterBpm pilote grille, compteur, tête et métronome', () => {
  // Le métronome prend sa mesure de la MÊME horloge que la grille.
  assert.ok(STUDIO.includes('const bar = arrangementBarSeconds(mixerStore.masterBpmNow);'), 'le CLIC suit masterBpmNow');
  // Le compteur et la tête lisent la position de la partition, pas un second calcul.
  assert.ok(STUDIO.includes('measureLabel(mixerStore.arrangementBarNow ?? 1)'), 'le compteur suit arrangementBarNow');
  // ALC-495 : le bandeau affiche masterBpmNow AUSSI, mais avec sa décimale (81,7 et non 82) — la
  // même horloge, arrondie plus finement pour ne plus contredire les platines.
  assert.ok(STUDIO.includes('mixerStore.masterBpmNow.toFixed(1)'), 'le bandeau affiche masterBpmNow');
  // L'atelier n’a pas d’horloge à lui : il lit la même.
  assert.ok(ATELIER.includes('measureLabel(mixerStore.arrangementBarNow ?? 1)'), 'l’atelier suit la même position');
  assert.ok(ATELIER.includes('Math.round(mixerStore.masterBpmNow)'), 'et le même tempo');
  assert.equal(/new Metronome|setInterval|requestAnimationFrame/.test(ATELIER), false, 'aucune horloge propre dans l’atelier');
  // Le relevé ne déclare rien d'autre que ce que le moteur joue.
  assert.ok(DIAG.includes('heardBpm: fr1(dk.baseBpm * (Number.isFinite(dk.rate) ? dk.rate : 1))'), 'heardBpm = tempo du fichier × vitesse jouée');
  assert.ok(DIAG.includes('(decks.A.heardBpm / (declared.A || 1) - 1) * 100'), 'driftPct compare l’entendu au déclaré');
});

test('ALC-490 — l’isolation de l’éditeur tient toujours (Étape 1, volet isolation)', () => {
  for (const ancien of ['SampleEditorModal', 'BeatgridView', 'ArrangementEditorModal']) {
    assert.equal(STUDIO.includes(`import ${ancien}`), false, `Wave Studio n’importe plus ${ancien}`);
  }
  assert.ok(STUDIO.includes('<WaveStudioWorkshop bind:open={editionOuverte} />'), 'il monte son atelier');
  assert.ok(ATELIER.includes('fixed inset-0 z-50') && ATELIER.includes('h-screen overflow-hidden'), 'plein écran borné');
  assert.ok(ATELIER.includes('data-testid="workshop-empty"'), 'et l’état vide existe');
});
