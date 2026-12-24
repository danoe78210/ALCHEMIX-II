// ALC-441 : « pourquoi l'interface met plusieurs minutes à ajouter les formes d'onde ? »
// Réponse mesurée dans le code : l'éditeur déclenchait la PRÉPARATION des deux platines à l'ouverture,
// soit la lecture et le décodage de 8 WAV (~62 Mo chacun d'après le commentaire d'ALC-193-1), avec en
// plus un nettoyage vocal par échantillon exécuté sur le fil principal — pour des platines parfois VIDES
// à l'écran. Et il ne suivait pas l'arrivée des stems : ouvert pendant l'extraction, il restait vide.
// Ici : préparation CIBLÉE, séquentielle, annoncée, déclenchable à la demande, et un éditeur qui SUIT.
// Lancement : node --import ./tests/loader.mjs --test tests/alc441.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const PLAYER = lire('src/lib/audio/player.ts');

test('ALC-441 — le coût est réel : 4 WAV décodés par platine, plus un nettoyage vocal par échantillon', () => {
  assert.match(
    PLAYER,
    /STEM_NAMES\.map\(async \(name\) => \{[\s\S]{0,400}?await this\.ctx\.decodeAudioData\(await audioIpc\.readAudioFileRaw\(p\)\)/,
    'les 4 stems d’une platine sont lus et décodés en parallèle — c’est le poste de coût principal',
  );
  assert.ok(
    PLAYER.includes('ch.set(cleanVocalsSamples(ch, buffer.sampleRate));'),
    'et la voix subit en plus un nettoyage PAR ÉCHANTILLON, sur le fil principal',
  );
  assert.ok(
    /décodage des 4 WAV en PARALLÈLE[\s\S]{0,300}?8 fichiers de ~62 Mo/.test(PLAYER),
    'le dépôt documente lui-même l’ordre de grandeur (≈ 62 Mo par stem, 8 fichiers pour deux platines)',
  );
});

test('ALC-441 — la préparation est SÉQUENTIELLE et annoncée avant d’être payée', () => {
  assert.match(
    MODAL,
    /for \(const id of cibles\) \{[\s\S]{0,300}?notice = `PRÉPARATION PLATINE \$\{id\} — lecture et décodage des 4 stems/,
    'une platine à la fois, et l’avis dit ce qui se passe avant l’attente',
  );
  assert.match(
    MODAL,
    /counts\[id\] = mixerStore\.vocalSegments\(id\)\.length;\s*stemsTick \+= 1; \/\/ la première platine est dessinée SANS attendre la seconde/,
    'la première platine est dessinée sans attendre la seconde',
  );
  assert.match(
    MODAL,
    /async function ensurePrepared\(deck: SampleClipDeck\): Promise<boolean> \{[\s\S]{0,600}?if \(mixerStore\.getPlayer\(deck\)\?\.getStemEnvelopes\(\)\) return true;/,
    'une platine déjà décodée ne repaie jamais le décodage',
  );
});

test('ALC-441 — l’utilisateur décide quand payer : commande FORMES D’ONDE explicite', () => {
  assert.match(
    MODAL,
    /async function prepareWaveforms\(\): Promise<void> \{/,
    'la commande existe',
  );
  assert.ok(
    MODAL.includes('data-testid="sample-prepare-waves"') && MODAL.includes('FORMES D’ONDE'),
    'et elle est atteignable dans la barre d’outils',
  );
  assert.match(
    MODAL,
    /title="Calculer les formes d’onde des platines prêtes[\s\S]{0,200}?l’éditeur ne le fait plus d’office\./,
    'son infobulle dit le coût et le fait que l’éditeur ne le fait plus d’office',
  );
});

test('ALC-441 — l’éditeur SUIT l’arrivée des stems au lieu de se figer à l’ouverture', () => {
  assert.match(
    MODAL,
    /let seededSig = '';[\s\S]{0,200}?\$effect\(\(\) => \{[\s\S]{0,400}?const sig = `\$\{deckState\('A'\)\.stemsStatus\}\|\$\{deckState\('B'\)\.stemsStatus\}`;/,
    'il observe les deux statuts de stems',
  );
  assert.match(
    MODAL,
    /const sans = pretes\.filter\(\(id\) => !clips\.some\(\(c\) => c\.deck === id\)\);[\s\S]{0,300}?clips = \[\.\.\.clips, \.\.\.seedClips\(sans\)\];/,
    'dès qu’une platine passe à « prêt », ses clips sont semés — sans rouvrir l’éditeur',
  );
  assert.ok(
    MODAL.includes('function seedClips(only?: readonly SampleClipDeck[]): SampleClip[] {'),
    'le semis sait ne traiter qu’une platine',
  );
});

test('ALC-441 — une voie vide dit la VRAIE raison (extraction en cours, ou chant lié)', () => {
  assert.match(
    MODAL,
    /stemsStatus === 'separating'[\s\S]{0,400}?Extraction des stems en cours sur la platine \{lane\.deck\} — \{Math\.round\(deckState\(lane\.deck\)\.stemsProgress\)\} %/,
    'une extraction en cours s’annonce avec sa progression, au lieu de parler de « stem non séparé »',
  );
  assert.match(
    MODAL,
    /Aucune respiration détectable sur la voix \{lane\.deck\} \(chant lié ou tenu\) : découpez-la en blocs/,
    'et l’absence de phrase renvoie au bon geste (les blocs), pas à une panne imaginaire',
  );
});
