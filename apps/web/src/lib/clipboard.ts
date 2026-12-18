/**
 * Copy text, and optionally its HTML form, to the clipboard.
 *
 * The async Clipboard API exists only in secure contexts (HTTPS, localhost). The portal is
 * also opened over plain http://<server-ip>, where `navigator.clipboard` is undefined, so
 * there the copy runs as a native copy command whose event carries the same text and HTML.
 */
export async function copyText(text: string, html?: string): Promise<void> {
  const api = window.isSecureContext ? navigator.clipboard : undefined;
  if (api) {
    try {
      if (html && api.write && typeof ClipboardItem !== "undefined") {
        await api.write([
          new ClipboardItem({
            "text/plain": new Blob([text], { type: "text/plain" }),
            "text/html": new Blob([html], { type: "text/html" }),
          }),
        ]);
      } else {
        await api.writeText(text);
      }
      return;
    } catch {
      // Refused (e.g. the document lost focus): the copy command below still works.
    }
  }
  copyByCommand(text, html);
}

/** Selects a hidden copy of the text (no focus move, so dialog focus traps are untouched) and runs "copy". */
function copyByCommand(text: string, html?: string): void {
  const holder = document.createElement("span");
  holder.textContent = text;
  holder.style.cssText = "position:fixed;top:0;left:-9999px;white-space:pre;user-select:text;-webkit-user-select:text";
  document.body.append(holder);

  const selection = window.getSelection();
  const kept = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  const range = document.createRange();
  range.selectNodeContents(holder);
  selection?.removeAllRanges();
  selection?.addRange(range);

  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", text);
    if (html) e.clipboardData.setData("text/html", html);
  };
  document.addEventListener("copy", onCopy, true);
  try {
    if (!document.execCommand("copy")) throw new Error("The browser blocked copying.");
  } finally {
    document.removeEventListener("copy", onCopy, true);
    holder.remove();
    selection?.removeAllRanges();
    if (kept) selection?.addRange(kept);
  }
}
