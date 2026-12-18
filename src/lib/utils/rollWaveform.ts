// ALC-371 — COURBES AUDIO RÉELLES dans les blocs du rouleau de partition.
//
// Le ruban montrait des rectangles colorés sans aucun rapport avec ce qu'on entend dedans : un bloc
// « VOIX B » de 8 mesures se dessinait exactement comme un bloc de 8 mesures de silence. On veut voir
// la forme d'onde RÉELLE du stem, alignée sur la fenêtre du morceau source que ce bloc couvre — les
// respirations vocales et les entrées d'instruments deviennent alors lisibles d'un coup d'œil.
//
// Tout est PUR ici (aucun nœud WebAudio, aucun état global) pour être vérifié sous `node --test`.

/** Points minimum / maximum dessinés dans un bloc, quelle que soit sa largeur. */
export const ROLL_WAVE_MIN_POINTS = 24;
export const ROLL_WAVE_MAX_POINTS = 120;

/** Nombre de points utile pour une largeur de bloc donnée (≈ 1 point tous les 3 px). */
export function waveformPointCount(widthPx: number): number {
  const w = Number.isFinite(widthPx) && widthPx > 0 ? widthPx : 0;
  return Math.max(ROLL_WAVE_MIN_POINTS, Math.min(ROLL_WAVE_MAX_POINTS, Math.round(w / 3) || ROLL_WAVE_MIN_POINTS));
}

/**
 * ALC-373 : PROJECTION d'un repère sur une platine « vocal only » / non séparée.
 * Le fichier EST la voix : un repère qui demande `vocals` reste sur `vocals`, JAMAIS sur `other`
 * (l'ancienne régression affichait et jouait le bloc sur B INSTRU). Un repère qui ne demande que des
 * stems instrumentaux n'a aucun sens sur un fichier qui n'en contient pas : il est réduit au silence,
 * ce qui laisse BATT / BASSE / INSTRU vides au lieu de les remplir par un proxy trompeur.
 * Loi PURE, partagée par l'affichage (rouleau) et le moteur (mutes) : aucune divergence possible.
 */
export function projectCueStemsForVocalOnly(stems: readonly string[] | null | undefined): string[] {
  const list = (stems ?? []).filter((s): s is string => typeof s === 'string');
  return list.includes('vocals') ? ['vocals'] : [];
}

/** ALC-374 : amplitude MAXIMALE d'une courbe, en fraction de la demi-hauteur du bloc (0,70). */
export const ROLL_WAVE_MAX_AMPLITUDE = 0.7;

/**
 * ALC-374 : 95ᵉ CENTILE d'une piste, VALEUR UNIQUE par piste/stem.
 *
 * Normaliser sur le maximum ABSOLU fait qu'un seul pic (une caisse claire, un clic) écrase toute la
 * dynamique et transforme le reste du morceau en bande plate. Le 95ᵉ centile ignore ces pics isolés :
 * la courbe redevient lisible, et une piste réellement dense ne sature plus au plafond du bloc.
 * Robuste aussi aux tableaux vides ou non finis (rend `1`, donc aucune division par zéro).
 */
export function lanePeakP95(envelope: ArrayLike<number> | null | undefined): number {
  const env = envelope;
  if (!env || !env.length) return 1;
  const len = env.length;
  const vals: number[] = [];
  for (let i = 0; i < len; i++) {
    const v = Number(env[i]);
    if (Number.isFinite(v) && v > 0) vals.push(v);
  }
  if (!vals.length) return 1;
  vals.sort((a, b) => a - b);
  const idx = Math.min(vals.length - 1, Math.max(0, Math.floor(vals.length * 0.95)));
  const p95 = vals[idx];
  return Number.isFinite(p95) && p95 > 0 ? p95 : Math.max(...vals) || 1;
}

/**
 * ALC-374 : mise à l'échelle d'une piste — `/p95`, bornée à 1, compression `sqrt`, puis plafond 0,70.
 * La compression rend audibles les passages discrets sans laisser les passages forts saturer le bloc ;
 * la borne 0,70 garantit qu'il reste toujours du dégradé visible au-dessus et au-dessous de la courbe.
 */
export function scaleLaneSamples(samples: readonly number[], p95: number): number[] {
  const ref = Number.isFinite(p95) && p95 > 0 ? p95 : 1;
  return samples.map((v) => {
    const x = Number.isFinite(v) ? Math.max(0, Math.min(1, v / ref)) : 0;
    return Math.min(ROLL_WAVE_MAX_AMPLITUDE, Math.sqrt(x) * ROLL_WAVE_MAX_AMPLITUDE);
  });
}

/**
 * ALC-374 : UN SEUL `<path>` par bloc — une barre verticale par colonne (`M x y1 V y2`), traits de
 * 1,5 px non mis à l'échelle (`vector-effect="non-scaling-stroke"`), rendering `crispEdges`.
 * Le DOM reste léger même en vue GLOBALE (un nœud par bloc, pas un par barre), et un test peut
 * compter exactement les barres du `d`.
 */
export function waveformBarsPath(amplitudes: readonly number[]): string {
  const n = amplitudes.length;
  if (!n) return '';
  const seg: string[] = [];
  for (let i = 0; i < n; i++) {
    // Amplitude TOTALE (0,70 max) → demi-hauteur 0,35 : la courbe n'occupe jamais tout le bloc.
    const amp = Math.max(0, Math.min(ROLL_WAVE_MAX_AMPLITUDE, Number.isFinite(amplitudes[i]) ? amplitudes[i] : 0));
    const half = (amp * 100) / 2;
    if (half < 0.35) continue; // colonne muette : aucun trait (le silence doit se VOIR comme un vide)
    const x = ((i + 0.5) / n) * 100;
    seg.push(`M${x.toFixed(2)} ${(50 - half).toFixed(2)}V${(50 + half).toFixed(2)}`);
  }
  return seg.join('');
}

/** Paramètres du mapping `bar → sourceSec` — UNE seule loi pour la courbe et pour la tête de lecture. */
export interface BarToSourceParams {
  /** Position (s de fichier) de la mesure 1 de la partition sur cette platine. */
  anchorSec: number;
  /** Tempo MAÎTRE de la partition (la grille est celle du score, pas celle de la platine). */
  masterBpm: number;
  /** Ratio de lecture RÉEL de la platine (`playbackRate` — pitch compris). */
  effectivePlaybackRate: number;
}

/** Durée d'une mesure de score en TEMPS RÉEL (secondes) — référence de la grille. */
export function secPerBarMaster(masterBpm: number): number {
  const bpm = Number.isFinite(masterBpm) && masterBpm > 0 ? masterBpm : 120;
  return (60 / bpm) * 4;
}

/**
 * ALC-373 : `bar → sourceSec` — LA formule unique.
 * `secPerBarMaster × effectivePlaybackRate` convertit le temps RÉEL de la mesure en temps de FICHIER :
 * à `playbackRate = 1,053`, une mesure de 2,49 s de musique avance de 2,63 s dans le fichier. Sans ce
 * ratio, la courbe dérive de plusieurs secondes dès que la platine est pitchée.
 */
export function barToSourceSeconds(bar: number, params: BarToSourceParams): number {
  const anchor = Number.isFinite(params.anchorSec) ? Math.max(0, params.anchorSec) : 0;
  const rate = Number.isFinite(params.effectivePlaybackRate) && params.effectivePlaybackRate > 0 ? params.effectivePlaybackRate : 1;
  const b = Number.isFinite(bar) ? Math.max(1, bar) : 1;
  return Math.max(0, anchor + (b - 1) * secPerBarMaster(params.masterBpm) * rate);
}

/**
 * ALC-373 : `sourceSec → index dans peaks[]`. Les tableaux couvrent `[0, durée NATIVE]` — jamais
 * divisée ni multipliée par le `playbackRate`. Hors plage : `-1` (l'appelant écrit un silence plat).
 */
export function sourceSecToBinIndex(sourceSec: number, nativeDurationSeconds: number, peakCount: number): number {
  const dur = Number.isFinite(nativeDurationSeconds) && nativeDurationSeconds > 0 ? nativeDurationSeconds : 0;
  const len = Number.isFinite(peakCount) && peakCount > 0 ? Math.floor(peakCount) : 0;
  if (!dur || !len || !Number.isFinite(sourceSec) || sourceSec < 0 || sourceSec >= dur) return -1;
  return Math.min(len - 1, Math.max(0, Math.floor((sourceSec / dur) * len)));
}

export interface BlockWaveformInput extends BarToSourceParams {
  startBar: number;
  /** Fin EXCLUSIVE du bloc, en mesures. */
  endBar: number;
  sampleCount: number;
  envelope: ArrayLike<number> | null | undefined;
  nativeDurationSeconds: number;
}

/**
 * ALC-373 : une colonne du bloc = `startBar + (x/n)·(endBar−startBar)`, convertie en `sourceSec` par
 * `barToSourceSeconds`, puis en index de pic. C'est la définition du ticket, appliquée telle quelle :
 * aucune autre arithmétique ne subsiste entre la tête dorée et les pics dessinés.
 */
export function sampleBlockWaveform(input: BlockWaveformInput): number[] {
  const n = Math.max(2, Math.round(input.sampleCount));
  const len = input.envelope ? input.envelope.length : 0;
  const startBar = Number.isFinite(input.startBar) ? Math.max(1, input.startBar) : 1;
  const endBar = Number.isFinite(input.endBar) ? Math.max(startBar, input.endBar) : startBar;
  if (!input.envelope || len === 0) return [];
  const out: number[] = [];
  for (let x = 0; x < n; x++) {
    const barAtX = startBar + (x / n) * (endBar - startBar);
    const secAtX = barToSourceSeconds(barAtX, input);
    const idx = sourceSecToBinIndex(secAtX, input.nativeDurationSeconds, len);
    if (idx < 0) { out.push(0); continue; }
    const v = Number(input.envelope[idx]);
    out.push(Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
  }
  return out;
}

export interface BlockWindowInput {
  /** Mesure de début du bloc, 1-indexée, sur l'axe de la partition. */
  bar: number;
  /** Durée du bloc, en mesures. */
  bars: number;
  /** Position dans le morceau source de la mesure 1 de la partition (ancre M1 de la platine). */
  anchorSec: number;
  /** Durée d'une mesure du morceau source au BPM EFFECTIF (le pitch est donc déjà dedans). */
  barSec: number;
}

/**
 * Fenêtre EXACTE du morceau source couverte par un bloc `[bar, bar + bars)`, en secondes de fichier.
 * `M1 → anchorSec`, chaque mesure ajoute `barSec` : le tempo et le pitch appliqués sont déjà contenus
 * dans `barSec`, il n'y a donc aucun ratio à réappliquer ici (et donc aucun risque de compter deux fois).
 */
export function blockSourceWindow(input: BlockWindowInput): { startSec: number; endSec: number } {
  const bar = Number.isFinite(input.bar) ? Math.max(1, input.bar) : 1;
  const bars = Number.isFinite(input.bars) ? Math.max(0, input.bars) : 0;
  const barSec = Number.isFinite(input.barSec) && input.barSec > 0 ? input.barSec : 2;
  const anchor = Number.isFinite(input.anchorSec) ? Math.max(0, input.anchorSec) : 0;
  const startSec = Math.max(0, anchor + (bar - 1) * barSec);
  return { startSec, endSec: startSec + bars * barSec };
}

/**
 * ALC-372 : NORMALISATION GLOBALE d'une enveloppe — une seule fois par stem, sur le maximum de la
 * piste ENTIÈRE. Normaliser par bloc (rapporter chaque fenêtre à son propre maximum) fabriquait une
 * marche d'escalier à chaque frontière : un bloc calme paraissait aussi fort qu'un bloc saturé.
 * Une enveloppe déjà normalisée (bins 0..1 des stems séparés) est rendue telle quelle.
 */
export function normalizeEnvelopeGlobal(envelope: ArrayLike<number> | null | undefined): ArrayLike<number> | null {
  const len = envelope ? envelope.length : 0;
  if (!envelope || len === 0) return null;
  let max = 0;
  for (let i = 0; i < len; i++) {
    const v = Number(envelope[i]);
    if (Number.isFinite(v) && v > max) max = v;
  }
  if (!Number.isFinite(max) || max <= 0) return envelope;
  if (max <= 1.0001) return envelope; // déjà dans 0..1 : aucune mise à l'échelle, aucune dérive
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const v = Number(envelope[i]);
    out[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v / max)) : 0;
  }
  return out;
}

/**
 * Échantillonne une enveloppe normalisée (0..1) sur `[startSec, endSec]` d'une piste de durée connue.
 *
 * Les deux sources réelles du projet sont acceptées telles quelles : le `Float32Array` 512 bins de
 * `Player.getStemEnvelopes()` et le `number[]` `deck.waveformPeaks` — toutes deux couvrent la piste
 * ENTIÈRE uniformément, donc l'indice vaut `t / durée × longueur`. Un bloc hors piste rend des zéros
 * (plate, honnête) plutôt que de fabriquer du signal.
 */
export function sampleEnvelopeWindow(
  envelope: ArrayLike<number> | null | undefined,
  durationSec: number,
  startSec: number,
  endSec: number,
  points: number
): number[] {
  const n = Math.max(2, Math.round(points));
  const len = envelope ? envelope.length : 0;
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (!envelope || len === 0 || dur === 0) return [];
  const s = Number.isFinite(startSec) ? Math.max(0, startSec) : 0;
  const e = Number.isFinite(endSec) ? Math.max(s, endSec) : s;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = s + ((i + 0.5) / n) * (e - s);
    if (t < 0 || t >= dur) { out.push(0); continue; }
    const idx = Math.min(len - 1, Math.max(0, Math.floor((t / dur) * len)));
    const v = Number(envelope[idx]);
    out.push(Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
  }
  return out;
}

/**
 * Chemin SVG d'une silhouette MIRROIR centrée verticalement, en coordonnées 0..100 × 0..100
 * (`preserveAspectRatio="none"` étire le dessin aux bornes du bloc, quel que soit son zoom).
 * `amplitude` borne la demi-hauteur : une valeur plate reste un fil, jamais un bloc plein.
 */
export function waveformPath(points: readonly number[], amplitude = 0.46): string {
  if (!points.length) return '';
  const half = Math.max(0.02, Math.min(0.5, Number.isFinite(amplitude) ? amplitude : 0.46)) * 100;
  const n = points.length;
  const x = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  const norm = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
  const top: string[] = [];
  const bottom: string[] = [];
  for (let i = 0; i < n; i++) {
    const h = norm(points[i]) * half;
    top.push(`${x(i).toFixed(2)},${(50 - h).toFixed(2)}`);
    bottom.push(`${x(i).toFixed(2)},${(50 + h).toFixed(2)}`);
  }
  return `M${top.join('L')}L${bottom.reverse().join('L')}Z`;
}
