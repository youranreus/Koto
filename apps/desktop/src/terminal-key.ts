const cursorKeys = new Map([
  ["ArrowUp", "A"],
  ["ArrowDown", "B"],
  ["ArrowRight", "C"],
  ["ArrowLeft", "D"],
  ["Home", "H"],
  ["End", "F"],
]);

// Match xterm's macOS keyboard encoding with macOptionIsMeta disabled.
// Both cursor modes are possible. Never take a printable key from the renderer.
export function terminalKey(event: KeyboardEvent, data: string) {
  const { key, keyCode, shiftKey, altKey, ctrlKey, metaKey } = event;
  if (event.isComposing || keyCode === 229) return false;
  const modifier =
    1 + Number(shiftKey) + 2 * Number(altKey) + 4 * Number(ctrlKey) + 8 * Number(metaKey);
  const prefix = altKey ? "\x1b" : "";
  switch (key) {
    case "Enter":
      return data === `${prefix}\r`;
    case "Escape":
      return data === `${prefix}\x1b`;
    case "Backspace":
      return data === prefix + (ctrlKey ? "\b" : "\x7f");
    case "Tab":
      return data === (shiftKey ? "\x1b[Z" : "\t");
    case "Insert":
      return !shiftKey && !ctrlKey && data === "\x1b[2~";
    case "PageUp":
    case "PageDown":
      return (
        !shiftKey && data === `\x1b[${key === "PageUp" ? 5 : 6}${ctrlKey ? `;${modifier}` : ""}~`
      );
  }
  const cursor = cursorKeys.get(key);
  if (cursor) {
    if (metaKey && key.startsWith("Arrow")) return false;
    return modifier === 1
      ? data === `\x1b[${cursor}` || data === `\x1bO${cursor}`
      : data === `\x1b[1;${modifier}${cursor}`;
  }
  const fn = /^F([1-9]|1[0-2])$/.test(key) ? Number(key.slice(1)) : 0;
  if (fn && fn <= 4)
    return data === `\x1b${modifier === 1 ? "O" : `[1;${modifier}`}${"PQRS"[fn - 1]}`;
  const code = key === "Delete" ? 3 : [15, 17, 18, 19, 20, 21, 23, 24][fn - 5];
  if (code) return data === `\x1b[${code}${modifier === 1 ? "" : `;${modifier}`}~`;
  if (metaKey) return false;
  if (!ctrlKey) return key.length === 1 && data === key;
  if (shiftKey) return (key === "_" && data === "\x1f") || (key === "@" && data === "\0");
  if (altKey) return false;
  if (keyCode >= 65 && keyCode <= 90) return data === String.fromCharCode(keyCode - 64);
  if (keyCode >= 51 && keyCode <= 55) return data === String.fromCharCode(keyCode - 24);
  if (keyCode >= 219 && keyCode <= 221) return data === String.fromCharCode(keyCode - 192);
  return (keyCode === 32 && data === "\0") || (keyCode === 56 && data === "\x7f");
}
