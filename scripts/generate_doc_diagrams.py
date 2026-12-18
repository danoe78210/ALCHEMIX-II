#!/usr/bin/env python3
# ALC-279 — Générateur des 5 schémas didactiques HD (300 DPI) du manuel Word.
# Palette *Venezia 1889* : ébène #17120f, laiton #4f4539, or #edbf7a,
# émeraude #10b981, bleu électrique #3b82f6. Sortie : docs/exports/diagrams/*.png
import math
import os

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch, Circle, Rectangle, Wedge

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "exports", "diagrams")
os.makedirs(OUT, exist_ok=True)

# ── Palette Venezia 1889 ────────────────────────────────────────────────────────
BG = "#17120f"      # ébène
EDGE = "#4f4539"    # laiton foncé
GOLD = "#edbf7a"    # or vénitien
EMER = "#10b981"    # émeraude (canal A)
BLUE = "#3b82f6"    # bleu électrique (canal B)
CREAM = "#f3dfbd"   # texte clair
AMBER = "#e0a860"   # ambre/cuivre
MUT = "#8a7c66"     # sous-texte
PANEL = "#201a17"   # panneau
DARK = "#120d0a"    # encastrement


def style_axes(ax, xlim=(0, 10), ylim=(0, 10), bg=BG):
    ax.set_xlim(*xlim)
    ax.set_ylim(*ylim)
    ax.axis("off")
    ax.set_facecolor(bg)
    for s in ax.spines.values():
        s.set_color(EDGE)
        s.set_linewidth(1.0)
    ax.set_xticks([])
    ax.set_yticks([])


def panel(ax, x, y, w, h, title, lines, fc=PANEL, ec=GOLD, title_c=GOLD,
          fs_title=10, fs_line=7.6, tc=CREAM, lw=1.3):
    """Cartouche encadré avec titre doré + lignes de texte. (x,y) = coin bas-gauche."""
    p = FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.04,rounding_size=0.12",
                       fc=fc, ec=ec, lw=lw, zorder=2)
    ax.add_patch(p)
    ax.text(x + w / 2, y + h - 0.32, title, ha="center", va="top",
            color=title_c, fontsize=fs_title, fontweight="bold", zorder=3)
    for i, ln in enumerate(lines):
        ax.text(x + 0.18, y + h - 0.62 - i * 0.5, ln, ha="left", va="top",
                color=tc if i == 0 else CREAM, fontsize=fs_line, zorder=3,
                fontfamily="DejaVu Sans")


def arrow(ax, x0, y0, x1, y1, color=GOLD, lw=1.8, connectionstyle="arc3,rad=0"):
    a = FancyArrowPatch((x0, y0), (x1, y1), arrowstyle="-|>", mutation_scale=14,
                        color=color, lw=lw, zorder=4,
                        connectionstyle=connectionstyle)
    ax.add_patch(a)


def save(fig, name):
    path = os.path.join(OUT, name)
    fig.savefig(path, dpi=300, facecolor=BG, bbox_inches="tight")
    plt.close(fig)
    print(f"OK -> {path}")
    return path

# ── 01 · Architecture Rust ↔ IPC ↔ Svelte ─────────────────────────────────────
def diagram_architecture():
    fig, ax = plt.subplots(figsize=(12, 7))
    style_axes(ax, (0, 12), (0, 7))

    # Backend Rust (gauche), Pont IPC (centre), Frontend Svelte (droite)
    panel(ax, 0.3, 0.7, 3.6, 5.6, "BACKEND RUST (Tauri 2)",
          ["• Commandes #[tauri::command]", "• Symphonia : décodage audio",
           "• MIR — BPM / clé Camelot (STFT·HPCP)", "• HTDemucs : 4 stems ONNX",
           "• SQLite : library.db", "• Deezer / RADAR WEB (ureq)"],
          fc="#1c1611", ec=EMER)
    panel(ax, 4.5, 2.3, 3.0, 2.4, "PONT IPC",
          ["invoke('commande', args)", "camelCase → snake_case", "Réponse JSON / binaire",
           "Channel de progression"],
          fc=PANEL, ec=GOLD)
    panel(ax, 8.1, 0.7, 3.6, 5.6, "FRONTEND SVELTE 5",
          ["• Store réactif ($state)", "• WebAudio 60 fps / VU",
           "• Canvas & SVG (Roue)", "• Librairie / Beatgrid / Rack FX",
           "• Rendu plein écran h-screen", "• overflow-hidden"],
          fc="#1c1611", ec=BLUE)

    # Bande haute (y=5.5) : flux des APPELS Frontend → Pont → Backend (droite → gauche)
    arrow(ax, 8.0, 5.5, 7.6, 5.5, color=BLUE, lw=1.8)
    arrow(ax, 4.55, 5.5, 4.0, 5.5, color=BLUE, lw=1.8)
    ax.text(6.0, 5.85, "invoke() (camelCase)", ha="center", va="top", color=BLUE,
            fontsize=8.3, fontweight="bold")
    # Bande basse (y=1.8) SOUS la boîte PONT IPC : flux des RÉPONSES Backend → Pont → Frontend
    arrow(ax, 4.0, 1.8, 4.45, 1.8, color=EMER, lw=1.8)
    arrow(ax, 7.55, 1.8, 8.0, 1.8, color=EMER, lw=1.8)
    ax.text(6.0, 1.32, "JSON / Binaire (snake_case)", ha="center", va="top", color=EMER,
            fontsize=8.3, fontweight="bold")

    ax.text(6, 6.7, "Chaîne d'analyse & d'exécution d'AlcheMix II",
            ha="center", va="top", color=GOLD, fontsize=13, fontweight="bold")
    save(fig, "01_architecture_ipc.png")


# ── 02 · Anatomie de l'écran verrouillé ───────────────────────────────────────
def diagram_console_layout():
    fig, ax = plt.subplots(figsize=(12, 7))
    style_axes(ax, (0, 12), (0, 7))

    # Décor sombre plein cadre (similitude h-screen overflow-hidden)
    ax.add_patch(Rectangle((0.2, 0.3), 11.6, 6.4, fc=DARK, ec=EDGE, lw=1.4, zorder=1))

    # Deck A (émeraude) — tiroir MÉTADONNÉES intégré dans le bas de la colonne
    panel(ax, 0.5, 1.9, 2.6, 3.7, "DECK A — ÉMERAUDÉ",
          ["Cassette / transport", "Égaliseur LOW·HIGH", "Volume · Pitch", "Tiroirs STEMS IA"],
          fc="#14221c", ec=EMER, fs_title=9.5)
    ax.add_patch(Rectangle((0.5, 1.1), 2.6, 0.62, fc="#3a2a19", ec=GOLD, lw=1.0, zorder=3))
    ax.text(1.8, 1.41, "MÉTADONNÉES · SPECS AUDIO (façade 34 px)", color=CREAM,
            fontsize=6.6, ha="center", va="center", zorder=4)
    # Deck B (bleu) — tiroir intégré + titre compact
    panel(ax, 8.9, 1.9, 2.6, 3.7, "DECK B — BLEU",
          ["Cassette / transport", "Égaliseur LOW·HIGH", "Volume · Pitch", "Tiroirs STEMS IA"],
          fc="#121c26", ec=BLUE, fs_title=9.0, title_c="#7dd3fc")
    ax.add_patch(Rectangle((8.9, 1.1), 2.6, 0.62, fc="#3a2a19", ec=GOLD, lw=1.0, zorder=3))
    ax.text(10.2, 1.41, "MÉTADONNÉES · SPECS AUDIO (façade 34 px)", color=CREAM,
            fontsize=6.6, ha="center", va="center", zorder=4)
    # Console centrale
    panel(ax, 3.4, 1.9, 5.2, 3.7, "CONSOLE CENTRALE",
          ["Barillet 6 vues : Camelot · Beatgrid · Librairie · Stems · Rack FX · Mix Live",
           "Roue de Camelot & Oracle Acoustique", "Beatgrid + télémesure tempo/clé",
           "RADAR WEB — découverte externe"],
          fc=PANEL, ec=GOLD, fs_line=7.4)

    # Crossfader Master centré SOUS la console centrale, pleine largeur (3.4..8.6)
    ax.add_patch(Rectangle((3.4, 0.42), 5.2, 0.44, fc="#1a1410", ec=EDGE, lw=1.0, zorder=3))
    ax.plot([3.55, 8.45], [0.64, 0.64], color=GOLD, lw=1.2, zorder=3)
    ax.text(6.0, 0.53, "CROSSFADER MASTER (A ⇄ B) · AUTO-MIX 8/16 MES", color=AMBER,
            fontsize=7.4, ha="center", va="center", zorder=4)

    # Titre
    ax.text(6, 6.7, "Anatomie de l'écran — dès 1366×768, sans ascenseur global",
            ha="center", va="top", color=GOLD, fontsize=13, fontweight="bold")
    save(fig, "02_console_layout.png")

# ── 03 · Roue de Camelot (1A–12B) ─────────────────────────────────────────────
def diagram_roue_camelot():
    fig, ax = plt.subplots(figsize=(9, 9))
    style_axes(ax, (-1.3, 1.3), (-1.3, 1.3))

    # Couronnes & anneaux
    ax.add_patch(Circle((0, 0), 1.22, fc=BG, ec=GOLD, lw=2.0, zorder=1))
    ax.add_patch(Circle((0, 0), 0.94, fc=BG, ec=EDGE, lw=1.2, zorder=1))
    ax.add_patch(Circle((0, 0), 0.58, fc="#120d0a", ec=EDGE, lw=1.4, zorder=2))

    def ang(i):
        return (i / 12) * 2 * math.pi - math.pi / 2

    def case(r, i, key, col, fc="#201a17"):
        x, y = r * math.cos(ang(i)), r * math.sin(ang(i))
        ax.add_patch(Circle((x, y), 0.085, fc=fc, ec=col, lw=1.2, zorder=3))
        ax.text(x, y, key, ha="center", va="center", color=col, fontsize=6.2, zorder=4)

    # Couronne extérieure : majeures 1B..12B (i = num-1), couronne intérieure : mineures 1A..12A
    for i in range(12):
        case(1.06, i, f"{i+1}B", GOLD)
    for i in range(12):
        col = AMBER if i not in (7, 8) else AMBER
        case(0.79, i, f"{i+1}A", col)

    # Règle n°1 — même case : halo émeraude sur 8A (Platine A · 8A)
    hx, hy = 0.79 * math.cos(ang(7)), 0.79 * math.sin(ang(7))
    ax.add_patch(Circle((hx, hy), 0.17, fc="none", ec=EMER, lw=2.6, zorder=2))
    # Règle n°3 — relatif : halo bleu sur 8B (Platine B · 8B)
    bx, by = 1.06 * math.cos(ang(7)), 1.06 * math.sin(ang(7))
    ax.add_patch(Circle((bx, by), 0.17, fc="none", ec=BLUE, lw=2.6, zorder=2))

    # Règle n°2 — ±1 quinte : flèche courbe or le long de l'anneau intérieur 8A -> 9A
    a8 = (0.79 * math.cos(ang(7)), 0.79 * math.sin(ang(7)))
    a9 = (0.79 * math.cos(ang(8)), 0.79 * math.sin(ang(8)))
    ax.add_patch(FancyArrowPatch(a8, a9, arrowstyle="-|>", mutation_scale=13,
                                 color=GOLD, lw=2.0, zorder=5,
                                 connectionstyle="arc3,rad=0.25"))
    # Règle n°3 — relatif : flèche radiale bleue 8A (intérieur) -> 8B (extérieur)
    ax.add_patch(FancyArrowPatch(a8, (1.06 * math.cos(ang(7)), 1.06 * math.sin(ang(7))),
                                 arrowstyle="-|>", mutation_scale=13, color=BLUE, lw=2.0, zorder=5))

    # Moyeu central : légendes (aucune sur le cercle extérieur)
    ax.text(0, 0.20, "LÉGENDE", ha="center", va="center", color=GOLD, fontsize=6.8, fontweight="bold", zorder=4)
    ax.text(0, 0.04, "● Même case → halo Émeraude (8A)", ha="center", va="center",
            color=EMER, fontsize=6.4, zorder=4)
    ax.text(0, -0.10, "➜ ±1 quinte → flèche or (8A → 9A)", ha="center", va="center",
            color=GOLD, fontsize=6.4, zorder=4)
    ax.text(0, -0.24, "↑ Relatif A ⇄ B → flèche bleue (8A → 8B)", ha="center", va="center",
            color=BLUE, fontsize=6.4, zorder=4)
    ax.text(0, -0.38, "ALCHEMIX II · ROUE HARMONIQUE", ha="center", va="center",
            color=CREAM, fontsize=5.8, zorder=4)

    fig.text(0.5, 0.97,
             "Même case, ±1 quinte ou relatif A ↔ B : les transitions compatibles s'enchaînent sans heurt",
             ha="center", color=GOLD, fontsize=11, fontweight="bold")
    save(fig, "03_roue_camelot.png")

# ── 04 · Chaîne nodale WebAudio par platine ───────────────────────────────────
def diagram_webaudio():
    fig, ax = plt.subplots(figsize=(13.5, 5))
    style_axes(ax, (0, 13.5), (0, 5))

    # 8 maillons + sortie, alignés de gauche à droite (bordure droite -> bordure gauche)
    nodes = [
        (0.3, "4 Stems\nAudioBuffer", EMER),
        (1.75, "Gains Stem\n(volume/mute)", EMER),
        (3.2, "LOW 120 Hz\n(lowshelf)", GOLD),
        (4.65, "MID Ducking\n1,8 kHz (peaking)", GOLD),
        (6.1, "HIGH 3,2 kHz\n(highshelf)", GOLD),
        (7.55, "Volume Canal", BLUE),
        (9.0, "Crossfader\nA ⇄ B", EMER),
        (10.6, "Analyser VU", AMBER),
    ]
    W = 1.15
    Y0, H = 1.9, 1.5
    for idx, (x, label, col) in enumerate(nodes):
        ax.add_patch(FancyBboxPatch((x, Y0), W, H, boxstyle="round,pad=0.03",
                                    fc=PANEL, ec=col, lw=1.5, zorder=2))
        ax.text(x + W / 2, Y0 + H - 0.18, label.split("\n")[0], ha="center", va="top",
                color=CREAM, fontsize=7.0, fontweight="bold", zorder=3)
        if "\n" in label:
            ax.text(x + W / 2, Y0 + H - 0.62, label.split("\n")[1], ha="center", va="top",
                    color=CREAM, fontsize=6.2, zorder=3)

    # Sortie
    xs = 12.15
    ax.add_patch(FancyBboxPatch((xs, Y0), 0.9, H, boxstyle="round,pad=0.03",
                                fc="#0c0a08", ec=CREAM, lw=1.5, zorder=2))
    ax.text(xs + 0.45, Y0 + H - 0.18, "Sortie", ha="center", va="top",
            color=CREAM, fontsize=7.0, fontweight="bold", zorder=3)
    ax.text(xs + 0.45, Y0 + H - 0.62, "Destination", ha="center", va="top",
            color=CREAM, fontsize=6.2, zorder=3)

    # Flèches strictement de la bordure droite d'une boîte à la bordure gauche de la suivante
    cy = Y0 + H / 2
    for x in [n[0] + 1.15 for n in nodes[:-1]] + [10.6 + 1.15]:
        arrow(ax, x + 0.03, cy, x + 0.27, cy, color=EDGE, lw=1.8)

    ax.text(6.9, 4.45, "Chaîne nodale WebAudio 60 fps — un graphe par platine (A ou B)",
            ha="center", va="top", color=GOLD, fontsize=12, fontweight="bold")
    ax.text(6.9, 4.0, "preservesPitch (Key Lock) conservé, VU galvanométriques sample temps réel",
            ha="center", va="top", color=CREAM, fontsize=8)
    save(fig, "04_webaudio_chain.png")


# ── 05 · Frise chronologique d'un Auto-Mashup OST × Vocal ────────────────────
def diagram_ost_timeline():
    fig, ax = plt.subplots(figsize=(12, 5))
    style_axes(ax, (0, 12.5), (0, 5))

    X0, X1 = 0.5, 12.2
    TOTAL = X1 - X0          # 48 mesures sur toute la largeur
    BAR = TOTAL / 48.0

    # Blocs alignés AU PIXEL sur la grille de mesures (début/heure en mesures 1-based)
    phases = [
        (1, 8, "INTRO OST", "thème seul", EMER),
        (9, 24, "ENTRÉE VOIX", "Ducking −3,5 dB", GOLD),
        (25, 32, "CLIMAX", "plein orchestre + voix", EMER),
        (33, 40, "RESPIRATION", "THÈME OST SOLO", BLUE),
        (41, 48, "OUTRO", "orchestre seul", AMBER),
    ]
    Y0, H = 2.35, 1.55
    for start, end, title, sub, col in phases:
        x = X0 + (start - 1) * BAR
        w = (end - start + 1) * BAR
        ax.add_patch(FancyBboxPatch((x, Y0), w, H, boxstyle="round,pad=0.02",
                                    fc="#1a1812", ec=col, lw=1.5, zorder=2))
        ax.text(x + w / 2, Y0 + H - 0.16, title, ha="center", va="top", color=col,
                fontsize=8.4, fontweight="bold", zorder=3)
        ax.text(x + w / 2, Y0 + 0.28, sub, ha="center", va="center", color=CREAM,
                fontsize=6.8, zorder=3)

    # Axe gradué M1 → M49 (markers toutes les 4 mesures, étiquettes toutes les 8)
    y_axis = Y0 - 0.18
    for m in range(1, 50):
        tx = X0 + (m - 1) * BAR
        ax.plot([tx, tx], [y_axis - 0.04, y_axis + 0.04], color=EDGE, lw=0.8, zorder=3)
        if m % 4 == 0 or m == 1:
            ax.text(tx, y_axis - 0.16, f"M{m}", ha="center", va="top",
                    color=GOLD if m % 8 == 1 else AMBER, fontsize=6.0, zorder=3)

    ax.text(6.35, 4.7, "Auto-Mashup OST × Vocal — blocs de 8 mesures, tempo maître Key Lock 1.0x",
            ha="center", va="top", color=GOLD, fontsize=12, fontweight="bold")
    save(fig, "05_ost_mashup_timeline.png")


# ── Main ──────────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    diagram_architecture()
    diagram_console_layout()
    diagram_roue_camelot()
    diagram_webaudio()
    diagram_ost_timeline()
    print("5 schémas générés (300 DPI) dans", OUT)