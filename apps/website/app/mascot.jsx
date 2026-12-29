"use client";

import { useEffect, useRef } from "react";

const side = 960;
const grid = 56;

function sample(image) {
  const source = document.createElement("canvas");
  source.width = source.height = grid;
  const ctx = source.getContext("2d");
  ctx.drawImage(image, 0, 0, grid, grid);
  const { data } = ctx.getImageData(0, 0, grid, grid);
  const dots = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    // Mirror the mascot towards the headline, keeping each character upright.
    const u = 0.5 - (((i / 4) % grid) + 0.5) / grid;
    const v = (Math.floor(i / 4 / grid) + 0.5) / grid - 0.5;
    const x = 480 + 620 * u - 74 * v;
    const y = 480 + 74 * u + 620 * v;
    const face = data[i] > 145;
    const expression = u > -0.32 && u < 0.2 && Math.abs(v) < 0.14 && !face;
    const intensity = Math.exp(-5 * ((u + 0.23) ** 2 + (v + 0.17) ** 2));
    const chars = expression ? "@#" : face ? "+=2*:/t" : ".:+*";
    const index = Math.floor(Math.random() * chars.length);
    const angle = Math.random() * Math.PI * 2;
    const radius = 100 + Math.random() * 360;
    dots.push({
      x,
      y,
      dx: Math.cos(angle) * radius,
      dy: Math.sin(angle) * radius,
      delay: Math.random() * 0.26 + (expression ? 0.35 : 0),
      glyph: chars[index],
      // Darker, denser shell strokes separate the outline from the pale face in daylight.
      dayGlyph: expression || face ? chars[index] : "+=*#"[index],
      tone: expression ? "expression" : !face ? "shell" : intensity > 0.7 ? "light" : "face",
      alpha: expression
        ? 1
        : (face ? 0.24 + intensity * 0.6 : 0.18 + Math.abs(v) * 0.75) * (0.6 + 0.4 * Math.random()),
    });
  }
  return dots;
}

// A static layer keeps the fine dust out of the animation loop.
function sky(ctx, palette) {
  ctx.clearRect(0, 0, side, side);
  const glow = (x, y, r, color, alpha) => {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r);
    gradient.addColorStop(0, color);
    // Fade to the same hue so canvas interpolation leaves no gray fringe on light skies.
    gradient.addColorStop(1, /^#[0-9a-f]{6}$/i.test(color) ? color + "00" : "transparent");
    ctx.globalAlpha = palette.dark ? alpha : alpha * 0.24;
    ctx.fillStyle = gradient;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  glow(485, 462, 442, palette.edge, 0.45);
  glow(518, 536, 310, palette.beam, 0.48);
  glow(336, 353, 180, palette.warm, 0.18);
  glow(410, 714, 250, palette.beam, 0.32);
  glow(284, 782, 180, palette.ice, 0.28);
  glow(420, 462, 202, palette.center, 0.9);
  ctx.fillStyle = palette.dust;
  for (let i = 0; i < 34000; i++) {
    const angle = Math.random() * Math.PI * 2;
    const r = 270 + Math.random() * 220 + Math.random() * 180;
    const x = 480 + Math.cos(angle) * r;
    const y = 490 + Math.sin(angle) * r * 0.76 + 0.17 * (x - 480);
    ctx.globalAlpha = Math.random() * (palette.dark ? 0.82 : 0.36) * Math.max(0, 1 - r / 660);
    const size = 0.4 + Math.random() * 1.8;
    ctx.fillRect(x, y, size, size);
  }
}

export function Mascot() {
  const canvas = useRef(null);
  const dust = useRef(null);
  useEffect(() => {
    const ctx = canvas.current.getContext("2d");
    const stars = dust.current.getContext("2d");
    if (!ctx || !stars) return;
    const style = getComputedStyle(canvas.current);
    function readPalette() {
      const color = (name) => style.getPropertyValue("--" + name).trim();
      return {
        dark: document.documentElement.classList.contains("dark"),
        ice: color("ice"),
        warm: color("warm"),
        edge: color("edge"),
        beam: color("beam"),
        face: color("mascot-face"),
        shell: color("mascot-shell"),
        light: color("mascot-light"),
        expression: color("mascot-expression"),
        center: color("mascot-center"),
        dust: color("mascot-dust"),
      };
    }
    let observer;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame;
    const image = new Image();

    image.onload = () => {
      const dots = sample(image);
      let palette = readPalette();
      stars.setTransform(2, 0, 0, 2, 0, 0);
      sky(stars, palette);
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.font = "bold 15px " + style.fontFamily;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const start = performance.now();
      function draw(now) {
        const t = motion.matches ? 1 : Math.min(1, (now - start) / 2500);
        ctx.clearRect(0, 0, side, side);
        for (const dot of dots) {
          const progress = Math.max(0, (t - dot.delay) / (1 - dot.delay));
          const spread = (1 - progress) ** 3;
          ctx.fillStyle = palette[dot.tone];
          const alpha = palette.dark
            ? dot.alpha
            : dot.tone === "shell"
              ? 0.72 + dot.alpha * 0.28
              : 0.4 + dot.alpha * 0.6;
          ctx.globalAlpha = alpha * (1 - spread);
          ctx.fillText(
            palette.dark ? dot.glyph : dot.dayGlyph,
            dot.x + dot.dx * spread,
            dot.y + dot.dy * spread,
          );
        }
        if (t < 1) frame = requestAnimationFrame(draw);
      }
      // Repaint in place without replaying the entrance or changing glyph positions.
      observer = new MutationObserver(() => {
        palette = readPalette();
        sky(stars, palette);
        cancelAnimationFrame(frame);
        draw(performance.now());
      });
      observer.observe(document.documentElement, { attributeFilter: ["class"] });
      draw(start);
    };
    image.src = "/mascot.svg";
    return () => {
      observer?.disconnect();
      image.onload = null;
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className="mascot" aria-hidden="true">
      <canvas ref={dust} width={side * 2} height={side * 2} />
      <canvas ref={canvas} width={side * 2} height={side * 2} />
      <noscript>
        <img src="/mascot.svg" alt="" />
      </noscript>
    </div>
  );
}
