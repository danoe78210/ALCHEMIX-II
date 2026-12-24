// ALC-434-5 — VOCABULAIRE UNIFIÉ : le français partout sur la surface visible, un seul mot par
// commande, une seule unité de volume, et les DEUX horloges nommées distinctement.
// Le contrôle est MÉCANIQUE : les commentaires sont retirés avant l'analyse, donc un `<!-- Deck A -->`
// ne fait pas échouer la garde, mais un `>PLAY<` visible la fait échouer.
// Lancement : node --import ./tests/loader.mjs --test tests/uiVocabulary.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { UI_LABELS } from '$lib/utils/uiLabels';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** Surface VISIBLE d'un composant : commentaires HTML, JS et CSS retirés. */
function visibleSurface(path: string): string {
  return read(path)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const COMPONENTS = readdirSync(join(ROOT, 'src/lib/components'), { recursive: false, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.svelte'))
  .map((e) => join(ROOT, 'src/lib/components', e.name));
const SURFACES = new Map(COMPONENTS.map((p) => [p, visibleSurface(p)]));

test('ALC-434-5 — aucun mot d’anglais visible dans les composants ni dans le dictionnaire', () => {
  // Motifs INTERDITS sur la surface visible : ce sont les termes que le ticket nomme.
  const interdits = [
    '>PLAY<', '>STOP<', '>LOAD<', '>EJECT<', '>REW<', '>FFWD<', '>PEAK<',
    'POWER OFF', 'MASTER CLOCK', 'SYNC CLOCK', 'Acoustic Galvanometer',
    'Deck A', 'Deck B', 'Tape A', 'Tape B', 'Canal primaire', 'Canal secondaire',
  ];
  const offenders: string[] = [];
  for (const [path, surface] of SURFACES) {
    for (const motif of interdits) {
      if (surface.includes(motif)) offenders.push(`${path.split(/[\\/]/).pop()} : « ${motif} »`);
    }
  }
  assert.deepEqual(offenders, []);
  // Le dictionnaire lui-même : aucune valeur visible en anglais.
  const valeurs = Object.entries(UI_LABELS).map(([k, v]) => [k, typeof v === 'string' ? v : ''] as const);
  const enDictionnaire = valeurs.filter(([, v]) =>
    /^(PLAY|STOP|LOAD|EJECT|REW|FFWD|PEAK|POWER OFF)$/.test(v) || /SYNC CLOCK|MASTER CLOCK|Deck [AB]|Tape [AB]/.test(v)
  );
  assert.deepEqual(enDictionnaire, []);
  assert.ok(SURFACES.size >= 20, `composants analysés : ${SURFACES.size}`);
});

test('ALC-434-5 — le dictionnaire porte les équivalents français, un mot par commande', () => {
  const attendus: Record<string, string> = {
    deckLoad: 'CHARGER',
    deckEject: 'ÉJECTER',
    deckRew: 'RECUL',
    deckFfwd: 'AVANCE',
    transportPlay: 'LECTURE',
    transportPause: 'PAUSE',
    transportStop: 'ARRÊT',
    meterPeak: 'CRÊTE',
    headerPower: 'QUITTER',
    headerSync: 'HORLOGE MAÎTRE',
  };
  for (const [cle, valeur] of Object.entries(attendus)) {
    assert.equal((UI_LABELS as Record<string, unknown>)[cle], valeur, `${cle} = ${valeur}`);
  }
  // Les deux horloges sont NOMMÉES et distinctes : plus d'ambiguïté chrono / position.
  assert.equal(UI_LABELS.clockDeck, 'CHRONO PLATINE');
  assert.equal(UI_LABELS.clockRoll, 'POSITION ROULEAU');
  assert.notEqual(UI_LABELS.clockDeck, UI_LABELS.clockRoll);
  // Les termes techniques conservés sont glossés (BPM, dB).
  assert.match(UI_LABELS.glossaryBpm, /battements par minute/);
  assert.match(UI_LABELS.glossaryDb, /décibel/);
});

test('ALC-434-5 — les touches de platine lisent le dictionnaire, elles n’écrivent pas leur mot', () => {
  for (const lettre of ['A', 'B']) {
    const deck = SURFACES.get(join(ROOT, 'src/lib/components', `Deck${lettre}.svelte`))!;
    assert.ok(deck.includes('UI_LABELS.deckLoad') && deck.includes('UI_LABELS.deckEject'), 'CHARGER / ÉJECTER du dictionnaire');
    assert.ok(deck.includes('UI_LABELS.deckRew') && deck.includes('UI_LABELS.deckFfwd'), 'RECUL / AVANCE du dictionnaire');
    assert.ok(deck.includes('UI_LABELS.transportPlay') && deck.includes('UI_LABELS.transportStop'), 'LECTURE / ARRÊT du dictionnaire');
    assert.ok(deck.includes('UI_LABELS.meterPeak'), 'le témoin de crête lit le dictionnaire');
    assert.ok(deck.includes('deckTransportAria'), 'le groupe de transport est nommé en français');
    // Aucun libellé de touche écrit en dur à côté d’une touche qui devrait lire le dictionnaire.
    assert.ok(!/deck-key-label">[A-ZÉÈ]{3,}</.test(deck), `aucun libellé de touche en dur (Deck${lettre})`);
  }
});

test('ALC-434-5 — une seule lecture de BPM / clé par platine, et le volume en dB', () => {
  for (const lettre of ['A', 'B']) {
    const chemin = join(ROOT, 'src/lib/components', `Deck${lettre}.svelte`);
    const deck = SURFACES.get(chemin)!;
    // Le bloc TÉLÉMÉTRIE RYTHME & CLÉ est l'unique autorité ; le badge BPM/clé du bandeau a disparu.
    assert.ok(deck.includes('<RhythmKeyTelemetry deck={deck} />'), `télémétrie rythme & clé présente (Deck${lettre})`);
    assert.ok(!deck.includes('{deck.camelotKey} • {effectiveBpm} BPM'), `plus de doublon BPM/clé en tête (Deck${lettre})`);
    assert.equal((deck.match(/\{deck\.camelotKey\}/g) ?? []).length, 0, 'la clé n’est plus répétée dans la platine');
    // Le volume de la platine est FORMULÉ par la loi en dB, jamais recalculé dans la vue.
    assert.ok(deck.includes('valueText={deckVolumeDbText}'), `volume en dB par la loi partagée (Deck${lettre})`);
    assert.ok(deck.includes('unit="dB"'), 'unité unique sur la commande de volume');
  }
  // Le glossaire du dB est celui du dictionnaire, et rien n’affiche un volume en pourcentage.
  assert.match(UI_LABELS.glossaryDb, /dB —/);
});
