# 27 — Règle Métier — Soft-Rock / Pop 80s Wall-of-Sound × Passation Finale (102–112 BPM, majeur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `softrock80s-wallofsound-finale-handover` (spécialité IA Chef d'Orchestre, ALC-403). Cette fiche
> documente la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions
> de mixage vivent dans `src/lib/audio/stemMix.ts` (`SOFTROCK_HANDOVER_RULE`,
> `evaluateSoftrockHandoverCompatibility`, `computeSoftrockHandoverPlan`) ; l'automate de lecture est
> `startSoftrockHandoverMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/softrock-handover-score.json` (embarquée dans `bootstrap_scores.json`).

Le socle **chante le grand final** : la voix de B tient les deux premiers tiers, un sas instrumental
les sépare, puis `A.vocals` prend le relais **définitivement**.

## 1. Rôles

- **Platine A = socle Soft-Rock / Pop-Rock 80s complet** : `drums` + `bass` + `other`, **avec
  `vocals` réservée au grand final** (stem fermé jusque-là).
- **Platine B = voix principale** : `vocals` seul (ses `drums`/`bass`/`other` restent fermés), sur les
  deux premiers tiers ; coupée **définitivement** à la passation.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie majeure stricte** : socle en mode **majeur** (`*B`) et même clé (0 pas) ou relative
  (`A ↔ B`). Clé STRICTE : une clé illisible ne retombe pas sur le repli `1B` de `parseCamelot`.
- **Tempo** : **102–112 BPM** des deux côtés, écart **≤ 4 %**, **Key Lock `preservesPitch = true`**.
- **Les deux titres doivent porter un refrain chanté fort** : `A.vocals` et `B.vocals` ≥ 0,25 — c'est
  cette double exigence qui autorise la passation finale.
- Routage : spécialité **`softrock80s-wallofsound-finale-handover`**, creux associé **2 000 Hz**.

## 3. Précédence — ⚠️ arbitrage à confirmer

La règle partage **quatre axes** avec le **pont caméo vocal** (ALC-393, 100–115 BPM, deux platines
chantées, même clé ou relatif, écart ≤ 4 %) et avec le **duo alterné** (ALC-399, 100–110 BPM) : tempo,
harmonie et double activité vocale. Elle ne s'en distingue que par le **mode majeur du socle** — les
deux partitions de référence étant en majeur et dans l'intersection des fenêtres, aucun seuil ne les
sépare proprement.

Décision retenue, par **la même doctrine que le duo alterné (ALC-399)** : la règle la plus **spécifique**
passe devant — fenêtre plus étroite (102–112 ⊂ 100–115) **et** contrainte de mode en plus. La branche
est donc évaluée **avant la paire de genres `pop-rock`** (③/④/⑤, heuristiques de genre sans contrainte
de tempo ni d'harmonie, que la partition de référence — Pop 80s × Soft-Rock — satisferait), **avant le
duo alterné** et **avant le pont caméo**.

**Conséquence assumée et testée** : le cas de référence du pont caméo (104 BPM, socle majeur, deux voix
fortes) route désormais vers cette règle ; l'assertion correspondante de
`tests/jazzfunkBrass.test.ts` a été mise à jour et un cas à 113 BPM (hors fenêtre wall-of-sound, dans
celle du caméo) vérifie que **le pont caméo garde bien la main hors de sa portée**. Réversible en
déplaçant le bloc de branchement après le pont caméo (TS `stemMix.ts`, Rust `chef_llm.rs`).

## 4. Égalisation — Vocal Pocket Wall-of-Sound

- **Passe-haut `115 Hz`** sur le stem `vocals` **des deux platines** (A et B) : la voix active change au
  fil du morceau, le traitement reste identique.
- **Creux `−3,0 dB` à `2 000 Hz` (`Q = 1,2`)** sur **`A.other` pendant les couplets et refrains
  chantés** (`duckWindows` : hook, cycle 1, cycle 2, passation finale, outro) — **jamais** pendant le
  sas instrumental.
- **Zéro chevauchement** entre `A.vocals` et `B.vocals` : aucune section ne porte les deux voix.

## 5. Dramaturgie (grille 4 temps, partition de référence M1–M104)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other` | `vocals` | **Hook-first** : ouverture in medias res sur le refrain 1 de B (`entryBar = 1`, 8 mes) |
| 9 | `drums, bass, other` | `vocals` | Couplet 1 & double refrain — voix B (32 mes) |
| 41 | `drums, bass, other` | `vocals` | Couplet 2 & refrain climax — voix B (24 mes) |
| 65 | `drums, bass, other` | — | **Sas pivot** : solo instrumental pur, aucune voix (8 mes) |
| 73 | `drums, bass, other, vocals` | — | **Passation finale** : hymne `A.vocals` seule (24 mes) |
| 97 | `drums, bass, other, vocals` (`filterA` LPF 1 500 Hz, rampe 16 temps) | — | Outro hymne A & fondu doux (8 mes) |

Total : **104 mesures**. Le grand final de 32 mesures (M73–M104) est modélisé en **finale 24 mes +
outro chantée 8 mes**, la partition de référence plaçant le repère de filtre à M97.

## 6. Automate de lecture

`startSoftrockHandoverMashup` (60 fps sur `A.elapsedSeconds`) : chaque section impose les stems du socle
(y compris l'ouverture de `A.vocals` à M73), la voix B, le filtre et le creux. Les deux platines jouent
depuis le temps 1 (hook-first) ; l'automate **n'ouvre jamais** `A.vocals` et `B.vocals` ensemble. Arrêt
propre dès qu'un transport s'arrête ; le geste manuel du DJ reste souverain.

## 7. Partition de référence

`tests/fixtures/softrock-handover-score.json` — *Last Christmas × Don't Answer Me — 10B*,
**107,0 BPM**, `archetype softrock80s-wallofsound-finale-handover`, 6 repères (M1/M9/M41/M65/M73/M97),
`deckB.entryBar = 1`. Embarquée telle quelle dans `bootstrap_scores.json` (entrée
`softrock80s-wallofsound-finale-handover`). La rampe d'outro (1 500 Hz) est de **16 temps**, dans le
contrat (0,25..16).

Télémétrie : clé `10B` des deux côtés et tempo maître `107,0` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` non mesurés et restent absents.

## 8. Contrats

- `tests/softrockHandover.test.ts` — 20 cas : majeur strict (mineur refusé), fenêtre 102–112, écart 4 %,
  repli sans NaN, hook-first (voix à M1), jalons M65/M73/M97 et format 104 mesures, cycles 32/24,
  **sas instrumental sans aucune voix**, passation finale `A.vocals` seule, outro en fondu,
  **zéro chevauchement vérifié section par section**, creux aligné sur les cinq sections chantées et
  jamais sur le sas, Vocal Pocket (HPF sur les deux voix).
- `tests/softrockHandoverSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, `A.vocals` seulement à M73 et M97, aucun repère à deux voix), entrée
  d'amorçage identique à la référence, câblage Rust/export (branche avant `pop-rock` et avant le caméo,
  archétype `finale-handover` déclaré au catalogue).
- Miroir Rust : `chef_llm.rs::detect_specialty` (A et B ≥ 0,25, mineur exclu, `*B` requis, 0 pas ou
  relatif, 102–112 BPM, écart ≤ 4 %, **avant** `pop-rock` et le duo/caméo), `deck_roles` →
  `rhythmic-bed` / `vocal-lead`, `archetype_for` → **`finale-handover`** (nouvel archétype ajouté au
  catalogue du prompt), `entry_bar = 1`.