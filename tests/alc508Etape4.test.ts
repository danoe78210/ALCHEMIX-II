// ALC-508 — ÉTAPE 4 : waveforms, phrases, édition non destructive et compilation cohérente.
//
// Les trois premiers volets étaient posés (ALC-500 calibration/zoom/aimant, ALC-504 phrases).
// Ce qui manquait vraiment, et qui est livré ici : LA COUPE POSE SON ANTI-CLIC (deux fragments nus
// recollés au sample près produisent un clic), et la COHÉRENCE vérifiée de la compilation vers
// `activeArrangementScore` — avec sa limite écrite, pas cachée.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc508Etape4.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EDIT_LIMITS, cutClipsAtBar, trimClip, slipClip, toggleClipMute, cloneClip, montageBars,
} from '$lib/utils/clipEdit';
import { compileClipsToArrangementScore, serializeArrangementScore, type SampleClip } from '$lib/audio/stemMix';
import { clipWindowsFromScore } from '$lib/utils/diagnostic';
import { calibrerColonnes, CIBLES_REGISTRE, indiceTransitoire } from '$lib/utils/waveform';
import { etatPhrase } from '$lib/utils/atelier';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

const clip = (id: string, deck: 'A' | 'B', stem: SampleClip['stem'], start: number, dur: number, muted = false): SampleClip => ({
  id, deck, stem, label: `${stem} ${deck}`, sourceStartBar: 1, durationBars: dur,
  targetStartBar: start, muted, gain: 0, fadeInMs: 0, fadeOutMs: 0,
});

// ── 1. Waveforms par registre ────────────────────────────────────────────────────────────────────

test('ALC-508 — la calibration est par registre : la Platine A ne fait plus de peigne, la B ne s’écrase plus', () => {
  // A : quatre registres de dynamiques très différentes, tous faibles → chacun sa cible.
  const faible = Array.from({ length: 24 }, () => ({ peak: 0.15, rms: 0.05 }));
  const calA = calibrerColonnes(faible, CIBLES_REGISTRE.vocals);
  assert.ok(Math.abs(calA[0].peak - CIBLES_REGISTRE.vocals) < 1e-9, 'la voix est ramenée à SA cible');
  // La batterie vise 0,96 mais le gain est plafonné à 6× → 0,90 : la cible n'est jamais une promesse
  // d'amplification infinie.
  const calB = calibrerColonnes(faible, CIBLES_REGISTRE.drums);
  assert.ok(Math.abs(calB[0].peak - 0.9) < 1e-9, 'la batterie monte au plafond de gain (6×)');
  assert.notEqual(CIBLES_REGISTRE.vocals, CIBLES_REGISTRE.drums, 'les cibles diffèrent — c’est le correctif');
  // Un transitoire reste distinguable du fond harmonique.
  assert.ok(indiceTransitoire({ peak: 0.9, rms: 0.12 }) > 0.45, 'attaque lisible');
  assert.ok(indiceTransitoire({ peak: 0.3, rms: 0.29 }) < 0.45, 'fond harmonique non confondu');
});

// ── 2. Rectangles de phrases ────────────────────────────────────────────────────────────────────

test('ALC-508 — les phrases portent leurs repères, leurs états et le lien à la barre d’outils', () => {
  const clips = [clip('a1', 'A', 'drums', 1, 8), clip('a2', 'A', 'bass', 9, 4, true)];
  assert.equal(etatPhrase(clips, 'A', [1, 2, 3, 4]).etat, 'actif', 'M1–M4 actif');
  assert.equal(etatPhrase(clips, 'A', [9, 10, 11, 12]).etat, 'muet', 'M9–M12 muet');
  assert.equal(etatPhrase(clips, 'A', [13, 14, 15, 16]).etat, 'vide', 'M13–M16 vide');
  // Le DOM de l'atelier expose ces états et le repère de mesure.
  assert.ok(ATELIER.includes('data-testid={`workshop-ruler-${d}-${ph.start}`}'), 'repère M1/M5/M9');
  assert.ok(ATELIER.includes('data-testid={`workshop-phrase-state-${d}-${ph.start}`}'), 'segment d’état');
  assert.ok(ATELIER.includes('SURVOL M${survol.bar}'), 'liaison avec la barre d’outils (survol)');
  assert.ok(ATELIER.includes("selection ? ' · SÉLECTION'"), 'et sélection');
});

// ── 3. Édition non destructive + anti-clic ──────────────────────────────────────────────────────

test('ALC-508 — la coupe pose l’anti-clic des deux côtés, sans jamais réduire un fondu existant', () => {
  const avant = clip('c', 'A', 'drums', 1, 16);
  const apres = cutClipsAtBar([avant], 9);
  assert.equal(apres.length, 2, 'deux fragments');
  const [g, d] = apres;
  assert.equal(g.fadeOutMs, EDIT_LIMITS.defaultFadeMs, 'le fragment de gauche reçoit un fondu de sortie');
  assert.equal(d.fadeInMs, EDIT_LIMITS.defaultFadeMs, 'celui de droite un fondu d’entrée');
  // Un fondu déjà plus long que le défaut est CONSERVÉ.
  const long = { ...avant, fadeOutMs: EDIT_LIMITS.maxFadeMs };
  const [, d2] = cutClipsAtBar([long], 9);
  assert.equal(d2.fadeInMs, EDIT_LIMITS.defaultFadeMs, 'le côté droit part du défaut');
  const [g2] = cutClipsAtBar([long], 9);
  assert.equal(g2.fadeOutMs, EDIT_LIMITS.maxFadeMs, 'le fondu long de gauche survit');
  // La somme des durées reste la durée d'origine : rien n'est perdu.
  assert.equal(g.durationBars + d.durationBars, avant.durationBars, 'la coupe ne perd aucune mesure');
});

test('ALC-508 — trim, slip, mute et clonage restent non destructifs', () => {
  const c = clip('c', 'A', 'bass', 5, 8);
  // Trim : la source suit, le clip ne bouge pas.
  const t = trimClip(c, 'start', 7);
  assert.equal(t.targetStartBar, 7, 'la borne gauche avance');
  assert.equal(t.sourceStartBar, c.sourceStartBar + 2, 'la source avance d’autant');
  assert.equal(c.durationBars, 8, 'le clip d’origine est intact');
  // Slip : la source bouge, le clip non.
  const sl = slipClip(c, 2);
  assert.equal(sl.targetStartBar, c.targetStartBar, 'le clip ne bouge pas');
  assert.equal(sl.sourceStartBar, c.sourceStartBar + 2, 'la fenêtre de source glisse');
  // Mute : le clip garde sa place.
  const m = toggleClipMute([c], 'c');
  assert.equal(m[0].muted, true, 'muet');
  assert.equal(m[0].targetStartBar, c.targetStartBar, 'toujours en place');
  // Clonage : la copie suit, l'original reste.
  const cl = cloneClip([c], 'c');
  assert.equal(cl.length, 2, 'un clip de plus');
  assert.equal(cl[0].id, 'c', 'l’original est premier');
});

test('ALC-508 — la compilation porte le montage réel, et sa limite est ÉCRITE', () => {
  const montage = [
    clip('a1', 'A', 'drums', 1, 8),
    clip('a2', 'A', 'bass', 1, 8),
    clip('b1', 'B', 'vocals', 5, 8),
    clip('b2', 'B', 'other', 1, 8, true), // muet : ne doit RIEN écrire
  ];
  const score = compileClipsToArrangementScore(montage, { masterBpm: 122.4 });
  const fenetres = clipWindowsFromScore(score);
  const actives = fenetres.filter((f) => !f.muted && !f.silentLane);
  assert.equal(actives.length, 3, 'trois fenêtres actives : le clip muet n’écrit pas');
  assert.equal(score.masterBpm, 122.4, 'le tempo maître suit l’horloge');
  assert.equal(montageBars(montage), 13, 'la portée suit la borne la plus lointaine');
  // Le JSON sérialisé porte la structure (barres + registres), pas les fondus : LIMITE CONNUE.
  const txt = serializeArrangementScore(score);
  const obj = JSON.parse(txt);
  assert.ok(Array.isArray(obj.timeline) && obj.timeline.length > 0, 'une timeline est écrite');
  assert.equal(/fadeInMs|fadeOutMs/.test(txt), false, 'les fondus ne sont PAS sérialisés (limite connue, dite aux spécifications)');
});

// ── 4. Zoom, aimant, gestes préservés ──────────────────────────────────────────────────────────

test('ALC-508 — zoom centré curseur, aimant et lame restent en place', () => {
  assert.ok(ATELIER.includes('onwheel={molette}'), 'zoom Ctrl+Molette');
  assert.ok(ATELIER.includes('fenetreApresZoom(debut, fenetre, Math.max(4, portee), barre, delta)'), 'loi de zoom');
  assert.ok(ATELIER.includes('aimanterBarre(survol.bar, aimant)'), 'lame magnétique');
  assert.ok(ATELIER.includes("e.key === 'c' || e.key === 'C'"), 'coupe rapide C');
  assert.ok(ATELIER.includes('onmouseenter={() => (survol = { deck: d, bar })}'), 'survol des cases');
});
