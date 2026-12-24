// ALC-485 — ERGONOMIE de Wave Studio : audit mesuré et premier lot de corrections.
//
// Ce contrat verrouille ce qui a été CORRIGÉ dans cette passe, et rien de plus :
//   · les deux rangées de la colonne centrale partagent une colonne d'étiquettes de largeur FIXE —
//     sans elle, le mot « CALAGE » décalait la seconde rangée et les deux lignes ne s'alignaient plus ;
//   · aucun texte sous 10 px dans les trois composants de la vue (le chrome à 9 px était illisible) ;
//   · le contenu remonte au plancher de 11 px ;
//   · un titre tronqué porte désormais son texte complet en infobulle.
//
// Les problèmes NON corrigés (hauteur perdue, largeurs de touches inégales, hiérarchie de l'en-tête)
// sont listés dans le ticket ALC-485 et dans docs/SPECIFICATIONS.md — pas cachés ici.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc485Ergo.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const CROSS = lire('src/lib/components/CrossfaderBar.svelte');
const MARQUEE = lire('src/lib/components/MarqueeText.svelte');

test('ALC-486 — les deux rangées du centre partagent la même origine, sans étiquette décalante', () => {
  // Leçon de la passe précédente : une colonne d'étiquettes de 58 px « alignait » les rangées mais
  // coûtait la place qui manquait aux touches — leurs lettres sortaient du capot. L'origine commune
  // s'obtient en n'ayant AUCUN élément décalant, pas en ajoutant une marge fixe.
  assert.equal(STUDIO.includes('w-[58px]'), false, 'aucune colonne d’étiquettes ne subsiste');
  const iC = STUDIO.indexOf('data-testid="wave-calage"');
  const iA = STUDIO.indexOf('testid="wave-align"');
  const rangée2 = STUDIO.slice(iC, iA);
  assert.equal(rangée2.includes('flex-1'), false, 'aucun ressort ne décale la seconde rangée');
  assert.equal(rangée2.includes('w-['), false, 'aucune largeur fixe ne précède la première touche');
  // Les deux rangées partagent le même rythme : même marge, même gap, même compression possible.
  const iT = STUDIO.indexOf('data-testid="wave-transport"');
  const r1 = STUDIO.slice(STUDIO.lastIndexOf('<div class="vz-chassis', iT), iC);
  const r2 = STUDIO.slice(STUDIO.lastIndexOf('<div class="mx-2 mt-1.5', iC), iA);
  for (const r of [r1, r2]) {
    assert.ok(r.includes('mx-2'), 'même marge horizontale');
    assert.ok(r.includes('gap-1.5'), 'même espacement');
    assert.ok(r.includes('min-w-0'), 'même capacité de compression');
  }
});

test('ALC-486 — le capot d’une touche CLIPPE sa légende : aucune lettre ne déborde', () => {
  // Le défaut signalé à l'écran : « LECTURA », « CHARGERS », « ÉDITER (FL STUDI0{ » — des lettres
  // peintes hors du bouton, par-dessus la touche voisine. Le socle doit s'en prémunir lui-même.
  const vz = lire('src/lib/components/VzKey.svelte');
  const bloc = vz.slice(vz.indexOf('.vz-key {'), vz.indexOf('.vz-key > *'));
  assert.ok(bloc.includes('overflow: hidden'), 'le bouton clippe son contenu');
  assert.ok(bloc.includes('min-width: 0'), 'et il peut se comprimer');
  assert.ok(vz.includes('.vz-key .vz-label'), 'la légende a sa propre règle');
  assert.ok(vz.includes('text-overflow: ellipsis'), 'elle se coupe par une ellipse, pas en plein mot');
  assert.ok(vz.includes('white-space: nowrap'), 'et ne passe jamais à la ligne');
  // Les en-têtes qui portent des touches sont bornés eux aussi.
  assert.ok(STUDIO.includes('min-w-0 overflow-hidden'), 'l’en-tête de Wave Studio est borné');
  assert.ok(COLONNE.includes('min-w-0 overflow-hidden'), 'celui de la colonne de platine aussi');
  assert.ok(STUDIO.includes('class="shrink-0">\n    <VzKey'), 'les deux touches d’action sont insécables');
});

test('ALC-485 — aucun texte sous 10 px dans la vue, contenu à 11 px', () => {
  for (const [nom, source] of [['WaveStudio', STUDIO], ['WaveDeckColumn', COLONNE], ['CrossfaderBar', CROSS]] as const) {
    const trop_petits = source.match(/text-\[[0-8]px\]/g) ?? [];
    assert.deepEqual(trop_petits, [], `${nom} : aucun texte sous 9 px`);
  }
  assert.ok(STUDIO.includes('text-[11px] tracking-widest text-[#9b8f80] whitespace-nowrap">APERÇU DU MONTAGE'), 'le titre de l’aperçu au plancher du contenu');
  assert.ok(STUDIO.includes('font-mono text-[11px] text-[#9b8f80] leading-relaxed'), 'l’état vide aussi');
  assert.ok(STUDIO.includes('font-mono text-[10px] tabular-nums text-[#c9a24a]'), 'les étapes de frise à 10 px, tabulaires');
  assert.ok(STUDIO.includes('gap-1 font-mono text-[10px] text-[#9b8f80]'), 'la légende à 10 px');
});

test('ALC-485 — un titre tronqué reste lisible : le texte complet est en infobulle', () => {
  assert.ok(MARQUEE.includes('title?: string'), 'MarqueeText accepte une infobulle');
  assert.ok(MARQUEE.includes('title={title ?? text}'), 'et retombe sur le texte quand elle n’est pas fournie');
  assert.equal((CROSS.match(/title=\{title[AB] \+/g) ?? []).length, 2, 'les deux blocs VOLUME la passent');
  // ALC-497 : l'infobulle du titre porte aussi le cas vide, et l'artiste a la sienne.
  assert.ok(COLONNE.includes("title={d.trackTitle || 'Aucune piste chargée'}"), 'la colonne de platine aussi');
  assert.ok(COLONNE.includes('title={d.artist}'), 'et l’artiste sur sa propre ligne');
});
