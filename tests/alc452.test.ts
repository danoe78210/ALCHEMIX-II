// ALC-452 (sous-tâche ALC-446 LOT 6.1) — EXPORTER LE MASHUP (WAV). Le plan de rendu hors-ligne est une LOI
// pure : c'est lui qu'on rejoue ici (registres, fenêtres de source, vitesse, dosages, filtres, refus). Le
// rendu lui-même (OfflineAudioContext) et l'encodage WAV s'appuient sur les lois existantes du projet.
// Lancement : node --import ./tests/loader.mjs --test tests/alc452.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { planOfflineRender, type MashupArrangementScore } from '$lib/audio/stemMix';

const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8');
const STORE = readFileSync(fileURLToPath(new URL('../src/lib/stores/mixer.svelte.ts', import.meta.url)), 'utf8');
const PLAYER = readFileSync(fileURLToPath(new URL('../src/lib/audio/player.ts', import.meta.url)), 'utf8');
const RENDER = readFileSync(fileURLToPath(new URL('../src/lib/audio/offlineRender.ts', import.meta.url)), 'utf8');

const score = (timeline: MashupArrangementScore['timeline'], over: Partial<MashupArrangementScore> = {}): MashupArrangementScore => ({
  version: '1.0',
  title: 'essai',
  masterBpm: 120,
  timeline,
  ...over,
});

const PARTITION = score([
  { bar: 1, deckA: ['drums', 'vocals'], deckB: [] },
  { bar: 9, deckA: ['drums'], deckB: ['vocals'], gainB: -3, filterB: { type: 'hpf', freqHz: 280 } },
  { bar: 17, deckA: [], deckB: [] },
]);

test('ALC-452 — le plan de rendu pose chaque registre à son heure, avec sa fenêtre et sa vitesse', () => {
  const plan = planOfflineRender(PARTITION, {
    masterBpm: 120,
    decks: { A: { anchorSec: 0.5, bpm: 120 }, B: { anchorSec: 1.25, bpm: 128 } },
    available: { A: ['drums', 'vocals'], B: ['vocals'] },
  });
  assert.equal(plan.durationSeconds, 32, 'huit mesures à 120 BPM = 16 s par repère, deux repères = 32 s');
  assert.ok(!plan.missing.length, 'tous les registres demandés sont disponibles');
  // Au premier repère, A rend DEUX registres ; au second, elle n'en rend plus qu'un (la partition le dit).
  const duoA = plan.entries.filter((e) => e.deck === 'A' && e.atSeconds === 0);
  const b = plan.entries.find((e) => e.deck === 'B')!;
  assert.equal(duoA.length, 2, 'la platine A rend ses DEUX registres au premier repère');
  assert.equal(
    plan.entries.filter((e) => e.deck === 'A' && e.atSeconds === 16).length,
    1,
    'et un seul au repère suivant — la tranche suit la partition, elle ne prolonge rien',
  );
  assert.deepEqual(duoA.map((e) => e.stem).sort(), ['drums', 'vocals'], 'exactement ceux de la partition');
  assert.equal(duoA[0].atSeconds, 0, 'le premier repère est l’origine du fichier');
  assert.equal(duoA[0].durationSeconds, 16, 'chaque tranche dure la longueur de son repère');
  assert.equal(duoA[0].fromSeconds, 0.5, 'elle lit le fichier à partir de l’ancrage de la platine');
  assert.equal(duoA[0].rate, 1, 'à tempo égal, aucune vitesse');
  assert.equal(b.atSeconds, 16, 'la platine B entre au second repère, donc à 16 s');
  // La fenêtre est en SECONDES DE FICHIER : la mesure de B y vaut 4×60/128 = 1,875 s (pas 2 s, qui est la
  // mesure de la PARTITION) — deux tempos, deux mesures, une seule arithmétique.
  assert.equal(b.fromSeconds, 1.25 + 8 * (4 * 60) / 128, 'et lit son fichier 8 mesures de SA grille après son ancrage');
  assert.equal(b.rate, 0.9375, 'à 128 BPM face à 120 BPM, elle ralentit (loi du tempo)');
  assert.equal(b.gainDb, -3, 'le dosage du repère est porté par la tranche');
  assert.deepEqual(b.filter, { type: 'hpf', freqHz: 280 }, 'et son filtre aussi');
  // Un repère VIDE n'écrit rien : c'est lui qui fait taire le son, pas une tranche silencieuse.
  assert.equal(plan.entries.length, 4, 'aucune tranche pour le repère de fermeture (les tranches s’arrêtent au dernier repère sonore)');
});

test('ALC-452 — un registre manquant est DIT : un export partiel ne serait pas le montage', () => {
  const plan = planOfflineRender(PARTITION, {
    masterBpm: 120,
    decks: { A: { anchorSec: 0, bpm: 120 }, B: { anchorSec: 0, bpm: 120 } },
    available: { A: ['drums'], B: ['vocals'] },
  });
  assert.deepEqual(plan.missing, ['A vocals'], 'on nomme la platine ET le registre manquants');
  assert.ok(
    !plan.entries.some((e) => e.deck === 'A' && e.stem === 'vocals'),
    'et on ne pose pas une tranche muette à sa place',
  );
  // Sans tempo de platine, la vitesse et la fenêtre seraient une invention : on refuse.
  const sansTempo = planOfflineRender(PARTITION, { masterBpm: 120, decks: { B: { anchorSec: 0, bpm: 120 } }, available: {} });
  assert.ok(sansTempo.missing.some((m) => /tempo de A/.test(m)), 'un tempo manquant est dit');
  assert.ok(!sansTempo.entries.some((e) => e.deck === 'A'), 'et rien n’est écrit pour cette platine');
  // Sans partition, il n’y a rien à rendre — sans lever ni inventer une durée.
  const vide = planOfflineRender(null, { masterBpm: 120 });
  assert.deepEqual(vide.entries, [], 'aucune tranche');
  assert.equal(vide.durationSeconds, 0, 'aucune durée inventée');
  // Un filtre « none » n’est pas un filtre (partition à deux repères : un repère seul n’a pas de durée).
  const sansFiltre = planOfflineRender(
    score([
      { bar: 1, deckA: ['drums'], deckB: [], filterA: { type: 'none', freqHz: 0 } },
      { bar: 9, deckA: [], deckB: [] },
    ]),
    { masterBpm: 120, decks: { A: { anchorSec: 0, bpm: 120 } } }
  );
  assert.equal(sansFiltre.entries[0].filter, undefined, 'un repère sans filtre n’en porte pas');
  // Un dernier repère SONORE n'a pas de durée : on le dit, au lieu de tronquer le fichier en silence.
  const tronque = planOfflineRender(score([{ bar: 1, deckA: ['drums'], deckB: [] }]), {
    masterBpm: 120,
    decks: { A: { anchorSec: 0, bpm: 120 } },
  });
  assert.deepEqual(tronque.entries, [], 'un repère sans suivant ne produit aucune tranche');
  assert.ok(tronque.warnings.some((w) => /sans repère de fermeture/.test(w)), 'et l’export le signale au lieu de couper en silence');
  // Le dosage à la RACINE de la partition sert de repli quand le repère n’en porte pas.
  const racine = planOfflineRender(
    score(
      [
        { bar: 1, deckA: ['drums'], deckB: [] },
        { bar: 9, deckA: [], deckB: [] },
      ],
      { gainA: -2 }
    ),
    { masterBpm: 120, decks: { A: { anchorSec: 0, bpm: 120 } } }
  );
  assert.equal(racine.entries[0].gainDb, -2, 'le dosage global de la partition est respecté');
});

test('ALC-452 — le rendu hors-ligne lit les échantillons du moteur EN LECTURE SEULE, et rien ne se décide ailleurs', () => {
  // La porte vers le son : le Player expose son échantillon décodé, le store le relaie par platine.
  assert.match(PLAYER, /stemBuffer\(name: StemName\): AudioBuffer \| null \{\s*return this\.stemBuffers\[name\] \?\? null;/, 'le Player rend l’échantillon décodé, jamais un silence');
  assert.match(STORE, /deckStemBuffer\(deck: DeckId, stem: StemName\): AudioBuffer \| null \{\s*return this\.getPlayer\(deck\)\?\.stemBuffer\(stem\) \?\? null;/, 'et le store le relaie');
  // Le rendu EXÉCUTE le plan : aucune décision musicale n'est prise dans le module de rendu.
  assert.match(RENDER, /for \(const e of plan\.entries\) \{/, 'il parcourt le plan');
  assert.match(RENDER, /src\.playbackRate\.value = Math\.max\(0\.25, Math\.min\(4, e\.rate\)\);/, 'il applique la vitesse du plan');
  assert.match(RENDER, /gain\.gain\.value = e\.gainDb === 0 \? 1 : Math\.pow\(10, e\.gainDb \/ 20\);/, 'et son dosage, en linéaire');
  assert.match(RENDER, /src\.start\(e\.atSeconds, e\.fromSeconds, duree\);/, 'il pose la tranche à son heure, à sa fenêtre et sur sa longueur');
  assert.match(RENDER, /biq\.type = e\.filter\.type === 'hpf' \? 'highpass' : 'lowpass';/, 'et son filtre, du même type que la loi');
  assert.match(RENDER, /if \(duree <= 0\) continue;/, 'une tranche vide n’est pas posée');
  assert.ok(RENDER.includes('encodeWav16Stereo'), 'l’encodage WAV passe par l’encodeur unique du projet');
  assert.match(RENDER, /if \(!plan\.entries\.length\) throw new Error\(/, 'et un plan vide LÈVE au lieu d’écrire un fichier muet');
  // Le crête annoncée après écriture est MESURÉE sur le rendu, jamais estimée.
  assert.match(RENDER, /export function peakDbOfBuffer\(buffer: AudioBuffer\): number \{/, 'la crête est mesurée sur le buffer rendu');
});

test('ALC-452 — l’export écrit un fichier, refuse ce qui serait partiel, et se protège des doubles clics', () => {
  assert.ok(MODAL.includes('data-testid="sample-export"'), 'la commande d’export existe');
  assert.match(MODAL, /async function exportMashup\(\): Promise<void> \{/, 'elle est asynchrone (rendu hors-ligne)');
  assert.match(MODAL, /if \(exporting\) return;/, 'un second clic ne lance pas un second rendu');
  assert.match(MODAL, /disabled=\{exporting\}/, 'et le bouton le montre');
  assert.match(MODAL, /const verdict = preflightExport\(\);/, 'le pré-vol passe en premier');
  assert.match(MODAL, /await mixerStore\.prepareStemsForEdit\('A'\);\s*await mixerStore\.prepareStemsForEdit\('B'\);/, 'les platines sont préparées avant de rendre : sans stems décodés il n’y a rien à écrire');
  assert.match(MODAL, /const plan = planOfflineRender\(compiled, \{/, 'le plan vient de la LOI, sur la partition compilée');
  assert.match(MODAL, /notice = `Export refusé : \$\{plan\.missing\.join\(', '\)\} indisponible\(s\) pour le rendu/, 'un registre manquant REFUSE l’export en le nommant');
  assert.match(MODAL, /notice = 'Export refusé : la partition ne porte aucun registre audible\./, 'une partition vide refuse aussi');
  assert.match(MODAL, /const buffer = await renderOfflinePlan\(plan, pcm\);/, 'le rendu exécute le plan');
  assert.match(MODAL, /exportedPeakDb = peakDbOfBuffer\(buffer\);/, 'la crête est MESURÉE sur le rendu');
  assert.match(MODAL, /lien\.download = verdict\.filename;/, 'et le fichier porte le nom horodaté du pré-vol');
  assert.match(MODAL, /notice = `Export interrompu : \$\{err instanceof Error \? err\.message : String\(err\)\}\. Aucun fichier n’a été écrit\.`;/, 'un échec est dit, et dit qu’il n’a rien écrit');
  assert.match(MODAL, /exporting = false;/, 'et l’état est toujours relâché');
  assert.ok(MODAL.includes('data-testid="sample-preflight"'), 'le pré-vol reste accessible seul, sans écrire');
});