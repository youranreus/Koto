import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface PackageManifest {
  name: string;
  private?: boolean;
  engines?: { node?: string };
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readJson<T>(relativePath: string): T {
  const fullPath = resolve(repoRoot, relativePath);
  return JSON.parse(readFileSync(fullPath, "utf8")) as T;
}

function listWorkspaceDirs(group: "apps" | "packages"): string[] {
  return readdirSync(resolve(repoRoot, group), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${group}/${entry.name}`)
    .sort();
}

function getWorkspaceDependencies(manifest: PackageManifest): string[] {
  const allDeps = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  };
  return Object.entries(allDeps)
    .filter(([, version]) => version.startsWith("workspace:"))
    .map(([name]) => name)
    .sort();
}

describe("monorepo workspace boundaries (ADR-0007)", () => {
  it("locks Node.js >= 26.0.0 and pnpm@12.x at the repository root", () => {
    const rootPkg = readJson<PackageManifest>("package.json");
    expect(rootPkg.private).toBe(true);
    expect(rootPkg.engines?.node).toBe(">=26.0.0");
    expect(rootPkg.packageManager).toMatch(/^pnpm@12\./);
  });

  it("contains only the sanctioned apps and packages with private: true", () => {
    const appDirs = listWorkspaceDirs("apps");
    const packageDirs = listWorkspaceDirs("packages");

    expect(appDirs).toEqual([
      "apps/desktop",
      "apps/hub",
      "apps/machine",
      "apps/pa",
      "apps/website",
    ]);
    expect(packageDirs).toEqual([
      "packages/client-core",
      "packages/design",
      "packages/design-tokens",
      "packages/diff-web",
      "packages/protocol",
      "packages/transport",
    ]);

    for (const dir of [...appDirs, ...packageDirs]) {
      const manifest = readJson<PackageManifest>(`${dir}/package.json`);
      expect(manifest.private, `${dir} must be private: true`).toBe(true);
    }
  });

  it("enforces strict unidirectional workspace dependencies with no cycles", () => {
    const allowedDeps: Record<string, string[]> = {
      "@koto/design-tokens": [],
      "@koto/protocol": [],
      "@koto/website": ["@koto/design-tokens"],
      "@koto/diff-web": ["@koto/design-tokens"],
      "@koto/transport": ["@koto/protocol"],
      "@koto/client-core": ["@koto/protocol", "@koto/transport"],
      "@koto/design": ["@koto/design-tokens"],
      "@koto/desktop": [
        "@koto/client-core",
        "@koto/design",
        "@koto/design-tokens",
        "@koto/diff-web",
        "@koto/protocol",
      ],
      "@koto/hub": ["@koto/protocol", "@koto/transport"],
      "@koto/pa": ["@koto/protocol", "@koto/transport"],
      "@koto/machine": ["@koto/protocol", "@koto/transport"],
    };

    const allDirs = [...listWorkspaceDirs("apps"), ...listWorkspaceDirs("packages")];
    const graph = new Map<string, string[]>();

    for (const dir of allDirs) {
      const manifest = readJson<PackageManifest>(`${dir}/package.json`);
      const wsDeps = getWorkspaceDependencies(manifest);
      expect(wsDeps, `${manifest.name} dependencies`).toEqual(allowedDeps[manifest.name]);
      graph.set(manifest.name, wsDeps);
    }

    // Verify DAG (no cycles)
    const visiting = new Set<string>();
    const visited = new Set<string>();

    function visit(node: string): void {
      if (visited.has(node)) {
        return;
      }
      if (visiting.has(node)) {
        throw new Error(`Circular dependency detected at ${node}`);
      }
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    }

    for (const pkgName of graph.keys()) {
      visit(pkgName);
    }
  });
});
