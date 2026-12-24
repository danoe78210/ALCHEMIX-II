// ALC-481 — GARDE-FOU SKEUOMORPHIQUE.
//
// Règle absolue (voir .stitch/DESIGN.md, .clinerules/03-ui-ux-et-depot.md, .agents/skills/unslop/SKILL.md,
// .agents/skills/stitch-to-svelte/SKILL.md) : tout objet de contrôle interactif porte un relief, une
// matière et un état visibles — socle `VzKey`, rails encastrés, capots rainurés, LED d'état.
//
// Ce test est un CLIQUET : il compte les contrôles plats par composant et refuse toute AUGMENTATION.
// Le compte ne peut que descendre — chaque migration le baisse, aucune régression ne le remonte.
//
// Mesure du 22 déc. 2026 (avant migration) : 125 boutons plats et 11 sliders natifs sur 11 composants.
// Après migration de Wave Studio : 0 plat dans les deux composants de la vue de lecture.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc481Skeuo.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

/** Marqueurs d'un contrôle skeuomorphique, dans la balise elle-même. */
const MARQUEURS = ['venezia', 'vz-', 'ek ', 'ek"', 'ekey', 'VzKey', 'eclip', 'erail', 'epot', 'epad', 'brass', 'oxblood', 'vz-led', 'vz-chip', 'vz-pad'];

/** Extrait les balises `<button …>` sans se laisser couper par le `>` de `=>`. */
export function balisesBouton(source: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (true) {
    i = source.indexOf('<button', i);
    if (i < 0) break;
    let j = i + 7;
    while (j < source.length && !(source[j] === '>' && source[j - 1] !== '=')) j += 1;
    out.push(source.slice(i, j + 1));
    i = j + 1;
  }
  return out;
}

/** Compte les `<button>` sans marqueur skeuomorphique, et les sliders natifs. */
export function auditSkeuo(source: string): { boutons: number; plats: number; range: number } {
  const tags = balisesBouton(source);
  return {
    boutons: tags.length,
    plats: tags.filter((t) => !MARQUEURS.some((m) => t.includes(m))).length,
    range: (source.match(/type="range"/g) ?? []).length,
  };
}

/** CLIQUET — plafond mesuré le 22 déc. 2026. Il ne peut que baisser. */
const PLAFOND: Record<string, { plats: number; range: number }> = {
  MixerCenter: { plats: 10, range: 0 },
  StemsMixerView: { plats: 19, range: 0 },
  FxRackView: { plats: 0, range: 0 }, // ALC-483 : migré, le cliquet est descendu de 28 à 0
  LibraryView: { plats: 35, range: 1 },
  DeckA: { plats: 7, range: 0 },
  DeckB: { plats: 7, range: 0 },
  BarrelOrganView: { plats: 2, range: 0 },
  LiveMixView: { plats: 1, range: 0 },
  MashupGuideView: { plats: 3, range: 0 },
};

test('ALC-481 — la vue de lecture est 100 % skeuomorphique : zéro contrôle plat', () => {
  for (const nom of ['WaveStudio', 'WaveDeckColumn']) {
    const a = auditSkeuo(lire(`src/lib/components/${nom}.svelte`));
    assert.equal(a.boutons, 0, `${nom} : plus aucun <button> nu`);
    assert.equal(a.plats, 0, `${nom} : tout contrôle passe par le socle`);
    assert.equal(a.range, 0, `${nom} : aucun slider natif`);
  }
  assert.ok(lire('src/lib/components/WaveStudio.svelte').includes("import VzKey from './VzKey.svelte'"), 'le socle est importé');
  assert.ok(lire('src/lib/components/WaveDeckColumn.svelte').includes("import VzKey from './VzKey.svelte'"), 'et dans la colonne de platine');
});

test('ALC-481 — cliquet : aucun composant actif n’augmente son nombre de contrôles plats', () => {
  const ecarts: string[] = [];
  for (const [nom, plafond] of Object.entries(PLAFOND)) {
    const a = auditSkeuo(lire(`src/lib/components/${nom}.svelte`));
    if (a.plats > plafond.plats) ecarts.push(`${nom} : ${a.plats} plats > plafond ${plafond.plats}`);
    if (a.range > plafond.range) ecarts.push(`${nom} : ${a.range} sliders natifs > plafond ${plafond.range}`);
  }
  assert.deepEqual(ecarts, [], 'aucune régression skeuomorphique tolérée');
});

test('ALC-481 — la règle est écrite dans les quatre documents de référence', () => {
  for (const rel of [
    '.stitch/DESIGN.md',
    '.clinerules/03-ui-ux-et-depot.md',
    '.agents/skills/unslop/SKILL.md',
    '.agents/skills/stitch-to-svelte/SKILL.md',
  ]) {
    const s = lire(rel);
    assert.ok(s.includes('Skeuomorphisme obligatoire'), `${rel} : la règle est présente`);
    assert.ok(s.includes('VzKey'), `${rel} : le socle est nommé`);
    assert.ok(s.includes('box-shadow') && s.includes('60 fps'), `${rel} : l’interdiction d’animer une ombre est écrite`);
    assert.ok(s.includes('prefers-reduced-motion'), `${rel} : l’accessibilité au mouvement est rappelée`);
  }
});

test('ALC-481 — le socle porte bien les états exigés (relief, capot, LED, raison)', () => {
  const vz = lire('src/lib/components/VzKey.svelte');
  for (const etat of ['tier', 'cap', 'capShape', 'pressed', 'disabled', 'ledColor', 'reason']) {
    assert.ok(vz.includes(etat), `VzKey expose « ${etat} »`);
  }
  assert.ok(vz.includes('data-tier'), 'et le tier est exposé au CSS');
});
