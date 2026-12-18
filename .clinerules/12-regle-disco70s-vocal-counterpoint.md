# 12 — Règle Métier — Disco Symphonique 70s × Chanson / Pop Narrative

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `disco70s-vocal-counterpoint` (archétype IA Chef d'Orchestre validé par analyse audio, ALC-286 —
> modèle *Alain Souchon — Carrément méchant* × *Gloria Gaynor — I Will Survive* & *Bee Gees — You
> Should Be Dancing*, **117,0 BPM / clé `8A`**). Cette fiche documente la règle métier ; seul le JSON
> embarqué alimente l'IA (Rust `include_str!`).

Lorsque une platine porte une piste **Disco / Symphonic Disco / Funk 70s** et l'autre une piste
**Chanson / Pop / Pop-Rock** (ou l'inverse), l'IA Chef d'Orchestre bascule sur la spécialité
**DISCO70S-VOCAL-COUNTERPOINT** selon ces **quatre invariants** :

## 1. Rôles — Socle Rythmique & Symphonique vs Voix narrative
- La piste **Disco 70s** est assignée en **Socle Rythmique et Symphonique continu** : stems
  **`drums` + `bass` + `other`** actifs (groove 4/4, nappes de cordes et cuivres), jamais mutés.
- La piste **Chanson / Pop** est assignée en **Voix principale narrative** : stem **`vocals` seul**.
- Désignation automatique par genre + télémétrie (`vocalActivity` / `drumsEnergy`).

## 2. Calage rythmique & tonal
- **Tempo maître = pulsation Disco (114–120 BPM)**, **Key Lock** (`preservesPitch = true`).
- **Compatibilité harmonique stricte** : intervalle Camelot `<= 1` quinte ou relatif majeur/mineur
  `A <-> B` (ex. `8A` / `8A`).

## 3. Égalisation — Vocal Pocket
- **Passe-haut `115 Hz`** sur le stem **`vocals`** de la platine vocale.
- **Creux médium `−3,0 dB` à `1 950 Hz` (`Q = 1,2`)** sur le stem **`other` Disco** pendant les
  couplets et refrains chantés (`duckTarget "A.other"`, `duckFreqHz 1950`, `duckGainDb -3.0`,
  `duckQ 1.2`, `blockBars 8`).

## 4. Dramaturgie — intro, groove continu, solo cuivres, climax contrapuntique
- **Intro instrumentale (M1–M8)** : piano & cordes disco, socle complet sans voix.
- **Couplets & refrains narratifs (M9–M48)** : groove Disco continu + voix.
- **Solo Cuivres & Cordes Disco (M49–M56)** : **8 mesures sans voix**.
- **Reprise couplet final (M57)**.
- **Pont vocal Hook (M65, 8 mes)** : hooks/réponses vocales **en contrepoint sur la platine
  Disco** (`deckA` reprend `vocals`).
- **Climax Contrapuntique Deux Voix (M73, 24 mes)** : `deckA` + `deckB` chantent ensemble.
- **Outro Disco en Fondu (M97, 8 mes)** : socle complet sans voix.

## Implémentation de référence
- Règle IA : `resources/default_mashup_rules.json` (spécialité `disco70s-vocal-counterpoint`,
  revision 1).
- Partition de référence : `resources/bootstrap_scores.json` — `deckB.entryBar = 9`, timeline
  `1 / 9 / 49 / 57 / 65 / 73 / 97` ; `eq` 1950 Hz / −3,0 dB / Q 1,2 / HPF 115 Hz ; paire
  d'entraînement `deckA` (Disco/Symphonic Disco 70s, 117,0 BPM, `8A`, vocal 0,28, drums 0,89) ×
  `deckB` (Chanson/Pop-Rock, 117,0 BPM, `8A`, vocal 0,82, drums 0,74).
- IA : `chef_llm.rs` — `detect_specialty` retourne `disco70s-vocal-counterpoint` (prioritaire sur
  `funk80s-electro-house` pour le conflit disco) ; `deck_roles` → `rhythmic-bed` / `vocal-lead` ;
  `entry_bar = 9` ; `build_deterministic_score` reconstruit la structure (vocals hooks sur `deckA`
  à M65, contrepoint deux voix M73).
- Tests : `cargo test --lib -- --test-threads=1` (règles SQLite = 13, partitions d'amorçage = 15).