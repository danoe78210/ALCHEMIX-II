# AlcheMix II — Spécifications Vivantes

> **Document vivant.** Cette spécification décrit **ce qui est réellement livré** dans le code.
> Elle n'est pas un journal : chaque fonctionnalité est décrite **une seule fois**, dans sa section
> dédiée. Aucun identifiant de lot, aucun historique par ticket — l'état du travail se lit ici et
> dans le code.

- **Version courante** : **v0.9.0** (voir `CHANGELOG.md`).
- **Format** : Markdown, lisible par tout informaticien débutant.
- **Licence du thème** : identité visuelle *Venezia 1889* (réservée au projet).
- **Stack** : Svelte 5 (SvelteKit + Tailwind CSS) · Rust (Tauri 2) · WebAudio.

---

## 1. Présentation & Architecture Générale

### 1.1 Rôle de l'application

**AlcheMix II** est une console de mixage DJ et un atelier de création de mashups, au style
visuel délibérément **steampunk vénitien 1889** (cassettes photoréalistes, galvanomètres,
roue de Camelot). L'interface occupe **tout l'écran, sans barre de défilement** (`h-screen
overflow-hidden`) : tout doit être visible et utilisable d'un coup d'œil.

L'application comprend **deux platines** (Deck A et Deck B) qui jouent chacune une piste audio,
et une **console centrale** qui aide le DJ à les mélanger en harmonie et en rythme.

### 1.2 Les deux moteurs

AlcheMix II repose sur **deux moteurs**, qui communiquent par un **pont IPC**.

- **Backend Rust (Tauri 2)** : lit le fichier audio sur le disque, le **découpe** et l'**analyse**
  (tempo, tonalité, forme d'onde) puis renvoie les résultats au frontend sous forme de données.
- **Frontend SvelteKit (Svelte 5)** : reçoit les données, **joue le son en temps réel** via
  WebAudio, anime les galvanomètres et affiche toute l'interface.

> **IPC (Inter-Process Communication)** : littéralement « communication entre processus ». C'est
> le canal par lequel le frontend (Svelte, côté WebView) et le backend (Rust, côté système)
> s'échangent des commandes et des données. Côté Svelte on appelle `invoke('commande', …)`, côté
> Rust on déclare `#[tauri::command]`. Voir le tableau complet en **section 3.3**.

### 1.3 Schéma global du flux audio

```
  ┌────────────────────────────────── BACKEND RUST (Tauri 2) ──────────────────────────────────┐
  │  Fichier audio sur le disque                                                              │
  │  (MP3, WAV, FLAC, OGG, AIFF)                                                              │
  │        │  Symphonia décode + réduit en MONO 48 kHz                                          │
  │        ▼                                                                                  │
  │  Analyseur musical (src-tauri/src/audio.rs)                                              │
  │   • BPM (tempo)          → menu de halage de grille                                        │
  │   • Clé Camelot (tonalité) → Roue de Camelot                                               │
  │   • Forme d'onde (pics)   → waveform Beatgrid                                              │
  │   • Segments 4 s (RMS 3 bandes, tempo/clé locaux) → calques TEMPO / CLÉS                   │
  │        │   résultats sérialisés JSON renvoyés via IPC                                      │
  └────────▼────────────────────────────────────────────────────────────────────────────────────┘
           │  invoke('load_audio_file') → { bpm, camelot_key, waveform_peaks, segments, … }
  ┌────────▼────────────────────────────── FRONTEND SVELTEKIT (Svelte 5) ──────────────────────┐
  │  Octets lus via read_audio_file_bytes → URL blob: (sans blocage CORS)                     │
  │        ▼                                                                                  │
  │  Moteur WebAudio (src/lib/audio/player.ts) :                                               │
  │   Source <audio> → Filtre EQ → Gain → Analyseur → Haut-parleurs                             │
  │        │  temps réel, 60 fps                                                              │
  │        ▼                                                                                  │
  │  Interface : platines, galvanomètres, Roue de Camelot, atelier Beatgrid, Crossfader       │
  └─────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Spécifications Fonctionnelles — Ce que l'utilisateur peut faire

### 2.1 Les deux platines : Deck A (Émeraude) & Deck B (Bleu)

Chaque platine reproduit une **cassette analogique photoréaliste** (coque, bobines animées,
vis laiton). Les deux platines sont strictement identiques, hormis la couleur du canal :
**Deck A en émeraude (#10b981)** et **Deck B en bleu électrique (#3b82f6 / #00A3FF)**.

| Fonction | Comportement |
|---|---|
| **Chargement** | Bouton **LOAD** (sélecteur de fichiers système, formats LPCM/compressés) ou **glisser-déposer** sur la cassette ; bouton **EJECT** pour décharger. |
| **Transport** | **PLAY**, **PAUSE**, **STOP**, **REW** / **FFWD** (recul/avance rapide de **±20 s**), **CUE** (pause sur repère). |
| **Compteur ROLL** | Horloge de lecture (écoulé / restant), cliquable, chiffres tabulaires. |
| **Galvanomètre VU** | Aiguille balistique **temps réel** alimentée par les échantillons réels du WebAudio (RMS / Peak en dBFS). |
| **Égaliseur 2 bandes** | Filtres **LOW EQ (120 Hz, graves)** et **HIGH EQ (3.2 kHz, aigus)** avec curseurs analogiques. |
| **Faders** | **Volume canal** (gain) et **Pitch** (vitesse, −8 % à +8 %) en fader doré. Le **Volume** est **centré sur 0.0 dB à 50 %** du rail : moitié gauche = atténuation jusqu'à coupure (−∞), moitié droite = boost jusqu'à +6 dB ; clic de la graduation `0 dB` ou double-clic pour recentrer. Chaque rail (LOW/HIGH EQ, Volume, Pitch, Crossfader) porte une **rampe de micro-LEDs** (centre Or `#edbf7a`, émeraude Deck A / bleu Deck B) et des **repères gradués** (micro-étiquettes `tabular-nums`). |
| **Justesse des notes** | Le Pitch change la **vitesse** sans changer la **tonalité** : `preservesPitch = true`. La clé Camelot reste juste. |
| **Métadonnées & pochette** | Titre (fallback nom de fichier), artiste, album, genre, année, **BPM tagué** et **clé taguée** extraits des tags du fichier via **`lofty`** (ID3v2.3/v2.4, Vorbis, MP4, FLAC, WAV). Genre : index numériques ID3v1 convertis en libellé texte (17 ⇒ Rock, 18 ⇒ Techno…) ; clé taguée normalisée **Camelot 1A–12B**. **Aucune valeur de test** : si un tag est réellement absent, l'interface affiche un tiret discret « — ». Enrichissement complémentaire via **MusicBrainz** et **Cover Art Archive** (+ pochette extraite du fichier ou API musicale en fallback). |
| **Télémétrie Rythme & Clé** | Bloc bas de platine : BPM effectif, clé Camelot + mode, clé standard — aux couleurs du canal. |

#### Matériel Hi-Fi des platines — primitives d'habillage

Les deux platines ne sont plus des surfaces plates : chaque commande est rendue comme une **pièce
usinée** de la console Venezia 1889. Les primitives vivent toutes dans `src/app.css` (aucun token
`--vz-*` nouveau, tous les tons passent par les variables existantes) ou dans un composant dédié :

- **Compteur à rouleaux — `MechanicalCounter.svelte`** : odomètre mécanique de **38 px** de haut
  (hauteur du bouton `ROLL` d'origine), châssis à **fente creusée** (fond `#0a0705`, bordure laiton
  oxydé, ombre interne profonde). Un **tambour par chiffre**, séparés par une **cloison métallique de
  1 px**, chacun coiffé d'un dégradé cylindrique vertical (sombre aux extrémités, lumineux au centre) ;
  la bande de **20 cellules** (deux cycles `0-9`) permet un roulage ascendant `9 → 0`. La bande ne
  reçoit un `translateY` **que si le chiffre change** (les tambours inchangés ne reçoivent aucun
  transform) sur **180 ms** `cubic-bezier(0.22, 1, 0.36, 1)`. Deux-points **statiques et gravés**
  (ombre sombre + liseré clair). API : `$props()` = `{ value = '00:00', accent = 'brass' }`,
  `accent: 'emerald' | 'blue' | 'brass'` — **émeraude** sur Deck A, **bleu** sur Deck B ; rendu
  `role="img"` + `aria-label={value}` ; **aucune dépendance npm**, aucun accès SvelteKit/store.
- **`.vz-piano-well` / `.vz-piano-key` — touches piano-keys** : cuve encastrée de la barre de
  transport (`inline-flex`, `gap: 4px`, `padding: 5px`, double ombre `inset` 2 px / 5 px, lèvre
  laiton `0 1px 0`). Chaque touche est biseautée (tranche `0 3px 0 #241c15`, ombre portée 6–10 px) et
  porte un **cabochon intégré** (`::after`, 5 px) : **éteint au repos**, **allumé** à l'enfoncement.
  L'état enclenché est piloté par **`aria-pressed`** (touche PLAY liée à `deck.transport === 'playing'`)
  ou par `:active` : `translateY(2px)`, ombre interne profonde (`inset 0 4px 9px`), **tranche
  supprimée**, cabochon lumineux de la couleur du canal (`data-channel="a"` → `--vz-ch-a`,
  `data-channel="b"` → `--vz-ch-b`). L'état désactivé (`:disabled` / `aria-disabled`) adoucit le
  relief, réduit l'opacité à **0.62** et éteint le cabochon. Les six touches (REW, FFWD, PLAY, STOP,
  LOAD, EJECT) forment un groupe `role="group"` libellé « Transport Deck A/B » ; la touche LOAD prend
  `deck-key-armed` quand la platine est vide.
- **`.vz-jewel-lamp` — cabochons facettés** : pastille de **14 px** en verre bombé, **8 facettes**
  (`conic-gradient` alternant reflets clairs et ombres) + **reflet ponctuel** haut-gauche + halo
  coloré (`box-shadow` 7 px adouci). La teinte vient de `--lamp`, choisie par attribut :
  `data-tone="emerald"` / `"blue"` / `"copper"`, et `data-on="false"` (ou `.is-off`) rend le **verre
  sombre facetté sans halo** (opacité 0.9). Usage sur chaque platine : châssis, `TAPE A` / `TAPE B`,
  témoin de tête de lecture (`data-on`) et **PEAK** en rouge (`--lamp: #f87171`).
- **`.vz-fader-slot` / `.vz-fader-cap` — faders usinés** : le rail est **fraisé** (bordure
  `--vz-slider-rail-edge`, fond `--vz-slider-rail-bg`, triple ombre `inset`, `cursor: ns-resize`) avec
  des **graduations gravées** en `::before` / `::after` (rainure sombre 1 px + lèvre claire 1 px tous
  les 10 px — jamais un trait continu). Le curseur est un **bloc de laiton usiné**
  (`linear-gradient` `--vz-brass-hi` → `mid` → `lo`, liseré supérieur clair, semelle `0 2px 0`), avec
  **stries de préhension** (knurling `::before`, 8 px) et **hairline de lecture** laiton (`::after`,
  1 px). Les quatre faders (LOW EQ, HIGH EQ, VOLUME CANAL, CADENCE PITCH) conservent leurs handlers
  (`onpointerdown` / `onpointermove` / `onpointerup`, molette, double-clic de recentrage) et passent en
  rail horizontal par `.deck-fader` / `.deck-fader-cap` (`cursor: ew-resize`) ; contrat a11y intact
  (`role="slider"`, `aria-valuemin` / `aria-valuemax` / `aria-valuenow`).
- **`.vz-cassette-door` — trappe cassette** : verre fumé (dégradé `160deg` `#181310` → `#0e0b09`,
  opacité 0.92–0.96), **biseau interne** (`::before`, `inset: 3px`) et **reflet diagonal** (`::after`,
  bande claire à 46 %). L'**enclenchement** est une animation `vz-cassette-latch` de **240 ms**
  (`both`) : la trappe descend de **−5 px** avec `scaleY(0.985)`, touche le fond à 62 %, puis se
  stabilise ; elle est déclenchée par `class:is-latching={doorLatching}` (ou `data-state="latching"`),
  piloté par un `$effect` sur `deck.filePath` avec `clearTimeout` dans `onDestroy`. Micro-sérigraphie
  discrète en bas à droite (« MOTEUR ASSERVI • 2 TÊTES » sur A, « CHRONO-SERVOMOTEUR » sur B).
- **Symétrie A / B** : les deux platines sont identiques à **4 px près** (`B = A − 4`) — 16 ancres
  vérifiées (jewels, tête de lecture, PEAK, compteur, trappe, sérigraphie, transport, 6 touches,
  4 rails, 4 curseurs). Le bloc `<style>` scoped est copié d'une platine à l'autre, **une seule ligne
  diffère** (`--acc: var(--vz-ch-a)` → `var(--vz-ch-b)`). Le layout plein écran est inchangé :
  `h-screen overflow-hidden`, chaque platine en `grid-column: span 3`.
- **`prefers-reduced-motion: reduce`** : toutes les transitions sont coupées (`.vz-piano-key` et son
  `::after`, `.vz-jewel-lamp`, `.vz-fader-cap`, `.vz-cassette-door`, états `:active` /
  `[aria-pressed='true']` / `[data-dragging='true']`), l'animation de trappe est neutralisée
  (`animation: none; transform: none`) et les **rouleaux du compteur** (`.vz-roll-drum`, `.vz-roll-strip`,
  `[data-vz-roll]`) sont **figés** sans translation ; `MechanicalCounter` applique alors le transform
  d'un coup (préférence lue par `matchMedia` + écouteur `change`).

#### Tiroir unique « STEMS IA • SÉPARATION & MIXAGE »

La séparation des stems et le mixage des registres ne sont plus deux cartouches placés de part et
d'autre de la colonne de commandes d'une platine : **une seule trappe horlogère** porte désormais les
deux fenêtres, dans cet ordre et sans rien entre elles.

- **Un seul conteneur, un seul chevron** : le tiroir est titré « STEMS IA • SÉPARATION & MIXAGE » et
  un unique `bind:open={stemsDrawerOpen}` (le chevron de sa façade) ouvre ou referme l'ensemble — la
  barre de stems permanente qui faisait doublon hors tiroir a disparu. Le tiroir est porté par le
  châssis élastique de la platine (`.deck-faders.deck-stem-bank`, la baie Venezia 1889 d'ALC-430) qui
  continue d'absorber la hauteur libre, et son volet se déploie **vers le haut** en superposition :
  la barre de transport ne bouge jamais et `h-screen overflow-hidden` reste tenu. Bordure, halo et
  LED prennent le canal de la platine (émeraude `#10b981` sur A, bleu électrique `#00A3FF` sur B).
- **Sous-bloc « SÉPARATION »** — intitulé gravé à 11 px au filet laiton, comme les autres intitulés de
  la charte : sélecteur de qualité `STD / STUDIO` (`StemQualitySwitch`, ALC-415), bouton d'extraction
  et sa barre de progression (`Extraction …%`), préréglages `ACAPELLA` / `SANS VOIX`, et le repli
  « (vocal only) » (ALC-332) qui n'affiche que **VOIX** et ne propose aucune extraction.
- **Sous-bloc « STEMS EN COURS »** — capot au même filet : les quatre registres `VOIX` / `BATT` /
  `BASSE` / `AUTRE` (`stemKeyRows()`) sertis dans le puits du châssis, leur état annoncé (`PRÊTS` /
  `EN COURS` / `ÉCHEC` / `NON SÉPARÉ` — jamais une barre menteuse), le geste inchangé (clic = mute,
  clic droit / Alt+Clic = solo) et sa légende « Clic = mute · Clic droit = solo ». **Une seule** rangée
  de touches existe pour toute la platine : aucune ne subsiste hors du tiroir.
- **État en miroir du store** : les deux fenêtres lisent `stemsStatus`, `stemsProgress`, `stemMutes`
  et `stemGains` de `mixerStore` — aucune copie locale d'état — et toutes les actions
  (`extractDeckStems`, `setStemPreset`, `hitStem`, `soloStem`) passent par le magasin : ce qui est
  réglé dans le tiroir est exactement ce que reflète la colonne centrale STEMS IA.
- **Symétrie A / B** : les deux platines portent le même tiroir, à l'accent près, et la hauteur du
  panneau reste **verrouillée une seule fois** (`--vz-stems-panel-h: 246px`, `height` / `min-height` /
  `max-height` + `box-sizing: border-box`) — le bas des deux platines reste aligné au pixel, y compris
  quand l'une est en « (vocal only) ». Contrat : `tests/alc431.test.ts` (7 cas).

### 2.2 La Console Centrale — Roue de Camelot & Oracle Acoustique

La console centrale (au milieu) est le cerveau du mixage.

- **Roue de Camelot** : cercle des quintes en notation **1A–12B** (voir encadré). Deux **aiguilles**
  (Émeraude = Deck A, Bleu = Deck B) pointent la clé de chaque piste ; une **aiguille dorée**
  centrale matérialise la modulation.
- **Affinité harmonique** : un pourcentage d'affinité entre les deux pistes est calculé selon la
  proximité sur la roue. Deux pistes compatibles partagent des accords communs et se mélangent
  sans dissonance.
- **Oracle Acoustique** : propose des **conseils de mixage chiffrés** (fréquences en Hz, gains en
  dB, écarts en BPM, en mesures) pour réussir un enchaînement.
- **Pont de clé (Bridge Finder)** : recherche via **Deezer** les pistes « ponts » permettant de
  passer progressivement d'une clé à l'autre, avec **pré-écoute 30 s**.
- **Crossfader Master** : glissière centrale de transition **à puissance égale** entre les deux
  canaux (gauche = 100 % Deck A, droite = 100 % Deck B, au milieu 50/50 sans coupure de volume).
  Sa **rampe de micro-LEDs** éclaire en émeraude vers Deck A, en bleu électrique vers Deck B, et
  en **Or `50/50`** au centre.

> **Clé Camelot (notation 1A–12B)** : un classement des tonalités sur un cercle de 24 cases
> (12 numéros × modes A mineur / B majeur). Deux pistes « voisines » sur la roue se mélangent
> bien ; c'est un repère visuel immédiat pour le DJ.
>
> **BPM (Battements Par Minute)** : mesure du tempo, c.-à-d. le nombre de temps (battements) par
> minute. Un morceau à 120 BPM a deux battements par seconde.

### 2.3 L'Atelier Beatgrid & Mashup

Onglet central dédié à la synchronisation fine et au mashup de deux pistes.

> ALC-351 : cet atelier ne porte plus que la **grille rythmique et le calage** (rubans A/B, zoom,
> ciblage de platine, calage du temps 1 / décalages, Hot Cues, Auto-Loops, alignement tempo &
> phase, transport). Les commandes et bandeaux de **partition** (collage/import JSON, édition
> visuelle, génération IA, lecture de partition, rouleau panoramique) ont migré vers la vue
> **03 • ORGUE** (§2.5).

- **Double forme d'onde superposée** : la piste A (émeraude) et la piste B (bleu) s'affichent en
  parallèle, autour d'une **aiguille dorée centrale** qui marque le temps de lecture.
  - Rendu **Canvas 2D 60 fps** haute densité en **waveform miroir haute définition** : barres fines
    (2 px de large, ~1 px d'écart) **symétriques autour de l'axe horizontal central**, avec contraste
    dynamique (`Math.pow` 1.5) pour faire ressortir chaque kick et pause. **3 couches de l'intérieur
    vers l'extérieur** : Basses **cuivre** au centre, Voix/Mélodie **émeraude (A) / bleu (B)** au
    milieu, Aigus **or clair** aux pointes. Les ondes sont **agrandies (200 px)** et les pistes
    télémétriques à **60 px** ; scaling `devicePixelRatio` auto. Légende des couleurs en **haut du
    cadre** : *Cuivre : Basses • Vert/Bleu : Voix & Mélodie • Or : Aigus*.
- **Rubans Platine A & B — flux lumineux Bézier & dot-matrix (ALC-295)** : sous les barres d'onde, un
  **module pur Canvas 2D** (`src/lib/utils/fluidRibbonRenderer.ts`) habille chaque ruban — **aucun
  WebGL**, aucune dépendance npm, DPR géré par l'appelant. Le module échantillonne l'enveloppe tous
  les **4 px** (`sampleFluidRibbonNodes` : grille X fixe `x = i × step`, moyenne pondérée
  triangulaire 1-2-3-2-1 + proxy basse fréquence) et fixe la demi-hauteur à
  `3 + énergie × 19` px : un **plancher de 3 px** garde le ruban continu sur les **silences**, les
  **pics locaux** (seuil 0.55, maximum strict) deviennent des étincelles.
  - **Contour Bézier + remplissage dégradé Venezia** : contour **fermé** en courbes cubiques
    (tangentes Catmull-Rom ÷6, nez arrondis, **zéro segment droit**), strictement symétrique autour
    de `centerY`, rempli d'un dégradé cœur sombre → **émeraude / cuivre / or** (Platine A) et
    **bleu électrique / cuivre / or** (Platine B), liseré haut + bas 1,5 px et impulsions centrales
    cuivre/or.
  - **Trame dot-matrix clippée** : points 2×2 px espacés de 6 px, **clippés** au contour
    (`save`/`clip`/`restore`) et **ancrés sur `elapsedSeconds`** — la trame défile avec la tête de
    lecture. Guides de sections verticaux + pointillés toutes les **4 mesures** (`4 × beatSec`).
  - **`prefers-reduced-motion`** : neutralise les **halos** (`shadowBlur` jamais posé) et les
    **étincelles** (figées, alpha réduit, sans halo), trame non défilante.
  - **Boucle et DPR** : la **boucle rAF** ne tourne que si **une platine joue** (`anyPlaying`) ;
    au repos un **redessin unique** suffit (zoom, cible GRILLE, calque, position figée, état stems).
    Le **DPR** est réappliqué via **`ResizeObserver`** sur le conteneur + `matchMedia('(resolution:
    …dppx)')` + `resize`, chaque ruban occupant un `<canvas>` `absolute inset-0 z-0` de 115 px
    (`min-h-[110px]`) sous les overlays MESURE / M1-M5-M9 / TEMPO / CLÉS / PLATINE, inchangés.
- **2 pistes télémétriques dédiées** (sous les ondes principales) : deux bandes compactes (~60 px),
  émeraude Platine A / bleu Platine B, traversées par la même aiguille dorée et synchronisées sur le
  zoom (4/8/16 MES) et `elapsedSeconds`. Elles affichent l'analyse selon le **calque choisi** :
  - **TEMPO** : courbe lumineuse de l'évolution du **tempo local** (normalisé dans l'octave du BPM
    global de la platine, `0.75× ≤ local ≤ 1.35×` — supprime les faux 240 BPM) + **valeur BPM
    instantanée** et **halo ambré** là où la dérive dépasse **±0.5 BPM** par rapport au tempo moyen.
  - **CLÉS** : **blocs segmentés de clés Camelot** (2A, 8A, 4B…) par phrase musicale, avec
    **surlignage cuivré** en cas de **clash** harmonique entre A et B.
- Sélecteur **CALQUE [ TEMPO | CLÉS ]** dans la barre d'outils pour basculer d'un calque à l'autre.
- **Repères de phrasé** : les traits dorés (toutes les 4 mesures) portent leur **numéro de mesure**
  (M1, M5, M9…) en haut ; la lecture est indiquée par **◄ Passé / À venir ►** de part et d'autre de
  l'aiguille centrale.
- **Vocabulaire starter-friendly** : cartes **Platine A • Maître / Platine B • Synchro**, bouton
  **Caler Temps 1** (ancrage du temps 1), bandeau **Conseil** d'action contextuel en 1 ligne.
- **Vérité de synchronisation** : le statut n'affiche **RYTHME VERROUILLÉ ✓** que si **les 2 platines
  sont chargées** **et** que leur **tempo effectif est aligné (`|ΔBPM| ≤ 0.2`)** ; sinon **TEMPOS
  NON ALIGNÉS** en ambre. L'infobulle donne l'écart en ms / les BPM effectifs.
- **Vernier de phase** : réglage fin du décalage temporel (ms) avec pourcentage de verrouillage.
- **Édition de grille** : **Caler Temps 1** (poser le temps 1), **décalage fin ±10 ms**, correcteur
  d'octave **÷2 / ×2** (demi-tempo / double-tempo). Le canvas est redessiné **immédiatement** (60 fps,
  même tick) et l'**offset courant** (`+0 ms` / `+15 ms`) est affiché juste à droite de **×2**.
- **Cible d'édition GRILLE : PLATINE A | PLATINE B** (ALC-162) : libellés unifiés (au lieu de
  « Tape A/Tape B ») ; la **waveform ciblée est illuminée** — bordure émeraude (`#10b981`) + halo Platine A,
  ou bordure bleue (`#38bdf8`) + halo Platine B — avec un badge discret **CIBLE GRILLE**. Un **clic sur le
  cadre d'une onde (ou la touche Entrée/Espace)** bascule la cible d'édition sur cette platine.
- **Auto-Loop Roll quantifié** : boucle de **1/2 à 16 temps**, parfaitement calée sur la grille
  (`T_beat = 60 / BPM`), avec marqueurs **▲ IN / OUT ▲**.
- **4 Hot Cues par platine** : repères instantanés **INTRO, DROP, ACAP, OUTRO**, **dédoublés
  visuellement par piste** (Tape A émeraude / Tape B bleu). Poser un repère puis cliquer pour
  rappeler la position dans la piste.
- **ALIGNER TEMPO & PHASE** : cale automatiquement le Deck B sur le Deck A (pitch + position).
- **▶ LANCER A + B / ⏸ PAUSE A + B** (ALC-161) : à droite d'« Aligner Tempo & Phase », un **bouton
  doré** lance **simultanément les deux platines** dans le même tick (positions + `transport`
  synchrones dérivées de `setTransport`/`startPlayer` des decks). Si les tempos/phases ne sont pas
  encore alignés, l'alignement automatique de B sur A est exécuté d'abord ; les positions de départ
  (`startPosA`, `startPosB`) sont mémorisées pour le rappel. Le même bouton bascule en
  **⏸ PAUSE A + B** quand les deux platines jouent.
- **↺ RETOUR CALAGE** (ALC-161) : bouton compact qui met en pause (ou repositionne à la volée) les
  deux platines sur `(startPosA, startPosB)` pour **re-tester la transition en un clic**, autant de
  fois que souhaité.
- **Assistant de transition** (BridgeSuggester) : bandeau d'alerte harmonique + **Smart Filter**
  qui atténue automatiquement les graves/médiums en cas d'incompatibilité de clé pendant le mix.
- **Cartes comparatives** : résumé compact « Tape A • Pivot / Tape B • Récepteur » (BPM, clé),
  positionnées en une rangée dense pour ne pas gaspiller d'espace vertical.
- **Pupitre horloger (ALC-230)** : les boutons du bas sont des **touches mécaniques `VzKey`** à trois
  gabarits — **hero** (la promesse 1-clic : `AUTO-MASHUP 1‑CLIC`, unique à l'écran, avec barre de
  progression `ÉTAPE i/5` + `Annuler` pendant le pipeline et pulse LED « prêt »), **secondary**
  (actions principales : `ALIGNER TEMPO & PHASE`, `LANCER/PAUSE A+B`), **ghost** (actions secondaires
  : `RETOUR CALAGE`, `RESET STEMS`, `AUTO VOIX`, `INST → VOIX`, `RELAIS`). Le **transport** est une
  seule touche à verrouillage **▶ LANCER A + B ⇄ ⏸ PAUSE A + B** (LED or allumée en lecture,
  `aria-pressed`) ; plus aucune touche rouge hors enregistrement. Mise en page **12 colonnes
  alignées** (les deux moitiés partagent les mêmes bordures, aucune rangée ne finit en drapeau) :
  ROW1 **HOT CUES A | B** en pads composés (LED+nom+`mm:ss` tabular + ▶ 32 px couleur canal, états
  vide / posé / rappelé-en lecture), ROW2 **LOOP A/B·TEMPS**, puis les groupes **01 PRÉPARER /
  02 JOUER / 03 MASHUP 1‑CLIC** séparés par des règles gravées. Chaque touche expose **hover,
  enfoncement, verrouillage (LED 6 px), focus clavier et désactivation avec raison** (`title` +
  `aria-describedby`) ; tant qu'une platine manque, l'en-tête du groupe affiche **« REQUIERT A + B »**.
- **Profil OST / Cinéma (ALC-231)** : la micro-bascule **`[CLUB | OST]`** du groupe `03 MASHUP 1‑CLIC`
  choisit le style d'alignement du mashup automatique. En mode **OST**, l'AUTO-MASHUP 1‑CLIC associe
  une **bande originale instrumentale** (James Bond, Hans Zimmer…) à un **vocal pop/ballade** par
  **ancrage de climax** : l'algorithme `computeOstVocalMashupPlan` repère la zone calme de l'OST
  (piano/cordes), son climax orchestral (percussions épiques/cuivres), le couplet et le refrain du
  vocal, puis **rétro-cale l'entrée du vocal** pour que son refrain tombe sur le climax
  (`ostEntrySeconds = max(calmStart, climax − (chorus − verse))`, quantifié au temps fort) ; un repère
  doré **`▼ CLIMAX OST`** s'affiche sur la forme d'onde instrumentale. Pendant la lecture, le
  **Dynamic Orchestral Ducking** creuse un filtre `peaking` à **1 800 Hz** (jusqu'à **−4.5 dB**) sur
  l'OST au rythme des phrases chantées du vocal, puis restitue l'ampleur des cordes entre les phrases.
  Le profil bascule **automatiquement** en `OST` quand l'énergie vocale de la platine instrumentale
  est < 5 % (piste quasi purement instrumentale) ; un tampon `h-screen overflow-hidden` est conservé.
  **Détection automatique par genre (ALC-233)** : si le genre de la platine porteuse contient
  `ost`, `cinéma`/`cinema`, `soundtrack` ou `score` (insensible à la casse, détection « par mot »
  sans faux positifs type `Ghost`), le profil bascule automatiquement en `OST` au chargement d'une
  piste, à l'édition de ses tags ou au lancement de l'AUTO-MASHUP. Le DJ conserve toujours la main :
  chaque clic sur la bascule `[CLUB | OST]` force manuellement le profil (verrou `ostProfileManual`),
  prioritaire sur l'auto-détection tant qu'une nouvelle piste n'est pas chargée ; l'infobulle du
  bouton indique « détecté automatiquement par le genre » ou « choix manuel ».
  **Repères visuels & équilibre vertical (ALC-231)** : rubans waveform A/B réduits à **~115 px** et
  sous-courbes télémétriques à **~44 px** (padding du pupitre resserré) pour que le groupe
  `03 MASHUP 1‑CLIC` (hero `AUTO‑MASHUP 1‑CLIC`, `RECETTE`, `[CLUB | OST]`) soit **100 % visible**
  au-dessus du Crossfader Master (`h-screen overflow-hidden`, rubans toujours ≥ 110 px). En profil
  OST, l'en-tête du ruban porteur affiche le badge ambré **`PROFIL OST • ANCRAGE CLIMAX`**
  (+ **`DUCKING ORCHESTRAL 1.8 kHz ACTIF`** pendant la lecture) et la waveform dessine **`▼ ENTRÉE
  VOIX`** (`ostEntrySeconds`) et **`★ CLIMAX OST`** (`climaxSeconds`), reliés par une **zone ambrée**
  matérialisant la montée orchestrale jusqu'au climax ; le bandeau central affiche un chip
  **`PROFIL OST`**. Alias API `isOstGenre = genreHintsOstCinema` (détection de genre OST).
- **Genre-Flip Hymnes Rock/Pop × Beat Hip-Hop/Boom-Bap (ALC-282)** : une piste Hip-Hop/Boom-Bap
  (Rap, Trap, Drill, R&B) + une piste Rock/Pop → la spécialité **`genre-flip`** s'active
  automatiquement (`resolveMashupSpecialty` / `recommendMashupRecipe`) : la platine **Hip-Hop devient
  le socle rythmique** (drums + bass + other, jamais coupés), la platine **Rock/Pop porte la voix
  seule** (vocals, `other` de la piste vocale mute). Tempo maître verrouillé sur la **pulsation
  binaire** du groove (Key Lock `preservesPitch`, octaves 1:1/2:1/1:2) ; **entrée vocale au temps 1
  de la M9** (8 mesures d'intro beat seul, ancrée sur le downbeat réel de `drums.wav`) ; **Vocal
  Pocket** pendant le chant : passe-haut **115 Hz** sur `vocals` + creux **−3,5 dB @ 2 000 Hz
  (Q = 1,2)** sur le `other` rythmique (`GENRE_FLIP_RULE`) ; dramaturgie : refrain 1 **épuré** (voix
  + beat seul), réouverture du `other` vocal à **M47** (climax hybride, automate
  `startGenreFlipMashup`), **outro beat seul** de 4 à 8 mesures à partir de M55. IA Chef
  d'Orchestre : règle SQLite `genre-flip` + partition bootstrap + `entry_bar = 9`. L'IA Chef
  d'Orchestre embarque aussi les **archétypes validés par analyse audio** (ALC-283) :
  **`genre-flip-rock-hiphop`** (*Europe — The Final Countdown* × *Boom-Bap*, 118,0 BPM / clé `11A`,
  entrée vocale M9, climax hybride M47, notché 2 000 Hz) et **`funk80s-electro-house`**
  (*Ray Parker Jr. — Ghostbusters* × *Electro-House*, 125,0 BPM / clé `5A`, break harmonique
  M17–M24 `other` seul, Drop 1 / Pont / Drop 2 Climax M57, outro M89, notché 2 100 Hz) et
  **`freestyle80s-progressive-house`** (*Shannon — Let the Music Play* × *Progressive House/Festival
  House*, 128,0 BPM / clé `6A` — intro & thème 24 mes, breakdown `other` seul aux couplets M25/M79,
  drops pleins M47/M97, solos lead sans voix M63/M113, outro DJ, notché 2 000 Hz) et
  **`indiepop-nudisco-retime`** (*Harry Styles — As It Was* × *Nu-Disco / Funk-Pop Orchestral*,
  120,0 BPM / clé `11A` — retime Key Lock des vocaux rapides 160–180 BPM ou demi-temps 80–90 PM
  sur 116–124, notché 1 900 Hz pour les refrains avec cordes/cuivres, solo 8 mes sans voix M28,
  outro épurée M85) et
  **`disco70s-vocal-counterpoint`** (*Alain Souchon — Carrément méchant* × *Gloria Gaynor — I Will
  Survive* & *Bee Gees — You Should Be Dancing*, 117,0 BPM / clé `8A` — intro 8 mes, solo cuivres &
  cordes 8 mes sans voix M49, pont vocal hook en contrepoint sur la platine Disco M65, climax deux
  voix M73, outro fondu M97, notché 1 950 Hz) et
  **`megamix-poprock-vocal-relay`** (*Hanson — MMMBop* × *Lady Gaga — Alejandro*, 105,0 BPM / clés
  `11B` / `11A` — introduit par relais vocaux alternés A/B sur le groove mid-tempo, break rythmique
  sans chant M71, climax appel-réponse deux voix M87, notché 2 050 Hz) et
  **`hiphop90s-funk80s-call-response`** (*Will Smith — Men in Black* × *Ray Parker Jr. —
  Ghostbusters*, 108,0 BPM / clé `4A` — refrain croisé appel-réponse B+A M9, couplets rap de A seuls
  M25 (vocal B coupé), pont vocal croisé M65, break chorégraphique M73, coda duel final M81,
  notché 2 000 Hz) et
  **`poprock80s-funk80s-movie-duet`** (*Ray Parker Jr. — Ghostbusters* × *Huey Lewis & The News —
  The Power of Love*, 120,0 BPM / clé `5A` — intro groove + hook shout M1, couplet 1 Pop-Rock isolé
  M9, break hooks vocaux A M25, refrains appel-réponse A+B M33, solo guitare croisé `B.other` M65,
  climax duel final M81, outro fondu M105, notché 1 900 Hz) — soit
  **26 règles `mashup_rules` et 28 partitions d'amorçage** (`bootstrap_scores.json`) embarquées
  dans le cerveau de l'IA.
- **Genre-Flip mid-tempo × Pont caméo vocal (ALC-393, 100–115 BPM)** : deux platines chantées dont les
  tempos tiennent dans **100–115 BPM** avec un écart **≤ 4 %** et dont les clés Camelot sont
  **identiques (0 pas)** ou **relatives (A ↔ B)** → spécialité **`vocal-cameo-midtempo`**
  (`evaluateVocalCameoCompatibility`) : Platine A = socle rythmique et harmonique complet
  (drums + bass + other), Platine B = voix principale exclusive (vocals seul). **Vocal Pocket** :
  passe-haut **115 Hz** sur `vocals` + ducking **−3,5 dB @ 1 850 Hz (Q = 1,2)** sur `A.other`
  pendant les refrains denses en cordes/cuivres. **Bridge Vocal Swap** (`computeVocalCameoPlan`) :
  intro instrumentale M1–M8, deux cycles Couplet 16 / Refrain 8 avec `B.vocals` (M9–M56),
  transition M57–M64, pont contrasté de 16 mesures par **`A.vocals` seule** (M65–M80, zéro
  chevauchement), double refrain climax de 16 mesures avec `B.vocals` (M81–M96), outro instrumentale
  de 8–10 mesures (M97–M106) ; automate `startVocalCameoMashup` (Key Lock `preservesPitch`).
- **Ambient-to-Drop & breaks instrumentaux sombres (ALC-394, 98–108 BPM)** : une voix aérienne
  (Dream-Pop / Indie, `vocals ≥ 0,25`) sur un socle Electro-Rock / Synthwave, **harmonie mineure
  stricte** (même clé 0 pas ou relative `A ↔ B`, socle en mode mineur `*A`) et écart de tempo
  **≤ 4 %** → spécialité **`ambient-downtempo-dub-breaks`** (`evaluateAmbientDropCompatibility`) :
  Platine A = socle filtré (drums + bass + other, `vocals` jamais ouverte), Platine B = voix seule.
  **Vocal Pocket & Espace** : passe-haut **120 Hz** sur `B.vocals` + creux **−4,0 dB @ 2 100 Hz
  (Q = 1,3)** sur `A.other` pendant les couplets. **Dramaturgie** (`computeAmbientDropPlan`) :
  prologue d'ambiance filtrée de 8 mesures sans batterie (`other` seul, LPF 1 200 Hz / 16 temps,
  M1–M8), **drop simultané** beat + voix à **M9**, couplets de 12 mesures séparés d'interludes
  instrumentaux de 8 mesures (basse + batterie), **grand break instrumental de 16 mesures**
  (M41–M56) sans texte, outro filtrée de 16 mesures maximum (jamais > 24, LPF 900 Hz) ; automate
  `startAmbientDropMashup` appliquant la partition section par section.
- **Jazz-Funk cuivré × Pop-Rock 80s (ALC-395, 100–108 BPM, mode majeur)** : une voix Pop-Rock
  chorale (`vocals ≥ 0,25`) sur un socle Jazz-Funk / Acid-Jazz organique, **harmonie MAJEURE
  stricte** (même clé 0 pas ou relative `A ↔ B`, socle en mode majeur `*B`) et écart de tempo
  **≤ 4 %** → spécialité **`jazzfunk-brass-pop-groove`** (`evaluateJazzfunkBrassCompatibility`) :
  Platine A = socle (drums + bass + other, `vocals` jamais ouverte), Platine B = voix seule.
  **Vocal Pocket Cuivres** : passe-haut **120 Hz** sur `B.vocals` + creux **−3,5 dB @ 2 200 Hz
  (Q = 1,3)** sur `A.other` pendant les couplets. **Sparse Verse & Brass Breaks**
  (`computeJazzfunkBrassPlan`) : intro de groove progressif 8 mesures (batterie + basse M1–M4, puis
  `other` M5–M8), deux cycles Couplet/Refrain de 16 mesures (M9–M24, M33–M48) entrecoupés
  d'interludes cuivres/flûte **sans voix** de 8 mesures (M25–M32, M49–M56), Couplet 3 + double
  refrain climax de 24 mesures (M57–M80), outro jam cuivrée de 16 mesures (M81–M96, LPF 1 400 Hz /
  rampe 16 temps) ; automate `startJazzfunkBrassMashup` section par section.
- **Post-Punk motorik × voix House / Pop mélancolique (ALC-396, 126–134 BPM, mineur)** : une voix
  continue (`vocals ≥ 0,25`) sur un socle Post-Punk / Coldwave hypnotique, **harmonie MINEURE
  stricte** (même clé 0 pas ou relative `A ↔ B`, socle en mode mineur `*A`) et écart de tempo
  **≤ 5 %** (tolérance élargie) → spécialité **`postpunk-motorik-house-vocal`**
  (`evaluatePostpunkMotorikCompatibility`) : Platine A = socle (drums + bass + other, `vocals` jamais
  ouverte), Platine B = voix seule. **Vocal Pocket** : passe-haut **120 Hz** sur `B.vocals` + creux
  léger **−3,0 dB @ 2 000 Hz (Q = 1,2)** sur `A.other` **pendant tout le chant**. **Continuous
  Motorik & Bass Strip-Down** (`computePostpunkMotorikPlan`) : prologue nappe/guitare filtrée de
  8 mesures (`other` seul, LPF 1 400 Hz / 16 temps), mise en place rythmique 8 mesures (M9–M16),
  couplets et refrains **en continu sans jamais couper la batterie** (M17–M96 : 24 + 24 + 32), outro
  par soustraction de 16 mesures (riff plein M97–M104 puis **basse seule** M105–M112) ; automate
  `startPostpunkMotorikMashup` section par section, voix pré-cuée à M17.
- **Ballade cinématique × hymne Electro-Rock (ALC-397, 102–114 BPM, mineur)** : une voix intense
  (`vocals ≥ 0,25`) sur un socle Cinématique / Electro-Rock dramatique, **harmonie MINEURE stricte**
  (même clé 0 pas ou relative `A ↔ B`, socle mineur `*A`) et écart de tempo **≤ 4 %** → spécialité
  **`cinematic-ballad-anthem-drop`** (`evaluateCinematicBalladCompatibility`) : Platine A = socle
  (drums + bass + other, `vocals` jamais ouverte), Platine B = voix seule. **Vocal Pocket
  Cinématique** : passe-haut **115 Hz** sur `B.vocals` + creux **−3,5 dB @ 1 950 Hz (Q = 1,2)** sur
  `A.other` pendant les **refrains chargés**. **Ballad-to-Anthem Drop**
  (`computeCinematicBalladPlan`) : prologue thème piano/nappe 8 mesures sans batterie (LPF 1 500 Hz /
  16 temps), **couplet 1 vocal en apesanteur sans batterie ni basse** (M9–M20), **explosion anthem au
  refrain 1** (M21–M32), respiration instrumentale sans voix (M33–M40), groove maintenu sur couplet 2
  + refrain 2 (M41–M64) et pont climax / refrain final (M65–M88), puis **coupure nette de la
  batterie** et épilogue nu de 8 mesures sur `other` filtré (M89–M96, LPF 950 Hz) ; automate
  `startCinematicBalladMashup` section par section. Précédence documentée : dans le recouvrement
  102–108 avec l'ambient-drop, c'est l'ambient-drop qui route (règle antérieure), le pont caméo
  primant quand les deux platines chantent.
- **Big Room × Trance breakdown theme-swap (ALC-398, 124–132 BPM, instrumental)** : duo **sans
  voix** (`vocalActivityRatio < 0,12` des deux côtés), **harmonie mineure stricte** (socle `*A`, même
  clé / relative ou **±1 quinte**) et écart de tempo **≤ 7 %** → spécialité
  **`bigroom-trance-breakdown-theme-swap`** (`evaluateBigroomTranceCompatibility`) : Platine A =
  socle Club / Big Room (drums + bass + other), Platine B = **thème mélodique** (`other` seul, preset
  `theme`). **Égalisation** : passe-haut **140 Hz** sur `B.other` + creux **−3,0 dB @ 1 800 Hz
  (Q = 1,2)** sur `A.other` tant que le thème est actif. **Breakdown Theme-Swap**
  (`computeBigroomTrancePlan`) : intro club 16 mesures (M1–M16), **Breakdown 1** (M17–M32) batterie et
  basse du socle coupées, thème B injecté en montée (LPF 1 200 Hz / 16 temps), **Drop 1** (M33–M48)
  où A frappe seul, **Breakdown 2** (M49–M64), **Drop 2** (M65–M80), outro club 16 mesures (M81–M96) ;
  automate `startBigroomTranceMashup` section par section.
- **Duo vocal alterné synth-pop cinématique (ALC-399, 100–110 BPM, mineur, format compact 72 mes)** :
  **deux platines à activité vocale forte** (`vocalActivityRatio ≥ 0,25` des deux côtés) — Platine A =
  socle Synth-Pop / Dark-Pop complet **+ Voix 1** (`A.vocals`), Platine B = **Voix 2 exclusive** ;
  **interdiction absolue** d'activer les deux voix simultanément. **Harmonie mineure stricte** (socle
  `*A`, même clé ou relative `A ↔ B`), écart de tempo **≤ 4 %** → spécialité
  **`bilingual-duet-alternating-synthpop`** (`evaluateDuetAlternatingCompatibility`), routée **avant
  le pont caméo** (fenêtre plus étroite : 100–110 ⊂ 100–115). **Vocal Pocket** : passe-haut **120 Hz
  sur les deux voix** + creux **−3,5 dB @ 2 000 Hz (Q = 1,2)** sur `A.other` pendant les refrains
  denses. **Alternating Duet** (`computeDuetAlternatingPlan`) : intro nappe filtrée 8 mes sans
  batterie (M1–M8), huit prises alternées Couplet 1A (A, 4) → 1B (B, 8) → Refrain 1 (A, 8) →
  Couplet 2A (B, 8) → 2B (A, 4) → Refrain 2 (B, 8) → Refrain 3 (A, 8) → Pont climax (B, 8), puis
  batterie coupée pour un épilogue nu de 8 mes (`A.other` + `A.vocals`, M65–M72) ; automate
  `startDuetAlternatingMashup` fermant **les deux voix avant d'ouvrir la suivante** à chaque relais.
- **Deep / Progressive House hypnotique × vocalises éthérées (ALC-400, 116–124 BPM, mineur)** : une
  couche vocale sans paroles (`vocals ≥ 0,25`) sur un socle Deep / Melodic Progressive House,
  **harmonie mineure stricte** (socle `*A`, même clé / relative ou **±1 quinte**) et écart de tempo
  **≤ 4 %** → spécialité **`deep-progressive-hypnotic-layering`**
  (`evaluateDeepLayeringCompatibility`) : Platine A = socle (drums + bass + other, `vocals` jamais
  ouverte), Platine B = vocalises seules. **Fusion Soyeuse** : passe-haut **130 Hz** sur `B.vocals` +
  creux **doux −2,5 dB @ 2 200 Hz (Q = 1,1)** sur `A.other` tant que les vocalises sont actives —
  pente plus douce que les autres règles pour fondre les deux couches sans coupure. **Slow-Burn
  Layering** (`computeDeepLayeringPlan`, 96 mesures) : intro nappes/orgue filtrés sans batterie 8 mes
  (M1–M8), groove Deep House complet **sans voix** 32 mes (M9–M40), **climax éthéré** 32 mes
  (M41–M72) sans jamais couper la batterie, descente instrumentale 16 mes (M73–M88), outro strip-down
  8 mes sur `other` filtré (M89–M96) ; automate `startDeepLayeringMashup`. Fenêtre 116–124 BPM
  **disjointe** de toutes les autres règles : aucune précédence modifiée.
- **Sophisti-pop / Soul 80s × Synth-pop dance radio groove (ALC-401, 114–120 BPM)** : une voix Soul /
  Sophisti-Pop veloutée (`vocals ≥ 0,25`) sur un socle Synth-Pop / Dance-Pop 80s **continu**,
  harmonie **même clé (0 pas) ou contraste relatif majeur/mineur** (aucune exigence de mode sur le
  socle) et écart de tempo **≤ 4 %** → spécialité **`sophistipop-synthpop80s-radio-groove`**
  (`evaluateSophistipopRadioCompatibility`). **Vocal Pocket** : passe-haut **115 Hz** sur `B.vocals` +
  creux modéré **−3,0 dB @ 2 050 Hz (Q = 1,2)** sur `A.other` pendant les sections chantées
  (brillance des synthés préservée). **Radio Pop-Dance** (`computeSophistipopRadioPlan`, 104 mesures) :
  intro courte 8 mes, Couplet 1 + pré-refrain + refrain 1 sur 40 mes, **unique break hook synthé de
  8 mes sans voix** (M49–M56), Couplet 2 + refrain 2 (24 mes), pont & relance (8 mes), double refrain
  final et sortie douce 16 mes (LPF 1 600 Hz) ; **aucun stem de socle n'est jamais retiré** (le groove
  est ininterrompu) ; automate `startSophistipopRadioMashup`. Précédence : évaluée **après** le
  deep-layering — sur socle mineur à 116–120 BPM, le deep garde la main ; le contraste relatif à socle
  majeur (forme de la partition de référence) va à cette règle.
- **Breakbeat / Trip-Hop × voix Funk-Soul rythmique (ALC-402, 92–102 BPM, mineur)** : une voix
  Funk-Soul très rythmique (`vocals ≥ 0,25`) sur un socle Breakbeat / Hip-Hop organique, **harmonie
  mineure stricte** (socle `*A`, même clé ou relative) et écart de tempo **≤ 4 %** → spécialité
  **`breakbeat-french-funk-soul-groove`** (`evaluateBreakbeatFunkCompatibility`). **Vocal Pocket
  Funk** : passe-haut **115 Hz** sur `B.vocals` + creux **−3,0 dB @ 1 900 Hz (Q = 1,2)** sur `A.other`
  pendant les couplets et refrains (clarté du phrasé syncopé). **Micro-Breaks Percussifs & Pont
  Aéré** (`computeBreakbeatFunkPlan`, 96 mesures) : intro breakbeat 8 mes, trois cycles chantés
  24/20/12 mes, **deux micro-breaks percussifs secs de 4 mesures** (batterie + basse, sans voix),
  **pont aéré** de 8 mesures (batterie + `other` filtré HPF 220 Hz, **sans basse**) au M73–M80,
  refrain final climax et outro groove/piano LPF 1 400 Hz ; automate `startBreakbeatFunkMashup`.
  Précédence : évaluée **avant** l'ambient-drop — dans le recouvrement 98–102 BPM, la règle breakbeat
  prend la main, les deux règles gardant leur partition de référence (97 / 104,5 BPM).
- **Soft-Rock / Pop 80s wall-of-sound × passation finale (ALC-403, 102–112 BPM, majeur)** : **deux**
  titres porteurs d'un refrain chanté fort (`A.vocals` et `B.vocals` ≥ 0,25) sur un socle Soft-Rock /
  Pop-Rock 80s complet, **harmonie majeure stricte** (socle `*B`, même clé ou relative) et écart de
  tempo **≤ 4 %** → spécialité **`softrock80s-wallofsound-finale-handover`**
  (`evaluateSoftrockHandoverCompatibility`). **Vocal Pocket Wall-of-Sound** : passe-haut **115 Hz sur
  les deux voix** + creux **−3,0 dB @ 2 000 Hz (Q = 1,2)** sur `A.other` pendant les sections chantées,
  **zéro chevauchement** entre `A.vocals` et `B.vocals`. **Hook-First & Finale Handover**
  (`computeSoftrockHandoverPlan`, 104 mesures) : ouverture in medias res sur le refrain de B
  (`entryBar = 1`), cycles voix B 32 + 24 mes, **sas instrumental pur** de 8 mes sans aucune voix
  (M65–M72), **passation définitive** à `A.vocals` pour le grand final (M73–M96) et l'outro en fondu
  (M97–M104, LPF 1 500 Hz) ; automate `startSoftrockHandoverMashup` ; archétype `finale-handover`.
  Précédence : évaluée **avant** la paire de genres `pop-rock` et **avant** le duo/caméo — même doctrine
  que le duo alterné (fenêtre 102–112 ⊂ 100–115 + contrainte de mode) ; le cas de référence du pont
  caméo (104 BPM, socle majeur, deux voix fortes) bascule donc vers cette règle, l'arbitrage restant à
  confirmer (voir `.clinerules/27-…`).
- **Funk-Pop 80s × Hip-Hop / Rap 90s — appel-réponse & dance break (ALC-404, 112–120 BPM)** :
  **deux platines chantées** (`A.vocals` en appel-réponse sur les hooks/refrains, `B.vocals` en flow
  rap), **harmonie large** (même clé, quinte voisine ±1 pas, ou relative) et écart de tempo
  **≤ 7 %** → spécialité **`funkpop80s-hiphop90s-hook-duet`** (`evaluateFunkpopHiphopCompatibility`).
  **Garde de genre** : socle repéré Funk/80s côté A, flow Hip-Hop/Rap côté B — c'est elle qui évite que
  la fenêtre large ne capte les paires du duo alterné, du caméo, de la ballade et du deep-layering.
  **Vocal Pocket Rap/Funk** : passe-haut **115 Hz** sur `B.vocals` + creux **−3,5 dB @ 1 950 Hz
  (Q = 1,2)** sur `A.other` **pendant les couplets rap** (intelligibilité du flow).
  **Hook-Substitution & Dance Break** (`computeFunkpopHiphopPlan`, 104 mesures) : intro groove 8 mes,
  hook appel-réponse & refrain 1 (16 mes, deux voix), couplets rap isolés sur groove sec avec
  `A.vocals` coupée (2 × 16 mes), **dance break percussif allégé sans `A.other`** (8 mes, batterie +
  basse + flow), climax 24 mes, outro appel-réponse en chute (LPF 1 500 Hz) ; automate
  `startFunkpopHiphopMashup` ; **archétype `call-response`** (seule famille autorisant deux voix
  simultanées). Évaluée **avant les heuristiques de genre** Pop × Rock / genre-flip / electro-house.
- **Apprentissage contextuel du Chef d'Orchestre (ALC-405)** : le few-shot du message `user` est un
  **hybride garanti** — les partitions utilisateur notées `rating >= 4` (via
  `find_similar_arrangement_scores`) d'abord, complétées jusqu'à **2 exemples** depuis
  `bootstrap_scores.json` (même `specialty`, puis même mode Camelot du socle, puis écart de BPM le plus
  faible). Les **contre-exemples** (`rating <= 2` + `dj_note` non vide, colonne ajoutée de façon
  idempotente à `arrangement_scores`) sont injectés sous `CONTRE-EXEMPLES À ÉVITER` via
  `find_negative_arrangement_notes(specialty, limit)` (priorité à la même `specialty`, puis aux plus
  récentes) ; une **directive secondaire** proche en tempo et en mode accompagne la directive
  principale. Le `SYSTEM_PROMPT` reste **100 % statique** (aucune interpolation) pour préserver le
  **Prompt Caching OpenRouter** : toute donnée variable vit dans le message `user`. La contrainte
  `rampBeats ∈ 0.25..16` y est rappelée explicitement.
- **Lecture audio des deux titres, fiche acoustique & lois physiques (ALC-406)** : le `SYSTEM_PROMPT`
  (toujours **100 % statique**, prompt caching préservé) porte désormais **cinq règles de lecture
  audio** (règles 11 à 15 du Grimoire) — compréhension du vrai style/tempo/mode des **deux** titres
  sans inventer d'habillage « OST », calage de `entryBar`/`sourceStartBar` sur les vraies entrées
  (`firstDrumBar`, `firstVocalBar`, `peakBar`) sans jamais trancher `vocals` au milieu d'un bloc
  chanté, **protection harmonique Camelot** (−3,0 à −3,5 dB @ 1850–2100 Hz Q 1,2 sur écart 0/±1/relatif ;
  **−4,5 dB + coupure totale de `A.other` sous les refrains `B.vocals`** sur +2 quintes ou `clash_risk`),
  **lois physiques absolues** (zéro double basse, zéro collision vocale, zéro bloc redondant, `hpfHz`
  115–130 Hz sur les voix) et dramaturgie de filtres (`rampBeats` 0.25..16, une vraie respiration,
  conclusion par soustraction ou `lpf` progressif). Le message `user` reçoit une **fiche acoustique
  structurée `pairSummary`** calculée côté Rust (`masterBpm`, `bpmDeltaPercent`, `camelotA`/`camelotB`,
  `harmonicRelation` ∈ same | adjacent | relative | energy_boost_plus2 | clash_risk, `harmonicAlert`
  ∈ compatible | `protect_chorus_other` | clash_risk, `targetMashupBars`, et par platine `artist`,
  `title`, `genre`, `bpm`, `camelot`, `firstDrumBar`, `firstVocalBar`, `peakBar`, `vocalDensity` +
  `barEnergyMap` complet, les repères étant **déduits automatiquement** de la carte). `DeckMeta`
  gagne `title`/`artist` **optionnels** (`#[serde(default)]`, contrat IPC additif). Le routage ne
  rabat plus par défaut sur `ost-vocal` un **duo chanté non-OST en mid-tempo lent** (85–97 BPM, cas
  Depeche Mode 89,6 BPM `9B` × The Stranglers 91,6 BPM `11B`) : il part vers `pop-rock` (ou
  `genre-flip-rock-hiphop` si une piste est hip-hop/rap). Enfin `enforce_physical_laws` **assainit**
  toute partition (distante **ou** déterministe) : le grave est retiré de la platine secondaire quand
  `bass` est actif des deux côtés (défaut **M25** du gabarit `ost-vocal`) et tout repère strictement
  redondant (stems **et** crossfader **et** filtres — défaut **M49**) est écarté ; le gabarit
  déterministe ne pose plus `bass` sur `deckB` à ses refrains, qui tissent `B.other` sous
  `filterB hpf 280 Hz` (règle 9).
- **Verrou harmonique strict, gabarit compact & diagnostic de repli (ALC-407)** : le test réel sur
  *Depeche Mode (`8A`, 89,6 BPM) × The Stranglers (`11B`, 91,6 BPM)* — 3 pas sur la roue, donc
  `clash_risk` — a montré que le repli laissait deux `other` superposés et un creux à −3,0 dB. Un
  **`ScoreContext`** (spécialité, `harmonic_alert`, rôles A/B) accompagne désormais
  `enforce_physical_laws`, appliqué à la sortie distante **comme** au repli : sous `clash_risk` ou
  `protect_chorus_other`, **jamais deux `other` superposés** (`other` retiré de la platine vocale),
  `other` **coupé sur la platine d'assise dès que la platine vocale chante** (sur `clash_risk`) ou sur
  les **refrains / climax** (`crossfader >= 0.6` ou dernier tiers de l'arc) sur `protect_chorus_other`
  — `drums` + `bass` seuls sous la voix —, et `eq.duckGainDb` ramené à **−4,5 dB au plus**.
  `instrument_stem_guard` passe **avant** le verrou (sinon la réparation du thème ré-ajoutait ce que le
  verrou venait de couper). Le repli déterministe adopte un **format compact 88–104 mesures**
  (`DETERMINISTIC_MIN_BARS` / `DETERMINISTIC_MAX_BARS`), renseigne **toujours** `archetype` et
  `creativeConcept` (le concept nomme le niveau harmonique) et un titre enrichi
  « Mashup `<clé A>` × `<clé B>` — `<spécialité>` » ; l'arc tient une **seule respiration**, avec intro
  filtrée `lpf` (8 temps), break `lpf` (4 temps) et outro `lpf` progressif (16 temps). Enfin le
  diagnostic de repli devient explicite : une **rampe hors bornes est bornée dans 0.25..=16.0** (la
  partition DeepSeek est conservée au lieu d'être jetée) et tout basculement porte un code stable —
  `api_key_missing`, `timeout`, `http_error_<code>` (via `http_status_of`), `network_error`,
  `empty_response: …`, `truncated_response`, `serde_parse_error: …`, `validation_error: …` —
  journalisé par `eprintln!("[chef_llm] fallback: …")`.
- **Mode Chef d'Orchestre — partitions d'arrangement JSON (ALC-269)** : dans le groupe `03 MASHUP 1‑CLIC`, le
  bouton compact **`content_paste` COLLER PARTITION** lit `navigator.clipboard.readText()` (ou un mini
  champ texte de repli si WebView2 refuse) et charge une **`MashupArrangementScore`** ; une cartouche
  horlogère dorée affiche `score.title`, le repère actif et les commandes **`play_arrow` EXÉCUTER /
  `stop` ARRÊTER / `close`**. `launchArrangementScore` verrouille le tempo maître en octave normalisée
  (`effectiveBpmA === effectiveBpmB`, `preservesPitch`), applique les rôles EQ/ducking de `score.eq`,
  calcule les positions de départ quantifiées sur la grille réelle (`drums.wav` / `firstDownbeatSeconds`,
  `deckA.startBar` / `deckB.entryBar`) puis **démarre les deux platines simultanément** dans le geste
  utilisateur ; une boucle `requestAnimationFrame` (60 fps) convertit la position maîtresse en
  `currentBar` et applique les changements de stems en fondu doux (`setTargetAtTime`, 40–60 ms,
  `syncStemMediaState`). Sur les rubans waveform, chaque repère de la timeline est dessiné comme un
  **trait doré à la mesure `cue.bar`** avec une cartouche compacte **`M{bar} • {label}`**. Tout geste
  manuel du DJ (mute/gain/solo/crossfader) interrompt l'automatisation sans couper l'audio.
- **IA Chef d'Orchestre — moteur distant OpenRouter (ALC-293 ; remplace l'IA locale embarquée ALC-270/ALC-271)** :
  **plus aucun modèle de langage local n'est embarqué ni téléchargé** — `llama-cpp-2`, la feature `chef-llm`,
  le GGUF `qwen2.5-coder-3b-instruct-q4_k_m.gguf` (~1,9 Go) et `ChefAiInstallModal.svelte` ont été retirés.
  La génération appelle l'**API OpenRouter** (`deepseek/deepseek-v4.1-flash` par défaut, champ `model`
  surchargable). **Configuration** : `%LOCALAPPDATA%\AlcheMixII\openrouter_config.json` — clés `apiKey`,
  `model`, `mode` ∈ `openrouter | offline` ; écriture atomique et lecture tolérante (fichier absent ou
  corrompu → valeurs par défaut sans panique, clé jamais journalisée). **Contrat IPC (4 commandes)** :
  `get_chef_ai_config` → `{configured, keyHint, model, mode}` (la clé n'est jamais renvoyée, `keyHint`
  seul est exposé ; `mode` `offline` ⇒ `status: not_configured`) ; `save_chef_ai_config`
  (`{apiKey?, model, mode}`, clé conservée si `apiKey` absent ou vide, `mode` invalide → `InvalidInput`
  sans écriture) ; `test_openrouter_connection` → `{ok, status, model, message}` (`status` ∈ `ok |
  invalid_key | unknown_model | not_configured | network | insufficient_credits | rate_limited |
  http_error`) ; `generate_chef_arrangement_score` (`{deckAMeta, deckBMeta}` → JSON
  `MashupArrangementScore`, contrat de retour inchangé). **Garde-fous conservés** :
  `validate_arrangement_json` (barres **strictement croissantes**, en-tête de partition v1.0) puis
  `instrument_stem_guard` (stem `other` obligatoire et actif sur la platine instrumentale/OST), avant
  l'apposition du champ **racine `source` = `openrouter` | `deterministic-fallback`**. **Repli hors-ligne
  déterministe** : sans clé, en mode `offline`, sur sortie invalide ou sur erreur réseau, la partition est
  produite par `build_deterministic_score` (rules/partitions toujours lues dans `library.db` —
  `mashup_rules` actives + **2 partitions `arrangement_scores` les plus proches** = apprentissage
  contextuel immédiat) et l'UI affiche la source réellement utilisée. Côté Svelte :
  `ChefAiConfigModal.svelte` (clé en `type="password"`, `keyHint` masqué, boutons **TESTER LA CONNEXION**
  et **MODE HORS-LIGNE**), **bouton `auto_awesome` GÉNÉRER IA** branché sur OpenRouter, source affichée.
  **Installateur NSIS** : plus aucun téléchargement GGUF ni case IA optionnelle — `nsis/installer.nsh` est
  réduit à des commentaires ; l'habillage **Venezia 1889** et l'installateur multilingue (FR/EN/ES/DE/IT)
  sont conservés. Le **bouton `auto_awesome` GÉNÉRER IA**
  du Beatgrid l'importe en un clic ; `bookmark_add` SAUVER enregistre la partition notée (1..5 étoiles) pour
  l'apprentissage continu ; `dataset` EXPORT LORA (.JSONL) dans la Librairie exporte le jeu d'entraînement
  (`rating >= 4`).
- **Oracle Créatif IA dans la Librairie (ALC-294)** : le panneau repliable **ORACLE CRÉATIF IA** de
  `LibraryView.svelte` demande au même moteur OpenRouter (`deepseek/deepseek-v4.1-flash`) un **Top 5
  argumenté de duos mashup**. Le frontend pré-sélectionne d'abord une liste **diversifiée et bornée** de
  candidats via `selectOracleCandidates(reference, tracks, duos, 28)` (`mashupMatcher.ts` — référence et
  pistes déjà chargées exclues, duos ★ validés conservés), puis appelle la commande IPC
  **`suggest_creative_mashups`** (`reference: OracleTrackRef`, `candidates: OracleCandidate[]`) qui renvoie
  un **`OracleCreativeResponse`** `{source, model, suggestions}` — chaque `OracleSuggestion` porte
  `trackId`, `category` (`club-safe | genre-flip | narrative | wildcard`), `badgeLabel`, `archetype`,
  `roleRef`, `roleCandidate`, `pitch` et `creativityScore` (0..=100). Le champ racine **`source`** vaut
  **`openrouter`** en succès ou **`deterministic-fallback`** en repli. **Garde-fou anti-hallucination**
  (`sanitize_oracle_suggestions`) : tout `trackId` absent de `candidates` est rejeté, les entrées
  malformées ignorées, les doublons fusionnés au score maximal, les scores bornés et la liste tronquée à
  5 ; une liste vidée déclenche le repli déterministe. **Repli hors-ligne**
  (`build_deterministic_oracle_suggestions`) : sans clé, en mode `offline`, sur échec réseau ou JSON non
  conforme → ordre club-safe → duo validé → genre-flip → narrative → wildcard, puis complément par score
  technique. La clé API n'est jamais dans la réponse (`model` seul est renvoyé) ; `candidates` vide →
  `suggestions: []` sans panique.
  **Fenêtres IA — modale OpenRouter et Oracle Créatif (ALC-297)** : la modale de configuration
  affiche une pastille d'état en direct (`● OPENROUTER ACTIF` émeraude, `● CLÉ REQUISE` ambre,
  `○ MODE HORS-LIGNE` neutre) et un contrôle segmenté `radiogroup` / `radio` à deux choix qui remplace
  l'ancien interrupteur inversé ; son pied propose TESTER LA CONNEXION et, selon l'état, ENREGISTRER &
  FERMER (doré, changements non enregistrés) ou TERMINÉ • FERMER (émeraude) ; textes 12-13 px,
  contrastes ≥ 4.5:1, fermeture par Escape et par clic sur l'arrière-plan. L'Oracle Créatif IA s'ouvre
  désormais dans `OracleCreativeModal.svelte`, grande fenêtre `fixed inset-0 z-50` de
  `min(92vw,960px)` et `max-h 84vh` (fond `#17120f`, bordure laiton), avec en-tête (titre, badge de
  source, piste de référence, RELANCER / CONFIG IA / fermeture), zone centrale scrollable et quatre
  états — chargement, erreur (`RÉESSAYER`, `CONFIGURER OPENROUTER`), vide et liste de duos avec
  « Charger ce duo ». Le panneau repliable de la colonne centrale est supprimé ; le déclencheur
  `ORACLE IA` porte `aria-haspopup="dialog"` et charge le duo via la logique existante.
  **Grimoire DJ, carte énergétique 8 mesures & filtres LPF/HPF (ALC-298)** : le prompt système envoyé à
  OpenRouter est désormais un **Grimoire DJ statique et stable** — lois acoustiques, archétypes de mashup
  et directives de filtres LPF/HPF — avec une **température de 0.3** ; la réponse du modèle commence par
  l'**`archetype`** puis le **`creativeConcept`** (raisonnement musical) **avant** la `timeline`. Le module
  pur **`src/lib/audio/barEnergyMap.ts`** (`computeBarEnergyMap`) découpe la piste par **blocs de 8
  mesures** (plafonné à **24 blocs**), rend des **niveaux 0..100 sans NaN** et attribue les tags
  `silence` / `intro-calme` / `vocal-nu` / `groove-inst` / `couplet-vocal` / `break` / `climax` ; au clic
  **GÉNÉRER IA** du Beatgrid, `barEnergyMap` est calculée pour les **deux platines** et transmise via
  `DeckMeta.barEnergyMap` (**champ optionnel, rétrocompatible `serde(default)`**). Une partition active
  affiche son **`archetype`** et son **`creativeConcept`** (badge `#e0a860`, ligne `#8f8271`,
  `font-mono uppercase tracking-widest`, charte Venezia 1889, `h-screen overflow-hidden`). Les repères
  portent des filtres par platine **`filterA` / `filterB`** (`type: none | hpf | lpf`, `freqHz` borné
  **80..16000**, `rampBeats` borné **0.25..16**) : `validate_arrangement_json` les accepte et les borne
  **sans invalider les partitions sans filtres**, et `player.setArrangementFilter` les exécute réellement
  avec des **rampes douces** (`exponentialRampToValueAtTime`, `rampSec = rampBeats × 60/bpm`) puis
  **revient en bypass neutre** (`allpass`) dès que le type vaut `none`, à la **fin de la partition** ou au
  **STOP**.
  **Désencombrement ergonomique du Beatgrid (ALC-299)** : les deux sous-bandes de télémétrie
  (`COURBE TEMPO` / `COURBE CLÉ`, h-11 chacune) sont **repliées par défaut** — le rail `COURBE` propose
  trois états `MASQUÉE | TEMPO | CLÉ`, ne rend plus aucune sous-bande tant que `MASQUÉE` est actif, et
  re-cliquer l'onglet actif les replie ; les rubans **Platine A** et **Platine B** se retrouvent donc
  visuellement rapprochés et plus hauts (comparaison directe des billes de temps). La ligne séparée du
  gros bouton doré `⇄ INVERSER A ↔ B` est supprimée : l'inversion devient une **touche compacte
  secondaire** (`.venezia-key.vz-key-compact`, h-6, 11 px, texte or `#edbf7a`) intégrée au **bandeau
  central** (`✓ FUSION PARFAITE • CALIBRÉ STEMS` / `⚠ CONFLIT VOIX`), sur une seule ligne fine. Le
  pupitre bas est **scindé en deux onglets** (`.vz-tabs`, `role="tablist"` et deux `role="tabpanel"`
  reliés par `aria-controls` / `aria-labelledby`, h-7, `text-xs`) : **`MASHUP & IA`** (actif par défaut :
  `ALIGNER TEMPO & PHASE`, `▶ LANCER A + B` / `PAUSE`, `AUTO VOIX`, `INST → VOIX`, `RELAIS → B`, puis
  `✦ AUTO-MASHUP 1‑CLIC`, `✦ GÉNÉRER IA`, `COLLER PARTITION`, `CONFIG IA` et la `RECETTE`, avec le
  bandeau de partition active — source `DEEPSEEK V4.1` / `HORS-LIGNE`, `EXÉCUTER`, étoiles, `SAUVER`,
  `✕`, ligne `✦ {archetype}` + `{creativeConcept}`) et **`CUES & LOOPS`** (hot cues A/B, loops A/B,
  puis `◄ −1T`, `+1T ►`, `RETOUR CALAGE`, `RESET STEMS`). **Aucun handler, aucun raccourci clavier et
  aucune logique de store n'est supprimé** : les commandes sont seulement réparties par usage. Enfin,
  **un seul bouton doré plein « Hero » existe à la fois** — `AUTO-MASHUP 1‑CLIC`, ou `EXÉCUTER` lorsqu'une
  partition IA est ouverte ; `⇄ INVERSER` (Beatgrid) et `⇄ AUTO-MIX → A/B` (console centrale,
  `MixerCenter.svelte`) passent en **touche secondaire sombre à bordure laiton oxydé et texte or**, la
  progression AUTO-MIX conservant sa pulsation. `h-screen overflow-hidden`, `tabular-nums` et
  `whitespace-nowrap` sont préservés.
  **Rouleau de Partition panoramique du Chef d'Orchestre (ALC-300)** : sous le pupitre du Beatgrid,
  le panneau **`ArrangementRoll.svelte`** (`flex-1 min-h-[150px]`, cuve `#120d0a`, bordure laiton
  `#4f4539`, micro-graduations dorées haut et bas façon rouleau de partition horloger) donne la vue
  **panoramique du morceau entier**, de `M1` à la fin, sur **deux pistes superposées** (Platine A
  émeraude en haut, Platine B bleu électrique en bas). Son en-tête tient sur une ligne : titre gravé
  `ROULEAU DE PARTITION • VUE PANORAMIQUE`, badge de source `DEEPSEEK V4.1` (or) ou `HORS-LIGNE`
  (ambre, `title` portant le motif de repli), badge `✦ {archetype}`, `{creativeConcept}` complet
  (12,5 px, `#d6c8b8`, 2 lignes maximum avec `title` au survol) et compteur `M<n> / M<total>` — la
  ligne archétype/concept est **retirée du pupitre** pour supprimer le doublon ; sans partition IA
  active, un sous-titre discret annonce « Carte énergétique par blocs de 8 mesures • Cliquez sur
  GÉNÉRER IA pour orchestrer ». **Avant génération**, les blocs de 8 mesures de
  `computeBarEnergyMap` sont dessinés en segments translucides proportionnels à l'énergie, avec un
  filet ambré distinguant les **zones vocales** des zones instrumentales, et un **cadre doré**
  matérialise la fenêtre actuellement zoomée du Beatgrid (4/8/16 mesures centrées sur la mesure
  courante). **Dès qu'une partition est chargée**, chaque chapitre de `score.timeline` devient un
  bloc distinct de `bar` au `bar` suivant, libellé `M<n> • <nom>`, avec les **pilules compactes des
  stems actifs** par platine (`V` voix, `B` batterie, `Bs` basse, `I` instruments) et une pastille
  ambrée `HPF`/`LPF` dès qu'un filtre est programmé sur le repère. Une **aiguille dorée** parcourt le
  rouleau en temps réel suivant la position de la platine maître, et un **clic** (ou `←`/`→`/`Entrée`
  quand le rouleau a le focus) déplace la lecture à la mesure visée via `mixerStore.seek` et
  `getPlayer().seek()` — les mêmes appels que « Retour Calage » et les hot cues, sans aucune
  modification de la logique audio. Le même ticket inverse les crans **02 et 03 du Barillet
  Horloger** pour l'ordre chronologique **01 CAMELOT → 02 LIBRAIRIE → 03 BEATGRID → 04 STEMS IA**
  (raccourcis `F2` = LIBRAIRIE, `F3` = BEATGRID).
  **Précision musicale du Chef d'Orchestre & lisibilité du Rouleau (ALC-303)** : au lancement d'une
  partition (`▶ EXÉCUTER`), les deux platines ne démarrent plus sur un downbeat supposé à `0.0 s` —
  `src/lib/utils/arrangementPhase.ts` (module pur testé sous `node --test`) calcule la position de
  chacune depuis son **premier temps fort réel** `firstBeatSec` (ancrage de grille `gridOffsetMs`
  posé par « CALER 1 », sinon `firstDownbeatSeconds` du stem drums) : `posA = firstBeatA +
  (startBar−1)·barSecA` et `posB = firstBeatB + (startBar−1)·barSecA`, l'offset de B se lisant sur
  la **grille de A** (référence du score) — le **Temps 1 de B tombe donc exactement sur le Temps 1
  de A** après le `play()` simultané, et les deux platines lisent le même numéro de mesure de la
  `timeline` (`phaseDeltaSeconds` expose l'écart avec l'ancien placement sur le bar source de B).
  Côté Chef IA, deux champs calculés en Rust sont désormais nommés dans le payload envoyé à
  DeepSeek : **`totalBars`** (dernière mesure couverte par les cartes énergétiques des deux
  platines) et **`harmonicAlert`** (`"compatible"` pour même clé, ±1 quinte sur la roue Camelot avec
  bouclage `12 ↔ 1`, ou relatif `A ↔ B` du même numéro ; `"clash_risk"` dès 2 quintes sans relatif ;
  clé absente ou illisible → `"compatible"`, jamais bloquant). Le `SYSTEM_PROMPT`, toujours
  **statique sans interpolation** (prompt caching préservé), gagne deux lois : **couverture
  complète** (timeline ≥ **80 %** de `totalBars` — intro, couplets/refrains, au moins un break calé
  sur un creux `vocals < 30` de `barEnergyMap`, climax, outro instrumentale dans les 8 à 16
  dernières mesures) et **anti-clash harmonique** (si `clash_risk` : jamais `A.other` à plein niveau
  sous `B.vocals` — `deckA: ["drums","bass"]` ou `filterA` lpf 850 Hz / 2 temps pendant le chant,
  `A.other` plein niveau réservé aux intros, breaks sans voix et outros). Dans le **Rouleau de
  Partition**, le chapitre en cours de lecture est encadré d'une **bordure dorée nette** avec fond
  doré translucide et lueur, une **fine bande graduée** (`M1`, `M32`, `M64`…, pas de 32 mesures
  calculé dynamiquement selon `totalBars`, 16 ou 8 pour les morceaux courts) donne le repère
  temporel, et chaque chapitre porte une **infobulle complète**
  `M<start>–M<end> • <label> | A: … | B: … | Filtres : …` qui pallie la troncature des petits blocs.
  **Progression locale du Chef IA & anti-troncature JSON (ALC-306)** : la génération IA se voit
  **là où l'utilisateur regarde**. Le bouton `✦ GÉNÉRER IA` porte lui-même l'avancement — icône
  `progress_activity` en rotation douce, libellé `GÉNÉRATION IA… 00:07` avec chrono relu chaque
  seconde (nettoyé dans le `finally` et au démontage du composant) et **barre dorée de 3 px** collée
  à son bord inférieur interne, en balayage CSS (`@keyframes`, aucun `requestAnimationFrame`, lueur
  `box-shadow: 0 0 8px rgba(237,191,122,0.75)`) ; le mode indéterminé est un prop **opt-in** `sweep`
  de `VzKey` (la barre déterminée `loading`/`loadingValue` d'AUTO-MASHUP 1-CLIC reste inchangée). Le
  **Rouleau de Partition** reçoit `isGenerating` et affiche alors un **bandeau translucide**
  (`#120d0a`/80 + `blur(1px)`) barré d'un balayage doré avec le texte gravé
  `ORCHESTRATION DEEPSEEK V4.1 EN COURS…` : retour immanquable au centre de l'écran. Côté Rust, la
  requête de partition ne portait **aucun `max_tokens`** — le défaut du modèle s'appliquait, d'où des
  partitions d'Extended Mix (200+ mesures) coupées en plein JSON puis rejetées comme « JSON
  invalide » : le corps de requête, extrait en fonction pure `chef_request_body`, porte désormais
  **`max_tokens: 3000`** ; `generate_with_openrouter` renvoie aussi le `finish_reason` et
  `compose_score` pose `fallbackReason = "Réponse tronquée (max_tokens atteint)"` dès
  `finish_reason == "length"` au lieu d'un « JSON invalide » générique ; le `SYSTEM_PROMPT` statique
  rappelle la compacité (**6 à 12 chapitres**, `label` ≤ **40 caractères**) pour que le JSON reste
  toujours complet. `prefers-reduced-motion` fige rotations et balayages.
  **Blindage JSON DeepSeek V4.1 & étendue du Rouleau (ALC-307)** : le repli déterministe n'est plus
  jamais aveugle. Toute sortie distante traverse `strip_think_blocks` — qui retire les blocs de
  raisonnement `think` (balises ouvrantes et fermantes, mono ou multi-lignes, plusieurs blocs, bloc
  ouvert non refermé, dont le contenu est jeté) — **avant** `extract_json_object`, qui isole ensuite la
  sous-chaîne du **premier `{` au dernier `}`** (préambule, postambule et clôtures Markdown ignorés).
  Le mode JSON côté OpenRouter (`response_format: {"type":"json_object"}`) était déjà posé et reste en
  place. Les `bar` **entiers ou flottants arrondis** (`1.0 → 1`, minimum 1) sont acceptés
  (`normalize_timeline_bars`), les filtres `null` ou chaîne vide ramenés à `{"type":"none"}`, et les
  champs optionnels absents tolérés. En cas de refus, `finalize_openrouter_payload` renvoie un `Result`
  et le motif **complet** part dans `fallbackReason` — `JSON invalide (<raison exacte>) : <120 premiers
  caractères nettoyés>` — doublé d'un `eprintln!("[chef_llm] sortie OpenRouter refusée …")` ;
  `validate_arrangement_value` nomme chaque écart (version, `title`, `timeline`, `bar`, ordre
  croissant, stems, filtres) en précisant l'index du repère fautif. Côté repli hors-ligne,
  `build_deterministic_score` répartit ses **7 chapitres** (intro, couplet 1, refrain 1, break,
  couplet 2, climax, outro) sur toute la portée `targetMashupBars` (plus longue carte énergétique du
  duo, plancher 64 mesures) au lieu de les figer à `M1..M41` : sur 128 mesures l'arc occupe
  `M1/M12/M36/M60/M80/M104/M120`, outro dans les 8 dernières mesures, et `deckB.entryBar` suit le
  couplet 1 réel de l'arc. Les arcs spécialisés (genre-flip, funk80s, freestyle80s, indiepop,
  disco70s, megamix, hiphop90s, poprock80s) restent verrouillés par leurs propres tests. Enfin,
  l'**échelle du Rouleau** (`ArrangementRoll.svelte`) borne son axe horizontal à
  `Math.max(lastBar + 16, min(barsA, barsB))` plafonné à `maxBars` : les chapitres occupent toute la
  largeur du panneau au lieu d'être tassés à gauche sur un Extended Mix de 227 mesures (tête de
  lecture, cadre de zoom, graduations et compteur suivent cette même échelle, la panoramique complète
  restant affichée avant génération).
  **Plafonnement du raisonnement & `max_tokens` (ALC-308)** : le relèvement du seul plafond de tokens
  ne suffisait pas — une part du budget était brûlée en **raisonnement interne** (`reasoning_tokens`)
  avant l'écriture du JSON, d'où des partitions d'Extended Mix coupées puis rejetées. Le corps de
  requête (`chef_request_body`, fonction pure) porte désormais **`reasoning: {"effort":"low"}`**
  (constante `CHEF_REASONING_EFFORT`) **et** `max_tokens: 6000` (constante `CHEF_MAX_TOKENS`) :
  c'est le couple qui garantit une sortie complète. Quand le modèle tronque malgré tout
  (`finish_reason == "length"`), `generate_with_openrouter` journalise les compteurs réels —
  `eprintln!("[chef_llm] réponse tronquée (finish_reason=length) — usage prompt=… completion=…
  reasoning=…")`, composés par `completion_usage_summary` (pure : `?` pour un compteur absent, chaîne
  vide sans `usage`) — tandis que `fallbackReason` garde le motif court « Réponse tronquée
  (`max_tokens` atteint) » pour l'interface. `response_format` `json_object` et le `SYSTEM_PROMPT`
  statique (prompt caching) sont inchangés.
  **Normalisation des métadonnées de la sortie IA (`version`, `title`, `action`) (ALC-309)** : DeepSeek
  V4.1 Flash **omet** ou **type autrement** ces champs, et la partition pourtant valide était rejetée
  (`version ≠ "1.0"`) puis remplacée par le repli hors-ligne. `normalize_metadata` (appelée dans
  `finalize_openrouter_payload`, **avant** la validation) force `version` à `"1.0"` lorsqu'il est
  absent, `null`, vide, numérique (`1` / `1.0`) ou réduit à la chaîne `"1"` — une version
  explicitement différente (`"2.0"`) reste laissée à la validation, donc refusée ; `title` absent, nul
  ou vide est remplacé par `default_score_title(a, b)` (`Mashup <clé A> × <clé B>` si les tonalités
  Camelot du duo sont connues, sinon `Mashup <bpm A> × <bpm B> BPM`) ; chaque repère de `timeline`
  dépourvu d'`action` reçoit `"STEMS"`. Le frontend reçoit donc **toujours** `"version": "1.0"`, ce
  que `parseAndValidateArrangementScore` (`src/lib/audio/stemMix.ts`) exige en dur (`typeof version !==
  'string'` → « Version non reconnue »), sans qu'aucune modification côté TypeScript soit nécessaire.
  **Réponse OpenRouter sans contenu : extraction tolérante et relance minimale (ALC-310)** : le couple
  `response_format: json_object` + raisonnement actif pouvait faire revenir un `200 OK` avec
  `message.content` **vide ou nul** (le texte partant du côté raisonnement) — d'où l'échec « Réponse
  OpenRouter sans contenu exploitable ». Le payload par défaut porte désormais
  **`reasoning: {"enabled": false}`** (`CHEF_REASONING_ENABLED`, `max_tokens` 6000 conservé), et
  l'extraction devient tolérante : `extract_openrouter_text` accepte une **chaîne** non vide, un
  **tableau de blocs** `[{"type":"text","text":…}]` (champs `text` concaténés), puis, en secours,
  `message.reasoning` ou `message.reasoning_content` — dont `json_object_with_timeline` extrait un
  objet JSON **portant la clé `timeline`** (brouillons sans partition ignorés). Si le `200` reste
  vide, **une seule relance** part avec `chef_request_body_plain` (`model`, `messages`,
  `temperature`, `max_tokens: 6000` — **sans** `response_format` ni `reasoning`) avant tout repli. En
  dernier recours, `eprintln!` journalise `finish_reason`, le modèle et les clés de
  `choices[0].message` (`message_keys_of_first_choice`), et l'erreur rendue —
  `Réponse sans contenu exploitable (finish_reason=…)` — alimente `fallbackReason` via
  `short_fallback_reason`, où `finish_reason=length` donne « Réponse tronquée (`max_tokens` atteint) »,
  identique au chemin nominal. `extract_completion` reste un alias (l'Oracle Créatif en bénéficie).
  **Mashups studio : alignement des pics d'énergie, tissage hybride `B.other` / Drum Swap et Bus Glue
  Master (ALC-311)** : trois repères **calculés côté Rust** (`chef_llm.rs`) rejoignent la télémétrie du
  payload user — `firstVocalBarB` (première mesure où `vocals ≥ 25`, seuil `VOCAL_ACTIVITY_THRESHOLD`),
  `peakBarA` et `peakBarB` (premier pic d'énergie majeur : moyenne `drums/bass/other ≥ 70`, seuil
  `PEAK_ENERGY_THRESHOLD`, priorité à un bloc fort **et chanté**, sinon le bloc le plus énergique) —
  et le `SYSTEM_PROMPT` **statique** (prompt caching préservé) gagne trois lois : **règle 8** (accroche
  rapide : `entryBar <= 17`, couplets calmes de B sur les couplets de A et **`peakBarB` sur
  `peakBarA`** via `sourceStartBar`), **règle 9** (tissage hybride : jamais `B.vocals` nu sur un
  refrain si `harmonicAlert == "compatible"` → ajouter `B.other` avec
  `filterB: {"type":"hpf","freqHz":280,"rampBeats":2}`), **règle 10** (Drum Swap au climax :
  `deckA: ["bass","other"]` + `deckB: ["drums","vocals","other"]`, HPF 250 Hz seulement hors swap,
  **jamais** `drums` ni `bass` simultanés sur A et B). Côté lecture, `sourceStartBar` et `entryBar`
  sont désormais **réellement appliqués** : `alignArrangementLaunch` indexe le bar du score sur les
  mesures de B (`barB(s) = sourceStartBar + (s − 1)`), borne l'entrée à `max(startBar, entryBar)` et
  expose `delayBSec` — la platine B est préparée et positionnée puis **entre différée** de cette
  attente (timer annulé par `stopArrangementScore`, aucun `play()` fantôme) : le recalage « Refrain B
  sur Refrain A » s'entend à la lecture. Enfin, `masterGlueBus(ctx)` (`player.ts`) insère un
  **DynamicsCompressorNode** doux sur la sortie master — seuil **−14 dB**, genou **12 dB**, ratio
  **2.0**, attaque **15 ms**, relâchement **150 ms** — créé **une seule fois par contexte**
  (`hasMasterGlue`), avec repli transparent si `createDynamicsCompressor` est absent (mocks de test,
  moteur ancien). *Note d'architecture assumée* : chaque `Player` possède **son** `AudioContext`
  (`STOP` = `ctx.suspend()`, coupure matérielle ALC-184) ; le Bus Glue est donc posé sur la sortie
  master de **chaque platine** (chaque piste soudée avant sommation) — un bus de sommation unique
  exigerait un contexte audio partagé, incompatible avec ce mute matériel : le point est signalé, pas
  contourné.
  **Naturel & lisibilité des mashups : Shared Glue Reverb, Vocal Pocket, transitions douces (ALC-312)** :
  trois raffinements de la chaîne audio (`src/lib/audio/player.ts`). (1) **Shared Glue Reverb** —
  `synthesizeGlueImpulse` génère en mémoire une réponse impulsionnelle **stéréo** (~**1,4 s**, bruit
  décorrélé par canal sous décroissance `pow(1 − i/len, 2.2)`, LCG déterministe, fondu d'attaque 15 ms),
  et `sharedGlueReverb(ctx)` crée **une seule fois par contexte** le bus `entrée → Convolver → wet →
  entrée du Bus Glue Master` : la réverbération est donc soudée par le compresseur master d'ALC-311,
  avec un dosage `wet` par défaut de **10 %** (plafond 30 %) — présent sans noyer les transitoires.
  `releaseGlueReverb` débranche et oublie le bus ; un contexte sans `createConvolver` (mocks, moteur
  ancien) laisse le bus **inactif** sans jamais bloquer la lecture. (2) **Vocal Pocket dynamique** — un
  `BiquadFilterNode` `peaking` (**2 000 Hz, Q 1.2, 0 dB au repos**) est inséré dans la chaîne du stem
  `other` ; `setVocalPocket(active)` applique **−3,5 dB** en 50 ms dès qu'une voix chante, puis relâche
  — le tissu instrumental s'efface autour de la présence vocale dans les refrains denses. Le pilotage
  vit dans le store : `refreshVocalPocket()` (appelé par tout `applyStemMutes`) l'active seulement
  pendant l'exécution d'un arrangement **et** si une voix n'est pas mutée sur A ou B — la lecture
  simple d'une piste n'est jamais altérée ; `stopArrangementScore()` le relâche. Un **send** par
  platine (niveau 0.35) rejoint la réverbération partagée, branché au premier `playStems` réel (jamais
  au constructeur) et débranché par `detachGlueReverb()` dans `dispose()`. (3) **Transitions douces** —
  `setStemGainSmooth(name, gain, rampMs = 90)` applique les bascules de stems **en lecture** par
  `setTargetAtTime` (aucune bascule sèche, aucun clic), tandis que le chemin **net** `setStemGain`
  (cancel + `setValueAtTime`) reste réservé au premier échantillon du lancement, à `stop()` et à
  `pause()` : une coupure reste une coupure. Le store propage la rampe (`applyStemMutes(id, rampMs)`,
  `applyDeckArrangementMutes`, `applyArrangementStems`) jusqu'à la boucle `arrangementTick` (90 ms),
  le lancement restant instantané.
  **Étape 1 « Auto-Match Vocal » — profil d'égalisation et de mise à niveau RMS (ALC-408)** : inspiré de
  la mise à niveau *Matchering* / *UVR6*, le fondu de la voix secondaire dans l'équilibre spectral du
  lit instrumental porteur. La loi **pure** `computeVocalMatchProfile(instEnvelopes, vocalEnvelope,
  targetRmsDb?)` (`src/lib/audio/stemMix.ts`) mesure le lit (`drums + bass + other`) par **sommation
  des puissances** de ses enveloppes RMS et rend trois corrections **bornées** : `gainTrimDb`
  ∈ **−4.5..+4.5** (niveau moyen de la voix calé sur le lit ou sur une cible explicite, jamais de
  saturation), `presenceShelfDb` ∈ **−3.0..+3.5** (brillance **3 200 Hz** : un lit dense laisse peu de
  place, un lit aéré en réclame) et `warmthDb` ∈ **−3.0..+2.0** (lowshelf **250 Hz** : une voix en
  déficit paraîtrait maigre, une voix dominante empâterait le mix). Repli **NEUTRE** (`0 dB` partout)
  dès qu'une enveloppe manque, est vide, non finie ou silencieuse (plancher **−60 dBFS**), avec
  l'utilitaire `envelopeRmsDb`. Côté chaîne (`src/lib/audio/player.ts`), trois nœuds **dédiés** sont
  insérés en sortie du stem `vocals` — lowshelf 250 Hz → peaking 3 200 Hz (Q 0.9) → trim de gain —
  **neutres au repos** ; `setVocalMatch(profile)` les pose par `setTargetAtTime(…, 0.08)` (rampe
  anti-clic) et `resetVocalMatch()` les ramène **exactement** à `0 dB` / ×1. Ces nœuds sont **distincts
  de `stemGains.vocals`** : le mute et le fader du DJ ne sont jamais écrasés. Le pilotage vit dans le
  store : `refreshVocalMatch()` (appelé par tout `applyStemMutes`, comme `refreshVocalPocket`) active
  le profil **uniquement** pendant l'exécution d'une partition ou d'un Auto-Mashup, **et seulement**
  quand une platine porte l'instrumental et l'autre la voix (sinon neutre strict) ; le profil n'est
  recalculé que si la **paire** change (les enveloppes d'une piste sont fixes) et il est retiré sur les
  deux chemins d'arrêt. Complément — jamais substitut — du *Vocal Pocket* et de la *Shared Glue
  Reverb* : ici on agit sur le **niveau et le timbre de la voix**.
  **Étape 2 « Mode Studio » — affinage vocal MDX-Net ONNX, 100 % Rust (ALC-409)** : la seconde recette
  *UVR6*, portée dans `src-tauri/src/stems.rs` via la crate `ort` déjà présente (**zéro Python, zéro
  binaire externe**). Un modèle vocal **optionnel** est attendu dans
  `%LOCALAPPDATA%\AlcheMixII\models\mdx_vocal.onnx` (export ONNX MDX-Net standard, type
  `UVR-MDX-NET-Voc_FT.onnx`), accompagné d'un sidecar facultatif `mdx_vocal.json`
  (`n_fft`, `hop_length`, `dim_f`, `dim_t`, `compensate`) ; sans sidecar, les défauts standards
  **6 144 / 1 024 / 3 072 / 256 / 1.035** s'appliquent, chaque valeur aberrante (nulle, négative,
  `dim_f` au-delà de la borne de Nyquist, JSON illisible) étant écartée **une à une** plutôt que de
  rendre la configuration inutilisable. Une **session ONNX dédiée et paresseuse**
  (`static MDX_SESSION: OnceLock<Mutex<Option<Session>>>`) est séparée de la session HTDemucs — les
  deux modèles cohabitent, le chargement du second n'invalide jamais le premier — avec **DirectML**
  d'abord et **repli CPU** si l'enregistrement du fournisseur DirectX 12 échoue. Les briques
  spectrales sont **pures** : `stft_to_mdx_tensor` (STFT stéréo Hann, `dim_f` bins conservés, tenseur
  planar `[1, 4, dim_f, dim_t]` = `[L_re, L_im, R_re, R_im]`, trames manquantes zéro-paddées) et
  `mdx_tensor_to_stereo` (iSTFT à **symétrie hermitienne** + *overlap-add* pondéré par la fenêtre et
  normalisé par la somme des fenêtres au carré, puis `compensate`, troncature à la longueur exacte) ;
  la normalisation s'appuie sur un **seuil relatif** (`1e-4 × max`) afin de **ne jamais amplifier** le
  bruit numérique aux bords d'une fenêtre de Hann symétrique. `refine_vocals_mdx_onnx` inspecte
  **dynamiquement** les dimensions d'entrée de la session (contrat `[1, 4, dim_f, dim_t]` vérifié),
  découpe la piste en fenêtres de `dim_t` trames à **recouvrement 50 %** et rend la voix affinée à la
  longueur exacte. Le **Mode Studio** (`separate_stems_studio`) écrit dans un cache **strictement
  isolé** (`%LOCALAPPDATA%\AlcheMixII\stems-studio\<sha256>\`, version de modèle
  `htdemucs-4s-onnx+mdx-vocal`) : le cache HTDemucs standard (`stems-v7`) n'est **jamais** écrasé ni
  invalidé, ses `drums.wav` / `bass.wav` / `other.wav` sont réutilisés tels quels, et la progression
  est répartie **0.0..0.6** (HTDemucs) / **0.6..1.0** (MDX-Net). Sans `mdx_vocal.onnx`, la voix du
  cache standard est reprise **sans erreur bloquante**
  (`eprintln!("[stems] mdx_vocal.onnx absent, repli HTDemucs standard")`). Commandes exposées :
  `get_mdx_vocal_status` (`{ installed, modelPath, modelSizeBytes }`), `separate_stems_studio`,
  `check_cached_stems_studio` — les signatures IPC existantes (`separate_stems`, `check_cached_stems`)
  sont **inchangées**. Tests Rust (`tests_alc409_mdx`, sans aucun `.onnx` requis) : round-trip spectral
  pur à longueur exacte et erreur intérieure négligeable, séparation stricte des deux caches pour un
  même SHA-256, statut/config sûrs et repli propre quand le modèle est absent.
  **Étape 3 « Ensembling spectral pondéré » — fusion magnitude/phase MDX-Net × HTDemucs (ALC-410)** :
  troisième recette *UVR6*, toujours dans `src-tauri/src/stems.rs`. La voix du Mode Studio n'est plus la
  sortie brute du seul réseau : les **deux** voix du même morceau (HTDemucs et MDX-Net) sont fondues
  **dans le domaine spectral** par la loi pure
  `ensemble_vocals_weighted(ht_l, ht_r, mdx_l, mdx_r, mdx_weight)` — STFT de Hann dédiée
  (`n_fft = 2048`, `hop = 1024`, **50 %** de recouvrement), **magnitude interpolée**
  `mag = w × mag_mdx + (1 − w) × mag_ht`, **phase du modèle dominant** (`mdx` si `w >= 0.5`, sinon
  `ht`) — c'est cette phase cohérente qui évite le « flanger » d'un simple fondu temporel —, spectre
  rendu **hermitien**, puis iSTFT + *overlap-add* normalisé par la somme des fenêtres au carré avec le
  **même seuil relatif anti-amplification** (`1e-4 × max`) validé à l'étape précédente. Le poids vit
  dans `MdxModelConfig.ensemble_mdx_weight` (**défaut 0.70** = 70 % MDX-Net + 30 % HTDemucs), se lit
  dans `mdx_vocal.json` et reste **borné strictement dans 0.0..=1.0** ; `0.0` restitue HTDemucs **exact**
  et `1.0` MDX-Net **exact** (aucune FFT dans ces deux cas), la longueur commune `min(HT, MDX)` est
  respectée à l'échantillon près et la sortie est **finie et bornée −1.0..=1.0**. Dans
  `separate_stems_studio`, l'ensembling s'applique **avant** l'écriture de `vocals.wav` (la voix
  standard est relue depuis `stems-v7\<sha>\vocals.wav` et rééchantillonnée à 44,1 kHz) ; une voix
  standard illisible conserve la sortie MDX-Net seule, et le repli HTDemucs standard quand le modèle
  est absent reste intact. `STUDIO_MODEL_VERSION` devient
  `htdemucs-4s-onnx+mdx-vocal+ensemble` — un cache Studio antérieur porte une **autre recette** et
  n'est plus servi. Tests `tests_alc410_ensemble` (4 cas, aucun `.onnx` requis, fréquences choisies
  **sur un bin** de la STFT d'ensembling pour une mesure DFT sans fuite) : poids dégénérés restituant
  chaque modèle à l'échantillon près, atténuation de la fuite du seul HTDemucs mesurée à
  **25,1 % conservés** (≈ −12 dB) à 8 010,4 Hz avec formant commun **préservé à 100,0 %** à 344,5 Hz,
  longueur stéréo exacte et sortie finie/bornée jusque sur entrées NaN/±Inf, lecture et bornage du
  poids dans le sidecar.
  **Étape 4 « Pont externe facultatif » — délégation à `UVR_CLI.exe` (ALC-411)** : si l'utilisateur
  possède **déjà** UVR6 sur son PC, la séparation vocale peut être confiée à ses modèles lourds
  (BS-RoFormer / Mel-Band RoFormer) **sans rien embarquer** — aucun Python, aucun binaire livré, aucun
  réseau : l'absence d'exécutable reste un état **normal**. La configuration vit dans
  `%LOCALAPPDATA%\AlcheMixII\models\external_separator.json` (`ExternalSeparatorConfig` —
  `cli_path`, `model_name`, `timeout_secs` **borné 30..=1800** avec **600** par défaut, `extra_args` ;
  clés `snake_case` comme `camelCase`, nettoyage idempotent, fichier absent ou illisible → défauts
  complets). L'exécutable est résolu par chemin explicite **s'il désigne un fichier réel**, sinon
  automatiquement dans les emplacements usuels d'UVR6 (`Program Files`, `Program Files (x86)`,
  `ProgramW6432`, `%LOCALAPPDATA%\Programs`, dossier des modèles, profil utilisateur) puis dans `PATH` ;
  un **dossier** homonyme n'est jamais accepté. Le statut est exposé par
  `get_external_separator_status()` (`available` / `cliPath` / `modelName`). L'exécution est **isolée et
  sans shell** : `std::process::Command::new(&cli_path)` avec arguments **typés**
  (`build_external_cli_args` : morceau, dossier de sortie isolé, `--output_format=WAV`,
  `--wav_type=PCM_16`, `--single_stem=Vocals`, puis `--model_name=` et les `extra_args` tels quels),
  dossier de travail `stems-external\<sha256>\uvr-run\` propre au morceau, sorties redirigées vers un
  journal (aucun blocage de tube), attente bornée par `timeout_secs` avec `try_wait` puis `kill()`. Le
  WAV vocal est repéré par une loi pure (`locate_external_vocal_wav` : `vocals.wav` prioritaire, puis
  `*vocal*.wav` / `*(Vocals)*.wav` **insensible à la casse**, un niveau de sous-dossier exploré, dérivés
  **non** vocaux `no_vocals` / `instrumental` / `karaoke` écartés) puis normalisé
  (`normalize_external_vocal` : 44,1 kHz stéréo PCM 16, longueur **calée sur le morceau** — troncature
  ou zéro-padding —, non finis neutralisés, bornage −1.0..=1.0). Le cache est un **troisième** dossier
  (`stems-external\<sha256>\`, version `htdemucs-4s-onnx+uvr-external`) : `stems-v7` et `stems-studio`
  ne sont **jamais** écrasés, le socle `drums`/`bass`/`other` vient du cache standard **partagé**
  (`ensure_standard_cache`, désormais commun avec le Mode Studio). Commandes `separate_stems_external`
  et `check_cached_stems_external`. Tout échec — exécutable absent, spawn impossible, code retour non
  nul, délai dépassé, WAV vocal introuvable ou illisible — journalise
  `eprintln!("[stems] external separator fallback: …")` et bascule **sans blocage** sur
  `separate_stems_studio`, qui contient lui-même le repli HTDemucs standard. Tests `tests_alc411_external`
  (3 cas, aucun `UVR_CLI.exe` requis, processus **jamais** lancé) : parsing et bornage du délai,
  arguments typés et repérage du WAV vocal, isolation stricte des trois caches pour un même SHA-256 et
  statut sûr quand aucun binaire n'est configuré.
  **Phrasé vocal du Chef d'Orchestre — plages chantées réelles `vocalSpans` (ALC-412)** : la carte
  d'énergie par blocs de 8 mesures ne dit pas **où** la voix s'arrête, d'où trois défauts de mix :
  coupures vocales en milieu de phrase (« effet guillotine »), intros muettes de 10–15 s sur B et
  transitions brutales entre univers `clash_risk` (`8A × 11B`). Côté frontend, la fonction **pure**
  `computeVocalSpans(params)` (`src/lib/utils/barEnergyMap.ts`) mesure l'énergie du seul stem `vocals`
  à la résolution d'**une mesure** (`barSec = (60/bpm) × 4`), la normalise 0..100 (pic vocal → 100,
  entiers, jamais NaN), marque une mesure « chantée » à partir de **18/100**
  (`VOCAL_ACTIVITY_THRESHOLD`), **referme les micro-respirations** d'une mesure ou moins
  (`VOCAL_MICRO_BREATH_BARS`), regroupe les mesures contiguës en intervalles 1-indexés plafonnés à
  **32 plages** (`MAX_VOCAL_SPANS`) et rend `[]` si l'enveloppe `vocals` est absente, vide, nulle ou
  silencieuse (le repli `fallbackEnvelope` n'est **jamais** utilisé : il ne dit rien de la voix).
  `VocalSpan { startBar, endBar }` et `vocalSpans?: VocalSpan[]` (+ `title?` / `artist?`) rejoignent
  `DeckMetaInput` (`src/lib/ipc/client.ts`), et le site d'appel réel de `generateChefArrangementScore`
  (`BarrelOrganView.svelte`, la vue Beatgrid/Orgue) les alimente pour A et B **au moment de la
  génération** — sans la moindre modification visuelle. Côté Rust, `DeckMeta` gagne
  `#[serde(default)] vocal_spans: Vec<VocalSpan>` (`camelCase`, `u32`) ; `normalized_vocal_spans`
  écarte une mesure 0, remonte un `endBar` incohérent, trie, **fusionne les plages contiguës** et
  plafonne à 32 ; `deck_summary` **expose `vocalSpans`** et déduit `firstVocalBar` des spans
  (`firstVocalBarSource` ∈ `vocalSpans` | `barEnergyMap`, la carte restant le repli). Le
  `SYSTEM_PROMPT` reste **100 % statique** (prompt caching) et gagne les **règles 16** (anti-guillotine :
  aucune coupure de `vocals` à l'intérieur d'une plage, tout relais au bord `endBar + 1`), **17** (calage
  d'intro B : `deckB.sourceStartBar` sur la première plage quand `startBar >= 5`) et **18** (sas neutre
  de 2 à 4 mesures `deckA: ["drums","bass"]`, `deckB: []` sur `clash_risk`). Enfin trois **garde-fous
  déterministes** complètent `enforce_physical_laws` — donc la sortie distante **comme** le repli
  `build_deterministic_score` (le `ScoreContext` porte les plages nettoyées des deux platines) :
  **recalage de l'intro de B** (`sourceStartBar` reculé d'une mesure avant la première plage quand B
  vocal démarre à sa première mesure), **snap anti-guillotine** (coupure tombant strictement à
  l'intérieur d'une plage repoussée à `endBar + 1`, projection `bar − entryBar + sourceStartBar` pour B,
  monotonie stricte de `timeline` préservée) et **sas neutre anti-clash** (bascule directe d'orateur à
  ≥ 6 mesures d'écart → repère de 3 mesures sans voix ni `other`, label « Sas neutre anti-clash »).
  Sans télémétrie `vocalSpans`, aucun de ces garde-fous ne s'arme : le comportement d'ALC-407 est
  strictement conservé. Contrats : 6 cas `computeVocalSpans` (`tests/barEnergyMap.test.ts`), 2 cas
  `vocalSpans`/`title`/`artist` (`tests/ipcCamelCase.test.ts`), `tests_alc412_vocal_spans` (3 cas) et
  `tests_alc412_guards` (3 cas : M9 → M8, M16 → M21, sas à M18 sur `8A × 11B`).
  **Cadrage compact du mashup — micro-blocs vocaux, clignotements d'une mesure et outro filtrée (ALC-413)** :
  le test réel *Depeche Mode 8A 89,6 BPM × The Stranglers 11B 91,6 BPM* avait produit une partition de
  **189 mesures / 35 repères** avec des micro-blocs vocaux de 1 à 2 mesures (`M148 → M149`, `M180 → M181`),
  un `duckGainDb` resté à **-3 malgré `clash_risk`** et un `sourceStartBar: 1`. Quatre garde-fous de
  cadrage complètent `enforce_physical_laws` — donc la sortie distante **comme** le repli
  `build_deterministic_score` : **durée minimale des blocs vocaux** (tout bloc portant `vocals` sur une
  platine et dont la durée jusqu'au repère qui le coupe est strictement inférieure à
  `MIN_VOCAL_BLOCK_BARS = 4` est écarté — la transition instrumentale précédente l'absorbe — à condition
  qu'un bloc d'au moins 4 mesures survive ailleurs et jamais pour un bloc qui court jusqu'au dernier
  repère, dont la fin est inconnue) ; **absorption des micro-respirations instrumentales** (un repère
  d'une seule mesure, sans voix et dont les stems sont inclus dans la scène suivante via
  `stems_subset_of`, disparaît au lieu d'ouvrir un trou d'une mesure) avec **relance de la
  déduplication stricte** (`dedupe_timeline_strict`, extraite en fonction) après chaque passe ;
  **plafond de portée et de densité** (`MAX_TIMELINE_BARS = 104` mesures, `MAX_TIMELINE_CUES = 14`
  repères : au-delà, troncature dans la fenêtre `OUTRO_CUTOFF_BAR = 96` puis **unique bloc Outro sans
  voix** `deckA: ["drums","bass","other"]` / `deckB: []` portant un vrai filtre de fermeture
  `filterA: { lpf, freqHz 1400, rampBeats 16 }` — `normalize_filters` étant déjà passé, il n'est jamais
  ramené à `"none"` sur le dernier repère) ; **`eq.duckGainDb` garanti** sous harmonie verrouillée à
  `min(valeur courante, -4.5)` (un creux déjà plus profond n'est jamais adouci) avec conteneur `eq`
  recréé s'il manque ou n'est pas un objet, ce qui ne dépend plus de la forme de ce que le modèle
  renvoie ; enfin **anti-souffle sur l'intro de B** : le recalage de `deckB.sourceStartBar` s'appuie sur
  la première plage chantée **réelle** (au moins `MIN_VOCAL_SPAN_BARS = 2` mesures) et ignore un
  micro-span de souffle résiduel `{ startBar: 1, endBar: 1 }`. Le `SYSTEM_PROMPT` reste **100 % statique**
  et gagne la **règle 19** (cadrage compact : ≤ 104 mesures, ≤ 14 repères, blocs vocaux d'au moins
  4 mesures, respiration d'au moins 2 mesures, outro instrumentale fermée par `lpf` 1 400 Hz). Contrats :
  `tests_alc413_cadrage` (3 cas : micro-blocs de 1 et 2 mesures écartés avec le vrai couplet de 8 mesures
  préservé, 35 repères / 171 mesures ramenés à ≤ 14 repères et ≤ 104 mesures avec outro `lpf` et sans
  troncature sous le plafond, `duckGainDb` de -3.0 recollé à -4.5 sous `8A × 11B` avec creux profond
  préservé et recalage à M8 malgré le micro-span parasite).
  **Trois défauts d'écoute corrigés à la racine, et halo lumineux conditionné au son réel (ALC-414)** :
  (1) **Zéro chevauchement vocal** — `enforce_physical_laws` (`chef_llm.rs`) gagne l'étape `1bis` : quand
  les deux platines portent `vocals` au même repère, la voix est retirée de la platine **rythmique** et
  reste sur la platine vocale, **hors verrou harmonique aussi** (deux voix simultanées ne sont jamais un
  effet) ; le `SYSTEM_PROMPT` statique perd l'exception d'appel-réponse (règles 2 et 14). Côté moteur,
  `setStemComplement` refuse d'**ouvrir** `vocals` quand le repère le montre coupé (`arrangementCut`) —
  la porte par laquelle l'écho vocal et l'alternance rouvraient une seconde voix —, `handOverVoice`
  (seul point d'ouverture de l'appel-réponse) n'écrit rien si le repère ne laisse pas chanter la platine
  qui prend la parole, et `enforceSingleVocalDeck` retire la voix de la platine qui ne chantait pas au
  repère précédent si une partition ancienne ou éditée à la main demande les deux voix.
  (2) **Auto-Match Vocal calibré sur le chant réel** — `envelopeActiveRmsDb` (`stemMix.ts`) mesure le RMS
  sur les **seules trames actives** (≥ 0,25 × pic, `VOCAL_MATCH.activeFrameRatio`), appliqué au vocal
  **et** au lit instrumental : les silences d'intro et de breaks ne diluent plus la comparaison ; le
  plafond de `gainTrimDb` passe de **+4.5 à +9.0 dB** (bornes −4.5..+9.0) pour rattraper un écart de 10
  à 12 dB entre un master moderne et la voix d'un *extended mix*, et `player.ts` protège le bus vocal
  par un limiteur doux (`createVocalBusLimiter` : seuil −2 dB, ratio 4, attaque 5 ms, relâchement 80 ms)
  en aval du trim — transparent sous le seuil, jamais bloquant sur un contexte incomplet.
  (3) **Calage de B sur un vrai début de phrase** — la loi pure `vocalEntryRealignTargetSeconds` décide,
  à chaque entrée vocale (muette → active), si la position tombe dans un silence de plus d'une mesure ou
  à plus d'une mesure du début d'une strophe entamée : la cible est alors le début de la strophe
  **suivante**, quantifié au downbeat, jamais en arrière ; `realignVocalEntryOnPhrase`
  (`mixer.svelte.ts`) ferme la voix (fondu 60 ms), recale la tête de lecture et laisse le repère la
  rouvrir.
  (4) **Halo lumineux conditionné au deck qui produit réellement du son** — nouveau module pur
  `isDeckAudiblyPlaying` (`utils/deckAudibility.ts`) : en lecture **et** gains ouverts (volume ×
  crossfader × dosage d'arrangement) **et** au moins un stem non muet (mutes DJ + veto du repère
  confondus ; en « vocal only », seule la voix décide). `DeckA.svelte` / `DeckB.svelte` conditionnent le
  halo de la baie (émeraude `#10b981` sur A, bleu électrique `#3b82f6` sur B), le `drop-shadow`
  d'en-tête et le cabochon de tête de lecture à cet état — une platine coupée reste en veille.
  Contrats : `tests_alc414_overlap` (2 cas Rust), `tests/deckAudibility.test.ts` (4 cas),
  `tests/vocalEntryRealign.test.ts` (4 cas), 2 cas ALC-414 dans `tests/vocalMatch.test.ts`.
  **Mode STUDIO officiel — téléchargement 1-clic du modèle vocal, sélecteur STD | STUDIO, crédit MIT
  (ALC-415)** : le Mode Studio (MDX-Net ONNX + ensembling pondéré, ALC-409/410) devient installable et
  lisible par l'utilisateur. Côté **Rust** (`stems.rs`), `download_mdx_vocal_model(on_progress)` —
  asynchrone (`spawn_blocking` + canal cloné) — crée `%LOCALAPPDATA%\AlcheMixII\models\`, télécharge en
  **streaming** via `ureq` depuis la source primaire (release GitHub du dépôt de modèles UVR) avec
  **repli automatique sur le miroir Hugging Face**, écrit `mdx_vocal.onnx.part`, émet la progression
  réelle (`Content-Length`, sinon estimation bornée sur 66,8 Mo ; pas d'émission de 0,005 pour ne pas
  inonder l'IPC), **valide la taille** (`MDX_MODEL_MIN_BYTES` = 50 Mo) puis **renomme atomiquement** —
  tout échec supprime le `.part`. `uninstall_mdx_vocal_model()` retire modèle et fichier de travail, et
  `reset_mdx_session()` fait prendre en compte le nouveau modèle **sans redémarrer** l'application. Les
  lois pures `mdx_download_progress`, `mdx_model_size_is_valid`, `promote_mdx_part`, `discard_mdx_part`
  et `uninstall_mdx_vocal_model_at` portent la logique ; l'erreur `AppError::ModelDownload` expose le
  code IPC `MODEL_DOWNLOAD_ERROR`. Côté **IPC**, `client.ts` gagne `MdxVocalStatus`,
  `getMdxVocalStatus`, `downloadMdxVocalModel`, `uninstallMdxVocalModel` et — jusque-là **absentes** en
  TypeScript — `checkCachedStemsStudio` / `separateStemsStudio`. Côté **store**, `stemQualityMode`
  (persisté, défaut `standard`), `mdxModelInstalled`, `mdxDownloadStatus`, `mdxDownloadProgress`,
  `mdxDownloadError`, l'interrogation du disque au démarrage (garde WebView2), `setStemQualityMode`,
  `installMdxVocalModel` (progression réelle puis **bascule automatique en Studio**),
  `uninstallMdxVocalModel`, `refreshMdxModelStatus`, `deckStemsAreStudio` et `reextractDeckStemsStudio` ;
  `applyCachedStems` regarde le cache Studio **avant** le standard et `extractDeckStems(id, { forceStudio })`
  choisit la commande — la loi pure `resolveStemQualityMode` garantit que **Studio ne s'applique jamais
  sans modèle installé**. Côté **interface**, le composant `StemQualitySwitch.svelte` (Venezia 1889,
  Material Symbols, `whitespace-nowrap`, `tabular-nums`) est posé en « Ligne 0 » du tiroir STEMS IA des
  **deux platines** : segments `STD | STUDIO`, bouton `TÉLÉCHARGER MODÈLE (67 MO)` qui devient une
  **barre de progression dorée** pendant le téléchargement puis active STUDIO, et `AFFINER VOIX` quand
  la platine joue encore du standard. Le **crédit licence MIT** du modèle (MDX-Net / UVR-MDX-NET-Voc_FT,
  KUIELab / Anjok07 / communauté UVR, non-affiliation) vit dans le registre
  `src/lib/data/thirdPartyLicenses.ts` et l'infobulle est **composée depuis ce registre**. Contrats :
  `tests_alc415_model_download` (3 cas Rust, sans réseau), `tests/stemQuality.test.ts` (9 cas) et 1 cas
  IPC. Portes : `cargo check` 0/0, `cargo test --lib` 187/187, `npm run check` 0/0, `node --test` 926/926.
  **Éditeur d'échantillons non destructif — découpe, ordonnancement et export des stems (ALC-432)** :
  les quatre registres des deux platines deviennent des **clips** que l'on découpe, réordonne et dose,
  sans jamais réécrire un fichier audio ni un stem séparé — seul l'**ordonnancement** est compilé en
  partition `MashupArrangementScore` v1.0, donc exécuté par le moteur existant. Ouvert par la touche
  **ÉDITER SAMPLES** du pupitre Mashup & IA du Beatgrid (même rangée d'actions : aucune hauteur ajoutée,
  `h-screen overflow-hidden` tenu), `SampleEditorModal.svelte` montre **une frise par registre et par
  platine** (huit voies, libellés et glyphes issus de `STEM_CONFIG`, ALC-356) sous une **règle de mesures**
  graduée `M1`, `M5`, `M9`… ; une voie dont les stems ne sont pas séparés se replie proprement sur
  « Stems non séparés — lancer l'extraction (STD / STUDIO) ». L'outil **Couper** découpe au clic sur une
  mesure (surface `role="slider"` : flèches = curseur, Entrée = coupe) avec un **aimant** de 1, 4 ou
  8 mesures ; le **glisser-déposer** et les boutons Monter / Descendre réordonnent une voie en recalculant
  des `targetStartBar` **contigus** (aimantés sur la grille), et chaque clip se **renomme**, se
  **duplique**, se **mute** (il garde sa place et n'écrit alors qu'un silence), se **supprime** (la voie
  est recollée sans trou) et reçoit un **dosage en dB** (−24…+6, la même échelle que `cue.gainA`) et un
  **filtre discret** `HPF` / `LPF` avec sa fréquence. La **pré-écoute** d'un clip cale la platine sur le
  début de sa **source** (`arrangementSourceSecAtBar` + `seek`), n'ouvre que ses registres, puis rend les
  **mutes et le transport exactement tels qu'ils étaient** : rien n'est écrit, rien n'est perdu. Les deux
  actions de sortie sont **COPIER JSON** et **APPLIQUER AU BEATGRID** (seul chemin d'écriture :
  `importArrangementScoreText` du store, la partition active servant de référence scellée — rôles de
  platine, `eq.duckGainDb`, `deckB.sourceStartBar` traversent la compilation intacts). La loi est
  **entièrement pure** dans `stemMix.ts` (`splitSampleClipAtBar` — deux fragments contigus dont la somme
  des durées est conservée au millième et dont l'identifiant dérive de la coupe ; `reorderSampleClips` ;
  `compileClipsToArrangementScore` — un repère à chaque borne de clip, **coupure explicitement écrite**
  dans les trous, ordre canonique des registres, dosage et filtre portés, repères identiques fusionnés ;
  `sampleClipsFromArrangementScore`, `sampleClipBarsFromSeconds`) : la vue ne fait que l'appeler, et
  **zéro ligne de Rust** n'a été touchée. Contrats : `tests/alc432.test.ts` (12 cas), dont la preuve que
  la partition compilée est **acceptée par le parseur canonique** du moteur.
  **Détection automatique des segments de parole et édition par phrase (ALC-433)** : le moteur
  reconnaît désormais **chaque phrase chantée** d'un stem VOIX et la rend éditable. La détection est une
  **loi pure** (`detectVocalSegments`, `stemMix.ts`) : seuil **adaptatif au pic réel** (`max(0,08 ; pic ×
  0,25)`, comme l'entrée vocale ALC-196-1), **hystérésis** attaque / relâchement (le relâchement vaut 60 %
  de l'attaque : un creux tombé à la moitié du pic reste de la voix, un vibrato ne hache pas la phrase),
  ouverture sur un **créneau soutenu de 3 bins**, **plancher anti-résidus** (le bruit de séparation n'est
  jamais une phrase), **fusion des pauses courtes** (`mergeGapSeconds`, 0,45 s — une respiration ne coupe
  pas) puis **rejet des phrases trop brèves** (`minDurationSeconds`). Chaque segment expose ses bornes en
  secondes (`startSeconds` / `endSeconds`, borne de fin **exclue**), sa **crête mesurée** (`peakRms`) et,
  quand un tempo est connu, ses **mesures** (`startBar` / `endBar` — sinon `0` : aucun barème inventé).
  Le store publie `vocalSegmentsA` / `vocalSegmentsB` **dès que l'enveloppe du stem VOIX est calculée**
  (montage des stems) et les purge à l'éjection ; une **redétection** (bouton `AUTO-DÉCOUPER`) reporte un
  mute posé par **recouvrement de plage**, jamais par rang. Le mute d'une phrase s'applique par un **veto
  de phrase** dans `applyStemMutes` — le seul écrivain des gains — exactement comme le veto du repère du
  Rouleau (ALC-368) : il ne fait que **couper**, il ne peut donc jamais contredire le mute manuel ni le
  fader du DJ, et une **seule** rampe est posée au franchissement d'une phrase (automate 60 fps gardé par
  une clé d'état, qui s'arrête de lui-même). Dans l'éditeur de samples, une **bande des phrases** par
  platine montre les segments `V1`, `V2`… en pourcentage de la source (grille de mesures peinte par
  `background-size`, aucun élément par mesure) : **clic = couper / rouvrir**, **glissement horizontal =
  déplacer** (durée conservée, aimant sur la mesure de la platine multipliée par l'aimant du tiroir),
  **flèches = déplacement au clavier**, et `AUTO-DÉCOUPER` relance la détection des deux platines.
  Contrats : `tests/vocalSegments.test.ts` (10 cas). **Zéro ligne de Rust.**
  **Hygiène harmonique et cohérence du Chef d'Orchestre (ALC-416)** : suite à la partition **réelle** *Depeche Mode 8A
  (89,6 BPM) × The Stranglers 11B (91,6 BPM)*, notée **13,5 / 20 < 18 / 20** — drum swap contradictoire, `hpf`
  destructeur, en-tête qui annonce une entrée que la timeline n'honore pas, outro figée à 3 200 Hz. Tout se joue dans
  `enforce_physical_laws` (`chef_llm.rs`). **Anti-clash & protection du drum swap** : étape *3bis* — sous
  `harmonicAlert == "clash_risk"`, la bascule d'assise du Grimoire (règle 10 : `drums` chez le chanteur, `bass` chez le
  rythmicien) est **désamorcée** (`drums` retiré de la platine vocale et rendu à la platine rythmique, qui porte déjà la
  basse) ; en harmonie franche, la bascule reste autorisée — aucun comportement perdu, et la règle 10 du prompt le dit
  désormais. Étape *3ter* : un `hpf` **destructeur** (`DESTRUCTIVE_HPF_HZ` = 220 Hz) sur un repère qui porte `drums` ou la
  voix lead est ramené à `VOCAL_HPF_FLOOR_HZ` = 115 Hz (bord bas du contrat vocal), par la loi pure
  `clamp_destructive_hpf` ; un passe-haut de **nettoyage** sur une platine sans batterie ni voix garde sa valeur. Le
  verrou `duckGainDb <= -4.5` d'ALC-413 est conservé. **En-tête & quotas** : `entryBar` de la platine vocale est
  **synchronisé** sur le `bar` du premier repère qui la fait chanter, et `sourceStartBar` est recalé dès que la première
  plage chantée réelle commence à `MIN_VOCAL_ENTRY_REALIGN_BAR` = 2 (ALC-412 exigeait M5 : une entrée à M3 restait sur
  son silence). Nouvelle étape *6bis* : la durée **continue** d'un bloc vocal est plafonnée à `MAX_VOCAL_BLOCK_BARS` =
  16 mesures — au-delà, un **sas neutre** (`deckA: ["drums","bass"]`, `deckB: []`) est inséré à la seizième mesure et
  la voix de la platine est fermée sur `VOCAL_BLOCK_BREATH_BARS` = 2 mesures ; la passe est calculée **avant** le
  nettoyage des blocs courts d'ALC-413, pour qu'une queue devenue trop brève soit absorbée par la passe suivante, et
  `dedupe_timeline_strict` est relancée. Étape *10* : le **dernier repère** est une soustraction réelle — aucune voix
  d'aucun côté, platine vocale retirée, socle jamais vide (`["drums","bass","other"]` au pire), `filterA` en `lpf`
  ≤ 1 400 Hz à rampe ≥ 12 temps (`OUTRO_LPF_MAX_HZ` / `OUTRO_LPF_MIN_RAMP_BEATS`) — jamais `none`, jamais 3 200 Hz.
  **Cohérence des libellés** : étape *11*, loi pure `normalize_cue_label` — un libellé ne nomme jamais la voix d'une
  platine qui ne chante pas sur ce repère (« Refrain A + voix B » sans `A.vocals` → « voix B ») et un repère sans voix
  parle de respiration / sas / outro ; la détection passe par des racines de vocabulaire (`VOICE_LABEL_ROOTS`) suivies de
  la lettre de platine, donc « Refrains narratifs » n'est pas pris pour une mention de A ; la passe est **idempotente** et
  ne vide jamais un libellé. `SYSTEM_PROMPT` reste **100 % statique** (prompt caching) : règle 19 durcie et nouvelle
  règle 20. Contrats : `tests_alc416_hygiene` (3 cas Rust, avec contre-épreuves en harmonie franche et idempotence) ;
  six tests existants réalignés (alc406, alc407, arc déterministe, alc412, alc413 ×2). Portes : `cargo check` 0/0,
  `cargo test --lib` 190/190, `npm run check` 0/0, `node --test` 926/926.
  **Passage au-dessus de 18/20 — équilibre EQ, dynamique de duo et respiration finale (ALC-417)** : suite à la même
  partition **réelle** *Depeche Mode (8A, 89,6 BPM) × The Stranglers (11B, 91,6 BPM)*, quatre défauts restants. **Plancher
  EQ garanti sur l'objet retourné** : le bloc d'égalisation d'ALC-413 devient la **loi pure** `enforce_duck_floor(v,
  harmonic_alert)` (idempotente) et le **dernier mot** d'`enforce_physical_laws` — après toute reconstruction ou
  normalisation de `eq`, `duckGainDb` passe à `min(courante, DUCK_FLOOR_DB = -4.5)` : `-3,0` est recollé à `-4,5`, un creux
  plus profond (`-5,0`, `-6,0`) reste intact, et un conteneur `eq` absent ou mal formé (chaîne, tableau, `null`) est recréé
  avec le plancher. La garantie porte sur le **JSON sérialisé** au frontend, vérifiée par aller-retour `to_string` /
  `from_str`. **Dynamique de duo** : verdict pur `vocal_dynamics(partner_role, partner_sings, lead_sings)` (`Ok` / `Cameo`
  / `SwapLabel`) et loi pure `cameo_cue_index` — quand la seule platine vocale monopolise tout le chant, la partenaire
  reçoit un **caméo** (repère de transition sans voix d'aucun côté, assise en place, durée ≥ `MIN_VOCAL_BLOCK_BARS`, à ≥
  `FINAL_BREATH_BARS` de l'outro, jamais le dernier repère ; le **dernier** candidat est retenu, un caméo se place tard dans
  l'arc) ; si son rôle est instrumental, **aucun chanteur n'est inventé** — l'en-tête d'arc `creativeConcept` nomme le
  vocal-swap une fois (écriture hors emprunt de `timeline`). Jamais de chevauchement `A.vocals` + `B.vocals`. **Respiration
  finale et outro progressive** : étape *11bis* — la voix est fermée sur toute la fenêtre `]outro − 6 ; outro[`, donc le
  dernier repère chanté est à `FINAL_BREATH_BARS` = 6 mesures ou plus de la fermeture, et le sas — repère « Respiration
  finale — socle seul » portant déjà le passe-bas de fermeture — est matérialisé au bord de la fenêtre quand ses stems le
  distinguent des voisins et que le plafond de densité le permet. Le dernier repère reste une soustraction réelle (platine
  vocale retirée, aucune voix) fermée par `filterA` `lpf` ≤ 1400 Hz à rampe ≥ 12 temps — jamais 3 200 Hz ni 4 temps.
  `entryBar` / `sourceStartBar` d'ALC-416 sont conservés et couverts. `SYSTEM_PROMPT` reste **100 % statique** : nouvelle
  **règle 21** (creux ≥ -4.5 dB jamais adouci, caméo ou vocal-swap nommé selon le rôle, respiration de 6 mesures, fermeture
  `lpf` ≤ 1400 Hz / rampe ≥ 12) et assertions de test étendues. Contrats : `tests_alc417_duo_dynamics` (3 cas Rust). Portes :
  `cargo check` 0/0, `cargo test --lib` 193/193, `npm run check` 0/0, `node --test` 926/926.
  **Scellement de la sortie finale du Chef d'Orchestre (ALC-418)** : le JSON **retourné au frontend** reflète
  réellement les garde-fous des trois tickets précédents, sur tous les chemins. **Trace IPC** : la loi pure
  `format_ipc_out_trace(v)` compose une ligne unique — `source`, `eq.duckGainDb`, `deckB.entryBar`,
  `deckB.sourceStartBar`, `timeline.len` et le dernier repère (`bar`, `deckA`, `deckB`,
  `filterA.type/freqHz/rampBeats`) — que `generate_chef_arrangement_score` écrit sur `stderr` **après** l'assemblage
  final et **avant** la sérialisation : le diagnostic voit exactement ce que l'appelant reçoit, sans clé ni donnée de
  session. **Scellement universel** : `seal_final_output(v, ctx)` est le **dernier passage obligé** des trois chemins
  de retour (succès OpenRouter, relance unique sans `response_format`/`reasoning`, repli déterministe) — branché dans
  `finalize_openrouter_payload_with_context`, dans `compose_score` **après** `tag_source` / `tag_fallback_reason` du
  repli, et à la **frontière IPC** (contexte reconstruit avant le déplacement des métadonnées dans `spawn_blocking`).
  Il rejoue les lois, **repose le plancher d'EQ**, et **boucle jusqu'au point fixe** (`SEAL_MAX_PASSES` = 3 ;
  0 correction = point fixe) : le calage d'en-tête change la projection du snap anti-guillotine, une seconde passe
  rend donc la partition stable. Invariants tenus sur l'objet final : `eq.duckGainDb` = `min(courante, -4.5)` sous
  harmonie verrouillée (creux plus profond intact, `eq` absent ou mal formé recréé, `duckFreqHz` 2000 Hz jamais
  touché — on coupe la fréquence, on n'évide pas la voix) ; aucun `hpf` ≥ 220 Hz sur un repère portant `vocals` ou
  `drums` (115 Hz au plus) ; outro en soustraction réelle fermée par `filterA` `lpf` ≤ 1400 Hz à rampe ≥ 12 temps ;
  `entryBar` aligné sur la première entrée chantée de la platine vocale et `sourceStartBar` recalé dès M2. Deux
  **non-idempotences réelles** sont corrigées : le plafond de seize mesures et le snap anti-guillotine se
  repoussaient mutuellement à chaque passe (sas posé dans une phrase ramené au bord de la plage, respiration d'une
  mesure absorbée, bloc redevenu trop long) — le sas est désormais borné **deux mesures avant le repère qui coupe** et
  **au bord de la dernière plage chantée**, et **le plafond s'efface** quand la phrase se termine sur la coupure (la
  phrase l'emporte), le comptage ne comptant plus un sas déjà en place comme une correction. `SYSTEM_PROMPT` reste
  **100 % statique** : la règle 20 interdit explicitement `filterB: {"type":"hpf","freqHz":280}` sur un repère de
  chant ou de batterie et `{"type":"lpf","freqHz":3200,"rampBeats":4}` en outro. Contrats :
  `tests_alc418_final_seal` (3 cas). Portes : `cargo check` 0/0, `cargo test --lib` 196/196, `npm run check` 0/0,
  `node --test` 926/926.
  **Fidélité de la partition entre la sortie IPC Rust et l'état frontend (ALC-419)** : l'**écrasement** des valeurs
  scellées par Rust n'avait pas lieu à la réception mais dans la **modale d'édition**. L'audit du chemin complet —
  `generateChefArrangementScore` (`BarrelOrganView`) → `importArrangementScoreText` → `resolveArrangementImport` →
  `parseAndValidateArrangementScore` → `activeArrangementScore` — confirme **un seul passage**, un remplacement
  **intégral** (aucune fusion, aucun brouillon ni preset réhydraté : `resolveArrangementImport` rend `keepPrevious` pour
  un texte refusé sans toucher la partition active), un état écrit à trois endroits seulement (déclaration, import,
  `clearArrangementScore` = bouton EFFACER explicite) et un parseur canonique qui **conserve** les valeurs reçues
  (`clampNum` ne ré-échantillonne pas : `-4.5`, `1400` et `16` traversent). Le défaut était dans
  `buildEditedArrangementScore`, qui **reconstruisait une partition entière** depuis les blocs : `eq.duckGainDb` revenait
  à `-3.0`, `deckB.sourceStartBar` à `1`, et `arrangementCueFilter` ramenait tout filtre aux valeurs du projet (`lpf`
  3200 Hz / rampe 4) — les trois symptômes exacts. Correctif : le modèle de bloc porte désormais la **fréquence et la
  rampe réelles** (`filterAFreqHz` / `filterARampBeats` / `filterBFreqHz` / `filterBRampBeats`), `arrangementCueFilter`
  conserve ses valeurs quand le type ne change pas, et `buildEditedArrangementScore(blocks, meta, base)` reçoit la
  **partition active** : rôle, `startBar`, `sourceStartBar`, `masterBpm`, `crossfader`, dosages racine, `archetype`,
  `creativeConcept` et tout `eq` sont préservés, seuls `entryBar` (si l'édition déplace réellement la première voix de B)
  et la `timeline` suivent le geste — dosages et fondu par repère conservés à mesure inchangée. La modale pose
  `baseScore` à l'ouverture (partition active), à chaque JSON valide saisi et à chaque motif appliqué explicitement.
  **Garde-fou d'affichage des filtres secondaires** : loi pure `isOrphanCueFilter(type, stems)` — un `hpf` sur une
  platine **sans aucun stem** (bloc de respiration / outro `deckB: []`) est neutralisé, à la construction des blocs comme
  à leur sérialisation, alors qu'un passe-haut de nettoyage sur une platine portant du contenu reste légitime ; une
  partition **reçue** n'est pas réécrite par cette garde (Rust reste l'autorité sur ce qu'il scelle). Contrats :
  `tests/arrangementScoreFidelity.test.ts` (4 cas). Portes : `npm run check` 0/0, `node --test tests/` 930/930,
  `cargo check` 0/0 (aucun fichier Rust touché).
  **Cohérence rédactionnelle et structurelle des partitions (ALC-420)** : les garde-fous structurels des tickets
  précédents **déplacent des repères après l'écriture des libellés** — la partition annonçait « (8 mes) » là où il y en
  avait 12. La loi pure `align_label_to_gap` (durées `(8 mes)` / `(16 mesures)`, plages `(M9–M48)` avec tirets simples,
  demi-cadratins ou cadratins ; vocabulaire de l'auteur conservé, toute autre parenthèse laissée intacte) et la passe
  `align_timeline_labels` **recalculent chaque mention sur l'écart réel** `next.bar - bar` : la plage sur ses bornes
  réelles, le **dernier repère** (outro) **perd sa durée** (sa fin n'est pas bornée par la timeline — une durée y serait
  une invention), et un sas ou une respiration **sans** durée reçoit la sienne (une transition annonce toujours sa
  longueur). Le **`creativeConcept` est synchronisé** : `align_concept_attenuation` remplace l'atténuation citée par le
  creux **réel** de l'en-tête (mots-clés creux/duck/atténuation seuls — jamais une fréquence ni un ratio de tempo),
  `effective_duck_db` borne le creux de la règle active par le plancher du verrou harmonique (`-4.5` sous `clash_risk`,
  un `-6.0` reste `-6.0`), et le prompt **`user`** ne cite plus « duckGainDb -3.5 dB @ 1800 Hz » en dur mais la valeur
  réelle du duo et son alerte (`SYSTEM_PROMPT` toujours **100 % statique**). L'**ouverture vocale** annoncée est
  corrigée : `align_concept_voice_claims` neutralise un « dès M1 »/« dès l'intro » quand la première mesure chantée est
  plus loin, et `concept_vocal_chapters` annexe une phrase **factuelle** dérivée de la timeline (« Chapitrage réel :
  entrée voix B à M9 ; relais voix A à M25. ») — voix lead à sa première mesure chantée, relais de l'autre platine
  **uniquement** là où elle porte réellement `vocals` ; l'annexe est remplacée, jamais empilée. Ces deux passes ferment
  `seal_final_output`, après les garde-fous et le plancher d'EQ : **dernier mot** sur l'objet retourné. Côté affichage,
  trois lois pures (`labelAnnouncedBars`, `labelDurationMismatch`, `arrangementLabelMismatches`) permettent de
  **signaler** un libellé saisi qui annonce une durée que la timeline ne tient pas, **sans jamais le réécrire** (aucun
  changement de markup ni de charte). `SYSTEM_PROMPT` : **règle 22** statique. Contrats : `tests_alc420_coherence`
  (3 cas Rust) et `tests/arrangementLabelDurations.test.ts` (4 cas Node). Portes : `cargo check` 0/0,
  `cargo test --lib` 199/199, `npm run check` 0/0, `node --test` 934/934.
  **Démarrage garanti de `▶ EXÉCUTER` (ALC-313)** : une partition générée ne peut plus rester bloquée
  à `00:00` en silence. Les **pré-conditions** sont vérifiées avant toute préparation — les deux
  platines chargées (`arrangementLaunchPrecheck`, motif exact « Chargez les deux platines A et B avant
  d'exécuter la partition. ») — puis, après `prepareDeckPlayback`, les **buffers de stems** doivent
  être réellement montés dans les deux `Player` (`hasStemsLoaded()` : sinon mode mono + `disposeStems()`
  + `ensureStemsLoaded`, et arrêt expliqué s'il manque encore un buffer) et les **AudioContext** sont
  **repris explicitement** (`Player.resumeContext()`, ajouté par ce ticket) avec verdict : un contexte
  qui n'est pas `running` après un `STOP` (sortie suspendue matériellement, ALC-184) interrompt le
  lancement avec un message lisible plutôt que de faire avancer une partition muette. Le **tempo** est
  normalisé par octave **puis borné** : `computeBoundedTempoRatio(source, target)` (`src/lib/utils/tempo.ts`)
  applique la normalisation ×2/÷2 d'ALC-212, borne le ratio joué à `[0.75 ; 1.35]`
  (`normalizePlaybackRate`) et publie l'écart **natif** en % ; au-delà de `TEMPO_NATIVE_WARN_PCT = 25`
  un avertissement est levé (165 BPM vs 107 BPM → ÷2 vers 82.5 BPM, écart natif 35.2 %, lecture à
  1.297×) et affiché dans un bandeau ambre non bloquant du Beatgrid (`arrangementWarning`, distinct de
  l'erreur). Tout le démarrage est encadré d'un `try/catch/finally` : un échec (`play()` refusé, stem
  absent, contexte suspendu) passe par `arrangementLaunchFailure` (motif d'origine conservé, sinon
  message générique), appelle `stopArrangementScore()` — annulation de la boucle rAF, relâchement du
  Vocal Pocket, filtres en bypass, `arrangementScorePlaying = false` — et affiche le motif dans le
  bandeau Chef IA (`role="alert"`) ; le `finally` referme toujours la tâche « executer-partition » du
  Fil de Laiton. Côté **BeatgridView**, le bouton primaire devient une **bascule unique** :
  `EXÉCUTER` au repos → `EN COURS…` (glyphe `progress_activity` en rotation, `disabled` + `aria-busy`,
  état dérivé du Fil de Laiton) pendant le pré-roulage → `ARRÊTER` pulsant (`aria-pressed`, classe
  `.vz-arr-pulse` en `@keyframes`, coupée par `prefers-reduced-motion`) en lecture — le bouton arrêt
  redondant est supprimé.
  **Ergonomie du parcours Mashup & Chef IA (ALC-314)** : la zone est désormais un **parcours guidé en
  3 étapes** lisibles de haut en bas — *Étape 1 · Rythme* (Aligner Tempo & Phase, ▶ Lancer A + B),
  *Étape 2 · Recette* (`Musique A + Voix B` / `Voix A + Musique B`, style `Club` / `Cinéma / OST`),
  *Étape 3 · Mashup IA* (l'unique bouton doré **`✦ Créer le Mashup IA`**). Les commandes expertes
  (Auto Voix, Inst → Voix, Relais, pipeline Auto-Mashup complet, Annuler/Sauvegarder Duo, Coller
  Partition, réglages prompt & modèle IA) vivent dans un tiroir **`⚙ Outils avancés`** fermé par
  défaut (`aria-expanded`/`aria-controls`, animation `vz-advanced-in` de 160 ms, `max-height: 118px`
  avec `overflow-y: auto` pour ne jamais comprimer le Rouleau, fermeture par **Échap** via
  `<svelte:window onkeydown>`) — aucun handler ni raccourci n'est supprimé, un seul bouton doré Hero
  est conservé (règle ALC-299). L'ancienne barre d'état du Chef IA et l'en-tête du Rouleau fusionnent
  en **un bandeau d'action unifié** (`vz-arr-banner`, 30 px) : titre du mashup, badge source unique
  (`DEEPSEEK V4.1` / `MODE HORS-LIGNE` + motif de repli), section courante, compteur
  `M<n> / M<axe>`, bouton **`▶ Écouter la partition`** basculant en `Arrêter` avec pulsation dorée
  (`aria-pressed`), état de pré-roulage « En cours… » adossé au Fil de Laiton, les 5 étoiles, `Sauver`
  et l'effacement `✕`. Le **Rouleau de Partition** garde `min-h-[150px]` (haut de la fourchette 130-150 px
  demandée, rubans supérieurs à 110 px, Crossfader Master visible sans défilement) et ses chapitres
  parlent enfin français : **deux lignes de rôle** — ligne A émeraude, ligne B bleu électrique — au lieu
  des sigles `V`/`B`/`Bs`/`I`, avec une phrase de conduite **permanente** dans le sous-en-tête
  (`Maintenant : <section> • À M<n> : <transition>`). Le formatage et l'échelle vivent dans le module pur
  `src/lib/utils/rollDisplay.ts` (`formatDeckStemsSummary`, `formatRollCommentary`, `axisBarsForScore`,
  `beatSecOf`, `deckBarsOf`), partagé par le bandeau et le Rouleau : **un seul compteur** affiché.
  **Déblocage de `▶ Écouter la partition` et promotion en Hero (ALC-315)** : l'état transitoire
  `startingArrangement` (nouveau champ réactif du store) est **toujours** relâché par le `finally` de
  `launchArrangementScore`, via le contrat pur `arrangementLaunchSettled(playing)` (`starting` reste à
  `false` en succès comme en échec) — un démarrage qui échoue ou s'annule ne peut donc plus laisser le
  bouton figé sur « Démarrage… ». Le **montage/décodage des stems** de chaque platine et la **reprise
  des deux `AudioContext`** sont bornés par `withTimeout(promise, label, ms = ARRANGEMENT_PREPARE_TIMEOUT_MS = 8000)`
  du module pur `arrangementLaunch.ts` : au-delà, `arrangementPrepareTimeout` produit un motif lisible
  (« Préparation trop longue (8 s) : montage des stems de la platine A — appuyez de nouveau sur
  ▶ Écouter la partition ») affiché dans `arrangementError`, la partition remise à l'arrêt. Un **clic
  pendant `startingArrangement` ou `arrangementScorePlaying` annule immédiatement**
  (`toggleArrangementPlayback()` → `stopArrangementScore()`) et un **jeton de lancement** privé
  (`_arrLaunchGen`, incrémenté au démarrage **et** à chaque annulation, vérifié après chaque `await`)
  empêche une préparation en vol d'aboutir après coup. Côté lecture, `Player.isPlaybackReady()`
  (source chargée + contexte actif) refuse un `play()` sans source, `resumeContext()` est appelé pour A
  et B dans le geste avec verdict `running`, l'octave de tempo aberrante est normalisée puis bornée
  (165.0 vs 107.3 BPM → 82.5 BPM, ratio 1.3006 ∈ [0.75 ; 1.35]) et les transports `'playing'` sont
  posés **avant** les `await play()` pour que les compteurs ROLL, les VU-mètres et la tête de lecture du
  Rouleau avancent dès le geste. Côté **BeatgridView**, l'Étape 3 place côte à côte `✦ Re-générer IA`
  (secondaire laiton dès qu'une partition existe, Hero tant qu'il n'y en a pas) et `▶ Écouter la
  partition` promu **VzKey `tier="hero"`** plein, basculant en `Arrêter la partition` (pulsation,
  `aria-pressed`) et en `Démarrage…` pendant la phase transitoire — **cliquable pour annuler** — tandis
  que le bandeau `vz-arr-banner` perd son gros bouton de lecture (aucun doublon) et conserve titre,
  badge source, section, compteur `M<n> / M<axe>`, étoiles, `Sauver` et `✕`. La primitive `VzKey`
  gagne un prop `title` (une touche en chargement reste cliquable : elle doit porter son infobulle
  d'annulation).
  **Élimination des retours silencieux au lancement (ALC-316)** : le blocage persistant « compteurs et
  Rouleau à `00:00`, sans erreur affichée » venait de chemins qui sortaient sans rien dire. Désormais
  **tout le corps** de `launchArrangementScore` vit sous `try/catch/finally` — y compris les
  **pré-conditions**, l'**arrêt préalable** (`stopArrangementScore()`), la pose du **jeton de lancement**
  et le `taskProgressStore.startTask()` qui étaient *avant* le `try` : une exception y produisait un
  rejet non capturé, sans message ni démarrage. `startingArrangement` est posé en toute première
  instruction et relâché par le `finally`. Les **stems des deux platines** sont montés/re-montés
  (`ensureStemsLoaded`) **avant** tout verdict de disponibilité (`isPlaybackReady()`), chaque échec est
  **nommé par platine** (`arrangementStemsMissingMessage`, `arrangementEngineMissingMessage`) et même une
  **annulation est nommée** (`ARRANGEMENT_LAUNCH_CANCELLED`) : plus aucun `return` muet dans ce chemin.
  Côté moteur, `Player.playStems()` **lève** quand aucun stem n'a pu démarrer (« aucun stem démarré
  (deck X) — buffers absents ou indécodables ») au lieu de laisser `stemPlaying = false` — cas où la
  position retombait sur l'élément `<audio>` immobile et figeait tout à `00:00` en silence ; l'**entrée
  différée de B** (`entryBar`, ALC-311) surveille elle aussi son `play()`. Les **offsets de départ** sont
  assainis par `sanitizeArrangementPosition(v)` (`NaN`, `Infinity`, négatif ou type inattendu → `0` +
  `console.warn`), ce qui interdit une boucle de partition bloquée avec deux tempos très éloignés
  (107.3 vs 165.0 BPM normalisé). Enfin l'**erreur n'est plus jamais cachée** : le bandeau d'action
  unifié au-dessus du Rouleau affiche `arrangementError` en chip rouge `role="alert"` (avec `title`
  complet), là où le DJ regarde les compteurs — le pupitre ne couvrant qu'un onglet, un message qui n'y
  vivait que là pouvait passer inaperçu.
  **Traçage du clic `▶ Écouter la partition` (ALC-317)** : dans une application Tauri la console du
  WebView n'est pas visible pour un utilisateur normal — une trace qui ne vit que dans `console.*`
  équivaut à un silence total. Le module pur `src/lib/utils/arrangementTrace.ts` fournit donc deux
  canaux simultanés : `arrangementTraceLine(step, detail)` (une ligne horodatée `hh:mm:ss.mmm étape →
  détail`, tronquée à 300 caractères), l'anneau `pushArrangementTrace(current, line, limit = 12)`
  (plus récente en tête, sans doublon empilé), `arrangementTraceSummary` pour l'infobulle,
  `arrangementTraceErrorLine` (préfixe `[ARR-LAUNCH-ERR]`) et `arrangementTraceLog` (jamais bloquant).
  Le store expose l'anneau réactif `arrangementTrace` et `traceArrangement(step, detail, isError)` :
  la **première trace est posée dans le handler du bouton** (donc un anneau vide après un clic prouve
  que le DOM n'a pas déclenché le handler), puis à l'entrée de `toggleArrangementPlayback()` (partition,
  `starting`, `playing`), à l'annulation, à l'entrée de `launchArrangementScore()` (partition, platines
  chargées, statuts de stems) et sur **chacun des 11 points de sortie** qui renseignent
  `arrangementError`, jusqu'à `launch:lecture` (transports posés) et `launch:OK`. Le moteur gagne un
  canal `onTrace` + `trace()` : `play()` trace le chemin réellement choisi (STEMS / mono / abandon),
  journalise le refus « mode stems actif mais aucun stem décodé » **avant** de lever et l'échec de
  `audio.play()` ; `playStems()` trace son entrée (offset, buffers disponibles n/4, verrou stems),
  l'abandon sur génération annulée, le refus « aucun stem démarré » et le succès. Le branchement se fait
  sur **tous** les `Player` via `registerPlayer` (`wirePlayerTrace`), car les platines créent leur
  Player de leur côté (`DeckA/DeckB.svelte`). Enfin le bandeau d'action unifié affiche la **dernière
  trace** (chip `data-testid="arrangement-trace"`, infobulle = anneau complet) à côté du chip d'erreur
  `role="alert"` : un clic ne peut plus produire un silence total, ni dans l'interface ni en console.
  **BPM anti-harmoniques, downbeat réel et Beat Nudge ±1 temps (ALC-318)** : `src-tauri/src/audio.rs`.
  (1) **Tempogramme normalisé et pondéré** — `autocorr_overlap(s, lag)` divise explicitement par le
  nombre d'échantillons superposés (`N − lag`, version interpolée `interp_autocorr_overlap`) ; la forme
  historiquement en place (Pearson) neutralisait la longueur de recouvrement mais pas l'énergie de
  répétition, ce qui avantageait mécaniquement les lags courts (tempos 150–175 BPM). `metric_score(onset,
  bpm, hop_s)` combine alors la périodicité (TPS) avec ses **rééchantillonnages métriques ×0,5** (niveau
  demi-temps / mesure) et **×0,33** (temps fort de mesure), **retire** les harmoniques supérieures
  (`×2` croches, `×1,5` croche pointée / triolets) et applique un prior gaussien **recentré sur la plage
  fondamentale 108–112 BPM** (centre 110, σ 22) borné à la fenêtre **68–148 BPM** (hors fenêtre → score
  nul). (2) **Résolution d'octave conservatrice** — `resolve_metric_octave(bpm, score)` conserve tel quel
  un candidat **déjà dans la fenêtre** (les valeurs exactes verrouillées par ALC-152→ALC-258 ne bougent
  pas) et ne replie qu'un candidat **hors fenêtre** (accrochage croches ×2, croche pointée ×1,5, ou
  demi-temps ~40 BPM) vers son meilleur sous-multiple / multiple restant dans la fenêtre ; appliqué en
  **dernier étage** d'`analyze_bpm` sur le segment percussif. (3) **Calibration par stems** —
  `bpm_from_stems(drums, bass)` mesure le tempo sur l'**attaque du bas du spectre** (kick `drums`
  < 120 Hz renforcé par la ligne de basse) au lieu du mix drums seul, et remplace `analyze_bpm(&drums)`
  dans la télémétrie `stems_meta.json` (la garde `refine_drums_bpm` ±10 % vs référence est conservée).
  (4) **Downbeat réel** — `first_downbeat_seconds_f` reconnaît le **premier transitoire percussif
  significatif** (une trame à ≥ 1,5 × seuil suffit, sinon la paire consécutive ≥ seuil d'ALC-253-1) et
  l'**affine à 5 ms près** : un kick démarrant juste après un silence d'encodage de 80 ms était ignoré et
  le downbeat tombait un temps plus loin (0,500 s au lieu de 0,080 s à 120 BPM). (5) **Origine de mesure**
  — côté TypeScript, `alignPhaseOnDownbeat({positionA, firstBeatA, firstBeatB, beatSecB})`
  (`src/lib/utils/arrangementPhase.ts`) calcule B depuis les **temps écoulés depuis le downbeat réel de
  chaque platine** (`beats = round((posA − firstBeatA)/beatSecB)`) au lieu de recopier la position de A :
  c'est ce qui fait tomber le Temps 1 de B **pile** sur celui de A, sans l'offset du silence d'encodage ;
  `alignTempoAndPhase()` l'utilise (branche hors Auto-Mashup) avec un `seek()` du `Player B` — déplacement
  sans couper le son. (6) **Beat Nudge ±1 temps** — `nudgePhaseSeconds(position, beats, beatSec,
  duration)` (pur, borné à `[0, durée]`) et `nudgeDeckBPhaseBeats(beats)` (tempo maître pendant une
  partition, sinon tempo effectif de B ; `seek` échantillon-près, transport conservé, trace
  `[ARR-LAUNCH]`), exposés par deux touches compactes **`◄ -1 tps`** / **`+1 tps ►`** dans l'**Étape 1 ·
  Rythme** du Beatgrid, à côté d'« Aligner Tempo & Phase » — de quoi rattraper en un clic une entrée
  vocale en levée (anacrouse).
  **Câblage stems vérifié, cohérence BPM/Downbeat et non-régression (ALC-319)** — (1) **Câblage** :
  `stems.rs::ensure_stems_meta` monte bien `audio::analyze_stems_telemetry`, qui mesure le tempo via
  `bpm_from_stems(&drums, &bass)` et le downbeat via `first_downbeat_seconds_f(&drums, sr)` ;
  `run_separation` et `stems_meta_for_source` propagent la référence BPM — aucun appel manquant.
  (2) **Cohérence du cache** : helper pur `stems_meta_bpm_is_coherent(cached, reference)` — tolérance
  **±12 %** de la référence **et de ses octaves binaires (×2 / ÷2)** : un cache au double ou à la
  moitié est la même grille à l'octave près et n'est plus recalculé ; les rapports **non binaires**
  restent refusés (×1,25 « 163,4 vs 130,3 », ×0,80, ×1,33, ×4/3), ainsi qu'un bpm absent / nul / `NaN`.
  (3) **Cache v2 durci** : le downbeat doit être **présent ET strictement positif** — quatre chemins
  explicites : cohérent + downbeat OK → lecture seule ; cohérent + downbeat manquant/nul → purge +
  recalcul complet ; bpm biaisé + downbeat OK → écrasement léger du seul `bpm` (ALC-243-2 conservé) ;
  bpm biaisé **et** downbeat manquant/nul → **recalcul complet** (auparavant le `bpm` était corrigé en
  laissant le downbeat absent, privant les grilles de calage de phase de leur origine).
  (4) **Décision TS unique** : `resolveStemsTelemetryBpm(telemetryBpm, knownBpm) -> { bpm, recompute }`
  (`stemMix.ts`, fonction **pure**) porte la règle d'`applyStemsTelemetry` ; un cache biaisé ~1,25 /
  ~0,80 n'est jamais appliqué — il déclenche au plus une purge + recalcul dont le résultat repasse par
  la même règle ; les octaves binaires (±8 %) sont appliquées telles quelles. (5) **Source du downbeat
  vérifiée** : `firstDownbeatSeconds` n'est alimenté **que** par la télémétrie stems (`analyze_track`
  ne le fournit pas, aucune source ignorée) ; ses trois consommateurs (Aligner Tempo & Phase, `◄ -1 tps`
  / `+1 tps ►`, `launchArrangementScore`) passent par `firstBeatSecOf` / `alignPhaseOnDownbeat`.
  (6) **Non-régression** : 2 tests Rust (cohérence du cache — octaves acceptées, ratios non binaires
  refusés ; cache empoisonné ×1,25 sans downbeat écrasé avec un downbeat ≈ 0,080 s malgré 80 ms de
  silence d'encodage, idempotence au second passage, recalcul forcé si le downbeat est nul) et 3 tests
  Node (`stemsTelemetryChain.test.ts`, chaîne réelle `applyStemsTelemetry` → `alignTempoAndPhase` →
  `nudgeDeckBPhaseBeats` avec deux downbeats distincts 0,080 s / 0,320 s, nudge au tempo **validé**,
  phase conservée).
  **Entrée vocale précoce et respiration structurelle (ALC-320)** — plan continu OST × vocal
  (`stemMix.ts`). (1) **Plafond d'entrée en MESURES** : `OST_ENTRY_MAX_MEASURES = 8` — l'entrée de la
  voix est bornée à 8 mesures après le downbeat percussif de A (~16 s à 120 BPM) ; ALC-253-2 appliquait
  `min(8, …)` à un compteur de **blocs de 4 mesures**, soit **32 mesures ≈ 64 s** : c'est cet écart qui
  laissait l'auditeur attendre 30–45 s sur l'intro. La quantification reste alignée sur les blocs de
  4 mesures (≤ 2 blocs) et le plan expose `entryDelayMeasures`. (2) **Première phrase chantée
  significative** : `extractVocalStanzas` fournit la première phrase réelle (≥ `VOCAL_PHRASE_MIN_SECONDS`
  ou une demi-mesure) et elle prime sur le repère d'enveloppe quand elle démarre plus tôt — l'intro
  **non chantée** du stem vocal est sautée au lieu d'être rejouée par-dessus l'OST ; `vocalPhraseSeconds`
  est exposé par le plan, avec repli sur le repère fourni si aucune phrase n'est détectable.
  (3) **Chapitres lisibles** : `buildArrangementChapters(...) -> ArrangementChapter[]` +
  `ARRANGEMENT_CHAPTER_LABELS` (Intro / Entrée Voix / Refrain-Montée / Respiration Instru / Final),
  bornes en secondes **et** en mesures ancrées sur le downbeat de A, tri chronologique, bruit de
  quantification (< une demi-mesure) écarté. (4) **Respiration garantie** : les fenêtres de respiration
  détectées sont reprises telles quelles (jamais dupliquées) ; si le chant tournerait plus de
  `VOCAL_CONTINUOUS_MAX_MEASURES = 32` mesures sans respirer, une fenêtre de
  `RESPIRATION_MIN_MEASURES = 4` mesures est synthétisée au milieu du bloc chanté, quantifiée aux
  mesures (aucune sur un chant court). La **même** fonction `effectiveRespirationWindows` alimente la
  partition **et** le fondeur de gain : le store passe `cont.respirationWindows` à
  `startOstBreathingFader` (des fenêtres seulement détectées laissaient la respiration garantie
  purement **affichée** — un chapitre `resp-synth` du Rouleau que l'audio ne jouait jamais), et
  `chorusEndSeconds` est passé à l'identique des deux appels. (5) **Store / Rouleau** : état `ostChapters` alimenté par le plan
  dans `launchAutoVocalSyncOst` (remis à zéro avec lui) ; le Rouleau affiche une ligne **STRUCTURE** —
  chips `M<bar> <libellé>` colorées par nature (or / émeraude / bleu / laiton / gris), infobulle avec
  bornes de mesures, bornes en secondes et mention « voix coupée », `tabular-nums`, masquée sous `lg`
  pour ne jamais serrer la phrase de conduite. (6) **Aucune coupure sèche** — *effective* : la structure est une
  *lecture* du plan — le fondeur de respiration (fondu 180 ms out/in, gate 60 ms) et les rampes douces
  de stems d'ALC-312 (`setStemGainSmooth`, 90 ms) restent les seuls chemins de gain, sans seek ni
  re-coupe. Une extinction **fondue longue** (`setStemVolume(..., 0, rampMs ≥ 100)`, la respiration à
  180 ms) n'est plus court-circuitée par le mute immédiat de l'`<audio>` : l'élément reste audible
  jusqu'à ce que la rampe soit retombée (échéance `stemMuteNotBefore`, mute appliqué par le ticker
  200 ms) — sinon la voix était coupée sèche à gain plein et le fondu n'existait pas. Les rampes
  courtes (< 100 ms : gate 60 ms, anti-clic de seek 15/30 ms, saut de pont 40 ms *suivi d'un seek*)
  gardent le mute instantané, seule protection contre le clic de re-coupe. La **réouverture** après
  respiration est à 180 ms (seule la première ouverture d'ENTRÉE VOIX reste à 60 ms) : sortie et retour
  symétriques. (7) **Tests** : nouveau `tests/vocalEntryRespiration.test.ts` (4 cas — plafond de 8 mesures
  avec quantification en blocs et cas immédiat ; phrase chantée précoce préférée à un repère tardif de
  40 s + repli ; chapitres lisibles, respiration garantie sur chant long, aucune sur chant court,
  fenêtres détectées reprises sans doublon ; respiration **garantie présente dans `respirationWindows`**
  et affichée une seule fois), test `tests/stemsStop.test.ts` (+1 : `<audio>` `!muted` pendant le fondu
  180 ms, mute instantané conservé à 30 ms) et test ALC-253-4 corrigé (son assertion « ≤ 8 mesures »
  valait en réalité 32 mesures : elle vérifie désormais le plafond en mesures et `entryDelayMeasures`).
  **Ducking contextuel, rampes douces et équilibre vocal/instrumental (ALC-321)** — (1) **Fenêtres
  critiques pures** (`stemMix.ts`) : `computeContextualDuckWindows` détecte les passages où un
  frottement harmonique est probable — **modulation** = clé locale du segment **dissonante** avec la clé
  principale (via `relationFrom` / `isDissonant` d'ALC-143 : écart ≥ 3 quintes hors relatif, aucune
  formule dupliquée) et/ou **densité** = `rmsMid` du segment ≥ `CONTEXTUAL_DUCK_MID_RATIO` (1,35) × la
  **médiane** robuste du morceau — fenêtres contiguës fusionnées (une seule rampe), fenêtres <
  `CONTEXTUAL_DUCK_MIN_SECONDS` (1 s) écartées, aucun segment ⇒ aucune fenêtre. (2) **Gain contextuel**
  — `contextualOtherGain(fenêtre, voixActive)` : voix inactive ⇒ 1 (on ne creuse jamais le mix pour
  rien), sinon `CONTEXTUAL_DUCK_TARGET_GAIN = 0,30` borné à `[0,01 ; 1]`, donc **jamais une coupure** ;
  `contextualDuckWindowAt(windows, t)` et `CONTEXTUAL_DUCK_RAMP_MS = 120` (plage demandée 90–140 ms).
  (3) **Loi de gain pure** `contextualStemGain(stem, muted, volume, duckGain)` : `(mute ? 0 : volume) ×
  facteur`, le facteur ne s'appliquant **qu'au stem `other`** — drums et bass gardent leur groove (le
  conflit harmonique est dans les médiums/harmonie, pas dans le rythme) et un stem coupé par le DJ reste
  coupé net. (4) **Store** : `contextualDuckWindows` / `contextualDuckActive` + registre
  `_contextualDuckGain` par platine ; `applyStemMutes` intègre le facteur via la loi pure (aucun second
  écrivain de gains) ; `setContextualDuck(id, gain, rampMs)` idempotent ; `releaseContextualDuck()` est
  appelé par `stopOstBreathingFader` — le mix ne reste **jamais** adouci après la fin du mashup.
  (5) **Application en lecture** : la boucle du fondeur de respiration
  (`startOstBreathingFader(..., duckWindows)`) évalue la fenêtre active à l'instant réel et n'applique le
  ducking que si la voix est **réellement audible** (gate ENTRÉE VOIX ouvert **et** stem `vocals` non
  muté) ; hors fenêtre ou voix coupée, retour immédiat au nominal en 120 ms. (6) **Vocal Pocket combiné**
  (`player.ts`) : `vocalPocketDepthDb(duck)` — −3,5 dB nominal, **réduit à −2 dB** quand `other` est déjà
  adouci (deux atténuations empilées dans les mêmes médiums creuseraient le mix pour rien) ;
  `setVocalPocket(active, depthDb)` borne la profondeur à `[−6 ; −0,5]` dB et **ignore une
  reprogrammation** quand l'état et la profondeur sont inchangés (la boucle 60 fps peut l'appeler à
  chaque frame) ; `VOCAL_POCKET_DB = VOCAL_POCKET_DB_BASE` (source unique côté module pur) ; la pocket
  suit désormais la voix en lecture **mashup** (AUTO-MASHUP) en plus de la partition IA — la lecture
  simple d'une piste reste intacte. (7) **Cohérence média** : `setStemVolume` / `setStemGainSmooth`
  continuent d'appeler `syncStemMediaState` — un stem **adouci mais audible n'est jamais muet**, une
  extinction fondue retient le mute le temps de la rampe, une extinction nette (`rampMs 0`) mute
  immédiatement (non-régression ALC-249-1/ALC-320). (8) **Tests** : nouveau
  `tests/contextualDuck.test.ts` (2 cas — fenêtre modulante `3B` vs `8A` et pic médium, retour nominal dès
  que la fenêtre ou la voix s'arrête, loi de gain drums/bass intacte, fusion des fenêtres contiguës,
  fenêtres courtes écartées, entrées dégénérées ; `Player` avec `AudioContext` mocké : ducking doux de
  `other` sans toucher vocals/drums/bass, `getStemMediaState()` cohérent, profondeur de pocket −3,5/−2 dB
  et bornes, idempotence, transitions de chapitres).
  **Jeu croisé des stems A/B, compléments de respiration et réverbération adaptative (ALC-322)** — (1)
  **Loi générale de gain de stem** : `modifiedStemGain(stem, muted, volume, mod, {djOverride})` porte
  désormais toute la logique (la loi d'ALC-321 `contextualStemGain` y **délègue**, son API est
  conservée) ; `StemGainModifier { factor?, openGain? }` — le `factor` (0,01…1) ne s'applique **qu'au
  stem `other`** (drums, bass et voix gardent leur gain : le conflit de ducking est **spectral**, pas
  rythmique) et `openGain` **force** le gain d'un stem pendant une fenêtre **même s'il est muet par un
  preset** (acapella → `other` muet, riff prêté). (2) **Le geste du DJ prime** : `djOverride` neutralise
  toute ouverture forcée — un stem que l'utilisateur vient de couper n'est **jamais** rouvert par
  l'automate (`toggleStemMute` marque l'override **et** relâche immédiatement le complément en cours).
  (3) **Jeu croisé des platines** : `computeRespirationComplements(respirationWindows)` — pendant chaque
  respiration instrumentale, la platine **vocale** prête son stem `other` (riff/mélodie de la piste
  chantée) au gain `RESPIRATION_COMPLEMENT_GAIN = 0,35`, puis le referme à la sortie ; respirations plus
  courtes que `RESPIRATION_COMPLEMENT_MIN_SECONDS` (2 s) écartées, bornes et gains bornés,
  `respirationComplementAt(complements, t)` donne le complément actif. La voix se tait, un élément
  mélodique prend le relais, la voix revient : **aucun trou instrumental sec**. (4) **Store** :
  `_stemModifiers` (par platine et par stem) et `_djStemOverride` remplacent le simple facteur d'ALC-321 ;
  `applyStemMutes` applique la loi générale (toujours **un seul écrivain de gains**) ;
  `setStemComplement(id, stem, gain|null, rampMs)` **idempotent** (ouverture **et** fermeture) ;
  `releaseContextualDuck()` libère facteurs, compléments, overrides DJ et la liste des respirations ; la
  boucle du fondeur de respiration ouvre/ferme le complément via `respirationComplementAt`. (5)
  **Shared Glue Reverb adaptative** : `reverbWetForTrack({baseWet, midCongestionScore,
  vocalActivityRatio})` réduit le dosage `wet` proportionnellement à l'encombrement médium et à la
  densité vocale (`GLUE_REVERB_DENSITY_TRIM = 0,4`), avec **plancher** `min(base, GLUE_REVERB_MIN_WET)`
  (jamais d'assèchement, et jamais d'**augmentation** d'un dosage volontairement sec) et **plafond**
  `GLUE_REVERB_WET_CEILING` (0,3, miroir de `GLUE_REVERB_MAX_WET`) ; appliqué aux **deux** platines au
  lancement du mashup (trace `reverb wet`) et **restauré** au nominal dans `stopOstBreathingFader` ;
  nouveau lecteur **`Player.glueReverbWet()`** — attention `this.wetGain` est le nœud wet du **RACK FX**,
  la lecture du bus partagé passe par `bus.wet`. (6) **Tests** : nouveau
  `tests/crossDeckStems.test.ts` (4 cas : compléments de respiration et loi croisée avec DJ prioritaire ;
  ducking contextuel — activation sous voix, retour nominal, drums/bass/voix préservés, mutes manuels
  respectés, facteur borné ; dosage de reverb monotone avec plancher/plafond et jamais d'augmentation ;
  `Player` avec `AudioContext` mocké — `getStemMediaState()` cohérent à chaque ouverture/fermeture de
  complément, dosage `wet` appliqué, borné puis restauré).
  **Cohérence des chapitres et fin de séquence propre (ALC-323)** — (1) **Chapitres normalisés** :
  `normalizeArrangementChapters(chapters, {measureSec, minMeasures, firstDownbeatSeconds})` — tri
  chronologique, fusion des **doublons stricts**, suppression des **micro-chapitres** (<
  `ARRANGEMENT_CHAPTER_MIN_MEASURES` = 1 mesure), suppression des chapitres **entièrement contenus dans
  un chapitre de même nature** (doublon parasite), **libellé toujours re-dérivé** du libellé canonique,
  bornes en mesures recalculées. Les chapitres ne sont **jamais découpés** : une respiration est
  *nichée* par nature dans la section chantée (elle doit rester visible **et** jouée) et un Final peut
  chevaucher la fin d'un refrain. `buildArrangementChapters` renvoie désormais sa liste normalisée
  (un seul endroit porte l'ordre et l'unicité) ; entrées `null`/`[]`/bornes `NaN` ou inversées →
  ignorées, jamais d'exception. (2) **Rouleau** : les chapitres de la partition IA sont **dédoublonnés
  par mesure** avant le calcul des bornes — une timeline bavarde avec deux entrées sur la même mesure
  produisait `endBar = bar − 1` (durée négative = bloc aberrant, deux blocs superposés) ; filtre final
  `endBar >= bar`. La ligne **STRUCTURE** est bornée à **6 repères** choisis par importance (Intro,
  Entrée Voix, Respiration Instru, Refrain, Final — le Final restant toujours visible) plus un compteur
  **`+N`** discret : la ligne ne peut plus comprimer la phrase de conduite ni faire déborder le Rouleau
  (`h-screen overflow-hidden` préservé, aucune hauteur ajoutée). (3) **Fin de séquence** : méthode
  **unique** `releaseSequenceModulations()` — arrête ducking OST, découpage de phrases et fondeur de
  respiration (qui relâche ducking contextuel, compléments et overrides DJ), remet `_lastBreathIn`,
  `contextualDuckActive`, `contextualDuckWindows`, `_stemModifiers`, `_djStemOverride` et `ostChapters`
  à l'état de fin de séquence, restaure le dosage nominal de la réverbération partagée et relâche le
  Vocal Pocket des deux platines ; appelée par `stopDeck(id)` dès qu'aucune platine ne joue plus
  (**arrêt net = fin de séquence**) et par `stopArrangementScore()`. (4) **Source unique** : l'état
  canonique est la fonction **pure** `sequenceTeardownReset({reverbWet})` — le store l'applique, les
  tests la vérifient. (5) **Tests** : nouveau `tests/sequenceTeardown.test.ts` (2 cas — chapitres
  ordonnés sans doublon strict/parasite ni micro-chapitre, respiration nichée conservée, bornes jamais
  inversées, `NaN` ignorés, plan réel inchangé et idempotent, ≤ 6 repères de structure ; fin de séquence
  — état canonique complet, mix nominal retrouvé pour chaque stem, mutes de preset respectés,
  réverbération restaurée, idempotence).
  **Galvanomètres sur signal réel, allègement harmonique/tempo et fin de séquence propre (ALC-324)** — (1)
  **Mesure réelle du niveau** (`src/lib/utils/meterLevels.ts`, module **pur**) : `readMeterSamples`
  accepte la voie **flottante** (`getFloatTimeDomainData`, pleine résolution) ou les **octets signés**
  (repli) et renvoie `{ rms, peak, clipped }` en dBFS, borné au plancher `METER_FLOOR_DB = −60` (jamais
  `-Infinity` ni `NaN`) ; `Player.read()` privilégie le tampon flottant `floatBuf` — l'analyseur étant
  placé **après** le fader de canal, le Rack FX et le Bus Glue, la mesure est « post-gain / post-fader »,
  y compris en lecture multi-stems ; `clipped` signale la crête pleine échelle. (2) **Balistique pure
  partagée** : `easeMeterValue` (attaque 30 ms / relâchement 300 ms, une étape d'amortissement
  exponentiel bornée à l'échelle), `needleAngleForDb` (butée gauche −38° au repos, échelle linéaire
  jusqu'à +24°, bornée des deux côtés), `nextPeakState` (un pic ≥ 0 dBFS allume le témoin **et** arme un
  maintien de 1,2 s, relancé par tout pic suivant, niveau de maintien décroissant à 18,75 dB/s),
  `meterRestState()` ; `DeckA.svelte` / `DeckB.svelte` remplacent leur balistique **inline** par ces lois
  (comportement identique, désormais testable hors navigateur). (3) **Témoin PEAK / CLIP** : le voyant
  s'allume à 0 dBFS et bascule en **« CLIP »** rouge incandescent
  (`.vz-jewel-lamp[data-clip='true']`, pulsation 620 ms, charte Venezia respectée) quand la crête vraie
  atteint la pleine échelle ; `setLevels(id, rms, peak, clipped)` remonte `clippedA` / `clippedB` et
  `isClipping` est déduit de la **crête réelle** (fini l'estimation sur le niveau moyen). (4) **Retour en
  butée gauche** : à l'arrêt ou en pause la cible de l'aiguille redevient `METER_REST_DB` (fondu amorti
  300 ms) et le témoin retombe au repos ; `releaseSequenceModulations()` appelle `resetLevels('A')` et
  `resetLevels('B')` — aucune aiguille ni voyant figé après une fin de partition ou un arrêt net.
  (5) **Allègement harmonique / spectral** : `mashupClashVerdict({camelotA, camelotB, bpmA, bpmB,
  effectiveBpmA, effectiveBpmB})` — écart **harmonique** via `relationFrom` / `isDissonant` d'ALC-143
  (≥ 3 quintes hors relatif = conflit, +2 quintes = tension) et écart de **tempo symétrique**
  (×1,2333 et ÷1,2333 valent le même écart ; normalisation d'octave d'ALC-212 : > 20 % = conflit,
  > 12 % = tension) ; facteurs `HARMONIC_CLASH_FACTOR = 0,4`, `HARMONIC_TENSION_FACTOR = 0,65`, conflit
  double au plancher `OTHER_COST_MIN_FACTOR = 0,25`. (6) **Application** : les deux registres
  d'allègement (fenêtre critique d'ALC-321 et écart harmonique/tempo d'ALC-324) sont combinés par
  `combineOtherFactors(...)` — c'est le **plus fort** qui s'applique, jamais la somme — et
  `applyStemMutes` reste le **seul écrivain des gains** ; `setHarmonicClash(id, factor)` (idempotent,
  rampe douce) est appelé au lancement du mashup d'après les clés et les tempos **effectifs**, avec une
  trace `[ARR-LAUNCH] allègement …` ; `drums`, `bass` et `vocals` ne sont jamais touchés, `_djStemOverride`
  et les mutes manuels du DJ restent rois, et le registre est remis à 1 en fin de séquence. (7) **Tests** :
  nouveau `tests/meterAndClash.test.ts` (4 cas — mesure pleine échelle ≈ −3 dBFS RMS / 0 dBFS crête +
  saturation, voie octets équivalente, silence au plancher, conversions bornées ; balistique — attaque
  ≈ 43 % de l'écart en une trame, relâchement amorti, bornes jamais franchies, retour en butée gauche ;
  témoin PEAK — allumage, maintien 1,2 s, extinction, relance ; allègement — clés voisines inchangées,
  ≥ 3 quintes et +2 quintes allégées, tempo symétrique, conflit double au plancher, « plus fort gagne »,
  drums/bass/voix intacts et mutes du DJ préservés).
  **Phrase-Synced Vocal Slicing — OST 1.0x (ALC-237)** : en profil OST, le mixage **ne modifie plus
  aucun tempo** — l'OST ET le vocal jouent à leur `playbackRate` **1.000** (bande originale 131.2 BPM,
  voix 122.6 BPM → timbre et clé **100 % préservés**, fin de la voix accélérée / +1,17 demi-ton de
  *How Deep Is Your Love* 122.6→131.2, et plus aucun étirement de la nappe orchestrale). La **dérive
  rythmique** (~7 % entre 122.6 et 131.2 BPM) est absorbée en **découpant le vocal strophe par
  strophe** (`extractVocalStanzas`) et en **recalant chaque strophe sur un temps fort (downbeat) de
  l'OST** jouée à 1.0x : `computePhraseSyncedVocalPlan` produit `slices [{ airSeconds,
  vocalFileSeconds }]` avec `airSeconds` **quantifié sur la grille** `60/131.2` s (et `gridOffsetMs`),
  et le store **re-seeke le lecteur vocal à chaque frontière de phrase** (`startPhraseSyncSlicing`,
  rAF 60 fps, arrêt propre sur pause/stop) — le silence de respiration entre les strophes sert de
  tampon, sans aucun `detune` ni `playbackRate ≠ 1`. Le déclenchement du vocal reste synchronisé en
  temps réel (`target = ostEntrySeconds`, temps réel = temps fichier à 1.0x). Le plan
  `computeOstMashupTempo` (ex-« l'OST glisse vers le vocal ») reste exposé comme utilitaire pur testé
  mais n'est **plus appliqué** au pipeline. Les stems joués hors `1.000` (mode Club / fader CADENCE)
  bénéficient du **Key Lock naïf** (compensation `detune = −1200·log2(rate)` en cents, toggle
  `keyLock` exposé en télémétrie), et le **ducking orchestral est plafonné à −3.0 dB à 1 800 Hz**
  (`updateDynamicOrchestralDucking`, ALC-248-2) — les cuivres, cordes et guitares de l'instrumental
  restent pleins même en présence de dialogue résiduel (fini l'étouffement à −6.5 dB qui creusait
  l'arrangement).
  **Quantification vocale fine & respiration orchestrale (ALC-238)** : `extractVocalStanzas`
  abaisse la respiration inter-phrases à **0.22 s** (`minPauseSeconds`, repli 1 bin) ;
  `computePhraseSyncedVocalPlan` **subdivise** toute strophe au-delà de **4 mesures** en
  sous-tranches de **2 ou 4 mesures** quantifiées sur les downbeats de l'OST (palier 2 mesures si
  la dérive d'une tranche de 4 mesures dépasserait ~150 ms, `maxSliceDriftSeconds` exposé) et
  enrichit chaque `slice` de **`vocalEndSeconds`** et **`mutedWindow`**. Les **Orchestral
  Breathing Windows** (`breathingWindows [{ startSeconds, endSeconds, reason: 'intro' |
  'dialogue' | 'theme' }]`) coupent la voix sur l'**intro orchestrale** avant l'entrée du vocal,
  sur les **dialogues résiduels** de l'OST (stem `vocals` > 0.22) et sur les **thèmes
  cuivres/percussions solo** (fenêtres de 4 mesures post-refrain où le stem `other` dépasse
  0.88 × son pic global). `startPhraseSyncSlicing` applique un **fondu SORTIE 30 ms** à l'entrée
  d'une respiration / fin de strophe et un **fondu ENTREE 15 ms** pile au seek sur le temps fort
  (anti-clic 15 ms avant chaque seek) ; la réouverture respecte mutes/volumes effectifs.
  `BeatgridView.svelte` affiche les tranches en **cartouches `PHRASE N`** (repères dorés verticaux
  sur chaque `airSeconds`) et les respirations en **zones hachurées ambrées** `THÈME OST SOLO` /
  `DIALOGUE` / `INTRO`.
  **Couverture intégrale des dialogues/breaks OST (ALC-239)** : le seuil de détection des
  dialogues résiduels de l'OST passe de **0.22 à 0.12** ; les **breaks cinématographiques** sont
  en plus repérés par la **chute de batterie** (`ostStems.drums` < 0.20 × pic après l'entrée du
  premier drop > 0.50 × pic, tant que `other` ou `vocals` reste actif). Chaque fenêtre
  `mutedWindow` (hors intro, jamais étendue pour ne pas couper l'entrée vocale) est **étendue d'1
  mesure avant et 1 mesure après** (fin quantifiée au downbeat suivant), et les fenêtres distantes
  de moins de **4 mesures** sont **fusionnées en un bloc `THÈME OST SOLO` continu** — plus aucun
  chant ne coupe ni ne redémarre au milieu d'une phrase parlée (le break 02:35–02:55 de *James
  Bond 007 Theme Remix* est désormais entièrement couvert). À la sortie d'un `mutedWindow`, la voix
  ne se rouvre (fade 15 ms) **qu'au franchissement exact du `airSeconds` de la tranche suivante**
  (downbeat post-break, jamais en pleine fenêtre). **Progression vocale anti-stutter & auto-OST
  (ALC-245)** : le plan Phrase-Synced garantit des `vocalFileSeconds` **strictement croissants**
  (curseur `lastVocalCursorSeconds`, jamais de répétition de phrase en boucle) et se **ferme en fin
  de contenu chanté** — l'OST termine en solo instrumental ; la bascule **`[CLUB | OST]`** s'active
  automatiquement dès qu'une platine porte un genre de bande originale (`ost`, `cinéma`, `cinema`,
  `soundtrack`, `score`) au chargement, à l'édition des tags ou à l'ouverture du Beatgrid (sauf
  verrou manuel « club »).
  **Mashup OST continu Beatmatch + Key-Lock natif (ALC-246/247)** : depuis ALC-246, le profil OST
  joue en **lecture continue verrouillée** — l'OST reste à **1.0x**, le stem vocal est plié à
  `vocalPlaybackRate = cible/voix` (octave `[0.75..1.35]`) ; **ALC-252 : moteur stems EXCLUSIF
  `AudioBufferSourceNode` échantillon-précis** (les 4 `AudioBuffer` démarrent au même `startAt =
  ctx.currentTime + 0.015`, connectés à leurs `stemGainNodes` → EQ `lowFilter→highFilter→
  channelGain→analyser→destination` ; le **Key Lock** est assuré par `detune = −1200·log2(rate)`
  cents) — le moteur `<audio>/createMediaElementSource` a été **abandonné** (WebView2 bloque
  silencieusement plusieurs des 8 balises simultanées → stems muets) → `deckA.effectiveBpm ===
  deckB.effectiveBpm` de bout en bout, **zéro découpage haché et zéro re-seek périodique** ;
  `computeContinuousOstMashupPlan` fixe `ostEntrySeconds` et `vocalStartSeconds` sur des **downbeats
  de 4 mesures** et expose des `breathingWindows` **macro ≥ 8 mesures** (INTRO / DIALOGUE / THÈME OST
  SOLO) pendant lesquelles seul le gain vocal est fondu **180 ms** (`startOstBreathingFader`), jamais
  un seek ; ALC-247 garantit qu'un **drop actif** (`drums ≥ 0.35 × pic`) laisse toujours chanter le
  vocal (aucune fenêtre THÈME) et plafonne fenêtres et fusions à **8 mesures**. **Correctifs lecture
  vidéo (ALC-248)** — *zéro double voix* : `setStemVolume`/`setStemGain` forcent aussi
  `el.muted` sur l'élément `<audio>` dédié dès `gain == 0` (et l'unmutent dès `> 0`), en plus du
  GainNode Web Audio ; `playStems`/`seek` posent `el.currentTime = offset` sur les **4 éléments
  avant** le `Promise.all(el.play())` et le recalage de dérive inter-stems passe de 12 ms à **5 ms**.
  *Intégrité de l'instrumental* : au lancement, tout élément non muté resté `paused`/en erreur est
  **relancé** et l'état réel des 4 stems est logué (`[STEMS-DEBUG]`) ; le **Dynamic Orchestral
  Ducking** est plafonné à **−3.0 dB** (ci-dessus). *Longs ponts instrumentaux* : si le stem vocal
  contient un **pont vide ≥ 8 mesures** après le premier couplet/refrain, le plan émet
  `vocalBridgeSkips [{ triggerOstSeconds, jumpToVocalSeconds }]` (déclencheur quantifié au downbeat de
  4 mesures de l'OST, saut au downbeat de 4 mesures du couplet suivant) — le fader applique un
  **fondu 40 ms** puis avance le vocal au prochain bloc chanté (fini les ~45 s de silence). *Phase
  protégée* : pendant un **AUTO-MASHUP actif**, un clic sur `ALIGNER TEMPO & PHASE` **conserve
  l'offset d'alignement vocal** (`deckB = deckA.elapsed − ostEntrySeconds + vocalStartSeconds`) au
  lieu de remettre le deck B à `00:00`. **Zéro silence au déclenchement (ALC-249)** : chaque
  `playStems`/`seek`/`setStemVolume`/`setStemGain` **ré-synchronise l'état média** des 4 `<audio>`
  (`syncStemMediaState` sur la cible `stemDesiredGains`) — un stem audible ne reste JAMAIS
  `el.muted=true` (cause du silence total de A + B au franchissement d'ENTRÉE VOIX) ; le ducking
  orchestral ne pilote que `filter.gain` du peaking [−3, 0] dB ; la bascule B à `vocalStartSeconds`
  n'est plus sautée par les `vocalBridgeSkips` du démarrage (garde-fou cible) et un
  **`[AUDIO-WATCHDOG]`** loggue l'état réel (`muted`/`paused`/`gain`) des 4 stems de A et B à
  chaque ENTRÉE VOIX. **Zéro déclenchement différé (ALC-250)** : le `el.play()`/`seek()` au
  franchissement d'ENTRÉE VOIX est **supprimé** (bloqué par l'autoplay WebView2 ~7 s après le clic)
  — au clic AUTO-MASHUP, A **et** B démarrent dans le **même geste utilisateur**, B étant
  pré-positionnée à `vocalStart − (ostEntry − A.position)` ; seule la **voix de B** (gain 0 pendant
  l'intro) remonte à 1.0 par le **`vocalGateSeconds`** du fondeur de respiration au downbeat d'entrée
  (aucun nouvel appel à `el.play()`). Les vieux `stems_meta.json` au BPM biaisé **×1,25** sont
  automatiquement purgés et réécrits avec le `reference_bpm` quand l'écart dépasse **±12 %** (rejet
  ~1,25 / ~0,80 côté store avant application au deck). **Fiabilisation pérenne (ALC-251)** : le
  lancement AUTO-MASHUP démarre **A et B ensemble** dans le geste (`Promise.all` des `play()`), la
  vocale étant pré-positionnée à `vocalStart − (ostEntry − A.position)` ; le **gate
  `vocalGateSeconds`** ouvre sa voix en **60 ms** pile à ENTRÉE VOIX (aucun `play()`/`seek()`
  différé) ; un cache `stems_meta.json` dont le `bpm` s'écarte de plus de **±12 %** de la référence
  voit son champ écrasé avec le tempo binaire validé (`isStemsTelemetryBpmAcceptable` rejette aussi
  tout ratio ~1,25 / ~0,80 côté store) ; `ALIGNER TEMPO & PHASE` pendant un automate actif cale le
  tempo + le phasage fin (±0.5 beat) en préservant toujours l'offset structurel vocal.
  **Précision percussive & nature musical (ALC-253)** : le calage des grilles est désormais
  **ancré sur les downbeats percussifs** (`first_downbeat_seconds` du stem `drums`, détecté côté
  Rust et purgé/recalculé pour les vieux caches) — `(vocalStart − fdbB)·rate` est un multiple
  entier de **4 mesures** de A : même en anacrouse (levée avant le temps 1), la phrase tombe **pile
  sur le temps 1** du bloc, jamais à contre-temps ; **`ostEntrySeconds` ≤ 8 mesures** après le
  downbeat de A (~14 s au lieu de M33) de sorte que la voix entre dès le premier drop ; les
  `vocalBridgeSkips` sont strictement croissants ; l'utilisateur garde la main avec le **Beat
  Nudge `◄ −1T` / `+1T ►`** qui recale instantanément la platine vocale d'un temps sans couper le
  son.

### 2.4 Système & Onglets complémentaires

- **Barre de progression globale — « Fil de Laiton » (ALC-301)** : l'en-tête porte un suivi temps réel
  de **toutes les tâches longues** (Analyse MIR, Extraction Stems HTDemucs, Chef d'Orchestre IA,
  Oracle Créatif IA, Import de dossier, Export WAV des stems). Le store `taskProgress.svelte.ts`
  (logique pure testée dans `utils/taskProgress.ts`) tient la liste des tâches actives
  (`id`, `label`, `progress` `0..100` ou `null`, `accent`, `startedAt`) et expose `activeTasks` /
  `primaryTask`. Le composant `GlobalTaskBar.svelte`, monté dans l'en-tête, affiche : un **fil de
  3 px** en `position:absolute; bottom:0` collé sous la barre (`opacity:0` au repos — **aucun
  décalage de mise en page**), rempli à `{progress}%` avec la couleur d'accent (or `#edbf7a`,
  émeraude `#10b981`, bleu `#3b82f6`) ou animé d'un **balayage lumineux CSS** (`@keyframes`, aucune
  boucle `requestAnimationFrame`) quand la progression est indéterminée ; et un **cartouche compact**
  (`h-7`, `tabular-nums`, `whitespace-nowrap`, icône `progress_activity` en rotation douce, libellé
  court, `42%` ou compteur `00:07`, pastille `+{n}` avec `title` listant toutes les tâches),
  monté seulement si une tâche tourne. L'état des platines est **miroité** (`deck.isAnalyzing`,
  `deck.stemsStatus` / `deck.stemsProgress` — le vrai pourcentage d'extraction reste donc visible
  même tiroir Stems replié) via `syncMirror` qui lit la liste **hors suivi** (`untrack`), et les
  tâches impératives (Chef IA, Oracle, Import, Export) sont encadrées par `try / finally` : aucune
  tâche fantôme. `prefers-reduced-motion` fige balayage et rotations. **Visibilité garantie et couverture complète
  (ALC-304)** : l'en-tête principal est `relative z-40 overflow-visible` (voile dégradé en `rounded-xl`),
  le **Fil de Laiton** occupe **toute la largeur** du bandeau (`height: 3px`, `bottom: 0`, `z-index: 40`)
  avec une **lueur dorée de 8 px** (`box-shadow: 0 0 8px rgba(237,191,122,0.75)`) et un liseré laiton
  pour rester repérable même à 0 % ; en mode indéterminé, un **faisceau doré de 35 % de largeur** balaie
  le fil en continu (`@keyframes`, aucune boucle `requestAnimationFrame`). Le **cartouche** est monté
  **juste à côté de `MOTEUR AUDIO`** (`h-7 px-2.5 text-xs tabular-nums whitespace-nowrap`, bordure
  laiton `#edbf7a/60`, fond `#201a17`, icône `progress_activity` en rotation, `42%` ou chronomètre
  `00:0n` rafraîchi chaque seconde, pastille `+{n}`) et les **six opérations longues** sont couvertes :
  `GÉNÉRER IA` (`chef-ia`, `CHEF IA • DEEPSEEK V4.1`), **pré-roulage de `▶ EXÉCUTER`**
  (`executer-partition`, `CALAGE & LANCEMENT`, extraction des stems + tempo + préparation des platines
  jusqu'au démarrage effectif, `try / finally`), Extraction Stems HTDemucs (`stems-A/B`, `%` réel),
  Analyse MIR (`mir-A/B`), Oracle Créatif (`oracle-ia`) et Import de dossier (`import-dossier`).

- **POWER OFF** (bouton d'extinction) : purge les caches côté frontend puis **ferme proprement**
  l'application Tauri via la commande `exit_app`.
- **Onglet LIBRAIRIE** (`LibraryView.svelte`) : catalogue musical **local et persistant**
  (base **SQLite** `library.db`, backend Rust `library.rs`). On y **archive** les platines A/B,
  **importe récursivement un dossier** (mp3/flac/wav/m4a/ogg analysés en BPM & clé Camelot par le
  moteur MIR), **recherche** instantanément, filtre par compatibilité (**TOUS** / **COMPATIBLE A** /
  **COMPATIBLE B** / **★ DUOS**) et trie (**AFFINITÉ** / **CLÉ** / **TEMPO**). Chaque piste peut être
  **pré-écoutée au casque** (▶/❚❚ via `convertFileSrc`), **chargée** sur la Platine A ou B (badge
  « SUR PLATINE A/B ») ou **retirée** du catalogue (×). La cartouche **Suggestion Mashup** de
  l'Oracle affiche la meilleure association détectée par le matcher (`mashupMatcher.ts`) et permet
  de la **valider en duo ★** ou de l'**envoyer sur la platine libre**. La platine de
  **référence** du calcul (affinité, labels harmoniques, Δ BPM) **suit le filtre actif** :
  `COMPATIBLE B` → Platine B, sinon Platine A (repli si non chargée) ; toute piste **déjà chargée**
  sur une platine (SUR PLATINE A / SUR PLATINE B) n'obtient plus de **score d'affinité**, est
  **classée en bas de liste** et est **exclue** des compteurs et listes filtrées **COMPATIBLE A/B**
  et de l'**Oracle** (aucune auto-association) pour ne jamais gonfler les vrais partenaires. La
  détection repose sur **`isSameTrack(lib, deck)`** : `filePath` normalisé (`\`→`/`, minuscules,
  espaces retirés) ou, en repli, titre ET artiste normalisés. La cartouche
  Oracle propose **« CHARGER LE DUO → A & B »** à platines vides (sinon envoi sur la platine libre) ;
  la pré-écoute gagne une **barre dorée de scrubbing** et un **volume casque** dédié ; le **liseré du
  badge CLÉ** est coloré selon la compatibilité (émeraude A / bleu B / doré relatif) et des **pochettes
  miniatures** (28×28, encadrées laiton) s'affichent quand disponibles ; le **GENRE** et le **TITRE**
  sont **éditables en double-clic** (commande IPC `library_update_track_meta`) et un bouton discret
  **« EXPORTER SET »** (`.m3u`/`.txt`) exporte la setlist des duos validés. Défilement interne
  `overflow-y-auto`, `h-screen overflow-hidden` préservé. **Édition manuelle des tags (ALC-232)** :
  un bouton crayon `edit` (icône Material, colonne ACTIONS élargie de 110 px à 132 px) ouvre une
  modale *Venezia 1889* centrée pour corriger **Titre, Artiste, Genre** (suggestions `Pop`, `Rock`,
  `House`, `Electro`, `Synthpop`, `Hip-Hop`, `R&B`, `Funk`, `OST / Cinéma`, `Trance`), **BPM** (plage
  DJ 40–240, boutons rapides **÷2 / ×2** contre les erreurs d'octave rythmique) et **Clé Camelot**
  (select 24 clés `1A`–`12B` avec équivalent tonal lisible, table officielle du projet), avec la case
  **« Écrire aussi dans les tags du fichier audio (ID3 / Vorbis / MP4) »** (cochée par défaut).
  La sauvegarde est atomique en SQLite et réécrit les frames embarquées via `lofty` (best-effort) ; la
  piste est **remplacée immédiatement** dans l'affichage (les scores d'affinité mashup, les filtres
  `COMPATIBLE A / B`, l'Oracle Acoustique et les Pistes Ponts se recalculent instantanément via
  `$derived`) et les métadonnées de la platine A ou B sont synchronisées si elle porte la piste
  (`isSameTrack`). **Correctif bidirectionnel (ALC-234)** : la synchronisation couvre aussi
  `baseBpm` (BPM effectif recalculé avec le `pitchPercent` courant) et `camelotLabel` (dérivé de la
  clé via la table `CAMELOT_LABELS`) ; au **chargement sur une platine**, les métadonnées éditées en
  Librairie sont appliquées **en priorité** sur les tags bruts du fichier (cache Store
  `libraryTracks`), ce qui corrige les `.wav` privés de tags ID3. Pour un fichier `.wav`, la case
  « Écrire aussi dans les tags du fichier audio » est **désactivée** dans la modale (mention
  *« Format WAV : métadonnées sauvegardées dans la base AlcheMix II (tags ID3 non supportés par WAV) »*)
  et la réécriture `lofty` est ignorée côté Rust.
- **Suivi des dossiers sources, badge NOUVEAU & purge groupée protégée (ALC-290)** : chaque import
  de dossier enregistre son **nom source** (`source_folder` — colonne SQLite migrée **idempotemment**,
  `library_import_folder(folder_path, replace_existing?)`) ; un **ré-import** du même dossier
  rafraîchit la « vague » d'import (`added_at`). Les nouvelles vagues sont identifiées par un **badge
  laiton compact « NOUVEAU »** (lot `added_at` le plus récent ou ajout < 24 h) et le tri de la
  librairie bascule **automatiquement sur `RÉCENTS`** tant qu'aucune platine n'est chargée (puis
  `AFFINITÉ` dès qu'une piste est chargée sur A ou B — le DJ garde la main ensuite via
  `setLibrarySort`). Le **nom du dossier source** s'affiche sous l'artiste (tronqué + infobulle
  `VzTip`) et un sélecteur **`SOURCE : TOUTES ▾`** filtre le catalogue par dossier source (compteurs),
  cumulable avec la recherche et les puces `TOUS / COMPATIBLE A / COMPATIBLE B / ★ DUOS`. Le bouton
  **`+ IMPORTER DOSSIER`** ouvre un mini-menu à deux entrées : **Ajouter au catalogue** (append
  simple) ou **Nouvelle source (remplacer anciens)** (pré-purge des titres hors ★ duos). Une **purge
  groupée protégée** (`PURGER ANCIENS` / `PURGER « Source »`) supprime l'ancienne vague d'import ou un
  dossier précis via `library_purge_tracks(mode, source_folder)` — **en excluant TOUJOURS les ★ duos
  validés** (`validated_duos`) — avec confirmation inline en 2 temps (4 s + `Escape`) et toast de
  bilan. `h-screen overflow-hidden`, `whitespace-nowrap`, `tabular-nums` préservés.
- **Onglet 🌐 RADAR WEB (ALC-277)** : découverte musicale **externe de secours** depuis la Librairie.
  Dès qu'une platine de référence est chargée et que le **meilleur match local de `library.db` est
  < 80 %** (ou que le catalogue compte **moins de 15 titres**), le RADAR WEB interroge automatiquement
  **Deezer** (`https://api.deezer.com/search` puis `/track/{id}` pour le BPM réel, la pochette et le
  flux MP3 **30 s**), complète la **tonalité si disponible** via MusicBrainz + AcousticBrainz
  (convertie en clé Camelot `1A`–`12B`), score chaque candidat selon le **barème AlcheMix II**
  (harmonie 50 %, tempo 35 % avec ±6 % et octaves ×2/÷2, contraste de genre 15 %), filtre à
  **≥ 75 %** et retourne **au plus 6 candidats** triés (cache mémoire **15 min** ; **hors-ligne =
  liste vide** sans erreur bloquante). L'interface ajoute un **onglet filtre 🌐 RADAR WEB**
  (compteur de résultats) ; sous `COMPATIBLE A/B`, un **bandeau compact** « Aucun titre local
  ≥ 80 % » propose d'ouvrir le panneau ; chaque candidat affiche le **badge « 🌐 WEB • 30S »**
  (ambre/cuivre), son score, sa clé/BPM, un bouton **▶/❚❚ de pré-écoute casque 30 s** (flux direct),
  un bouton **« ★ À ACQUÉRIR »** (ajoute à la **Wishlist SQLite** `wishlist_tracks`) et, pour chaque
  entrée wishlistée, un bouton **« 📂 LIER FICHIER »** qui ouvre `open_audio_file`, importe+analyse le
  fichier local dans le catalogue et le **charge sur la platine libre**. **EXPORTER SET** inclut la
  section **`# WISHLIST RADAR WEB`** (`.txt`/`.m3u`). Défilement interne `overflow-y-auto`,
  `h-screen overflow-hidden` préservé.
- **RADAR WEB multi-sources (ALC-291)** : abandon du faux message « catalogue local déjà bien
  fourni » — le RADAR renvoie une réponse **structurée** (`WebRadarResponse` : candidats + `status`
  `"ok"`/`"empty"`/`"network_error"` + `diagnostic` + `sources_queried`). Pipeline **4 sources
  gratuites sans clé API** (client `reqwest` explicite — User-Agent « AlcheMixII/1.0 », timeout 6 s
  (ALC-292) — et cache mémoire préfixé `v2:`) : **Deezer** (requête ciblée artiste+titre puis repli
  genres DJ (new wave, synthpop, funk, indie dance, house) si < 10 previews, `/track/{id}` pour BPM
  réel + ISRC),
  **ReccoBeats** (`/v1/audio-features?ids=…` par ISRC → tempo + couple `(key, mode)` converti en
  Camelot, comblant les BPM manquants et la tonalité d'AcousticBrainz), **Audius**
  (`/v1/tracks/search` avec `bpm_min`/`bpm_max` couvrant ±6 % + octaves ×2/÷2 et `genre`, ouverte aux
  remixes/édits club, `musical_key` → Camelot, URL de stream) et **iTunes Search** (toujours en
  repli, `entity=song`, `primaryGenreName` + `previewUrl` 30 s). **Scoring calibré (ALC-292)** :
  seuil d'admission **60 %**, top **8**, déduplication par (titre, artiste) normalisés ; clé inconnue
  → **harmonie neutre 72/100** avec `camelot_key = "—"` et `key_estimated = true` ; BPM inconnu →
  **tempo neutre 68/100** (un morceau écoutable 30 s sans métadonnées n'est plus bloqué à ~61 %).
  L'interface affiche le **badge de provenance** (`DEEZER • RECCOBEATS`, `AUDIUS`, `ITUNES`), la clé
  (ou « — », préfixée `~` si estimée), le BPM (ou « — »), le score et le **diagnostic réel des
  sources interrogées** ; le bouton `PURGER ANCIENS / PURGER « Source »` est remonté dans la rangée
  d'action pour gagner de la hauteur verticale. `h-screen overflow-hidden` préservé.
- **Manuel PDF haute définition (charte *Venezia 1889*, ALC-281)** : le dossier « Chef de Projet »
  est compilé **sur demande explicite** depuis **`docs/MANUEL_ALCHEMIX_II.md`** (source éditoriale
  dédiée, zéro ID interne). **Commande de régénération** :
  `python scripts/generate_doc_diagrams.py && node scripts/build-manual-pdf.mjs` — régénère les
  5 schémas PNG **300 DPI** puis compile le Markdown en `docs/exports/AlcheMix_II_Documentation.pdf`
  (Node ESM + Playwright : sommaire **paginé réel**, pieds « Page X / Y », protection
  `break-inside: avoid`). Le format `.docx` est **abandonné** (skill `docx`, `validate.py`,
  `compile-spec-docx.mjs`, `build_documentation_docx.py` et la dépendance `docx` supprimés). Les
  livrables sont ignorés par Git (`docs/exports/`) — **`docs/SPECIFICATIONS.md` reste l'unique
  source de vérité**.
- **Favicon / icônes** : monogramme vectoriel AlcheMix II intégré à l'application et au bureau.
- **AUTO-MIX (Crossfader assisté & Bass-Swap automatique)** : bloc horlogère sur la barre du
  Crossfader Master — sélecteur **8 MES / 16 MES**, bouton directionnel intelligent (**⇄ AUTO-MIX → B**
  côté A, **⇄ AUTO-MIX → A** côté B), **STOP** et **jauge de progression**. `startAutoMix(bars,
  direction)` calcule la durée **T = bars × 4 × 60 / BPM effectif** (repli à 120 BPM) puis, à **60 fps**,
  déplace le Crossfader Master vers la platine cible, exécute un **Bass-Swap** progressif sur les
  LOW EQ 120 Hz (grave sortant → −20 dB à mi-parcours, grave entrant → 0.0 dB, restauration après
  coupe du volume) et **glisse le pitch** de la platine entrante vers le tempo maître (1re moitié) si
  l'écart ≤ 6 %. Toute saisie manuelle du crossfader ou d'un LOW EQ appelle **`cancelAutoMix()`** immédiatement.
- **Pistes Ponts locales (Harmonic Bridge Finder)** : lorsque les platines A et B ont un écart
  harmonique **≥ 2 quintes** ou rythmique **> 8 %**, l'Oracle Acoustique affiche **en priorité** les
  meilleures pistes PONT issues de la **Librairie SQLite locale** (`findLocalBridgeTracks` : pivot
  harmonique 55 % + palier tempo 35 % + bonus duo 10 %, hors pistes déjà chargées), avec badge
  **LIBRAIRIE LOCALE**, score %, clé pivot et BPM, et actions **▶** (pré-écoute locale), **→ A / → B**
  (chargement + transition) ; le repli Deezer est conservé. La Librairie affiche aussi un cartouche
  **PONT A↔B** avec bouton **CHARGER PONT** pour débloquer la transition en un clic.

---

## 2.5 L'Orgue de Barbarie — vue 03 • ORGUE

Troisième cran du carrousel central, entre LIBRAIRIE et BEATGRID. Elle lit une **partition
pré-écrite** (cylindre / rouleau à picots & registres) et donne accès en un clic à l'éditeur
complet. Composant : `src/lib/components/BarrelOrganView.svelte`, monté par `MixerCenter.svelte`
dans la scène (`relative flex-1 min-h-0 w-full overflow-hidden`, transition horizontale
`{#key centerView}`) — jamais de débordement du Crossfader Master.

Ordre officiel du carrousel (source unique `src/lib/utils/viewNav.ts`) :
**01 CAMELOT → 02 LIBRAIRIE → 03 ORGUE → 04 BEATGRID → 05 STEMS IA → 06 RACK FX → 07 MIX LIVE**
(`CenterModuleId` + `CENTER_MODULES` ; pastilles, cylindre, `moduleStepDelta` et raccourcis clavier
**F1..F7** lisent ce tableau, aucun index codé en dur ailleurs).

- **Barre unique de commandes (ALC-365)** — une seule rangée `vz-organ-rail`, trois blocs nommés
  (`role="group"`), `overflow: hidden`, `min-width: 0` et gouttières chiffrées ; aucune commande
  n'existe deux fois :
  - **gauche — cylindre** : sélecteur de partition pré-écrite (`libraryIpc.listArrangementScores`,
    plancher 5 rem / plafond 10 rem), **IMPORTER JSON** (`.json`, même loi de validation que le
    collage) et **COLLER** (`navigator.clipboard` puis champ de collage) ;
  - **centre — transport** : **ÉCOUTER / PAUSE** (icône `play_arrow` / `pause`, état du store),
    **ARRÊT M1** (icône `stop`, retour à M1 / 00:00), compteur **`M<n> / M<total>`** en
    `tabular-nums`, et interrupteur **SUIVI** (`aria-pressed`, lié au rouleau par `bind:follow`) ;
  - **droite — partition** : **GÉNÉRER PARTITION** (seul point d'entrée IA ; désactivé avec raison
    `aria-describedby` tant que A et B ne sont pas chargées ; la configuration de l'IA s'ouvre
    d'elle-même au premier lancement) et **ZOOM ÉDITEUR** (jamais tronqué) ouvrant
    `ArrangementEditorModal`.
  Toutes les icônes sont des Material Symbols (16 px, `currentColor`) : aucun emoji coloré dans les
  commandes. Le bandeau d'étapes numérotées (1 CHARGER → 2 SÉPARER → 3 ÉCRIRE → 4 ÉCOUTER), la
  seconde rangée de commandes, la pastille de trace et le réglage IA isolé ont été retirés ; le
  composant `MashupPathStrip.svelte` n'est plus rendu (la loi pure `$lib/utils/mashupPath` demeure
  testée).
- **Pied de vue discret** (`vz-organ-foot`) : titre de la partition chargée, témoin
  **ZÉRO CHEVAUCHEMENT** (`aria-pressed`, `enforceNoVocalOverlap`), **SAUVER**, et **EFFACER**
  isolé par un filet pour éviter le clic accidentel. Rien d'autre.
- **Panneau MIXAGE hors de cette vue** : `MixerCenter.svelte` ne rend plus le bloc
  « MIXAGE — BALANCE & AUTO-MIX » quand `centerView === 'organ'` ; le **Crossfader Master**
  (`CrossfaderBar`) reste monté en pied de console centrale. Toute la hauteur va au rouleau.
- **Zoom éditeur** : bouton **ZOOM ÉDITEUR** (Material Symbols `zoom_in`) ouvrant
  `ArrangementEditorModal` avec toutes ses fonctions : édition bloc par bloc (mesure, libellé, stems
  Voix/Batterie/Basse/Instru en émeraude A / bleu B), filtres **HPF/LPF bornés 20–20 000 Hz**, règle
  anti-chevauchement, chronogramme 2 pistes A/B, copie/inspection JSON
  (`serializeArrangementScore` / `parseAndValidateArrangementScore`) et **APPLIQUER AU BEATGRID**.
- **Rouleau — carton perforé à huit registres nommés** (`flex-1 min-h-0`, `ArrangementRoll`) :
  quatre pistes Platine A (accent émeraude `#10b981`) et quatre pistes Platine B (bleu électrique
  `#00A3FF`), séparées par une bande de laiton. Le libellé de chaque piste est **écrit** —
  `VOIX A · BATT A · BASSE A · INSTRU A` / `VOIX B … INSTRU B` — à 10 px minimum, dans une colonne
  d'en-tête de 4,35 rem (jamais « INS » ni un glyphe à déchiffrer) ; **ce libellé est la touche du
  registre** (audible → muet → solo, `consoleState.cycleStem`, `stopPropagation` pour ne pas déplacer
  la tête) : une seule surface de contrôle, aucune seconde rangée de touches.
- **Ligne d'état intégrée** : tête de lecture `M<n> · mm:ss` (`UI_LABELS.rollPlayhead`), section
  active → prochaine transition, puis les quatre échelles de zoom **4 MES · 8 MES · 16 MES ·
  GLOBAL** sur la même ligne. Aucun texte n'est posé sur l'axe des mesures (les libellés d'écho et
  de doublage ne vivent plus que dans leur infobulle) : M1, M9, M17… restent lisibles. Sous 56 rem
  de vue, c'est la bande `STRUCTURE` qui cède, jamais un libellé. Les pastilles **LPF / HPF** gardent
  leur rail dédié (14 px, au-dessus des pistes, jamais à cheval sur une bordure de stem) et passent
  à 10 px.
- **Tactile et accessible** : relief biseauté sobre, filet lumineux supérieur, `:hover`, `:active`
  (`translateY(1px)`), `:focus-visible`, et `aria-disabled` motivé (`title` + `aria-describedby` vers
  `roll-reg-reason-A/B`). État vide : la grille graduée reste visible avec un **unique cartouche**
  (« Aucune partition chargée ») et aucune action dupliquée ; clic sur le rouleau et clavier
  **← / → / Entrée** déplacent la tête vers la mesure choisie.

- **Horloge de la partition (ALC-352)** : `syncArrangementClock()` lit la position sur le **lecteur**
  (`Player.position`) à chaque trame du `requestAnimationFrame` du moteur et la réécrit dans les
  platines A et B. Auparavant le tick lisait `deck.elapsedSeconds`, alimenté par `Player.onTime`
  (timeupdate de l'élément `<audio>` mono, ou ticker de 200 ms) : selon le chemin de lecture, ce
  rappel manquait ou arrivait trop tard — compteurs figés à `00:00`, mesure bloquée à M1, tête dorée
  et ◎ SUIVI immobiles, **et enveloppe de ducking figée** (donc Vocal Pocket inopérant). Compteur,
  tête, suivi et ducking partagent désormais la même horloge réelle.
- **Ancrage de M1 et tête voyageante (ALC-352)** : `orgueViewStart` borne le bord gauche à 1 — plus de
  « bande d'amenée » de 35 % de noir devant la partition. `orgueReadLineAt(playBar, pxParMesure,
  largeur)` fait **voyager** la tête depuis le bord (M1 exactement au bord gauche) jusqu'à sa position
  de repos (35 %), puis le papier défile et la tête reste fixe ; la fonction est continue au seuil.
  Les creux de registre (`.vz-perf.*.off`) ne dessinent plus de pavé : un simple filet de 1 px, pour
  qu'une acapella ne montre pas de blocs bleu sombre sur `BATT B` / `BASSE B` / `INSTRU B`.
- **États et Crossfader (ALC-352)** : le cartouche d'état vide dit les platines **réellement**
  chargées (« Platines A et B chargées », « Platine X chargée », « Charger les platines A et B ») et
  disparaît pendant la génération IA. Le **Crossfader Master** (`CrossfaderBar`) est rendu **hors** de
  la condition d'effacement du panneau MIXAGE : il reste en pied de colonne centrale sous 03 • ORGUE ;
  seuls l'intitulé « MIXAGE — BALANCE & AUTO-MIX » et les réglages AUTO-MIX s'effacent.
- **Garde-fou harmonique et respirations (ALC-352)** : `mashupClashVerdict` expose `interval`
  (distance humaine : « un demi-ton » pour 8A vs 1A — 5 pas de roue —, « un triton »), `semitone`
  (demi-ton ou triton) et `advice`. La conduite est honnête : **le PITCH est une cadence, jamais une
  transposition** — l'alerte propose une autre piste ou une mesure-pivot. Nouvelle loi pure
  `vocalBreathAudit` (`src/lib/utils/vocalBreath.ts`, seuil `VOCAL_BREATH_MAX_RUN_BARS` = 32) : le
  bandeau du Rouleau affiche une pastille **RESPIRATION** quand aucune mesure instrumentale ne sépare
  les phrases chantées ; rien n'est coupé automatiquement.

- **Surcouches et plans d'empilement (ALC-352)** : la barre `.vz-organ-rail` et le pied
  `.vz-organ-foot` vivent au plan **3**, la scène du rouleau `.vz-organ-stage` est un contexte
  d'empilement **isolé** au plan 0 (`isolation: isolate`, `overflow: hidden`, `min-height: 0`), et le
  Rouleau porte lui-même `isolation: isolate`. Conséquence vérifiable : la liste d'aide des neuf
  raccourcis, le bandeau de génération et le cartouche vide **ne peuvent plus être peints par-dessus**
  ÉCOUTER / STOP M1 / GÉNÉRER PARTITION / ZOOM ÉDITEUR. La liste d'aide est en plus bornée à la place
  réellement disponible (`max-height: innerHeight − top − 8`, puis défilement). Espace de respiration :
  0,25 rem sous la barre, 2 px de part et d'autre de la ligne de section (`row-gap` du rouleau).
- **Galvanomètres (ALC-352)** : `readMeterFrame` est lancée **au montage** de `DeckA` / `DeckB` et
  adopte le lecteur du store (`player ?? mixerStore.getPlayer(id)`). Auparavant elle ne démarrait que
  dans `startPlayer()`, donc après toute la chaîne asynchrone (reprise du contexte, montage des stems,
  relecture de la source) et uniquement si la façade avait déclenché le transport — au lancement d'une
  **partition**, piloté par le store, l'aiguille restait au repos pendant tout le démarrage. La mesure
  reste celle de l'analyseur **post-fader** (`Player.read()` : RMS, crête vraie, saturation) ; à
  l'arrêt, la butée gauche (`METER_REST_DB`) et les voyants éteints.
- **Entrée différée de B rattrapée (ALC-352)** : quand `deckB.entryBar` retarde l'entrée de B de
- **Départ à froid de la partition (ALC-366)** : `Player.seek()` conserve la position DEMANDÉE tant que `duration` n'est pas finie (`Number.isFinite(d) && d > 0`) — le premier clic sur ÉCOUTER ne repart plus de 00:00 quand M1 démarre à 01:18 ; la tête du Rouleau et le compteur de la platine disent alors la même chose.
- **Horloge armée dès le premier clic (ALC-366)** : la boucle `arrangementTick` est posée AVANT les `await play()` (le `finally` ne décide plus de l'armement) ; compteurs A et B, `M<n>` et tête dorée avancent donc sans cycle PAUSE → ÉCOUTER, même si le moteur de stems s'initialise en asynchrone.
- **Pause / reprise réelles (ALC-366)** : `pausePartitionPlayers()` met les DEUX lecteurs en pause et pose `paused` sur les deux transports ; la relance reprend à la position mémorisée (`_pausedScore` + `resumeBar`) et recompose l'attente restante de la platine B ; ARRÊT M1 repasse les deux transports à `stopped`.
- **Calage écrit sur la règle (ALC-366)** : quand M1 part d'un point d'entrée non nul de la piste A, la première graduation affiche `M1 → mm:ss` (`entryOffsetLabel`) au lieu de laisser lire un 00:00 qui ne correspond à rien dans le fichier.
- **Recalage exact sur la maquette « Venezia sombre » (ALC-368, passe 2)** : `sources/AlchemixII · Rouleau (maquette).html` fait foi — conteneur rouleau `.vz-reg-stack` avec filet laiton, rayon 10 px, papier `#241d16` et ombre intérieure `inset 0 0 60px #000` ; dégradé de courbure du cylindre `rgba(0,0,0,.55) → transparent 5 % / 95 %` borné à droite de la colonne d'en-tête ; perforations en fentes de rayon 15 px portant le triple dégradé de la maquette (part déjà lue `--p`, relief clair/sombre, couleur de platine `--c`) avec anneau intérieur, ombre portée et survol éclairci ; états de piste `mute` (grisé atténué) et `dim` (atténué par un solo) ; tête de lecture de 2 px en or `#C9A24A` avec halo ; chronomètre au format `mm:ss · M<n> · temps <t>`.
- **`--p` par perforation, écrit par la boucle de rendu (ALC-368, passe 2)** : l'assombrissement progressif des perforations déjà lues n'est plus un masque global — chaque perforation porte sa propre variable `--p` (0 → 100 %), écrite par la même boucle rAF que le défilement et SEULEMENT quand sa valeur change. Le défilement ne paie donc rien de plus, et la perforation se lit exactement comme dans la maquette.
- **Contrôles de stems explicites (ALC-368, passe 2)** : lois pures `muteStemControl` / `soloStemControl` (idempotentes, le solo restant encodé dans la seule carte des mutismes) et conversion dB ↔ linéaire (`stemGainFromDb` / `stemGainDb` / `stemGainDbText`, bornes −24..+6 dB) ; trois actions de store `setStemMute` / `setStemSolo` / `setStemGainDb` passant par `applyStemMutes` (rampe 15 ms, jamais une écriture directe de gain de lecteur). La colonne du rouleau porte le double codage daltoniens (pastille 8 px + badge de platine + icône de type + nom) et les boutons `M` / `S` avec le volume du registre en dB.
- **Aimantation du rouleau (ALC-368, passe 2)** : loi pure `snapBar` — au temps (quart de mesure) en zoom 4 et 8 mesures, à la mesure en 16 mesures et en vue globale ; `Maj` maintenue rend la position exacte. Le clic sur la piste l'applique via `seekToBar(..., e.shiftKey)`.
- **Arbitrage typographique 1366×768 (ALC-368, passe 2)** : les micro-libellés secondaires restent à 10 px (hauteur fixe des rails 34/30 px préservée) ; 12 px sur les repères de mesures, les intitulés d'horloge, les crans de zoom et les libellés de lignes de stems ; textes secondaires du rouleau à `#c9b79a` sur `#0e0b09` (≈ 8:1).
- **Bug d'affichage des boutons de l'Orgue corrigé (ALC-369)** : LED de l'ÉCOUTER réparée (l'expression `ledColor={...}` s'était retrouvée en texte brut dans le span compact), colonne de registre élargie de +10 px pour que « +0,0 dB » s'affiche intégralement, texte redondant « POSITION ROULEAU » retiré de la rangée 1 (nom complet en infobulle du compteur), bandeau central du Rouleau simplifié (seule la prochaine bascule « → M9 Couplet A » s'affiche), filet laiton vertical entre SAUVER et EFFACER, bouton ÉDITER / ZOOM remonté dans la rangée 2 avec bordure or vénitien.
- **Coupe-circuit audio absolu par platine (ALC-370)** : chaque `Player` porte un nœud `deckGate` (true-master, `outGain → deckGate → analyser`, dry/wet du rack FX y rejoignant) piloté par la loi pure `deckGateOpen` depuis `applyStemMutes`. Il ferme la platine quand le bloc du rouleau est vide ou que tous ses stems sont mutés, **dans les deux modes de lecture** — le mode mono / « Vocal Only » n'a aucun GainNode de stem, si bien qu'un mute n'y coupait rien auparavant. Le galvanomètre lit le signal APRÈS la porte : il retombe à la coupure.
- **Ancrage M1 des platines (ALC-370)** : `arrangementAnchorSec` privilégie `firstDownbeatSeconds` sur `gridOffsetMs` (un offset de grille résiduel ne fait plus démarrer la partition à 01:15), et les deux têtes sont re-seekées explicitement après le montage des stems, juste avant `play()`.
- **Courbes audio réelles dans les blocs du rouleau (ALC-371)** : chaque perforation dessine la forme d'onde RÉELLE de son stem (`getStemEnvelopes()` du Player, repli sur `waveformPeaks` en mono / Vocal Only), clippée au rayon de la fente, avec 24 à 120 points selon la largeur du bloc. L'alignement temporel vient de la loi pure `blockSourceWindow` (M1 = ancre de la platine, une mesure = `barSec` au BPM effectif — pitch compris), et l'échantillonnage de `sampleEnvelopeWindow`. Aucun `rAF` : le tracé suit l'état, pas le temps.
- **Ancre M1 bornée (ALC-371)** : `MAX_AUTO_DOWNBEAT_ANCHOR_SEC = 8`. Un downbeat détecté au-delà de 8 s (intro acoustique sans grosse caisse, silence d'encodage long) ne déplace plus le départ : la partition commence à `00:00`. En deçà, l'ancre reste active et supprime le silence d'encodage.
- **Colonne de registre et valeur en dB (ALC-371)** : la valeur porte une largeur réservée (`min-width: 3.7em`) et le curseur est en `flex: 1 1 0%; min-width: 0; width: 0` — sa largeur intrinsèque de `<input type=range>` ne peut plus pousser « +0,0 dB » hors du cadre ; colonne à `8rem`.
- **Vérité unique `bar → sourceSec` (ALC-372)** : `rollClockFor(deck)` expose le downbeat réel de chaque platine et la durée d'une mesure d'AXE (`arrangementBarSeconds(masterBpm)`, la loi de `arrangementBarNow`). La courbe d'un bloc et la mesure affichée viennent du même relevé — `arrangementSourceSecAtBar` en dérive. `entryBar` décide QUAND une platine s'entend (levée par `deckGate`), jamais QUEL échantillon elle joue : `posB` est calculé en position parallèle, sans la mesure d'entrée.
- **Normalisation globale par stem (ALC-372)** : `normalizeEnvelopeGlobal` ramène l'enveloppe sur son maximum de piste une seule fois, et rend inchangée une enveloppe déjà dans 0..1. Aucune mise à l'échelle par bloc : la courbe est strictement continue d'un bloc au suivant.
- **Mapping `vocals` → piste VOIX verrouillé (ALC-373)** : sur une platine mono / « Vocal Only » (`stemsStatus !== 'ready'`), la loi pure `projectCueStemsForVocalOnly` conserve `vocals` et retire toute demande instrumentale (jamais de proxy `other`). Elle est appliquée à l'identique par le moteur (`applyDeckArrangementMutes`) et par l'affichage (`scoreBounds` du rouleau) : un bloc `deckB: ['vocals']` se lit et se joue sur VOIX, BATT/BASSE/INSTRU restent vides.
- **Loi unique `bar → sourceSec` (ALC-373)** : `barToSourceSeconds(bar, {anchorSec, masterBpm, effectivePlaybackRate})` = `anchor + (bar−1) × secPerBarMaster × rate`, avec `rate = normalizePlaybackRate(1 + pitch/100)` (le ratio réellement posé sur le média, jamais `effectiveBpm/baseBpm`). `sourceSecToBinIndex` lit une enveloppe couvrant la durée NATIVE, et `sampleBlockWaveform` convertit chaque colonne d'un bloc. Le compteur, la tête dorée et la courbe partagent ce même axe.
- **Cohérence rouleau / courbes / audio (ALC-374)** : l'horloge du rouleau lit la position **fractionnaire** réelle (`arrangementPlayheadBar`) et non la mesure entière — elle n'est plus en retard de 0 à une mesure. Un badge compact `M1 @ 00:04` (`tabular-nums`, `whitespace-nowrap`, infobulle « Calage M1 → 00:04 ») dit d'où part le cylindre, seulement si l'ancre dépasse 0,05 s.
- **Rendu des courbes (ALC-374)** : aucune courbe sur un registre coupé ou une respiration (le filet 1 px d'ALC-352 reste seul) ; normalisation au **95ᵉ centile de la piste** (un pic isolé n'écrase plus la dynamique) avec compression `sqrt` et plafond `0,70` ; barres verticales d'**un seul `<path>` par bloc** (`M x y1 V y2`, `stroke-width: 1.5`, `vector-effect: non-scaling-stroke`, `shape-rendering: crispEdges`) — DOM léger même en vue GLOBALE. En mode mono / Vocal Only, l'enveloppe de repli ne se dessine QUE sur la piste VOIX, teintée laiton.
- **Une seule source et une seule échelle par piste (ALC-374)** : `deckWaveData` construit UNE entrée `lanes[stem] = { source, p95 }` hors de la boucle de rendu. Deux blocs contigus d'une même piste ne peuvent plus consommer deux tableaux ni deux échelles (cause des deux échelles observées sur `A INSTRU`), et la continuité est testée à moins de 1 % à la frontière.
- **Un registre coupé ne se dessine pas (ALC-375)** : la courbe d'un bloc est conditionnée à `seg.active && !cutByScore && laneState !== 'muted' && !seg.breath`, et un bloc coupé par le repère ne garde qu'un filet oxblood de 1 px + l'icône `content_cut` (fond transparent). Un fantôme gris rempli se lisait « il y a du contenu ici » alors que `deckGate` est fermé.
- **Une seule unité de volume (ALC-375)** : `deckVolumeDbText` (consoleDisplay) rend `+0,0 dB` / `−6,0 dB` / `−∞ dB` et sert le bandeau bas **et** les deux platines. Plus de `%` pour un volume, plus de `0.0 dB` d'un côté et `+0,0 dB` de l'autre. Le bandeau bas dit `PLATINE A/B`, jamais `DECK`.
- **Marqueur « COUPÉE PAR LA PARTITION » (ALC-368)** : le rouleau et le moteur lisent la même vérité par `mixerStore.arrangementCut(deck, stem)` — l'accès public à l'autorité du repère — et la ligne du registre porte une icône d'alerte `#b5483a` (`data-cut`, état annoncé dans `aria-label` et l'infobulle) quand la partition la coupe sur le bloc courant.
- **Galvanomètres isolés par platine, pitch et horloge verrouillés par test (ALC-368)** : un seul `AnalyserNode` par `Player`, en champ d'instance, alimenté par la sortie de SA platine (`outGain`/`dryGain`/`wetGain`) et branché AVANT le bus Glue maître ; `DeckA` pousse `setLevels('A', …)`, `DeckB` `setLevels('B', …)`. Le pitch est appliqué au `playbackRate` des QUATRE stems, sous leurs deux formes (nœuds de buffer et éléments `<audio>`), et la tête de lecture est vérifiée sur un clic de référence à tempo connu (120 BPM ⇒ 2,000 s par mesure, 96 mesures sans dérive).
- **Vocabulaire unifié et horloges nommées (ALC-368)** : `QUITTER` remplace `EXTINCTION`/`POWER OFF` ; `PLATINE A`/`PLATINE B` partout (plus de « DECK », ni de « canal primaire/secondaire ») ; les touches des platines parlent français (`LECTURE`, `ARRÊT`, `CHARGER`, `ÉJECTER`, `RECUL`, `AVANCE`, `CRÊTE`, `SATURATION`) ; la micro-LED de la touche de lecture porte le code d'état (vert `#3fb58a` en lecture, ambre `#c9a24a` en pause, gris `#6b6152` à l'arrêt) ; `POSITION ROULEAU` et `CHRONO PLATINE` nomment les deux horloges ; les raccourcis (ESPACE, ← →, MAJ) sont rappelés sous le transport.
- **Palette « Venezia sombre » et fentes du Rouleau (ALC-368)** : la maquette est posée en variables sur la scène du rouleau (`#0e0b09` fond, `#1a1510` panneaux, `#241d16` papier, or `#c9a24a`/`#8c6a2f`, ivoire `#eadbb8`, secondaire `#9c8c70`, Platine A `#3fb58a`, Platine B `#3e8fc4`, alerte `#b5483a`) ; les perforations deviennent des fentes arrondies (rayon 15 px) à relief intérieur ; l'assombrissement des perforations déjà lues est piloté par `--p` (`--roll-read-pct`, 0 → 100 %) écrit par la MÊME boucle rAF que le défilement — une écriture de style par trame, aucune réactivité par perforation ; deux dégradés d'assombrissement suggèrent la courbure du cylindre, confinés dans le contexte d'empilement de la scène.
- **Le repère du Rouleau est l'autorité finale des gains (ALC-367)** : `applyDeckArrangementMutes` mémorise les quatre mutes du bloc courant (`_arrangementMutes`) et `applyStemMutes` les applique EN DERNIER — un stem absent du bloc affiché est silencieux (gain 0) quoi qu'en décident l'alternance, le relais vocal, un preset `acapella` ou un override DJ ; le veto ne fait que couper et ne peut donc jamais contredire un geste de mute. La résolution repère → mutes est extraite dans `applyArrangementStateAtPosition()`, partagée par la trame et par `seek()` : un déplacement de tête réapplique le repère dans le même geste.
- **Deux rails de commandes dans la vue Orgue (ALC-367)** : rangée 1 « Pilotage live » (34 px) — `▶ ÉCOUTER` promu touche PRINCIPALE dorée dès qu'une partition est chargée (largeur mini 126 px, `CHARGEMENT…` jamais tronqué), `⏹ ARRÊT M1`, `◎ SUIVI`, compteur `M<n> / M<total>` tabulaire et `🔍 ZOOM ÉDITEUR` ; rangée 2 « Partition & Fichiers » (30 px) — `CYLINDRE`, `↑ IMPORTER`, `📋 COLLER` à gauche, `✦ GÉNÉRER PARTITION` à droite, doré seulement tant qu'aucune partition n'est chargée.
- **Venezia 1889 sur toute la vue Orgue (ALC-367)** : `CYLINDRE` et `IMPORTER` adoptent le relief d'une touche (dégradé `#2b231d → #17120e`, filet laiton, enfoncement `translateY(1px)`) ; les quatre crans de zoom passent à 28 px / corps 11 px dans un rail segmenté laiton (repos `#b8a68a`, actif `#f3dfbd`) ; la règle des mesures passe à 11 px sur laiton clair `#e6d3ac` ; la touche `◎ SUIVI` du bas du Rouleau est retirée (doublon — le pilotage vit dans la rangée 1).
- **Défilement immédiat dès M1 (ALC-366)** : en SUIVI le bord gauche recule jusqu'à `1 − fenêtre × ratio` — à t = 0 la mesure M1 tombe exactement sous la barre de lecture fixe (marge d'amorce = `fenêtre × ratio × pxParMesure`, soit ≈ 281 px à 1772×1372) et le ruban défile dès la première trame. `orgueReadLineAt` (tête voyageante) ne sert plus qu'au chemin sans suivi.
- **Boucle de rendu directe (ALC-366)** : en SUIVI pendant une partition, le ruban n'est plus déplacé par la réactivité Svelte — une boucle `requestAnimationFrame` dédiée lit `Player.position` (horloge audio) et écrit `--roll-shift-direct` en pixels non arrondis ; `shiftBinding` gèle la liaison réactive ; CSS `translate3d(var(--roll-shift-direct, var(--roll-shift, 0px)), 0, 0)` sur les quatre papiers, `cancelAnimationFrame` à l'arrêt et en `onDestroy`. Le store ne porte que les états discrets.
- **Télémétrie de fluidité (ALC-366)** : loi pure `rollFluidityReport()` (CV de vitesse, saut max en px, trames immobiles), appelée par la boucle directe sous `console.info('[ROLL-FLUIDITE]')` toutes les 5 s en DEV uniquement.
- **Déroulement du Rouleau sans réécriture par trame (ALC-366)** : en SUIVI, `viewStartEff` fait seul foi (le ruban passe sous la barre de lecture) ; `viewStart` n'est le départ MANUEL que du geste et se recale UNE fois dans `stopFollow()`. La glissière annonce `aria-valuenow={Math.round(viewStartOv)}` et son clavier part de la fenêtre réelle.
- **Vocal Pocket dès le premier lancement (ALC-366)** : la profondeur déjà armée est posée à la construction de la chaîne du stem `other` (`_vocalPocketActive ? this._vocalPocketDb : 0`), au lieu d'attendre le premier basculement de mutes.
  plusieurs mesures de A, le minuteur `setTimeout` n'est pas échantillon-précis (5 à 60 ms de jitter).
  La position d'entrée est donc recalculée par la loi pure `entryCatchUpPosition`
  (`arrangementPhase.ts`) : `posB + clamp(positionRéelleA − posA, 0, attente + une mesure)`, appliquée
  au `Player` **et** à la platine avant `play()`, puis tracée (`launch:entrée-B`). Sans elle, le retard
  du minuteur devenait un décalage **permanent** entre la voix (B) et l'accompagnement (A).

## 3. Spécifications Techniques — Comment c'est codé

### 3.v Édition directe du Rouleau

Quatre gestes, une seule porte d'écriture. Toutes les opérations sont calculées par
`src/lib/utils/rollEditing.ts` (lois pures) puis **appliquées par `mixerStore.importArrangementScoreText`**
— la même entrée que l'éditeur JSON. Le Rouleau ne mute jamais la partition directement : il calcule une
nouvelle timeline et la fait valider.

**Invariants des lois** — le premier repère est **M1** et ne se déplace ni ne se supprime (ancre du
cylindre) ; un repère couvre jusqu'au suivant ; une édition rend **toujours une nouvelle liste** (aucune
mutation de l'entrée, vérifié par test) ; un geste impossible rend **`null`**, jamais une valeur corrigée
en silence.

| Geste | Règle |
|---|---|
| Poignée **gauche** (8 px) | déplace le repère, borné à `prev+1 … next−1` ; refusé sur M1 |
| Poignée **droite** (8 px) | déplace la **frontière** (le repère suivant passe à `fin+1`) ; refusé sur le dernier bloc, dont la fin est ouverte |
| Création | **double-clic sur une zone vide** → repère d'une mesure hérité du bloc survolé ; le simple clic continue de naviguer |
| Suppression | clic droit sur un bloc, ou `Suppr` sur le bloc actif ; M1 refusé |
| Boucle | **Maj + glisser sur la règle** → bande de laiton à deux poignées ; `shouldLoopSeek` ramène la tête au début **seulement** après dépassement de la fin (une tête pile sur la dernière mesure la joue encore) |
| Suivi | bascule **CONTINU / PAR PAGE** ; en mode page `viewStartEff` est quantifié sur des pages entières |

**Retour à l'utilisateur** — un refus s'affiche en clair (`M1 est l'ancre : il ne se déplace pas`,
`dernier bloc, sa fin est ouverte`) dans `.vz-roll-edit-notice`, et le pointeur ne change pas d'état :
aucun geste n'échoue en silence.

### 3.w Infobulle de survol du Rouleau

Survoler l'axe du rouleau affiche une infobulle qui **suit le curseur** et annonce `M<n> · temps`.

- **La mesure** est lue par `orgueBarAtViewportX(xViewport(e), viewStartEff, pxPerBar, axis)` — la loi
  **du clic**, pas une seconde formule : l'infobulle ne peut pas annoncer autre chose que ce que le clic
  produira. Elle est bornée à `[1, axis]`.
- **Le temps** vient du tempo réel du rouleau : `(bar − 1) × mixerStore.rollClock.barSeconds`, formaté par
  `formatMixClock` (MM:SS, puis HH:MM:SS au-delà d'une heure). Une seule horloge pour la bande, le badge
  `M1 @ …` et l'infobulle.
- **Le suivi** est borné à 10 px des bords (une infobulle centrée serait coupée sur la première et la
  dernière mesure), `pointer-events: none` (elle ne vole pas le clic), `aria-hidden` (décorative) et l'axe
  porte `role="presentation"` — sans ce rôle, `svelte-check` signale une zone « interactive » fantôme.
- Purement visuel : aucune écriture dans la partition, aucune boucle `rAF` supplémentaire (l'infobulle est
  repeinte par la réactivité Svelte au `pointermove`, pas par la boucle de défilement).

### 3.z Faders verticaux et loi unique du curseur

Les deux curseurs de chaque platine sont **verticaux**, côte à côte, comme sur une façade de console :
`VOLUME` (calibré `−∞ … +6 dB`, 0 dB au milieu) et `CADENCE` (`−8 … +8 %`, 0 % au milieu).

**Loi unique** — `src/lib/utils/faderAxis.ts`. Elle est la seule à connaître le sens de lecture :

```
pointerFraction(clientX, clientY, rect, 'vertical') = 1 − (clientY − rect.top) / rect.height
```

0 = bas du rail (valeur minimale), 1 = haut (valeur maximale) : c'est le sens **physique du
potentiomètre**, jamais celui de l'écran (où Y croît vers le bas). La conversion vit dans la loi, pas
dans un composant — d'où l'impossibilité d'un écart entre le point touché, la position du capot et la
valeur affichée. `faderCapPercent`, `faderValueAt`, `fractionOfValue` et `ariaOrientation` complètent
l'API ; un rail dégénéré (hauteur nulle) renvoie `0`, jamais `NaN`.

**Géométrie** — la colonne d'une platine est en hauteur **auto** : `flex: 1` sur le fader ne donne rien
sans espace libre, donc le **plancher de 96 px est la course réelle** (≈ la hauteur des deux anciens
faders horizontaux empilés, d'où aucun débordement à 768 px). Le capot laiton (24 × 15 px, index gravé)
est posé par `bottom: {normalized}%` avec `translate(-50%, 50%)`.

**Rail vertical** (`VzSliderRail`, prop `orientation`) — les repères passent en `bottom:%` (l'inline ne
peut pas être piloté par CSS), l'échelle sort **à droite** du rail de 26 px (`right: −30px`, largeur
34 px) et la rampe de LEDs devient une colonne inversée (`column-reverse`, index 0 en bas). L'échelle
garde 14 px de marge en haut et en bas : sans elles, le repère `+6` s'écrivait par-dessus le libellé
`VOLUME` de la colonne (défaut mesuré sur harnais de rendu, pas déduit).

**Accessibilité** — chaque rail porte `role="slider"`, `aria-orientation="vertical"`, `aria-valuemin`,
`aria-valuemax`, `aria-valuenow` et un libellé explicite ; le double-clic recentre la valeur à 0.

### 3.x Touches de console — le système de capots

Une touche n'est pas un rectangle peint : c'est **quatre pièces**. Toute touche de l'application
(`VzKey` avec la prop `cap`, et les touches des platines via `data-role`) obéit à cette anatomie.

1. **Le puits** — la touche elle-même : fond plus sombre que la plaque, ombre projetée vers le haut
   (`inset 0 2px 5px rgba(0,0,0,.92)`) et liseré de laiton en bas (`inset 0 -1px 0 rgba(233,200,119,.13)`).
2. **Le jeu** — `--vz-cap-gap: 3px` entre le puits et le capot. C'est lui qui donne la mécanique :
   sans jeu, le capot paraît collé, donc inerte.
3. **Le capot** — `::before` : face bombée (`radial-gradient(130% 100% at 32% 14%, …)`), dégradé
   `--cap-hi → --cap-mid → --cap-lo`, paroi visible (`0 2px 0 var(--cap-wall)`), arête claire en haut.
4. **La LED** — verre bombé avec son halo, peinte au-dessus du capot, ne repeint jamais sa surface.

**Trois matières, une par rôle** (tokens `--vz-cap-*` dans `src/app.css`) :

| Matière | Rôle | Valeur de référence |
|---|---|---|
| Ivoire laqué | fonction courante (CHARGER, ÉJECTER, COLLER, M/S) | `#f8eeda → #c9b184` |
| Laiton massif | performance (LECTURE, ÉCOUTER, GÉNÉRER, ÉDITER / ZOOM) | `#ffeec4 → #a67c32` |
| Cuir sang-de-bœuf | action destructive (ARRÊT, ARRÊT M1) | `#8e3a36 → #41171b` |

**États** — survol : le capot monte d'un demi-ton. Appui : le capot **descend de 2 px** dans son puits
(`:active::before { transform: translateY(2px) }`) et le relief s'inverse en ombre intérieure. Allumé :
LED + halo, jamais un aplat de couleur sur le capot. Focus : anneau laiton `#edbf7a` à 2 px.

**Piège verrouillé par test** — un pseudo-élément de capot en `z-index: 0` peint **par-dessus** le texte
inline du parent et efface tous les libellés ; le capot doit vivre en `z-index: -1` dans un contexte
`isolation: isolate` (déjà posé sur `.vz-key`), et les enfants restent en `z-index: 1`.

### 3.y Cluster de transport des platines

La grille de six touches à plat (`grid-cols-6`) est **supprimée** : elle donnait la même largeur à un
saut de 20 s et à la touche de lecture. Chaque platine expose désormais deux rangées physiques.

- `deck-transport-main` — `repeat(4, minmax(0,1fr))` : **RECUL** · **AVANCE** (capots en creux, 34 px),
  **LECTURE** (56 px, cercle laiton, triangle gravé, `justify-self: center`), **ARRÊT** (44 px, cuir).
- `deck-transport-session` — `repeat(2, minmax(0,1fr))`, largeur 62 %, alignée à droite : **CHARGER** ·
  **ÉJECTER** en ivoire, hors du cluster.
- Les libellés des deux touches rondes restent dans le DOM (donc pour les lecteurs d'écran) mais sont
  retirés à l'œil par `clip-path: inset(50%)` — jamais `display: none`.
- **Crossfader** : capot laiton, index ivoire, et un cran de détente de 2 × 12 px au centre du rail.

### 3.ab Loi d'uniformité des touches de platine

Le cluster de transport d'une platine porte **six touches qui n'ont qu'une seule silhouette**.
La règle tient en trois nombres et un jeu de tokens, et elle s'applique aux deux platines à
l'identique — sinon la symétrie A/B casse au premier réglage.

| Ce qui est unique | Valeur | Pourquoi |
|---|---|---|
| Rayon du puits | `var(--vz-radius)` (6 px) | le même que `VzKey` et l'Orgue : une touche n'est jamais un cercle à part |
| Rayon du capot | `calc(var(--vz-radius) - 2px)` (4 px) | la paroi du capot ne peut pas dépasser le puits |
| Jeu puits ↔ capot | `var(--vz-cap-gap)` (3 px) | la mécanique : sans jeu, le capot paraît collé donc mort |
| Gabarit TRANSPORT | 46 px de haut | les quatre touches sous le pouce |
| Gabarit SESSION | 38 px de haut | CHARGER / ÉJECTER, à l'écart mais de même anatomie |
| LED sertie | 5 px, coin haut-gauche à 6 px | un jeton de coin : centré, il tombe sur l'arête du capot et se lit comme une tache |
| Marge haute | `padding-top: 8px` sur **toutes** | le contenu ne vient jamais sous le cabochon |

Seule la **matière** distingue un rôle, et elle ne se déclare qu'en tokens : ivoire
(`--vz-cap-ivory-*`) = fonction et session, laiton (`--vz-cap-brass-*`) = LECTURE, cuir
sang-de-bœuf (`--vz-cap-oxblood-*`) = ARRÊT. Aucun dégradé local n'est admis : les anciens
`linear-gradient(180deg, #f8eeda, #e6d4ad)` / `#8e3a36` / `#f8e3ab` ont été retirés.

États, tous dessinés : `:active` fait descendre le capot de 2 px et inverse son ombre ;
`:focus-visible` porte l'anneau `2px var(--vz-brass-text)` ; `:disabled` garde la forme et
perd la lumière (`saturate(.35) brightness(.72)`, capot à 50 %) ; la LED ne s'affiche que si
elle dit quelque chose — platine vide (`.deck-key-armed`) ou lecture enclenchée
(`[aria-pressed='true']`), sinon `display: none`.

Les six boutons ne portent plus la classe `.vz-piano-key` : deux systèmes de relief empilés
se contredisaient (fond pressé sombre, cabochon à gauche, tranche de 3 px) et le dernier
gagnait par spécificité. Un seul objet, un seul propriétaire du style.

Mesuré au harnais (CSS réellement extrait de `DeckA.svelte`, six touches rendues) : rayon
unique **6 px**, hauteurs **{46 ; 38}**, capot `inset 3px` / rayon 4 px / `z-index 0` sous
les enfants à `z-index 1`, LED à `6px/6px` sans recouvrement du contenu (marge 2,5 px mini),
**0 troncature** de libellé, **0 débordement** de page. Contrat : `tests/alc376ConsoleKeys.test.ts`
(test « une seule forme — un rayon, une anatomie, deux gabarits »), qui interdit désormais
tout retour d'un cercle, d'un dégradé local ou d'une légende masquée.

### 3.ac Éditeur de partition — vue unifiée « 1 ligne = 1 bloc »

La modale n'a plus deux colonnes. Une rangée **est** un bloc : `MESURE & DURÉE | BLOC | PLATINE A |
PLATINE B | ACTIONS`. Il n'y a donc plus de lien à comprendre entre une liste et un aperçu — il n'y
a plus qu'une liste. Les cotes sont celles de `sources/AlcheMixII · Éditeur de partition (maquette v1).html`,
plus une colonne `ACTIONS` demandée en revue.

| Élément | Valeur mesurée |
|---|---|
| Grille de rangée | `84px minmax(0,1fr) 288px 288px 60px`, `gap: 8px` — **la même** pour l'en-tête et les rangées |
| En-tête | collant **à l'intérieur** de `.vz-list` (`position: sticky`) : l'alignement ne dépend plus de la gouttière de défilement (écarts mesurés `0,0,0,0,0` px) |
| Hauteur de rangée | 54 px, une seule valeur (les badges `RESP.`/`SILENCE` vivent dans la cellule du titre, jamais sur une seconde ligne) |
| Pastilles de stems | 56 × 26 px, icône + mot à 11 px, allumées à la couleur de la platine ; aucun texte sous 11 px |
| Filtre | micro-bouton **cyclique** `Ø → ↗ HPF → ↘ LPF` (`cycleFilterValue`), même chemin d'écriture que l'ancien menu |
| Mini-carte | `.vz-strip` de segments `flex: bars`, cinq états `a · b · ab · x · sil`, clic = `selectFromMap` (défilement + surlignage 900 ms, coupé en `prefers-reduced-motion`) |

**Classification unique** (`src/lib/utils/editorRows.ts`) : `blockContent()` rend `silence`
(les 8 stems éteints), `instrumental` (aucune voix, au moins un instrument = respiration) ou
`voices`. `mapSegmentKind()` rend les cinq états de la carte. La rangée et la carte lisent la
même fonction : une divergence entre les deux est impossible par construction.

**Respiration contre silence** : sur une respiration les pastilles restent **éditables** (badge
`RESP.`) ; la trame `SILENCE` ne s'affiche que si les huit stems sont éteints, et les pastilles
restent cliquables — un clic suffit à réactiver.

**Un seul statut** : l'interrupteur `ANTI-CHEVAUCHEMENT` porte l'alerte (`data-alert`). Le doublon
« ZÉRO CHEVAUCHEMENT VOCAL » de l'ancien aperçu, la bascule vertical/horizontal et la note de
quatre lignes sont supprimés. `DÉMARRAGE RAPIDE` est un menu (`<details>`), la cadence y est un
paramètre.

**Duplication** : la copie prend la durée libérée par le bloc source et toutes les mesures
suivantes glissent d'autant — sans ce glissement, deux blocs partageraient une borne.

**Défaut de base corrigé** : `.venezia-key` est une classe **locale** à `BeatgridView` et
`ChefAiConfigModal`, pas une classe globale ; les touches de cette modale n'avaient donc aucune
base visuelle. Une base réelle est écrite dans le composant pour `.vz-close`, `.vz-preset`,
`.vz-toggle`, `.vz-action`.

Contrat : `tests/editorRows.test.ts` (5 cas purs) + `tests/arrangementEditor*, arrangementTimeline`
réalignés. Portes : `npm run check` 0/0, suite **588/588**, `npm run build` OK.

### 3.ad Agent DANOE — DJ mashup, oreille absolue

Danoe est l'agent qui transforme **deux titres** en une partition exécutable. Il est livré comme
doctrine + contrat + preuves, pas comme un prompt flottant.

| Pièce | Fichier | Rôle |
|---|---|---|
| Doctrine | `docs/agents/danoe.md` | identité, frontière de preuve, méthode en six temps, dix lois, contrat, checklist |
| Exemple OST × voix | `docs/agents/danoe.exemple.json` | 9 repères, 89 mesures, 96,2 BPM — accepté sans correction |
| Exemple appel-réponse | `docs/agents/danoe.exemple-call-response.json` | 8 repères — deux voix alternées, climax ensemble |
| Validateur | `scripts/validate_partition.mjs` | verdict du moteur en une commande (`OK` / `REFUS`, code 1) |
| Contrat de test | `tests/danoeAgent.test.ts` | 6 propriétés vérifiées sur l'objet **retourné par le moteur** |
| Agent invocable | skill Hermes `danoe` | identité, déclencheurs, méthode, lois, bornes, preuve |

**Frontière de preuve** : Danoe ne produit jamais un tempo, une clé ou une durée qu'il n'a pas
mesurés, et ne prétend jamais avoir « écouté » un morceau sans télémétrie — il le dit.

**Contrat de sortie** : les bornes du tableau de `danoe.md` sont celles de
`parseAndValidateArrangementScore` (un champ hors bornes est corrigé en silence, un champ mal typé
est ignoré). En particulier `eq.hpfHz` doit rester sous sa forme nichée `{ "A": Hz, "B": Hz }`,
seule forme lue par le mixer.

**Appel-réponse** : une superposition de voix n'est admissible que si `archetype` vaut
`call-response` — le test l'exige, et n'accepte qu'**une** superposition, au climax.

**Hors périmètre de ce ticket** : brancher Danoe dans les prompts in-app
(`SYSTEM_PROMPT` / `ORACLE_SYSTEM_PROMPT` de `src-tauri/src/chef_llm.rs`) demande un geste Rust et
un cycle `cargo test` — ticket séparé.

Portes : `npm run check` 0/0, suite **594/594**.

### 3.ae Passe ERGO sur le rouleau de partition

Audit mené depuis une capture 1772×1372 (30 fps, 85,8 s, 43 images extraites à 1/2 s), recadrages relus
**en pixels natifs**. Échelle réelle à retenir pour toute mesure : **×1,30** (1772 px pour une fenêtre de
1366 pt) — un élément de 24 px natifs ne vaut que ~18 px CSS.

| Décision | Valeur implémentée |
|---|---|
| Barre de l'orgue | **une seule rangée** : transport ‖ cylindre ‖ édition, touches à 30 px ; `.vz-organ-line-2` supprimée |
| Hiérarchie | **une seule action laiton** : `GÉNÉRER PARTITION`. `ÉDITER` est ivoire (`cap="ivory"`, `edit_note`) |
| Zoom | crans nommés par un **nombre** sous l'intitulé `VUE` (16 · 8 · 4 · TOUT) — plus de « 4 MES » ambigu |
| Règle | étiquettes **toutes les 4 mesures** dès que la place le permet (`needed <= 4 ? 4 : …`) |
| Tête de lecture | pastille `roll-head-bar` écrite sous la tête (11 px, `pointer-events: none`) |
| Silence | bande `.vz-perf-silence` tramée + mot `SILENCE` sur chaque bloc où la platine n'a aucun stem |
| En-tête de piste | `M`/`S` à **24 × 24 px** (WCAG 2.2 AA), colonne `--orgue-head-w: 9.5rem` (**152 px**) |
| Gain de stem | glissière **44 px visibles** (elle était `width: 0`), double-clic = retour à **0 dB** |
| Suivi | la bascule `SUIVI · CONTINU/PAR PAGE` ne paraît que si le suivi est **actif** : un seul ON/OFF |

**Deux constats de l'audit ont été retirés après lecture du code**, et c'est ce qui compte ici :

1. Le bandeau de chapitre remplissait la vue **parce que le zoom valait exactement 8 mesures** ; son
   `left`/`width` étaient déjà proportionnels (`pct(bar-1)`, `pct(endBar-bar+1)`). Aucun correctif.
2. La glissière de gain **existait** (`organ-stem-gain`, plage −24..+6) mais réduite à `width: 0` :
   le défaut était la visibilité, pas l'absence d'affordance.

Contrat : `tests/ergoPasse.test.ts` (6 cas) + huit assertions réalignées dans les suites existantes.
Portes : `npm run check` 0/0, suite **603/603**, `npm run build` ✓. Aucun rendu dans le binaire
Tauri n'a été observé — le rendu réel reste à juger à l'écran.

### 3.af La voix d'un registre ne s'efface plus du rouleau

Constat sur capture (1772×1372, vue 03 · ORGUE, partition Greensleeves × Street Spirit, fenêtre M13–M28) :
la travée **B · VOIX** portait le cadre rouge « coupée par la partition » sur **toute** sa largeur et ne
dessinait **aucune silhouette**, y compris sur les mesures où la partition écrit la voix.

Cause : `cutByScore = mixerStore.arrangementCut(deck, stem)` décrit l'état du registre au **bloc courant**
(M13, où B ne chante pas). Il était appliqué à **chaque perforation** :

- `{cutByScore ? ' cut' : ''}` sur la classe du bloc ;
- `&& !cutByScore` dans la condition de dessin de la courbe ;
- `.vz-perf.cut .vz-perf-wave { display: none }` et un fond rouge sur toute la travée.

Loi retenue : **la marque d'un bloc se juge sur le bloc** (`seg.active`), jamais sur l'état du registre au
bloc courant. Un bloc muet est déjà `.off`. Le cadre rouge et l'absence de remplissage ne subsistent que
sur un bloc réellement muet (`.vz-perf.a.off.cut` / `.vz-perf.b.off.cut`) ; `data-cut` reste sur la
colonne du registre avec l'infobulle « muette sur ce bloc du rouleau ».

Contrat : `tests/rollVoiceLane.test.ts` (4 cas) ; ALC-375 réaligné sans perdre son intention (aucune
courbe sur un registre muet). Portes : `npm run check` 0/0, suite **608/608**, `npm run build` ✓.
Sonde de contrôle (supprimée après usage) : sur `partitions/greensleeves-street-spirit-alternance.json`,
les segments B·VOIX sont **actifs** sur 25-32, 57-64, 81-88 — les données étaient justes, le défaut était
au rendu.

### 3.ag La forme d'onde se dessine sur la mesure du FICHIER

Constat sur capture : la silhouette de **B · VOIX** ne correspondait pas à l'audio entendu — dense et
continue dès M1, sans le silence d'ouverture du fichier vocal.

Cause : `segWave` échantillonnait l'enveloppe de B à `seg.bar`, c'est-à-dire à la mesure du **score**, alors
que la loi d'ALC-311 décale la platine B dans son fichier :

```text
barA(s) = s                              // Platine A : indexée sur le score
barB(s) = sourceStartBar + (s − 1)       // Platine B : démarre AILLEURS dans son fichier
```

Le moteur appliquait cette loi ; la vue non. Deux arithmétiques pour un même objet.

Preuve numérique (fichier vocal, 251,03 s) : à 96,2 BPM une mesure de 4 temps vaut **2,495 s**.

| | mesure de score 25 | échantillonnée à |
|---|---|---|
| Avant | bar 25 du fichier | (25 − 1) × 2,495 = **59,88 s** — le vers chanté (mean_volume −16,7 dB) |
| Après | `sourceStartBar + 24` = bar 1 | **0 s** — le silence d'ouverture (mean_volume −91,0 dB) |

Le dessin était décalé de **59,9 s**.

Correctif : loi pure exportée `deckBarForScoreBar(scoreBar, sourceStartBar)` dans
`src/lib/utils/arrangementPhase.ts`, importée par le rouleau ; la fenêtre d'échantillonnage part de cette
mesure de fichier. La platine A reste indexée sur le score ; seul B est décalé — c'est la loi existante,
pas une nouvelle.

Contrat : `tests/rollDeckOffset.test.ts` (3 cas). Portes : `npm run check` 0/0, suite **611/611**,
`npm run build` ✓. Limite : une platine A dont `deckA.startBar` dépasse 1 n'est pas encore convertie.

### 3.ah Une silhouette montre le phrasé réel

Constat à l'écran : la courbe de **B · VOIX** restait un ruban saturé, strié, identique sur toutes les
mesures. Trois causes cumulées, toutes mesurées dans le code :

| # | Cause | Chiffre |
|---|---|---|
| 1 | indice de bin **entier** (`sourceSecToBinIndex`) | bloc de 8 mesures ≈ 20 s, enveloppe de 264 bins pour 251 s → ~21 bins couverts pour 67 points demandés → escalier |
| 2 | nombre de points jamais borné par la fenêtre | 67 points pour 21 bins = du remplissage |
| 3 | normalisation sur le 95ᵉ centile de la **piste** | sur une enveloppe de **pics**, ce centile ≈ le maximum → tout s'écrase au plafond 0,70 |

Lois ajoutées à `src/lib/utils/rollWaveform.ts` :

- `sourceSecToBinPosition` — position **fractionnaire** (centre de bin) ;
- `envelopeValueAt` — interpolation linéaire entre deux bins, plus d'escalier ;
- `waveformPointsForWindow` — plafond à 2 × les bins de la fenêtre, plancher 2.

**Ce qui a été refusé et pourquoi** : la première tentative normalisait chaque bloc sur son propre
centile. Le contrat **ALC-373 §3** (« continuité aux frontières : aucun saut d'échelle à M9 ») a échoué —
une échelle par bloc ferait sauter la courbe d'un bloc à l'autre. Remplacé par une **gamma 1,6 unique par
piste** : la dynamique revient, l'échelle reste continue.

Contrat : `tests/rollWaveShape.test.ts` (5 cas). Portes : `npm run check` 0/0, suite **616/616**,
`npm run build` ✓. Limite : pour une platine non séparée la source reste l'enveloppe de **pics** globale ;
la gamma rend le phrasé lisible, elle ne fabrique pas la résolution absente.

### 3.1 Chaîne audio WebAudio (`src/lib/audio/player.ts`)

Chaque platine possède sa propre instance `Player` (un canal audio isolé).

- **Chargement sécurisé** : le frontend demande les **octets bruts** du fichier à Rust
  (`read_audio_file_bytes`) puis les charge en **URL `blob:`**. Cette astuce évite le blocage CORS
  de la WebView sur le protocole `asset://`. L'URL est **révoquée** (`URL.revokeObjectURL`) à
  l'éjection ou au rechargement pour éviter les fuites mémoire.
- **Routage nodal** :

```
  MediaElementAudioSourceNode  (lecture du <audio>)
        │
        ▼
  BiquadFilterNode  LOW  (lowshelf 120 Hz)   ← curseur LOW EQ
        │
        ▼
  BiquadFilterNode  MID  (peaking 900 Hz)    ← Smart Filter (atténuation automatique)
        ▼
  BiquadFilterNode  HIGH (highshelf 3.2 kHz) ← curseur HIGH EQ
        │
        ▼
  GainNode  (gain = volume canal × crossfader puissance égale)
        │
        ▼
  AnalyserNode  (mesure temps réel → galvanomètre)
        │
        ▼
  ctx.destination  (haut-parleurs)
```

- **Sans clic ni latence** : les changements de gain/filtre utilisent des rampes temporelles
  (`setTargetAtTime` / `setValueAtTime`). L'`AudioContext` est réveillé au clic sur PLAY (règle
  des navigateurs : le son doit démarrer sur un geste utilisateur).
- **Rendu 60 fps** : l'animation (bobines, galvanomètres, aiguille Beatgrid) est pilotée par
  `requestAnimationFrame`, découplée du cycle de rendu DOM de Svelte pour éviter tout ralentissement.
- **Moteur stems Key-Lock natif (ALC-246)** : en navigateur, chaque stem (vocals/drums/bass/other)
  joue via un **`<audio>` dédié** (`preservesPitch`/`webkitPreservesPitch`/`mozPreservesPitch = true`,
  `playbackRate` = celui du canal) routé par `createMediaElementSource` → GainNode du stem → chaîne EQ —
  jusqu'à ±10 % de tempo, **hauteur et timbre 100 % d'origine** (zéro effet hélium, zéro glissement
  Camelot). Les 4 éléments sont synchronisés au démarrage/seek/pause et la **dérive > 12 ms** est
  recalée dans le ticker ; `disposeStems` révoque les URLs blob. **Repli** : si le DOM
  (`Audio`/`createMediaElementSource`) est indisponible (tests Node), la lecture via
  `AudioBufferSourceNode` est conservée à l'identique.

> **Runes Svelte 5** : la nouvelle syntaxe de Svelte pour la réactivité. `$state` déclare une
> variable réactive ; `$derived` calcule une valeur dérivée automatiquement ; `$effect` exécute
> du code quand ses dépendances changent ; `$state.raw` stocke une valeur **sans proxy profond**
> (idéal pour de grands tableaux d'échantillons, voir 3.2, pour rester rapide).

### 3.2 Moteur d'analyse musicale Rust (`src-tauri/src/audio.rs`)

L'analyse est lancée **hors du thread principal IPC** (`tokio::task::spawn_blocking`) pour ne
jamais bloquer l'interface.

| Étape | Technique détaillée |
|---|---|
| **Décodage** | Symphonia décode tout format supporté, réduit en **mono 48 kHz** (« monophonie » : mélange des canaux gauche/droit en un seul). |
| **Référence de calcul** | FFT **4096** sur **48 kHz** (≈11.7 Hz par bac) + saut (hop) **1024** (≈21 ms) — compromis précision/CPU documenté (ALC-008). |
| **Tempo (BPM)** | Rééchantillonnage 8 kHz → **STFT** (spectrogramme temporel) → **onsets sub-basses kick** (40–126 Hz) → **peigne gaussien CONTINU multi-fenêtres** : fenêtres 10 s filtrées < 35 % médiane (et **saut des 25 % initiaux** si intro ambiante < 50 % de la médiane, ALC-158), noyau gaussien **σ_t=0.022 s** aligné sur `t_k = φ + k·60/bpm` (temps **flottants**), **peigne Coarse-to-Fine (ALC-159)** : scan grossier [75–155] pas 1.0 BPM → top 3 → raffinement pas 0.1 sur ±2,5, **rejet des sous-harmoniques 2/3** (comb_parity + comparaison B vs 1.5·B ≥ 88 % et parité suspecte → 1.5·B) → agrégation **KDE σ=0.6** → BPM global exact. **ALC-160 — normalisation par DENSITÉ : score = moyenne par battement THÉORIQUE `N = durée_fenêtre / T`** (plus jamais de somme brute sur la fenêtre fixe → un peigne à 98 BPM n'a aucun avantage numérique sur 91 BPM) **+ pénalité de HORS-PHASE** (`0.35 × énergie_moyenne(t_k + T/2)`, vallées entre temps) → score maximal au vrai tempo 91.0 (> 96.5/98/99). **ALC-158 — interpolation linéaire continue de l'autocorrélation** : helper `interp_autocorr` (Pearson à lag RÉEL entre `r[floor]`/`r[ceil]`) branché sur `tempo_autocorr` (peigne binaire continu `1.0r(b)+0.45r(2b)+0.35r(b/2)−0.30r(1.5b)`, [75–155] pas 0.1 + interp parabolique du sommet). **DP linéaire O(N) (ALC-159)** : prédécesseurs **bornés [0.5·period .. 2.0·period]**, période réelle `period_f` + beats sub-trame `refine_beat_pos` → BPM continu. **ZONE CENTRALE active (ALC-159)** : piste > 110 s → 90 s centrales (−20 % intro / −15 % outro) pour le BPM ; waveform intégrale conservée. **ALC-258 — pénalité STRICTE des ratios non-binaires** : après le raffinement du pic par fenêtre, on compare `peak_bpm` à ses voisins binaires (×2, ÷2) et non-binaires (×4/3, ×3/2, ×5/4, ×3/4, ×4/5) ; si l'un ressort nettement (densité > 0,88 × base), le pic bascule vers ce tempo binaire-cohérent (une passe/fenêtre, `comb_density_raw` non récursif, coût inchangé) → un 4/4 House à **121–123 BPM** ne décroche plus sur **91,1 (3/4) / 133,9 (3/2) / 110,3 (5/4)** ; tests synthétiques 4/4 purs à **123 / 121 / 91 BPM** précis ≤ ±1,0. (ALC-152 → 160, 258). |
| **Tonalité (Camelot)** | **HPCP** (chromagramme harmonique, **36 bacs/octave** = 3 bacs par demi-ton, **bande 90–1400 Hz**, repli harmonique borné à 1400) replié en 12 classes **par division (bac/3)**, accordage fin sur les 36 bacs avant repli → profils **normalisés en Z-score** (KS + Temperley + Shaath + EDMA/BGATE, égale majeur/mineur) → **pondération des trames HPCP par leur énergie harmonique nette** (refrains/couplets > intros/ponts) → tonique par corrélation + **arbitrage Majeur vs Mineur homonyme** (tierce +3 vs +4 pondérée par `bass_chroma`, trames percussives ×**1.15**) + **ancrage de tonique par la basse** (seuil quinte inférieure **0.82**) → code **Camelot** + confiance [0,1]. **La clé globale est analysée sur TOUT le morceau (0 %–100 %), décimé à 12 kHz** (ALC-159 → 160 : `AnalyzerCfg` proportionnel → résultat identique, et **passe-bas Butterworth ordre 2** `Lowpass2Stream` avant décimation → pas de repliement harmonique) : la TONALITÉ n'est plus bornée à la fenêtre centrale — intros/outros où la tonique mineure est établie sont conservés (restaure 6A sur Hand In My Pocket / Money for Nothing, corrige le triton 4A Cutting Crew). La ZONE CENTRALE 90 s ne sert qu'au BPM. (ALC-151 → 160). **ALC-241 — précision accordage & fondamentale grave** : `estimate_tuning` documente la convention de signe (déviation **> 0 = diapason HAUT** → **soustraction** `(midi − tuning)` dans HPCP/basse pour ramener un *Mi* +35 cents sur sa case tempérée, jamais vers *Fa*) ; `bass_chroma` descend à **55 Hz** et `detect_key_from` renforce le registre grave (combo **0.22**, boost tonique **0.55**, tierces **0.48**) pour départager deux candidats distants d'**1 demi-ton** — ex. Modjo *Lady (Hear Me Tonight)* correctement en **9A / Mi mineur**, plus jamais **4A / Fa mineur**. **ALC-258 — bornage STRICT de la correction d'accordage à ±35 cents** (clamp `±0,2 demi-ton` = **±20 cents** ⊆ ±35) : une dérive d'un demi-ton entier (ex. *Around the World* `8A → 3A`) est impossible ; `library_reanalyze_analysis` (Tauri) ré-analyse BPM/Clé des pistes archivées **dont `user_edited = 0`** uniquement, pour purger les anciennes valeurs fausses sans écraser les corrections manuelles de l'utilisateur (ALC-232). |
| **Arbitrage hybride** | La clé DSP locale est **recoupée** avec les références **AcousticBrainz / MusicBrainz** : consensus, voisinage ou divergence → clé arbitrée + indicateur d'origine. |
| **Segmentation (4 mesures)** | Découpe en **segments ~4 s** (fenêtres glissantes, hop 50 %) avec pour chaque segment : **RMS 3 bandes** (<120 Hz sub / 120–4000 Hz médium / >4 kHz aigus), **tempo local** et **clé Camelot locale**. Alimente la sculpture 3 bandes et les calques TEMPO/CLÉS du Beatgrid. |
| **Pochette** | Extraite des métadonnées embarquées (`lofty`), sinon fallback API musicale côté frontend. |
| **Télémétrie HTDemucs (ALC-242)** | `analyze_stems_telemetry(drums, bass, other, vocals)` dans `audio.rs` : **BPM Haute précision** sur le stem `drums` isolé (si `drums_energy > 0.01`, élimine le bruit harmonique des synthés/guitares) ; **clé Camelot HPCP** sur le mix normalisé **`0.70×other + 0.30×bass`** (sans `drums` ni `vocals`) via le pipeline MIR complet (`estimate_tuning` + 36 bacs + profils) ; `vocal_activity_ratio` (trames vocales actives) et `mid_congestion_score` (`other`, 1–3 kHz). `stems.rs` exécute la télémétrie à la fin de l'extraction HTDemucs et à la relecture d'un cache sans métriques → **`stems_meta.json`** à côté des 4 WAV ; commande IPC `stems_telemetry`. **Rétro-alimentation** (`library_apply_stems_telemetry`) : `bpm` + `camelot_key` mis à jour dans la table `tracks` **sauf** si le DJ a verrouillé ses tags via l'éditeur ALC-232 (**`user_edited = 1`**). Au frontend, `deckA/B.stemsCalibrated` + badge **✦ CALIBRÉ STEMS** ; `recommendMashupRecipe` choisit la recette Mashup (chant ≥ 0.25 vs < 0.12, sinon meilleur contraste `vocal_activity_ratio − 0.4×mid_congestion_score`, bascule OST si genre de bande originale) branchée sur `runFullAutoMashup` (sauf verrou manuel `mashupRecipeManual`), infobulle de choix affichée sur le sélecteur Beatgrid. **ALC-243 — déblocage & biais BPM** : `stems_telemetry`/`ensure_stems_meta` passent en **async `spawn_blocking`** (plus aucun blocage du thread IPC quand `stems_meta.json` manque — cause du gel ÉTAPE 4/5 du pipeline AUTO-MASHUP + platines figées) ; `analyze_stems_telemetry(..., reference_bpm)` **rejette les sauts BPM non-binaires** (`×1,25`/`÷1,25`/`×1,33`/`÷1,33`) — seuls le `reference_bpm` ou ses octaves `×2/÷2` (±8 %) sont acceptés, sinon conservation du BPM global affiné (131,2/126,7 au lieu de 163,5/158,4) ; `force=true` purge/recalcule les `stems_meta.json` erronés (auto-guérison côté store) ; pipeline `runFullAutoMashup` protégé par **try/finally** (`running=false` garanti + erreurs dans `deck.lastError`/bandeau Beatgrid) ; `Player.play()` lève une erreur explicite si le mode stems est actif sans buffers. **ALC-244 — finition** : mix de télémétrie clé **`0.55×bass + 0.45×other`** (la ligne de basse racine la tonique — *Modjo Lady* reste **9A Mi mineur**, plus jamais 4A), `bass_chroma` étendue à **45 Hz** et poids grave de `detect_key_from` renforcés (combo 0.26 / tonique 0.62), **`telemetry_version: 2`** → recalcul automatique des `stems_meta.json` v1 ; Beatgrid : bandeau statique « Mix Harmonique Optimal » dupliqué retiré ; `computePhraseSyncedVocalPlan` : **tranches ≤ 2 mesures** quand `|ostBpm−vocBpm|/ostBpm > 2 %` (fini le glissement des phrases longues) ; auto-profil **`ost-cinema`** confirmé au chargement et à l'édition de tags (`refreshOstProfileSuggestion`). |

> **STFT** : *Short-Time Fourier Transform*, « transformée de Fourier à court terme ». Elle
> découpe le signal en courtes fenêtres temporelles et calcule les fréquences contenues dans
> chacune — le son devient une « image » (temps × fréquence).
>
> **HPCP** : *Harmonic Pitch Class Profile*, un profil harmonique qui compte l'énergie de chaque
> note dans la piste, utilisé pour décider de la tonalité.

### 3.3 Tableau des Commandes IPC (`Svelte ↔ Rust`)

Commandes `#[tauri::command]` (enregistrées dans `src-tauri/src/lib.rs`) appelées par le frontend :

| Commande (invoke) | Paramètres | Retour principal |
|---|---|---|
| `load_audio_file` | `path: String` | **TrackData** : métadonnées, BPM, clé Camelot + confiance, durée, `waveform_peaks`, `key_timeline`, `segments` (RMS/tempo/clé locaux), pochette (Data-URL). |
| `open_audio_file` | *(aucun)* | `Option<String>` : chemin du fichier choisi (ou `None` si annulé). Ouvre le sélecteur système filtré (`flac, wav, aiff, mp3, ogg`). |
| `detect_tempo_camelot` | `base_bpm`, `pitch_percent`, `camelot_key?` | **TempoCamelot** : BPM, `camelot_key`, `camelot_label`, `pitch_percent`, `effective_bpm`. |
| `extract_stems_onnx` | `path: String` | **StemPaths** : chemins des 4 stems (Vocals, Drums, Bass, Other) calculés via session **ONNX** (htdemucs‑v4). |
| `read_audio_file_bytes` | `path: String` | `Vec<u8>` : octets bruts du fichier pour créer l'URL `blob:` côté WebAudio. |
| `exit_app` | *(aucun)* | *(aucun)* : fermeture propre de l'application (après purge du cache). |
| `library_list_tracks` | *(aucun)* | `Vec<LibraryTrack>` : toutes les pistes du catalogue (de la plus récente à la plus ancienne). |
| `library_upsert_track` | `track: LibraryTrackInput` | **LibraryTrack** (idempotent sur `file_path` ; complété par les tags `lofty` puis l'analyse MIR si besoin). |
| `library_import_folder` | `folder_path: String` | **LibraryImportReport** (`found/inserted/updated/failed/totalTracks`). Scan récursif + analyse hors thread IPC, progression émise sur l'événement `library://scan`. |
| `library_delete_track` | `id: i64` | `bool` : retrait de la piste (et de ses duos ★ via `ON DELETE CASCADE`). |
| `library_toggle_duo` | `track_a_id`, `track_b_id` | `bool` : le duo existe **après** l'opération (paire normalisée `a < b`). |
| `library_list_duos` | *(aucun)* | `Vec<ValidatedDuo>` : les duos ★ validés. |
| `library_update_track_meta` | `id`, `title?`, `artist?`, `genre?`, `bpm?`, `camelot_key?`, `write_to_file?` | **LibraryTrack** : édition complète des 5 métadonnées en base (titre non vide trimé, BPM validé [40..240], clé Camelot normalisée `1A`..`12B`) ; `write_to_file: true` réécrit aussi les tags embarqués ID3/Vorbis/MP4 via `lofty` (frames `TBPM`/`BPM`, `TKEY`/`INITIALKEY`), best-effort — un fichier en lecture seule ne bloque pas la sauvegarde SQLite. |
| `search_web_radar_matches` | `ref_title`, `ref_artist`, `ref_genre`, `ref_bpm`, `ref_camelot` | `Vec<WebRadarCandidate>` : jusqu'à **6** candidats Deezer (pré-écoute MP3 **30 s**, pochette, BPM réel, ton MusicBrainz/AcousticBrainz converti en Camelot si disponible) scorés au barème AlcheMix II (harmonie 50 %, tempo 35 % ±6 % + octaves ×2/÷2, genre 15 %), filtre **≥ 75 %**, cache mémoire **15 min** ; **hors-ligne = liste vide**. |
| `wishlist_list_tracks` | *(aucun)* | `Vec<WishlistTrack>` : la Wishlist RADAR WEB (`wishlist_tracks`, plus récente en premier). |
| `wishlist_toggle_track` | `candidate: WishlistTrackInput` | `Vec<WishlistTrack>` : ajoute (ou retire si `external_id` déjà présent) et renvoie la liste à jour. |
| `wishlist_link_local_file` | `wishlist_id`, `file_path`, `target_deck` | **LibraryTrack** : importe+analyse le fichier local (tags `lofty` + moteur MIR) dans `tracks`, retire l'entrée de la Wishlist — prêt à charger sur une platine. |
| `get_chef_ai_config` | *(aucun)* | **ChefAiConfigView** `{configured, keyHint, model, mode}` : état de la configuration OpenRouter (`%LOCALAPPDATA%\AlcheMixII\openrouter_config.json`) ; la clé API n'est jamais renvoyée, seul `keyHint` (masqué côté UI) est exposé. |
| `save_chef_ai_config` | `apiKey?`, `model`, `mode` | **ChefAiConfigView** : écriture atomique du JSON de configuration ; `apiKey` absent ou vide conserve la clé existante ; `mode` hors `openrouter`/`offline` → `InvalidInput` sans écriture. |
| `test_openrouter_connection` | *(aucun)* | `{ok, status, model, message}` : appel de test réel vers OpenRouter ; `status` ∈ `ok`, `invalid_key`, `unknown_model`, `not_configured`, `network`, `insufficient_credits`, `rate_limited`, `http_error`. |
| `generate_chef_arrangement_score` | `deckAMeta`, `deckBMeta` | `String` JSON **MashupArrangementScore** : génération OpenRouter (`deepseek/deepseek-v4.1-flash`) validée par `validate_arrangement_json` puis `instrument_stem_guard`, champ racine `source` = `openrouter` \| `deterministic-fallback` (repli déterministe hors-ligne). |
| `suggest_creative_mashups` | `reference: OracleTrackRef` (`id`, `title`, `artist`, `genre`, `camelotKey`, `bpm`, `durationSec`), `candidates: OracleCandidate[]` (`OracleTrackRef` + `technicalScore`, `keyLabel`, `tempoLabel`, `isValidatedDuo`) | **OracleCreativeResponse** `{source, model, suggestions}` : Top 5 argumenté de duos mashup via OpenRouter (`source` = `openrouter`) ou repli déterministe (`source` = `deterministic-fallback`). Chaque **OracleSuggestion** = `{trackId, category, badgeLabel, archetype, roleRef, roleCandidate, pitch, creativityScore}` ; `category` ∈ `club-safe`, `genre-flip`, `narrative`, `wildcard` ; `creativityScore` borné `0..=100`. Garde-fou anti-hallucination : `trackId` strictement présent dans `candidates`, doublons fusionnés, troncature à **5** ; `candidates` vide → `suggestions: []` ; `model` renvoyé seul, jamais la clé. |

### 3.4 Outillage développeur — CodeGraph (pré-index du graphe de code)

**CodeGraph** (`@colbymchenry/codegraph`, licence MIT, **100 % local**) pré-indexe le graphe de
code d'AlcheMix II dans une base SQLite `.codegraph/codegraph.db` (ignorée par Git), couvrant le
pont complet **Svelte/TypeScript ↔ IPC Tauri ↔ Rust** pour réduire drastiquement les tokens
d'exploration par l'agent développeur.

- **Indexation** : `codegraph init --yes` à la racine (ou `codegraph index` pour reconstruire),
  resynchronisation incrémentale `codegraph sync`, état `codegraph status`. Backend de stockage
  **`node:sqlite` natif (full WAL)**. Installé globalement (`npm install -g
  @colbymchenry/codegraph`). Sur Windows, le binaire est trouvé via `$env:Path += ';' +
  (npm prefix -g)`.
- **Requêtes** : `codegraph query "<terme>"` (recherche d'un symbole) ; `codegraph explore
  "<sujet>"` (symboles + chemins d'appel + source en une passe) ; **analyse d'impact**
  `codegraph impact <symbole>` et appelants/appelés `codegraph callers`/`callees <symbole>`
  (critique avant tout changement sur `Player`, `mixerStore`, `audio.rs`, `stems.rs`) ;
  `codegraph affected` (tests impactés) ; `codegraph context` (contexte pour une tâche).
- **Intégration agent** : skill locale `.agents/skills/codegraph/SKILL.md` ; directive
  `.clinerules/05` (interroger le graphe AVANT de multiplier `read_file`/`grep`) ; serveur MCP
  Cline `codegraph serve --mcp` (auto-sync temps réel par file watcher) dans
  `cline_mcp_settings.json`.
- **Preuve IPC** : `codegraph callers load_audio_file` résout la fonction Rust
  `load_audio_file` (`src-tauri/src/commands/mod.rs`) et le vis-à-vis frontend `loadAudioFile`
  (`src/lib/ipc/client.ts`) — le pont Svelte↔Rust est correctement indexé.

**Flux d'exploration frugal recommandé** : `codegraph_explore`/`explore` sur le sujet d'un ticket
→ `codegraph impact`/`callers` sur les symboles critiques → lectures ciblées uniquement sur les
fichiers réellement concernés → `codegraph affected` avant le passage des tests.

---

### 3.ad Éditeur vocal & montage — la playlist

L'éditeur cesse d'empiler ses commandes au-dessus des pistes : **deux barres** et un **tiroir**.

| Élément | Valeur livrée |
|---|---|
| Rangées du cadre | `40px` (Transport & Horloge maître) · `32px` (Boîte à outils Playlist) · `minmax(0, 1fr)` (corps) · `auto` (JSON) · `26px` (pied) — `overflow: hidden` |
| Barre 1 | LECTURE/PAUSE · ARRÊT · **CLIC** · compteur `M01.1 • 00:00` · **BPM** maître · `÷2` / `×2` (bornés 40…300 BPM) · badge **STRETCH** verrouillé (`lock`) · ANNULER / RÉTABLIR / RÉINITIALISER · ÉCOUTER CE MONTAGE · APPLIQUER AU BEATGRID · Fermer |
| Barre 2 | Quatre outils exclusifs (`1` Flèche · `2` Ciseau · `3` Cloner · `4` Muet) · aimant unique `OFF / 1⁄4 / 1⁄2 / 1 MES / 4 MES` · menu unique **ASSISTANTS IA** (auto-découpe des vocaux, voix principale, contrepoint de silences, raccord, blocs de voix, repères de section et de voix, calage, JSON) · voies TOUS/ACTIFS · trois boutons-icônes (repères voix A, formes d'onde, couper au curseur) |
| Groupes de platine | En-tête de 22 px : chevron **Plier/Déplier**, `STRETCH`, `÷2` / `×2`, muet des quatre registres, BPM de la platine. **Replié** : `VOIX` + `INST` (BATT + BASSE + AUTRE peints en trois bandes, aucun clip fusionné). **Déplié** : quatre registres avec fader `dB`, `M` et `S`. |
| Tiroir PRÉCISION | Largeur **0** et `visibility: hidden` fermé, **296 px** ouvert ; ouvert au clic sur un clip. Contenu : origine, début/fin (mesures + ms), libellé, source, durée, position, fondus entrée/sortie, dosage `dB`, filtre HPF/LPF, **PRÉ-ÉCOUTER LE RACCORD**, VU-mètres, volumes de platine, crossfader, DOSER·VALIDER·LIVRER, ALIGNEMENT DES PLATINES et la barre de PLAGE |
| Formes d'onde | Canvas 2D par clip en `devicePixelRatio` (borné à 3) : **corps RMS** translucide (émeraude A `#10b981`, bleu B `#3b82f6`) + **traits de crête**. Source : `loadStemWaves` — pics et RMS lus en **un seul** passage du WAV, même cache que `loadStemEnvelope` |
| Grille | Doré toutes les **4 mesures**, trait de mesure, trait de temps selon le zoom (`gridStride`) |
| Panoramique | Barre de 20 px au-dessus de la règle : fenêtre glissable, bords redimensionnables (le zoom suit), `Ctrl + molette` **centré sous le curseur** ; clavier ← → sur la fenêtre |
| Gestes sur les clips | Rognage (poignées 8 px, infobulle `M09.1 → M17.1 • 8 mes.`), slip `Alt + glisser` borné à la matière, fondus (poignées triangulaires + courbe), anti-clic **25 ms** à toute coupe, coupe **4 registres** `Maj + clic`, clonage/boucle (outil CLONER, `Ctrl+D`), mute (outil MUET, clic droit) |
| Métronome | `Metronome` (WebAudio) : 1000 Hz sur le temps 1, 750 Hz sur les 2 à 4, programmé 120 ms à l'avance sur l'horloge audio, suit la pré-écoute, s'arrête avec le transport, jamais écrit dans la partition ni dans l'export |

**Lois pures** (`src/lib/utils/editorPlaylist.ts`) : `trimClipWindow`, `slipClipWindow`, `sourceBarsOf`,
`measureLabel`, `clipEdgeReadout`, `formatBars`, `gridStride`, `isMeasureBar`, `isAccentBar`,
`waveColumns`, `panWindow`, `panStartFromDrag`, `panStartForZoom`, `instBands`, `clipsCrossingBar`,
`cloneTiles`, `clickTone`, `clicksInWindow`. Audio : `src/lib/audio/metronome.ts` et
`wavesFromWavBytes` / `loadStemWaves` dans `src/lib/audio/stemEnvelope.ts`.

**Écarts consignés** : l'outil `PLAGE` reste un cinquième bouton (contrat ALC-448 : texte littéral et
`sample-tool-range`) ; le badge STRETCH porte l'icône Material Symbols `lock` au lieu d'un émoji
(charte : aucun émoji) ; la vérification à l'écran n'a pas été faite à cette passe (aucun Chromium
autorisé) — le budget de hauteur est **calculé** sur les rangées CSS, pas mesuré dans la WebView.


### 3.ae Panneaux flottants et gestes de playlist

**Le défaut corrigé.** Le menu `ASSISTANTS IA` était en `position: absolute` **dans** `.etools`, qui porte
`overflow: hidden` (elle ne doit jamais rogner ses groupes, cf. ALC-455-7) : le panneau était découpé à la
hauteur de la barre, donc invisible. Il est désormais **fixé à la vue** (`position: fixed`,
`z-index: 2000`), positionné par `placeAssistants()` depuis `getBoundingClientRect()` du bouton, largeur
bornée à la place disponible à droite, hauteur plafonnée à l'écran restant (`overflow-y: auto`).
Fermeture par `Échap` (écouteur en **capture**, avant la fermeture de l'éditeur), par clic extérieur et
après toute action (délégation par l'action `use:closeAssistantsOnAction`, jamais un `<div>` cliquable).

**Gestes alignés sur une playlist.**

| Geste | Comportement |
|---|---|
| Outil par défaut | **FLÈCHE** : un clic choisit le clip, le corps se glisse directement (voie et mesure sous le pointeur) |
| Sans aimant | `Ctrl` enfoncé **à la prise** : l'aimant est suspendu pour tout le geste (`Maj` reste le geste de PLAGE, contrat ALC-448/ALC-432) |
| Couper sans changer d'outil | `C`, `Ctrl+B`, ou clic droit → **Couper ici** (menu `sample-clip-menu` : Couper ici · Muet · Boucler une fois · Zoomer sur ce clip · Pré-écouter) |
| Lame de prévisualisation | trait doré de 2 px suivant le pointeur quand le ciseau est actif (1 px sinon), avec sa position écrite |
| Préhension | poignées de rognage de **10 px** révélées au survol ; libellé du clip dans une **bande fixe de 14 px** transparente au pointeur (idem SEQ/SRC et badge de fondu) |
| Zoom | `Ctrl + molette` centré sous le curseur ; **double-clic** sur un clip = fenêtre 1,6 × sa durée, centrée (`zoomWindowForClip`) |
| Défilement | molette **horizontale** ou `Maj + molette` = timeline (`panByPixels`) ; la molette verticale garde le défilement des voies |
| Clic sans déplacement | ne crée plus de point d'annulation fantôme (`memePose`) |


### 3.af Le clip peut bouger, la forme d'onde voit le transitoire

Trois défauts mesurés sur une capture d'usage, et leurs corrections.

**1. Un clip de la longueur de la séquence ne pouvait pas être déplacé.** `placeClip` bornait la
position à `totalBars − durée + 1` : pour une prise de 132 mesures couvrant la séquence, cette borne
vaut **1** — aucun déplacement possible, sans un mot. La fin demandée est désormais calculée, l'axe
s'étend jusqu'à elle (borné par `SAMPLE_CLIP_LIMITS.maxBar`), `sequenceBars` grandit **avec** le geste,
et l'axe ne rétrécit jamais tout seul. Comme une playlist : pousser un clip plus loin allonge le
morceau.

**2. Formes d'onde en marches d'escalier.** Deux plafonds se cumulaient : l'enveloppe de fichier
comptait **512 tranches** (une par 0,26 mesure sur 132 mesures) et `sampleClipEnvelopeSamples` la
ré-échantillonnait à **192 points** avant le Canvas.

| Avant | Après |
|---|---|
| `STEM_ENVELOPE_BINS = 512` | **8192** tranches (32 Ko par tableau, 512 Ko pour huit stems, un seul passage linéaire du WAV) |
| 192 points par clip | **une colonne par pixel de Canvas** |
| fenêtre calculée en mesures | loi `envelopeSlice` : indices `[from, to)` de la tranche exacte du fichier |

**3. Intuitivité.** L'éditeur ouvre sur une **fenêtre de 32 mesures** quand la séquence dépasse
40 mesures (`autoZoomOnce`, réarmé à chaque ouverture) : GLOBAL donnait 15 px par mesure, où une phrase
de 2 mesures fait 30 px. Et une commande **`CALER SUR LA VOIX`** (tiroir PRÉCISION et menu du clip) pose
le début du clip sélectionné sur le début de phrase le plus proche de la VOIX de l'autre platine — loi
pure `nearestStart`, refus expliqué quand la VOIX de référence n'a aucune phrase.

**Surface allégée** : le pied de page ne récite plus 300 caractères de raccourcis (neuf gestes
essentiels sur une ligne, liste complète en infobulle) ; les drapeaux `V1…V12` de la règle ne
s'affichent qu'à partir de 24 px par mesure.


### 3.ag Densité de l'écran : une seule densité mémorisée

Deux états, un interrupteur, rien de perdu. `ESSENTIEL` est le défaut ; `COMPLET` rend tout.

| | ESSENTIEL | COMPLET |
|---|---|---|
| Barre 1 / barre 2 / barre panoramique / règle | identiques | identiques |
| En-tête de piste | `icône · Platine · nom · état` (**1** contrôle : le chevron absent) | + chevron de console **24 × 24 px** |
| Console de voie (◀ ▶ M S, fader, dB) | rangée | derrière le chevron, **ouverte par défaut** (le mode rend l'écran d'avant) |
| Tiroir : précision du clip | **toujours là** | toujours là |
| Tiroir : DOSER·VALIDER·LIVRER, ALIGNEMENT | rangés | rendus |

**Ce qui est rangé ne disparaît pas.** L'état `MUET` / `SOLO` remonte dans la rangée du nom (il se lit
sans rien ouvrir) ; `M` / `S` au clavier agissent sur la voie survolée ; le muté d'un clip reste au clic
droit ; le muté de platine reste en tête de groupe.

**Mesure.** Huit voies × six contrôles de console = **48 contrôles hors de l'écran** par défaut. Ce gain
est en nombre de contrôles et en bruit visuel, **pas en hauteur de rangée** : les voies restent en
`flex: 1 1 86px`, l'en-tête replié laisse simplement plus d'air au-dessus de la forme d'onde.

**Mémorisation.** Une clé, deux valeurs : `alchemix.editor.density`, relue à l'ouverture de l'éditeur,
réécrite à chaque bascule, jamais un troisième état.


### 3.ah La tête de lecture existe, et l'outil MUET s'annonce

**Le défaut.** Pendant 40 secondes de lecture (capture du 21 déc. 20h45), le chrono passait de `00:08.813`
à `00:48.078` tandis que le compteur de mesure restait **figé à `M01.1`** et qu'aucun trait ne bougeait sur
la règle ni sur les pistes. Cause exacte :

```ts
// avant
const barSeconds = arrangementBarSeconds(mixerStore.activeArrangementScore?.masterBpm ?? 0);
if (!(barSeconds > 0)) return null;   // → 0 quand aucune partition n'est APPLIQUÉE
```

Sans partition appliquée, la durée de mesure valait **0** : la tête de lecture n'existait pas, et
l'éditeur se lisait à l'aveugle.

| Avant | Après |
|---|---|
| repli sur `0` (donc aucune tête) | repli sur le **tempo maître du montage** (`seqBpm`) |
| calcul inline | loi pure **`playheadBarFromElapsed(elapsed, barSeconds)`** (bornes, chrono négatif, durée non finie) |
| vue immobile | **suivi** : hors fenêtre, la vue rejoint la tête avec un quart de fenêtre d'avance (jamais en GLOBAL, jamais à l'arrêt) |

**L'outil MUET.** Un outil **persistant** qui transforme chaque clic en mute est un piège : dans la capture,
il est resté actif et l'écran s'est vidé de son sans un mot. Tant qu'il est actif, le ruban porte désormais
un bandeau ambre : *« OUTIL MUET ACTIF — un clic sur un clip le rend muet. Touche 1 pour revenir à la
flèche. »* (Sa suppression pure est proposée, pas décidée.)


### 3.ai Dégraissage de la surface : huit retraits

Exécution des huit simplifications issues de l'audit ALC-462, dans l'ordre, avec cette règle : **ce qui
est retiré doit avoir son geste ailleurs**, et le contrat de test qui protégeait l'ancien comportement est
**réaligné sur son intention**, jamais supprimé.

| # | Retiré | Geste conservé |
|---|---|---|
| 1 | Bouton **`LECTURE`** (jouait la partition appliquée — souvent vide — sans le dire) | **`ÉCOUTER CE MONTAGE`** devient le transport unique : jouer le montage en cours, puis pause. `Espace` fait le même geste |
| 2 | **Outil `MUET`** (mode destructif persistant : chaque clic mute) | clic droit → menu du clip · touche **`M`** sur la voie survolée · muet de platine en tête de groupe |
| 3 | **Barre de PLAGE** permanente (22 contrôles grisés) | elle n'apparaît **qu'avec une plage** ; sans plage, une ligne explique `Maj+glisser` |
| 4 | **3 pré-écoutes** (`PRÉ-ÉCOUTER`, `LE RACCORD`, `PRÉ-ÉCOUTER LE RACCORD`) | un seul **`ÉCOUTER AUTOUR`** : 2 s avant le bord, puis le clip |
| 5 | Badge **`STRETCH`** (non cliquable, en barre 1 **et** dans les deux en-têtes de platine) | infobulle du **`BPM`** (Key Lock verrouillé) |
| 6 | Champ **titre** en barre de transport (300 px) | bloc « Partition » du panneau du montage, avec « le titre part avec la partition à APPLIQUER » |
| 7 | **Rail de 5 boutons de zoom** | molette centrée sous le curseur · bords de la **fenêtre panoramique** · libellé `Zoom · 32 mesures` |
| 8 | Touches **`DÉCALER ◀ ▶`** du tiroir | **`←` / `→`** au clavier (`Maj` = 4 pas) · champ de position · `CALER` · `CALER SUR LA VOIX` |

**Bilan mesuré** : **15 contrôles permanents** retirés (LECTURE, MUET, 2 pré-écoutes, 3 badges STRETCH,
titre, 5 boutons de zoom, 2 DÉCALER) **+ 22 contrôles** de la barre de plage qui ne s'affichent plus sans
plage — **37 contrôles de moins** dans l'état par défaut.

**Contrats réalignés** (chacun portait la trace du défaut réparé) : ALC-436 (rail de zoom, pré-écoute),
ALC-440 (boutons de décalage), ALC-457 (barre de plage permanente), ALC-458/459 (inventaire d'outils,
STRETCH), ALC-462 (bandeau MUET, devenu sans objet).


### 3.aj Tête de lecture, verdict de ratio, zoom vertical, alerte des voix

Quatre correctifs issus de l'audit de la capture `2026-12-21_21h20_20.mp4` (150 s, 2552×1372).

**ALC-464 — la tête de lecture ne bougeait pas.** À `01:06` de lecture, le compteur restait à `M01.1`.
Cause : le store n'écrit `arrangementBarNow` / `arrangementPlayheadBar` **qu'au chargement d'une partition
et à la sortie d'ARRÊT M1** — ce sont des *positions de reprise*. La vue les lisait comme la position
courante. La mesure vient désormais du chrono, et la position de reprise ne sert plus qu'à l'arrêt sur
pause. Le transport porte aussi `play_arrow` / `pause` au lieu d'un casque.

**ALC-465 — zoom vertical de la forme d'onde.** Crans ×0,5 · ×1 · ×2 · ×4 + `AJUSTER` (le maximum du
clip occupe la piste) dans la rangée panoramique ; le tracé est **borné à la piste** (il écrête, il ne
déborde pas) ; **plancher de 1 px** sur les crêtes, qui remplace un seuil de 0,35 px effaçant les attaques
faibles.

**ALC-466 — verdict de ratio musical.** `tempoVerdict` (pure, `src/lib/utils/tempo.ts`) teste `1:1`, `3:2`,
`2:3`, `4:3`, `3:4`, `2:1`, `1:2` au sens du logarithme du rapport — un `2:1` est aussi juste qu'un `1:1` —
et rend une cible en BPM, un écart signé et la **transposition en demi-tons** (0 sous 25 cents). Rejoué sur
la capture : A 81,7 × B 137,1 → **3:2**, cible **122,55 BPM** ; B 125,4 → 3:2 à 2,3 % donc **JOUABLE** ;
B 163,4 → **2:1**. Affiché dans la barre 1 de l'éditeur et dans l'Étape 1 · Rythme du Beatgrid. Le bouton
`ALIGNER B` n'apparaît que pour un `1:1` non jouable : une relation 3:2 transpose la voix, elle reste une
décision musicale.

**ALC-467 — alerte « les deux voix sont muettes ».** Bandeau `role="status"` conditionnel + un seul bouton
`RÉTABLIR LES DEUX VOIX` (snapshot annulable, seules les deux voix changent).


### 3.ak Calage des voix : le début de la VOIX, pas le bord du clip

Un seul geste de calage demeure, et il lit la voix.

| Avant | Après |
|---|---|
| `CALER SUR LA VOIX A` alignait des **bords de clips** | aligne les **débuts audibles** des deux voix |
| `◆ REPÈRE VOIX A` + `ALIGNER B SUR A-DÉBUT` + `CADRER B DANS [A-DÉBUT, A-FIN]` (5 contrôles) | **retirés** : même travail, un geste de plus, et un état contradictoire sans repère posé |
| `Aimant : À VOIX A (début) · M1` | `(voix) · M5` — la mesure où la voix commence |
| placement soumis à l'aimant et à la grille | `placeClip(..., exact = true)` : **au millième de mesure** |

**Cause mesurée** : sur la capture du 22 déc., la voix A tient dans **un seul clip M1 → M135** dont les
**~4 premières mesures sont du silence** (le chant commence vers M5). La commande répondait donc
`« VOIX B » calé sur le début de la VOIX A : M1` — juste sur les bords, faux à l'oreille.

**Lois** (`src/lib/utils/editorPlaylist.ts`) : `firstAudibleOffsetBars(peaks, durationBars, seuil=0,12)`
exige **deux colonnes consécutives** au-dessus du seuil (un pic isolé de bruit n'est pas une attaque) ;
`planVoiceAlign({ref, mov})` rend la cible = *début audible de la référence − silence d'entrée du clip
mobile*, avec `audible: false` quand aucun côté ne livre d'attaque — le cas dégradé est alors annoncé, en
repli sur les bords.

**Pourquoi le placement exact** : à 82 BPM une mesure vaut 2,93 s ; arrondir la cible à la mesure entière
déplacerait la syllabe d'un temps et demi. Le geste à la souris, lui, garde l'aimant.

**Cohérence** : les repères visuels de la VOIX A et les ancres de l'aimant vocal pointent la même mesure
que le calage (les voix sortent de la loi générique des bords, `sampleClipAnchors` restant inchangée pour
les autres registres). Les lois de repérage restent dans `src/lib/utils/sampleMarkers.ts`.


### 3.al Audit exhaustif du Beatgrid — 52 contrôles, avant tout code

Relevé par lecture du code (`BeatgridView.svelte`), pas de mémoire : libellé, handler, condition de
désactivation, zone. Verdicts : **43 CONSERVER · 4 RETRAVAILLER · 3 FUSIONNER · 2 DÉPLACER · 0 SUPPRIMER**.

| Zone | Contrôle | Handler | État si désactivé | Verdict |
|---|---|---|---|---|
| Pupitre de rythme (règle, grille, courbes) | `(zoom = z)}>{z} M` | `() => (zoom = z)` | actif | **CONSERVER** — 4 crans utiles ; déjà en rail unique |
| Pupitre de rythme (règle, grille, courbes) | `(target = 'A')}>Platine A` | `() => (target = 'A')` | actif | **CONSERVER** — la cible du nudge doit être dite |
| Pupitre de rythme (règle, grille, courbes) | `(target = 'B')}>Platine B` | `() => (target = 'B')` | actif | **CONSERVER** — la cible du nudge doit être dite |
| Pupitre de rythme (règle, grille, courbes) | `mixerStore.anchorGrid(target)}>Caler 1` | `() => mixerStore.anchorGrid(target)` | actif | **CONSERVER** — SET 1.1 — demandé par la Méthode |
| Pupitre de rythme (règle, grille, courbes) | `mixerStore.nudgeGrid(target, -15)}>◄` | `() => mixerStore.nudgeGrid(target, -15)` | actif | **CONSERVER** — micro-glissement de grille en ms (15 ms) — demandé |
| Pupitre de rythme (règle, grille, courbes) | `mixerStore.nudgeGrid(target, 15)}>►` | `() => mixerStore.nudgeGrid(target, 15)` | actif | **CONSERVER** — micro-glissement de grille en ms (15 ms) — demandé |
| Pupitre de rythme (règle, grille, courbes) | `(courbeVisible = false)}>Masquée` | `() => (courbeVisible = false)` | actif | **RETRAVAILLER** — 3 boutons pour un choix : à passer en rail segmenté à 3 états |
| Pupitre de rythme (règle, grille, courbes) | `toggleCourbeTelemetry('tempo')}>show_chartTEMPO` | `() => toggleCourbeTelemetry('tempo')` | actif | **RETRAVAILLER** — 3 boutons pour un choix : à passer en rail segmenté à 3 états |
| Pupitre de rythme (règle, grille, courbes) | `toggleCourbeTelemetry('key')}>music_noteCLÉ` | `() => toggleCourbeTelemetry('key')` | actif | **RETRAVAILLER** — 3 boutons pour un choix : à passer en rail segmenté à 3 états |
| Barre de transport | `{mixerStore.mashupTransportState === 'pl` | `masterPlayPause` | needAB | **CONSERVER** — héros de contexte en lecture |
| Barre de transport | `mixerStore.stopMashupToZero()} >{UI_LABELS.transportStop` | `() => mixerStore.stopMashupToZero()` | !mixerStore.deckA.filePath && !mix | **CONSERVER** — Stop-Zéro demandé par la Méthode |
| Barre de transport | `CLIC` | `toggleClic` | actif | **CONSERVER** — NOUVEAU — CLIC de travail (SkyLab) |
| Barre de transport | `mixerStore.resetGlobalMixClock()} class="text-[11px] lea` | `() => mixerStore.resetGlobalMixClock()` | actif | **CONSERVER** — chrono de session, secondaire |
| Barre de transport | `mixerStore.isRecordingMashup ? void mixerStore.stopAndSa` | `() => mixerStore.isRecordingMashup ? void mixerStore` | actif | **DÉPLACER** — vers l’onglet Cues & Loops : c’est une capture, pas un transport |
| Bandeau d’état & conflit | `void mixerStore.swapDecks()}>⇄ Inverser A ↔ B` | `() => void mixerStore.swapDecks()` | !mixerStore.deckA.filePath && !mix | **CONSERVER** — rendu dans DEUX branches if/else — une seule touche visible, pas un doublon |
| Bandeau d’état & conflit | `void mixerStore.swapDecks()}>⇄ Inverser A ↔ B` | `() => void mixerStore.swapDecks()` | !mixerStore.deckA.filePath && !mix | **CONSERVER** — rendu dans DEUX branches if/else — une seule touche visible, pas un doublon |
| Bandeau d’état & conflit | `{ mixerStore.deckA.lastError = null; mix` | `() => { mixerStore.deckA.lastError = null; mixerStor` | actif | **CONSERVER** — acquittement d’erreur, contextuel |
| Bandeau d’état & conflit | `mixerStore.toggleStemMute('A', 'vocals')} class="px-2 py` | `() => mixerStore.toggleStemMute('A', 'vocals')` | actif | **FUSIONNER** — avec le sélecteur de rôles A=INST/B=VOIX : trois contrôles coupent la voix |
| Bandeau d’état & conflit | `mixerStore.toggleStemMute('B', 'vocals')} class="px-2 py` | `() => mixerStore.toggleStemMute('B', 'vocals')` | actif | **FUSIONNER** — avec le sélecteur de rôles A=INST/B=VOIX : trois contrôles coupent la voix |
| Onglets du pupitre | `(pupitreTab = 'mashup')}>auto_awesomeMashup &amp; IA` | `() => (pupitreTab = 'mashup')` | actif | **CONSERVER** — deux onglets, un seul visible |
| Onglets du pupitre | `(pupitreTab = 'cues')}>albumCues &amp; Loops` | `() => (pupitreTab = 'cues')` | actif | **CONSERVER** — deux onglets, un seul visible |
| Étape 1 · Rythme | `{ mixerStore.alignTempoAndPhase(); flash` | `() => { mixerStore.alignTempoAndPhase(); flashConfir` | needAB | **RETRAVAILLER** — passe en touche secondaire quand le pitch réparti est en héros |
| Étape 1 · Rythme | `mixerStore.nudgeDeckBPhaseBeats(-1)}>◄ -1 tps` | `() => mixerStore.nudgeDeckBPhaseBeats(-1)` | !mixerStore.deckB.filePath | **CONSERVER** — rattrapage ±1 temps, demandé |
| Étape 1 · Rythme | `mixerStore.nudgeDeckBPhaseBeats(1)}>+1 tps ►` | `() => mixerStore.nudgeDeckBPhaseBeats(1)` | !mixerStore.deckB.filePath | **CONSERVER** — rattrapage ±1 temps, demandé |
| Étape 1 · Rythme | `{pitchSplit.label}` | `applySplitPitch` | needAB | **CONSERVER** — NOUVEAU — pitch réparti (NA7HANMUSIC) |
| Étape 1 · Rythme | `foldDeckTempo('A', true)}>A ÷2` | `() => foldDeckTempo('A', true)` | !mixerStore.deckA.filePath | **CONSERVER** — NOUVEAU — ÷2 / ×2 par platine (ZahraneSound) |
| Étape 1 · Rythme | `foldDeckTempo('A', false)}>A ×2` | `() => foldDeckTempo('A', false)` | !mixerStore.deckA.filePath | **CONSERVER** — NOUVEAU — ÷2 / ×2 par platine (ZahraneSound) |
| Étape 1 · Rythme | `foldDeckTempo('B', true)}>B ÷2` | `() => foldDeckTempo('B', true)` | !mixerStore.deckB.filePath | **CONSERVER** — NOUVEAU — ÷2 / ×2 par platine (ZahraneSound) |
| Étape 1 · Rythme | `foldDeckTempo('B', false)}>B ×2` | `() => foldDeckTempo('B', false)` | !mixerStore.deckB.filePath | **CONSERVER** — NOUVEAU — ÷2 / ×2 par platine (ZahraneSound) |
| Étape 2 · Recette | `{ mixerStore.mashupRecipeManual = true; ` | `() => { mixerStore.mashupRecipeManual = true; autoMa` | actif | **CONSERVER** — rôles A=INST/B=VOIX et inverse — demandé |
| Étape 2 · Recette | `{ mixerStore.mashupRecipeManual = true; ` | `() => { mixerStore.mashupRecipeManual = true; autoMa` | actif | **CONSERVER** — rôles A=INST/B=VOIX et inverse — demandé |
| Étape 2 · Recette | `mixerStore.setMashupStyleProfile('standard')}>nightlife` | `() => mixerStore.setMashupStyleProfile('standard')` | actif | **CONSERVER** — profil Club / Cinéma, un seul actif |
| Étape 2 · Recette | `mixerStore.setMashupStyleProfile('ost-cinema')}>movie` | `() => mixerStore.setMashupStyleProfile('ost-cinema')` | actif | **CONSERVER** — profil Club / Cinéma, un seul actif |
| Actions de mashup & outils | `mixerStore.switchToFullDeckAVocalsCutB()} >VOIX A + INST` | `() => mixerStore.switchToFullDeckAVocalsCutB()` | needAB || mixerStore.deckA.stemsSt | **FUSIONNER** — redondant avec les deux boutons de coupure de voix — à unifier en un jeu de rôles |
| Actions de mashup & outils | `(sampleEditorOpen = true)} >ÉDITER SAMPLES` | `() => (sampleEditorOpen = true)` | mixerStore.deckA.stemsStatus !== ' | **CONSERVER** — héros quand l’édition est le sujet |
| Actions de mashup & outils | `(arrAdvOpen = !arrAdvOpen)} > settings Outils avancés {a` | `() => (arrAdvOpen = !arrAdvOpen)` | actif | **CONSERVER** — tiroir déjà fermé par défaut |
| Actions de mashup & outils | `void mixerStore.runFullAutoMashup(autoMashupMode, false)` | `() => void mixerStore.runFullAutoMashup(autoMashupMo` | needAB || mashRunning | **CONSERVER** — démo/annulation du pilote automatique |
| Actions de mashup & outils | `mixerStore.cancelFullAutoMashup() : () => mixerStore.sav` | `mashRunning ? () => mixerStore.cancelFullAutoMashup(` | actif | **CONSERVER** — démo/annulation du pilote automatique |
| Actions de mashup & outils | `tune` | `openChefAiModal` | actif | **DÉPLACER** — vers 03 • ORGUE : c’est le poste de composition |
| Onglet Cues & Loops | `= 0 || undefined} data-live={cuePlaying('A', i) || undef` | `() => { if (mixerStore.deckA.filePath) mixerStore.se` | !mixerStore.deckA.filePath || unde | **CONSERVER** — utile, déjà sobre |
| Onglet Cues & Loops | `= 0 ? ' a ' + cueTime('A', i) : ''}`} aria-disabled={mix` | `() => mixerStore.recallHotCue('A', i)` | mixerStore.deckA.hotCues[i] < 0 || | **CONSERVER** — rappel de repère, état actif affiché |
| Onglet Cues & Loops | `= 0 || undefined} data-live={cuePlaying('B', i) || undef` | `() => { if (mixerStore.deckB.filePath) mixerStore.se` | !mixerStore.deckB.filePath || unde | **CONSERVER** — utile, déjà sobre |
| Onglet Cues & Loops | `= 0 ? ' a ' + cueTime('B', i) : ''}`} aria-disabled={mix` | `() => mixerStore.recallHotCue('B', i)` | mixerStore.deckB.hotCues[i] < 0 || | **CONSERVER** — rappel de repère, état actif affiché |
| Onglet Cues & Loops | `mixerStore.setLoop('A', l)}>{l === 0.5 ? '½' : l}` | `() => mixerStore.setLoop('A', l)` | !mixerStore.deckA.filePath | **CONSERVER** — boucle par platine (½ · 1 · 2 · 4 · 8) |
| Onglet Cues & Loops | `mixerStore.setLoop('A', null)}>` | `() => mixerStore.setLoop('A', null)` | mixerStore.deckA.loopBeats === nul | **CONSERVER** — boucle par platine (½ · 1 · 2 · 4 · 8) |
| Onglet Cues & Loops | `mixerStore.setLoop('B', l)}>{l === 0.5 ? '½' : l}` | `() => mixerStore.setLoop('B', l)` | !mixerStore.deckB.filePath | **CONSERVER** — boucle par platine (½ · 1 · 2 · 4 · 8) |
| Onglet Cues & Loops | `mixerStore.setLoop('B', null)}>` | `() => mixerStore.setLoop('B', null)` | mixerStore.deckB.loopBeats === nul | **CONSERVER** — boucle par platine (½ · 1 · 2 · 4 · 8) |
| Onglet Cues & Loops | `{ mixerStore.nudgeVocalPhaseBeats(-1); f` | `() => { mixerStore.nudgeVocalPhaseBeats(-1); flashCo` | needAB | **CONSERVER** — calage vocal fin, demandé |
| Onglet Cues & Loops | `{ mixerStore.nudgeVocalPhaseBeats(1); fl` | `() => { mixerStore.nudgeVocalPhaseBeats(1); flashCon` | needAB | **CONSERVER** — calage vocal fin, demandé |
| Onglet Cues & Loops | `Retour Calage` | `returnToCue` | !startSaved | **CONSERVER** — Retour Calage, demandé par le protocole E2E |
| Onglet Cues & Loops | `{ mixerStore.resetDeckStems('BOTH'); fla` | `() => { mixerStore.resetDeckStems('BOTH'); flashRese` | !mixerStore.deckA.filePath && !mix | **CONSERVER** — retour aux stems, destructif mais annulable par rechargement |
| Onglet Cues & Loops | `mixerStore.toggleVocalRelayStep()} title={`Voix de ${mix` | `() => mixerStore.toggleVocalRelayStep()` | actif | **CONSERVER** — relais vocal manuel |

**Ce que l'audit a établi, en clair**

- Le Beatgrid possède déjà le transport demandé (LECTURE/PAUSE maître, ARRÊT-ZÉRO), `SET 1.1`
  (`anchorGrid`), le micro-glissement en **ms** (`nudgeGrid(target, ±15)`), les rôles `A=INST / B=VOIX`
  (les deux recettes de l'Étape 2), `⇄ INVERSER A ↔ B`, les boucles par platine, `Retour Calage` et les
  repères de phrases. **Rien de tout cela n'a été dupliqué.**
- Le `⇄ INVERSER A ↔ B` apparaît **deux fois** dans le markup (lignes 955 et 962) : ce sont les deux
  branches du bandeau d'état (conflit de voix / pas de conflit). **Une seule touche est visible à la
  fois** — ce n'est pas un doublon à l'écran, et le n° de ligne ne doit pas faire conclure à un
  empilement.
- Manquaient : le **CLIC**, le **÷2 / ×2 par platine**, le **pitch réparti** et le **calculateur de
  tonalité** — c'est précisément ce que les trois tutoriels ajoutent à l'outil existant.
- Deux déplacements proposés (non exécutés faute d'arbitrage) : `● REC MASHUP` vers Cues & Loops (c'est
  une capture, pas un transport) et `IA (tune)` vers 03 • ORGUE (c'est le poste de composition).

### 3.am Méthode Ultime de Mashup, intégrée au Beatgrid

Source : transcriptions automatiques de trois tutoriels récupérées **sans navigateur**
(`uvx yt-dlp --write-auto-subs`) — SkyLab (« COMMENT FAIRE UN MASH UP AVEC FL STUDIO ? »), le tutoriel
`o5H-sQBM-M4`, et « How To Make A Mashup In FL Studio » (272 s). La méthode en cinq gestes, et son
application dans AlcheMix II :

| Geste du tutoriel | Où il vit désormais dans AlcheMix II |
|---|---|
| 1. BPM d'abord, `STRETCH` + « fit to tempo » | `STRETCH` est la loi du moteur (Key Lock), `Aligner Tempo & Phase` et le **verdict de ratio** (ALC-466) disent la cible |
| 2. Demi-temps (`162 ÷2 = 81`, « 100 BPM passe aussi sur 50 ») | **`÷2` / `×2` par platine** (NOUVEAU, ALC-469) — `setDeckPitch(id, ±50/100)`, hauteur conservée |
| 3. Tonalité ensuite, **correction répartie** (« +2 d'un côté, −1 de l'autre ») | **`splitPitchMatch`** (répartition de la correction de *tempo*, ALC-469) et **`splitKeyMatch`** (calculateur de correction de *tonalité*, ALC-470) |
| 4. Métronome immédiat (« le truc qui m'aide le plus ») | **`CLIC`** dans la barre de transport du Beatgrid (NOUVEAU, ALC-469) |
| 5. Hygiène de mix (coupes, EQ, sidechain) | mute par clip et fondus (éditeur), HPF/LPF, *ducking* et profils Club / Cinéma (Étape 2 · Recette) |

**Chiffres de la répartition** (duo de référence 81,7 × 129,1 BPM, relation 3:2) : sur B seule la
correction serait de **−5,07 %** ; répartie, elle est de **±2,60 %** — soit **44,4 cents** par platine au
lieu de 88, la moitié de la transposition. Le seuil de transparence (3 % ≈ 51 cents) est un paramètre
nommé : au-delà, le plan est rendu **marqué**, jamais refusé.

**Limite assumée** : la répartition de *tonalité* est un **calculateur**. Le moteur ne pose pas encore une
transposition choisie (le Key Lock compense la vitesse, il ne transpose pas à la demande) : la pastille
dit quoi faire, sans afficher une touche APPLIQUER qui n'existe pas.


### 3.an Synchronisation interface/audio : l'incident « ce qu'on entend n'est pas ce qu'on voit »

**Mesure, avant toute hypothèse** — capture du 22 déc. 09h04 (30 s, piste audio extraite) :

| Grandeur | Mesuré |
|---|---|
| Début de l'audio dans la capture | 2,0 s |
| Pulsation de l'audio | **0,490 s** (25 attaques à 0,49/0,495) → **122,4 BPM** |
| Affichage de l'interface | `M05.2 • 00:13` → 12,5 s pour 4,25 mesures → **82 BPM** |
| Rapport | 122,4 / 82 = 1,4935 → **3:2 exact** |
| Retard de la tête à 13 s de lecture | **2,2 mesures ≈ 4,3 s de musique** |

**Trois causes, toutes dans le code :**

1. **La garde de télémétrie jetait la mesure.** `isStemsTelemetryBpmAcceptable` n'acceptait que
   `1 ± 8 %`, `×2` et `÷2` : une télémétrie stems disant 122,4 face à une référence de 81,7 était
   **rejetée**, et la référence d'étiquette l'emportait sur la mesure des drums. `isTempoRatioConflict`
   (×1,5 / ÷1,5, tolérance **serrée** de 3 %) la retient désormais, la fait **recalculer** puis
   **adopter** si elle est confirmée (`afterRecompute`). Le biais ×5/4 / ×0,8 reste rejeté.
2. **La tête lisait une horloge d'affichage.** `globalMixElapsedSeconds` est un compteur `setInterval`
   d'**une seconde** — sans lien avec le son, avançant par sauts, étranglable — et la mesure se déduisait
   du tempo **déclaré**. Elle lit maintenant la position du **moteur** (temps fichier) au tempo qui
   **sonne** (`effectiveBpmA`), le montage restant le repli.
3. **La position des stems ignorait le facteur de vitesse** (latent) : `stemStartOffset + (ctx.currentTime −
   stemStartCtx)` sans `× rate`. Dès qu'une platine a du pitch, la position rapportée avançait à 1×
   pendant que l'audio avançait à `rate×`. `stemStartRate` est mémorisé au démarrage et appliqué.

**Règle qui en sort** : *l'interface ne possède pas d'horloge. La seule horloge est celle de l'audio ;
toute position affichée est une lecture du moteur, et tout tempo affiché est un tempo qui sonne.* Le
recalage est **annoncé** (`tempo-recalibration`, role=status) : une grille qui change doit dire pourquoi.


### 3.ao Le voyant dit ce qui SONNE, et la grille se MESURE

Capture du 22 déc. 10h07 (73 s). Deux symptômes, deux règles.

**① Un voyant, une vérité : celle du gain réellement appliqué.**

| Mesuré à l'écran | Ce que le moteur appliquait |
|---|---|
| 4 badges `MUET` sur la platine B (+ l'en-tête de platine) | des registres **audibles** (partition qui rouvre, verrou vocal, override DJ) |
| pied de page : « **3** muet(s) » | ni 4 ni 3 : les badges et le résumé ne comptaient pas la même chose |

`laneMutes` lisait la couche **manuelle** (`deck.stemMutes`) ; `applyStemMutes` — seul écrivain des gains —
combine mute manuel, verrou vocal, veto de la partition, veto de phrase et override DJ. Le store publie
désormais **`soundingMutes`**, écrit depuis `eff` (la valeur qui part au moteur), et le voyant lit cette
vérité. L'autre couche n'est pas cachée : elle est **nommée**.

    MUET               muet manuel ET silence
    MUET·ROUVERT       le mute manuel est posé, mais le registre S'ENTEND
    COUPÉ·PARTITION    la partition le coupe sans que l'utilisateur y ait touché

Le pied compte les registres silencieux — la même vérité que les voyants.

**② La grille ne se déduit pas, elle se MESURE.**

Mesure de la capture : audio à **0,49 s par battement (122,4 BPM)**, affichage à `M01.1 → M11.2 → M19.2`
(17,25 mesures en 50 s = **82,8 BPM**). Rapport **1,478** — **non binaire**, donc invisible pour les gardes
d'octave : l'éditeur ne peut pas confronter la référence déclarée à ce qui sonne, puisque les deux nombres
viennent de la même source.

D'où la commande **`RECALER` (`sample-regrid`, barre 1)** : elle demande une **mesure** au moteur
(`refreshTempoCamelot`, une analyse de fichier sans garde d'octave), reconstruit la règle, les durées de
clip et la tête de lecture sur cette mesure, et **dit ce qu'elle a trouvé** — y compris quand elle
**confirme** la grille. Aucune détection automatique n'a été ajoutée (elle serait fausse) : un contrat
vérifie explicitement son absence.


### 3.ap Le MUET d'un clip écrit les deux plans

Capture du 22 déc. 10h36. Trois gestes de l'utilisateur — mute de la VOIX A, déplacement de la VOIX B au
début de la VOIX A, mute des instruments de B — et un constat : *l'audio ne correspond pas*.

**Relevé** : 4 voies dessinées **hachurées** (VOIX A + BATT/B + BASSE/B + AUTRE/B) tandis que le pied
annonce **« 1 muet(s) »**, transport en lecture, partition appliquée. Audio, par bandes : la bande
**< 200 Hz reste entre 0,57 et 0,92 pendant toute la lecture** (lit basse/batterie plein), la bande
**300–3 000 Hz** va et vient (0,13 → 0,40 → 0,20).

**Cause** : trois vérités pour un même état.

    hâchage des clips   `clip.muted`            (couche MONTAGE)
    badges et pied      `soundingMutes`         (couche MOTEUR)
    ce qu'on entend     la PARTITION appliquée et en lecture

Le **MUET d'un clip n'écrit qu'un plan** : il ne coupe le son qu'une fois la partition appliquée *et* en
lecture. ALC-440 avait corrigé exactement ce défaut pour la touche **M de la voie** (deux plans écrits) ;
le bouton **MUET du clip** n'avait jamais reçu la même correction.

**Correctifs**

1. `toggleMute(clip)` aligne la couche moteur quand **tous les clips de la voie** sont muets (le son est
   coupé tout de suite) ; quand le mute ne couvre qu'une partie de la voie, le compte rendu dit que le
   reste continue de sonner jusqu'à l'application.
2. Bandeau **`mutes-not-heard`** : quand des clips muets ne sont pas répercutés dans le son et qu'aucune
   partition ne joue, l'écart est écrit avec le geste qui le répare — `APPLIQUER ET ÉCOUTER`.
3. `toggleStemMute` **lève aussi l'override DJ** (`_djStemOverride`), après le verrou vocal : le dernier
   geste explicite gagne, plus rien ne rouvre un mute en silence.

**Règle** : *un MUET se juge sur le son. Toute couche qui peut l'emporter sur un geste doit être nommée —
sinon l'utilisateur voit une intention et entend autre chose.*


### 3.aq Trois tempos pour une seule musique

Capture du 22 déc. 10h52 (119,3 s). Constat à l'écran, relevé image par image :

    barre 1              « 82 »                      ← la grille du montage
    règle (à côté)       « 122 BPM · stems prêts »   ← la MESURE de la platine
    panneau de précision « 129,1 BPM »               ← la vitesse de clip
    verdict              « RATIO 3:2 · IMPOSSIBLE »  ← l'appli se contredit elle-même

L'audio, lui, pulse à **0,490 s (122,4 BPM)** — mesuré par autocorrélation de l'enveloppe de flux sur
la partie musicale (harmoniques dominantes 0,49 / 0,98 / 1,48). Une grille à 82 ne peut donc pas suivre,
et **aucun repère de mesure ne peut tomber juste** : c'est la cause commune des deux plaintes — « pas de
repère précis » et « pas de correspondance entre l'audio et le montage ».

**Règle** : *le tempo mesuré de la platine qui joue prime sur toute référence déclarée.* La grille
**adopte `effectiveBpmA`** — la valeur que la règle affiche déjà — dès qu'aucune partition n'est écrite,
qu'aucun `÷2`/`×2` n'a été demandé et que les stems sont prêts ; elle **le dit**. Garde-fous : une
partition écrite fait foi, sans mesure on ne devine pas, et un DJ en lecture n'est pas dérangé.

**Et un repère qu'il faut chercher ne sert pas** : les repères de voix (ALC-445, début **audible** depuis
ALC-468) sont désormais **visibles d'ouverture**. Ils disent où viser ; ils ne disaient pas de combien on
est à côté — d'où le **repère chiffré** `sample-voice-gap` : l'écart, en mesures, entre la première
syllabe audible de la voix A et celle de la voix B (« VOIX B +2,80 MES » → « VOIX B CALÉE »), et le geste
qui le ramène à zéro.

*(Mesure accessoire : l'audio ne commence qu'à 67 s sur 119 — les deux tiers de la session se sont passés
à chercher un alignement sans référence visuelle **et sans retour sonore**.)*


### 3.ar La mesure du fichier l'emporte sur le tempo écrit

Capture du 22 déc. 11h23. Trois cadences différentes dans la même image, pendant la lecture :

    compteur de mesures    M11.1 à 00:12   →  1,09 s par mesure
    grille affichée        82 BPM          →  2,93 s par mesure
    musique                122,4 BPM       →  1,96 s par mesure   (mesurée, trois captures de suite)

C'est le « déphasage » perçu : aucune des trois ne suit les autres. Et la barre de titre, elle, affiche
**82**.

**Cause 1 — la partition portait le tempo de l'AUTRE platine.** `meta.bpmA` valait bien `effectiveBpmA`
(122,4) : le tempo de référence des clips était juste. C'est le **`masterBpm` de la partition appliquée**
qui valait 82 — le tempo de la platine B, exactement ce que désigne le verdict « RATIO 3:2 »
(122,4 / 81,7 = 1,498). Le garde-fou ajouté en ALC-474 (« une partition écrite fait foi ») a protégé
cette erreur : **une grille à 82 pour une musique à 122,4, soit une mesure d'écart toutes les deux
mesures**, et tous les repères posés à côté.

    RÈGLE  Une partition ne peut pas avoir raison contre la mesure du fichier qu'elle fait jouer.
           Si son tempo s'écarte de ce qui sonne, c'est ELLE qui est fausse — elle est corrigée, et
           l'écart est annoncé. `corrigerTempoPartition(bpm)` ne réécrit QUE `masterBpm` : les mesures
           de la partition ne bougent pas, une mesure reste une mesure.

**Cause 2 — le constat énonçait le geste sans l'offrir.** La voie VOIX A était vide (« aucune respiration
détectable »), donc aucun clip, donc **aucun repère**, et l'outil de découpe vit dans la console rangée
derrière le chevron de densité ESSENTIEL. Les deux constats de la voie voix portent désormais leur bouton,
là où le problème s'affiche — et disent le lien : *sans découpe, il n'y a ni clip, ni repère, ni rien à
caler*.


### 3.as Beatgrid : un seul tempo, un seul vocabulaire, un relevé de diagnostic

Quatre lots livrés en une passe, tous sur l'éditeur / Beatgrid, sans une ligne de Rust.

**Lot 1 — source unique de vérité tempo & transport.**

| Ce qui s'affichait | Ce qui s'affiche |
|---|---|
| `RATIO 3:2 · IMPOSSIBLE` (en permanence) | `RATIO 3:2 · ÷2/×2 OU STRETCH ~n %` — libellé orienté décision |
| deux tempos mesurés confondus | `effectiveBpmA` en émeraude, `effectiveBpmB` en bleu (`data-bpm-deck`) |
| lame `M0.00` | `measureLabel()` partout : `M01.1` |

Le mot « IMPOSSIBLE » a quitté la loi `tempoVerdict` : une relation 3:2 est un **rapport rythmique**, pas
une panne. Les valeurs mesurées sont le seul maître : `masterBpm` (corrigé par ALC-475) suit
`effectiveBpmA`, la partition est réalignée par `corrigerTempoPartition` (tempo seul, jamais la timeline).

**Lot 2 — compteurs et mutes réconciliés.**

    muet PLEIN          la VOIE est silencieuse côté moteur → badge + hachures + pied de page (« n muette(s) »)
    muet EN ATTENTE     le clip est muet dans le montage, la voie sonne encore → hachures + bordure or,
                        compté à part (« n clip(s) mutés en attente d'application »)

Règle, pied de page et badges lisent la même source (`clipCount`, `totalBars`, `soundingMutes`). Les gestes
contextuels de VOIX A (`DÉCOUPER EN BLOCS DE n MES`, `AUTO-DÉCOUPER LES VOCAUX`) restent là où l'absence de
clip est signalée.

**Lot 3 — bouton `DIAGNOSTIC`.**

Loi pure `src/lib/utils/diagnostic.ts` (`buildDiagnosticObject`, `buildDiagnosticJson`), bouton
`sample-diagnostic` en barre 1 : copie presse-papiers + console, **lecture seule** (ni transport, ni gain,
ni cadrage). Un relevé remplace une vidéo :

    {
      "bpm": { "master": 81.7, "partition": 82, "effectiveA": 81.7, "effectiveB": 122.4 },
      "ratioLabel": "RATIO 3:2 · JOUABLE",
      "counter": { "measure": "M01.1", "bar": 1, "beat": 1, "elapsedSeconds": 0, "transport": "stopped" },
      "clipWindows": { "actives": 2, "muettes": 2, "enAttente": 1, "detail": [ … 16 fenêtres au plus ] }
    }

**Lot 4 — preuves.** 10 contrats `tests/alc476Diagnostic.test.ts` (dont le scénario 3:2 : cible B =
81,7 × 1,5 = 122,55 ; rapport jouable à 0,1 % ; après stretch → JOUABLE ; Stop-Zéro → M01.1, 0 s).
`npm run check` 0/0 · suite **1308/1308** · `npm run build` ✔ · `cargo` non requis (aucun `src-tauri/`).


### 3.at Le relevé dit aussi ce que le MOTEUR joue

Capture du 22 déc. 20h16 (83,6 s). Trois tempos dans la même image :

    grille et compteur   M05.1 à 00:11 → M15.2 à 00:41   =  2,97 s par mesure  →  80,8 BPM
    platine A (déclarée) « 82 BPM · stems prêts »        (émeraude)
    platine B (déclarée) « 139 BPM · stems prêts »       (bleu) → pastille 3:2 · STRETCH ~12 %
    audio mesuré         0,490 s par battement           →  122,4 BPM  (bandes < 150 Hz ET 250–2 500 Hz,
                                                           rapport 87:1 devant 0,732 s = 82 BPM)

**L'écart ne pouvait pas être tranché** : l'interface affichait `effectiveBpm` (ce qu'elle croit) mais
n'exposait ni le tempo du **fichier** ni la vitesse **réellement appliquée** par le moteur. Deux
hypothèses restaient ouvertes — fichier à 122,4 BPM dont la vitesse demandée (−33 %) n'atteint jamais le
moteur, ou base détectée fausse — et rien dans l'appli ne permettait de les séparer.

**Ajouté** : `Player.rate` et `Player.stemsRate` (lecture seule) ; dans `diagnostic.ts`, un bloc
`decks.{A,B}` = `{ base, pitchPercent, rate, stemsRate, heardBpm }` et un `driftPct` (écart entre le tempo
déclaré et celui qui est entendu). Quatre chiffres par platine qui tranchent la question en un clic.

*Ce qui n'est PAS déclaré* : aucune correction du déphasage — la preuve manque encore, et une hypothèse
non mesurée n'est pas un fait.


### 3.au Reprise Cahier des charges v2 : ce qui manquait vraiment

Audit de l'existant avant d'écrire une ligne : l'essentiel du cahier v2 est **déjà en place** depuis
ALC-455→476. Le tableau ci-dessous dit ce qui a été trouvé tel quel, ce qui a été ajouté.

| Demande v2 | État | Preuve |
|---|---|---|
| 2 barres + 1 tiroir | **déjà en place** | tiroir PRÉCISION fermé sans sélection, largeur 0 (ALC-458) |
| 4 outils exclusifs | **ajouté** | 4e outil **MUET** rétabli (clavier `4`, clic = bascule réversible) |
| badge STRETCH 🔒 | **ajouté** | badge inerte `role="img"` dans la barre 1, or `#edbf7a`, `.estretch` |
| ÷2 / ×2 bornés 40–300 | déjà en place | message de refus nomme les bornes |
| DPR ≤ 3, pics + RMS, repli | déjà en place | ALC-458 `.eflat` |
| barre panoramique, raccord 2 s | déjà en place | `.epan`, `sample-preview-join` |
| rognage 8 px | **divergent — conservé à 10 px** | ALC-459 ; 8 px réduiraient la zone de saisie |
| fixtures BPM | **ajouté** | 3 fixtures : même tempo, octave ×2/÷2, écart fort 81,7 ↔ 139,1 |

**Retournements assumés.** ALC-459 / ALC-462 / ALC-463 interdisaient l'outil MUET et le badge STRETCH (le
premier par crainte du « mode destructif persistant », le second parce qu'il ressemblait à un bouton sans
en être un). Le Cahier v2 les rétablit : quatre assertions ont été réécrites avec la mention explicite du
retournement, et le piège d'ALC-463 est neutralisé autrement — clic = **bascule réversible** (snapshot,
ANNULER), aucun bandeau d'alerte à maintenir ; badge en `role="img"`, cadenas, non pressable.

**Preuve** : `npm run check` 0/0 · suite **1320/1320** (8 contrats `alc478RepriseV2`) · build ✔ ·
`driftPct = 0` quand `rate` suit la vitesse demandée · retour `M01.1` (loi `measureLabel` + `stopMashupToZero`).
*Non prouvable ici* : le relevé JSON « après LECTURE + ARRÊT » — il exige l'application réelle.


### 3.av v3 — purge du mille-feuille et horloge maître unique

**Mesure avant code** : éditeur 5 281 lignes (137 points de test), Beatgrid 1 919, Rouleau 4 050 — soit
**11 250 lignes d'UI**. L'architecture demandée (2 barres + tiroir PRÉCISION fermé par défaut + onglets
centraux) est **déjà** celle de l'éditeur depuis ALC-455→458 : la v3 porte donc sur la **purge**, pas sur
une réécriture.

**Purge 1 — un seul bandeau d'état.** Trois bandeaux pouvaient s'afficher **ensemble** dans le corps
(`mutes-not-heard`, `tempo-recalibration`, `sample-voices-muted`) et dire trois choses voisines. Ils
deviennent **un seul** `sample-state-banner`, piloté par une loi de priorité écrite une fois :

    etatMontage   1. deux voix muettes        → RÉTABLIR LES DEUX VOIX
                  2. mute de clip non appliqué → APPLIQUER ET ÉCOUTER
                  3. tempo recalé non acquitté → COMPRIS

**Purge 2 — une seule horloge.** Le CLIC de la vue Beatgrid battait sur `effectiveBpmA` (tempo de la
platine) pendant que la grille lisait le tempo maître : deux horloges pour un écran. Nouvelle loi
`mixerStore.masterBpmNow` = **partition écrite ?? mesure de la platine A ?? 120**, lue par la grille, le
compteur M01.1, la tête de lecture **et** le CLIC.

**Preuves** : `npm run check` 0/0 · suite **1324/1324** (4 contrats `alc479V3`) · build ✔ · 4 contrats
réalignés (ALC-467, ALC-469, ALC-471, ALC-473).

**Non fait, et dit** : la réécriture à 0 des 11 250 lignes d'UI — non livrable en une passe et non
vérifiable sans écran ; et le relevé JSON **réel** après LECTURE → ARRÊT → M01.1, qui exige l'application
lancée (bouton DIAGNOSTIC, 3 clics).


### 3.aw Wave Studio — la vue de LECTURE, et le Beatgrid hors parcours

L'atelier (`SampleEditorModal`, 5 281 lignes, 137 contrôles) est excellent pour **monter** et illisible
pour **écouter**. Wave Studio sépare les deux gestes.

    Colonne gauche   PLATINE A — transport réflexe, BPM/clé, stems compacts (MUET lu sur ce qui SONNE),
                     tiroirs `<details>` fermés par défaut
    Colonne centre   LECTURE / PAUSE · STOP-ZÉRO (→ M01.1) · CLIC (horloge maître ALC-479) · aperçu
                     compact du montage (une tuile par repère : émeraude A, bleu B, or pour les deux) ·
                     ALIGNER TEMPO & PHASE · INVERSER A ↔ B · diagnostic `{ }` en lecture seule
    Colonne droite   PLATINE B — mêmes contrôles que A

**Gel respecté** : `BeatgridView.svelte`, `SampleEditorModal.svelte` et `ArrangementRoll.svelte` ne sont
**pas modifiés**. L'atelier est simplement **monté** par Wave Studio (`bind:open={editionOuverte}`), comme
le fait déjà le Beatgrid ; son bouton `ÉDITER (FL STUDIO)` l'ouvre en plein écran (le composant est déjà
`fixed inset-0 z-50` dans le cadre `h-screen overflow-hidden`).

**Masquage** : le crân 04 du Barillet passe de `BEATGRID` à `WAVE STUDIO`, `F4` vise Wave Studio,
`centerView` par défaut = `'wave_studio'`, et le guide redirige `'beatgrid'` → `'wave_studio'`. Aucun
onglet, aucun raccourci, aucun renvoi automatique ne propose plus le Beatgrid — la vue reste dans le code,
hors parcours.

**Preuves** : `npm run check` 0/0 · suite **1330/1330** (6 contrats `alc480WaveStudio`) · build ✔ ·
1 contrat réaligné (ALC-351 : crân 04 = WAVE STUDIO).

**Non fait, et dit** : le bouton de l'atelier s'appelle toujours « APPLIQUER AU BEATGRID » (le renommer
exigerait de modifier le fichier gelé) ; et le relevé JSON **réel** après LECTURE → ARRÊT → M01.1 exige
l'application lancée (bouton `{ }`, 3 clics).


### 3.ax Skeuomorphisme obligatoire sur tout contrôle

Règle absolue : **tout objet de contrôle interactif** — bouton, toggle, fader, slider, crossfader, cue,
loop, sélecteur, tiroir, pad — porte un **relief, une matière et un état visibles**.

    Socle          VzKey (capot ivoire / laiton / cuir, LED d'état), rails encastrés, capots rainurés
    Interdit       <button> nu, <input type="range"> natif, toggle sans relief ni LED
    État           lu SUR le contrôle (LED allumée = actif, capot enfoncé = pressé, rail creusé = valeur)
    Relief         par couches et pseudo-éléments (transform, opacity, background-image) —
                   JAMAIS une box-shadow animée à 60 fps
    Mouvement      prefers-reduced-motion coupe les transitions, le contrôle reste lisible
    Désactivé      porte sa RAISON (infobulle), jamais un gris muet

**Écrite dans** : `.stitch/DESIGN.md`, `.clinerules/03-ui-ux-et-depot.md`, `.agents/skills/unslop/SKILL.md`
et `.agents/skills/stitch-to-svelte/SKILL.md` *(ce dernier chemin n'existait pas : il a été créé avec la
règle et un en-tête minimal)*.

**Inventaire mesuré** (balise `<button>` sans marqueur skeuomorphique + `type="range"` natifs) :

| Composant | plats | sliders | | Composant | plats | sliders |
|---|---|---|---|---|---|---|
| MixerCenter | 10 | 0 | | DeckA | 11 | 0 |
| StemsMixerView | 19 | 0 | | DeckB | 11 | 0 |
| FxRackView | 18 | 10 | | BarrelOrganView | 2 | 0 |
| LibraryView | 42 | 1 | | LiveMixView | 1 | 0 |
| MashupGuideView | 3 | 0 | | **Wave Studio** | **0** | **0** |

**Migré** : Wave Studio (`WaveStudio.svelte` + `WaveDeckColumn.svelte`) — 8 contrôles passés au socle
`VzKey` (capot, LED, libellé) ; `VzKey` gagne une prop `testid` pour rester testable comme un bouton nu.

**Garde-fou** : `tests/alc481Skeuo.test.ts` — détecteur `auditSkeuo` exporté, zéro plat exigé sur la vue de
lecture, et **cliquet** sur les 9 autres composants : le compte mesuré devient un plafond qui ne peut que
descendre. Aucune régression skeuomorphique ne passe.

**Non fait, et dit** : la migration des 125 contrôles plats restants, vue par vue, avec vérification à
l'écran — à l'aveugle elle casserait des mises en page que je ne peux pas voir. Le cliquet protège en
attendant.


### 3.ay Révision skeuomorphique de toutes les interfaces

**Étape 1 — matrice d'audit** (mesurée : `<button>` sans marqueur skeuomorphique + `type="range"` natifs) :

| Zone | Avant | Couverts `app.css` | Restants | `data-skeuo="off"` |
|---|---|---|---|---|
| Châssis / Barillet / barre supérieure | 9 | 9 | 0 | 0 |
| Platines (`DeckA` · `DeckB`) | 24 | 22 | 2 | 0 |
| Console centrale (`MixerCenter`) | 10 | 10 | 0 | 0 |
| Camelot | 0 | 0 | 0 | 0 |
| Orgue / Rouleau | 18 | 3 | 15 | 0 |
| Stems IA | 19 | 19 | 0 | 0 |
| **Rack FX** | 28 | 28 | 0 | 0 |
| Mix Live | 1 | 1 | 0 | 0 |
| Librairie | 44 | 43 | 1 | 0 |
| **Wave Studio** | 0 | 0 | 0 | 0 |
| Guide Mashup | 3 | 3 | 0 | 0 |
| Modales (`ArrangementEditorModal`, `SampleEditorModal`) | 114 | 32 | 82 | 0 |
| **TOTAL** | **270** | **170** | **100** | **0** |

*Lecture des colonnes* : **Avant** = tous les objets de contrôle (boutons + sliders natifs). **Couverts
`app.css`** = ceux qui étaient plats ou natifs et que la couche de rattrapage rend conformes.
**Restants** = ceux qui portaient **déjà** un marqueur skeuomorphique propre (`VzKey`, `.ek`, capot
laiton…) — ce ne sont pas des écarts, ils sont conformes par leur propre classe. **`data-skeuo="off"`** =
échappatoires en service : **zéro**.

**Étape 2 — couche de rattrapage universelle** (`src/app.css`) : tout `<button>` sans socle, tout
`[role=switch|radio|tab]`, tout `<summary>` et tout `input[type=range]` reçoit

    matière       dégradé de capot (3 arrêts) + bordure laiton
    chanfrein     ::before — arête claire en haut, ombre douce en bas
    cabochon LED  ::after — allumé sur aria-pressed / aria-checked / .on, éteint sinon
    enfoncement   :active → transform: translateY(1px) + brightness(0.94)
    focus         :focus-visible → liseré doré 2 px, jamais supprimé
    désactivé     saturate(0.35) + cursor not-allowed (la RAISON reste dans l'infobulle)
    sliders       rail encastré (ombre intérieure) + cabochon doré, webkit ET moz

**Doublons** : aucun conflit de primitive. `app.css` ne porte que les **jetons** (`--vz-key-h`,
`--vz-key-top`…) ; la classe `.vz-key` vit dans `VzKey.svelte` (scoped). La couche **exclut** `.vz-key` et
`.venezia-key` — elle ne se bat jamais contre le socle — et offre l'échappatoire documentée
`data-skeuo="off"` pour un contrôle qui doit rester nu.

**Performance** : les transitions ne portent que `transform`, `opacity` et `filter` — jamais `all`, jamais
`box-shadow`. Les ombres présentes sont **statiques** (relief). `prefers-reduced-motion: reduce` coupe
transitions et enfoncement.

**Étape 3 — preuves** : `npm run check` 0/0 · suite **1340/1340** (6 contrats `alc482SkeuoUniversel`) ·
build ✔ · cliquet d'ALC-481 toujours en place.

**Non fait, et dit** : la réécriture structurelle des 153 balises en `<VzKey>` — vue par vue, avec
vérification à l'écran (Rack FX, Librairie, Stems IA en tête). La conformité visuelle, elle, est immédiate.


### 3.az Migration structurelle — Rack FX, livrée

**Résultat : 28 → 0 contrôle plat.** `FxRackView.svelte` n'a plus un seul `<button>` nu ni un seul
`input[type=range]` natif.

    LOT A   VzRail.svelte — rail encastré qui PORTE la valeur : puits creusé (ombre intérieure),
            remplissage laiton, cabochon doré, valeur en tabular-nums SUR le cabochon.
            Les 10 paramètres du rack y passent (cutoff, résonance, 3 dosages, chaleur, modulation,
            répétitions, amortissement, réverb). L'input natif reste dessous, transparent et plein
            cadre : clavier, lecteur d'écran et glisser-déposer intacts.
    LOT B   18 boutons migrés par groupes — 4 VzKey (Réinitialiser FX, MAINTIEN DE LA TRAÎNÉE,
            REC STEM + FX, ENVOYER VERS PAD LIVE, ce dernier portant sa `reason` quand désactivé),
            5 pastilles .vz-chip (bus A/B/MASTER, cibles stem, modes, divisions), 3 cabochons .vz-led
            (couleur par slot via --led), 6 pavés ± .vz-pad. 28 data-testid posés là où il n'y en
            avait AUCUN.
    LOT C   Cliquet d'ALC-481 : FxRackView verrouillé à 0 plat, 0 slider natif.

**Primitives sœurs** (`.vz-chip`, `.vz-led`, `.vz-pad`, rail de `VzRail`) ajoutées à `src/app.css` :
une touche `VzKey` fait 32 px au minimum et ne peut pas remplacer une pastille de 20 px dans une carte à
`overflow-hidden` sans clipper la grille du rack. Même matière, même laiton, même logique d'état.

**Doublon supprimé** : le bloc CSS mort `input[type='range'].fx-range` (4 sélecteurs, ALC-216) est retiré —
c'était le doublon conflictuel que la migration rendait inutile.

**Défaut corrigé dans le cliquet lui-même** : `auditSkeuo` utilisait `/<button\b[^>]*>/`, qui se laisse
tronquer par le `>` de `=>` dans toute balise multi-lignes — il **sur-comptait** les contrôles plats de
tous les composants (LibraryView 42 au lieu de 35, DeckA/B 11 au lieu de 7). Remplacé par un extracteur qui
ignore le `>` de `=>` ; les plafonds sont reposés sur la mesure réelle.

**Garde-fou des échappatoires** : `data-skeuo="off"` doit être déclaré dans `ECHAPPATOIRES_JUSTIFIEES` avec
sa raison. État : **0 en service**.

**Portes** : `npm run check` **0/0** · suite **1346/1346** (5 contrats ALC-483) · build ✔ · aucun
`src-tauri/` touché. Wave Studio doit d'abord être validé à l'écran.


### 3.bb Finition ergonomique et réalisme skeuomorphique de Wave Studio

Capture `19E4C7D0-4DDC-4247-BEDB-A710B751A7DD.png` + planche `image_07b7c0.jpg`. Les cinq sous-tâches
du ticket fourni sont reprises mot pour mot.

    ALC-484-1  Diagnostic dédupliqué — un SEUL `{ }` en barre supérieure (contrat = 1) — et l'alerte
               d'attente ABSORBÉE dans l'en-tête : `wave-waiting`, pictogramme `hourglass_top`,
               conditionnée à l'absence de piste. Aucune rangée de bandeau ne pousse les colonnes.
    ALC-484-2  Colonne centrale en DEUX rangées symétriques : `wave-transport`
               (LECTURE / STOP-ZÉRO / CLIC) puis `wave-calage` (ALIGNER / INVERSER A↔B), mêmes marges,
               `min-w-0`, `gap-1.5`. Mini-frise `wave-frise` dans APERÇU DU MONTAGE : une graduation
               par mesure, une étape nommée M01 / M05 / M09… tous les 4 mesures (loi pure `ancres`).
    ALC-484-3  Platines — les 4 stems passent en état NEUTRE « éteint » (gris, opacité 60) quand
               aucune piste n'est chargée : MUET/ACTIF ne veut rien dire sans piste. Libellé stems
               remonté à 10 px et `shrink-0` : plus de coupure. Accès rapide CHARGER par platine
               (`wave-load-A/B`), branché sur `audioIpc.openAudioFile()` + `loadTrackFromPath`.
    ALC-484-4  Famille « capot cuivré / touches biseautées » par JETONS NOMMÉS : dix jetons
               `--vz-key-copper-{hi,mid,lo,wall,ink}` et `--vz-key-slate-bevel-{hi,mid,lo,wall,ink}`
               dans `src/app.css`, lus par les capots `copper` et `dark` de `VzKey` ; châssis
               `.vz-chassis`. ÉDITER en cuivre (seule touche colorée), outils en capot sombre.
               Aucune `box-shadow` animée, `prefers-reduced-motion` respecté, **0 échappatoire**
               `data-skeuo="off"`.
    ALC-484-5  Pied MIXAGE — ligne de balance au plancher 11 px (contenu), micro-badges à 10 px,
               aucun texte sous 9 px. Valeur `BALANCE · A 50 / B 50` tabulaire et insécable.

**Portes** : `npm run check` **0/0** · suite **1351/1351** (5 contrats `alc484WaveErgo`) · build ✔ ·
aucun `src-tauri/` touché · `BeatgridView.svelte` et
`SampleEditorModal.svelte` non touchés.


### 3.bc Ergonomie de Wave Studio — audit et lot 1

Audit honnête de la vue Wave Studio sur la capture `28w_z8rm` (840×1200). Les défauts sont classés, et
ceux qui ne sont **pas** corrigés sont nommés comme tels.

**A. Hauteur perdue — le défaut le plus grave**

    A1  le centre est vide sur ~60 % de sa hauteur : tout l'informationnel tient dans les 300 premiers
        pixels, puis un grand vide jusqu'au pied MIXAGE ;
    A2  les colonnes Platines A et B s'arrêtent à mi-hauteur : ~700 px vides sous les 4 voies stems ;
    A3  conséquence : frise, aperçu et stems sont écrasés en haut au lieu d'occuper la place disponible.

**B. Alignement**

    B1  les deux rangées du centre ne partageaient pas la même origine : le mot « CALAGE » décalait la
        rangée 2 de ~75 px — les touches ALIGNER / INVERSER ne s'alignaient sous aucune touche de la
        rangée 1.  CORRIGÉ (lot 1)
    B2  largeurs inégales dans une même rangée : LECTURE ~110 px, STOP-ZÉRO ~95 px, CLIC ~65 px.
    B3  le bouton `{ }` est un capot de ~60×30 px pour deux glyphes : la cible est large, le signe se perd.
    B4  dans les blocs VOLUME A/B, les titres tronqués ne se lisaient pas.  PARTIEL (infobulle, lot 1)

**C. Tailles de police**

    C1  le chrome descendait à 9 px (légende A/B/A+B, étapes de frise, libellés stems) : illisible.
        CORRIGÉ (lot 1 : plancher 10 px, contenu 11 px)
    C2  le pied MIXAGE empile deux lignes denses en 10 px (écart de tempo, harmonie) sur toute la largeur.
    C3  l'en-tête empile 5 informations (titre, compteur, chrono, BPM, ratio) sur une seule ligne de mono.

**D. Troncatures**

    D1  titres coupés en plein mot dans les deux colonnes (« Limahl The Neverending Story Extend… ») et
        dans les deux blocs VOLUME (« The Neverending Story Ext », « Brothers mix)-NEyABL7s »).
        PARTIEL (infobulle complète, lot 1)
    D2  « stems prêts » collé au bord droit, sans marge de respiration.

**E. Position et hiérarchie**

    E1  ÉDITER (FL STUDIO) est bien placé — seule touche cuivrée — mais `{ }` juste à côté a la même
        hauteur et une couleur claire : deux actions de poids très différent se ressemblent ;
    E2  le bouton AUTO-MIX fait ~430 px de large pour trois mots : un vide au milieu ;
    E3  les sept pastilles du Barillet sont petites (~20 px) et serrées sous le tambour.

**Lot 1 livré** : colonne d'étiquettes de largeur fixe (58 px, TRANSPORT / CALAGE) et suppression du
ressort qui décalait la rangée 2 ; plancher typographique (aucun texte sous 10 px, contenu à 11 px) ;
`MarqueeText` accepte une infobulle et les titres tronqués la portent.

**Portes** : `npm run check` **0/0** · suite **1354/1354** (3 contrats `alc485Ergo`) · build ✔.

**Lots 2 à 4 ouverts** (hauteur perdue, rythme des touches, hiérarchie en-tête/pied) : ce sont des
décisions de mise en page qui se valident à l'écran.


### 3.bd Débordement des légendes hors des capots

Défaut signalé à l'écran (capture `bwhm094b`) : des lettres peintes **hors** des boutons, par-dessus la
touche voisine — « LECTURA », « CHARGERS », « ÉDITER (FL STUDI0{ ».

**Cause racine** : `.vz-key` n'avait ni `overflow: hidden`, ni `min-width: 0` sur sa légende. Une touche
comprimée laissait donc son texte dépasser du capot. Le défaut n'était pas dans les vues mais dans le
**socle** — c'est pourquoi il apparaissait partout à la fois.

    SOCLE      .vz-key porte `overflow: hidden` et peut se comprimer ; .vz-label reçoit min-width 0,
               overflow hidden, text-overflow ellipsis et nowrap. Une touche ne peut plus peindre de
               lettres hors de son capot, quelle que soit la largeur disponible.
    EN-TÊTE    rangée bornée (min-w-0 overflow-hidden), alerte d'attente tronquable et raccourcie
               (« EN ATTENTE A & B »), verdict de tempo borné à 190 px, touches d'action insécables.
    CENTRE     la colonne d'étiquettes de 58 px introduite en ALC-485 est RETIRÉE : elle « alignait »
               les rangées mais coûtait exactement la place qui manquait aux touches — c'est elle qui
               a produit le débordement de LECTURE sur STOP-ZÉRO. L'origine commune s'obtient sans
               élément décalant.
    PLATINE    le bouton CHARGER quitte l'en-tête de 26 px (où il écrasait « stems prêts ») et rejoint
               la rangée de transport, à droite du chrono.
    PIED       le bouton AUTO-MIX était en `flex-1` : ~430 px pour trois mots. Borné à 280 px, l'espace
               libre est rejeté à droite pour que ARRÊT et IDLE restent en bout de rangée.

**Portes** : `npm run check` **0/0** · suite **1355/1355** · build ✔ · aucun `src-tauri/` touché.


### 3.be Boutons en symbole seul, signification en pop-up

Demande : « Supprime les informations sur les boutons, n'indique que les symboles. Pour guider
l'utilisateur, la signification de chaque bouton sera indiquée par une pop-up. »

Les légendes tronquées — « LECTUR… », « STOP-ZÉR… », « CLI… », « CHARG… » — disparaissent au profit de
l'icône Material Symbols seule.

    SOCLE       `.vz-key[data-icon-only]` : une touche sans légende devient carrée (rembourrage 8 px,
                `min-width` = hauteur de touche — la cible tactile reste conforme) et la légende n'est
                plus rendue du tout quand elle est vide (plus de gap fantôme après l'icône).
                Le clippage du capot (ALC-486) reste en place.
    WAVE STUDIO 6 touches en symbole seul : play_arrow / pause · stop · av_timer · sync · swap_horiz ·
                edit. Chacune garde son `data-testid` et son `aria-label` complet, et reçoit une pop-up
                qui commence par le mot de l'action (« STOP-ZÉRO — coupe le son et ramène le mashup sur
                M01.1 »).
    PLATINES    LECTURE/PAUSE et CHARGER en symbole seul, pop-up nommant la platine (« Platine A —
                lancer la lecture », « CHARGER — ouvrir le sélecteur de fichier pour la platine A »).

**Règle** : un symbole sans signification n'est pas un progrès, c'est une devinette. Toute touche à
icône seule porte donc **trois** choses : l'icône (le geste), la pop-up `title` (la signification) et le
`aria-label` (le nom accessible). Le contrat `alc487Symboles` refuse une touche qui n'aurait pas les trois.

**Exception déclarée** : les pastilles « 8 MES » / « 16 MES » du pied MIXAGE gardent leur texte — une
durée n'a pas de symbole qui la dise sans ambiguïté. Elles vivent dans `MixerCenter`, partagé avec les
autres vues, et ne sont pas des touches de Wave Studio.

**Portes** : `npm run check` **0/0** · suite **1358/1358** (3 contrats `alc487Symboles`) · build ✔.


### 3.bf Bouton diagnostic : un symbole qui se comprend

Le bouton de relevé JSON de Wave Studio affichait « { } » — un symbole que personne ne peut interpréter
sans lire l'infobulle.

    AVANT   icon="data_object"  →  rendu « { } »  →  cryptique
    APRÈS   icon="troubleshoot" →  loupe à tracé de pouls, le pictogramme universel du diagnostic

La touche reste en **symbole seul** (ALC-487) et sa pop-up commence par le mot de l'action :
« DIAGNOSTIC — copier un relevé JSON en lecture seule : tempos, vitesses réellement jouées, écart,
compteur ». Nom accessible : « Diagnostic — copier le relevé JSON en lecture seule ».

**Hors périmètre, signalé** : les deux autres `data_object` subsistent dans `ArrangementEditorModal` et
`SampleEditorModal`. Ils y sont **accompagnés du mot** (« { } Code JSON », « JSON »), donc lisibles, et
ces modales sont gelées. Un symbole seul est cryptique ; un symbole suivi de son mot ne l'est pas.

**Portes** : `npm run check` **0/0** · suite **1358/1358** · build ✔.


### 3.bg Navigation : l'éditeur de Wave Studio n'ouvre que son propre atelier

Régression corrigée (capture `8808FB95`) : le bouton ÉDITER (FL STUDIO) ouvrait `SampleEditorModal` —
l'ancien éditeur multipiste de 5 281 lignes et 137 contrôles, exactement ce que Wave Studio devait
remplacer.

**Audit — trois chemins ramenaient l'ancien monde**

    1. ÉDITER (FL STUDIO) montait `SampleEditorModal` ;
    2. le guide Mashup avait un onglet `beatgrid` (étape 05 « Atelier BEATGRID ») ;
    3. `centerView` pouvait encore recevoir `'beatgrid'` par plusieurs affectations, dont la
       restauration de la vue mémorisée avant l'ouverture du guide.

La navigation visible (`CENTER_MODULES`, raccourcis F1-F7) était déjà propre depuis ALC-480.

**Corrections**

    ATELIER      Wave Studio monte `WaveStudioWorkshop.svelte` — l'atelier qui lui appartient. Plus
                 aucune référence à `SampleEditorModal`, `BeatgridView` ni `ArrangementEditorModal`
                 dans la vue. La logique interne de l'ancien éditeur et du Beatgrid reste INTACTE
                 (gel respecté) : elle n'est simplement plus atteignable depuis Wave Studio.
                 Couche `fixed inset-0 z-50` dans `h-screen overflow-hidden`, dialogue modal annoncé ;
                 barre transport & horloge maître ; barre des 4 outils exclusifs (1 Flèche · 2 Ciseau ·
                 3 Cloner · 4 Muet) et de l'aimant (OFF · 1/4 · 1/2 · 1 MES · 4 MES) ; montage en
                 lecture (une bande par platine, une case par mesure) ; pied rappelant les gestes.
    ÉTAT VIDE    sans montage compilé, l'atelier S'OUVRE QUAND MÊME avec un état vide écrit — aucun
                 repli vers la console multipiste historique.
    ALLER-RETOUR `APPLIQUER` appelle `republierMontage()` : le store republie l'état du montage à la
                 position courante par le MÊME chemin que le tick d'arrangement (aucune divergence
                 possible, plus de `clipWindows.actives: 0` après retour), puis referme. `ÉCHAP` et
                 FERMER referment sans laisser de couche.
    CHOKE POINT  `_vueCentraleSure(v)` : les cinq affectations de `centerView` y passent et `'beatgrid'`
                 devient `'wave_studio'`. Les trois gardes mortes `centerView === 'beatgrid'` sont
                 supprimées, et le guide Mashup perd son onglet `beatgrid`.

**Non fait, et dit** : l'atelier ne porte pas encore les gestes d'édition (rognage, coupe, clonage,
fondus). Les 4 outils sélectionnent le mode ; les opérations viendront au lot suivant.

**Portes** : `npm run check` **0/0** · suite **1362/1362** (5 contrats `alc489Navigation`) · build ✔.


### 3.bh Étape 1 — horloge unique et persistance du relevé

Symptôme terrain : après `APPLIQUER → LECTURE → STOP-ZÉRO → { }`, le JSON montrait
`bpm.partition: null` et `clipWindows.actives: 0`, alors que `driftPct: { A: 0, B: 0 }` et le retour à
M01.1 étaient bons.

**Deux causes distinctes — une seule était un défaut**

    1. `clipWindows.actives: 0` ÉTAIT un défaut. `copierDiagnostic` construisait
       `const fenetres: DiagnosticClipWindow[] = []` — un tableau VIDE en dur. Le relevé annonçait donc
       zéro fenêtre quel que soit le montage en place.
    2. `bpm.partition: null` n'était PAS un défaut. `activeArrangementScore` est nul tant qu'aucune
       partition n'est compilée. Mais un `null` sans explication se lit comme une panne.

**Corrections**

    LOI PURE     `clipWindowsFromScore(score, laneSilencieuse)` dans `diagnostic.ts` : elle passe par
                 `sampleClipsFromArrangementScore` — la MÊME source que l'éditeur, donc une seule
                 vérité entre ce qui est monté et ce qui est dit. Elle distingue le mute du CLIP (geste
                 de montage) de la voie muette côté moteur (couche efficace, ALC-472).
    RELEVÉ       nouveau champ `partitionState: 'appliquée' | 'aucune'` : le JSON explique désormais
                 lui-même une partition nulle.

**Preuve opérationnelle** (loi pure exécutée hors navigateur, montage compilé à 122,4 BPM) :

    clipWindows.actives   4          (contre 0 avant)
    bpm.partition         122.4      · partitionState : appliquée
    driftPct              { A: 0, B: 0 }
    détail                nomme la voie muette (« voie_muette »)
    sans montage          actives 0  · partitionState : aucune

**Horloge unique** (vérifiée par contrat) : le CLIC prend sa mesure de
`arrangementBarSeconds(masterBpmNow)`, le compteur de `measureLabel(arrangementBarNow)`, le bandeau
affiche `masterBpmNow`, l'atelier lit les deux mêmes sources et n'a **aucune horloge propre** (ni
`Metronome`, ni `setInterval`, ni `requestAnimationFrame`). `heardBpm` = tempo du fichier × vitesse
jouée ; `driftPct` = entendu / déclaré.

**Non masqué** : un montage qui n'existe pas ne peut pas être inventé. `APPLIQUER` persiste un montage
**existant** (`republierMontage`, ALC-489) ; il ne fabrique pas de partition à partir de rien — cela
demande les gestes d'édition, lot suivant de l'atelier.

**Portes** : `npm run check` **0/0** · suite **1367/1367** · build ✔.


### 3.bi Étape 2 — moteur d'édition de l'atelier

**Constat de départ** : les 4 outils de l'atelier ne faisaient que basculer un mode, et `APPLIQUER` ne
pouvait que republier un montage existant. Pour que `partitionState: 'appliquée'` et
`clipWindows.actives > 0` soient atteignables, il fallait deux choses : des gestes produisant des clips,
et un `APPLIQUER` qui **compile** ces clips en partition.

**Lois pures** — `src/lib/utils/clipEdit.ts` (testables sans DOM, sans audio, sans navigateur) :

    trimClip        rognage borné ; la source avance avec la borne gauche, jamais sous minSegmentBars
    slipClip        le clip reste, la source glisse (bornée à la mesure 1)
    cutClipsAtBar   coupe 4-stems ; refuse de fabriquer des miettes ; filtrable par registre
    cloneClip       duplication à la suite du dernier clip de SA platine
    toggleClipMute  réversible par construction
    setClipFade     fondus bornés par la protection anti-clic (0 … 250 ms)
    clipAtBar       le clip sous une mesure, sur une platine
    montageBars     la portée du montage

Toutes rendent une **nouvelle** liste : aucune mutation en place, donc la pile ne peut pas être corrompue
par un état partagé.

**Pile annuler/rétablir** — `createEditHistory` : pure, sans horloge ni identifiant, profondeur bornée,
un geste sans effet ne crée pas de point de retour, tout nouveau geste invalide la pile de rétablissement.

**Atelier câblé** (`WaveStudioWorkshop.svelte`) : ciseau = coupe 4-stems sur la mesure cliquée, cloner =
duplication, muet = bascule réversible, flèche = sélection ; poignées de rognage ; `Ctrl+Z` /
`Ctrl+Maj+Z` / `Ctrl+Y` ; `Ctrl+D` ; fenêtre panoramique/zoom bornée à la portée ; un clip muet est
**hachuré**, pas effacé.

**APPLIQUER écrit la partition** : compile les clips (`compileClipsToArrangementScore`), sérialise et
appelle `importArrangementScoreText` — le chemin exact de l'ancien éditeur, **sans en appeler une seule
ligne**.

**Correction post-ALC-490** : vérifié — aucune référence erronée à `WaveStudioView.svelte` n'existe dans
`docs/`, `tests/` ni `src/`. Rien à corriger, et c'est dit plutôt que simulé.

**Canvas 2D HD multi-stems** — `WaveCanvas.svelte` : double couche (corps **RMS translucide** à 34 % +
**pics crête en traits de 1 px** à 92 %), `devicePixelRatio` borné à **3** par la loi `pixelRatio`,
alimenté par le **cache partagé** `loadStemWaves` — le composant ne lit jamais un fichier lui-même.
Repli explicite `.eflat` avec une infobulle qui dit pourquoi (fichier illisible, ou pas un WAV PCM
16 bits). Tracé **statique** : aucune animation, donc rien à couper sous `prefers-reduced-motion`.

**Loi de rendu** — `src/lib/utils/waveform.ts` :

    envelopeColumns   chaque colonne prend le MAXIMUM de ses bins : réduire une forme d'onde ne fait
                      jamais disparaître une crête ; le RMS est moyenné en ÉNERGIE, pas en amplitude
    columnHeight      borné au cadre
    pixelRatio        ≤ 3
    fenêtre vide, inversée ou enveloppe absente → des zéros : on n'invente jamais de signal

**Câblage pointeur** : `Alt + clic` sur une case = **SLIP** (la fenêtre de source du clip sélectionné
s'aligne sur cette mesure, le clip ne bouge pas, la loi borne à la mesure 1) ; deux **poignées de fondu**
(entrée / sortie) par pas de 10 ms, bornées par la protection anti-clic ; un clip **muet est hachuré**
en diagonale, jamais effacé. La pile reste câblée : `Ctrl+Z`, `Ctrl+Maj+Z`, `Ctrl+Y`, `Ctrl+D`.

**Ergonomie** : densité des cases revue (**26 × 18 px** au lieu de 22 × 14) pour une cible lisible,
bouton **TOUT** qui recadre la fenêtre sur la portée entière du montage, et la bande d'onde suit
**exactement** la fenêtre des cases (`from`/`to` dérivés de `debut`/`fenetre`/`portee`).

**Portes** : `npm run check` **0/0** · suite **1381/1381** · build ✔.


### 3.bj Étape 3 — réserves closes, intelligence explicable, pré-écoute

**Réserve 1 d'ALC-491 — rendu multi-stems.** Vérification faite : les chemins de stems **existaient
déjà**. `DeckState.stems: StemPaths | null` (vocals / drums / bass / other) est exposé par l'IPC
`separate_stems` et exporté. **Aucun champ redondant n'a été ajouté** — la réserve était un défaut de
**câblage**, pas de données. L'atelier affiche désormais **4 bandes par platine** (VOIX · BATT · BASSE ·
AUTRE), chacune alimentée par `DeckState.stems[registre]` via le cache partagé `loadStemWaves`, avec son
**propre** repli explicite `.eflat` : un stem absent n'efface pas les autres.

**Réserve 2 — décision sur le slip : `Alt + clic` est CONSERVÉ.**

    Justification  100 % testable ; aucun état de drag à maintenir ; aucune régression possible sur
                   `createEditHistory`. Vérifié par contrat : ni `setPointerCapture`, ni
                   `onpointermove`, ni écouteur global de mouvement.
    Sémantique     Alt + clic sur une case aligne la FENÊTRE DE SOURCE du clip sélectionné sur cette
                   mesure ; le clip ne bouge pas ; la loi borne à la mesure 1.

**Conseils explicables** — `src/lib/utils/mixAdvice.ts` : cinq familles, chacune portant **priorité**,
**POURQUOI** (la mesure chiffrée qui la déclenche) et **ACTION** chiffrée.

    conflit_vocal      les deux voix audibles → MUET ou −6 dB
    congestion_medium  indice ≥ 0,50 (HTDemucs) → ducking −3.5 dB @ 1800 Hz, ou LPF 6 kHz sur la voix
    ecart_tempo        rapport reconnu (3:2, 2:1…) → ALIGNER ou ÷2/×2 ; sans rapport simple → écart « fort »
    harmonie           écart en quintes ≥ 3 → partenaire à ±1 quinte, ou batterie/basse seules
    stems_absents      conséquence dite : gestes par registre et pré-écoute par stem indisponibles

Liste **vide** quand tout est cohérent : on n'invente pas un conseil pour remplir un panneau.

**Tiroir PRÉCISION** — fermé par défaut, ouvert par un bouton de la barre 2 : conseils ordonnés, état du
cache et des moteurs stems (statut `idle|separating|ready|error`, version de modèle, temps de traitement
du cache, ratios voix/médiums, vitesse réellement jouée) et la **latence audio DITE absente** (« non
exposée par le moteur — aucune valeur inventée ») au lieu d'un zéro de complaisance.

**Pré-écoute de raccord** — loi `prelistenWindow(borne, durée, 2, 2)` : **2 s avant / 2 s après** la
borne du clip sélectionné, bornée au morceau et jamais négative. L'atelier affiche la fenêtre en
secondes tabulaires. Le **déclenchement de la lecture** sur le moteur reste au lot suivant — c'est écrit
à l'écran.

**ALC-485, lot 2 amorcé** : la hauteur libre d'une platine vide porte désormais un **repère centré** qui
dit quoi faire, au lieu d'un vide abandonné. La troncature « stems absents » était réglée en ALC-486.

**Portes** : `npm run check` **0/0** · suite **1387/1387** · build ✔.


### 3.bk Le bouton ÉDITER ne réagissait plus — diagnostic mesuré

**Méthode** : diagnostic mené au **navigateur sur le build réellement servi** (`python3 -m http.server`,
Chromium, 1440×900) — `elementFromPoint`, `getBoundingClientRect`, `Input.dispatchMouseEvent`. Aucune des
trois causes n'était visible par lecture de code.

    mesuré avant   le bouton existait, n'était pas désactivé, un clic JS l'ouvrait — mais un clic POINTEUR
                   au centre tombait sur un AUTRE élément ;
                   en-tête : clientWidth 350 / scrollWidth 416 (66 px de débordement) ;
                   vue : height 900 dans une cellule de 407 (494 px de débordement) ;
                   pied MIXAGE : y 673–714 hors d'une cellule finissant à 421.

**Trois causes, trois correctifs**

    1. `relative` écrasait `fixed`  La classe `relative` ajoutée en ALC-492 à la racine de l'atelier
                                    règle la MÊME propriété CSS que `fixed` — et c'est l'ordre des
                                    RÈGLES qui tranche, pas l'ordre des classes. L'atelier redevenait
                                    une boîte de 680 px au lieu de 1440. `relative` retiré (inutile :
                                    `fixed` établit déjà le bloc conteneur du tiroir PRÉCISION),
                                    avec une mise en garde écrite dans le composant.
    2. en-tête débordant            La chaîne de pourcentages ne le bornait pas. Il passe désormais à
                                    la ligne (`flex-wrap`, `min-h-[46px]`, `min-w-0`,
                                    `overflow-hidden`), les deux touches d'action restant insécables.
    3. vue en `h-screen`            Dans une cellule dimensionnée par la console, `h-screen` (900 px)
                                    débordait de 494 px et rognait le pied MIXAGE. La vue est passée à
                                    `absolute inset-0` dans une cellule `relative min-h-0
                                    overflow-hidden` : elle remplit SA cellule. L'invariant d'écran de
                                    la charte reste porté par la coque de l'app.

**Vérifié après correctif** (mesures au navigateur) :

    atelier      position: fixed · z-50 · 1440×900 · plein écran · aucune barre de défilement
    clic pointeur sur ÉDITER → atelier monté ; ÉCHAP le referme sans couche résiduelle
    en-tête      clientWidth 350 = scrollWidth 350 → clic pointeur = le bouton
    vue          407 = cellule 407, débordement 0
    pied MIXAGE  y 819–859 dans un écran de 900 → ENTIÈREMENT VISIBLE

**Libellé de ratio** — sur `81,7 ↔ 139,1` la pastille annonçait « RATIO 3:2 » alors que sa propre
infobulle disait « aucun rapport jouable » : deux vérités contradictoires, et un ratio faux (1,70 n'est
pas 1,5). Hors tolérance, le libellé dit maintenant l'**absence** et la mesure réelle —
« AUCUN RAPPORT · 81,7 ↔ 139,1 · STRETCH ~12 % OU MESURES » ; la meilleure relation reste nommée dans
l'infobulle, comme hypothèse.

**Isolation conservée** : Wave Studio n'importe et ne monte ni `SampleEditorModal`, ni `BeatgridView`, ni
`ArrangementEditorModal`.

**Artefact non imputable** : en navigateur, cliquer **n'importe quel** bouton déclenche
`Cannot read properties of undefined (reading 'metadata')` — la pile pointe
`window.__TAURI_INTERNALS__.metadata` (shim Tauri). Vérifié en cliquant le bouton diagnostic, sans
rapport avec l'atelier, et l'action aboutit quand même. Impossible dans l'application Tauri réelle.

**Portes** : `npm run check` **0/0** · suite **1392/1392** · build ✔ (rejoué après extinction du serveur,
qui verrouille `build/`).


### 3.bl L'atelier à « 0 clips · 1 mesures » — AMORCER UN MONTAGE

**Le cul-de-sac** : `amorce()` ne lit que `mixerStore.activeArrangementScore`. Tant qu'aucune partition
n'a été appliquée, `clips.length` reste 0 — et sans clip, ni coupe, ni rognage, ni clonage, ni
APPLIQUER. Charger deux platines ne changeait rien : la vue de lecture les connaît, l'atelier non.

**La réponse** n'est pas de remplir l'atelier tout seul (un état vide est un état légitime, et une trame
inventée en silence serait pire que le vide) : c'est une **action explicite**, `AMORCER UN MONTAGE`,
portée par une loi pure.

    loi         amorceMontage(decks) dans clipEdit.ts
                · platine vide (durée 0 ou non finie) → AUCUN clip ; on n'invente pas de musique
                · platine chargée → un clip par registre (VOIX/BATT/BASSE/AUTRE) à la mesure 1
                · durée = durée × bpm / 60 / 4, arrondie au-dessus, bornée par EDIT_LIMITS
                · identifiants déterministes (`amorce-A-drums`) — un second amorçage ne duplique rien
                · BPM absent ou 0 → repli 120
    atelier     touche cuivrée `AMORCER UN MONTAGE` (testid `workshop-seed`) dans l'état vide, avec une
                ligne d'information qui dit combien de platines sont chargées, ou « aucune platine
                chargée — chargez une piste d'abord ». L'ouverture ne déclenche jamais d'amorçage.
    compteur    la trame entre dans la pile par `geste(trame, …)` : `0 clips · 1 mesures` quitte cet
                état dès la pose, et Ctrl+Z y revient — `createEditHistory` reste la seule autorité.

**Boucle APPLIQUER → { } vérifiée sur la trame amorcée** :

    amorceMontage → compileClipsToArrangementScore → serializeArrangementScore (la partition se
    sérialise et se relit) → clipWindowsFromScore : 8 fenêtres, 8 ACTIVES, 0 muette.

**Vérifié au navigateur** (build servi, Chromium, 1440×900) : la touche existe, non désactivée, l'indice
dit la vérité, et le clic sans platine chargée écrit « aucune platine chargée : l'atelier reste vide, et
rien n'est inventé » — sans erreur JS.

**Convention rappelée** : `montageBars` rend la borne de fin **exclusive** (la même que le relevé
« M1→M17 » pour un clip de 16 mesures) : 120 mesures de clip → portée 121.

**Portes** : `npm run check` **0/0** · suite **1398/1398** · build ✔.


### 3.bm En-tête Wave Studio : les actions ne cèdent plus la place

**Mesuré au navigateur** (build servi, Chromium) sur le cas signalé `81,7 ↔ 96,2` :

    libellé de ratio    plafonné à 190 px (`max-w-[190px] truncate`) → tronqué à toutes les largeurs,
                        18 px de large à 1024, 2 px à 900 : invisible
    bandeau             69 px de haut (deux lignes) : un quart de la colonne mangé
    tempo               « 82 BPM » au bandeau, « 81,7 » sur la platine — à une ligne d'écart
    pourcentages        trois nombres pour une même paire : 17,75 % d'écart réel, ~13 % de stretch
                        vers le rapport 4:3 (cible 108,9 BPM), −15,07 % de vitesse demandée

**Correctifs**

    ratio        `flex-1 min-w-[140px] truncate` — il absorbe le jeu avec un PLANCHER : il passe à la
                 ligne plutôt que de disparaître ; le ressort muet `flex-1 min-w-[6px]` est retiré ;
                 l'alerte d'attente est bornée à 140 px ; les deux groupes d'action restent `shrink-0`
                 et `flex-wrap` reste en dernier recours.
    PLATINE A/B  `min-w-0 truncate` + infobulle : la coupe est un ellipsis assumé, jamais un rognage sec.
    BPM          une décimale quand il y en a une (`81,7`, virgule française ; `120` reste rond) — même
                 horloge `masterBpmNow`, arrondie plus finement.
    %            le libellé ne porte QU'UN pourcentage (le stretch) ; l'infobulle nomme l'écart réel et
                 la cible. Trois grandeurs, trois noms, aucune confusion possible.

**Vérifié après correctif** : bandeau sur **une** ligne à 1366 (46 px au lieu de 69) ; touches visibles et
cliquables à 1366, 1024 et 900 ; le libellé ne tombe plus à 2 px (176 px à 1024, 190 px à 900).

**Boucle vérifiée sur le duo 81,7 / 96,2** : `amorceMontage` (8 clips) →
`compileClipsToArrangementScore({ masterBpm: 81.7 })` → 8 fenêtres actives ; le tempo maître porté est
81,7, pas 82.

**Portes** : `npm run check` **0/0** · suite **1404/1404** · build ✔.


### 3.bn Témoin « Luxe Horloger » et stems réellement rattachés

**Deux sujets qui se répondent** : la colonne de platine portait un **troisième** bouton de lecture
(DeckA/DeckB portent la lecture individuelle, le transport central la lecture du montage) ; et l'atelier
ignorait quels registres existent — `amorceMontage` posait quatre clips par platine même pour une platine
en « (vocal only) ».

    témoin      `<span role="status" aria-live="polite">` — aucun <button>, aucun tabindex,
                aucun cursor-pointer, aucun onclick. Cuve ébène, lunette laiton oxydé, filet
                spéculaire en ::before, cabochon `.vz-jewel-lamp` (primitive EXISTANTE) :
                data-tone 'a' émeraude sur A en lecture, 'b' bleu sur B, 'off' au repos.
                Trois libellés : EN LECTURE / ARRÊT / EN ATTENTE.
    style       `.vz-jewel` en dégradés STATIQUES — aucune image-clé, aucune animation ;
                `prefers-reduced-motion` coupe le reste ; le cabochon éteint garde sa matière.
    stems       `amorceMontage(decks)` accepte `registres?` par platine (clés de `DeckState.stems`
                dont le chemin n'est pas nul) : 4 registres → 4 clips ; « (vocal only) » → VOIX
                seule ; stems partiels → les présents ; `registres` absent → les quatre avec repli.
    repli       la bande NOMME les absents : « registres absents : BATT · BASSE · AUTRE — repli
                .eflat » (`workshop-wave-missing-{deck}`). Un repli muet se lisait comme une panne.

**Vérifié au navigateur** (build servi, Chromium, 1440×900) : témoin 98×22, `role=status`,
`aria-live=polite`, texte « EN ATTENTE », cabochon ton `off`, curseur `auto`, aucun bouton ;
`[data-testid^="wave-deck-play"]` = **0** élément. Capture prise et inspectée.

**Boucle après import partiel** : trame (A 4 registres + B vocal only) → `compileClipsToArrangementScore`
→ `clipWindowsFromScore` = **5 fenêtres actives**, aucune fenêtre inventée pour B.

**Portes** : `npm run check` **0/0** · suite **1412/1412** · build ✔.


### 3.bo La pile d'édition ne vivait pas dans l'état réactif

**Symptôme** : « TRAME A/B posée — 8 clip(s), 166 mesures » dans le bandeau, compteur figé à
« 0 clips · 1 mesures », écran d'accueil vide encore monté.

**Cause** : `createEditHistory` tient son état dans deux tableaux de **fermeture** (`past` / `future`).
Svelte 5 ne suit pas une fermeture. Enveloppée dans `$state`, la pile ne notifiait donc **rien** :
`clips = $derived(historique.present)` ne se recalculait jamais. Le bandeau, lui, lit `note` — un vrai
`$state` : il disait la vérité. Deux vérités contradictoires sur la même action.

**Correctif**

    pile        créée nue : `let historique = createEditHistory(amorce())`
    publication sommet dans `let clips = $state(historique.present)`, profondeur dans
                `profondeur = $state(historique.depth())` — un seul point d'écriture : `publier()`
    les 3 pas   `geste()`, `annuler()`, `rétablir()` publient ; `Ctrl+Z` ramène les clips ET le compteur
    ordre       dans `geste()`, `publier()` AVANT `note = message` : le bandeau ne décrit plus un état
                que la grille ne montre pas
    discriminant le compteur, la portée et `{#if clips.length}` lisent le MÊME état réactif

**Titre / Artiste sur deux lignes** (colonnes PLATINE A/B) : bloc `h-[46px] flex flex-col justify-center` —
titre ivoire `#ece0da` tronqué + infobulle ; artiste bronze `#9b8f80` tronqué + infobulle, rendu seulement
s'il existe ; hauteur **fixe** donc colonnes alignées au pixel même sans artiste.

**Mesuré au navigateur** : bloc A 46 px / bloc B 46 px, même `y` à 1366×768 (367) et à 1920×1080 (344) ;
pied MIXAGE bas 727 / 768 et 1039 / 1080 → visible dans les deux cas.

**Portes** : `npm run check` **0/0** · suite **1418/1418** · build ✔.


### 3.bp Platine A sans stems : l'absence est dite, l'extraction est une action

**Le cas** : une platine chargée **sans** stems séparés (`DeckState.stems === null`, `stemsStatus` resté
`idle`) dessinait quatre bandes `.eflat` et rien de plus. Le repli était explicite dans `WaveCanvas`,
mais son infobulle ne se voit pas sans survol : l'écran, lui, ne disait rien — et ça se lit comme une
panne.

    absence     bloc `workshop-stems-absent-{deck}` : « stems absents — la platine joue le fichier
                entier · repli .eflat », avec infobulle. Conditionné à `filePath` (platines chargées
                seulement) et à l'absence de stems.
    action      touche `workshop-stems-extract-{deck}` (VzKey sombre, icône content_cut) →
                `mixerStore.extractDeckStems(d)`. UN SEUL appel dans le fichier : celui du handler —
                aucun `onMount`, aucun `$effect`. Progression affichée quand `stemsStatus ===
                'separating'` (`workshop-stems-progress-{deck}`).
    pas de      les bandes lisent `DeckState.stems` via `cheminStem`, le Canvas passe par le cache
    re-séparation partagé ; l'atelier ne contient ni `extractStemsOnnx` ni `separateStems`.

**Cas mixtes vérifiés** : A sans stems + B à quatre stems → 8 clips (A garde ses 4 registres en repli,
B ses 4 réels) ; A en vocal only → un seul clip. Après APPLIQUER : `clipWindows.actives` = 8, la
Platine A reste présente au montage.

**Portes** : `npm run check` **0/0** · suite **1424/1424** · build ✔.


### 3.bq Atlier Wave Studio — blocages d'exploitation, ÉTAPE 1

Ticket en **3 étapes séquentielles** ; cette ligne couvre l'**étape 1** seulement (alertes utilisateur à
chaque étape terminée).

**Constate** : sans stems, les quatre bandes de registre montraient quatre lignes plates, presque
invisibles, face aux courbes de la Platine B — l'atelier paraissait vide ou en panne.

    bande de repli   `workshop-waves-full-{d}` — « FICHIER ENTIER (stems non extraits) », dessinée sur
                     les peaks du morceau (`DeckState.waveformPeaks`, déjà chargés), échantillonnés en
                     96 barres par MAXIMUM, bornés 4..100 %. Sans peaks : « peaks indisponibles —
                     aucun affichage inventé ». Affichée seulement si `filePath && !stems`.
    extraction       la touche porte son libellé court « EXTRAIRE STEMS » (icône content_cut + texte),
                     toujours UN SEUL appel (celui du handler) — aucun onMount, aucun $effect.

**Portes (étape 1)** : `npm run check` **0/0** · suite **1427/1427** · build ✔.


### 3.br Atlier Wave Studio — ÉTAPE 2 : la chronologie en phrases

**Constate** : une rangée de cases collées, sans repère ni respiration, se lit comme du bruit.

    loi          `phrasesDeMesures(debut, fenetre, portee, taille = 4)` — phrases alignées sur les
                 multiples de 4 (M1–M4, M5–M8…), première/dernière partielles si la fenêtre n'est pas
                 alignée, jamais au-delà de la portée, `[]` si fenêtre vide ou portée nulle.
    atelier      `workshop-timeline-{d}` : un repère `M1`, `M5`, `M9` par phrase (tabular-nums),
                 une phrase = un bloc `flex:{n} 1 0` avec plancher `n × 18 px`, `gap-1` entre phrases,
                 infobulles « M{n} · actif/muet — label | silence ». Cases muettes hachurées, clic et
                 Alt+clic inchangés.

**Portes (étape 2)** : `npm run check` **0/0** · suite **1430/1430** · build ✔.


### 3.bs Atlier Wave Studio — ÉTAPE 3 : le relevé du duo 107,3 ↔ 96,2

Contrats Node sur le duo signalé (A 107,3 sans stems, B 96,2 avec stems) :

    amorçage → APPLIQUER   amorceMontage → compileClipsToArrangementScore(masterBpm 107.3) →
                           clipWindowsFromScore → buildDiagnosticObject :
                           partitionState « appliquée », bpm.partition 107,3,
                           clipWindows.actives 8, muettes 0, detail 8 fenêtres.
    STOP-ZÉRO              counter.measure « M01.1 », bar 1, transport « stopped »,
                           driftPct { A: 0, B: 0 } ; decks.A.stemsRate null (stems absents — pas un
                           zéro de complaisance), decks.B.stemsRate 1 ; heardBpm 107,3 / 96,2.
    sans montage           partitionState « aucune », partition null, 0 fenêtre — le relevé ne ment pas.

**Portes (étape 3)** : `npm run check` **0/0** · suite **1434/1434** · build ✔.


### 3.bt Atelier Wave Studio — réconciliation des stems, lame magnétique, zoom centré

Trois lois pures dans `src/lib/utils/atelier.ts`, rejouables sous Node :

    etatStemsDe({filePath, stems, stemsStatus})
        'vide' | 'prets' | 'en_cours' | 'erreur' | 'absent'
        L'atelier ne montre le repli `.eflat` que sur `absent` ou `erreur` ; `en_cours` porte son
        message (`workshop-stems-pending-{d}`) ; l'échec se dit comme un échec. Plus de test nu
        `filePath && !stems` — un repli prématuré n'a plus de chemin.
    aimanterBarre(barre, aimant)
        1/4, 1/2, 1 MES, 4 MES ; `OFF` ne touche à rien ; jamais sous M1, jamais NaN.
        Touche `C` : coupe sous le curseur (mémorisé par `onmouseenter` des cases), aimantée,
        annoncée (« COUPE 4-stems en M… (lame …) ») ; sans survol, le message dit quoi faire.
    fenetreApresZoom(debut, fenetre, portee, barreSousCurseur, delta)
        La mesure sous le pointeur reste sous le pointeur ; bornée par la portée et par un plancher
        de 4 mesures visibles. `delta > 0` élargit, `delta < 0` resserre. Écoute `onwheel` sur le
        corps du montage, `Ctrl` exigé.

**Menu ASSISTANTS IA** : `workshop-assistants` dans l'en-tête, panneau `workshop-assistants-panel` en
`position: fixed` (z 60) **hors** de l'overflow-hidden de l'atelier, `role="menu"` + 4 `menuitem`
(AMORCER UN MONTAGE · EXTRAIRE LES STEMS A/B · CONSEILS PRÉCISION). Fermé par défaut ; ÉCHAP referme le
menu **avant** l'atelier. Mesuré au navigateur : fixed, z 60, 300×166, dans l'écran, 4 entrées.

**Boucle APPLIQUER → { }** : contrat rejoué sur le duo 107,3 ↔ 96,2 — partitionState « appliquée »,
clipWindows.actives 8, M01.1, driftPct { A: 0, B: 0 }.

**Portes** : `npm run check` **0/0** · suite **1441/1441** · build ✔.


### 3.bu AUDIT — faux « stems absents » / `stemsRate: null`

**Cause racine prouvée par lecture du code** — la recherche de cache était **à sens unique**.

    src-tauri/src/stems.rs
        stems_dir_for_sha()        →  <base>/AlcheMixII/stems-v7/<sha256>      (STANDARD)
        studio_stems_dir_for_sha() →  <base>/AlcheMixII/stems-studio/<sha256> (STUDIO)
        check_cached_stems         →  lit stems-v7       (4 WAV > 44 o)
        check_cached_stems_studio  →  lit stems-studio   (cached_stem_paths_versioned, STUDIO_MODEL_VERSION)
    src/lib/stores/mixer.svelte.ts — applyCachedStems()
        AVANT : STUDIO  → studio puis repli standard ✔
                STANDARD → stems-v7 SEUL, jamais stems-studio ✘   ← la ligne manquante

Conséquence en chaîne : `check_cached_stems` → None → `stemsStatus` reste `idle`, `stems` reste `null`
→ `ensureDeckPlayer` jamais appelé → `getPlayer('A')` null → `WaveStudio.svelte:105` passe
`stemsRate: undefined` → le relevé écrit `stemsRate: null`. **Les deux symptômes sont le même fait.**

**Autres remises à null examinées** : aucune autre coupable (`stems = null` seulement à l'état initial
l.539/598 et à l'éjection l.7569, ALC-183).

**Correctif minimal (frontend seul, aucune re-séparation)** : repli **symétrique** — chaque mode
interroge son cache, puis l'autre. `stems_meta_for_source` reste sur le dossier standard : **limite
connue et écrite** (des stems Studio sans cache standard n'ont pas de télémétrie), non corrigée ici
(zéro modification de `src-tauri/`).

**Portes** : `npm run check` 0/0 · suite **1447/1447** · build ✔ · `cargo check` OK ·
`cargo test --lib -- --test-threads=1` **208 passed, 0 failed**.


### 3.bv Repli symétrique du cache des stems — loi pure et test de comportement

Le correctif de l'audit ALC-501 est sorti dans une **loi pure**, pour être rejoué et non seulement relu.

    src/lib/utils/stemsCache.ts
        ordreSondesCache(mode)      STANDARD → ['standard', 'studio']
                                    STUDIO   → ['studio', 'standard']
        resoudreCacheStems(mode, sonder)   rend le premier cache qui répond + la liste des caches
                                    interrogés ; null si les deux sont vides
    applyCachedStems()
        consomme la loi via une sonde EN LECTURE SEULE (checkCachedStems / checkCachedStemsStudio),
        mode = `effectiveStemQualityMode` (le mode effectif). Aucune séparation atteignable :
        ni extractDeckStems, ni separateStems, ni extractStemsOnnx dans ce chemin.

**Limite connue (non corrigée, zéro modification de `src-tauri/`)** : `stems_meta_for_source` ne lit
que le dossier standard `stems-v7` — des stems Studio sans cache standard n'ont pas de télémétrie.

**Portes** : `npm run check` 0/0 · suite **1453/1453** · build ✔.


### 3.bw AUDIT — « stems absents » sur un dossier de test local

**Constat factuel, relevé sur le disque (hors application)** — la clé du cache est le sha256 des
**octets** du fichier (`sha256_hex_file`, src-tauri/src/stems.rs) :

    Tests/Limahl - Never Ending Story (US Club Mix) (VideoMix…).mp3
        sha256 d934d1cf263f93c1ff72aea4a22687f20041e0b426eebeb898e938ac8446eef6  (mtime 20/12 16:07)
        → ABSENT de stems-v7 ET de stems-studio
    Tests/Freddie Mercury x Limahl - Story Of My Own (DJ Giac Mashup).mp3
        sha256 c9272e544a162f7f6ed3b1132056e7ac91fa84e0c8fe6e4cd3d20716433bc5d8  (mtime 20/12 15:59)
        → ABSENT des deux caches
    Tests/Mashup 1/Living on My Own (No More Brothers mix)-NEyABL7Yevs.mp3
        sha256 b0030fe9332a587e34fc99b1c9b4a56d7ed37baa0e4d142754feb112d24ebdf4
        → PRÉSENT dans stems-v7 ET stems-studio (4 WAV + stems_meta.json)

**Cause racine** : ces deux fichiers ont été réécrits le 20 déc. **après** des extractions plus
anciennes (les caches à 96,2 et 107,1 BPM datent du 12 déc.). Leur sha256 actuel n'a aucun dossier de
cache → « stems absents » est la **VÉRITÉ**, pas un faux négatif. Ce n'est **pas** un défaut de
recherche de cache (ALC-501/502 corrigés). Toute modification d'un fichier — ré-encodage, retouche de
tags, re-téléchargement — change le sha256 et invalide le cache.

**Outil de diagnostic ajouté** : `scripts/stems-cache-probe.mjs` — lecture seule, aucune écriture ni
commande ; recalcule le sha256 des octets et dit, pour chaque cache, PRÉSENT (avec ses fichiers) ou
ABSENT.

**Portes** : `npm run check` 0/0 · suite **1457/1457** · build ✔.


### 3.bx Exploitation visuelle : waveforms calibrées par registre et phrases hiérarchisées

**Défaut 1 — normalisation plate.** Chaque colonne répétait le même bin quand l'écran a plus de colonnes
que la fenêtre n'a de bins (peigne / escalier sur la Platine A), et chaque registre était ramené au même
niveau (écrasement vertical sur la B).

    envelopeColumns      `largeur < 1` → interpolation linéaire au centre de la colonne ; la règle du
                         MAXIMUM reste intacte quand les bins sont plus nombreux (aucune crête perdue)
    CIBLES_REGISTRE      voix 0,86 · batterie 0,96 · basse 0,90 · autre 0,80
    calibrerColonnes     ramène le maximum visible vers la cible du registre, gain PLAFONNÉ à 6×,
                         silence réel laissé tel quel, aucune atténuation d'un registre déjà fort
    indiceTransitoire    (crête − RMS) / crête ; au-delà de 0,45 le pic est tracé à pleine opacité
                         (1) au lieu de 0,72 — l'attaque se lit sur le fond harmonique

**Défaut 2 — chapelet de cases identiques.** Une loi dit maintenant l'état d'une phrase :

    etatPhrase(clips, deck, bars) → 'actif' | 'muet' | 'vide' + `coupe`
    atelier   segment sobre de 3 px sous chaque phrase (`workshop-phrase-state-{d}-{start}`, `data-etat`),
              hachuré si muet, sombre si vide, encoche dorée `workshop-phrase-cut-{d}-{start}` quand une
              borne de clip tombe dans la phrase ; infobulle « M1–M4 · actif · coupe » (tabular-nums) ;
              la ligne d'outils nomme le SURVOL et la SÉLECTION

**Chantier futur noté (hors périmètre)** : interface dédiée à la **gestion des fichiers musicaux** —
croisement `library.db` ↔ caches `stems-v7` / `stems-studio` / archive utilisateur (hors `models/`).

**Portes** : `npm run check` 0/0 · suite **1462/1462** · build ✔.


### 3.by Priorité manuelle sur les automates de stems

**Défaut** : onze blocs d'automate de sections (`applySection`) écrivaient
`g.stemMutes[stem] = !section.bed.includes(stem)` en dur — un registre coupé **à la main** était donc
rouvert au changement de section.

    loi         `appliquerBedSection(actuel, bed, manuels)` (stemMix.ts)
                  · mute manuel (true) → VETO : le registre reste coupé, quelle que soit la section
                  · les autres suivent la section
                  · « rouvrir à la main » (false) n'est PAS un veto — la section reprend la main
    registre    `_mutesManuels` + `noterMuteManuel(id, stem, muted)` dans le store, alimenté par
                toggleStemMute et consoleState (setStemMute, setStemSolo, cycleStem, resetStems — ce
                dernier lève les vetos)
    automates   les onze blocs appellent la loi ; plus aucun `section.bed.includes(stem)` en dur

**Robustesse des tests** : balayage programmatique des ancres multi-lignes — **0** fichier sensible au
CRLF sans normalisation.

**Portes** : `npm run check` 0/0 · suite **1468/1468** · build ✔.


### 3.bz Gouvernance : routage autonome des agents et réglages LLM

Règle active : **`.clinerules/00-routage-agents-et-llm.md`** ; point d'entrée : **`AGENTS.md`** (créé —
il n'existait pas) ; renvois depuis `.clinerules/01`, `02` et `03`.

    matrice   FRONT LOW/MED → Maître Horloger (Éco) ; FRONT HIGH multi-fichiers → Maître Horloger,
              relecture Architecte (Frontier high) ; BACK LOW/MED → Forgeron Système (src-tauri/ en
              lecture seule sauf dérogation par ticket) ; BACK critique → Architecte ; TRANSVERSE →
              séquence Back → Front → Vérification ; /dag-ulw sur fichiers strictement disjoints only
    LLM       Éco par défaut (deepseek/deepseek-v4.1-flash ou glm-5.3, low/quick) ; escalade Frontier
              high après 2 échecs de test consécutifs OU dépassement de périmètre ; chef_llm.rs :
              json_object · temperature 0.2–0.3 · reasoning.effort low · max_tokens 6000 ·
              SYSTEM_PROMPT statique · clé jamais journalisée
    disque    models/ exclu de tout archivage/nettoyage ; caches stems-v7 / stems-studio sacrés
              (clé sha256 des octets) ; jamais de sonde mutate=true ; diagnostic par
              scripts/stems-cache-probe.mjs

**Portes** : JSON validés · `npm run check` 0/0 · suite **1474/1474** · build ✔.


### 3.ca Réglages LLM des règles d'exécution — six cas déterministes

Modèle, effort et parallélisme sont fixés par le périmètre, pas par l'humeur :

    cas 1  Gouvernance · docs · micro-correctif 1-2 fichiers (LOW)
           Éco — z-ai/glm-5.3 ou deepseek/deepseek-v4.1-flash — low/quick — MONO-AGENT
    cas 2  Front ciblé · tests · runes bornées (MED)
           deepseek/deepseek-v4.1-flash — medium — mono-agent
    cas 3  Front multi-fichiers · Atelier · Wave Studio · UI critique (HIGH)
           openai/gpt-6.2-sol (ou Frontier configuré) — high — mono-agent + relecture Architecte
           BeatgridView.svelte / SampleEditorModal.svelte JAMAIS sans mandat explicite
    cas 4  Back Rust src-tauri/src · IPC · DSP/stems (LOW/MED)
           deepseek/deepseek-v4.1-flash — low/medium — mono-agent, LECTURE SEULE par défaut
    cas 4bis Back critique chef_llm.rs · contrats IPC (HIGH)
           deepseek/deepseek-v4-pro-0813 ou Frontier — high
    cas 5  Transverse / DAG — /dag-ulw SEULEMENT si fichiers strictement disjoints, sinon retour
           automatique en mono-agent séquentiel (un même fichier = un seul écrivain)

**Escalade** : après 2 échecs de test consécutifs ou dépassement de périmètre → effort `high` ; si elle
ne suffit pas, **arrêt en rapport de blocage**. **Interdits permanents** : zéro Chromium headless,
réécriture de l'historique Git, clé API jamais journalisée.

**Configuration d'orchestration** (`%LOCALAPPDATA%/hermes/config.yaml`, `delegation.backends.model_map`) :
option `fast` = `deepseek/deepseek-v4.1-flash` (cas 1-2), option `deep` = `openai/gpt-6.2-sol` (cas 3 et
4bis). Les quatre identifiants ont été vérifiés présents au catalogue OpenRouter avant inscription.

**Portes** : JSON valides · `npm run check` 0/0 · suite **1481/1481** · build ✔.


### 3.cb Étape 4 de l'atelier — anti-clic sur la coupe, et la limite des fondus

**Ce qui manquait vraiment** (les volets waveforms/phrases étaient posés en ALC-500 et ALC-504) : la
coupe produisait deux fragments **nus**, recollés au sample près — un clic garanti par la discontinuité,
pas par le niveau.

    anti-clic   `cutClipsAtBar` pose `fadeOutMs` sur le fragment de gauche et `fadeInMs` sur celui de
                droite (défaut **60 ms** — `EDIT_LIMITS.defaultFadeMs` ; la première rédaction disait
                25 ms, chiffre inexistant dans la loi : corrigé par la relecture ALC-509), sans jamais
                RÉDUIRE un fondu existant et sans dépasser
                `EDIT_LIMITS.maxFadeMs` ; la somme des durées reste celle d'origine
    édition     trim (la source suit, le clip ne bouge pas) · slip (le clip ne bouge pas, la source
                glisse) · mute (place conservée) · clonage (copie après l'original) — chaque loi rend un
                NOUVEL objet, l'original reste intact

**LIMITE CONNUE, MESURÉE** : `compileClipsToArrangementScore` porte le tempo maître et les registres par
barre (un clip muet n'écrit **rien**), mais `serializeArrangementScore` **ne sérialise pas les fondus**
ni le gain par clip. Les fondus vivent donc dans le modèle d'édition (clips) et pas dans la partition
importée. La corriger demanderait un champ de schéma côté `src-tauri/` — **hors périmètre de cette
passe** (aucune modification Rust autorisée ici).

**Portes** : `npm run check` 0/0 · suite **1487/1487** · build ✔.


### 3.cc Relecture Architecte d'ALC-508 — anti-clic, lois d'édition, arbitrage

**Trois constats, chacun rejoué par un contrat.**

    1. ERREUR FACTUELLE CORRIGÉE — le défaut de fondu du projet est `EDIT_LIMITS.defaultFadeMs`
       = **60 ms** (plafond 250 ms), pas les « 25 ms » annoncés dans la première rédaction d'ALC-508.
       Le commentaire de `cutClipsAtBar` et la section 3.cb ont été corrigés.
    2. REFUS SILENCIEUX, MAIS DIT AILLEURS — une coupe à moins de `minSegmentBars` (0,25 mesure) d'un
       bord rend le tableau INCHANGÉ ; c'est l'atelier qui annonce « Coupe refusée ». Vérifié : coupe
       en 1,5 puis 1,25 → trois fragments ; coupe en 1,0625 → refusée.
    3. RISQUE RÉSIDUEL — un fondu n'est PAS borné par la durée du fragment : 250 ms sur un fragment de
       0,25 mesure tient à 120 BPM (500 ms) mais pas à 300 BPM (200 ms). La loi d'édition vit sans
       horloge : elle ne peut pas convertir des mesures en millisecondes. Limite documentée, non
       corrigée.

**ARBITRAGE `serializeArrangementScore` — Option A retenue.** Le moteur applique DÉJÀ ses propres rampes :
`SEQUENCE_SOFT_RAMP_MS` = 90 ms de plancher en lecture (`effectiveStemRampMs(0, true) === 90`), et une
demande plus longue est respectée. Les fondus/gains restent donc dans la couche d'édition TypeScript.
Étendre le schéma JSON côté `src-tauri/` (Option B) n'apporte rien tant que la rampe moteur couvre la
transition — et coûterait une rétrocompatibilité de partitions. **Option B reste ouverte** si un jour les
fondus doivent être audibles au-delà de la rampe moteur (fondu de 250 ms sur une coupe, par exemple).

**Boucle `AMORCER → APPLIQUER → LECTURE → STOP-ZÉRO`** : aucun état bloquant — `partitionState`
« appliquée », deux fenêtres actives, `M01.1`, `driftPct { A: 0, B: 0 }`.

**Suivi de la vigilance ALC-505** (veto après `Solo`) : à traiter **AVANT** `ALC-483` (Rack FX). Le veto
résiduel touche le mixage courant, le rack FX ne touche qu'un module — l'inverse laisserait un solo
relâché continuer de taire trois registres pendant tout le chantier FX.

**Portes** : `npm run check` 0/0 · suite **1493/1493** · build ✔.


### 3.cd Sortie de Solo : lever les vetos INDUITS, pas ceux du DJ

**Défaut (vigilance laissée ouverte par ALC-505)** : `setStemSolo` notait un veto manuel pour les
**quatre** registres, à l'armement comme au désarmement.

    armement      le registre SOLO recevait un veto inutile
    désarmement   TOUS les vetos étaient effacés — y compris un mute manuel posé AVANT le solo

    loi           `vetosSolo(stem, avant, arme)` (consoleDisplay.ts) — ne rend que la DIFFÉRENCE :
                    armer    → true pour les trois autres, seulement s'ils n'étaient pas déjà coupés
                    désarmer → false pour ces mêmes trois, jamais pour ceux d'avant le solo
                    le registre solo n'est JAMAIS touché
    store         `_avantSolo` figé à l'armement, libéré à la sortie ; `setStemSolo` n'applique que
                  la différence ; `resetStems` (« TOUT ») conserve la règle ALC-505 (il lève tout)

**Portes** : `npm run check` 0/0 · suite **1499/1499** · build ✔.


### 3.ce Rack FX — Étape 5 en trois lots d'agents

**Cadrage réécrit** : la chaîne DSP et l'interface existaient déjà ; les lots **auditent et comblent**,
ils ne réécrivent pas. Périmètres disjoints, donc parallélisme sans course d'écriture.

    LOT A  Forgeron Système   src/lib/audio/player.ts             (sous-agent, openai/gpt-6.2-sol)
    LOT B  Maître Horloger    src/lib/components/FxRackView.svelte (sous-agent, openai/gpt-6.2-sol)
    LOT C  Architecte         store, tests, docs                    (moi, APRÈS A et B)

**Ce que le Lot A a réellement corrigé** — les modes de filtre étaient passés BRUTS au `BiquadFilter`
(« LPF »/« BPF »/« HPF » ne sont pas des types Web Audio : seuls `lowpass`/`bandpass`/`highpass` le sont),
la coupure montait à 16 kHz sans marge sous Nyquist, le Dry/Wet était commun au rack entier, la lampe
n'avait aucune atténuation d'entrée, le feedback ne revenait pas au délai, TAIL HOLD ne conservait pas la
traînée au bypass, et la capture sortait en WebM avec une URL asynchrone alors que le store la lit à
l'arrêt. Désormais : 80 Hz–14 kHz bornés à `min(14000, sr × 0,45)`, un mélangeur par slot, −6 dB avant la
courbe, boucle de feedback filtrée, traînée maintenue, capture PCM stéréo → **.WAV disponible dès l'arrêt**.

**Défaut trouvé dans le Lot B par le Lot C** : le badge « INACTIF — CLIQUER POUR ACTIVER » était un
`<span>` dans un `<label>` — il **invitait au clic sans être cliquable** (un label ne transmet pas le clic
à un `<button>`). Remplacé par un vrai bouton `.vz-chip` avec `aria-pressed`, `data-testid` et accès
clavier.

**Limites écrites, pas maquillées** : le VU-mètre L/R du banc est **simulé** et la vue le dit ; la mesure
stéréo réelle reste à faire. Le bouton Pad Live renseigne l'index et le nom du pad — le chargement effectif
du pad est hors périmètre. Rien n'a été écouté ni mesuré dans un navigateur (zéro Chromium).

**Portes** : `npm run check` 0/0 · suite **1508/1508** · build ✔.


### 3.cf Étape 6 — synchro continue et contrôle live : DIRE la cause d'un mute

**Audit (mesuré, pas supposé).** Trois invariants tenaient déjà et sont désormais verrouillés par
contrat : aucun geste de mute ni de solo ne déplace la tête de lecture (`applyStemMutes`,
`setStemSolo`, `toggleStemMute`) ; en lecture le mute passe par la rampe `SEQUENCE_SOFT_RAMP_MS` (90 ms),
à l'arrêt par 15 ms ; le `playbackRate` n'est écrit que sur un changement explicite de pitch (≤ 3 sites)
et **jamais dans une boucle d'animation** — la phase ne peut donc pas être réécrite à chaque trame.
Les 11 sections d'arrangement passent `this._mutesManuels['A']` à `appliquerBedSection` : la priorité
manuelle d'ALC-505 tient.

**Écart résiduel corrigé — l'écran ne disait pas POURQUOI.** Un registre muet n'affichait que son
pourcentage. Impossible de distinguer un solo en cours d'un veto manuel, d'une phrase coupée ou d'une
section. Loi pure `raisonMuteStem` :

    hiérarchie   solo  >  manuel  >  phrase  >  automate
    codes        S·       M·        P·        A·
    texte        « refermé par le SOLO en cours », « veto manuel du DJ »,
                 « phrase vocale coupée », « refermé par un automate (section, preset ou arrangement) »

Le **solo prime sur le manuel** parce qu'ALC-510 marque les trois autres registres comme vetos manuels
pendant le solo : sans cette priorité, l'écran mentirait. `raisonMute` est en **lecture seule** — ni
seek, ni rampe, ni écriture de mute — donc appelable à chaque trame. `StemsMixerView` affiche le code
devant le pourcentage (`tabular-nums`, `whitespace-nowrap`, aucune hauteur ajoutée) et la cause en clair
dans l'infobulle ; les boutons M et S reçoivent enfin un `aria-label` et `aria-pressed`.

**Limites écrites** : aucune écoute réelle ni mesure navigateur (zéro Chromium) — la stabilité de phase
est prouvée par l'absence d'écriture dans les boucles, pas par l'oreille. Cas limite non couvert : un
mute explicite posé **pendant** un solo puis la sortie de solo — la loi d'ALC-510 prend l'état d'avant
le solo comme référence, donc ce mute-là est levé.

**Portes** : `npm run check` 0/0 · suite **1516/1516** · build ✔.


### 3.cg Gouvernance budgétaire et anti-HTTP 402

**Déclencheur mesuré, pas théorique.** L'Étape 7 a été interrompue par un `HTTP 402` sur
`openai/gpt-6.2-sol` : « you requested up to 38211 tokens, but can only afford 35284 ». Le relevé :

    GET /api/v1/key       limit 70 $ · limit_remaining 0,182759767 $ · reset mensuel 2026-01-01
    GET /api/v1/credits   total_credits 384 − total_usage 359,404 = 24,60 $ de crédit COMPTE

Le blocage venait du **plafond de la clé**, pas du solde du compte. Deux sous-agents premium avaient
été lancés en parallèle : la règle manquait, elle est écrite.

**Règles inscrites** (`.clinerules/00-routage-agents-et-llm.md` § 5, résumé dans `AGENTS.md`) :

    Éco OBLIGATOIRE      tests/ · docs/ · .clinerules/ · UI/CSS bornée
                         (deepseek/deepseek-v4.1-flash ou glm-5.3, low/quick, mono-agent)
    premium INTERDIT     sur ces mêmes périmètres, quelle que soit la formulation de la demande
    parallélisme         1 seul sous-agent premium ACTIF ; deux lots seulement si fichiers
                         strictement disjoints ET au moins un lot en profil Éco
    devis                (entrée estimée + max_tokens) × tarif sans cache, sur les seuls fichiers
                         du lot ; repli Éco si > 0,50 $ par lot ou > 50 % du crédit restant
    sortie bornée        max_tokens <= 8000 pour un test ou un correctif ciblé
    sur 402              arrêt immédiat, zéro relance en `deep`, repli mono-agent Éco,
                         rapport de blocage après deux essais
    vérification         le plafond de la CLÉ (`/api/v1/key`, `limit_remaining`), pas seulement
                         `total_credits − total_usage`

**Aucune contradiction** dans les skills locales (`.agents/skills/*` ne mentionne ni `gpt-6.2-sol` ni
un parallélisme de sous-agents). La ligne « Front étendu `HIGH` » du tableau de routage renvoie
désormais aux § 5.1 et § 5.6 avec la mention « 1 seul à la fois ».

**Conséquence sur l'Étape 7** : `ALC-512` reste **« En cours »** — le Lot B est livré (7 contrats
verts), le Lot A a été interrompu, et `ALC-485-5/6/7` restent à faire. Aucun mensonge de statut.

**Portes** : `npm run check` 0/0 · suite **1523/1523**.


### 3.ch Étape 7 — ergonomie de Wave Studio et boucle de compilation

**Trois lots, dont un repris.** Le Lot B (contrats de boucle) a été livré par un sous-agent premium avant
que la clé n'atteigne son plafond ; le Lot A a été **interrompu en cours d'écriture** et laissait une
erreur de compilation (`libraryIpc` utilisé sans import) — réparée avant reprise. Le Lot A a ensuite été
terminé en **mono-agent Éco**, conformément au § 5 d'ALC-513.

**ALC-485-5 — la hauteur libre est nommée.** Le centre affichait un paragraphe collé en haut d'un grand
vide ; il porte maintenant un repère **centré** (icône, texte borné à 34 caractères, `role="status"`),
comme la colonne de platine vide.

**ALC-485-6 — une largeur commune par rangée.** Transport et calage sont devenus des **grilles**
(`grid-cols-3` et `grid-cols-2`) et chaque touche reçoit `expand` : les touches d'une même rangée
partagent une largeur, au lieu de trois largeurs dictées par leur contenu.

**ALC-485-7 — l'en-tête se lit en deux groupes.** `IDENTITÉ` (icône, titre, verdict de tempo) à gauche,
`HORLOGE` à droite dans un cadran encastré (compteur • chrono et BPM, `tabular-nums`). Les cinq
informations sont toujours là, mais elles ne se confondent plus. « Le pied » a été interprété comme la
bande basse du centre : le composant n'a **pas** de `<footer>`.

**Contrats** : `tests/alc512Etape7.test.ts` (7 — boucle `AMORCER → APPLIQUER → LECTURE → STOP-ZÉRO`,
`driftPct { A: 0, B: 0 }`, vetos ALC-505/ALC-510, limite de sérialisation des fondus/gains d'ALC-508/509)
et `tests/alc512LotA.test.ts` (4 — deux groupes d'en-tête, grilles de touches, repère centré, invariants
de forme). Deux contrats historiques réalignés, pas contournés : `ALC-493` et `ALC-495` comptaient 2
groupes `shrink-0` dans l'en-tête, la touche SAUVEGARDER en fait 3.

**Limites ouvertes** : `ALC-483` (VU-mètre L/R **simulé**, Pad Live qui ne fait que renseigner l'index) ;
`ALC-511` (un mute explicite posé **pendant** un solo est levé à la sortie) ; `serializeArrangementScore`
ne sérialise **ni fondus ni gains par clip**. Aucune écoute réelle, aucune mesure navigateur (zéro Chromium).

**Portes** : `npm run check` 0/0 · suite **1527/1527** · build ✔.


### 3.ci Le plan reste visible en mono-agent

Un run **mono-agent** (0 sous-agent) n'alimente pas l'onglet `Plans` : aucune carte n'apparaît, et le
travail devient invisible alors qu'il avance. La règle § 6 de `.clinerules/00-routage-agents-et-llm.md`
répond par l'écriture, pas par la délégation :

    6.1  déclarer les étapes AVANT d'agir — `omh_todo` si disponible, sinon bloc court en tête de
         réponse, 3 à 7 étapes, une ligne chacune
    6.2  tenir l'état au fil de l'eau — [x] fait · [~] en cours · [ ] à faire, à chaque jalon
         (fichier écrit, porte franchie, étape terminée), jamais à la fin du ticket
    6.3  zéro délégation artificielle — lancer un sous-agent pour faire apparaître une carte est
         INTERDIT ; le § 5 (discipline budgétaire, anti-402) prime

**Incident de cette passe, consigné.** En réordonnant les sections du fichier de règles, j'ai supprimé
les sections 3 (disques, caches) et 4 (règles de travail) et dupliqué 5 et 6. Le fichier **n'est pas
suivi par git** : aucune restauration possible. Il a été reconstruit dans l'ordre 1→6, les sections 3 et
4 réécrites d'après la spécification d'ALC-506 et **validées par ses 6 contrats** — `models/` exclu,
`stems-v7` / `stems-studio`, `mutate=true`, `scripts/stems-cache-probe.mjs`, « Coche au fil de l'eau ».

**Portes** : `npm run check` 0/0 · suite **1527/1527** · build ✔.


### 3.cj Atelier lisible : hauteur, contraste, états

Trois constats faits sur une **capture réelle** de l'atelier, pas sur une intuition : les 8 pistes
faisaient ~20 px de haut (aucune attaque lisible), les rectangles sous `M1…M29` se ressemblaient tous, et
un vide noir inutilisé occupait le bas de la fenêtre pendant que les ondes manquaient de hauteur.

**Hauteur.** Les deux voies passent à `min-h-0 flex-1` et les quatre registres occupent une grille
`grid-rows-4` sur `flex-1 min-h-0` : les 8 waveforms se partagent tout le vide disponible, sans
ascenseur global. `WaveCanvas` gagne un mode **`fill`** : la hauteur vient de `el.clientHeight`
(mesurée), le bitmap haute densité suit (`hCourante × dpr`), et le `ResizeObserver` déjà présent
redessine à chaque changement de taille.

**Contraste.** Corps RMS 0,34 → **0,42**, crête ordinaire 0,72 → **0,85**, plus un **gain visuel
déclaré** (×1,30 sur le corps, ×1,15 sur les crêtes, borné à 1) appliqué **après** la calibration par
registre. Le gain est monotone : il étale ce qui existe, il n'invente aucun signal — mais une piste très
faible paraîtra plus forte qu'elle n'est, et c'est un choix de lisibilité assumé.

**États des cases.** `fondCase` compose le fond en couches : triangle doré au coin haut-gauche (fondu
d'entrée), au coin haut-droit (fondu de sortie), hachures sombres pour le muet (et plus d'aplat), aplat
du canal pour l'actif, bordure or de 2 px pour la sélection. L'ordre des couches garde les triangles
visibles sous les hachures. `resumePhrase` donne le repère d'une phrase — « rôle · M5–M8 · 4 mes. » —
parce qu'une case de ~18 px ne peut pas porter un libellé.

**Vue à vérifier par capture humaine** : l'ATELIER (Wave Studio → ÉDITER). Aucune vérification visuelle
n'a été faite ici : zéro Chromium. Les garanties sont **structurelles** et demandent une capture.

**Portes** : `npm run check` 0/0 · suite **1533/1533** · build ✔.


### 3.ck Timeline sobre : segments muets, inspection dans la barre

**Les libellés quittent les segments.** ALC-515 avait posé un repère « rôle · M5–M8 · 4 mes. » au niveau
de chaque phrase. À ~18 px de large, cela produisait un chapelet de textes répétés qui se lisait comme du
bruit. Les segments n'ont plus **aucun** texte ; le repère de mesure `Mx` reste, et l'inspection complète
— mesure, platine, rôle, état, durée, fondus — vit dans la **barre supérieure unique** de l'atelier
(`workshop-inspect`, `role="status"`, `aria-live="polite"`, `tabular-nums`, `whitespace-nowrap`,
`truncate`), là où rien ne peut la tronquer.

**Les états passent à la géométrie.**

    actif        segment pleine hauteur (100 %), couleur du canal
    muet         segment à 40 % de hauteur, atténué à 45 %, couleur du canal PLUS SOURDE
                 (jamais `transparent` : un clip qu'on ne voit plus se lit comme un trou)
    fondu        triangles dorés aux coins (entrée à gauche, sortie à droite)
    sélectionné  cadre doré net de 2 px, porté par `outline`

Plus une seule hachure dans l'atelier : superposées à l'aplat, elles étaient illisibles. La case reste
une cible de 26 px ; le segment est un élément interne.

**L'écart de tempo se tait hors lecture.** La barre globale affichait « A 96.2 ↔ B 91.3 · écart −4.90 BPM
· rattrapage +5.37 % » avec les deux platines à l'arrêt et aucun montage appliqué : un chiffre exact qui
décrit une situation qui n'existe pas, et qui se lit comme une alerte. Loi pure `ecartHorsLecture({transportA,
transportB, partition})` → libellé **« ÉCART — HORS LECTURE · aucun montage appliqué »**. Le chiffre
revient dès qu'une platine joue ou qu'une partition est chargée ; le verdict complet reste en infobulle.

**Vue à vérifier par capture humaine** : l'ATELIER (Wave Studio → ÉDITER) et la barre globale sous les
platines. Aucune vérification visuelle ici : zéro Chromium.

**Portes** : `npm run check` 0/0 · suite **1539/1539** · build ✔.


### 3.cl Rail continu : la fin du chapelet de rectangles

Malgré ALC-516, la rangée sous `PLATINE A` / `PLATINE B` restait une **file de cases bordées**, une par
mesure : l'œil lisait une grille, pas un montage. Trois changements structurels :

    rangée        gap-[2px] → gap-0                      plus d'interstice
    case          border-0 bg-transparent, 26 px         plus de bordure par mesure ; la cible reste
                                                         ≥ 24 px comme l'exige la charte
    segment       rail de 14 px, arrondi conditionnel    `arrondiSegment` : 2 px pour un clip d'une
                                                         mesure, `2px 0 0 2px` au début, `0 2px 2px 0`
                                                         à la fin, `0` au milieu — aucune coupure
                                                         entre deux mesures d'un même clip

Les **repères de mesure s'espacent de 8 en 8** (`M1`, `M9`, `M17`, `M25`…) via
`ph.bars.find((b) => (b - 1) % 8 === 0)`, avec un espace réservé quand la phrase n'en contient aucun. Le
filet d'état de phrase passe de 3 à 2 px pour ne plus doubler le rail. `workshop-inspect` reste la seule
inspection.

**Limite écrite** : les zones de clic restent **une par mesure** (26 px). Elles sont invisibles, mais leur
découpage subsiste dans le DOM — c'est ce qui permet le clic, le survol et l'`Alt`+clic par mesure.

**Vue à vérifier par capture humaine** : l'ATELIER (Wave Studio → ÉDITER). Zéro Chromium ici.

**Portes** : `npm run check` 0/0 · suite **1545/1545** · build ✔.


### 3.cm Règle neutre : le ruban coloré disparaît

ALC-517 avait supprimé les cases, mais laissé un **ruban teinté sur toutes les mesures** : la règle
entière était colorée, donc elle ne montrait plus rien en particulier. La règle redevient un **filet
laiton neutre** de 2 px (`#4f4539`), et seuls trois faits s'y matérialisent :

    bornes de coupe   trait doré de 2 px au début (bord gauche) et à la fin (bord droit) d'un clip ;
                      les deux pour un clip d'une seule mesure — loi `borneDe(d, bar)`
    état muet         40 % de la hauteur du rail, 45 % d'opacité — une atténuation, jamais un aplat
    clip sélectionné  cadre doré net, porté par l'`outline` de la case
    fondus            deux petits triangles dorés, aux coins

**L'actif n'a plus aucun aplat** : c'est le clip, et lui seul, qui décide de ce qu'on voit sur la règle.

**Inspection sans collision.** Le `title` natif des cases est **supprimé** : un tooltip flottant masquait
le centre entre A et B. La lecture détaillée reste dans `workshop-inspect`, en haut ; le nom accessible
`aria-label` reste sur chaque case, car un lecteur d'écran ne dépend pas d'un tooltip.

**Gestes préservés** : zones de clic/survol une par mesure à **26 px** (≥ 24 px de la charte), clic et
`Alt`+clic inchangés, testids de case intacts, repères espacés de 8 mesures conservés.

**Vue à vérifier par capture humaine** : l'ATELIER (Wave Studio → ÉDITER). Zéro Chromium ici.

**Portes** : `npm run check` 0/0 · suite **1551/1551** · build ✔.
