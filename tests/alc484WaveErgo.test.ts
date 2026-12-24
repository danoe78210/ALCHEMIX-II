// ALC-484 — Finition ergonomique et réalisme skeuomorphique de WAVE STUDIO.
//
// Capture 19E4C7D0-4DDC-4247-BEDB-A710B751A7DD.png + planche image_07b7c0.jpg.
// Cinq sous-tâches, verrouillées ici :
//   1. un seul `{ }` en barre supérieure, et l'alerte d'attente ABSORBÉE dans l'en-tête ;
//   2. colonne centrale en DEUX rangées symétriques + mini-frise d'étapes d'ancrage dans l'aperçu ;
//   3. platines : stems en état NEUTRE à vide, en-tête qui ne coupe plus, accès rapide au chargement ;
//   4. famille « capot cuivré / touches biseautées » par JETONS NOMMÉS (--vz-key-copper-*,
//      --vz-key-slate-bevel-*), sans ombre animée ni échappatoire non déclarée ;
//   5. typographie du pied MIXAGE : plancher lisible sur « BALANCE · A 50 / B 50 » et micro-badges.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc484WaveErgo.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const VZKEY = lire('src/lib/components/VzKey.svelte');
const CROSS = lire('src/lib/components/CrossfaderBar.svelte');
const CSS = lire('src/app.css');

test('ALC-484-1 — un seul { } en barre supérieure, et l’alerte d’attente absorbée dans l’en-tête', () => {
  assert.equal((STUDIO.match(/testid="wave-diagnostic"/g) ?? []).length, 1, 'exactement un bouton diagnostic');
  const entete = STUDIO.slice(0, STUDIO.indexOf('data-testid="wave-transport"'));
  assert.ok(entete.includes('testid="wave-diagnostic"'), 'il vit dans la barre supérieure');
  // ALC-488 : le symbole « { } » n'était pas compréhensible — remplacé par la loupe à tracé de pouls.
  assert.ok(entete.includes('icon="troubleshoot"'), 'et il porte une icône de diagnostic lisible');
  assert.equal((STUDIO.match(/data_object/g) ?? []).length, 0, 'plus aucun « { } » sur une touche');
  // L'alerte d'attente est DANS l'en-tête : aucune rangée de bandeau ne pousse les colonnes.
  assert.ok(entete.includes('data-testid="wave-waiting"'), 'l’alerte d’attente est dans l’en-tête');
  assert.ok(entete.includes('EN ATTENTE A &amp; B'), 'et elle dit quoi faire, en clair et court');
  assert.ok(entete.includes('{#if !pisteChargee}'), 'elle n’apparaît que sans piste chargée');
  assert.ok(entete.includes('hourglass_top'), 'avec son pictogramme Material Symbols');
  assert.equal(STUDIO.includes('wave-waiting-banner'), false, 'aucun bandeau séparé');
});

test('ALC-484-2 — colonne centrale : deux rangées symétriques + mini-frise d’ancrage', () => {
  assert.ok(STUDIO.includes('data-testid="wave-transport"'), 'rangée 1 : transport');
  assert.ok(STUDIO.includes('data-testid="wave-calage"'), 'rangée 2 : calage');
  const iT = STUDIO.indexOf('data-testid="wave-transport"');
  const iC = STUDIO.indexOf('data-testid="wave-calage"');
  const iP = STUDIO.indexOf('data-testid="wave-preview"');
  assert.ok(iT < iC && iC < iP, 'transport, puis calage, puis aperçu');
  const r1 = STUDIO.slice(STUDIO.lastIndexOf('<div class="vz-chassis', iT), iC);
  for (const id of ['wave-play', 'wave-stop', 'wave-clic']) assert.ok(r1.includes(`testid="${id}"`), `rangée 1 porte ${id}`);
  const r2 = STUDIO.slice(STUDIO.lastIndexOf('<div class="mx-2 mt-1.5', iC), iP);
  for (const id of ['wave-align', 'wave-swap']) assert.ok(r2.includes(`testid="${id}"`), `rangée 2 porte ${id}`);
  assert.ok(r1.includes('min-w-0') && r2.includes('min-w-0'), 'les deux rangées peuvent se comprimer');
  // ALC-486 : aucune étiquette de largeur fixe ne décale plus la seconde rangée — les deux lignes
  // partagent la même origine, et les touches disposent de toute la largeur.
  assert.equal(r1.includes('w-[58px]'), false, 'aucune colonne d’étiquettes dans la rangée 1');
  assert.equal(r2.includes('w-[58px]'), false, 'aucune colonne d’étiquettes dans la rangée 2');
  // Mini-frise : une graduation par mesure, une étape nommée tous les 4 mesures.
  assert.ok(STUDIO.includes('data-testid="wave-frise"'), 'la frise existe');
  assert.ok(STUDIO.includes('const ancres = $derived(reperes.filter((r) => (r.bar - 1) % 4 === 0)'), 'les étapes d’ancrage sont une loi pure');
  assert.ok(STUDIO.includes("M{String(r.bar).padStart(2, '0')}"), 'chaque étape est nommée M01, M05, M09…');
  assert.ok(STUDIO.includes('tabular-nums'), 'et les numéros restent tabulaires');
});

test('ALC-484-3 — platines : stems neutres à vide, en-tête qui ne coupe plus, accès rapide', () => {
  // État neutre : sans piste, MUET/ACTIF ne veut rien dire.
  assert.ok(COLONNE.includes('>éteint</span>'), 'les stems affichent « éteint » à vide');
  assert.ok(COLONNE.includes('{#if chargee}'), 'MUET/ACTIF ne sont rendus que si une piste est chargée');
  assert.ok(COLONNE.includes('data-testid={`wave-stem-${deck}-${s.key}`}'), 'chaque voie est identifiable');
  assert.ok(COLONNE.includes('opacity-60'), 'et visuellement éteinte');
  // En-tête : le libellé stems ne se comprime plus.
  assert.ok(COLONNE.includes("'stems absents'"), 'libellé court');
  assert.equal(COLONNE.includes('stems indisponibles'), false, 'plus de libellé tronqué');
  assert.ok(COLONNE.includes('shrink-0'), 'le libellé ne se fait plus comprimer');
  assert.ok(COLONNE.includes('text-[10px]'), 'et il remonte au plancher lisible');
  // Accès rapide au chargement.
  assert.ok(COLONNE.includes('testid={`wave-load-${deck}`}'), 'un bouton CHARGER par platine');
  assert.ok(COLONNE.includes("import { audioIpc } from '$lib/ipc/client'"), 'branché sur l’IPC audio réel');
  assert.ok(COLONNE.includes('mixerStore.loadTrackFromPath(deck, chemin)'), 'et il charge vraiment la piste');
});

test('ALC-484-4 — famille cuivre/biseau par jetons nommés, sans ombre animée', () => {
  for (const jeton of ['--vz-key-copper-hi', '--vz-key-copper-mid', '--vz-key-copper-lo', '--vz-key-copper-wall', '--vz-key-copper-ink',
    '--vz-key-slate-bevel-hi', '--vz-key-slate-bevel-mid', '--vz-key-slate-bevel-lo', '--vz-key-slate-bevel-wall', '--vz-key-slate-bevel-ink']) {
    assert.ok(CSS.includes(jeton), `le jeton ${jeton} est défini`);
  }
  assert.ok(VZKEY.includes('var(--vz-key-copper-hi)'), 'le capot cuivré lit les jetons');
  assert.ok(VZKEY.includes('var(--vz-key-slate-bevel-hi)'), 'le capot biseauté aussi');
  assert.ok(VZKEY.includes("cap = undefined as 'ivory' | 'brass' | 'oxblood' | 'dark' | 'copper' | undefined"), 'VzKey accepte les deux capots');
  assert.equal((STUDIO.match(/cap="copper"/g) ?? []).length, 1, 'une seule action principale en cuivre');
  assert.ok(STUDIO.includes('cap="dark"'), 'les outils portent le capot sombre');
  assert.ok(CSS.includes('.vz-chassis'), 'le châssis arrondi existe');
  // Performance : le relief ne passe jamais par une ombre animée.
  const variante = CSS.slice(CSS.indexOf('.vz-chassis'));
  assert.equal(/transition:[^;]*box-shadow/.test(variante), false, 'aucune ombre animée dans la variante');
  assert.ok(variante.includes('prefers-reduced-motion'), 'le mouvement réduit est respecté');
  // Échappatoires : aucune non déclarée.
  const echappatoires: string[] = [];
  for (const dossier of ['src/lib/components', 'src/routes']) {
    for (const f of readdirSync(fileURLToPath(new URL(`../${dossier}`, import.meta.url)))) {
      if (f.endsWith('.svelte') && lire(`${dossier}/${f}`).includes('data-skeuo="off"')) echappatoires.push(f);
    }
  }
  assert.deepEqual(echappatoires, [], 'aucun data-skeuo="off" en service');
});

test('ALC-484-5 — pied MIXAGE : plancher typographique lisible', () => {
  // La valeur vivante « BALANCE · A 50 / B 50 » ne descend pas sous 11 px.
  const ligne = CROSS.split('\n').find((l) => l.includes('data-testid="mix-block-balance"')) ?? '';
  assert.ok(ligne.includes('text-[11px]'), 'la ligne de balance est au plancher du contenu');
  assert.ok(ligne.includes('tabular-nums'), 'les valeurs restent tabulaires');
  const bloc = CROSS.slice(CROSS.indexOf('data-testid="mix-block-balance"'), CROSS.indexOf('data-testid="mix-crossfader"'));
  assert.ok(bloc.includes('whitespace-nowrap'), 'et les valeurs ne se coupent jamais');
  assert.ok(bloc.includes('mixBalance} · A {100 - value} / B {value}'), 'la valeur dit l’ordre A/B');
  // Aucun micro-badge sous 9 px dans le pied de mixage.
  const trop_petits = (CROSS.match(/text-\[([0-8])px\]/g) ?? []);
  assert.deepEqual(trop_petits, [], 'aucun texte sous 9 px dans le pied de mixage');
  assert.ok(CROSS.includes('text-[10px]'), 'les micro-badges tiennent le plancher de 10 px');
});
