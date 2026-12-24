# 24 — Règle Métier — Deep / Progressive House Hypnotique × Vocalises Éthérées (116–124 BPM, mineur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `deep-progressive-hypnotic-layering` (spécialité IA Chef d'Orchestre, ALC-400). Cette fiche
> documente la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions
> de mixage vivent dans `src/lib/audio/stemMix.ts` (`DEEP_LAYERING_RULE`,
> `evaluateDeepLayeringCompatibility`, `computeDeepLayeringPlan`) ; l'automate de lecture est
> `startDeepLayeringMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/deep-layering-score.json` (embarquée dans `bootstrap_scores.json`).

Montée en puissance longue (« slow-burn ») : le groove tourne d'abord **sans voix** pendant 32
mesures, puis une **couche de vocalises éthérées** s'installe en climax planant avant un retrait
progressif.

## 1. Rôles

- **Platine A = socle Deep / Melodic Progressive House** : `drums` + `bass` + `other` ; le stem
  `vocals` de A **n'est jamais ouvert**.
- **Platine B = couche vocale éthérée / chœurs sans paroles** : `vocals` seul (ses `drums`/`bass`/
  `other` restent fermés), audible **uniquement** pendant le climax M41–M72.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie mineure stricte** : socle en mode **mineur** (`*A`) et intervalle **0 pas** (même clé,
  ou relative `A ↔ B`) **ou ±1 quinte**. Clé STRICTE : une clé illisible ne retombe pas sur le repli
  `1B` de `parseCamelot`.
- **Tempo** : **116–124 BPM** des deux côtés, écart **≤ 4 %** autour du tempo maître (Platine A),
  **Key Lock `preservesPitch = true`**.
- Une couche vocale côté B (`vocalActivityRatio ≥ 0,25`).
- Routage : spécialité **`deep-progressive-hypnotic-layering`**, creux associé **2 200 Hz**.
- Fenêtre 116–124 BPM **disjointe** de toutes les autres règles (caméo 100–115, duo 100–110, ballade
  102–114, post-punk 126–134, big room 124–132) : aucune précédence n'est touchée par cette règle.

## 3. Égalisation — Fusion Soyeuse

- **Passe-haut `130 Hz`** sur le stem `vocals` de la platine B.
- **Creux doux `−2,5 dB` à `2 200 Hz` (`Q = 1,1`)** sur `A.other` **tant que les vocalises B sont
  actives** (`duckWindows` = fenêtre M41–M72, strictement identique à `vocalWindows`) : la pente est
  plus douce que les autres règles (−3,5 dB / Q 1,2) pour **fondre les deux couches sans effet de
  coupure**. Aucun creux pendant l'intro, le groove nu, la descente ou l'outro.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M96)

| Mesure | Deck A (socle) | Deck B (vocalises) | Intention |
| --- | --- | --- | --- |
| 1 | `other` (`filterA` LPF 1 200 Hz, rampe 16 temps) | — | Intro orgue & nappes analogiques, **sans batterie** (8 mes) |
| 9 | `drums, bass, other` (filtre rendu à plat, rampe 8 temps) | — | Entrée groove Deep House & motif lead (16 mes) |
| 25 | `drums, bass, other` | — | Développement hypnotique continu (16 mes) |
| 41 | `drums, bass, other` | `vocals` | **Climax éthéré — couche vocalises B** (32 mes) |
| 73 | `drums, bass, other` | — | Descente instrumentale Deep House (16 mes) |
| 89 | `other` (`filterA` LPF 900 Hz, rampe 16 temps) | — | **Outro strip-down** — arpège filtré nu (8 mes) |

Le groove ne s'interrompt **jamais** entre M9 et M88 — ni lors de l'entrée des vocalises, ni à leur
retrait. La voix arrive tardivement (M41, soit après 40 mesures de socle) et repart en douceur (M73).

## 5. Automate de lecture

`startDeepLayeringMashup` (60 fps sur `A.elapsedSeconds`) : chaque section impose ses stems de socle,
le filtre (`filterA`), l'ouverture de la couche vocale et le creux. Les vocalises sont pré-cuées au
**temps 1 de M41** ; la Platine A ne chante jamais. Arrêt propre dès qu'un transport s'arrête ; le
geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/deep-layering-score.json` — *Deep Progressive Hypnotic Layering × Ethereal Vocal
Pads — 7A*, **120,0 BPM**, `archetype deep-progressive-hypnotic-layering`, 6 repères
(M1/M9/M25/M41/M73/M89), `deckB.entryBar = 41`. Embarquée telle quelle dans `bootstrap_scores.json`
(entrée `deep-progressive-hypnotic-layering`). Les deux rampes (1 200 Hz intro, 900 Hz outro) sont de
**16 temps**, dans le contrat (0,25..16).

Télémétrie : clé `7A` des deux côtés et tempo maître `120,0` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` non mesurés et restent absents.

## 7. Contrats

- `tests/deepLayering.test.ts` — 18 cas : mineur strict (majeur refusé), intervalle 0 ou ±1 quinte
  (2 pas refusés), fenêtre 116–124, écart 4 %, repli sans NaN, jalons M9/M41/M73/M89 et format
  96 mesures, intro filtrée sans batterie, groove 16+16 sans voix, climax 32 mes **batterie
  conservée**, descente sans voix, outro strip-down filtrée, **fenêtres vocales et creux identiques**,
  Fusion Soyeuse (HPF 130 Hz, creux doux −2,5 dB @ 2 200 Hz Q 1,1).
- `tests/deepLayeringSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique), entrée d'amorçage identique à la référence, câblage Rust/export
  (`entry_bar = 41`).
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B ≥ 0,25, mineur strict, 0 ou ±1 quinte,
  116–124 BPM, écart ≤ 4 %), `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` →
  `club-blend`, `entry_bar = 41`.