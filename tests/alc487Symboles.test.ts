// ALC-487 — Boutons en SYMBOLE SEUL, la signification dans une pop-up.
//
// Demande : « Supprime les informations sur les boutons, n'indique que les symboles. Pour guider
// l'utilisateur, la signification de chaque bouton sera indiquée par une pop-up. »
//
// Ce que ce contrat verrouille :
//   · aucune touche de Wave Studio ni des colonnes de platine ne porte de légende écrite ;
//   · chacune porte une icône Material Symbols ;
//   · chacune porte une pop-up (`title`) ET un nom accessible (`aria-label`) — un symbole sans
//     signification n'est pas un progrès, c'est une devinette ;
//   · le socle rend une touche SANS légende carrée (`data-icon-only`), sans gap fantôme.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc487Symboles.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const VZKEY = lire('src/lib/components/VzKey.svelte');

/** Découpe chaque `<VzKey …>…</VzKey>` du fichier. */
function touches(source: string): { corps: string; attrs: string }[] {
  const out: { corps: string; attrs: string }[] = [];
  let i = 0;
  while (true) {
    const d = source.indexOf('<VzKey', i);
    if (d < 0) break;
    const f = source.indexOf('</VzKey>', d);
    if (f < 0) break;
    // Fin de la balise ouvrante : le premier `>` qui ne fait pas partie d'un `=>`.
    let gt = d + 6;
    while (gt < f && !(source[gt] === '>' && source[gt - 1] !== '=')) gt += 1;
    out.push({ attrs: source.slice(d, gt), corps: source.slice(gt + 1, f).trim() });
    i = f + 8;
  }
  return out;
}

test('ALC-487 — aucune touche ne porte de légende écrite', () => {
  const restes: string[] = [];
  for (const [nom, source] of [['WaveStudio', STUDIO], ['WaveDeckColumn', COLONNE]] as const) {
    for (const t of touches(source)) {
      // ALC-488 : plus AUCUN texte — même « { } » a été remplacé par une icône compréhensible.
      if (t.corps !== '') restes.push(`${nom} : « ${t.corps.slice(0, 24)} »`);
    }
  }
  assert.deepEqual(restes, [], 'les boutons ne montrent plus que des symboles');
  // Les mots-clés de l'ancienne interface ne doivent plus apparaître comme contenu de touche.
  for (const mot of ['>LECTURE</VzKey>', '>PAUSE</VzKey>', '>STOP-ZÉRO</VzKey>', '>CLIC</VzKey>', '>ALIGNER</VzKey>', '>CHARGER</VzKey>', '>ÉDITER (FL STUDIO)</VzKey>']) {
    assert.equal(STUDIO.includes(mot) || COLONNE.includes(mot), false, `plus de légende ${mot}`);
  }
});

test('ALC-487 — chaque touche porte une icône, une pop-up et un nom accessible', () => {
  for (const [nom, source] of [['WaveStudio', STUDIO], ['WaveDeckColumn', COLONNE]] as const) {
    for (const t of touches(source)) {
      assert.ok(t.attrs.includes('icon='), `${nom} : la touche a une icône`);
      assert.ok(t.attrs.includes('title='), `${nom} : la touche a sa pop-up`);
      assert.ok(t.attrs.includes('ariaLabel='), `${nom} : la touche a son nom accessible`);
      assert.ok(t.attrs.includes('testid='), `${nom} : la touche reste identifiable`);
    }
  }
  // La pop-up dit le geste, pas seulement le nom : elle commence par le mot de l'action.
  for (const mot of ['STOP-ZÉRO —', 'CLIC —', 'ALIGNER —', 'INVERSER —', 'ÉDITER (FL STUDIO) —', 'CHARGER —', 'DIAGNOSTIC —']) {
    assert.ok(STUDIO.includes(mot) || COLONNE.includes(mot), `la pop-up explique : ${mot}`);
  }
});

test('ALC-487 — le socle rend une touche sans légende carrée, sans espace fantôme', () => {
  assert.ok(VZKEY.includes('data-icon-only={!children || undefined}'), 'le socle marque les touches à icône seule');
  assert.ok(VZKEY.includes('.vz-key[data-icon-only]'), 'et leur donne une règle propre');
  assert.ok(VZKEY.includes('min-width: var(--vz-key-h-sm, 32px)'), 'carrée : la cible reste de taille tactile');
  assert.ok(VZKEY.includes('{#if children}'), 'la légende n’est rendue que si elle existe');
  assert.ok(VZKEY.includes('{@render children()}'), 'et elle est bien rendue quand elle existe');
  // Le clippage du capot (ALC-486) reste en place : un symbole ne peut pas déborder non plus.
  assert.ok(VZKEY.includes('overflow: hidden'), 'le capot clippe toujours son contenu');
});
