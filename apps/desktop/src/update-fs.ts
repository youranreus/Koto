import * as fs from "node:fs";
import * as promises from "node:fs/promises";
import { createRequire } from "node:module";

// Electron exposes ASAR files as virtual directories with unstable inode numbers.
// Inspect and remove bundles on disk without changing ASAR handling for the app.
const original: typeof fs | undefined = process.versions.electron
  ? createRequire(process.execPath)("original-fs")
  : undefined;
export const bundleFs = original ?? fs;
export const bundleFiles = original?.promises ?? promises;
