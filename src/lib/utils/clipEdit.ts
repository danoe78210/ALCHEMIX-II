/**
 * ALC-491 — LOIS PURES D'ÉDITION DE CLIPS, ET PILE ANNULER/RÉTABLIR.
 *
 * Pourquoi un fichier à part : les gestes d'édition (rognage, slip, coupe, clonage, mute, fondus) sont
 * des RÈGLES, pas des événements de souris. Écrites ici, elles se testent sans DOM, sans audio et sans
 * navigateur — et l'atelier ne fait plus que les appeler. C'est la condition pour qu'un geste soit
 * reproductible : deux appels avec les mêmes entrées donnent le même clip.
 *
 * Toutes les fonctions sont PURES : elles rendent une NOUVELLE liste, jamais la même référence. C'est ce
 * qui rend la pile annuler/rétablir sûre — un état conservé ne peut pas être modifié sous elle.
 */

import { SAMPLE_CLIP_LIMITS, sampleClipEndBar, type SampleClip } from '$lib/audio/stemMix';

/** Bornes de sécurité, reprises des limites du projet (aucune constante inventée). */
export const EDIT_LIMITS = {
  minBars: SAMPLE_CLIP_LIMITS.minBars,
  maxBars: SAMPLE_CLIP_LIMITS.maxBars,
  maxBar: SAMPLE_CLIP_LIMITS.maxBar,
  /** Un fragment plus court que ce plancher n'est pas un clip : la coupe est refusée. */
  minSegmentBars: SAMPLE_CLIP_LIMITS.minSegmentBars,
  minFadeMs: SAMPLE_CLIP_LIMITS.minFadeMs,
  maxFadeMs: SAMPLE_CLIP_LIMITS.maxFadeMs,
  defaultFadeMs: SAMPLE_CLIP_LIMITS.defaultFadeMs,
} as const;

const borne = (v: number, lo: number, hi: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const arrondi = (v: number): number => Math.round(v * 1000) / 1000;

/** Copie d'un clip avec ses champs modifiés — jamais une mutation en place. */
function avec(clip: SampleClip, patch: Partial<SampleClip>): SampleClip {
  return { ...clip, ...patch };
}

/** Les quatre registres d'une platine — l'ordre de l'atelier. */
export const AMORCE_REGISTRES: readonly { key: 'vocals' | 'drums' | 'bass' | 'other'; label: string }[] = [
  { key: 'vocals', label: 'VOIX' },
  { key: 'drums', label: 'BATT' },
  { key: 'bass', label: 'BASSE' },
  { key: 'other', label: 'AUTRE' },
];

/** Ce qu'il faut savoir d'une platine pour amorcer un montage — rien de plus. */
export interface AmorceDeck {
  deck: 'A' | 'B';
  /** Durée du morceau en secondes (0 ou non finie = platine vide, donc ignorée). */
  durationSeconds: number;
  /** BPM de référence pour convertir la durée en mesures (0/NaN → repli). */
  bpm: number;
  /** Titre ou nom de fichier, pour l'étiquette du clip. */
  label: string;
  /**
   * ALC-496 — les registres RÉELLEMENT disponibles sur cette platine (clés de `DeckState.stems`
   * dont le chemin n'est pas nul). Absent = les quatre : c'est le cas « stems non séparés », où la
   * platine joue le fichier entier et où chaque bande porte son repli `.eflat`.
   * Présent mais vide = aucun registre : la platine ne produit alors aucun clip.
   */
  registres?: readonly ('vocals' | 'drums' | 'bass' | 'other')[];
}

/**
 * ALC-494 — AMORCE D'UN MONTAGE depuis les platines chargées.
 *
 * L'atelier s'ouvre à `0 clips · 1 mesures` quand aucun montage n'est encore appliqué : c'est un
 * état légitime, et cette loi ne le remplit JAMAIS toute seule. C'est l'utilisateur qui demande
 * (`AMORCER UN MONTAGE`) ; la loi dit alors ce que sera la trame :
 *
 *   · une platine vide (durée 0 ou non finie) ne produit AUCUN clip — on n'invente pas de musique ;
 *   · chaque platine chargée produit un clip par registre, empilés à la mesure 1 ;
 *   · la durée en mesures est `durée × bpm / 60 / 4` (4 temps par mesure), arrondie au-dessus,
 *     bornée par `EDIT_LIMITS` — jamais une valeur hors des limites du projet ;
 *   · les identifiants sont DÉTERMINISTES (`amorce-A-drums`), donc un second amorçage ne duplique rien.
 *
 * Retourne `[]` quand aucune platine n'est chargée : l'état vide reste vide, et l'appelant le dit.
 */
export function amorceMontage(decks: readonly AmorceDeck[]): SampleClip[] {
  const out: SampleClip[] = [];
  for (const d of decks) {
    if (!Number.isFinite(d.durationSeconds) || d.durationSeconds <= 0) continue;
    const bpm = Number.isFinite(d.bpm) && d.bpm > 0 ? d.bpm : 120;
    const mesures = Math.ceil((d.durationSeconds * bpm) / 60 / 4);
    const durationBars = borne(mesures, EDIT_LIMITS.minBars, EDIT_LIMITS.maxBars);
    const nom = (d.label || '').trim() || `Platine ${d.deck}`;
    // ALC-496 — on ne pose de clip que pour les registres qui EXISTENT : une platine en
    // « (vocal only) » monte VOIX seule au lieu de quatre clips dont trois sans chemin.
    const dispo = d.registres
      ? AMORCE_REGISTRES.filter((r) => d.registres!.includes(r.key))
      : AMORCE_REGISTRES;
    for (const r of dispo) {
      out.push({
        id: `amorce-${d.deck}-${r.key}`,
        deck: d.deck,
        stem: r.key,
        label: `${nom} — ${r.label}`,
        sourceStartBar: 1,
        durationBars,
        targetStartBar: 1,
        muted: false,
        gain: 0,
        fadeInMs: 0,
        fadeOutMs: 0,
      });
    }
  }
  return out;
}

/**
 * ALC-499 (étape 2) — LA CHRONOLOGIE EN PHRASES.
 *
 * Une rangée de cases collées, sans repère ni respiration, se lit comme du bruit : on ne sait ni où
 * l'on est, ni où commence une phrase musicale. Ici, la fenêtre visible est découpée en PHRASES de
 * `taille` mesures (4 par défaut), alignées sur les multiples de `taille` — M1–M4, M5–M8, M9–M12…
 * comme une portée. Une phrase peut être partielle en tête (fenêtre non alignée) ou en queue
 * (fenêtre plus courte qu'une phrase) : elle montre alors les seules mesures qui existent.
 *
 * Rend `[]` pour une fenêtre vide ou une portée nulle — l'appelant n'affiche alors rien, plutôt
 * qu'une rangée fantôme.
 */
export function phrasesDeMesures(
  debut: number,
  fenetre: number,
  portee: number,
  taille = 4,
): { start: number; bars: number[] }[] {
  const pas = Math.max(1, Math.floor(taille));
  const d = Math.max(1, Math.floor(debut));
  const fin = Math.min(d + Math.max(0, Math.floor(fenetre)) - 1, Math.floor(portee));
  if (!Number.isFinite(fin) || fin < d) return [];
  const out: { start: number; bars: number[] }[] = [];
  let bar = d;
  while (bar <= fin) {
    // Une phrase commence sur un multiple de `pas` : la première peut donc être partielle.
    const reste = (bar - 1) % pas;
    const jusqua = Math.min(fin, bar + (pas - reste) - 1);
    const bars: number[] = [];
    for (let x = bar; x <= jusqua; x++) bars.push(x);
    out.push({ start: bar, bars });
    bar = jusqua + 1;
  }
  return out;
}

/**
 * ROGNAGE — déplace une borne du clip dans la SÉQUENCE, sans toucher à la source.
 *
 * La durée suit le déplacement : rogner à gauche raccourcit et avance le point d'entrée dans la source
 * (`sourceStartBar`), rogner à droite raccourcit sans toucher à la source. Un clip ne peut pas
 * descendre sous `minSegmentBars` : le geste est borné, pas refusé en silence — l'appelant lit la durée
 * obtenue.
 */
export function trimClip(clip: SampleClip, edge: 'start' | 'end', atBar: number): SampleClip {
  const fin = sampleClipEndBar(clip);
  if (edge === 'start') {
    const max = arrondi(fin - EDIT_LIMITS.minSegmentBars);
    const debut = borne(arrondi(atBar), 1, Math.max(1, max));
    const delta = debut - clip.targetStartBar;
    return avec(clip, {
      targetStartBar: debut,
      durationBars: arrondi(clip.durationBars - delta),
      sourceStartBar: arrondi(Math.max(1, clip.sourceStartBar + delta)),
    });
  }
  const min = arrondi(clip.targetStartBar + EDIT_LIMITS.minSegmentBars);
  const finVoulue = borne(arrondi(atBar), min, EDIT_LIMITS.maxBar);
  return avec(clip, { durationBars: arrondi(finVoulue - clip.targetStartBar) });
}

/**
 * SLIP — glisse la FENÊTRE DE SOURCE sous un clip immobile (Alt + glisser).
 *
 * Le clip reste où il est ; c'est le contenu qui se décale. La source ne peut pas passer avant la
 * mesure 1 : le déplacement est borné par le bas, jamais par le haut (une source plus longue que le
 * clip reste légitime).
 */
export function slipClip(clip: SampleClip, deltaBars: number): SampleClip {
  const cible = arrondi(clip.sourceStartBar + deltaBars);
  return avec(clip, { sourceStartBar: Math.max(1, cible) });
}

/**
 * COUPE 4-STEMS — scinde en deux tout clip qui ENJAMBE la mesure demandée.
 *
 * Un clip dont la coupe ne laisserait pas deux fragments jouables (`minSegmentBars` de chaque côté)
 * n'est pas coupé : on ne fabrique pas de miettes. `stems` restreint la coupe à certains registres
 * (Maj + clic ciseau sur les 4 registres) ; vide = tous.
 */
export function cutClipsAtBar(clips: readonly SampleClip[], bar: number, stems: readonly string[] = []): SampleClip[] {
  const b = arrondi(bar);
  const cible = stems.length > 0 ? new Set(stems) : null;
  const out: SampleClip[] = [];
  for (const c of clips) {
    const fin = sampleClipEndBar(c);
    const concerne = cible === null || cible.has(c.stem);
    const coupePossible =
      concerne &&
      b > c.targetStartBar + EDIT_LIMITS.minSegmentBars - 1e-9 &&
      b < fin - EDIT_LIMITS.minSegmentBars + 1e-9;
    if (!coupePossible) {
      out.push(c);
      continue;
    }
    /**
     * ALC-508 — LA COUPE POSE SON ANTI-CLIC.
     *
     * Deux fragments nus, recollés au sample près, produisent un clic : c'est la discontinuité de la
     * forme d'onde, pas le niveau. Chaque côté reçoit donc le fondu par défaut du PROJET —
     * `EDIT_LIMITS.defaultFadeMs` = 60 ms (ALC-509 : le commentaire d'origine annonçait 25 ms, chiffre
     * qui n'existe nulle part dans la loi) — jamais moins que ce que l'utilisateur avait déjà posé,
     * jamais plus que `EDIT_LIMITS.maxFadeMs`.
     */
    const antiClic = (existant: number | undefined): number =>
      Math.min(EDIT_LIMITS.maxFadeMs, Math.max(existant ?? 0, EDIT_LIMITS.defaultFadeMs));
    const gauche = avec(c, {
      durationBars: arrondi(b - c.targetStartBar),
      fadeOutMs: antiClic(c.fadeOutMs),
    });
    const droite = avec(c, {
      id: `${c.id}~${b}`,
      targetStartBar: b,
      durationBars: arrondi(fin - b),
      sourceStartBar: arrondi(c.sourceStartBar + (b - c.targetStartBar)),
      fadeInMs: antiClic(c.fadeInMs),
    });
    out.push(gauche, droite);
  }
  return out;
}

/**
 * CLONAGE — duplique un clip à la suite du dernier clip de sa platine, ou à la mesure demandée.
 * Le clone garde la source et la durée : on répète un fragment, on ne le réinvente pas.
 */
export function cloneClip(clips: readonly SampleClip[], id: string, atBar?: number): SampleClip[] {
  const source = clips.find((c) => c.id === id);
  if (!source) return [...clips];
  const finDeck = clips
    .filter((c) => c.deck === source.deck)
    .reduce((m, c) => Math.max(m, sampleClipEndBar(c)), 1);
  const depart = borne(arrondi(atBar ?? finDeck), 1, EDIT_LIMITS.maxBar);
  const clone = avec(source, { id: `${source.id}~c${depart}`, targetStartBar: depart });
  return [...clips, clone];
}

/** MUET — bascule le mute d'un clip. Réversible par construction : deux appels rendent l'état initial. */
export function toggleClipMute(clips: readonly SampleClip[], id: string): SampleClip[] {
  return clips.map((c) => (c.id === id ? avec(c, { muted: !c.muted }) : c));
}

/**
 * FONDUS — pose un fondu d'entrée ou de sortie, borné par les limites du projet.
 * Le plancher `minFadeMs` est la protection anti-clic : un fondu plus court ne protège plus de la
 * coupure, donc la valeur est ramenée dans la plage au lieu d'être acceptée telle quelle.
 */
export function setClipFade(clip: SampleClip, edge: 'in' | 'out', ms: number): SampleClip {
  const v = borne(Math.round(ms), EDIT_LIMITS.minFadeMs, EDIT_LIMITS.maxFadeMs);
  return edge === 'in' ? avec(clip, { fadeInMs: v }) : avec(clip, { fadeOutMs: v });
}

/** Le clip qui contient cette mesure sur cette platine (null si aucun) — sert au clic et au survol. */
export function clipAtBar(clips: readonly SampleClip[], deck: 'A' | 'B', bar: number): SampleClip | null {
  return (
    clips.find((c) => c.deck === deck && bar >= c.targetStartBar - 1e-9 && bar < sampleClipEndBar(c) - 1e-9) ?? null
  );
}

/** Durée totale du montage, en mesures — la portée que la frise et la barre panoramique doivent couvrir. */
export function montageBars(clips: readonly SampleClip[]): number {
  return clips.reduce((m, c) => Math.max(m, sampleClipEndBar(c)), 1);
}

// ────────────────────────────────────────────────────────────────────────────────────────────────
// PILE ANNULER / RÉTABLIR — pure, sans horloge ni identifiant : deux appels identiques donnent le
// même état, donc elle se teste exactement comme une loi.
// ────────────────────────────────────────────────────────────────────────────────────────────────

export interface EditHistory<T> {
  /** L'état courant (jamais muté : chaque pas rend un nouvel objet). */
  readonly present: T;
  /** Vrai s'il reste un pas en arrière. */
  canUndo(): boolean;
  /** Vrai s'il reste un pas en avant. */
  canRedo(): boolean;
  /** Empile un nouvel état — invalide la pile de rétablissement, comme tout éditeur. */
  push(next: T): EditHistory<T>;
  undo(): EditHistory<T>;
  redo(): EditHistory<T>;
  /** Profondeur des deux piles (diagnostic et tests). */
  depth(): { past: number; future: number };
}

export function createEditHistory<T>(initial: T, maxDepth = 100): EditHistory<T> {
  const past: T[] = [];
  const future: T[] = [];

  const api: EditHistory<T> = {
    // L'état courant est TOUJOURS le sommet de `past` : un `undo` y range l'état abandonné dans
    // `future`, un `redo` le remonte. Lire `future` ici rendrait l'état annulé après un undo.
    get present() {
      return past[past.length - 1];
    },
    canUndo: () => past.length > 1,
    canRedo: () => future.length > 0,
    push(next: T) {
      if (next === api.present) return api; // un geste sans effet ne crée pas de point de retour
      past.push(next);
      if (past.length > maxDepth) past.shift();
      future.length = 0;
      return api;
    },
    undo() {
      if (past.length > 1) future.push(past.pop() as T);
      return api;
    },
    redo() {
      const next = future.pop();
      if (next !== undefined) past.push(next);
      return api;
    },
    depth: () => ({ past: past.length, future: future.length }),
  };
  past.push(initial);
  return api;
}
