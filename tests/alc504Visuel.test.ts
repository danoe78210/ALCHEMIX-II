// ALC-504 — Exploitation visuelle : formes d'onde multipistes lisibles, phrases hiérarchisées.
//
// Deux défauts d'exploitation : (1) une normalisation PLATE des enveloppes — effet de peigne/escalier
// sur la Platine A (émeraude), écrasement vertical sur la B (bleu) ; (2) sous chaque platine, un
// « chapelet de cases identiques » sans hiérarchie ni repère lisible.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc504Visuel.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  envelopeColumns, calibrerColonnes, indiceTransitoire, CIBLES_REGISTRE,
} from '$lib/utils/waveform';
import { etatPhrase } from '$lib/utils/atelier';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const CANVAS = lire('src/lib/components/WaveCanvas.svelte');

/** Une enveloppe factice : `n` bins ramenés dans [0, 1]. */
function env(peaks: number[], rms?: number[]) {
  return {
    peaks: Float32Array.from(peaks),
    rms: Float32Array.from(rms ?? peaks.map((p) => p * 0.5)),
  } as never;
}

test('ALC-504 — plus de peigne : quand l’écran a plus de colonnes que de bins, on interpole', () => {
  // 4 bins seulement pour 24 colonnes : l'ancienne boucle répétait chaque bin (escalier).
  const w = env([0, 1, 0, 1]);
  const cols = envelopeColumns(w, 0, 1, 24);
  assert.equal(cols.length, 24, '24 colonnes demandées');
  const valeurs = cols.map((c) => Number(c.peak.toFixed(4)));
  const distinctes = new Set(valeurs).size;
  assert.ok(distinctes > 4, `la silhouette suit le signal (${distinctes} valeurs distinctes pour 4 bins)`);
  // Et elle reste bornée dans [0, 1].
  assert.ok(valeurs.every((v) => v >= 0 && v <= 1), 'bornée');
  // Sans colonnes > bins, la règle du MAXIMUM reste intacte (aucune crête perdue).
  const w2 = env([0, 0.2, 0.9, 0.1, 0, 0.3, 0.05, 0.02]);
  const cols2 = envelopeColumns(w2, 0, 1, 4);
  assert.ok(Math.abs(Math.max(...cols2.map((c) => c.peak)) - 0.9) < 1e-6, 'le maximum reste intact');
});

test('ALC-504 — la calibration est PAR REGISTRE, avec un gain plafonné', () => {
  assert.ok(CIBLES_REGISTRE.vocals > 0 && CIBLES_REGISTRE.drums > 0, 'des cibles par registre');
  assert.ok(CIBLES_REGISTRE.drums > CIBLES_REGISTRE.other, 'la batterie porte plus haut que le reste');
  // Un registre faible (0,15 de crête) est ramené vers sa cible.
  const faible = Array.from({ length: 32 }, () => ({ peak: 0.15, rms: 0.06 }));
  const cal = calibrerColonnes(faible, 0.9);
  assert.ok(Math.abs(cal[0].peak - 0.9) < 1e-9, 'ramené à la cible');
  // Un registre quasi muet (0,01) ne doit PAS être amplifié sans limite : gain plafonné à 6.
  const quasi = Array.from({ length: 8 }, () => ({ peak: 0.01, rms: 0.005 }));
  assert.ok(Math.abs(calibrerColonnes(quasi, 0.9)[0].peak - 0.06) < 1e-9, 'gain plafonné à 6×');
  // Le silence réel reste du silence : on n'invente pas de signal.
  const vide = Array.from({ length: 8 }, () => ({ peak: 0, rms: 0 }));
  assert.equal(calibrerColonnes(vide, 0.9)[0].peak, 0, 'silence réel inchangé');
  // Un registre déjà fort n'est pas écrasé : le gain ne descend jamais sous 1.
  const fort = Array.from({ length: 8 }, () => ({ peak: 1, rms: 0.4 }));
  assert.equal(calibrerColonnes(fort, 0.9)[0].peak, 1, 'aucune atténuation forcée');
});

test('ALC-504 — contraste transitoire : l’attaque se distingue du fond harmonique', () => {
  assert.equal(indiceTransitoire({ peak: 0, rms: 0 }), 0, 'silence → 0');
  assert.ok(indiceTransitoire({ peak: 0.9, rms: 0.1 }) > 0.45, 'crête très au-dessus du corps → transitoire');
  assert.ok(indiceTransitoire({ peak: 0.5, rms: 0.48 }) < 0.45, 'masse homogène → pas un transitoire');
  // Le canvas opacifie les pics au-delà du seuil.
  // ALC-515 : la crête ordinaire passe de 0,72 à 0,85 ; le seuil de transitoire (0,45) ne bouge pas.
  assert.ok(CANVAS.includes('indiceTransitoire(colonnes[x]) > 0.45 ? 1 : 0.85'), 'le tracé suit l’indice');
  assert.ok(CANVAS.includes('calibrerColonnes(brutes, cible)'), 'la calibration est appliquée au tracé');
  assert.ok(ATELIER.includes('cible={CIBLES_REGISTRE[r.key]}'), 'l’atelier passe la cible du registre');
});

test('ALC-504 — etatPhrase : actif, muet, vide, et le signe d’une coupe', () => {
  const clip = (deck: 'A' | 'B', start: number, dur: number, muted = false) =>
    ({ deck, targetStartBar: start, durationBars: dur, muted });
  const clips = [clip('A', 1, 4), clip('A', 5, 8, true), clip('B', 1, 2)];
  // M1–M4 sur A : couvert, non muet → actif.
  assert.equal(etatPhrase(clips, 'A', [1, 2, 3, 4]).etat, 'actif');
  // M5–M8 sur A : couvert, muet → muet.
  assert.equal(etatPhrase(clips, 'A', [5, 6, 7, 8]).etat, 'muet');
  // M5–M12 ; le clip muet court jusqu'à M12 inclus (5..13 exclusif) → toujours 'muet'.
  assert.equal(etatPhrase(clips, 'A', [9, 10, 11, 12]).etat, 'muet');
  // M13–M16 sur A : plus personne → vide.
  assert.equal(etatPhrase(clips, 'A', [13, 14, 15, 16]).etat, 'vide');
  // Une borne de clip à l'intérieur de la phrase → coupe signalée.
  assert.equal(etatPhrase(clips, 'B', [1, 2, 3, 4]).coupe, true, 'le clip B finit en M2, dans la phrase');
  assert.equal(etatPhrase(clips, 'A', [1, 2, 3, 4]).coupe, false, 'le clip A couvre exactement la phrase');
  // Phrase vide de sens : rien.
  assert.deepEqual(etatPhrase(clips, 'A', []), { etat: 'vide', coupe: false });
});

test('ALC-504 — l’atelier affiche l’état de la phrase et garde sa hauteur', () => {
  assert.ok(ATELIER.includes('data-testid={`workshop-phrase-state-${d}-${ph.start}`}'), 'la barre d’état par phrase');
  assert.ok(ATELIER.includes('data-etat={st.etat}'), 'son état est lisible dans le DOM');
  assert.ok(ATELIER.includes('data-testid={`workshop-phrase-cut-${d}-${ph.start}`}'), 'l’encoche de coupe existe');
  // Infobulle concise, tabular-nums / nowrap par construction de la règle.
  assert.ok(ATELIER.includes('title={`M${ph.start}–M${ph.bars[ph.bars.length - 1]} · ${st.etat}'), 'infobulle avec les bornes');
  // ALC-517 : le filet d'état de phrase passe à 2 px — il doublonnait avec le rail de 14 px.
  assert.ok(ATELIER.includes('h-[2px] rounded-full'), 'le filet d’état reste sobre : 2 px');
  // La barre d'outils dit ce que le curseur désigne.
  assert.ok(ATELIER.includes('SURVOL M${survol.bar}'), 'la ligne d’outils nomme le survol');
  assert.ok(ATELIER.includes("selection ? ' · SÉLECTION'"), 'et la sélection');
});
