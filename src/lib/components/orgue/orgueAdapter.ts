// ALC-360 — COUCHE D'ADAPTATION de l'éditeur « Orgue de Barbarie » (mission de refonte de la timeline).
//
// RÔLE : une seule porte entre le ROULEAU JSON réel (format `MashupArrangementScore` : `masterBpm`,
// `deckA/deckB`, `timeline[]` de repères `{ bar, deckA[], deckB[], label }`) et le MODÈLE D'AFFICHAGE
// (pistes, événements, sections, géométrie en pixels). Le format JSON n'est jamais transformé ni
// réécrit : cette couche LIT et PROJETTE.
//
// RÈGLES TENUES ICI :
//  - aucune donnée inventée : un champ absent reste absent (`null`), jamais une valeur plausible ;
//  - aucune logique audio : la couche ne fait ni lecture, ni seek, ni calcul de tempo ;
//  - aucune géométrie dans les composants : `measureToPixels` / `spanToPixels` / `playheadPixels`
//    vivent ici, donc la règle, les 8 pistes, la tête de lecture et la mini-carte partagent
//    EXACTEMENT la même échelle (aucune dérive possible entre elles) ;
//  - aucune loi dupliquée : les calculs déjà écrits (bornes de chapitres, travées de registres,
//    échelle d'axe, fenêtre du ruban) sont COMPOSÉS depuis `rollDisplay.ts`, pas recopiés.

import { stemConfig } from '$lib/utils/stemIcons';
import {
  axisBarsForScore,
  scoreChapterBounds,
  scoreExtentBars,
  scoreExtentBarsWithTail,
  ROLL_LAST_CHAPTER_SPAN_BARS,
  scoreRegisterRows,
  type RegisterRow,
  type RegisterSegment,
  type RollCueLike,
  type RollRegisterLane,
} from '$lib/utils/rollDisplay';
import { REGISTER_LEGEND } from '$lib/utils/rollDisplay';


export type OrgueDeck = 'A' | 'B';

/**
 * Forme MINIMALE du rouleau JSON acceptée par la couche : `timeline` (la partition) et, tolérés mais
 * jamais relus ici, `masterBpm` / `title` (l'horloge vient du store). Aucune autre clé n'est lue.
 */
export type OrgueScoreLike = { timeline?: RollCueLike[]; masterBpm?: number; title?: string };

/** Ordre d'affichage du carton : Platine A (haut), platine B (bas). */
export const ORGUE_DECKS: OrgueDeck[] = ['A', 'B'];

/** Niveaux de zoom de la timeline : 4 mesures, 8, 16 et AJUSTEMENT GLOBAL (tout l'axe). */
export const ORGUE_ZOOM_LEVELS = [16, 8, 4, 'global'] as const;
export type OrgueZoomLevel = (typeof ORGUE_ZOOM_LEVELS)[number];

/** État d'un événement sur une piste — lu, jamais deviné. */
export type OrgueEventState = 'active' | 'silent' | 'breath';

export interface OrgueEvent {
  key: string;
  deck: OrgueDeck;
  stem: string;
  /** Nom COMPLET du registre (« Voix », « Batterie »…) — jamais un sigle. */
  label: string;
  startBar: number;
  endBar: number;
  /** Durée réelle en mesures (`endBar − startBar + 1`). */
  bars: number;
  state: OrgueEventState;
  /** Tour de parole lu sur les stems du repère (`Voix A` / `Voix B`), ou `null`. */
  turn: string | null;
  /** Filets de tête de lecture : libellé exact de la source audio (stem + platine). */
  source: string;
  /** `true` quand la fin du bloc est nominale (dernier repère de la partition, « fin ouverte »). */
  openEnd: boolean;
}

export interface OrgueLane {
  key: string;
  deck: OrgueDeck;
  stem: string;
  label: string;
  short: string;
  symbol: string;
  accent: string;
  /** `true` dès qu'un picot est posé sur la piste (descripteur lu par le carton). */
  active: boolean;
  events: OrgueEvent[];
}

export interface OrgueSection {
  key: string;
  title: string;
  startBar: number;
  endBar: number;
  bars: number;
  /** Provenance lue sur les stems du repère : 'A', 'B' ou 'A+B'. */
  decks: string;
  last: boolean;
}

export interface OrgueAxisReport {
  /** Échelle réellement affichée par la règle, les pistes, la tête et la mini-carte. */
  axis: number;
  /** Étendue de la partition JSON (`timeline`), en mesures. */
  scoreBars: number;
  /** Nombre de mesures atteignables par les platines (durée/tempo réels). */
  totalBars: number;
  /** Cohérence règle ↔ pistes ↔ mini-carte (elles lisent toutes `axis`). */
  coherent: boolean;
  /** Motifs lisibles quand l'axe ne peut PAS être celui de la partition (jamais masqués). */
  notes: string[];
}

const nonNeg = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/**
 * Mesure → pixels sur l'échelle de la timeline. `bar` est 1-indexée ; bornée à l'axe (aucune position
 * hors champ, donc aucune tête de lecture qui « disparaît » au bord droit).
 */
export function measureToPixels(bar: number, axis: number, widthPx: number): number {
  const a = Math.max(1, nonNeg(axis) || 1);
  const w = Math.max(0, Number.isFinite(widthPx) ? widthPx : 0);
  const b = Number.isFinite(bar) ? bar : 1;
  // La MESURE n'est pas bornée (la position fractionnaire d'une tête au-delà de l'axe reste exacte) :
  // c'est le RÉSULTAT qui est borné à la largeur, donc « une mesure après l'axe » = bord droit exact.
  return Math.max(0, Math.min(w, ((b - 1) / a) * w));
}

/** Travée (début + durée en mesures) → rectangle en pixels, jamais vide (1 px plancher pour un 1/2 mesure). */
export function spanToPixels(
  startBar: number,
  bars: number,
  axis: number,
  widthPx: number
): { left: number; width: number } {
  const a = Math.max(1, nonNeg(axis) || 1);
  const w = Math.max(0, Number.isFinite(widthPx) ? widthPx : 0);
  const left = measureToPixels(startBar, a, w);
  const right = measureToPixels(startBar + Math.max(1, nonNeg(bars) || 1), a, w);
  return { left, width: Math.max(1, right - left) };
}

/**
 * Position de la tête de lecture en pixels, à partir d'une position FRACTIONNAIRE en mesures
 * (1,5 = milieu de la mesure 1). Retourne `null` quand aucune position n'est disponible : la tête
 * n'est alors PAS affichée (une tête posée arbitrairement à M1 serait un mensonge).
 */
export function playheadPixels(barFloat: number | null, axis: number, widthPx: number): number | null {
  if (barFloat == null || !Number.isFinite(barFloat)) return null;
  return measureToPixels(barFloat, axis, widthPx);
}

/**
 * Échelle RÉELLEMENT affichée et constat de cohérence (exigence §C de la mission : « résoudre toute
 * incohérence entre le nombre total de mesures du JSON, la grille affichée et la mini-carte »).
 * La règle, les pistes, la tête et la mini-carte lisent toutes `axis` : le constat ne peut donc
 * signaler qu'un DÉSACCORD entre l'axe affiché et la partition elle-même (partition plus longue que
 * le morceau, ou plus courte que la fenêtre de sécurité), jamais une dérive interne.
 */
export function orgueAxisReport(input: {
  score: OrgueScoreLike | null;
  deckBarsA: number;
  deckBarsB: number;
  totalBars: number;
}): OrgueAxisReport {
  const tl = input.score?.timeline ?? [];
  // ALC-430 (lot 2) : l'étendue BRUTE se lit avec la MÊME loi que l'axe (queue du dernier repère
  // comprise) — sinon l'adaptateur signalait une fausse incohérence entre les deux lectures.
  const bounds = input.score
    ? scoreChapterBounds(tl, { totalBars: input.totalBars, lastSpanBars: ROLL_LAST_CHAPTER_SPAN_BARS })
    : [];
  // Étendue BRUTE : la loi d'affichage plafonne (elle doit produire un axe dessinable), donc c'est ici,
  // et seulement ici, qu'un repère au-delà des platines peut être DIT au lieu d'être silencieusement rogné.
  const rawEnd = bounds.reduce((m, b) => Math.max(m, b.endBar), 0);
  // ALC-430 (lot 2) : même loi d'étendue que le Rouleau (queue du dernier repère comprise) — l'axe du
  // bandeau et celui du carton ne peuvent pas diverger.
  const scoreBars = scoreExtentBarsWithTail(tl, input.totalBars);
  const axis = axisBarsForScore({
    lastChapterEnd: input.score ? scoreBars : 0,
    barsA: input.deckBarsA,
    barsB: input.deckBarsB,
    totalBars: input.totalBars,
    hasScore: !!input.score,
  });
  const notes: string[] = [];
  if (rawEnd > 0 && input.totalBars > 0 && rawEnd > input.totalBars) {
    notes.push(
      `partition de ${rawEnd} mesures au-delà des ${input.totalBars} mesures des platines — axe borné à ${axis}`
    );
  }
  if (rawEnd > 0 && rawEnd !== axis && rawEnd <= input.totalBars) {
    notes.push(`partition de ${rawEnd} mesures, axe affiché de ${axis} mesures`);
  }
  return { axis, scoreBars, totalBars: input.totalBars, coherent: notes.length === 0, notes };
}

/**
 * Les HUIT pistes du carton, dans l'ordre d'affichage, avec leurs événements — une seule lecture du
 * même calcul de travées (`scoreRegisterRows`) que la grille, la tête et la mini-carte.
 */
/**
 * Événement d'affichage d'une travée (registre × bloc) — UNE seule fabrique, lue par les huit pistes
 * du carton ET par l'inspection : la piste et son infobulle ne peuvent donc pas se contredire.
 */
export function orgueEventOf(
  row: Pick<RegisterRow, 'key' | 'deck' | 'stem' | 'full'>,
  seg: RegisterSegment,
  opts?: { openEnd?: boolean }
): OrgueEvent {
  const cfg = stemConfig(row.stem);
  return {
    key: seg.key,
    deck: seg.deck as OrgueDeck,
    stem: seg.stem,
    label: row.full,
    startBar: seg.bar,
    endBar: seg.bar + seg.bars - 1,
    bars: seg.bars,
    state: seg.active ? 'active' : seg.breath ? 'breath' : 'silent',
    turn: seg.turn ?? null,
    source: `stem ${cfg.label} · platine ${seg.deck}`,
    openEnd: !!opts?.openEnd,
  };
}

/** Événement d'une piste à une mesure donnée (`null` hors de toute travée) — lecture, jamais devinée. */
export function orgueEventAtBar(lanes: OrgueLane[], deck: OrgueDeck, stem: string, bar: number): OrgueEvent | null {
  const lane = lanes.find((l) => l.deck === deck && l.stem === stem);
  if (!lane) return null;
  return lane.events.find((e) => bar >= e.startBar && bar <= e.endBar) ?? null;
}

export function orgueLanes(score: OrgueScoreLike | null, totalBars: number): OrgueLane[] {
  if (!score) {
    return ORGUE_DECKS.flatMap((deck) =>
      REGISTER_LEGEND.map((l) => {
        const cfg = stemConfig(l.stem as RollRegisterLane);
        return {
          key: `${deck}-${l.stem}`,
          deck,
          stem: l.stem as string,
          label: l.full,
          short: l.short,
          symbol: l.icon,
          accent: cfg.accent,
          active: false,
          events: [] as OrgueEvent[],
        };
      })
    );
  }
  const bounds = scoreChapterBounds(score.timeline ?? [], { totalBars });
  const rows: RegisterRow[] = scoreRegisterRows(bounds);
  return rows.map((row) => {
    const cfg = stemConfig(row.stem);
    const events: OrgueEvent[] = row.segments.map((seg) =>
      orgueEventOf(row, seg, { openEnd: !!bounds.find((b) => b.bar === seg.bar)?.last })
    );
    return {
      key: row.key,
      deck: row.deck as OrgueDeck,
      stem: row.stem,
      label: row.full,
      short: row.short,
      symbol: row.icon,
      accent: cfg.accent,
      active: events.some((e) => e.state === 'active'),
      events,
    };
  });
}

/**
 * Bande de STRUCTURE musicale : une travée par repère de la partition (titre, mesures de début et de
 * fin, provenance lue sur les stems réellement écrits à ce repère). Aucun titre n'est fabriqué : un
 * repère sans libellé dans le JSON porte « repère sans nom ».
 */
export function orgueSections(score: OrgueScoreLike | null, totalBars: number): OrgueSection[] {
  if (!score) return [];
  const bounds = scoreChapterBounds(score.timeline ?? [], { totalBars });
  return bounds.map((b, i) => {
    const prov = [b.stemsA?.length ? 'A' : null, b.stemsB?.length ? 'B' : null].filter(Boolean).join('+');
    return {
      key: `sec-${b.bar}-${i}`,
      title: b.label || 'repère sans nom',
      startBar: b.bar,
      endBar: b.endBar,
      bars: b.bars,
      decks: prov || '—',
      last: b.last,
    };
  });
}

/** Fenêtre du niveau de zoom, en mesures — « global » = tout l'axe. */
export function orgueZoomWindowBars(level: OrgueZoomLevel, axis: number): number {
  const a = Math.max(1, nonNeg(axis) || 1);
  if (level === 'global') return a;
  return Math.max(1, Math.min(a, level));
}

/**
 * Cran de zoom lisible — ALC-389 : « 16 MES » se lisait comme une DURÉE, en collision avec la
 * respiration de 4 mesures du modèle de partition. Les crans sont désormais des NOMBRES sous un
 * intitulé « VUE » : `16`, `8`, `4`, `TOUT`.
 */
export function orgueZoomLabel(level: OrgueZoomLevel): string {
  return level === 'global' ? 'TOUT' : `${level}`;
}


/* ── ALC-361 : DÉFILEMENT DU ROULEAU DEVANT UNE BARRE DE LECTURE FIXE ────────────────────────────────
   Le rouleau (colonnes de notes du JSON) est un PAPIER de largeur `axis × pxParMesure` qui défile en
   `transform: translateX(...)` ; la barre de lecture est FIXE dans la fenêtre, à `readLinePx`. Toutes
   les valeurs ci-dessous sont en MESURES converties en pixels par la même `pxPerBar` : la position
   d'une note, sa durée, la barre de lecture et le défilement ne peuvent donc pas se décaler. */

/** Position de la barre de lecture dans la fenêtre, en fraction de la largeur d'axe (0,35 = 35 %). */
export const ORGUE_READ_LINE_RATIO = 0.35;

/** Mesures réellement visibles entre la colonne d'en-tête et le bord droit (borné par l'axe). */
export function orgueVisibleBars(zoom: number | 'global', axis: number): number {
  const a = Math.max(1, Number.isFinite(axis) && axis > 0 ? axis : 1);
  if (zoom === 'global') return a;
  const z = Number.isFinite(zoom) && (zoom as number) > 0 ? (zoom as number) : 16;
  return Math.max(1, Math.min(a, z));
}

/** Pixels par mesure : la seule unité de conversion du rouleau (aucun arrondi en cours de route). */
export function orguePxPerBar(axisW: number, visibleBars: number): number {
  const w = Number.isFinite(axisW) && axisW > 0 ? axisW : 0;
  const v = Number.isFinite(visibleBars) && visibleBars > 0 ? visibleBars : 1;
  return w / v;
}

/** Abscisse FIXE de la barre de lecture dans la fenêtre (px, depuis le bord gauche de l'axe). */
export function orgueReadLinePx(axisW: number): number {
  const w = Number.isFinite(axisW) && axisW > 0 ? axisW : 0;
  return w * ORGUE_READ_LINE_RATIO;
}

/** Largeur du papier : l'axe entier, à l'échelle de la fenêtre (px). */
export function orguePaperWidthPx(axis: number, pxPerBar: number): number {
  const a = Math.max(1, Number.isFinite(axis) && axis > 0 ? axis : 1);
  return a * (Number.isFinite(pxPerBar) && pxPerBar > 0 ? pxPerBar : 0);
}

/**
 * Mesure placée au BORD GAUCHE de la fenêtre : c'est l'unique état de défilement du rouleau.
 *
 * `follow = true` (défilement CONTINU, jamais par saut de page) : le bord gauche vaut
 * `playBar − (ratio × fenêtre)`, **borné à 1 en amont** (ALC-352). La « bande d'amenée » produisait
 * un défaut visible : au démarrage, M1 se retrouvait à 35 % de la fenêtre avec 35 % de noir stérile
 * à gauche. Désormais le PAPIER est collé au bord à l'origine, et c'est la tête qui voyage de M1
 * jusqu'à sa position de repos (`orgueReadLineAt`) ; au-delà, le défilement prend le relais. La
 * traîne après la fin du morceau reste possible (aucune borne aval) : le papier garde sa position
 * exacte au lieu de s'arrêter et de laisser la position dériver du trait.
 *
 * `follow = false` (geste manuel sur la mini-carte) : le bord gauche est celui qui a été posé, borné
 * pour que la fenêtre reste sur l'axe.
 */
/**
 * ALC-368 : AIMANTATION du rouleau (maquette : « Clic sur la règle : positionne la tête de lecture,
 * aimantée au temps »). Par défaut la position se cale sur la grille du zoom — au TEMPS (quart de
 * mesure) en zoom 4 et 8 mesures, à la MESURE en 16 mesures et en vue globale. `Maj` maintenue
 * (`free = true`) rend la position exacte, sans aimantation.
 *
 * Loi pure : elle ne lit aucun état global et ne décide que du couple (position, grille) — les tests
 * la vérifient sans DOM, et le Rouleau comme l'éditeur peuvent s'y fier.
 */
export function snapBar(bar: number, windowBars: number, free = false): number {
  const b = Number.isFinite(bar) ? Math.max(1, bar) : 1;
  if (free) return b;
  const step = Number.isFinite(windowBars) && windowBars > 0 && windowBars <= 8 ? 0.25 : 1;
  return Math.max(1, Math.round((b - 1) / step) * step + 1);
}

export function orgueViewStart(
  playBar: number,
  axis: number,
  visibleBars: number,
  opts: { follow?: boolean; manualStart?: number } = {}
): number {
  const a = Math.max(1, Number.isFinite(axis) && axis > 0 ? axis : 1);
  const v = Math.max(1, Math.min(a, Number.isFinite(visibleBars) && visibleBars > 0 ? visibleBars : 1));
  if (opts.follow === false) {
    const raw = Number.isFinite(opts.manualStart) ? (opts.manualStart as number) : 1;
    return Math.max(1, Math.min(Math.max(1, a - v + 1), raw));
  }
  // ALC-366 : plus de phase d'amorce immobile. Le bord gauche recule jusqu'à `1 − fenêtre × ratio` :
  // à M1 la mesure tombe EXACTEMENT sous la barre de lecture fixe, la bande à sa gauche est du ruban
  // vide, et le défilement démarre dès la première trame (le cylindre tourne, la tête ne voyage plus).
  return (Number.isFinite(playBar) ? playBar : 1) - v * ORGUE_READ_LINE_RATIO;
}

/**
 * ALC-352 — ORIGINE LISIBLE : abscisse (px, depuis le bord gauche de l'axe) de la barre de lecture
 * pour une position donnée, quand le rouleau DÉFILE.
 *
 * Tant que la mesure courante n'a pas atteint la position de repos de la tête (35 % de la fenêtre),
 * la tête VOYAGE depuis le bord gauche : à M1 elle est exactement sur le bord, et M1 est donc
 * lisible et aligné — plus de partition qui commence au centre. Passé ce seuil, la tête est FIXE et
 * c'est le papier qui défile. La fonction est continue : au seuil, les deux formules coïncident.
 */
export function orgueReadLineAt(playBar: number, pxPerBar: number, axisW: number): number {
  const per = Number.isFinite(pxPerBar) && pxPerBar > 0 ? pxPerBar : 0;
  const bar = Number.isFinite(playBar) ? playBar : 1;
  const lead = Math.max(0, (bar - 1) * per);
  return Math.min(orgueReadLinePx(axisW), lead);
}

/** Bord gauche borné, pour l'AFFICHAGE de la mini-carte (le papier, lui, garde sa position exacte). */
export function orgueOverviewViewStart(viewStart: number, axis: number, visibleBars: number): number {
  const a = Math.max(1, Number.isFinite(axis) && axis > 0 ? axis : 1);
  const v = Math.max(1, Math.min(a, Number.isFinite(visibleBars) && visibleBars > 0 ? visibleBars : 1));
  const s = Number.isFinite(viewStart) ? viewStart : 1;
  return Math.max(1, Math.min(Math.max(1, a - v + 1), s));
}

/**
 * Décalage du papier (px) pour placer `viewStart` au bord gauche de la fenêtre — inverse EXACT de
 * `orgueViewStart`, sans bornage : c'est ce qui fait tomber la position pile sur la barre de lecture,
 * y compris dans la bande d'amenée avant M1 (décalage positif) et dans la traîne après la fin.
 */
export function orguePaperTransform(viewStart: number, pxPerBar: number): number {
  const s = Number.isFinite(viewStart) ? viewStart : 1;
  return -(s - 1) * (Number.isFinite(pxPerBar) && pxPerBar > 0 ? pxPerBar : 0);
}

/**
 * Mesure sous une abscisse de la FENÊTRE (clic / clavier) : inverse exact du défilement.
 * `null` hors de l'axe.
 */
export function orgueBarAtViewportX(x: number, viewStart: number, pxPerBar: number, axis: number): number | null {
  const per = Number.isFinite(pxPerBar) && pxPerBar > 0 ? pxPerBar : 0;
  if (!per) return null;
  const a = Math.max(1, Number.isFinite(axis) && axis > 0 ? axis : 1);
  const bar = (Number.isFinite(viewStart) ? viewStart : 1) + (Number.isFinite(x) ? x : 0) / per;
  if (!Number.isFinite(bar)) return null;
  return Math.max(1, Math.min(a, bar));
}

/**
 * NOTES SOUS LA BARRE DE LECTURE — les travées qui viennent de franchir le trait et celles en cours de
 * lecture. Critère EXACT, lu sur les bornes du JSON : `startBar ≤ playBar < startBar + bars`, ET sur
 * l'état réel de la travée (`active`) : un creux du carton (registre muet sur ce bloc) ne s'illumine
 * jamais — c'est une absence de note, pas une note. Aucun allumage « au voisinage ».
 */
export function orgueLitEventKeys(lanes: OrgueLane[], playBar: number | null): Set<string> {
  const lit = new Set<string>();
  if (playBar == null || !Number.isFinite(playBar)) return lit;
  for (const lane of lanes) {
    for (const ev of lane.events) {
      if (ev.state !== 'active') continue;
      if (playBar >= ev.startBar && playBar < ev.startBar + ev.bars) lit.add(ev.key);
    }
  }
  return lit;
}

/**
 * Contrôle d'alignement (exactitude exigée : « sans décalage ») — pour une position donnée, la note qui
 * contient la mesure doit se retrouver sous la barre de lecture, au pixel près. Retourne l'écart en
 * pixels entre le bord gauche de la note et la barre de lecture (négatif = la note a déjà défilé).
 */
export function orgueLitAlignment(
  ev: OrgueEvent,
  playBar: number,
  axesW: number,
  visibleBars: number,
  axis: number
): { viewStart: number; left: number; right: number; readLine: number; ok: boolean } {
  const px = orguePxPerBar(axesW, visibleBars);
  const viewStart = orgueViewStart(playBar, axis, visibleBars, { follow: true });
  const shift = orguePaperTransform(viewStart, px);
  const left = (ev.startBar - 1) * px + shift;
  const right = (ev.startBar - 1 + ev.bars) * px + shift;
  const readLine = orgueReadLinePx(axesW);
  return { viewStart, left, right, readLine, ok: left <= readLine + 1e-9 && readLine <= right + 1e-9 };
}

/**
 * Inspection d'un événement (contenu de l'infobulle) — exactement les champs demandés par la mission :
 * nom du stem, Deck d'origine, source audio, mesure de début, mesure de fin, durée et état. Aucun champ
 * n'est rempli par défaut : une donnée absente est dite absente.
 */
export function orgueEventDetail(ev: OrgueEvent, opts?: { deckFile?: string | null }): { code: string; label: string; value: string }[] {
  const stateLabel = ev.state === 'active' ? 'joué' : ev.state === 'breath' ? 'respiration' : 'muet';
  const file = opts?.deckFile ? opts.deckFile.split(/[\\/]/).pop() ?? null : null;
  return [
    { code: 'stem', label: 'Registre', value: `${ev.label} (${ev.stem})` },
    { code: 'deck', label: 'Deck d’origine', value: `Platine ${ev.deck}` },
    { code: 'source', label: 'Source audio', value: file ? `${ev.source} — ${file}` : `${ev.source} — fichier non chargé` },
    { code: 'start', label: 'Début', value: `M${ev.startBar}` },
    { code: 'end', label: 'Fin', value: ev.openEnd ? `M${ev.endBar} (fin ouverte)` : `M${ev.endBar}` },
    { code: 'duration', label: 'Durée', value: `${ev.bars} mesure${ev.bars > 1 ? 's' : ''}` },
    { code: 'state', label: 'État', value: stateLabel },
    ...(ev.turn ? [{ code: 'turn', label: 'Tour de parole', value: ev.turn }] : []),
  ];
}

/** Une passe d'échantillons du ruban : instant (ms) et décalage mesuré (px). */
export interface RollFluiditySample {
  tMs: number;
  shiftPx: number;
}

export interface RollFluidityReport {
  frames: number;
  seconds: number;
  cv: number;
  maxJumpPx: number;
  stalls: number;
}

/**
 * ALC-366 : juge de FLUIDITÉ du ruban — loi PURE, donc testable sous `node --test` et appelable
 * depuis la boucle de rendu (télémétrie DEV). Un défilement régulier a un CV proche de 0 ; un
 * défilement livré par à-coups (une trame sur deux) le fait grimper au-dessus de 0,5.
 */
export function rollFluidityReport(samples: readonly RollFluiditySample[]): RollFluidityReport {
  const clean = samples.filter((s) => Number.isFinite(s.tMs) && Number.isFinite(s.shiftPx));
  if (clean.length < 3) return { frames: clean.length, seconds: 0, cv: 0, maxJumpPx: 0, stalls: 0 };
  const vel: number[] = [];
  let maxJumpPx = 0;
  let stalls = 0;
  for (let i = 1; i < clean.length; i++) {
    const dt = (clean[i].tMs - clean[i - 1].tMs) / 1000;
    const dx = clean[i].shiftPx - clean[i - 1].shiftPx;
    if (!(dt > 0)) continue;
    maxJumpPx = Math.max(maxJumpPx, Math.abs(dx));
    if (Math.abs(dx) < 0.05) stalls++;
    vel.push(dx / dt);
  }
  const seconds = (clean[clean.length - 1].tMs - clean[0].tMs) / 1000;
  if (!vel.length) return { frames: clean.length, seconds, cv: 0, maxJumpPx, stalls };
  const mean = vel.reduce((a, b) => a + b, 0) / vel.length;
  const variance = vel.reduce((a, b) => a + (b - mean) ** 2, 0) / vel.length;
  const cv = Math.abs(mean) > 1e-9 ? Math.sqrt(variance) / Math.abs(mean) : 0;
  return { frames: clean.length, seconds, cv, maxJumpPx, stalls };
}
