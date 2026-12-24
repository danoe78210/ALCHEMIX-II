// ALC-495 — L'en-tête de Wave Studio escamotait ses actions, et ses chiffres se contredisaient.
//
// Ce qui a été MESURÉ au navigateur (build servi, Chromium) sur le cas signalé 81,7 ↔ 96,2 :
//   · le libellé de ratio était plafonné à 190 px (`max-w-[190px] truncate`) : tronqué à TOUTES les
//     largeurs, et réduit à 2 px de large à 900 px d'écran — invisible ;
//   · le bandeau arrondissait le tempo au entier (`82 BPM`) alors que les platines affichent `81,7` ;
//   · trois pourcentages différents coexistaient pour la même paire : l'écart réel 17,75 %, le stretch
//     vers le rapport cible ~13 %, et la vitesse demandée sur la platine −15,07 %.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc495Bandeau.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tempoVerdict } from '$lib/utils/tempo';
import { amorceMontage } from '$lib/utils/clipEdit';
import { compileClipsToArrangementScore } from '$lib/audio/stemMix';
import { clipWindowsFromScore } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const DECK = lire('src/lib/components/WaveDeckColumn.svelte');
const ENTETE = STUDIO.slice(STUDIO.indexOf('<header'), STUDIO.indexOf('</header>'));

test('ALC-495 — le libellé de ratio prend la place disponible, il n’est plus plafonné à 190 px', () => {
  assert.equal(ENTETE.includes('max-w-[190px]'), false, 'le plafond qui l’écrasait a disparu');
  assert.ok(ENTETE.includes('min-w-[140px] flex-1'), 'il absorbe le jeu, avec un plancher de lisibilité');
  assert.ok(ENTETE.includes('truncate'), 'et se tronque proprement quand la place manque');
  assert.ok(ENTETE.includes('title={pisteChargee ? verdict.label'), 'l’infobulle porte le texte entier');
  // Un plancher : il passe à la ligne plutôt que de disparaître (mesuré à 2 px avant correction).
  const min = ENTETE.match(/min-w-\[(\d+)px\] flex-1/);
  assert.ok(min && Number(min[1]) >= 120, 'le plancher est lisible');
});

test('ALC-495 — les touches d’action ne cèdent JAMAIS la place', () => {
  // Les deux groupes d'action sont insécables, et le bandeau peut passer à la ligne.
  // ALC-512 : le groupe SAUVEGARDER s'ajoute aux deux groupes d'origine : 2 → 3.
  assert.equal((ENTETE.match(/<span class="shrink-0">/g) ?? []).length, 3, 'les trois groupes sont shrink-0');
  assert.ok(ENTETE.includes('flex-wrap'), 'le bandeau peut passer à la ligne');
  // L'ÉDITER est la première des actions : rien ne doit le pousser hors du champ.
  const iEdit = ENTETE.indexOf('testid="wave-edit-open"');
  const iRatio = ENTETE.indexOf('testid="wave-ratio"');
  assert.ok(iRatio > 0 && iEdit > iRatio, 'l’action suit le libellé — elle n’est jamais avant lui');
  // L'espace libre muet a été retiré : c'est le libellé qui absorbe le jeu, plus un ressort vide.
  assert.equal(ENTETE.includes('flex-1 min-w-[6px]'), false, 'plus de ressort muet qui volait la place');
});

test('ALC-495 — le tempo du bandeau cesse de contredire celui des platines', () => {
  // 81,7 s'affichait « 82 BPM » dans le bandeau et « 81,7 » sur la platine, à une ligne d'écart.
  assert.ok(STUDIO.includes('toFixed(1)'), 'une décimale quand il y en a une');
  assert.ok(STUDIO.includes("replace('.', ',')"), 'virgule décimale française');
  assert.equal(STUDIO.includes('const bpm = $derived(Math.round('), false, 'plus d’arrondi au entier');
  // Le bandeau affiche `{bpm} BPM` : le temps rond ne traîne pas une décimale inutile.
  assert.ok(STUDIO.includes('{pisteChargee ? `${bpm} BPM` : \'--.- BPM · --\'}'), 'le bandeau lit ce tempo');
});

test('ALC-495 — cohérence des pourcentages : chacun dit ce qu’il mesure', () => {
  // Le cas signalé : 81,7 ↔ 96,2.
  const v = tempoVerdict({ bpmA: 81.7, bpmB: 96.2 });
  assert.equal(v.playable, false, '4:3 hors tolérance');
  assert.equal(v.ratio, '4:3', 'la meilleure relation reste 4:3');
  // Trois nombres, trois grandeurs — c'est l'infobulle qui les nomme.
  assert.ok(Math.abs(v.gapPct - 17.75) < 0.01, 'écart réel +17,75 % (relatif au tempo le plus lent)');
  assert.ok(Math.abs(v.targetDeltaPct - 13.23) < 0.05, 'stretch vers la cible 108,9 BPM : ~13 %');
  assert.ok(v.label.includes('~13 %'), 'le libellé porte le stretch, pas l’écart');
  assert.ok(v.detail.includes('+17,75 %'), 'l’infobulle nomme l’écart réel');
  assert.ok(v.detail.includes('108,9 BPM'), 'et le tempo cible');
  assert.ok(v.detail.includes('+13,2 %'), 'ainsi que le pourcentage de transposition');
  // Les trois nombres ne peuvent pas être confondus : le libellé porte UN pourcentage (le stretch),
  // et l'infobulle porte les deux autres, chacun nommé.
  assert.equal((v.label.match(/%/g) ?? []).length, 1, 'un seul pourcentage dans le libellé');
  assert.ok(v.detail.includes('Δ') || v.detail.includes('écart'), 'l’infobulle nomme l’écart');
});

test('ALC-495 — PLATINE A/B : la coupe est un ellipsis assumé, jamais un rognage sec', () => {
  assert.ok(DECK.includes('min-w-0 truncate'), 'le libellé peut se comprimer proprement');
  assert.ok(DECK.includes('title="PLATINE {deck}"'), 'et l’infobulle donne le texte entier');
  // Le libellé reste insécable : il ne se coupe pas en deux lignes.
  assert.ok(/class="font-mono text-\[10px\] font-bold tracking-widest whitespace-nowrap min-w-0 truncate"/.test(DECK));
});

test('ALC-495 — amorcer puis APPLIQUER sur le duo 81,7 / 96,2 donne une partition appliquée', () => {
  // L'ouverture de l'atelier n'invente rien (ALC-494) ; l'amorçage, lui, part des platines réelles.
  const trame = amorceMontage([
    { deck: 'A', durationSeconds: 240, bpm: 81.7, label: 'Titre A' },
    { deck: 'B', durationSeconds: 180, bpm: 96.2, label: 'Titre B' },
  ]);
  assert.equal(trame.length, 8, 'quatre registres par platine');
  const score = compileClipsToArrangementScore(trame, { masterBpm: 81.7 });
  const fenetres = clipWindowsFromScore(score);
  const actives = fenetres.filter((f) => !f.muted && !f.silentLane);
  assert.equal(actives.length, 8, 'clipWindows.actives > 0 après amorçage et APPLIQUER');
  // La trame suit le tempo du BANDELAU, pas un tempo inventé.
  assert.ok(score.masterBpm !== null && score.masterBpm !== undefined, 'le tempo maître est porté');
  assert.ok(Math.abs((score.masterBpm as number) - 81.7) < 0.01, 'c’est 81,7 — pas 82');
});
