/**
 * Styled text for a mail app's rich editor.
 *
 * The writer stores bold and italic as Unicode mathematical letters (𝗯𝗼𝗹𝗱), so a
 * plain-text box such as Upwork's still shows them. A mail app shows real
 * formatting instead, so an email is copied with an HTML twin in which those
 * letters are plain again inside <b> and <i>. The portal does the same
 * (apps/web/src/lib/text-styles.ts `toHtml`).
 */

type Tag = [open: string, close: string];

const B: Tag = ["<b>", "</b>"];
const I: Tag = ["<i>", "</i>"];
const BI: Tag = ["<b><i>", "</i></b>"];

/** The first code point of each 52-letter alphabet (A–Z then a–z) and the tag it stands for. */
const ALPHABETS: [number, Tag][] = [
  [0x1d400, B], // serif bold
  [0x1d434, I], // serif italic
  [0x1d468, BI], // serif bold italic
  [0x1d5d4, B], // sans bold
  [0x1d608, I], // sans italic
  [0x1d63c, BI], // sans bold italic
];
const DIGITS: number[] = [0x1d7ce, 0x1d7ec]; // serif bold, sans bold

function unstyle(c: string): [Tag, string] | null {
  const cp = c.codePointAt(0)!;
  for (const [start, tag] of ALPHABETS) {
    const o = cp - start;
    if (o >= 0 && o < 52) return [tag, String.fromCharCode(o < 26 ? 65 + o : 97 + o - 26)];
  }
  for (const start of DIGITS) if (cp >= start && cp < start + 10) return [B, String(cp - start)];
  if (cp === 0x210e) return [I, "h"];
  return null;
}

const WORD = /[\p{L}\p{N}]/u;
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Bold and italic letters as real <b> and <i>; spaces and punctuation inside a run stay in it. */
export function toHtml(text: string): string {
  let html = "";
  let open: Tag | null = null;
  let gap = "";
  for (const c of text) {
    if (c !== "\n" && !WORD.test(c)) {
      if (open) gap += c;
      else html += escape(c);
      continue;
    }
    const styled = c === "\n" ? null : unstyle(c);
    const tag = styled?.[0] ?? null;
    if (tag !== open) {
      if (open) html += open[1];
      html += escape(gap);
      if (tag) html += tag[0];
      open = tag;
    } else html += escape(gap);
    gap = "";
    html += c === "\n" ? "<br>" : escape(styled ? styled[1] : c);
  }
  if (open) html += open[1];
  return html + escape(gap);
}

/** Copy styled text: rich editors paste real bold, plain-text boxes keep the Unicode look. */
export async function copyStyled(text: string): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard.write) return navigator.clipboard.writeText(text);
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([toHtml(text)], { type: "text/html" }),
    }),
  ]);
}
