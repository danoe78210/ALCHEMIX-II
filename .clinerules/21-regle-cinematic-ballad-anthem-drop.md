# 21 — Règle Métier — Ballade Cinématique × Hymne Electro-Rock (102–114 BPM, mineur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `cinematic-ballad-anthem-drop` (spécialité IA Chef d'Orchestre, ALC-397). Cette fiche documente la
> règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` (`CINEMATIC_BALLAD_RULE`,
> `evaluateCinematicBalladCompatibility`, `computeCinematicBalladPlan`) ; l'automate de lecture est
> `startCinematicBalladMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/cinematic-ballad-score.json` (embarquée dans `bootstrap_scores.json`).

Une ballade portée par un thème nu, puis l'explosion anthem au premier refrain : la dramaturgie joue
sur la **présence de la batterie**, pas sur le tempo.

## 1. Rôles

- **Platine A = socle Cinématique / Electro-Rock dramatique** : `drums` + `bass` + `other` (piano,
  nappes, guitares) ; le stem `vocals` de A **n'est jamais ouvert**.
- **Platine B = voix intense / mélancolique** : `vocals` seul du couplet 1 jusqu'au refrain final ;
  muet au prologue, à la respiration et dans l'épilogue.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie MINEURE stricte** : même clé Camelot (0 pas sur la roue) **ou** relative (`A ↔ B`), ET
  le socle en mode **mineur** (`*A`).
- Clé STRICTE : une clé absente ou illisible ne retombe jamais sur le repli silencieux `1B` de
  `parseCamelot`.
- **Tempo** : les deux platines dans **102–114 BPM** avec un écart **≤ 4 %** autour du tempo maître
  (Platine A) ; **Key Lock `preservesPitch = true`**.
- Une voix côté B (`vocalActivityRatio ≥ 0,25`). Routage : spécialité
  **`cinematic-ballad-anthem-drop`**, creux médium associé **1 950 Hz**.

⚠️ **Précédence à connaître** : la fenêtre 102–114 recouvre celle de l'ambient-drop
(`ambient-downtempo-dub-breaks`, 98–108, mineure elle aussi) et celle du pont caméo
(`vocal-cameo-midtempo`, 100–115). L'ordre du routeur tranche — caméo d'abord (les deux platines
chantent), puis ambient-drop, puis ballade cinématique : **à 108 BPM mineur avec une seule platine
chantante, c'est l'ambient-drop qui gagne** ; la ballade se déclenche au-delà de 108 BPM dans ce cas.
Les règles de GENRE (pop-rock, funk80s…, évaluées avant) gardent toujours la priorité.

## 3. Égalisation — Vocal Pocket Cinématique

- **Passe-haut `115 Hz`** sur le stem `vocals` de la platine B.
- **Creux `−3,5 dB` à `1 950 Hz` (`Q = 1,2`)** sur **`A.other` pendant les refrains chargés**
  (`duckWindows` : drop refrain 1 M21–M32, couplet 2 + refrain 2 M41–M64, pont climax M65–M88) :
  préserver la clarté de la voix dans l'orchestration. Aucun creux sur le couplet nu, la respiration
  ni l'épilogue.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M96)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `other` (`filterA` LPF 1 500 Hz, rampe 16 temps) | — | Prologue cinéma & thème piano, **sans batterie** (8 mes) |
| 9 | `other` | `vocals` | **Couplet 1 en apesanteur**, sans batterie ni basse (12 mes) |
| 21 | `drums, bass, other` | `vocals` | **Drop refrain 1 — explosion anthem** (12 mes) |
| 33 | `drums, bass, other` | — | Post-refrain lyrique / instrumental, sans voix (8 mes) |
| 41 | `drums, bass, other` | `vocals` | Couplet 2 pulsé & refrain 2 (24 mes) |
| 65 | `drums, bass, other` | `vocals` | Pont climax & refrain final apothéose (24 mes) |
| 89 | `other` (`filterA` LPF 950 Hz, rampe 16 temps) | — | **Épilogue cinéma nu** — coupure nette de la batterie (8 mes) |

Symétrie de la forme : prologue nu (8) ↔ épilogue nu (8), couplet 1 sans batterie (12) ↔ drop complet
au refrain 1 (12), respiration instrumentale (8) au centre.

## 5. Automate de lecture

`startCinematicBalladMashup` (60 fps sur `A.elapsedSeconds`) : la partition est appliquée **section par
section** (stems de socle ouverts — donc la batterie s'allume à M21 et s'éteint à M89 —, `filterA`,
voix B, ducking), la voix B étant pré-cuée au **temps 1 de M9**. La voix A n'est jamais ouverte ;
l'automate s'arrête proprement dès qu'un transport s'arrête.

## 6. Partition de référence

`tests/fixtures/cinematic-ballad-score.json` — *Running Up That Hill — 5A*, **108,0 BPM**,
`archetype cinematic-ballad-anthem-drop`, 7 repères (M1/M9/M21/M33/M41/M65/M89). Embarquée telle
quelle dans `bootstrap_scores.json` (entrée `cinematic-ballad-anthem-drop`). Les deux rampes (1 500 Hz
au prologue, 950 Hz à l'épilogue) sont de **16 temps**, dans le contrat (0,25..16).

Télémétrie : clé `5A` des deux côtés et tempo maître `108,0` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` ne sont pas mesurés et restent absents.

## 7. Contrats

- `tests/cinematicBallad.test.ts` — 19 cas : harmonie mineure stricte (majeur refusé), fenêtre
  102–114, écart 4 %, repli sans NaN, **précédence explicite** (108 BPM voix unique → ambient-drop,
  112 BPM → ballade, 108 BPM deux voix → caméo), jalons M9/M21/M89, couplet 1 sans batterie ni basse,
  drop complet, respiration sans voix, groove jusqu'à M88, épilogue nu filtré, ducking sur les seuls
  refrains chargés, Vocal Pocket Cinématique.
- `tests/cinematicBalladSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique), entrée d'amorçage identique à la référence, câblage Rust/export.
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B, mineur strict, 102–114 BPM, écart ≤ 4 %),
  `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` → `acapella-drop`, `entry_bar = 9`.