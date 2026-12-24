// ALC-491 — Étape 2, volet rendu : lois d'enveloppe et câblage du canvas dans l'atelier.
//
// Le canvas ne calcule rien : il peint. Le découpage d'une enveloppe en colonnes est une RÈGLE, et
// c'est elle qui est vérifiée ici — sans canvas, sans audio, sans navigateur.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc491Waveform.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { columnHeight, envelopeColumns, pixelRatio } from '$lib/utils/waveform';
import { wavesFromWavBytes, type StemWaves } from '$lib/audio/stemEnvelope';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const CANVAS = lire('src/lib/components/WaveCanvas.svelte');
const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

/** Une enveloppe synthétique : 8 bins, une crête isolée au milieu. */
const enveloppe = (): StemWaves => ({
  peaks: Float32Array.from([0.1, 0.2, 0.3, 1.0, 0.3, 0.2, 0.1, 0.05]),
  rms: Float32Array.from([0.05, 0.1, 0.15, 0.5, 0.15, 0.1, 0.05, 0.02]),
});

test('ALC-491 — découpage d’enveloppe : la crête ne disparaît jamais, le RMS s’average en énergie', () => {
  const w = enveloppe();
  // 8 bins → 4 colonnes : chacune couvre 2 bins.
  const c = envelopeColumns(w, 0, 1, 4);
  assert.equal(c.length, 4);
  // Float32 : on compare à 1e-6 près, jamais à l'identique.
  assert.ok(Math.abs(c[0].peak - 0.2) < 1e-6, 'la colonne prend le MAXIMUM de ses bins');
  assert.ok(Math.abs(c[1].peak - 1) < 1e-6, 'la crête isolée est conservée');
  assert.ok(Math.abs(c[1].rms - Math.sqrt((0.15 * 0.15 + 0.5 * 0.5) / 2)) < 1e-6, 'le RMS est moyenné en énergie');
  // Réduire à 2 colonnes ne doit pas faire disparaître la crête non plus.
  const large = envelopeColumns(w, 0, 1, 2);
  assert.ok(Math.abs(Math.max(...large.map((x) => x.peak)) - 1) < 1e-6, 'aucune crête perdue à la réduction');
});

test('ALC-491 — fenêtre vide, inversée ou absente : des zéros, jamais un signal inventé', () => {
  const w = enveloppe();
  assert.deepEqual(envelopeColumns(null, 0, 1, 3), [{ peak: 0, rms: 0 }, { peak: 0, rms: 0 }, { peak: 0, rms: 0 }]);
  assert.deepEqual(envelopeColumns(undefined, 0, 1, 2), [{ peak: 0, rms: 0 }, { peak: 0, rms: 0 }]);
  assert.equal(envelopeColumns(w, 0.8, 0.2, 3).every((c) => c.peak === 0), true, 'fenêtre inversée → zéros');
  assert.equal(envelopeColumns(w, 0.5, 0.5, 3).every((c) => c.peak === 0), true, 'fenêtre nulle → zéros');
  assert.equal(envelopeColumns({ peaks: new Float32Array(0), rms: new Float32Array(0) }, 0, 1, 3).length, 3, 'enveloppe vide → colonnes à zéro');
  // Une fenêtre partielle ne lit QUE sa portion.
  const moitie = envelopeColumns(w, 0.5, 1, 1);
  assert.ok(Math.abs(moitie[0].peak - 0.3) < 1e-6, 'la seconde moitié culmine à 0,3');
});

test('ALC-491 — hauteurs et netteté bornées', () => {
  assert.equal(columnHeight(0.5, 40), 20);
  assert.equal(columnHeight(2, 40), 40, 'jamais au-delà du cadre');
  assert.equal(columnHeight(-1, 40), 0, 'jamais sous zéro');
  assert.equal(columnHeight(Number.NaN, 40), 0, 'une valeur non finie ne dessine rien');
  assert.equal(pixelRatio(1), 1);
  assert.equal(pixelRatio(2.5), 2.5);
  assert.equal(pixelRatio(4), 3, 'borné à 3, comme le contrat de rendu du projet');
  assert.equal(pixelRatio(Number.NaN), 1, 'repli sûr');
});

test('ALC-491 — l’enveloppe vient du cache partagé, jamais d’une lecture locale', () => {
  assert.ok(CANVAS.includes("import { loadStemWaves, type StemWaves } from '$lib/audio/stemEnvelope'"), 'le canvas passe par loadStemWaves');
  assert.equal(/readAudioFileRaw|readAudioFileBytes|fetch\(/.test(CANVAS), false, 'aucune lecture disque directe dans le composant');
  assert.ok(CANVAS.includes('pixelRatio('), 'la netteté passe par la loi bornée');
  assert.ok(CANVAS.includes('envelopeColumns('), 'et le découpage aussi');
  // Double couche : RMS translucide puis pics crête.
  // ALC-515 : le corps passe de 0,34 à 0,42 — sur une piste de 20 px l'amplitude utile tombait à
  // quelques pixels. Le contraste demandé par la refonte de l'atelier se joue ici.
  assert.ok(CANVAS.includes('globalAlpha = 0.42'), 'corps RMS translucide, densifié');
  // ALC-504 : l'opacité des pics dépend du TRANSITOIRE (1 pour une attaque, 0.72 sinon) — le
  // contraste crête/corps est ce qui rend les entrées de phrase lisibles.
  assert.ok(CANVAS.includes('globalAlpha = indiceTransitoire(colonnes[x]) > 0.45 ? 1 : 0.85'), 'pics crête au contraste transitoire (0,85 depuis ALC-515)');
  assert.ok(CANVAS.includes('ctx.fillRect(x, milieu - h, 1, 1)'), 'pics en traits de 1 px');
  // Repli explicite.
  assert.ok(CANVAS.includes('eflat'), 'la classe de repli existe');
  assert.ok(CANVAS.includes('Enveloppe indisponible'), 'et le repli DIT pourquoi');
  assert.ok(CANVAS.includes("data-etat={etat}"), 'l’état est exposé pour les tests et le style');
  // Aucune animation : rien à couper sous prefers-reduced-motion, et aucune ombre animée.
  assert.equal(/requestAnimationFrame|setInterval|transition/.test(CANVAS), false, 'tracé statique');
});

test('ALC-491 — l’atelier câble le canvas, le slip au pointeur et les fondus', () => {
  assert.ok(ATELIER.includes("import WaveCanvas from './WaveCanvas.svelte'"), 'le canvas est importé');
  assert.ok(ATELIER.includes('<WaveCanvas'), 'et monté dans les bandes');
  // ALC-492 : le canvas est désormais alimenté PAR REGISTRE, depuis `DeckState.stems` (déjà exposé).
  assert.ok(ATELIER.includes('function cheminStem('), 'les chemins de stems sont lus par une fonction');
  assert.ok(ATELIER.includes('d.stems ? (d.stems[registre] ?? null) : null'), 'sur le champ `stems` du store');
  assert.ok(ATELIER.includes('testid={`workshop-wave-${d}-${r.key}`}'), 'une bande par registre');
  assert.ok(ATELIER.includes('from={Math.max(0, (debut - 1) / Math.max(1, portee))}'), 'la fenêtre du canvas suit celle des cases');
  // Slip au pointeur : Alt + clic sur une case.
  assert.ok(ATELIER.includes('e.altKey ? glisserSource(bar) : clicBande(d, bar)'), 'Alt + clic = slip');
  assert.ok(ATELIER.includes('slipClip(sel, delta)'), 'et il appelle la loi');
  // Fondus : deux poignées, pas de 10 ms.
  assert.ok(ATELIER.includes('testid={`workshop-fade-in-${d}`}'), 'poignée de fondu d’entrée');
  assert.ok(ATELIER.includes('testid={`workshop-fade-out-${d}`}'), 'poignée de fondu de sortie');
  assert.ok(ATELIER.includes("fonder('in', 10)") && ATELIER.includes("fonder('out', 10)"), 'pas de 10 ms');
  assert.ok(ATELIER.includes('setClipFade(sel, edge, actuel + pas)'), 'et la loi borne');
  // La pile reste câblée.
  for (const touche of ["e.key === 'z'", "e.shiftKey", "e.key === 'y'", "e.key === 'd'"]) {
    assert.ok(ATELIER.includes(touche), `raccourci conservé : ${touche}`);
  }
  assert.ok(ATELIER.includes('historique.push(next)') || ATELIER.includes('historique.push('), 'tout geste empile');
  // Ergonomie : cases plus lisibles, bouton TOUT, clip muet hachuré.
  // ALC-499 étape 2 : les cases ne sont plus des pastilles isolées — elles vivent dans une PHRASE de
  // 4 mesures, à 18 px de large minimum (la phrase porte le plancher, la case se partage l'espace).
  assert.ok(ATELIER.includes('h-[26px] flex-1 min-w-0'), 'densité des cases revue');
  assert.ok(ATELIER.includes('min-width:{ph.bars.length * 18}px'), '18 px de plancher par mesure');
  assert.ok(ATELIER.includes('testid="workshop-zoom-all"'), 'retour à la vue complète');
  // ALC-516 : les hachures superposées à l'aplat se lisaient comme du bruit à 18 px de large. Le muet
  // se dit désormais par la GÉOMÉTRIE — segment de 40 % de hauteur, atténué à 45 %, jamais effacé.
  assert.ok(ATELIER.includes("return clip?.muted ? '40%' : '100%';"), 'clip muet à hauteur réduite, pas effacé');
  assert.ok(ATELIER.includes('return clip?.muted ? 0.45 : 1;'), 'et atténué, jamais invisible');
  assert.ok(ATELIER.includes('tabular-nums') && ATELIER.includes('whitespace-nowrap'), 'invariants de la charte');
  assert.equal(ATELIER.includes('data-skeuo="off"'), false, 'aucune échappatoire');
  assert.equal(/transition:[^;]*box-shadow/.test(ATELIER), false, 'aucune ombre animée');
});

test('ALC-491 — une vraie enveloppe WAV alimente la loi (bout en bout)', () => {
  // Un WAV PCM 16 bits mono de 64 échantillons : 32 à zéro, puis une rampe.
  const frames = 64;
  const buf = new ArrayBuffer(44 + frames * 2);
  const dv = new DataView(buf);
  const ecrire = (o: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ecrire(0, 'RIFF'); dv.setUint32(4, 36 + frames * 2, true); ecrire(8, 'WAVE');
  ecrire(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 44100, true); dv.setUint32(28, 88200, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  ecrire(36, 'data'); dv.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) dv.setInt16(44 + i * 2, i < 32 ? 0 : Math.round(((i - 32) / 31) * 32767), true);

  const waves = wavesFromWavBytes(buf, 16);
  assert.ok(waves, 'le WAV est lu');
  const colonnes = envelopeColumns(waves, 0, 1, 4);
  assert.equal(colonnes.length, 4);
  assert.ok(colonnes[0].peak <= colonnes[3].peak, 'la rampe monte : la fin culmine plus que le début');
  assert.ok(Math.abs(colonnes[3].peak - 1) < 1e-6, 'et la dernière colonne atteint la crête normalisée');
  assert.ok(colonnes[3].rms > colonnes[0].rms, 'le RMS suit la même pente');
});
