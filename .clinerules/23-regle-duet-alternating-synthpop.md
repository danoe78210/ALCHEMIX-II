# 23 — Règle Métier — Duo Vocal Alterné Synth-Pop Cinématique (100–110 BPM, mineur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `bilingual-duet-alternating-synthpop` (spécialité IA Chef d'Orchestre, ALC-399). Cette fiche
> documente la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions
> de mixage vivent dans `src/lib/audio/stemMix.ts` (`DUET_ALTERNATING_RULE`,
> `evaluateDuetAlternatingCompatibility`, `computeDuetAlternatingPlan`) ; l'automate de lecture est
> `startDuetAlternatingMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/duet-alternating-score.json` (embarquée dans `bootstrap_scores.json`).

Deux voix contrastées qui **dialoguent sans jamais se superposer** sur un socle synth-pop
cinématique sombre — la Platine A porte à la fois le socle **et sa propre voix**.

## 1. Rôles

- **Platine A = socle Synth-Pop / Dark-Pop complet** : `drums` + `bass` + `other` **+ Voix 1**
  (`A.vocals`), donc preset `all`.
- **Platine B = Voix 2 exclusive** : `vocals` seul (preset `acapella`) ; ses `drums`/`bass`/`other`
  restent fermés en permanence.
- **Interdiction absolue** d'activer `A.vocals` et `B.vocals` simultanément : à chaque relais,
  l'automate **ferme les deux voix** avant d'ouvrir celle dont c'est le tour.

## 2. Compatibilité — condition d'entrée de la règle

- **Duo** : les **deux** platines ont une activité vocale forte (`vocalActivityRatio ≥ 0,25`).
- **Harmonie mineure stricte** : socle en mode **mineur** (`*A`) et même clé (0 pas) ou relative
  (`A ↔ B`). Clé STRICTE : une clé illisible ne retombe pas sur le repli `1B` de `parseCamelot`.
- **Tempo** : **100–110 BPM** des deux côtés, écart **≤ 4 %** autour du tempo maître (Platine A),
  **Key Lock `preservesPitch = true`**.
- Routage : spécialité **`bilingual-duet-alternating-synthpop`**, creux associé **2 000 Hz**.

⚠️ **Précédence (changée par cette règle, à valider)** : la branche duo est évaluée **avant le pont
caméo** (ALC-393) car sa fenêtre est plus étroite (100–110 ⊂ 100–115) et sa contrainte plus forte
(mineur + interdiction de superposition). Conséquence : dans **100–110 BPM mineur avec deux voix
fortes, c'est le duo qui route** ; le caméo conserve 110–115 BPM. Quatre tests antérieurs (caméo,
ambient-drop, ballade, post-punk) ont été réalignés sur cette précédence.

## 3. Égalisation — Vocal Pocket

- **Passe-haut `120 Hz` sur LES DEUX voix** (`A.vocals` et `B.vocals`).
- **Creux `−3,5 dB` à `2 000 Hz` (`Q = 1,2`)** sur **`A.other` pendant les refrains denses** —
  Refrain 1 (voix A), Refrain 2 (voix B) et Refrain 3 (voix A) : `duckWindows` = ces trois sections.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M72, format compact)

| Mesure | Deck A | Deck B | Voix | Intention |
| --- | --- | --- | --- | --- |
| 1 | `other` (`filterA` LPF 1 300 Hz, rampe 16 temps) | — | — | Intro nappe cinématique sombre, **sans batterie** (8 mes) |
| 9 | `drums, bass, other, vocals` | — | **A** | Couplet 1A — voix A intimiste (4 mes) |
| 13 | `drums, bass, other` | `vocals` | **B** | Couplet 1B — relais voix B (8 mes) |
| 21 | `drums, bass, other, vocals` | — | **A** | Refrain 1 — explosion voix A (8 mes) |
| 29 | `drums, bass, other` | `vocals` | **B** | Couplet 2A — retour aéré voix B (8 mes) |
| 37 | `drums, bass, other, vocals` | — | **A** | Couplet 2B — pont rampe voix A (4 mes) |
| 41 | `drums, bass, other` | `vocals` | **B** | Refrain 2 — hymne voix B (8 mes) |
| 49 | `drums, bass, other, vocals` | — | **A** | Refrain 3 — enchaînement voix A (8 mes) |
| 57 | `drums, bass, other` | `vocals` | **B** | Pont climax dramatique — voix B (8 mes) |
| 65 | `other, vocals` (`filterA` LPF 1 100 Hz, rampe 16 temps) | — | **A** | **Épilogue nu sans batterie** — voix A (8 mes) |

Total : **72 mesures** (format compact), neuf prises de parole alternées strictement A/B, **aucune
mesure ne portant les deux voix**.

## 5. Automate de lecture

`startDuetAlternatingMashup` (60 fps sur `A.elapsedSeconds`) : à chaque changement de section,
`A.vocals` **et** `B.vocals` sont refermées, puis le tour du chanteur courant est ouvert — l'ordre
garantit qu'aucune trame audio ne peut superposer les deux voix. Les filtres d'intro et d'épilogue
sont appliqués via `filterA`, le creux sur `A.other` suit les refrains. Arrêt propre dès qu'un
transport s'arrête ; le geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/duet-alternating-score.json` — *Synth-Pop cinématique bilingue — 11A*, **104,5 BPM**,
`archetype bilingual-duet-alternating-synthpop`, 10 repères (M1/M9/M13/M21/M29/M37/M41/M49/M57/M65),
`deckB.entryBar = 13`. Embarquée telle quelle dans `bootstrap_scores.json` (entrée
`bilingual-duet-alternating-synthpop`). Les deux rampes (1 300 Hz intro, 1 100 Hz épilogue) sont de
**16 temps**, dans le contrat (0,25..16).

Télémétrie : clé `11A` des deux côtés et tempo maître `104,5` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` non mesurés et restent absents.

## 7. Contrats

- `tests/duetAlternating.test.ts` — 18 cas : mineur strict (majeur refusé), fenêtre 100–110, écart
  4 %, repli sans NaN, jalons M9/M13/M65 et format 72 mesures, intro nue, **huit prises alternées
  vérifiées une à une**, contiguïté, creux sur les seuls refrains, épilogue nu filtré, Vocal Pocket,
  et les trois cas de précédence (duo à 104,5 ; pas de duo avec une seule voix ; caméo à 113).
- `tests/duetAlternatingSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, **zéro mesure à deux voix**, alternance A/B stricte), entrée
  d'amorçage identique à la référence, câblage Rust/export (`entry_bar = 13`, branche avant caméo).
- Miroir Rust : `chef_llm.rs::detect_specialty` (branche **insérée avant celle du caméo** : deux voix
  ≥ 0,25, mineur strict, 100–110 BPM, écart ≤ 4 %), `deck_roles` → `rhythmic-bed` / `vocal-lead`,
  `archetype_for` → `call-response`, `entry_bar = 13`.