# Skills compatibles avec l'agent DANOE — revue de sources (18 déc. 2026)

Recherche demandée : « sur GitHub et sur les réseaux sociaux de confiance, quels skills sont
compatibles avec Danoe ? ». Objet : inventorier ce qui existe réellement, ce qui est réutilisable,
ce qui est un leurre, et ce qui manque.

**Méthode réellement exécutée** (aucune source citée de mémoire) :

| Canal | Requêtes | Résultat |
|---|---|---|
| GitHub Search (API, `gh`, compte `danoe78210`) | `agent skills claude SKILL.md` · `topic:claude-skills` · `topic:agent-skills` · `awesome claude skills` · `music theory llm agent` · `stem separation audio` · `tempo key detection audio` · `dj mashup mixing` | 42 dépôts examinés (nom, étoiles, licence, dernière poussée) |
| GitHub Code Search | `filename:SKILL.md music` · `… audio dsp` · `… mashup DJ` · `… camelot` · `… "music theory"` · `… lyrics timing` · `… song analysis` | 40 fichiers `SKILL.md` localisés dans 25 dépôts |
| Lecture directe | contenu de 7 `SKILL.md` (`raw.githubusercontent.com`) | doctrine lue, pas devinée |
| Communautés | `site:reddit.com` (r/ClaudeCode, r/DJs, r/teenageengineering) · `site:news.ycombinator.com` · recherche libre « claude-dj / dj-mashup » | 12 discussions parcourues |

État d'acquisition, au sens strict : **lien observé** et **licence vérifiée** pour tous les dépôts du
tableau ; **contenu lu** pour sept d'entre eux ; **aucun skill exécuté**, aucun code cloné ni testé.

---

## 1. Les trois candidats qui touchent vraiment le métier de Danoe

| # | Dépôt / skill | ★ observés | Licence | Dernière poussée | Ce qu'il contient |
|---|---|---|---|---|---|
| 1 | **`calumjs/claude-dj`** → `.claude/skills/dj-mashup`, `dj` | 3 | **aucune déclarée** | 2026-10-28 | mashup « bed / top » piloté par un CLI `dj.mjs` : appariement (tempo ≤ 8 %, compatibilité de clé), placement de la voix sur les sections creuses, key-lock, loop-roll, critique automatique des transitions |
| 2 | **`tomek-i/claudio`** → `dj-mashup`, `dj-crate`, `dj-voice` | 2 | **aucune déclarée** | 2026-11-25 | même doctrine + **crate** (BPM, Camelot, énergie 1–10, intro/breakdown/drop/outro) + **voix parlée** (reels alignés sur la mesure) |
| 3 | **`sanchitd5/null-set-ai-dj`** → `.claude/skills/stem-mashup` | 4 | **MIT** | 2026-12-08 | Demucs 4 stems, **timing des paroles par Whisper**, points de passage *lyric-aware*, fondu stem par stem, master égalisé, QA de forme d'onde |

Ces trois-là sont les seuls à parler du métier (appariement, placement vocal, dialogue). Aucun
n'écrit une partition `MashupArrangementScore` : ils pilotent **leur propre** moteur (`dj.mjs` en
Node, `music_brain` en Python). Aucune ligne de code n'est donc transposable dans AlcheMix.

## 2. Le candidat utile au PROJET, pas à Danoe

**`kunitoki/sonic-skills`** — 30 ★, **Unlicense**, 18 skills modulaires (`audio-dsp-review`,
`audio-numerics-review`, `audio-performance-debug`, `webaudio-review`, `juce-review`, `vst3-review`,
`clap-review`, `dsp-algorithm-guide`…). C'est une revue de sûreté temps réel du code audio
(allocations, verrous, appels système sur le thread audio) — utile pour le moteur Rust/WebAudio
d'AlcheMix II, **sans rapport** avec la conception d'un mashup. À traiter comme dette d'outillage
projet, pas comme dépendance de Danoe.

## 3. Écartés, avec la raison

| Source | Raison |
|---|---|
| `marswaveai/skills` → `music` (83 ★, MIT) | génération musicale via une API tierce (Mureka) et un binaire `listenhub` requis : hors périmètre d'une partition d'arrangement |
| `nwp/suno-song-creator-plugin`, `tekartikprj/music`, `tedc7/Piano-Master` | génération de chansons / import MIDI : ne raisonnent ni stems, ni grille de phrases |
| `sickn33/agentic-awesome-skills` (51,7 k ★, MIT) | catalogue de 3 823 skills : **source de découverte**, pas un skill ; aucun contenu musique pertinent trouvé dedans |
| `anthropics/skills` | dépôt canonique du **format** `SKILL.md` : référence de conformité, pas de contenu audio |
| `crane-camelot` (multiples faux positifs) | « Camelot » y désigne un **parseur de PDF**, pas la notation Camelot des tonalités |

## 4. Les cinq règles réellement adoptables (idée, jamais copie)

Les deux dépôts DJ n'ont **aucune licence** : on ne réutilise pas leur texte, on retient leur
doctrine — c'est la même règle qu'un vinyl rip repris en bootleg : le savoir circule, pas le fichier.

1. **Tolérance de tempo 8 %** — au-delà, la voix perd son timbre et le mashup devient une novelty.
   À inscrire comme garde-fou dans le choix de `masterBpm` (Danoe ne l'a pas aujourd'hui).
2. **On étire le « top », jamais le « bed »** — la voix porte l'identité : c'est elle qu'on ajuste,
   l'assise rythmique reste à son tempo d'origine.
3. **La phrase vocale se termine sur un temps fort de phrase** — pas seulement « entrer sur une
   frontière de 4 mesures » : la *fin* de la phrase doit tomber sur un downbeat. Règle absente de
   `danoe.md`, et c'est celle qui sépare un mashup qui respire d'un empilement.
4. **Un drop se joue propre** — pas de voix sur les 4 à 8 premières mesures d'un drop. À mapper sur
   la respiration instrumentale déjà prévue par la loi 6.
5. **Retenue** — « one or two mashup moments land harder than a whole set » : au plus deux ou trois
   sommets vocaux par partition, sinon le climax suivant ne coûte plus rien.

Le **timing de parole** de `null-set-ai-dj` (MIT) confirme la piste la plus prometteuse pour
l'appel-réponse : un dialogue voix A / voix B se cale sur des **phrases de paroles datées**, pas sur
des blocs de 4 mesures à l'aveugle. AlcheMix a déjà `extractVocalStanzas` ; il n'a pas le timing mot
à mot. C'est un chantier d'ingénierie, pas une règle de doctrine.

## 5. Ce qui n'existe pas (le vrai constat)

- **Aucun skill public ne produit une partition d'arrangement type `MashupArrangementScore`.** Danoe
  n'a donc pas de concurrent à intégrer : son contrat de sortie est déjà plus précis que tout ce
  qui a été trouvé (bornes, `eq.hpfHz` niché, archetypes).
- **Aucun skill d'analyse musicale en tant que tel** : la détection BPM/tonalité vit dans des
  bibliothèques (`libraz/bpm-detector`, MIT ; jeux d'annotations `GiantSteps/*`), pas dans des
  skills. Danoe lit la télémétrie d'AlcheMix : rien à importer.
- **Aucun skill de théorie harmonique / Camelot** trouvé sous forme de `SKILL.md`.

## 6. Signal communautaire — ce qu'il vaut

Les dépôts DJ ont **2 à 4 étoiles** : ce sont des bancs d'essai personnels, pas des outils validés
par une communauté. Le seul signal collectif sérieux vient des fils r/ClaudeCode (« I built a full
local audio app with Claude: stem separation, DAW mixer… », « BoogieBox — finally got deep analysis
to work ») et de Show HN (Slerp.audio, Audionaut) : ils prouvent que la pratique existe, pas que le
code d'autrui soit fiable. **Aucun de ces skills n'a été exécuté ni audité ici.**

## 7. Recommandation

1. **Danoe** : intégrer les cinq règles (§4) dans `docs/agents/danoe.md` — sans citation de texte,
   sans dépendance. Coût : une passe de documentation et un cas de test.
2. **Projet** : évaluer `kunitoki/sonic-skills` (Unlicense) pour la revue temps réel du moteur
   audio — ticket d'outillage distinct, sans effet sur Danoe.
3. **Ne rien cloner** : les deux dépôts DJ sont sans licence ; `null-set-ai-dj` est MIT mais son
   moteur est Python/Demucs, étranger à l'architecture Tauri + WebAudio.
4. **Chantier à ouvrir** (si l'appel-réponse doit devenir fin) : timing des paroles par strophe
   datée, dans AlcheMix, pour caler le dialogue vocal sur des phrases réelles.

## Non vérifié

- Aucun skill listé n'a été exécuté, cloné ni audité ligne à ligne.
- Les étoiles et dates sont celles de l'API GitHub au 18 décembre 2026.
- La licence « aucune déclarée » signifie : pas de fichier `LICENSE` détecté par l'API — ce n'est pas
  une autorisation implicite.
