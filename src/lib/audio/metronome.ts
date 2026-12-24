// ALC-458 — MÉTRONOME WebAudio de l'éditeur vocal & montage.
//
// Pourquoi ici et pas dans le moteur : le clic n'est PAS un traitement du mashup (il ne doit jamais
// partir dans l'export WAV ni dans la partition). C'est une horloge de travail, pilotée par la même
// mesure que la tête de lecture : `barSeconds = 4 × 60 / BPM`, la loi unique du projet.
//
// La programmation suit le modèle « lookahead » d'un séquenceur : un ancre (temps audio ↔ position de
// séquence) est posé au démarrage, puis un minuteur programme les clics 120 ms à l'avance sur
// l'horloge AUDIO — jamais sur celle du rendu : un clic programmé depuis `requestAnimationFrame`
// dérive de plusieurs dizaines de millisecondes.
//
// Les lois de temps (`clickTone`, `clicksInWindow`) vivent dans `$lib/utils/editorPlaylist` : elles
// sont pures et testées sans WebAudio. Ce module ne fait que les exécuter.

import { clickTone, clicksInWindow } from '$lib/utils/editorPlaylist';

/** Avance de programmation : on planifie les clics qui tombent dans cette fenêtre. */
const LOOKAHEAD_SEC = 0.12;
/** Période du minuteur : bien plus courte que l'avance, pour ne jamais rater un temps. */
const TICK_MS = 25;
/** Dérive tolérée entre l'horloge audio et la position de séquence avant recalage. */
const DRIFT_SEC = 0.15;

export class Metronome {
  private ctx: AudioContext | null = null;
  private timer: number | undefined;
  /** Ancre : position de séquence (s) au temps audio `ctxTime` (s). */
  private anchor: { ctxTime: number; posSec: number } | null = null;
  private barSeconds = 2;
  private fromSec = 0;
  private nodes: { osc: OscillatorNode; gain: GainNode }[] = [];

  /** Le clic est-il en train de tourner ? (état lisible par la vue, jamais deviné) */
  get running(): boolean {
    return this.timer !== undefined;
  }

  /** Finesse de la mesure utilisée : la vue l'affiche dans son infobulle. */
  get measuredBarSeconds(): number {
    return this.barSeconds;
  }

  /**
   * Démarre le clic à la position `posSec` de la séquence. `barSeconds` vient de la partition active.
   * Rend `false` si la plateforme n'expose pas de WebAudio — l'appelant le DIT au lieu d'afficher un
   * bouton allumé sans son.
   */
  start(barSeconds: number, posSec: number): boolean {
    const bar = Number.isFinite(barSeconds) && barSeconds > 0 ? barSeconds : 0;
    if (!(bar > 0)) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    void ctx.resume?.();
    this.stopNodes();
    this.stopTimer();
    this.barSeconds = bar;
    this.anchor = { ctxTime: ctx.currentTime, posSec: Math.max(0, Number.isFinite(posSec) ? posSec : 0) };
    this.fromSec = this.anchor.posSec;
    this.timer = setInterval(() => this.pump(), TICK_MS) as unknown as number;
    this.pump();
    return true;
  }

  /**
   * Recale le clic quand la mesure change (BPM) ou quand la position réelle s'écarte de l'ancre — la
   * tête de lecture reste la référence, le clic la suit au lieu de vivre sa vie.
   */
  sync(barSeconds: number, posSec: number): void {
    if (!this.running) return;
    const bar = Number.isFinite(barSeconds) && barSeconds > 0 ? barSeconds : 0;
    const pos = Math.max(0, Number.isFinite(posSec) ? posSec : 0);
    const ctx = this.ctx;
    const drift = this.anchor && ctx ? Math.abs(this.anchor.posSec + (ctx.currentTime - this.anchor.ctxTime) - pos) : Infinity;
    if (!(bar > 0) || !ctx) return;
    if (Math.abs(bar - this.barSeconds) > 1e-6 || drift > DRIFT_SEC) this.start(bar, pos);
  }

  /** Arrête le clic : les nœuds déjà programmés sont coupés, aucune queue ne sonne après l'arrêt. */
  stop(): void {
    this.stopTimer();
    this.stopNodes();
    this.anchor = null;
  }

  /** Libère le contexte (fermeture de l'éditeur). */
  dispose(): void {
    this.stop();
    const ctx = this.ctx;
    this.ctx = null;
    void ctx?.close?.();
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor =
      typeof globalThis !== 'undefined'
        ? (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext
        : undefined;
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
      return this.ctx;
    } catch {
      return null;
    }
  }

  private pump(): void {
    const ctx = this.ctx;
    const anchor = this.anchor;
    if (!ctx || !anchor) return;
    const now = anchor.posSec + (ctx.currentTime - anchor.ctxTime);
    const hits = clicksInWindow(this.barSeconds, Math.max(now, this.fromSec), now + LOOKAHEAD_SEC);
    for (const hit of hits) {
      // Écart entre l'instant visé (séquence) et l'horloge audio courante.
      const when = ctx.currentTime + (hit.atSec - now);
      this.click(when, clickTone(hit.beatInBar));
    }
    this.fromSec = now;
    // Les nœuds terminés sont oubliés (sinon la liste grossit pendant tout le morceau).
    if (this.nodes.length > 64) this.nodes = this.nodes.slice(-64);
  }

  private click(when: number, tone: { freqHz: number; gain: number; durMs: number }): void {
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const at = Math.max(ctx.currentTime, when);
      const dur = tone.durMs / 1000;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.freqHz, at);
      // Enveloppe courte : une attaque franche puis une extinction nette, sans « cloc ».
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, tone.gain), at + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + dur + 0.01);
      this.nodes.push({ osc, gain });
      osc.onended = () => {
        try {
          gain.disconnect();
          osc.disconnect();
        } catch {
          /* nœud déjà détaché : rien à faire */
        }
      };
    } catch {
      /* un contexte fermé pendant la lecture : le clic s'arrête, rien d'autre */
    }
  }

  private stopNodes(): void {
    for (const n of this.nodes) {
      try {
        n.osc.stop();
      } catch {
        /* déjà arrêté */
      }
    }
    this.nodes = [];
  }

  private stopTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}