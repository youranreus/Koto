import type { MindAvatar } from "@koto/protocol";
import { unzipSync } from "fflate";

const limit = 20 * 1024 * 1024;
export type Crop = { x: number; y: number; zoom: number };
export const center = { x: 50, y: 50, zoom: 1 };

export async function readUpload(files: File[]) {
  const first = files[0];
  if (!first) throw Error();
  let sheet: Blob = first;
  let bundled = false;
  if (first.name.toLowerCase().endsWith(".zip")) {
    if (first.size > limit + 65536) throw Error();
    let total = 0;
    const entries = unzipSync(new Uint8Array(await first.arrayBuffer()), {
      filter: (item) => {
        if (!/\.(json|webp|png)$/i.test(item.name) || item.name.includes("__MACOSX")) return false;
        total += item.originalSize;
        if (total > limit + 65536) throw Error();
        return true;
      },
    });
    files = Object.entries(entries).map(([name, data]) => new File([new Uint8Array(data)], name));
    bundled = true;
  }
  if (bundled || files.length > 1 || first.webkitRelativePath) {
    const path = (file: File) => file.webkitRelativePath || file.name;
    const manifest = files.find((f) => /(^|\/)pet\.json$/.test(path(f)));
    if (!manifest || manifest.size > 65536) throw Error();
    const name = JSON.parse(await manifest.text()).spritesheetPath ?? "spritesheet.webp";
    if (typeof name !== "string" || !/^([^/]+\.(png|webp))$/i.test(name)) throw Error();
    const found = files.find((f) => path(f) === path(manifest).slice(0, -8) + name);
    if (!found) throw Error();
    sheet = found;
    bundled = true;
  }
  if (sheet.size > limit) throw Error();
  const bitmap = await createImageBitmap(sheet);
  const rows =
    bitmap.width === 1536 && bitmap.height === 2288
      ? 11
      : bitmap.width === 1536 && bitmap.height === 1872
        ? 9
        : 1;
  if (
    rows === 1 &&
    (bundled || bitmap.width * bitmap.height > 48e6 || sheet.size > 12 * 1024 * 1024)
  ) {
    bitmap.close();
    throw Error();
  }
  return { bitmap, rows } as const;
}

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error();
  return ctx;
}
export function prepareUpload(
  { bitmap, rows }: Awaited<ReturnType<typeof readUpload>>,
  crop: Crop,
): NonNullable<MindAvatar["upload"]> {
  const ctx = surface(rows === 1 ? 512 : bitmap.width, rows === 1 ? 512 : bitmap.height);
  if (rows === 1) {
    const side = Math.min(bitmap.width, bitmap.height) / crop.zoom;
    ctx.drawImage(
      bitmap,
      ((bitmap.width - side) * crop.x) / 100,
      ((bitmap.height - side) * crop.y) / 100,
      side,
      side,
      0,
      0,
      512,
      512,
    );
  } else ctx.drawImage(bitmap, 0, 0);
  for (const q of [0.96, 0.85, 0.7, 0.5, 0.3]) {
    const image = ctx.canvas.toDataURL("image/webp", q);
    if (image.length < 3500000) return { rows, image };
  }
  throw Error();
}

export async function poster(config: MindAvatar, preview: HTMLElement) {
  const ctx = surface(192, 192);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 192, 192);
  if (config.mode === "create") {
    // A material can load asynchronously. Wait for a painted frame before encoding it.
    const sample = surface(32, 32);
    for (let i = 0; i < 120; i++) {
      await new Promise(requestAnimationFrame);
      const canvas = preview.querySelector("canvas");
      if (!canvas) throw Error();
      sample.drawImage(canvas, 0, 0, 32, 32);
      if (
        sample.getImageData(0, 0, 32, 32).data.some((value, index) => index % 4 === 3 && value > 0)
      ) {
        ctx.drawImage(canvas, 0, 0, 192, 192);
        return ctx.canvas.toDataURL("image/jpeg", 0.84);
      }
    }
    throw Error();
  } else {
    const image = new Image();
    if (config.mode === "robot") {
      const svg = preview.querySelector("svg")?.cloneNode(true) as SVGSVGElement;
      svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.outerHTML);
    } else {
      if (!config.upload) throw Error();
      image.src = config.upload.image;
    }
    await image.decode();
    if (config.mode === "upload" && config.upload?.rows !== 1)
      ctx.drawImage(image, 0, 0, 192, 208, 7, 0, 178, 192);
    else ctx.drawImage(image, 0, 0, 192, 192);
  }
  return ctx.canvas.toDataURL("image/jpeg", 0.84);
}
