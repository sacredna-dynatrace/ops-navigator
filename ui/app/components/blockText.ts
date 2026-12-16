/** Names inside the small blocks of the overview and the infra map. */

/**
 * Text size on screen for a zoom. Text grows slower than the blocks, so zooming in shows more of a
 * name and not only larger letters.
 */
export const zoomedText = (base: number, zoom: number) => base * Math.pow(zoom, 0.35);

/** About how wide a character is, in ems: `will` and `WILL` are both four characters. */
const charWidth = (char: string) => (/[iljtf.,:;|!'()[\] \-/]/.test(char) ? 0.34 : /[MW@mw]/.test(char) ? 0.88 : /[A-Z]/.test(char) ? 0.67 : char.charCodeAt(0) > 0x2e80 ? 1 : 0.57);
/** How many characters from the start fit `room` ems. */
export const fitting = (text: string, room: number) => {
  let used = 0;
  for (let index = 0; index < text.length; index += 1) {
    used += charWidth(text[index]);
    if (used > room) return index;
  }
  return text.length;
};

/** A name over as many lines as the block holds, broken after a separator or between CamelCase words where it can be. */
export const nameLines = (name: string, room: number, lines: number): string[] => {
  const out: string[] = [];
  let rest = name;
  for (;;) {
    const chars = Math.max(1, fitting(rest, room));
    if (chars >= rest.length) return [...out, rest];
    if (out.length >= lines - 1) return [...out, `${rest.slice(0, Math.max(1, fitting(rest, room - 0.8)))}…`];
    // One character further, to see a word that starts right after the cut.
    const breaks = [...rest.slice(0, chars + 1).matchAll(/[ ._\-/:]|[a-z0-9](?=[A-Z])/g)].map((match) => match.index + 1).filter((at) => at <= chars);
    const last = breaks.length > 0 ? breaks[breaks.length - 1] : 0;
    // An earlier break beats leaving a letter or two for the next line: "Proc / Controller", not
    // "ProcControlle / r".
    const cut = last >= chars / 2 || (last > 0 && rest.length - chars <= 3) ? last : chars;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
};

/**
 * `nameLines` for names that differ at the end, as host names do: when the name does not fit, the
 * middle is left out, `web-prod…ap-02`, so two hosts of one system can still be told apart.
 */
export const nameInside = (name: string, room: number, lines: number): string[] => {
  const whole = nameLines(name, room, lines);
  if (!whole[whole.length - 1].endsWith("…") || name.endsWith("…")) return whole;
  const before = whole.slice(0, -1);
  const rest = name.slice(before.join("").length).trimStart();
  const ending = (space: number) => rest.slice(rest.length - Math.max(1, fitting([...rest].reverse().join(""), space)));
  // On one line the start has to share it; over several, the lines above already show the start.
  if (before.length > 0) return [...before, `…${ending(room - 0.8)}`];
  const half = (room - 0.8) / 2;
  return [`${rest.slice(0, Math.max(1, fitting(rest, half)))}…${ending(half)}`];
};
