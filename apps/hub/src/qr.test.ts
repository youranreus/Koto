import { describe, expect, it } from "vitest";
import { encodeQrMatrix, renderQrTerminal } from "./qr.ts";

describe("Terminal QR code encoder (ISO/IEC 18004)", () => {
  it("encodes a koto://enroll URI into a valid QR matrix with finder and timing patterns", () => {
    const uri =
      "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=AbCdEfGhIjKlMnOpQrStUvWxYz123456&role=client";
    const matrix = encodeQrMatrix(uri);

    // QR sizes follow 21 + 4 * (version - 1)
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect((matrix.size - 21) % 4).toBe(0);
    expect(matrix.modules.length).toBe(matrix.size * matrix.size);

    const at = (r: number, c: number): boolean => matrix.modules[r * matrix.size + c] ?? false;

    // Top-left 7x7 finder pattern outer ring is dark, inner ring light, 3x3 center dark
    for (let i = 0; i < 7; i += 1) {
      expect(at(0, i)).toBe(true);
      expect(at(6, i)).toBe(true);
      expect(at(i, 0)).toBe(true);
      expect(at(i, 6)).toBe(true);
    }
    expect(at(1, 1)).toBe(false);
    expect(at(3, 3)).toBe(true);

    // Top-right and bottom-left finder centers are dark
    expect(at(3, matrix.size - 4)).toBe(true);
    expect(at(matrix.size - 4, 3)).toBe(true);

    // Timing patterns alternate dark/light starting with dark at (6, 8) and (8, 6)
    expect(at(6, 8)).toBe(true);
    expect(at(6, 9)).toBe(false);
    expect(at(8, 6)).toBe(true);
    expect(at(9, 6)).toBe(false);

    // Dark module fixed at (4*version + 9, 8) = (size - 8, 8)
    expect(at(matrix.size - 8, 8)).toBe(true);
  });

  it("renders a compact Unicode half-block terminal QR code with quiet zone", () => {
    const uri = "koto://enroll?hub=https%3A%2F%2Fhub.example.com&code=short-code-123&role=machine";
    const rendered = renderQrTerminal(uri);
    const lines = rendered.split("\n");

    expect(lines.length).toBeGreaterThan(10);
    // All lines have equal width
    const width = lines[0]?.length ?? 0;
    expect(width).toBeGreaterThan(20);
    for (const line of lines) {
      expect(line.length).toBe(width);
    }
    // Contains Unicode block drawing characters
    expect(/[▀▄█]/.test(rendered)).toBe(true);
  });
});
