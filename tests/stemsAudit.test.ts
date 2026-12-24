// ALC-434-3 — CHAÎNE DES STEMS : vérité unique des mutes/gains, galvanomètres ISOLÉS par platine,
// ducking aligné sur la partition et plafonné par une loi nommée, caches versionnés.
// Lancement : node --import ./tests/loader.mjs --test tests/stemsAudit.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const RUST = (p: string) => readFileSync(fileURLToPath(new URL(`../src-tauri/src/${p}`, import.meta.url)), 'utf8');

const DECKS = { A: read('components/DeckA.svelte'), B: read('components/DeckB.svelte') };
const MIXER = read('stores/mixer.svelte.ts');
const PLAYER = read('audio/player.ts');
const STEMS_RS = RUST('stems.rs');
const CHEF_RS = RUST('chef_llm.rs');
const AUDIO_RS = RUST('audio.rs');

test('ALC-434-3 — chaque galvanomètre lit le signal de SA platine, jamais celui de la voisine', () => {
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    // La boucle de mesure ADOPTE le lecteur du store pour SA platine (une seule source de signal).
    assert.ok(deck.includes(`mixerStore.getPlayer('${letter}')`), `lecteur de la platine ${letter}`);
    assert.ok(deck.includes(`mixerStore.setLevels('${letter}'`), `niveaux publiés pour la platine ${letter}`);
    const other = letter === 'A' ? 'B' : 'A';
    // Aucune mesure croisée : la façade ne touche jamais le lecteur ni les niveaux de l'autre platine.
    assert.ok(!deck.includes(`getPlayer('${other}')`), `aucun lecteur ${other} dans Deck${letter}`);
    assert.ok(!deck.includes(`setLevels('${other}'`), `aucun niveau ${other} dans Deck${letter}`);
  }
  // Le niveau est MESURÉ par le lecteur lui-même (post-stems : l'analyseur est branché en fin de chaîne
  // de CE lecteur), et la loi de mesure est partagée, jamais réécrite dans la vue.
  assert.ok(PLAYER.includes('readMeterSamples'), 'loi de mesure partagée');
  assert.ok(PLAYER.includes('  read()') || PLAYER.includes('read(): '), 'lecteur du galvanomètre');
  assert.ok(!/readMeterSamples\(/.test(DECKS.A) && !/readMeterSamples\(/.test(DECKS.B), 'aucun calcul de niveau dans les vues');
});

test('ALC-434-3 — mutes et gains : une seule loi, un seul écrivain, aucune écriture depuis les vues', () => {
  // Le veto du repère et la loi de gain modifié vivent dans `applyStemMutes`.
  assert.ok(MIXER.includes('const veto = this.arrangementScorePlaying === true && this._arrangementMutes[id]?.[s] === true;'), 'veto du repère');
  assert.ok(MIXER.includes('modifiedStemGain(s, !!d.stemMutes[s], clampStemVolume(d.stemGains[s] ?? 1), mod,'), 'loi de gain unique');
  // Aucune vue n'écrit un mute ou un gain de stem : tout passe par le store.
  for (const [letter, deck] of [['A', DECKS.A], ['B', DECKS.B]] as const) {
    assert.ok(!/stemGains\[[^\]]+\]\s*=/.test(deck), `aucune écriture de gain depuis Deck${letter}`);
    assert.ok(!/stemMutes\[[^\]]+\]\s*=/.test(deck), `aucune écriture de mute depuis Deck${letter}`);
    assert.ok(deck.includes('mixerStore.hitStem(') && deck.includes('mixerStore.soloStem('), `actions par le store (Deck${letter})`);
  }
  // Mode mono / « Vocal Only » : la porte de platine est le coupe-circuit ABSOLU, en aval des stems —
  // sans elle, le bouton M s'allumait sans couper un décibel quand les GainNode de stems n'existent pas.
  assert.ok(MIXER.includes('p?.setDeckGate('), 'coupe-circuit de platine');
  assert.ok(MIXER.includes('deckGateOpen({'), 'loi de la porte partagée');
  // Toute bascule de stems recalcule le creux vocal et le profil de calage : un seul passage.
  assert.ok(MIXER.includes('this.refreshVocalPocket();') && MIXER.includes('this.refreshVocalMatch();'), 'recalculs greffés sur applyStemMutes');
});

test('ALC-434-3 — ducking : la valeur appliquée est celle de la partition, sous un plafond nommé', () => {
  // Côté exécution, c'est `plan.duckGainDb` (issu de la partition) qui dose le creux : alignement.
  assert.ok(MIXER.includes('on ? plan.duckGainDb : 0,'), 'le creux appliqué est celui du plan, jamais une constante locale');
  assert.ok(MIXER.includes("s === 'other'"), 'le ducking ne touche que le registre `other`');
  // Côté partition scellée, la loi Rust borne la destruction possible du creux et c'est le DERNIER MOT
  // avant l'envoi au frontend : la valeur qui part est donc toujours au-dessus du plafond.
  assert.ok(CHEF_RS.includes('const DUCK_FLOOR_DB: f64 = -4.5;'), 'plafond nommé (ALC-413/417)');
  assert.ok(CHEF_RS.includes('fn enforce_duck_floor('), 'loi de plafonnement');
  assert.equal((CHEF_RS.match(/if enforce_duck_floor\(/g) ?? []).length >= 2, true, 'appliquée sur les deux chemins de sortie');
  assert.ok(CHEF_RS.includes('DUCK_FLOOR_DB'), 'constante citée dans le message de trace');
  // Et elle est couverte par un test Rust (le plafond ne peut pas disparaître en silence).
  assert.ok(/assert[\s\S]{0,200}DUCK_FLOOR_DB/.test(CHEF_RS), 'test Rust du plafond');
});

test('ALC-434-3 — caches : une seule racine lue, et une version qui invalide l’ancien', () => {
  // L'application ne lit QUE la racine de cache courante : les dossiers d'époques antérieures ne sont
  // jamais relus (ils restent sur le disque, hors périmètre, mais aucune donnée périmée n'est servie).
  assert.ok(STEMS_RS.includes('.join("stems-v7")'), 'racine de cache courante');
  assert.ok(!/stems-v2"\)/.test(STEMS_RS), 'aucune lecture d’une racine « stems-v2 »');
  assert.ok(STEMS_RS.includes('"stems-v2" invalide les caches'), '« stems-v2 » n’existe que comme commentaire d’historique');
  // La métadonnée de stems porte une VERSION de schéma : une métadonnée écrite par une version
  // antérieure est REFUSÉE (donc recalculée), c'est l'invalidation par construction — pas un
  // nettoyage manuel à la charge du DJ.
  assert.ok(STEMS_RS.includes('const STEMS_META_FILENAME: &str = "stems_meta.json";'), 'nom du fichier de métadonnées');
  assert.ok(STEMS_RS.includes('if tel.telemetry_version >= 2 {'), 'une métadonnée de schéma antérieur est refusée');
  assert.ok(AUDIO_RS.includes('pub telemetry_version: u32,'), 'champ de version dans la télémétrie');
  assert.ok(AUDIO_RS.includes('/// ALC-244-1 : version de schéma de `stems_meta.json`'), 'rôle de la version documenté');
  // Le fichier est aussi retiré quand les stems le sont : aucune métadonnée orpheline ne survit.
  assert.ok(STEMS_RS.includes('let _ = std::fs::remove_file(dir.join(STEMS_META_FILENAME));'), 'métadonnée retirée avec les stems');
});
