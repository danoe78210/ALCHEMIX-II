# AlcheMix II — Manuel du Chef de Projet

> **Document éditorial de référence.** Ce dossier décrit AlcheMix II pour un chef de projet, un
> développeur senior ou un nouvel arrivant : vision produit, architecture système, spécifications
> fonctionnelles par parcours DJ, architecture technique et contrats d'interface, assurance qualité
> et feuille de route. Aucun identifiant interne n'apparaît : ce document se lit comme un manuel.

- **Version documentée** : **v0.7.1** — exécutable autonome **Windows x64** `AlcheMix-II-v0.7.1-windows-x64.exe` et installateur multilingue NSIS `AlcheMix-II-v0.7.1-windows-x64-setup.exe` (logo officiel, option IA Chef d'Orchestre ~1,9 Go décochée par défaut).
- **Source de vérité** : ce manuel est compilé en **PDF haute définition** (charte *Venezia 1889*) par `python scripts/generate_doc_diagrams.py && node scripts/build-manual-pdf.mjs`.
- **Identité visuelle** : *Venezia 1889* — console steampunk vénitienne (cassettes photoréalistes, galvanomètres, laiton, ébène, or vénitien `#edbf7a`).

---

## 1. Vision Produit & Invariants d'Architecture

### 1.1 Proposition de valeur

AlcheMix II est une **console de mixage DJ et un atelier de création de mashups** qui combine une
analyse musicale de laboratoire (tempo et tonalité détectés localement, sans dépendance au cloud)
et une interface d'époque, soignée au pixel. L'objectif : le DJ **enchaîne, superpose et mêle deux
pistes en harmonie et en rythme**, avec des recommandations chiffrées plutôt qu'une aide vague.

Deux **platines** (Deck A, émeraude ; Deck B, bleu électrique) jouent chacune une piste locale ;
une **console centrale** héberge la Roue de Camelot, l'Oracle Acoustique, l'Atelier Beatgrid, la
Librairie, les Stems IA, le Rack FX et le Mix Live, surplombés du **Crossfader Master**.

### 1.2 L'identité *Venezia 1889*

Chaque écran respecte une charte horlogère stricte : **châssis ébène brossé** sur fond sombre,
plaques de **laiton satiné** avec chanfrein lumineux supérieur, **cuves encastrées profondes**,
aiguilles et bobines animées à **60 fps**, touches mécaniques à verrouillage avec micro-LEDs.
C'est une « machine » : chaque élément a un rôle physique tangible, aucun badge technique
superflu, aucun débordement d'écran.

### 1.3 Trois invariants non négociables

1. **Interface plein écran, zéro défilement.** Le conteneur racine est verrouillé sur
   `h-screen overflow-hidden` **dès 1366×768** : platines, console et crossfader restent visibles
   d'un coup d'œil. Toute liste interne défile dans sa propre cuve (`overflow-y-auto`), jamais
   la page entière.
2. **Audio 100 % local, sans latence.** Décodage et analyse sur le poste (Rust + WebAudio), octets
   lus via un canal IPC direct en URL `blob:` (aucun blocage CORS) ; les contrôles de gain et de filtre
   utilisent des **rampes temporelles anti-clic** et le réveil de l'`AudioContext` se fait au geste
   de lecture de l'utilisateur.
3. **Assistance harmonique intelligente.** Chaque pression de bouton livrable (AUTO-MASHUP, AUTO-MIX,
   profil OST × Vocal) repose sur des **constantes chiffrées documentées** — clés Camelot, BPM,
   fréquences d'égalisation, fenêtres de 8/16 mesures — jamais sur un « à peu près ».

---

## 2. Architecture Système & Flux de Données

### 2.1 Deux moteurs, un pont

AlcheMix II repose sur **deux moteurs** qui communiquent par un **pont IPC** (voir encadré) :

- **Backend Rust (Tauri 2)** : lit les fichiers audio sur le disque (MP3, WAV, FLAC, OGG, AIFF),
  les **découpe et les analyse** (tempo, tonalité, forme d'onde, télémétrie stems) et renvoie les
  résultats au frontend.
- **Frontend SvelteKit (Svelte 5)** : reçoit les données, **joue le son en temps réel** via
  WebAudio, anime les galvanomètres et affiche toute l'interface.

![Schéma 01 — Architecture & flux de données (IPC Svelte ↔ Rust)](exports/diagrams/01_architecture_ipc.png)

> ✦ **IPC (Inter-Process Communication)** : littéralement « communication entre processus ». C'est
> le canal par lequel le frontend (Svelte, côté WebView) et le backend (Rust, côté système)
> s'échangent des commandes et des données. Côté Svelte, chaque appel s'écrit
> **`invoke('nom_commande', { paramètres })`** (convention *camelCase* dans la payload) ; côté
> Rust, chaque commande est déclarée **`#[tauri::command]`**. Les réponses circulent en sens
> inverse en **JSON / binaire** (convention *snake_case* côté Rust). Le schéma ci-dessus montre les
> deux canaux regroupés par paires : la bande bleue supérieure porte les appels
> `invoke() (camelCase)`, la bande verte inférieure porte les réponses `JSON / Binaire
> (snake_case)` — la boîte centrale **PONT IPC** se contente de les relayer, son contenu reste
> toujours 100 % dégagé.

---

## 3. Spécifications Fonctionnelles par Parcours DJ

### 3.1 Platines A/B & Contrôles Analogiques

Chaque platine reproduit une **cassette analogique photoréaliste** (coque, bobines animées, vis
laiton). Les deux platines sont strictement identiques hormis la couleur du canal : **Deck A en
émeraude `#10b981`**, **Deck B en bleu électrique** (badge `#00A3FF`).

![Schéma 02 — Console : platines, tiroirs Métadonnées et Crossfader Master](exports/diagrams/02_console_layout.png)

| Contrôle | Comportement |
|---|---|
| **Chargement** | Bouton **LOAD** (sélecteur de fichiers système, formats LPCM/compressés) ou **glisser-déposer** sur la cassette ; bouton **EJECT** pour décharger. |
| **Transport** | **PLAY**, **PAUSE**, **STOP**, **REW / FFWD** (recul/avance rapide **±20 s**), **CUE** (pause sur repère). |
| **Compteur ROLL** | Horloge de lecture (écoulé / restant), cliquable, chiffres tabulaires. |
| **Galvanomètre VU** | Aiguille balistique **temps réel** alimentée par les échantillons réels du WebAudio (RMS / Peak en dBFS). |
| **Égaliseur 2 bandes** | **LOW EQ** (120 Hz, graves) et **HIGH EQ** (3,2 kHz, aigus), curseurs analogiques. |
| **Faders & LEDs** | **Volume canal** (gain : 0,0 dB centré à 50 % du rail, atténuation jusqu'à coupure à gauche, boost **+6 dB** à droite ; clic sur `0 dB` ou double-clic pour recentrer) et **Pitch** (−8 % à +8 %). Rampes de micro-LEDs (centre Or `#edbf7a`, canaux Émeraude/Bleu) et repères gradués `tabular-nums`. |
| **Key Lock** | Le Pitch change la **vitesse sans changer la tonalité** (`preservesPitch = true`) : la clé Camelot reste juste sur toute la course. |
| **Métadonnées & pochette** | Titre, artiste, album, genre, année, **BPM tagué** et **clé taguée** extraits des tags via la bibliothèque **`lofty`** (ID3v2.3/v2.4, Vorbis, MP4, FLAC, WAV). Genre ID3v1 convertible (17 ⇒ Rock, 18 ⇒ Techno…) ; clé normalisée **Camelot 1A–12B** ; valeur absente ⇒ tiret discret « — ». Enrichissement complémentaire **MusicBrainz / Cover Art Archive**, pochette extraite du fichier ou d'une API musicale en repli. |
| **Télémétrie** | Bloc bas de platine : **BPM effectif**, **clé Camelot + mode**, **clé standard**, aux couleurs du canal. |

### 3.2 Catalogue SQLite, Matching & Radar Web 30 s

- **Onglet LIBRAIRIE** : catalogue musical **local et persistant** (base **SQLite** `library.db`)
  où l'on **archive les platines A/B**, **importe récursivement un dossier** (mp3/flac/wav/m4a/ogg
  analysés en BPM & clé Camelot), **recherche** instantanément, filtre par compatibilité
  (**TOUS / COMPATIBLE A / COMPATIBLE B / ★ DUOS**) et trie (**AFFINITÉ / CLÉ / TEMPO**).
- **Pré-écoute casque** (▶/❚❚ via flux local), **chargement** sur Platine A ou B (badge
  « SUR PLATINE A/B ») et **retrait** du catalogue.
- **Matching & score d'affinité `50/35/15`** : le moteur de suggestion combine la proximité
  harmonique sur la Roue de Camelot pour **50 %**, la proximité de tempo pour **35 %** (tolérance
  ±6 %, octaves ×2/÷2 acceptées) et le contraste de genre pour **15 %**. Une piste **déjà chargée**
  n'obtient plus aucun score et est exclue des compteurs et des candidatures. La **Suggestion
  Mashup** affiche la meilleure association et permet de la valider en **duo ★** ou de l'envoyer sur
  la platine libre (« **CHARGER LE DUO → A & B** » si les deux platines sont vides).
- **Édition manuelle des tags** : modale *Venezia 1889* pour corriger **Titre, Artiste, Genre**
  (suggestions : Pop, Rock, House, Electro, Synthpop, Hip-Hop, R&B, Funk, OST / Cinéma, Trance),
  **BPM** (plage 40–240, boutons **÷2 / ×2**), **Clé Camelot** (select 24 clés avec équivalent
  tonal) et option **« Écrire aussi dans les tags du fichier audio »** (désactivée pour les `.wav`,
  non supportés par ID3). La sauvegarde est atomique en SQLite ; platines, scores et Oracle se
  recalculent instantanément.
- **Onglet 🌐 RADAR WEB — découverte 30 s** : dès que le **meilleur match local est < 80 %** (ou
  catalogue **< 15 titres**), l'application interroge **Deezer** (recherche, puis BPM réel,
  pochette et flux MP3 **30 s**), complète la tonalité via MusicBrainz/AcousticBrainz et score
  chaque candidat au **barème 50/35/15** avec filtrage **≥ 75 %** (au plus **6 candidats**, cache
  15 min, hors-ligne ⇒ liste vide sans erreur). Chaque candidat affiche le badge
  **« 🌐 WEB • 30S »**, une **pré-écoute casque**, un bouton **« ★ À ACQUÉRIR »** (Wishlist SQLite)
  et **« 📂 LIER FICHIER »** pour importer la version locale et la charger sur la platine libre.
- **Pistes Ponts locales** : si l'écart harmonique dépasse **2 quintes** ou rythmique **8 %**,
  l'Oracle propose en priorité des pistes PONT issues de la Librairie locale (pivot harmonique 55 %
  + palier tempo 35 % + bonus duo 10 %), avec pré-écoute et **→ A / → B** ; repli Deezer conservé.

### 3.3 Roue de Camelot & Oracle Acoustique

La console centrale est le cerveau du mixage. Sa **Roue de Camelot** est un cercle des quintes en
notation **1A–12B** : deux aiguilles (Émeraude = Deck A, Bleu = Deck B) pointent la clé de chaque
piste et une **aiguille dorée centrale** matérialise la modulation. Le **schéma 03** ci-dessous
rappelle les trois règles de lecture utilisées par toute l'application.

![Schéma 03 — Roue de Camelot : SAME CASE, ±1 quinte, relative A ↔ B](exports/diagrams/03_roue_camelot.png)

> ✦ **Clé Camelot (notation 1A–12B)** : un classement des tonalités sur un cercle de **24 cases**
> (12 numéros × modes A mineur / B majeur). Deux pistes **voisines** sur la roue se mélangent
> bien : elles partagent des accords communs. Règles : **SAME CASE** (même case, 100 % compatible),
> **±1 quinte** (transition douce, un cran), **relative A ↔ B** (même numéro, modes majeur/mineur),
> autres écarts ⇒ transition courte ou correction tonale minimale.

> ✦ **BPM (Battements Par Minute)** : mesure du tempo, c'est-à-dire le nombre de temps (battements)
> par minute. Un morceau à **120 BPM** a deux battements par seconde. Pour superposer deux pistes,
> on normalise l'octave de tempo (ratios **1:1**, **2:1**, **1:2** — ex. 70 ↔ 140 BPM) puis on
> aligne les platines sur un tempo maître continu.

- **Affinité harmonique** : pourcentage calculé selon la proximité sur la roue ; deux pistes
  compatibles partagent des accords communs et se mélangent sans dissonance.
- **Oracle Acoustique** : **conseils de mixage chiffrés** (fréquences en Hz, gains en dB, écarts en
  BPM, décalages en ms, longueurs en mesures) pour réussir un enchaînement — ex. : creux médium du
  stem `other` à une fréquence cible, passe-haut 140 Hz, ouverture d'une niche vocale.
- **Pont de clé (Bridge Finder)** : recherche **Deezer** des pistes « ponts » entre deux clés,
  avec **pré-écoute 30 s** (repli multi-sources).
- **Crossfader Master** : glissière centrale **à puissance égale** (gauche = 100 % Deck A, droite =
  100 % Deck B, centre 50/50 sans coupure de volume) ; rampe de micro-LEDs émeraude vers A, bleu
  vers B, **Or 50/50** au centre.

### 3.4 Atelier Beatgrid, Profil OST × Vocal & IA Chef d'Orchestre

L'Atelier Beatgrid est l'onglet central de la synchronisation fine et du mashup de deux pistes :

- **Double forme d'onde superposée 3 bandes (60 fps)** : piste A (émeraude) et piste B (bleu) en
  parallèle autour d'une **aiguille dorée** de lecture. Rendu **Canvas 2D** haute densité en
  **waveform miroir** : barres fines symétriques autour de l'axe horizontal avec contraste dynamique
  — **Basses en cuivre** au centre, **Voix/Mélodie vert/bleu** au milieu, **Aigus en or clair** aux
  pointes. Rubans agrandis à 200 px, télémétrie à ~44-60 px, scaling `devicePixelRatio` auto.
- **2 pistes télémétriques `TEMPO / CLÉS`** : bandes compactes traversées par la même aiguille.
  **TEMPO** : courbe du tempo local (normalisé `0.75× ≤ local ≤ 1.35×`) + valeur BPM instantanée et
  halo ambré au-delà de **±0.5 BPM**. **CLÉS** : blocs segmentés de clés Camelot (`2A`, `8A`,
  `4B`…) par phrase, avec surlignage cuivré en cas de **clash** harmonique entre A et B.
- **Édition de grille** : **Caler Temps 1** (ancrage du downbeat), **décalage fin ±10 ms**,
  correcteur d'octave **÷2 / ×2**, offset courant affiché (`+0 ms` / `+15 ms`) ; **Vernier de
  phase** (réglage fin en ms avec % de verrouillage) ; statut **RYTHME VERROUILLÉ ✓** seulement si
  les 2 platines sont chargées **et** `|ΔBPM| ≤ 0.2`.
- **Repères de phrasé & lecture** : traits dorés chaque 4 mesures numérotés (**M1, M5, M9…**),
  indicateur **◄ Passé / À venir ►**, cible d'édition **GRILLE : PLATINE A | PLATINE B** avec
  waveform ciblée illuminée.
- **Hot Cues & Auto-Loop** : **4 Hot Cues** par platine (**INTRO, DROP, ACAP, OUTRO**) dédoublés
  par canaux ; **Auto-Loop Roll quantifié** de **1/2 à 16 temps** calé sur la grille
  (`T_beat = 60 / BPM`) avec marqueurs **▲ IN / OUT ▲**.
- **Pupitre horloger** : touches mécaniques à trois gabarits : **hero** `AUTO-MASHUP 1‑CLIC`
  (progression `ÉTAPE i/5` + `Annuler`), **secondary** (`ALIGNER TEMPO & PHASE`, `LANCER/PAUSE
  A+B`), **ghost** (`RETOUR CALAGE`, `RESET STEMS`, `AUTO VOIX`, `INST → VOIX`, `RELAIS`).
  `LANCER A + B` démarre les deux platines dans le même tick ; `RETOUR CALAGE` rejoue la transition
  depuis les positions mémorisées.
- **Mode `CLUB` vs `PROFIL OST × VOCAL`** : la bascule `[CLUB | OST]` choisit la recette. En mode
  **OST**, l'AUTO-MASHUP associe une **bande originale instrumentale** à un **vocal pop/ballade**
  par **ancrage de climax** : l'algorithme repère la zone calme de l'OST, son **climax orchestral**
  (percussions épiques/cuivres), le couplet et le refrain du vocal, puis **rétro-cale l'entrée de la
  voix** pour que son refrain tombe **pile sur le climax** (`▼ ENTRÉE VOIX`, `★ CLIMAX OST`, zone
  ambrée de montée). Pendant la lecture, le **Dynamic Orchestral Ducking** creuse un filtre
  `peaking` à **1 800 Hz** (jusqu'à **−3,5 dB**) au rythme des phrases chantées, puis restitue
  l'ampleur des cordes entre les phrases. Le profil bascule **automatiquement en OST** quand le
  genre du fichier contient `ost`, `cinéma`/`cinema`, `soundtrack` ou `score` (détection par mot,
  sans faux positifs) — le DJ conserve toujours la main (`[CLUB | OST]` manuel prioritaire).
  **Le schéma 05** ci-dessous montre la timeline de principe : entrée du socle rythmique, montée
  orchestrale, entrée vocale calée sur le climax, fenêtres `THÈME OST SOLO` et outro nue.

![Schéma 05 — Timeline du mashup OST × Vocal : intro, climax, fenêtres de respiration](exports/diagrams/05_ost_mashup_timeline.png)

- **IA Chef d'Orchestre — orchestration sous partition JSON** : l'Atelier peut charger une
  **`MashupArrangementScore`** (JSON : titre, tempo maître, rôles EQ/ducking, stems par mesures,
  repères **`M{bar} • {label}`**) et l'**EXÉCUTER** : les deux platines démarrent simultanément dans
  le geste utilisateur, la position maîtresse est convertie en `currentBar` à 60 fps et les
  changements de stems sont appliqués en fondu doux (40–60 ms). Tout geste manuel du DJ interrompt
  l'automatisation sans couper le son.
- **IA embarquée 100 % hors-ligne (`llama-cpp-2` + LoRA)** : un modèle de langage local optionnel
  (~1,9 Go, `qwen2.5-coder-3b-instruct-q4_k_m.gguf`) téléchargé **une seule fois** au choix explicite
  de l'utilisateur. La génération interroge la base (`mashup_rules` actives + **2 partitions
  notées les plus proches** = apprentissage contextuel) et produit un JSON prêt à exécuter.
  `GÉNÉRER IA` importe la partition en un clic ; `SAUVER` note la partition (1..5 étoiles) ;
  `EXPORT LORA (.JSONL)` exporte le jeu d'entraînement (`rating ≥ 4`).
- **Genre-Flip Hymnes Rock/Pop × Beat Hip-Hop/Boom-Bap** : une piste **Hip-Hop/Boom-Bap** (Rap,
  Trap, Drill, R&B) + une piste **Rock/Pop** → la platine Hip-Hop devient le **socle rythmique**
  (drums + bass + other, jamais coupés), la platine Rock/Pop porte la **voix seule** sur les deux
  premiers tiers (refrain 1 épuré). Tempo maître verrouillé sur la **pulsation binaire** du groove
  (Key Lock `preservesPitch`) ; **entrée vocale au temps 1 de la M9** après 8 mesures d'intro beat
  seul ; **Vocal Pocket** pendant le chant (passe-haut 115 Hz sur `vocals` + creux −3,5 dB @ 2 kHz
  Q 1,2 sur le `other` rythmique) ; **climax hybride à M47** (réouverture du `other` vocal) et
  **outro beat seul** de 4 à 8 mesures à partir de M55.
- **Archétypes IA validés par analyse audio** : l'IA Chef d'Orchestre embarque `genre-flip-rock-hiphop`
  (*The Final Countdown* × *Boom-Bap*, 118 BPM / clé `11A` — entrée voix M9, climax M47, notché
  2 kHz) et `funk80s-electro-house` (*Ghostbusters* × *Electro-House*, 125 BPM / clé `5A` — break
  harmonique `other` seul M17–M24, Drop 1, Drop 2 Climax M57, outro électro M89, notché 2,1 kHz)
  comme règles SQLite + partitions de référence.
- **Archétype Freestyle/Pop 80s × Progressive House** : `freestyle80s-progressive-house`
  (*Shannon — Let the Music Play* × *Festival House*, 128 BPM / clé `6A`) — intro & thème 24 mes,
  breakdown `other` seul aux couplets M25/M79, drops pleins aux refrains M47/M97, solos lead sans
  voix M63/M113, outro DJ.
- **Archétype Indie/Synth-Pop × Nu-Disco (Retime 120 BPM)** : `indiepop-nudisco-retime`
  (*Harry Styles — As It Was* × *Funk-Pop Orchestral*, 120 BPM / clé `11A`) — intro 4 mes,
  couplet M5, refrain 1 cordes disco M19, solo cordes & cuivres sans voix 8 mes M28–M35, pont &
  climax M59, outro guitare claire 8 mes M85 ; vocaux rapides 160–180 BPM recalés en Key Lock.
- **Archétype Disco Symphonique 70s × Chanson narrative** : `disco70s-vocal-counterpoint`
  (*Alain Souchon — Carrément méchant* × *Gloria Gaynor & Bee Gees*, 117 BPM / clé `8A`) — intro
  8 mes, couplets & refrains `M9–M48`, solo cuivres & cordes sans voix `M49`, pont vocal hook en
  contrepoint sur la platine Disco `M65`, climax deux voix `M73`, outro fondu `M97`.
- **Archétype Megamix Pop-Rock à relais vocaux** : `megamix-poprock-vocal-relay`
  (*Hanson — MMMBop* × *Lady Gaga — Alejandro*, 105 BPM / clés `11B`/`11A`) — intro atmosphérique
  `M1`, groove mid-tempo `M9`, relais vocaux alternés A/B `M17`/`M25`/`M41`, break rythmique sans
  chant `M71`, climax appel-réponse deux voix `M87`, outro `M103` ; **12 règles SQLite /
  14 partitions d'amorçage** embarquées.
- **Archétype Hip-Hop/Funk-Rap 90s × Funk-Pop 80s (appel-réponse)** :
  `hiphop90s-funk80s-call-response` (*Will Smith — Men in Black* × *Ray Parker Jr. — Ghostbusters*,
  108 BPM / clé `4A`) — groove `M1`, refrain croisé appel-réponse B+A `M9`, couplets rap de A seuls
  `M25`, pont `M65`, break chorégraphique `M73`, coda duel final `M81`.
- **Archétype Pop-Rock 80s × Funk-Pop 80s (duet, dernier)** : `poprock80s-funk80s-movie-duet`
  (*Ray Parker Jr. — Ghostbusters* × *Huey Lewis & The News — The Power of Love*, 120 BPM / clé
  `5A`) — intro groove + hook shout `M1`, couplet 1 Pop-Rock isolé `M9`, break hooks vocaux A
  `M25`, refrains appel-réponse A+B `M33`, solo guitare croisé `B.other` `M65`, climax duel final
  `M81`, outro fondu `M105` ; **13 règles SQLite / 15 partitions d'amorçage** embarquées.

### 3.5 Stems IA, Rack FX 3 slots, Mix Live & Auto-Mix

- **Console Stems IA bidirectionnelle** : chaque platine peut être **séparée en 4 stems** —
  `Vocals`, `Drums`, `Bass`, `Other` — via un moteur **HTDemucs** exécuté localement (session
  ONNX). La console centrale affiche les 4 pistes, permet de **muter/ajuster chaque stem en direct**
  (fondu 40-60 ms, relance automatique de tout stem audible) et expose la **télémétrie** calculée
  (BPM haute précision du stem `drums`, clé Camelot du mix harmonique, activité vocale,
  encombrement médium).
- **Rack FX — 3 slots d'effets par canal** (module `RACK FX`) : chaque platine possède un sous-graphe
  d'effets inséré entre la sortie canal et l'analyseur, avec contrôle **dry/wet** :
  - **SLOT 01 — Filtre résonant** : filtre résonant (mode LPF/HPF, coupure 40–16 000 Hz, résonance).
  - **SLOT 02 — Saturation & Flanger** : distorsion « **LAMPE CHAUDE** » (courbe tanh) et **FLANGER**
    (LFO sur ligne de délai courte, profondeur de modulation).
  - **SLOT 03 — Écho Sync BPM & Réverb** : délai **synchronisé au BPM** (subdivisions 1/4, 1/2,
    3/4, 1 T), **plancher 110 ms anti-slapback**, réverbération et **FIN D'ÉCHO** (taille de queue).
  - **Enregistrement .WAV** : bandeau d'enregistrement du flux traité (**44,1 kHz / 16 bits**) avec
    export `RACKFX_<canal>_<date>[_P<n>].wav` et envoi optionnel vers un pad du Mix Live.
- **Module Mix Live** (vue d'accueil en 2 colonnes asymétriques 55/45 %) :
  - **Playlist Harmonique Automatique** : enchaînement proposé en **clés compatibles** issu de la
    Librairie (une cartouche guide « En préparation » à chaque étape).
  - **Mini-Rack FX & Grille 8 Pads Sampler** : 8 pads à **déclenchement quantifié**, alimentés par
    les captures du Rack FX ou des tranches vocales nettoyées.
- **Auto-Mix (Crossfader assisté & Bass-Swap automatique)** : bloc horlogère au-dessus du
  Crossfader — sélecteur **8 MES / 16 MES**, bouton directionnel (**⇄ AUTO-MIX → B** côté A,
  **⇄ AUTO-MIX → A** côté B), **STOP** et jauge de progression. L'AUTO-MIX calcule
  **T = bars × 4 × 60 / BPM effectif** puis, à 60 fps : déplacement du crossfader vers la cible,
  **Bass-Swap** progressif sur les LOW EQ 120 Hz (grave sortant → −20 dB à mi-parcours, grave
  entrant → 0,0 dB) et **glissement du pitch** de la platine entrante vers le tempo maître
  (1re moitié) si l'écart ≤ 6 %. Toute saisie manuelle du crossfader ou d'un LOW EQ annule
  immédiatement l'auto-mix.

---

## 4. Architecture Technique & Contrats d'Interface

### 4.1 Moteur d'analyse musicale Rust (`audio.rs`)

L'analyse est lancée **hors du thread principal IPC** (tâche dédiée `spawn_blocking`) pour ne jamais
bloquer l'interface.

| Étape | Technique détaillée |
|---|---|
| **Décodage** | Symphonia décode tout format supporté, réduit en **mono 48 kHz** (mélange des canaux gauche/droit en un seul). |
| **Temps d'analyse (BPM)** | FFT **4096** sur 48 kHz + hop **1024** ; rééchantillonnage 8 kHz → **STFT** → onsets sub-basses kick (40–126 Hz) → **peigne gaussien continu** multi-fenêtres (10 s, filtré < 35 % médiane) avec **coarse-to-fine** (scan [75–155] pas 1,0 puis 0,1), **rejet des sous-harmoniques 2/3** et **normalisation par densité** (score par battement théorique) — un peigne à 98 BPM n'a aucun avantage sur 91 BPM. |
| **Tonalité (Camelot)** | **HPCP** 36 bacs/octave (bande 90–1400 Hz) replié en 12 classes **par division**, accordage fin ±20 cents, profils normalisés **Z-score** (KS + Temperley + Shaath), pondération par l'énergie harmonique, arbitrage Majeur/Mineur (tierce +3/+4) + **ancrage de tonique par la basse** (55 Hz–). Résultat : code Camelot `1A`–`12B` + **confiance [0,1]**. |
| **Arbitrage hybride** | Clé DSP locale recoupée avec **AcousticBrainz / MusicBrainz** : consensus, voisinage ou divergence → clé arbitrée + indicateur d'origine. |
| **Segmentation 4 mesures** | Segments ~4 s (hop 50 %) : **RMS 3 bandes** (<120 Hz / 120–4000 Hz / >4 kHz), tempo local, clé locale — alimente la sculpture 3 bandes et les calques TEMPO/CLÉS. |
| **Pochette** | Extraite des métadonnées embarquées (`lofty`), sinon fallback API musicale. |
| **Télémétrie HTDemucs** | Analyse des 4 WAV : **BPM haute précision sur `drums`** isolé (si énergie > 0,01), **clé Camelot sur `0.70×other + 0.30×bass`** (sans percussions ni voix), `vocal_activity_ratio` et `mid_congestion_score` (1–3 kHz). Métriques persistées dans `stems_meta.json` et **rétro-alimentées** à la base sauf si le DJ a verrouillé ses tags. Sauts BPM non-binaires (×1,25 / ×1,33) rejetés — seuls le BPM de référence ou ses octaves ×2/÷2 (±8 %) sont acceptés. |

> ✦ **STFT** : *Short-Time Fourier Transform*, « transformée de Fourier à court terme ». Elle
> découpe le signal en courtes fenêtres temporelles et calcule les fréquences contenues dans
> chacune — le son devient une « image » (temps × fréquence).

> ✦ **HPCP** : *Harmonic Pitch Class Profile*, un profil harmonique qui compte l'énergie de chaque
> note dans la piste, utilisé pour décider de la tonalité.

> ✦ **Stems HTDemucs** : « stems » = pistes séparées d'un même morceau (voix, batterie, basse,
> reste). HTDemucs est un réseau de séparation de sources exécuté **localement** via ONNX, qui
> produit 4 fichiers `.wav` réutilisables en direct.

### 4.2 Chaîne nodale WebAudio 60 fps (`player.ts`)

Chaque platine possède sa propre instance du moteur de lecture (un canal audio isolé).

- **Chargement sécurisé** : le frontend demande les **octets bruts** du fichier à Rust
  (`read_audio_file_bytes`) puis les charge en **URL `blob:`**. Cette astuce évite le blocage CORS
  de la WebView sur le protocole `asset://`. L'URL est **révoquée** (`URL.revokeObjectURL`) à
  l'éjection ou au rechargement (zéro fuite mémoire).
- **Routage nodal** (schéma 04) : chaque canal enchaîne une source audio, les filtres d'égalisation
  **LOW (lowshelf 120 Hz)** puis **HIGH (highshelf 3,2 kHz)**, le filtre médium **MID (peaking
  900 Hz)** du Smart Filter, un **GainNode** (volume canal × courbe du crossfader à puissance
  égale), l'**AnalyserNode** (mesure temps réel vers les galvanomètres) et la sortie haut-parleurs.
- **Sans clic ni latence** : tout changement de gain/filtre utilise des **rampes temporelles**
  (`setTargetAtTime` / `setValueAtTime`) ; l'`AudioContext` est réveillé au clic sur PLAY (règle des
  navigateurs : le son doit démarrer sur un geste utilisateur).
- **Rendu 60 fps** : l'animation (bobines, galvanomètres, aiguille Beatgrid) est pilotée par
  `requestAnimationFrame`, découplée du cycle de rendu DOM de Svelte.

![Schéma 04 — Chaîne nodale WebAudio complète (source → EQ → gain → analyse → sortie)](exports/diagrams/04_webaudio_chain.png)

> ✦ **Runes Svelte 5** : la nouvelle syntaxe de Svelte pour la réactivité. `$state` déclare une
> variable réactive ; `$derived` calcule une valeur dérivée automatiquement ; `$effect` exécute du
> code quand ses dépendances changent ; `$state.raw` stocke une valeur **sans proxy profond**
> (idéal pour les grands tableaux d'échantillons FFT/forme d'onde, pour rester à 60 fps).

### 4.3 Moteur Stems `AudioBufferSourceNode` & Key Lock

- **Moteur échantillon-précis** : les 4 stems (`Vocals`, `Drums`, `Bass`, `Other`) sont joués par
  **4 `AudioBufferSourceNode`** démarrés au **même instant** (`ctx.currentTime + 0,015`), chacun
  connecté à son propre GainNode puis à la chaîne `lowFilter → highFilter → channelGain →
  analyser → destination`. La synchronisation est **échantillon-précise** — aucune dérive audible,
  recalage de dérive inter-stems < 5 ms.
- **Key Lock natif** : la préservation du timbre est assurée par compensation de hauteur
  `detune = −1200 × log2(rate)` en cents avec `preservesPitch = true` sur les éléments de lecture :
  jusqu'à ±10 % de tempo, **hauteur et clé 100 % d'origine** (zéro effet hélium).
- **Continuité du beatmatch** : dans un mashup automatique, les deux platines restent sur un
  **tempo maître continu** (`effectiveBpmA === effectiveBpmB`, octaves normalisées `1:1 / 2:1 /
  1:2`), l'OST à **1,000** et le vocal plié dans l'octave `[0.75×..1.35×]`, sans jamais ré-ancrer la
  voix en plein couplet : les dérives rythmiques sont absorbées par des **fenêtres de respiration**
  macro (≥ 8 mesures : INTRO, DIALOGUE, THÈME OST SOLO) et des fondus de gain (30-180 ms), jamais
  par un re-seek.
- **États médias verrouillés** : tout stem audiolisible ne reste **jamais muet** — un
  synchroniseur d'état réapplique `muted`/`gain` sur la totalité des éléments à chaque changement
  de volume ou de seek (garde-fou anti-silence total).

### 4.4 Contrats d'interface IPC (Svelte ↔ Rust)

Canal **IPC Tauri 2**. Côté Svelte : `invoke('commande', params)` ; côté Rust : fonctions
`#[tauri::command]` enregistrées dans le gestionnaire global. Convention : payload *camelCase*
à l'aller, *snake_case* au retour.

| Domaine | Commande | Rôle / retour principal |
|---|---|---|
| **Audio & Analyse** | `load_audio_file` | Charge `path` et renvoie **TrackData** : métadonnées, BPM, clé Camelot + confiance, durée, `waveform_peaks`, `key_timeline`, `segments` (RMS/tempo/clé locaux), pochette Data-URL. |
| | `open_audio_file` | Ouvre le sélecteur système filtré (`flac, wav, aiff, mp3, ogg`) ; retourne le chemin ou rien si annulé. |
| | `detect_tempo_camelot` | Depuis `base_bpm`, `pitch_percent` et la clé : recalcule **TempoCamelot** (BPM, clé, libellé, pitch, BPM effectif). |
| | `read_audio_file_bytes` | Renvoie les **octets bruts** du fichier pour l'URL `blob:` du moteur WebAudio. |
| | `read_audio_file_raw` | Variante brute (stream) pour les sons hors lecture régulière. |
| | `exit_app` | Purge les caches puis **ferme proprement** l'application. |
| **Stems IA** | `check_cached_stems` | Vérifie la présence du cache de séparation pour un chemin. |
| | `extract_stems_onnx` | Lance la séparation **HTDemucs (ONNX)** et renvoie les chemins des 4 stems. |
| | `separate_stems` | Exécution complète de la séparation avec progression. |
| | `export_stems_to_folder` | Exporte les 4 `.wav` vers un dossier choisi. |
| | `stems_telemetry` | Analyse des WAV du cache (`reference_bpm` optionnel) : BPM drums, clé Camelot, activité vocale, encombrement médium ; persiste `stems_meta.json`. |
| | `export_training_dataset_jsonl` | Exporte le jeu d'entraînement LoRA (`rating ≥ 4`) en `.JSONL`. |
| **Librairie & Radar Web** | `library_list_tracks` | Toutes les pistes du catalogue, de la plus récente à la plus ancienne. |
| | `library_upsert_track` | Ajoute ou met à jour une piste (idempotent sur chemin ; tags `lofty` + analyse MIR si besoin). |
| | `library_import_folder` | Scan récursif + analyse hors thread ; rapport `found/inserted/updated/failed` et progression émise sur événement. |
| | `library_delete_track` | Retire une piste (et ses duos via cascade). |
| | `library_toggle_duo` | Bascule l'existence d'un duo ★ (paire normalisée). |
| | `library_list_duos` | Liste des duos ★ validés. |
| | `library_update_track_meta` | Édition des 5 métadonnées (titre non vide, BPM [40..240], clé `1A`..`12B`) ; `write_to_file` réécrit aussi les tags embarqués (best-effort). |
| | `library_apply_stems_telemetry` | Rétro-alimente `bpm` + `camelot_key` depuis `stems_meta.json`, sauf tag verrouillé par le DJ. |
| | `library_reanalyze_analysis` | Relance l'analyse MIR d'une piste. |
| | `list_mashup_rules` / `upsert_mashup_rule` | Lecture / écriture des règles de mashup apprises par l'IA. |
| | `save_arrangement_score` / `list_arrangement_scores` / `find_similar_arrangement_scores` | Sauvegarde, liste et recherche des **partitions notées** (apprentissage contextuel). |
| | `search_web_radar_matches` | Radar Web **Deezer** : jusqu'à 6 candidats (30 s, scopés 50/35/15, filtre ≥ 75 %). |
| | `wishlist_list_tracks` / `wishlist_toggle_track` | Lecture / bascule de la **Wishlist RADAR WEB**. |
| | `wishlist_link_local_file` | Importe+analyse le fichier local lié à une entrée Wishlist, prêt à charger. |
| **IA Chef d'Orchestre** | `get_chef_llm_status` | Statut du modèle local (absent / installé / génération en cours). |
| | `set_chef_llm_opt_in` | Acceptation explicite du téléchargement (~1,9 Go, une seule fois). |
| | `install_chef_llm_model` / `uninstall_chef_llm_model` | Installation / suppression du modèle local. |
| | `generate_chef_arrangement_score` | Génère un `MashupArrangementScore` JSON via le modèle + la base locale. |

---

## 5. Assurance Qualité, Packaging Windows & Feuille de Route

### 5.1 Pyramide de tests

La validation d'AlcheMix II s'appuie sur quatre niveaux d'automatisation, du plus fin au plus
global :

1. **Tests unitaires backend Rust** — `cargo test --lib` : décodage, temps BPM (peigne gaussien,
   rejet des sous-harmoniques), tonalité HPCP/Camelot, télémétrie stems, requêtes SQLite de la
   Librairie.
2. **Vérification statique frontend** — `npm run check` (**0 erreur / 0 warning**) : contrôle
   TypeScript strict + Svelte 5 sur l'ensemble des composants et stores.
3. **Tests logiques métier TypeScript** — `node --test` : matcher harmonique (barème 50/35/15),
   courbes du crossfader / AUTO-MIX / Bass-Swap, états Rack FX, plans de mashup OST × Vocal.
4. **Audits DOM Playwright** — application lancée en dev (`localhost:1420`) : audit anti-débordement
   (`scrollHeight <= innerHeight` / `scrollWidth <= innerWidth`), captures de preuve aux résolutions
   **1366×768** et **1920×1080** pour les écrans Platines, Beatgrid, Librairie, Rack FX et Mix Live.

Règle de recette : aucune fonctionnalité n'est déclarée livrée sans sa preuve d'exécution au niveau
concerné (schemas régénérés vérifiés physiquement, builds compilés, JSON de suivi coché).

### 5.2 Packaging Windows : signature & installateur

- **Signature Authenticode** : à chaque release, l'exécutable autonome Windows est signé
  numériquement (certificat officiel si disponible, sinon validation de signature locale) avec
  vérification finale `/pa`.
- **Installateur NSIS multilingue** : `AlcheMix-II-vX.Y.Z-windows-x64-setup.exe` — **5 langues**,
  logo officiel Venezia 1889, et **case optionnelle « IA Chef d'Orchestre »** (modèle local
  ~1,9 Go) décochée par défaut, installable aussi par la modale au premier lancement.
- **Exécutable autonome** : `AlcheMix-II-vX.Y.Z-windows-x64.exe`, sans dépendance externe, livré
  avec les deux moteurs embarqués (analyse MIR + séparation HTDemucs ONNX).

### 5.3 Feuille de route & versions

| Version | Apport principal |
|---|---|
| **v0.1.0** | Socle Tauri 2 + Svelte 5 : deux platines, analyse BPM/Camelot Rust, premier flux WebAudio. |
| **v0.2.0** | Roue de Camelot interactive, Oracle Acoustique, Crossfader Master et AUTO-MIX 8/16 mesures. |
| **v0.3.0** | Atelier Beatgrid : double forme d'onde 3 bandes, calques TEMPO/CLÉS, Hot Cues, Auto-Loop. |
| **v0.4.0** | Librairie SQLite (« matching » 50/35/15, duos ★), Pistes Ponts locales, pré-écoute casque. |
| **v0.5.0** | Séparation **STEMS IA** (HTDemucs local), console Stems bidirectionnelle, profil OST × Vocal. |
| **v0.6.0** | **Rack FX 3 slots** (Filtre résonant, Saturation/Flanger, Écho Sync BPM & Réverb) + enregistrement `.WAV` + Mix Live (8 pads sampler). |
| **v0.7.0** | **IA Chef d'Orchestre** embarquée (`llama-cpp-2` + LoRA, partitions JSON), RADAR WEB 30 s. |
| **v0.7.1** | Correctifs de fiabilité du pipeline AUTO-MASHUP (démarrage simultané A+B, garde-fous anti-silence, ducking orchestral borné), packaging final + signature Authenticode. |
| **Prochaines** | Enchaînements « Mégamix » multi-titres, templates de projet par genre, export MP3 des sets, thèmes alternatifs de la Roue (fréquences au lieu des clés). |

---

*Fin du manuel — AlcheMix II, v0.7.1, charte Venezia 1889. Généré depuis
`docs/MANUEL_ALCHEMIX_II.md` par `python scripts/generate_doc_diagrams.py && node
scripts/build-manual-pdf.mjs`.*