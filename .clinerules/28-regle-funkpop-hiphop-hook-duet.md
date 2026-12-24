# 28 — Règle Métier — Funk-Pop 80s × Hip-Hop / Rap 90s (Appel-Réponse & Dance Break, 112–120 BPM)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `funkpop80s-hiphop90s-hook-duet` (spécialité IA Chef d'Orchestre, ALC-404). Cette fiche documente la
> règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` (`FUNKPOP_HIPHOP_RULE`, `evaluateFunkpopHiphopCompatibility`,
> `computeFunkpopHiphopPlan`) ; l'automate de lecture est `startFunkpopHiphopMashup`
> (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/funkpop-hiphop-score.json` (embarquée dans `bootstrap_scores.json`).

Première règle du projet qui **ouvre les deux voix simultanément de façon assumée** : c'est une
**appel-réponse** au sens de l'archétype `call-response`, seule famille qui l'autorise (doctrine DANOE).

## 1. Rôles

- **Platine A = socle Funk-Pop 80s binaire** : `drums` + `bass` + `other`, **avec interventions
  ponctuelles de `A.vocals`** sur les hooks, les refrains, le climax et l'outro (appel-réponse).
- **Platine B = voix Rap/Hip-Hop + refrains chantés** : `vocals` seul (ses `drums`/`bass`/`other`
  restent fermés), continue du hook à l'outro.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie large** : même clé (0 pas), **quinte voisine (±1 pas)** ou relative (`A ↔ B`).
- **Tempo** : **112–120 BPM** des deux côtés, écart **≤ 7 %**, **Key Lock `preservesPitch = true`**.
- **Garde de genre** (identité de la règle) : socle repéré Funk/80s côté A, flow Hip-Hop/Rap côté B.
  Sans elle, la fenêtre large capterait les paires du duo alterné, du pont caméo, de la ballade et du
  deep-layering — c'est un point de conception, pas un détail : les dix règles précédentes sont
  indexées sur le tempo, la tonalité et le mode, celle-ci est indexée sur **les matières**.
- **Deux platines chantées** (`A.vocals` et `B.vocals` ≥ 0,25).
- Routage : spécialité **`funkpop80s-hiphop90s-hook-duet`**, creux associé **1 950 Hz**, évaluée
  **avant les heuristiques de genre** ③/④/⑤ (Pop × Rock, genre-flip, electro-house), que la partition
  de référence satisferait.

## 3. Égalisation — Vocal Pocket Rap/Funk

- **Passe-haut `115 Hz`** sur le stem `vocals` de la platine B.
- **Creux `−3,5 dB` à `1 950 Hz` (`Q = 1,2`)** sur **`A.other` pendant les couplets rap**
  (`duckWindows` : M25–M40 et M49–M64) — l'intelligibilité du flow prime. Le creux **n'est pas armé**
  sur les blocs d'appel-réponse, le dance break, le climax ni l'outro (la règle le réserve aux couplets
  rap) ; si tu veux l'étendre au **Couplet 3** logé dans le bloc climax de 24 mesures, c'est un simple
  `duckOther: true` sur cette section.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M104)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other` | — | Intro groove Funk-Pop 80s (8 mes) |
| 9 | `drums, bass, other, vocals` | `vocals` | **Hook appel-réponse** & refrain 1 — deux voix (16 mes) |
| 25 | `drums, bass, other` | `vocals` | **Couplet 1 rap isolé sur groove sec** — `A.vocals` coupée (16 mes) |
| 41 | `drums, bass, other, vocals` | `vocals` | Refrain 2 contrapuntique (8 mes) |
| 49 | `drums, bass, other` | `vocals` | Couplet 2 rap continu (16 mes) |
| 65 | `drums, bass` (`filterA` **HPF 200 Hz**, rampe 4 temps) | `vocals` | **Dance break percussif allégé** — `other` retiré (8 mes) |
| 73 | `drums, bass, other, vocals` (filtre à plat) | `vocals` | Climax — refrain 3, couplet 3 & refrain final (24 mes) |
| 97 | `drums, bass, other, vocals` (`filterA` LPF 1 500 Hz, rampe 16 temps) | `vocals` | Outro appel-réponse & chute propre (8 mes) |

Total : **104 mesures**. Blocs à deux voix : M9–M24, M41–M48, M73–M96, M97–M104 — l'alternance fine
est portée par le relais 1 mesure/1 mesure existant (ALC-330) ; au niveau du plan ces blocs portent
`voice: 'both'` et `callResponse: true`.

## 5. Automate de lecture

`startFunkpopHiphopMashup` (60 fps sur `A.elapsedSeconds`) : chaque section impose les stems du socle
(y compris l'ouverture de `A.vocals` sur les blocs d'appel-réponse), la voix B, le filtre et le creux.
Le flow rap est pré-cué au **temps 1 de M9**. Arrêt propre dès qu'un transport s'arrête ; le geste
manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/funkpop-hiphop-score.json` — *Ghostbusters × Men in Black — 1B*, **115,5 BPM**,
`archetype funkpop80s-hiphop90s-hook-duet`, 8 repères (M1/M9/M25/M41/M49/M65/M73/M97),
`deckB.entryBar = 9`. Embarquée telle quelle dans `bootstrap_scores.json`. Toutes les rampes (4 et
16 temps) sont dans le contrat (0,25..16).

Télémétrie : clé `1B` des deux côtés et tempo maître `115,5` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` non mesurés et restent absents.

## 7. Contrats

- `tests/funkpopHiphop.test.ts` — 20 cas : même clé / ±1 quinte / relative acceptées, écart 2 pas
  refusé, fenêtre 112–120, écart 7 % exact borné à 1e-9, repli sans NaN, routage du cas de référence,
  garde de genre et **non-captation de la règle radio**, jalons M9/M25/M49/M65/M73/M97 et format
  104 mesures, hook à deux voix, couplets rap isolés avec `A.vocals` coupée, dance break
  batterie + basse seules avec voix B maintenue, climax et outro, contiguïté, **creux limité aux deux
  couplets rap**, fenêtres d'appel-réponse, Vocal Pocket.
- `tests/funkpopHiphopSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, deux voix ouvertes sur les quatre blocs d'appel-réponse, `other` retiré
  du dance break), entrée d'amorçage identique à la référence, câblage Rust/export.
- Miroir Rust : `chef_llm.rs::detect_specialty` (garde de genre socle funk/80s × voix rap, A et B ≥ 0,25,
  0 pas ou ±1 quinte ou relative, 112–120 BPM, écart ≤ 7 %, **avant** `pop-rock` et les heuristiques),
  `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` → **`call-response`** (archétype
  existant du catalogue : seule famille autorisant les deux voix simultanées), `entry_bar = 9`.