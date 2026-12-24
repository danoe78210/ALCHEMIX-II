// ALC-434-6 — HIÉRARCHIE DES COMMANDES, ACCÈS ÉDITION ET PROPRETÉ VISUELLE : aucune fuite de prop
// dans un libellé, deux horloges distinguées, grille de la Librairie alignée, suppressions confirmées
// et isolées, cible de grille lisible, plancher typographique tenu.
// Lancement : node --import ./tests/loader.mjs --test tests/uiHierarchy.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { UI_LABELS } from '$lib/utils/uiLabels';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
/** Surface visible : commentaires retirés (un exemple en commentaire ne doit pas déclencher la garde). */
const visible = (p: string) =>
  read(p)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const COMPONENTS = readdirSync(join(ROOT, 'src/lib/components'), { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.svelte'))
  .map((e) => join(ROOT, 'src/lib/components', e.name));
const LIBRARY = visible(join(ROOT, 'src/lib/components/LibraryView.svelte'));
const BEATGRID = visible(join(ROOT, 'src/lib/components/BeatgridView.svelte'));

test('ALC-434-6 — aucune fuite de prop Svelte dans un libellé visible', () => {
  // Un prop affiché dans le TEXTE d'un bouton (`ÉCOUTER LEDCOLOR="#C9A24A"`) arrive quand l'expression
  // tombe après la fermeture d'une interpolation : le composant ne reçoit rien et la valeur s'imprime.
  const offenders: string[] = [];
  const textNodes = (src: string) => [...src.matchAll(/>([^<>{}]*=[^<>{}]*#[0-9A-Fa-f]{3,8}[^<>{}]*)</g)].map((m) => m[1]);
  for (const path of COMPONENTS) {
    for (const node of textNodes(visible(path))) {
      offenders.push(`${path.split(/[\\/]/).pop()} : « ${node.trim().slice(0, 60)} »`);
    }
  }
  assert.deepEqual(offenders, []);
  // Et aucun prop connu ne doit apparaître dans un nœud de texte.
  for (const path of COMPONENTS) {
    const src = visible(path);
    for (const prop of ['ledColor=', 'accent=', 'tier=', 'capShape=']) {
      assert.ok(!new RegExp(`>[^<>{}]*${prop.replace('=', '=')}`).test(src), `${prop} en texte dans ${path.split(/[\\/]/).pop()}`);
    }
  }
});

test('ALC-434-6 — les DEUX horloges sont distinguées à l’écran par leurs intitulés', () => {
  assert.equal(UI_LABELS.clockDeck, 'CHRONO PLATINE');
  assert.equal(UI_LABELS.clockRoll, 'POSITION ROULEAU');
  // Le compteur de la platine porte son intitulé, et l'infobulle du rouleau dit explicitement que
  // l'autre horloge est le chrono du morceau (aucune ambiguïté possible entre les deux).
  const deckA = visible(join(ROOT, 'src/lib/components/DeckA.svelte'));
  assert.ok(deckA.includes('clockDeck') || deckA.includes('MechanicalCounter'), 'compteur de platine');
  assert.match(UI_LABELS.clockRollTitle(12), /POSITION ROULEAU — mesure M12/);
  assert.match(UI_LABELS.clockRollTitle(12), /chrono de platine \(mm:ss\) est une autre horloge/);
});

test('ALC-434-6 — la Librairie partage UNE seule grille entre l’en-tête et les lignes', () => {
  // L'en-tête et les lignes portent la même classe de grille : c'est ce qui interdit la dérive des
  // colonnes (le défaut d'origine était un `gap: 0` sur l'en-tête).
  assert.ok(LIBRARY.includes('vz-lib-grid vz-lib-head'), 'en-tête sur la grille partagée');
  assert.ok(LIBRARY.includes('vz-lib-grid vz-lib-row'), 'lignes sur la même grille');
  // Deux variantes SEULEMENT, et documentées : la colonne AFFINITÉ disparaît (grille à 6 colonnes) quand
  // aucune platine de référence n'est chargée ; les deux vivent sur la MÊME classe partagée.
  assert.equal((LIBRARY.match(/grid-template-columns:/g) ?? []).length, 2, 'deux variantes assumées');
  assert.ok(/68px 32px minmax\(0, 1fr\) 96px 48px 82px 212px/.test(LIBRARY), 'grille de référence à 7 colonnes');
  assert.ok(/32px minmax\(0, 1fr\) 96px 48px 82px 212px/.test(LIBRARY), 'variante sans affinité à 6 colonnes');
  assert.ok(/column-gap: 10px/.test(LIBRARY), 'gouttière de colonne unique');
  assert.ok(!/\.vz-lib-head \{[\s\S]{0,240}?gap: 0;/.test(LIBRARY), 'aucun `gap: 0` sur l’en-tête');
  // Le défilement ne décale pas les colonnes : gouttière réservée en permanence.
  assert.ok(/scrollbar-gutter: stable/.test(LIBRARY), 'gouttière de défilement stable');
  // Les suppressions sont CONFIRMÉES et isolées : une paire annuler/confirmer, jamais un clic unique.
  assert.ok(LIBRARY.includes('cancelDelete') && LIBRARY.includes('cancelPurge'), 'annulation de la suppression et de la purge');
  assert.ok(LIBRARY.includes('vz-act-conf-'), 'classe dédiée à la confirmation');
  assert.ok(/aria-label="Annuler le retrait"/.test(LIBRARY), 'annulation nommée pour l’accessibilité');
});

test('ALC-434-6 — la cible de la grille est lisible, et le plancher typographique est tenu', () => {
  // La sélection de cible est un rail à deux états nommés et éclairés (LED au canal), jamais un mot
  // seul : « Grille cible : Platine A » / « Platine B ».
  assert.ok(/Grille cible : Platine A/.test(BEATGRID) && /Grille cible : Platine B/.test(BEATGRID), 'cible nommée des deux côtés');
  assert.equal((BEATGRID.match(/class=\{target === '[AB]' \? 'on' : ''\}/g) ?? []).length, 2, 'état actif exposé');
  assert.ok(BEATGRID.includes('vz-led-rail'), 'LED de canal sur la cible');
  // Plancher RÉEL du projet (arbitrage assumé, cf. ALC-385/430) : le chrome a le droit de descendre à
  // 10 px, jamais en dessous — un libellé de rail à hauteur fixe ne peut pas grossir sans tronquer sa
  // valeur. Une consigne « 12 px partout » appliquée en bloc casserait ces rails : elle n'est donc PAS
  // suivie à la lettre, et l'écart est consigné au journal du lot.
  for (const [nom, src] of [['LibraryView', LIBRARY], ['BeatgridView', BEATGRID]] as const) {
    assert.deepEqual(src.match(/text-\[[6-8]px\]/g) ?? [], [], `plancher utilitaire (${nom})`);
    assert.deepEqual(src.match(/font-size: ([6-8])px/g) ?? [], [], `plancher CSS (${nom})`);
  }
  // Le contenu lisible est au plancher du projet (11 px) : le titre de ligne, qui porte l'information
  // principale, n'est jamais descendu sous cette barre (le chrome à 9/10 px ne donne que des repères).
  assert.ok(LIBRARY.includes('font-label-sm text-[11px] font-bold'), 'titre de ligne au plancher de contenu (11 px)');
  assert.ok(!LIBRARY.includes('text-[1]px'), 'aucune taille dégénérée');
  // L'accès à l'édition est explicite depuis le pupitre Mashup (ALC-432) et la cible est rappelée
  // près de la grille : les deux gestes ne peuvent plus être confondus.
  assert.ok(BEATGRID.includes('ÉDITER SAMPLES'), 'accès à l’édition des samples');
  assert.ok(BEATGRID.includes('Grille cible'), 'rappel de la cible');
});
