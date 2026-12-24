# Danoe — analyse de Greensleeves × Street Spirit (Fade Out), 18 décembre 2026

Deux fichiers fournis, analysés par mesure et non par réputation. Toutes les valeurs ci-dessous
sortent de la forme d'onde (`ffmpeg` → mono 22 050 Hz ; numpy ; scripts de travail dans le cache de
session). La partition correspondante est
`docs/agents/danoe.partition-greensleeves-street-spirit.json`, acceptée par le moteur sans
correction.

## 1. Ce qui a été mesuré, et comment

| Mesure | Méthode | Fichier |
|---|---|---|
| Durée, niveau | décodage ffmpeg, RMS global et RMS des trames actives (> −50 dBFS) | les deux |
| Tonalité | chroma (STFT 8192, énergie par classe de hauteur), corrélation avec les profils Krumhansl-Kessler majeurs/mineurs, marge entre 1<sup>er</sup> et 2<sup>e</sup> | les deux |
| Profil d'énergie | RMS par bloc de 8 mesures, plus part d'énergie dans la bande de présence vocale (300–3 500 Hz) | les deux |
| Tempo | trois estimateurs successifs, parce que les deux premiers ont échoué : autocorrélation d'enveloppe, peigne de phases, tempogramme, puis **ACF dé-trendée + histogramme des intervalles inter-attaques** | les deux |

**Le tempo est le point faible, et il est dit.** Sur deux performances legato (cordes tenues, chant
lié), la clarté d'impulsion mesurée est de **5 %** : autant dire rien. Le tempogramme s'est collé à sa
borne basse (dérive d'enveloppe), la clarté de peigne n'a rien discriminé. Seuls les pics d'ACF
dé-trendée et les intervalles inter-attaques donnent une lecture :

| Fichier | Pics d'ACF (BPM) | IOI dominants | Lecture retenue |
|---|---|---|---|
| Greensleeves | 52,7 · 50,7 · **105,5** · 95,7 · 191,4 | 0,55 s (109) · 0,50 s (120) | famille **96–106** |
| Street Spirit (voix) | **67,1** · 92,3 · 87,6 · 77,1 | 0,45 s (133) · 0,40 s (150) — syllabes | famille **87–92** |

Rapport entre les deux meilleurs pics : 1,05 et 1,14 — **aucun pic franc**. Conséquence assumée :
**96,2 BPM est un tempo de travail**, choisi au milieu des deux familles (−4,3 % pour Greensleeves,
+4,6 % pour la voix), donc **dans la plage ±8 % de la règle 11**. Le beat-match fin devra être
confirmé à l'oreille dans l'application : aucun test ne remplace une écoute.

## 2. Tonalité — mesurée, avec sa contradiction

| Fichier | Clé retenue | Corrélation | Margin | Seconde classe | Camelot |
|---|---|---|---|---|---|
| Greensleeves | **A mineur** | 0,738 | 0,113 | E mineur (0,625) | 8A |
| Street Spirit (voix) | **E majeur** | 0,814 | 0,138 | B majeur (0,677) | 12B |

Chroma de Greensleeves : **E 1,00 · B 0,91 · A 0,90 · F 0,72 · C 0,59 · D 0,51 · G 0,50**.
Chroma de la voix : **B 1,00 · E 0,85**, tout le reste sous 0,35.

**La roue Camelot dit « non »** : 8A contre 12B, quatre crans d'écart. **Le spectre dit autre chose** :
les deux morceaux partagent la pédale **mi – si – la**, et surtout ils **évitent chacun la tierce de
l'autre** (C naturel absent de la voix : 0,07 ; sol dièse quasi absent de Greensleeves : 0,22). Un
frottement de tierces est donc improbable tant que le tissu mélodique du thème est atténué sous le
chant.

Nuance capitale du moteur : **la commande PITCH n'est pas une transposition** (c'est une cadence,
`preservesPitch = true`). Transposer la voix pour la rapprocher est donc **impossible** dans
AlcheMix II. La seule issue est musicale : pédale commune, ducking du thème pendant le chant, et
jamais deux tierces simultanées. C'est ce que fait la partition.

## 3. Niveau — mesuré, et utilisé

| Fichier | RMS global | RMS actif | Crête | Facteur de crête |
|---|---|---|---|---|
| Greensleeves | −18,9 dBFS | −20,2 dBFS | −0,5 dBFS | 18,3 dB |
| Street Spirit (voix) | −18,2 dBFS | −17,8 dBFS | −6,5 dBFS | 11,6 dB |

L'acapella est **2,4 dB au-dessus** du lit en niveau actif, avec une dynamique plus plate. D'où
`gainB: -2` : la voix rentre juste sous les cordes, et le ducking (`A.other`, −3,5 dB à 1 800 Hz,
Q 1,0) fait le reste pour l'intelligibilité.

## 4. Structure mesurée

| Fichier | Blocs de 8 mes (à 96,2 BPM) | Début du signal | Pic d'énergie |
|---|---|---|---|
| Greensleeves | 23 blocs | bloc 1 (entrée immédiate) | bloc 18, à 193 s |
| Street Spirit (voix) | 21 blocs | **bloc 2** (≈ 20 s de silence) | bloc 16, à 175 s |

La voix ne commence donc pas au premier temps : la partition la fait entrer à la mesure 9, ce qui
laisse exactement le temps au thème de s'installer — et respecte la règle 8 (entrée ≤ M17).

## 5. Idée de mashup

**« Le deuil en deux temps »** — deux laments à trois siècles d'écart (une complainte anglaise du
XVI<sup>e</sup>, une chanson de 1995), réunis par la même pédale de mi.

Arc de 11 repères, du M1 au M81, dernier bloc « fin ouverte » (8 mesures affichées → mesure 89, ≈ 3 min 42) :

| Mesures | Ce qui se passe | A (thème) | B (voix) |
|---|---|---|---|
| 1–8 | thème seul, la mélodie est présentée avant d'être habitée | `other` | — |
| 9–16 | entrée de la voix : elle énonce ce que le thème vient de chanter | `bass`+`other` | `vocals` |
| 17–32 | couplet puis montée, la voix prend la conduite | `bass`+`other` | `vocals` |
| 33–40 | respiration : la voix se tait, le thème respire | `bass`+`other` | — |
| 41–48 | reprise légère : la basse s'efface, la voix reste au premier plan | `other` | `vocals` |
| 49–56 | dialogue : les phrases se répondent par blocs de 8 | `bass`+`other` | `vocals` |
| 57–64 | break luth seul, adouci au passe-bas 2 400 Hz | `other` | — |
| 65–72 | retour de la voix | `bass`+`other` | `vocals` |
| 73–80 | climax : tout est là | `bass`+`other` | `vocals` |
| 81–88 | outro nue : le thème résout seul, passe-bas 2 200 Hz | `other` | — |

Trois sommets vocaux au plus (montée, dialogue, climax) : règle 15 tenue. Une respiration réelle
(mesures 33–40) et une outro nue (clause 10) : la voix ne s'arrête pas sur un fade, elle rend la main.

## 6. Ce que cette partition ne prouve pas

- Le tempo est un **compromis mesuré**, pas une certitude : les trois estimateurs ont échoué sur ces
  deux performances, aucun pic d'ACF n'est franc (ratio 1,05 et 1,14).
- Aucun rendu audio n'a été écouté : le fichier passe le validateur du moteur, il n'a pas été joué.
- La compatibilité harmonique est **argumentée par le chroma**, pas garantie : la roue Camelot
  désapprouve (8A vs 12B). Le design compense par le ducking, ce qui reste un pari musical à
  valider à l'oreille.
- L'analyse n'a pas identifié d'instruments : « cordes », « luth » sont des descriptions du genre de
  la pièce, pas des mesures.
