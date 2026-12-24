// ALC-496 — Deux boutons de lecture en doublon devenus témoins, et des stems enfin rattachés.
//
// Deux sujets dans un seul ticket parce qu'ils se répondent : la colonne de platine disait deux fois
// la même chose (un bouton de lecture en double, alors que DeckA/DeckB et le transport central le
// font déjà), et l'atelier qui reçoit ces platines ne savait pas quels registres existent vraiment.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc496TemoinStems.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { amorceMontage, AMORCE_REGISTRES } from '$lib/utils/clipEdit';
import { compileClipsToArrangementScore } from '$lib/audio/stemMix';
import { clipWindowsFromScore } from '$lib/utils/diagnostic';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const CSS = lire('src/app.css');

const BASE = { durationSeconds: 240, bpm: 120 };

// ── 1. Le bouton en doublon est un témoin ───────────────────────────────────────────────────────

test('ALC-496 — plus de bouton de lecture local dans les colonnes PLATINE A/B', () => {
  const bloc = COLONNE.slice(COLONNE.indexOf('ALC-496 — TÉMOIN'), COLONNE.indexOf('wave-load-'));
  assert.equal(bloc.includes('wave-deck-play-'), false, 'le bouton en doublon a disparu');
  assert.equal(bloc.includes('onclick'), false, 'rien n’y répond au clic');
  assert.equal(COLONNE.includes("play_arrow"), false, 'plus d’icône de lecture dans la colonne (la seule touche restante est CHARGER)');
  assert.equal(COLONNE.includes('launchSimultaneous'), false, 'plus de commande de lecture depuis la colonne');
  // La lecture reste portée ailleurs — on n'a pas supprimé la fonction, seulement sa copie.
  assert.ok(STUDIO.includes('testid="wave-play"'), 'le transport du montage reste dans la colonne centrale');
});

test('ALC-496 — le témoin est un état LU, pas une commande', () => {
  const bloc = COLONNE.slice(COLONNE.indexOf('ALC-496 — TÉMOIN'), COLONNE.indexOf('Math.floor(d.elapsedSeconds'));
  assert.ok(bloc.includes('role="status"'), 'annoncé comme un état');
  assert.ok(bloc.includes('aria-live="polite"'), 'et suivi sans interrompre');
  assert.equal(/<button/.test(bloc), false, 'aucun bouton');
  assert.equal(bloc.includes('tabindex'), false, 'aucun tabindex');
  assert.equal(bloc.includes('cursor-pointer'), false, 'aucun curseur de clic');
  assert.equal(bloc.includes('onclick'), false, 'aucun gestionnaire');
  // Le cabochon porte sa teinte par canal, et s'éteint au repos.
  assert.ok(bloc.includes('vz-jewel-lamp'), 'le cabochon .vz-jewel-lamp est là');
  assert.ok(bloc.includes("data-tone={d.transport === 'playing' ? (deck === 'A' ? 'a' : 'b') : 'off'}"), 'émeraude sur A, bleu sur B, éteint au repos');
  // Les trois états disent leur nom.
  assert.ok(bloc.includes("'EN LECTURE'") && bloc.includes("'ARRÊT'") && bloc.includes("'EN ATTENTE'"), 'trois libellés distincts');
});

test('ALC-496 — le témoin n’anime AUCUNE ombre à 60 fps', () => {
  // Le relief est en dégradés statiques ; `prefers-reduced-motion` coupe ce qui reste.
  const bloc = CSS.slice(CSS.indexOf('.vz-jewel {'), CSS.indexOf('.vz-jewel {') + 1400);
  assert.ok(bloc.includes('linear-gradient'), 'relief par dégradé statique');
  assert.equal(/@keyframes/.test(bloc), false, 'aucune animation d’image-clé');
  assert.ok(bloc.includes('prefers-reduced-motion'), 'et le respect des mouvements réduits');
  // Le cabochon éteint garde sa matière (verre sombre) au lieu de disparaître.
  assert.ok(CSS.includes(".vz-jewel-lamp[data-tone='off']"), 'variante éteinte');
  // Le témoin réutilise les primitives existantes, sans en recréer.
  assert.ok(CSS.includes('.vz-jewel-lamp'), 'la primitive existante est réutilisée');
  assert.equal(CSS.includes('.vz-jewel-lamp-new'), false, 'aucun doublon de primitive');
});

// ── 2. Les stems rattachés au montage ───────────────────────────────────────────────────────────

test('ALC-496 — quatre registres disponibles : la trame pose quatre clips par platine', () => {
  const trame = amorceMontage([
    { deck: 'A', ...BASE, label: 'Titre A', registres: ['vocals', 'drums', 'bass', 'other'] },
    { deck: 'B', ...BASE, label: 'Titre B', registres: ['vocals', 'drums', 'bass', 'other'] },
  ]);
  assert.equal(trame.length, 8, '2 platines × 4 registres');
});

test('ALC-496 — (vocal only) : VOIX seule, pas quatre clips dont trois sans chemin', () => {
  const trame = amorceMontage([
    { deck: 'A', ...BASE, label: 'Titre A', registres: ['vocals', 'drums', 'bass', 'other'] },
    { deck: 'B', ...BASE, label: 'Titre B', registres: ['vocals'] },
  ]);
  assert.equal(trame.length, 5, '4 clips sur A + 1 seul sur B');
  const b = trame.filter((c) => c.deck === 'B');
  assert.deepEqual(b.map((c) => c.stem), ['vocals'], 'la platine B ne monte que VOIX');
  assert.equal(b.every((c) => c.label.includes('VOIX')), true, 'et le dit dans son libellé');
});

test('ALC-496 — stems partiels et absence de séparation : rien n’est deviné', () => {
  // Deux registres seulement sur A.
  const partiel = amorceMontage([{ deck: 'A', ...BASE, label: 'A', registres: ['vocals', 'drums'] }]);
  assert.deepEqual(partiel.map((c) => c.stem), ['vocals', 'drums'], 'seuls les registres présents sont posés');
  // Aucun registre : aucun clip — l'appelant le dira.
  assert.deepEqual(amorceMontage([{ deck: 'A', ...BASE, label: 'A', registres: [] }]), [], 'aucun registre → aucun clip');
  // Pas de séparation du tout (`registres` absent) : les quatre, chacun avec son repli explicite.
  const entier = amorceMontage([{ deck: 'A', ...BASE, label: 'A' }]);
  assert.equal(entier.length, 4, 'sans séparation : les quatre bandes, avec repli .eflat');
  assert.deepEqual(entier.map((c) => c.stem), AMORCE_REGISTRES.map((r) => r.key), 'dans l’ordre de l’atelier');
});

test('ALC-496 — après APPLIQUER, les registres montés sont ceux qui existaient', () => {
  const trame = amorceMontage([
    { deck: 'A', ...BASE, label: 'A', registres: ['vocals', 'drums', 'bass', 'other'] },
    { deck: 'B', ...BASE, label: 'B', registres: ['vocals'] },
  ]);
  const score = compileClipsToArrangementScore(trame, { masterBpm: 120 });
  const fenetres = clipWindowsFromScore(score);
  const actives = fenetres.filter((f) => !f.muted && !f.silentLane);
  assert.equal(actives.length, 5, 'cinq fenêtres actives — ni plus, ni moins');
  assert.equal(actives.filter((f) => f.deck === 'B').length, 1, 'la platine B reste en VOIX seule');
  assert.equal(fenetres.some((f) => f.deck === 'B' && f.stem !== 'vocals'), false, 'aucun registre inventé pour B');
});

test('ALC-496 — l’atelier nomme les registres absents, il ne laisse pas un repli muet', () => {
  assert.ok(ATELIER.includes('function registresManquants('), 'une loi locale nomme les absents');
  assert.ok(ATELIER.includes('workshop-wave-missing-'), 'et la bande les affiche');
  assert.ok(ATELIER.includes('registres absents :'), 'avec un libellé explicite');
  assert.ok(ATELIER.includes('repli .eflat'), 'qui dit ce que la bande montre à la place');
  // `amorcer()` transmet les registres réellement présents.
  const amorcer = ATELIER.slice(ATELIER.indexOf('function amorcer()'), ATELIER.indexOf('function registresManquants'));
  assert.ok(amorcer.includes('d.stems'), 'la loi lit `DeckState.stems`');
  assert.ok(amorcer.includes('registres: dispo'), 'et transmet les seuls chemins existants');
});
