// ALC-460 — ERGONOMIE DE LA PLAYLIST (2e passe) : ce que l'utilisateur ne pouvait pas faire.
//   · une forme d'onde dessinée à la résolution du FICHIER (8192 tranches) et non plus à 192 points ;
//   · un clip de la longueur de la séquence qui PEUT bouger (l'axe s'allonge au lieu de buter) ;
//   · la fenêtre de travail ouverte sur 32 mesures au lieu de GLOBAL ;
//   · « caler sur la voix » en un clic (début de phrase le plus proche de l'autre platine) ;
//   · un pied de page qui ne récite plus la liste entière des raccourcis.
// Lancement : node --import ./tests/loader.mjs --test tests/alc460PlaylistErgo.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { envelopeSlice, nearestStart } from '$lib/utils/editorPlaylist';
import { STEM_ENVELOPE_BINS } from '$lib/audio/stemEnvelope';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8'
).replace(/\r\n/g, '\n');

// ── 1. FENÊTRE D'ENVELOPPE ───────────────────────────────────────────────────────────────────────
test('ALC-460 — la fenêtre d’enveloppe couvre exactement la source du clip, sans sortir des bornes', () => {
  // 8192 tranches pour 132 mesures : 1 tranche ≈ 0,26 mesure.
  const w = envelopeSlice(8192, 33, 4, 132);
  assert.equal(w.from, Math.floor((32 / 132) * 8192), 'début = (sourceStartBar − 1) / longueur');
  assert.equal(w.to, Math.ceil((36 / 132) * 8192), 'fin = (début + durée) / longueur');
  assert.ok(w.to > w.from, 'une fenêtre non vide suffit à tracer');

  const entier = envelopeSlice(512, 1, 132, 132);
  assert.deepEqual(entier, { from: 0, to: 512 }, 'un clip qui couvre toute la source prend toute l’enveloppe');
  assert.deepEqual(envelopeSlice(0, 1, 4, 132), { from: 0, to: 0 }, 'enveloppe absente : fenêtre vide, aucun signal inventé');
  assert.deepEqual(envelopeSlice(1024, 1, 4, 0), { from: 0, to: 1024 }, 'durée de source inconnue : fenêtre entière');
  const bord = envelopeSlice(1024, 131, 8, 132);
  assert.ok(bord.to <= 1024 && bord.from >= 0, 'jamais d’index hors bornes');
  assert.ok(STEM_ENVELOPE_BINS >= 4096, 'la finesse de fichier est enfin suffisante pour un morceau entier');
});

// ── 2. CALAGE SUR LA VOIX VOISINE ───────────────────────────────────────────────────────────────
test('ALC-460 — « caler sur la voix » prend le début de phrase le PLUS PROCHE', () => {
  const refs = [
    { targetStartBar: 1, label: 'V1' },
    { targetStartBar: 9, label: 'V2' },
    { targetStartBar: 33, label: 'V3' },
  ];
  assert.equal(nearestStart(refs, 8.4)?.label, 'V2', 'le plus proche gagne, pas le premier');
  assert.equal(nearestStart(refs, 100)?.label, 'V3', 'hors de toute phrase, le dernier reste la référence');
  assert.equal(nearestStart([], 5), null, 'aucune référence : null, jamais une position inventée');
  assert.equal(nearestStart(refs, 0)?.label, 'V1', 'vers le début de la séquence');
});

// ── 3. LE CLIP PEUT BOUGER ──────────────────────────────────────────────────────────────────────
test('ALC-460 — un clip de la longueur de la séquence n’est plus bloqué : l’axe s’allonge', () => {
  // Avant : maxBar = totalBars − durée + 1 = 1 pour un clip de 132 mesures ⇒ aucun déplacement possible.
  assert.match(MODAL, /const wantedEnd = Math\.max\(1, Math\.ceil\(bar\)\) \+ clip\.durationBars - 1;/, 'la fin demandée est calculée');
  assert.match(MODAL, /const axisBars = Math\.max\(totalBars, Math\.min\(SAMPLE_CLIP_LIMITS\.maxBar, Math\.ceil\(wantedEnd\)\)\);/, 'l’axe s’étend jusqu’à la fin demandée, borné au maximum du modèle');
  assert.match(MODAL, /if \(axisBars > totalBars\) sequenceBars = axisBars;/, 'et la séquence grandit AVEC le geste');
  assert.match(MODAL, /const maxBar = Math\.max\(1, axisBars - clip\.durationBars \+ 1\);/, 'la borne suit l’axe étendu');
  assert.ok(
    MODAL.includes('ALC-460 : LA SÉQUENCE S\'ALLONGE au lieu de buter'),
    'la raison du changement est écrite dans le code'
  );
});

// ── 4. FENÊTRE DE TRAVAIL ──────────────────────────────────────────────────────────────────────
test('ALC-460 — l’éditeur n’ouvre plus sur GLOBAL quand le morceau est long', () => {
  assert.match(MODAL, /function autoZoomOnce\(\): void \{[\s\S]{0,400}?if \(!clips\.length \|\| totalBars <= 40\) return;[\s\S]{0,200}?zoom = 32;/, 'fenêtre de 32 mesures sur un morceau long');
  assert.match(MODAL, /autoZoomed = false;/, 'le réglage se refait à chaque ouverture');
  assert.match(MODAL, /autoZoomOnce\(\);/, 'et il est bien appelé au semis');
});

// ── 5. CALAGE EN UN CLIC ───────────────────────────────────────────────────────────────────────
test('ALC-460 — le calage sur la voix est atteignable à la souris ET au menu du clip', () => {
  assert.match(MODAL, /function alignOnVoice\(deckCible\?: SampleClipDeck\): void \{/, 'la commande existe');
  assert.match(MODAL, /const refDeck: SampleClipDeck = deckCible \?\? \(clip\.deck === 'A' \? 'B' : 'A'\);/, 'la référence est l’AUTRE platine par défaut');
  assert.match(MODAL, /const refs = clips\.filter\(\(c\) => c\.deck === refDeck && c\.stem === 'vocals'\)/, 'la référence est la VOIX de l’autre platine');
  // ALC-468 : la cible ne vient plus d'un bord de clip mais du PLAN de calage audible.
  assert.match(MODAL, /const plan = planVoiceAlign\(\{/, 'la cible est calculée par la loi du calage audible');
  assert.ok(MODAL.includes('placeClip(clip.id, lane, bestPlan.targetStartBar,'), 'le placement passe par placeClip, donc l’historique');
  assert.match(MODAL, /data-testid="sample-align-on-voice"/, 'bouton dans le tiroir PRÉCISION');
  assert.match(MODAL, /data-testid="sample-clipmenu-align"/, 'entrée dans le menu du clic droit');
  assert.ok(
    /Aucune phrase de la VOIX \$\{refDeck\} : découpez-la d’abord/.test(MODAL),
    'et il dit quoi faire quand la référence n’existe pas encore'
  );
});

// ── 6. SIMPLIFICATION DU PIED ─────────────────────────────────────────────────────────────────
test('ALC-460 — le pied dit les gestes essentiels, la liste complète passe en infobulle', () => {
  const at = MODAL.indexOf('data-testid="sample-keys"');
  const pied = MODAL.slice(at, at + 1200);
  assert.ok(pied.length > 0, 'le pied existe');
  assert.ok(pied.includes('title="Tous les gestes'), 'la liste complète reste accessible');
  assert.ok(pied.includes('Échap fermer') && pied.includes('Ctrl+Z annuler'), 'les deux repères essentiels restent visibles');
  assert.ok(!pied.slice(pied.indexOf('>') + 1, pied.indexOf('</span>')).includes('Maj+← → = 4 pas'), 'le mur de texte a quitté la ligne visible');
});