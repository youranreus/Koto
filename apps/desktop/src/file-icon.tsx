import table from "@koto/design-tokens/file-icons.json" with { type: "json" };
import styles from "./file-panel.module.css";

const names: Record<string, string> = table.names;
const extensions: Record<string, string> = table.extensions;
const images: Record<string, { light: string; dark: string }> = table.images;
export function FileIcon({ path }: { path: string }) {
  const name = path.split("/").at(-1)?.toLowerCase() ?? "";
  let id = Object.hasOwn(names, name) ? names[name] : undefined;
  const parts = name.split(".");
  for (let i = 1; !id && i < parts.length; i++) {
    const ext = parts.slice(i).join(".");
    if (Object.hasOwn(extensions, ext)) id = extensions[ext];
  }
  const image = images[id ?? "default"] ?? table.images.default;
  return (
    <span className={styles.icon} aria-hidden="true">
      <img alt="" width="16" height="16" src={`data:image/png;base64,${image.light}`} />
      <img alt="" width="16" height="16" src={`data:image/png;base64,${image.dark}`} />
    </span>
  );
}
