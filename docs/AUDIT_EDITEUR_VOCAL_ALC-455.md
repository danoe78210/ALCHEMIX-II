# Audit de l'éditeur vocal & montage — ALC-455

Périmètre : `src/lib/components/SampleEditorModal.svelte` (3 351 lignes après la passe), ses lois pures
(`src/lib/audio/stemMix.ts`, `src/lib/utils/*`) et les 18 fichiers de tests qui le visent.
État des portes au moment de l'audit : `npm run check` **0 erreur / 0 avertissement**,
`node --import ./tests/loader.mjs --test tests/` **1163 / 1163**.

## 1. Synthèse

Trois constats, tous vérifiés dans le code — pas déduits de la capture :

1. **Un système de repères existait déjà, mais à la maille de la MESURE et pour une autre fin.**
   Les « repères de section » (`sectionKind`, `placeSection`, `sample-section-place`,
   `sample-section-remove`, `SAMPLE_SECTION_KINDS`) nomment la partition : ils écrivent un libellé de
   section (`intro`, `couplet`, `refrain`, `break`, `climax`, `outro`) dans la partition, et n'ont
   aucun effet sur la position des clips. Rien ne permettait d'ancrer un **début** ou une **fin de
   vocal** sur une voie, ni de s'en servir pour déplacer une autre voie.
2. **Les commandes de calage existantes ne parlent pas le même langage que les clips.** Le montage
   raisonne en **mesures** (`targetStartBar`, `sourceStartBar`, `durationBars`) et dispose déjà d'une
   primitive de translation de voie (`shiftLane(clips, deck, stem, deltaBars, { snapBars, maxBar })`,
   ALC-442) et d'un déplacement de mesure (`sample-phase-minus/plus`) et temporel en millisecondes
   (`mixerStore.nudgeGrid(deck, ms)`, 4 pas + ANCRER). Ce qui manquait n'était pas un moteur, mais
   **un référentiel de calage** : une position nommée sur la Voix A vers laquelle amener la Voix B.
3. **Aucun des boutons « verbeux » de la capture n'est un doublon mort.** Les quatre commandes
   visées par la demande — `VOIX PRINCIPALE : VÉRIFIER` (`sample-check-voice`), `CONTREPOINT DE
   SILENCES` (`sample-negative-space`), `LE RACCORD` (`sample-raccord-lane`), `PREMIÈRE SYLLABE`
   (`sample-first-syllable`) — sont chacune branchées sur une **loi pure déterministe** et chacune
   est **épinglée par un test de contrat** (`tests/alc449`, `alc453`, `alc450`). Les retirer ne
   supprimerait pas une redondance : cela retirerait des capacités. Décision : ne rien retirer sans
   arbitrage explicite.

## 2. Analyse — inventaire des commandes visibles

| Commande (libellé écran) | Ancre de test | Ce qu'elle fait réellement | Verdict |
|---|---|---|---|
| ANNULER / RÉTABLIR | `sample-undo` / `sample-redo` | Pile `snapshot`/`undoLast` du montage, libellés nommés | **Garder** — socle, aucune redondance |
| OUTIL : FLÈCHE / CISEAU / PLAGE | `sample-tool-select` / `-cut` / `-range` | Radiogroupe d'outil de la frise (sélection, coupe, plage) | **Garder** — mutuellement exclusifs |
| Zoom | `sample-zoom-*` | Échelle horizontale (`SAMPLE_CLIP_ZOOMS`) | **Garder** |
| AUTO-DÉCOUPER LES VOCAUX | `sample-auto-cut-vocals` | Détection de phrases vocales → clips | **Garder** — geste fondateur |
| PRÉ-ÉCOUTER / APPLIQUER | `sample-listen` / `sample-apply` | Lance l'écoute depuis l'éditeur / écrit la partition au moteur | **Garder** |
| VOIX PRINCIPALE : VÉRIFIER | `sample-check-voice` (+ `sample-conflicts`) | Contrôle déterministe « une seule voix principale à la fois », cite les passages en conflit | **Garder** — vérification réelle, sortie chiffrée (ALC-449) |
| CONTREPOINT DE SILENCES | `sample-negative-space` | Loi pure `planNegativeSpace` : retire le socle de B (drums/bass/other) sur les 2 mesures qui précèdent chacune de ses entrées, borné à 8 mesures, jamais la voix, jamais l'autre platine (ALC-453/454) | **Garder** — déterministe et borné. *Doublon conceptuel* avec la voie moteur (`chef_llm.rs`, ALC-427) : deux implémentations de la même règle, côté éditeur et côté IA. À traiter par ALC-427/454, pas par retrait d'UI |
| LE RACCORD (voie survolée) | `sample-raccord-lane` | Fondus croisés égaux sur toutes les jointures de la voie survolée | **Fusionner** — même geste que `sample-raccord-range` (la plage) : deux boutons pour une décision. Proposition : **un seul contrôle à portée** (voie survolée **ou** plage sélectionnée), le libellé disant la portée |
| Repères de section : nature + REPÈRE AU CURSEUR + RETIRER | `sample-section-kind` / `sample-section-place` / `sample-section-remove` | Nomme la partition (`{ bar, kind }`) ; alimente les libellés | **Garder, libellé à clarifier** — le bouton s'appelle `RETIRER` et un second `RETIRER` (repère de calage) vient d'être ajouté : deux commandes homonymes dans la même barre. Proposition : `RETIRER LE NOM` / `RETIRER LE REPÈRE` |
| PREMIÈRE SYLLABE | `sample-first-syllable` | Décale le clip sélectionné pour que sa première syllabe chantée tombe sur la mesure (ALC-450) | **Garder** |
| Micro-réglages de grille −10 / −1 / +1 / +10 ms + ANCRER ICI | `sample-grid-minus-10` … `sample-grid-anchor` | `mixerStore.nudgeGrid(deck, ms)` : corrige le **décalage de grille** (l'écoute recule/avance), ANCRER prend la position courante | **Réduire — sous réserve** : la valeur est déterministe ; quatre pas (dont deux extrêmes) là où un champ + deux pas suffisent. **Non vérifié** : existe-t-il une vue dédiée (Beatgrid) portant déjà ces commandes ? Si oui, c'est un vrai doublon et l'éditeur vocal n'en garde aucun ; sinon on garde un seul pas de chaque côté |
| Console de voie : ◀ ▶ M S, gain, état MUET/SOLO | `sample-lane-left/right-*`, `-mute-`, `-solo-`, `-gain-` | Décalage de voie (`shiftLane`), muet/solo portant sur toute la voie, gain en dB | **Garder** |
| ÉGALISER LES NIVEAUX | `sample-equalize` | Cible = médiane des RMS mesurés | **Garder** — mesure réelle |
| Partager / exporter / JSON / PLAGE / FILTRER / ÉCRASER / INSÉRER / COLLER | — | Import-export et édition de plage | **Garder** |

## 3. Solution retenue — les repères de calage vocal (ALC-455)

### 3.1 Modèle de données

`src/lib/utils/sampleMarkers.ts` — loi pure, aucun état, aucun rune :

```
VocalMarker { id, deck: 'A'|'B', stem, bar, kind: 'start'|'end'|'cue', label? }
```

Écart assumé au modèle proposé dans la demande (`timeSeconds`) : **les repères vivent en mesures**.
Le montage entier raisonne en mesures ; un repère en secondes aurait exigé une conversion
secondes↔mesures à chaque geste, soit une **seconde formule de temps** à côté de celle des clips —
exactement la désynchronisation à éviter. Les secondes restent affichables (elles se dérivent de la
mesure par la loi existante) sans devenir une source de vérité.

### 3.2 Gestes

| Geste | Loi | Effet | Garde-fous |
|---|---|---|---|
| Poser un repère au curseur | `placeVocalMarker` | Écrit/remplace le repère du genre choisi sur `A:vocals` à la mesure du curseur | Remplace au même endroit au lieu d'empiler ; mesure bornée à ≥ 1 |
| Retirer le repère au curseur | `removeVocalMarker` | Enlève le repère de ce genre à cette mesure | Annonce le refus si rien n'est posé |
| **ALIGNER B SUR A-DÉBUT** | `alignLaneDeltaBars` | Décalage = `bar(repère DÉBUT) − bar(début de la Voix B)` | Refus si voie vide ou repère non fini ; « déjà alignée » annoncé quand le décalage est nul ; bornes de séquence respectées via `shiftLane` |
| **CADRER B DANS [A-DÉBUT, A-FIN]** | `fitLaneToWindow` | Aligne l'entrée sur le repère DÉBUT, puis compare la longueur de la Voix B à la fenêtre | `fits` / `overflowBars` annoncés ; sans repère FIN, la fenêtre reste ouverte et l'entrée se cale quand même |

Les deux gestes passent par `shiftLane` (aimant, bornes M1…M_total) et sont encadrés par `snapshot` :
ils se **défont par ANNULER** comme n'importe quel autre geste de montage.

### 3.3 Rendu

Trait de 1 px sur toute la hauteur de la voie qui porte le repère, doublé d'un drapeau lisible
(`DÉBUT` vert `#34d399`, `FIN` rouge `#ffb4ab`, `REPÈRE` or `#edbf7a`), posé en `z-index: 2` :
au-dessus des clips, **sous la lame** — un repère ne masque jamais une forme d'onde et ne retarde
jamais la coupe au ciseau.

## 4. Justification des choix

- **Loi pure plutôt que logique dans le composant** : les mêmes fonctions servent l'affichage et le
  geste, et sont testables sous `node --test` (6 cas ajoutés) — la divergence affichage/moteur, cause
  des défauts d'ergonomie déjà corrigés dans cette session, devient structurellement impossible.
- **Mesures plutôt que secondes** : une seule formule de temps dans tout le montage.
- **Réutilisation de `shiftLane` + `snapshot`** : le déplacement hérite de l'aimant, des bornes et de
  l'annulation sans une ligne de mécanique nouvelle.
- **Aucun retrait appliqué** : la demande elle-même conditionne le retrait à « non référencé par des
  tests critiques » ; les quatre commandes visées **sont** référencées. Retirer aurait exigé de
  réécrire des contrats sans savoir si l'utilisateur veut perdre la capacité.

## 5. Résultat

- Nouveaux fichiers : `src/lib/utils/sampleMarkers.ts`, `tests/alc455Markers.test.ts`,
  `docs/AUDIT_EDITEUR_VOCAL_ALC-455.md`.
- Modifiés : `src/lib/components/SampleEditorModal.svelte` (import, 6 gestes, groupe « Repères voix »,
  rendu des repères, CSS `.emarker`/`.emflag`).
- Gouvernance : ticket **ALC-455** créé (`En cours`, 5/7 sous-tâches), journal horodaté Europe/Paris,
  `docs/SPECIFICATIONS.md` (en-tête « de ALC-001 à ALC-455 » + ligne ALC-455). Aucun ticket
  « Terminé » ni aucun autre ticket touché (vérifié par comparaison objet à objet avant écriture).
- Portes : `npm run check` **0/0**, suite **1163/1163**.


## 7. Arbitrages appliqués (passe de finalisation)

| Arbitrage | Décision | Preuve |
|---|---|---|
| `sample-raccord-lane` + `sample-raccord-range` | **Fusionnés en un seul contrôle `sample-raccord`** — les deux appelaient la même loi `planCrossfade` avec un simple drapeau ; la portée se décide seule (plage sélectionnée, sinon voie survolée) et l'infobulle dit laquelle | `raccordInRange(false)` unique appelant ; `tests/alc449.test.ts` mis à jour vers `sample-raccord` + preuve que `planCrossfade` reste la loi |
| `sample-section-remove` libellé `◇ RETIRER` | **Renommé `◇ RETIRER LE NOM`** — l'homonymie avec `◇ RETIRER LE REPÈRE` (repères de calage) disparaît ; l'ancre de test est le `data-testid`, inchangé | `tests/alc450.test.ts` inchangé et vert |
| Micro-réglages de grille (−10 / −1 / +1 / +10 ms + ANCRER ICI) | **Retirés de l'inspecteur** : la vue Beatgrid porte déjà `DÉCALER ±15 ms` et `CALER` sur la même API (`nudgeGrid`/`anchorGrid`). La valeur reste **nommée** (lecture `gridOffsetMs`) avec un renvoi explicite vers le Beatgrid — aucune capacité perdue, aucun réglage en double | `tests/alc440.test.ts` mis à jour : l'éditeur ne duplique plus, et `BeatgridView.svelte` porte bien les trois commandes |
| ALC-428 vs CRLF | **Déjà fiabilisé** (helper `lf` normalisant la source lue) et **prouvé** : `mixer.svelte.ts` forcé en CRLF → alc428 **7/7 verts**, fichier remis en LF | épreuve réelle ci-dessus, pas une déduction |
| Validation visuelle | **Faite** en 1366×768 et 1920×1080 : repères DÉBUT (doré) et FIN (rouge) rendus sur la piste VOIX A, barre sur une ligne sans débordement, `LE RACCORD` unique, aucun ±ms dans l'inspecteur, et compte rendu du geste de cadrage affiché | captures `editeur_ok2_1366.png`, `editeur_1920.png` |

Limites **levées** (passe du 21 déc. 2026, sous-tâche ALC-455-8, app compilée pilotée par CDP) : le **avant/après**
du clip déplacé est chiffré — `sample-clip-seed-B-vocals` passe de M1 (`rectLeft` 268 px) à M4 (286 px) par
ALIGNER B SUR A-DÉBUT (« +3 mesure(s) »), et le **retour par ANNULER** est EXACT (268 px, « 8 mesures à partir
de M1 », égalité de `styleLeft` / `aria-label` / `rectLeft` vérifiée en JS) ; le **sélecteur de nature**
(`sample-marker-kind`) est exercé — le repère de M4 devient FIN (drapeau rouge `#ffb4ab`), puis REPÈRE (or
`#edbf7a`), puis DÉBUT (vert `#34d399`), le drapeau rendu suivant la nature choisie. Trois natures
simultanées : `A·DÉBUT M4 · A·FIN M8 · A·REPÈRE M12` (captures `renders/alc455/alc455-final-1920x1080.png`,
`alc455-final-1366x768.png`).

## 6. Points de vigilance

1. **Vérification à l'écran faite** (ALC-455-7 et ALC-455-8) : les repères et les deux gestes sont
   exercés dans l'application compilée, aux deux gabarits ; le rendu (trait 1 px + drapeau par nature)
   et l'annulation exacte sont **mesurés**, pas seulement lus.
2. **Les repères ne sont pas dans la pile d'annulation** : ce sont des repères de travail (ils ne
   modifient ni clips ni partition) ; seuls les **déplacements** sont annulables, comme demandé.
   Les rendre annulables demande d'élargir l'instantané, pas de changer les lois.
3. **Doublon conceptuel réel** : `CONTREPOINT DE SILENCES` existe en deux voies (éditeur TS, moteur
   `chef_llm.rs`). Deux implémentations d'une même règle finissent par diverger — à traiter dans
   ALC-427/454 (voie moteur), pas par un retrait d'UI.
4. **Micro-réglages de grille en millisecondes** : vérification non faite de l'existence d'une vue
   Beatgrid portant déjà ces commandes. À contrôler **avant** toute réduction.
5. **Écritures Python sur ce dépôt** : le mode texte de Windows convertit LF en CRLF et casse les
   tests qui cherchent des littéraux `\n` (constaté sur ALC-428). Écrire avec `newline='\n'`.
