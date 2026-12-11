/**
 * Pure TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1..12)
 * with compact Unicode half-block terminal renderer.
 * Zero external dependencies.
 */

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly modules: readonly boolean[];
}

interface VersionSpec {
  readonly version: number;
  readonly totalCodewords: number;
  readonly eccPerBlock: number;
  readonly group1Blocks: number;
  readonly group1DataCodewords: number;
  readonly group2Blocks: number;
  readonly group2DataCodewords: number;
  readonly alignmentCenters: readonly number[];
}

// ISO/IEC 18004 Table 9 (Error Correction Level L) + Annex E alignment pattern locations
const VERSION_SPECS_L: readonly VersionSpec[] = [
  {
    version: 1,
    totalCodewords: 26,
    eccPerBlock: 7,
    group1Blocks: 1,
    group1DataCodewords: 19,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [],
  },
  {
    version: 2,
    totalCodewords: 44,
    eccPerBlock: 10,
    group1Blocks: 1,
    group1DataCodewords: 34,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 18],
  },
  {
    version: 3,
    totalCodewords: 70,
    eccPerBlock: 15,
    group1Blocks: 1,
    group1DataCodewords: 55,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 22],
  },
  {
    version: 4,
    totalCodewords: 100,
    eccPerBlock: 20,
    group1Blocks: 1,
    group1DataCodewords: 80,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 26],
  },
  {
    version: 5,
    totalCodewords: 134,
    eccPerBlock: 26,
    group1Blocks: 1,
    group1DataCodewords: 108,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 30],
  },
  {
    version: 6,
    totalCodewords: 172,
    eccPerBlock: 18,
    group1Blocks: 2,
    group1DataCodewords: 68,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 34],
  },
  {
    version: 7,
    totalCodewords: 196,
    eccPerBlock: 20,
    group1Blocks: 2,
    group1DataCodewords: 78,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 22, 38],
  },
  {
    version: 8,
    totalCodewords: 242,
    eccPerBlock: 24,
    group1Blocks: 2,
    group1DataCodewords: 97,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 24, 42],
  },
  {
    version: 9,
    totalCodewords: 292,
    eccPerBlock: 30,
    group1Blocks: 2,
    group1DataCodewords: 116,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 26, 46],
  },
  {
    version: 10,
    totalCodewords: 346,
    eccPerBlock: 18,
    group1Blocks: 2,
    group1DataCodewords: 68,
    group2Blocks: 2,
    group2DataCodewords: 69,
    alignmentCenters: [6, 28, 50],
  },
  {
    version: 11,
    totalCodewords: 404,
    eccPerBlock: 20,
    group1Blocks: 4,
    group1DataCodewords: 81,
    group2Blocks: 0,
    group2DataCodewords: 0,
    alignmentCenters: [6, 30, 54],
  },
  {
    version: 12,
    totalCodewords: 466,
    eccPerBlock: 24,
    group1Blocks: 2,
    group1DataCodewords: 92,
    group2Blocks: 2,
    group2DataCodewords: 93,
    alignmentCenters: [6, 32, 58],
  },
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if ((x & 0x100) !== 0) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function buildReedSolomonGenerator(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomonEcc(data: Uint8Array, eccLen: number): Uint8Array {
  const generator = buildReedSolomonGenerator(eccLen);
  const remainder = new Uint8Array(eccLen);
  for (const byte of data) {
    const factor = byte ^ (remainder[0] ?? 0);
    for (let i = 0; i < eccLen - 1; i += 1) {
      remainder[i] = remainder[i + 1] ?? 0;
    }
    remainder[eccLen - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < eccLen; i += 1) {
        remainder[i] = (remainder[i] ?? 0) ^ gfMul(generator[i + 1] ?? 0, factor);
      }
    }
  }
  return remainder;
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS_L) {
    const dataCodewords =
      spec.group1Blocks * spec.group1DataCodewords + spec.group2Blocks * spec.group2DataCodewords;
    const countBits = spec.version <= 9 ? 8 : 16;
    const headerBits = 4 + countBits;
    const capacityBytes = Math.floor((dataCodewords * 8 - headerBits) / 8);
    if (byteLength <= capacityBytes) {
      return spec;
    }
  }
  throw new Error(
    `QR payload length ${byteLength} bytes exceeds supported capacity (max 367 bytes)`,
  );
}

function encodeDataCodewords(payload: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCodewords =
    spec.group1Blocks * spec.group1DataCodewords + spec.group2Blocks * spec.group2DataCodewords;
  const totalDataBits = totalDataCodewords * 8;
  const bits: number[] = [];

  const pushBits = (value: number, bitCount: number): void => {
    for (let i = bitCount - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode (0100)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1-9, 16 bits for versions 10-26)
  pushBits(payload.length, spec.version <= 9 ? 8 : 16);
  for (const byte of payload) {
    pushBits(byte, 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | (bits[i + j] ?? 0);
    }
    out[byteIdx] = byte;
    byteIdx += 1;
  }

  // Pad codewords alternating 0xEC, 0x11
  let toggle = true;
  while (byteIdx < totalDataCodewords) {
    out[byteIdx] = toggle ? 0xec : 0x11;
    toggle = !toggle;
    byteIdx += 1;
  }

  return out;
}

function buildFinalCodewords(dataCodewords: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.group1DataCodewords);
    offset += spec.group1DataCodewords;
    dataBlocks.push(block);
    eccBlocks.push(computeReedSolomonEcc(block, spec.eccPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.group2DataCodewords);
    offset += spec.group2DataCodewords;
    dataBlocks.push(block);
    eccBlocks.push(computeReedSolomonEcc(block, spec.eccPerBlock));
  }

  const maxDataLen = Math.max(spec.group1DataCodewords, spec.group2DataCodewords);
  const interleaved = new Uint8Array(spec.totalCodewords);
  let outIdx = 0;

  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        interleaved[outIdx] = block[i] ?? 0;
        outIdx += 1;
      }
    }
  }
  for (let i = 0; i < spec.eccPerBlock; i += 1) {
    for (const block of eccBlocks) {
      interleaved[outIdx] = block[i] ?? 0;
      outIdx += 1;
    }
  }

  return interleaved;
}

function computeFormatBits(eccLevelBits: number, maskId: number): number {
  const data = (eccLevelBits << 3) | maskId;
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i -= 1) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function maskPredicate(maskId: number, row: number, col: number): boolean {
  switch (maskId) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function computePenaltyScore(modules: readonly boolean[], size: number): number {
  const at = (r: number, c: number): boolean => modules[r * size + c] ?? false;
  let penalty = 0;

  // Rule 1: adjacent modules in row/column with same color (5+ in a row)
  for (let r = 0; r < size; r += 1) {
    let runColor = at(r, 0);
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      const color = at(r, c);
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) {
          penalty += 3 + (runLen - 5);
        }
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) {
      penalty += 3 + (runLen - 5);
    }
  }

  for (let c = 0; c < size; c += 1) {
    let runColor = at(0, c);
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      const color = at(r, c);
      if (color === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) {
          penalty += 3 + (runLen - 5);
        }
        runColor = color;
        runLen = 1;
      }
    }
    if (runLen >= 5) {
      penalty += 3 + (runLen - 5);
    }
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = at(r, c);
      if (color === at(r, c + 1) && color === at(r + 1, c) && color === at(r + 1, c + 1)) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark module ratio balance
  let darkCount = 0;
  for (const m of modules) {
    if (m) {
      darkCount += 1;
    }
  }
  const percent = (darkCount * 100) / (size * size);
  const deviation = Math.floor(Math.abs(percent - 50) / 5);
  penalty += deviation * 10;

  return penalty;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const payload = Buffer.from(text, "utf8");
  const spec = selectVersion(payload.length);
  const size = 21 + 4 * (spec.version - 1);
  const dataCodewords = encodeDataCodewords(payload, spec);
  const finalCodewords = buildFinalCodewords(dataCodewords, spec);

  const baseModules = new Array<boolean>(size * size).fill(false);
  const isFunction = new Array<boolean>(size * size).fill(false);

  const setFunctionModule = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || r >= size || c < 0 || c >= size) {
      return;
    }
    const idx = r * size + c;
    baseModules[idx] = dark;
    isFunction[idx] = true;
  };

  // Finder patterns + 1-module separators
  const placeFinder = (top: number, left: number): void => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) {
          continue;
        }
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = dist !== 2 && dist !== 4;
        setFunctionModule(r, c, dark);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns (versions >= 2)
  for (const rCenter of spec.alignmentCenters) {
    for (const cCenter of spec.alignmentCenters) {
      const overlapsTopLeft = rCenter <= 8 && cCenter <= 8;
      const overlapsTopRight = rCenter <= 8 && cCenter >= size - 9;
      const overlapsBottomLeft = rCenter >= size - 9 && cCenter <= 8;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunctionModule(rCenter + dr, cCenter + dc, dist !== 1);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }

  // Fixed dark module
  setFunctionModule(size - 8, 8, true);

  // Reserve format info modules
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunctionModule(8, i, false);
      setFunctionModule(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunctionModule(8, i, false);
  }
  for (let i = size - 7; i < size; i += 1) {
    setFunctionModule(i, 8, false);
  }

  // Version info modules (versions >= 7)
  if (spec.version >= 7) {
    const versionBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((versionBits >>> i) & 1) !== 0;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunctionModule(a, b, bit);
      setFunctionModule(b, a, bit);
    }
  }

  // Place data + ECC bits in standard zig-zag order
  const totalBits = finalCodewords.length * 8;
  let bitIndex = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let delta = 0; delta < 2; delta += 1) {
        const col = rightCol - delta;
        const idx = row * size + col;
        if (isFunction[idx]) {
          continue;
        }
        let bit = false;
        if (bitIndex < totalBits) {
          const byte = finalCodewords[bitIndex >>> 3] ?? 0;
          bit = ((byte >>> (7 - (bitIndex & 7))) & 1) !== 0;
          bitIndex += 1;
        }
        baseModules[idx] = bit;
      }
    }
    upward = !upward;
  }

  const writeFormatInfo = (modules: boolean[], maskId: number): void => {
    // ECC Level L indicator bits = 01
    const formatBits = computeFormatBits(0b01, maskId);
    const bit = (i: number): boolean => ((formatBits >>> i) & 1) !== 0;

    // Copy 1: around top-left finder
    for (let i = 0; i <= 5; i += 1) {
      modules[8 * size + i] = bit(14 - i);
    }
    modules[8 * size + 7] = bit(8);
    modules[8 * size + 8] = bit(7);
    modules[7 * size + 8] = bit(6);
    for (let i = 0; i <= 5; i += 1) {
      modules[(5 - i) * size + 8] = bit(5 - i);
    }

    // Copy 2: bottom-left & top-right
    for (let i = 0; i <= 6; i += 1) {
      modules[(size - 1 - i) * size + 8] = bit(14 - i);
    }
    for (let i = 0; i <= 7; i += 1) {
      modules[8 * size + (size - 8 + i)] = bit(7 - i);
    }
  };

  // Evaluate all 8 masks and choose lowest penalty
  let bestModules: boolean[] = baseModules;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let maskId = 0; maskId < 8; maskId += 1) {
    const candidate = baseModules.slice();
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c;
        if (!isFunction[idx] && maskPredicate(maskId, r, c)) {
          candidate[idx] = !candidate[idx];
        }
      }
    }
    writeFormatInfo(candidate, maskId);
    const penalty = computePenaltyScore(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    modules: bestModules,
  };
}

/**
 * Renders a QR code for terminal display using Unicode half-block characters
 * (packing 2 module rows per terminal line) with a 2-module quiet zone.
 */
export function renderQrTerminal(text: string, quietZone = 2): string {
  const { size, modules } = encodeQrMatrix(text);
  const total = size + quietZone * 2;
  const isDark = (r: number, c: number): boolean => {
    const mr = r - quietZone;
    const mc = c - quietZone;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) {
      return false;
    }
    return modules[mr * size + mc] ?? false;
  };

  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = "";
    for (let c = 0; c < total; c += 1) {
      // Invert for light background contrast: dark module = dark cell, quiet zone = bright cell
      const top = isDark(r, c);
      const bottom = r + 1 < total ? isDark(r + 1, c) : false;
      if (top && bottom) {
        line += " ";
      } else if (top && !bottom) {
        line += "▄";
      } else if (!top && bottom) {
        line += "▀";
      } else {
        line += "█";
      }
    }
    lines.push(line);
  }
  return lines.join("\n");
}
