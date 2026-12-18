# 16 — Règle Métier — Dialogue Vocal Alterné (Appel-Réponse) sur Socle Instrumental Aéré

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `vocal-dialogue-call-response` (spécialité IA Chef d'Orchestre, ALC-341 — modèle
> *Loreena McKennitt — Greensleeves* × *Radiohead — Street Spirit*, **96,0 BPM / clé `8A`** face à
> **74,0 BPM / clé `11B`**). Cette fiche documente la règle métier ; seul le JSON embarqué alimente
> l'IA (Rust `include_str!`), et la partition d'amorçage correspondante vit dans
> `src-tauri/resources/bootstrap_scores.json` (entrée `vocal-dialogue-call-response`).

Lorsqu'une platine porte un **socle instrumental aéré** (folk/celte/monde → rock alternatif : peu de
batterie, matière harmonique tenue) et que **les deux pistes chantent**, l'IA Chef d'Orchestre
bascule sur la spécialité **VOCAL-DIALOGUE-CALL-RESPONSE** selon ces invariants :

## 1. Rôles — aucune superposition vocale continue
- Le **socle instrumental** (`drums` + `bass` + `other`) reste sur la platine A, aéré et stable.
- Les stems **`vocals` de A et de B ne se superposent jamais en continu** : ils se **répondent tour de
  rôle**. La voix qui ne parle pas est coupée (gain réellement à zéro, pas un résidu audible).
- Une seule superposition est admise et assumée : le **dialogue serré** de 8 mesures avant la coda.

## 2. Alternance mesurée & respiration
- Un **tour de parole = 8 mesures** (`turnBars`) ; il est suivi d'une **respiration instrumentale de
  4 mesures** (`breathBars`) où **plus aucune voix ne chante** — le socle nu (`drums`/`bass`/`other`)
  sert de fondu naturel entre les tours.
- **Transitions douces obligatoires** : chaque bascule de tour passe par une rampe de **120 à 220 ms**
  (`rampMsMin` / `rampMsMax`) — jamais de coupure sèche.
- **Souveraineté du DJ** : toute coupure manuelle d'un stem `vocals` (`_djStemOverride`) est absolue ;
  l'automate ne rouvre jamais une voix coupée par le DJ.

## 3. Calage rythmique & tonal
- **Tempo maître = socle** (`96,0 BPM`), **Key Lock** (`preservesPitch = true`).
- **Intervalle Camelot toléré : `≤ 3` quintes** (`camelotInterval: 3`), une quinte de plus que les
  autres spécialités : les voix ne sonnent jamais ensemble, l'alternance remplace la fusion tonale
  (ex. `8A` × `11B`).
- Fenêtre de tempo du dialogue : **70–115 BPM** (`bpmRange`).

## 4. Égalisation — Vocal Pocket
- **Passe-haut `115 Hz`** sur les **stems `vocals`**.
- **Creux médium `−3,0 dB` à `2 000 Hz` (`Q = 1,2`)** sur le stem **`other` instrumental** pendant
  chaque prise de parole (`duckTarget "A.other"`, `duckFreqHz 2000`, `duckGainDb -3.0`, `duckQ 1.2`,
  `blockBars 8`) : chaque voix reste lisible sur le socle.

## 5. Dramaturgie de référence (partition d'amorçage)
`MashupArrangementScore` v1.0, `masterBpm 96.0`, `deckB.entryBar 13`, 11 repères :

| Mesure | deckA | deckB | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other, vocals` | — | Ouverture — voix A sur socle aéré (8 mes) |
| 9 | `drums, bass, other` | — | Respiration instrumentale (4 mes) |
| 13 | `drums, bass, other` | `vocals` | Premier tour de réponse — voix B sur le socle de A (8 mes) |
| 21 | `drums, bass, other` | — | Respiration instrumentale (4 mes) |
| 25 | `drums, bass, other, vocals` | — | Reprise — voix A seule (8 mes) |
| 33 | `drums, bass, other` | — | Respiration instrumentale (4 mes) |
| 37 | `drums, bass, other` | `vocals` | Second tour de réponse — voix B (8 mes) |
| 45 | `drums, bass, other, vocals` | `vocals` | Dialogue serré A + B (8 mes) |
| 53 | `drums, bass, other, vocals` | — | Coda — voix A sur le socle (8 mes) |
| 61 | `drums, bass, other` | — | Résolution instrumentale (4 mes) |
| 65 | — | — | Sortie propre — silence (4 mes) |

## 6. Export d'entraînement LoRA
L'entrée d'amorçage produit automatiquement **une ligne `.jsonl` ChatML**
(`{"messages": [system, user, assistant]}`) par la chaîne d'export existante
(`library.rs::export_training_jsonl_conn`, `include_str!` du JSON embarqué). La ligne de référence
pour cette spécialité est versionnée à côté des autres livrables : `tests/fixtures/vocal-dialogue-call-response.jsonl`.
