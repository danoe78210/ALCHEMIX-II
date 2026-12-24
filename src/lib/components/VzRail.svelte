<!--
  ALC-483 — VzRail : le rail encastré skeuomorphique.

  Un `input[type=range]` natif ne dit rien de sa valeur : le curseur glisse sur une piste invisible et
  l'œil doit remonter au libellé. Ici la valeur est portée PAR le contrôle — un cabochon doré court sur un
  rail creusé, et la valeur s'affiche sur le cabochon lui-même.

  · Le rail est CREUSÉ (ombre intérieure) ; le remplissage est en laiton.
  · Le cabochon est un pseudo-élément, déplacé par `left` — aucune `box-shadow` animée.
  · L'`<input type="range">` reste dessous, transparent et plein cadre : clavier, lecteur d'écran et
    glisser-déposer continuent de fonctionner exactement comme avant.
  · `prefers-reduced-motion` coupe le suivi du cabochon.

  Usage :
    <VzRail min={40} max={16000} step={10} value={fx.slot1.cutoff} label="Fréquence du filtre"
      format={(v) => `${Math.round(v)} Hz`} testid="fx-rail-slot1-cutoff"
      onchange={(v) => mixerStore.setFxSlot('slot1', { cutoff: v })} />
-->
<script lang="ts">
  interface Props {
    min: number;
    max: number;
    step: number;
    value: number;
    /** Nom accessible du rail (lu par le lecteur d'écran). */
    label: string;
    /** Mise en forme de la valeur affichée sur le cabochon. */
    format?: (v: number) => string;
    testid?: string;
    onchange: (v: number) => void;
  }

  let {
    min,
    max,
    step,
    value,
    label,
    format = (v: number) => String(Math.round(v)),
    testid = undefined,
    onchange,
  }: Props = $props();

  /** Position du cabochon, en pourcentage du rail. */
  const pct = $derived(max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0);
</script>

<div class="vz-rail" data-testid={testid}>
  <div class="vz-rail-well">
    <div class="vz-rail-fill" style="width:{pct}%"></div>
    <div class="vz-rail-knob" style="left:{pct}%">
      <span class="vz-rail-value">{format(value)}</span>
    </div>
  </div>
  <input
    type="range"
    class="vz-rail-input"
    {min}
    {max}
    {step}
    {value}
    aria-label={label}
    title={label}
    oninput={(e) => onchange(Number((e.currentTarget as HTMLInputElement).value))}
  />
</div>
