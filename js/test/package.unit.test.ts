import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
  exports: Record<string, { import: { types: string; default: string }; require: { types: string; default: string } }>;
  bin: Record<string, string>;
  engines: { node: string };
  peerDependencies: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional: boolean }>;
  devDependencies: Record<string, string>;
  dependencies?: Record<string, string>;
  files: string[];
};
const ci = parse(readFileSync(new URL("../.github/workflows/ci.yml", root), "utf8")) as {
  jobs: Record<string, { strategy?: { matrix?: { node: string[]; playwright: string[] } } }>;
};
const workflow = ci.jobs["js"]?.strategy?.matrix;
const matrix = workflow === undefined ? undefined : { NODE_VERSION: workflow.node, PLAYWRIGHT_MINOR: workflow.playwright };

describe("the package", () => {
  it("exports the Vision API, its Playwright fixture, and the entry of each adapter, each in ESM and CommonJS, from a source file", () => {
    expect(Object.keys(pkg.exports)).toEqual([".", "./fixture", "./puppeteer", "./selenium-webdriver", "./webdriverio", "./cypress", "./cypress/plugin", "./testcafe"]);
    const sources: Record<string, string> = {
      ".": "index",
      "./fixture": "fixture",
      "./puppeteer": "puppeteer",
      "./selenium-webdriver": "selenium-webdriver",
      "./webdriverio": "webdriverio",
      "./cypress": "cypress",
      "./cypress/plugin": "cypress-plugin",
      "./testcafe": "testcafe",
    };
    for (const [entry, target] of Object.entries(pkg.exports)) {
      const source = sources[entry];
      expect(target, entry).toEqual({
        import: { types: `./dist/esm/${source}.d.ts`, default: `./dist/esm/${source}.js` },
        require: { types: `./dist/cjs/${source}.d.ts`, default: `./dist/cjs/${source}.js` },
      });
      expect(existsSync(new URL(`src/${source}.ts`, root)), `src/${source}.ts`).toBe(true);
    }
  });

  it("declares one command, `wait` for the last step of a CI — what `npx @delta-qa/vision` runs —, built from a source file that starts as a script", () => {
    expect(pkg.bin).toEqual({ "delta-qa-vision": "dist/esm/bin.js" });
    const source = readFileSync(new URL("src/bin.ts", root), "utf8");
    expect(source.startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  it("ships its builds, its license and its notice, each present — the migration guide lives on the website", () => {
    expect(pkg.files).toEqual(["dist", "LICENSE", "NOTICE"]);
    for (const file of pkg.files.slice(1)) {
      expect(existsSync(new URL(file, root)), file).toBe(true);
    }
  });

  it("has Playwright as an optional peer dependency — a Puppeteer script installs no Playwright —, and no dependency of its own", () => {
    expect(Object.keys(pkg.peerDependencies)).toEqual(["@playwright/test"]);
    expect(pkg.peerDependenciesMeta).toEqual({ "@playwright/test": { optional: true } });
    expect(pkg.dependencies).toBeUndefined();
  });

  it("has entries of adapters that name no other framework: a Puppeteer or Selenium test needs no Playwright, not even its types", () => {
    const reached = new Set<string>();
    const visit = (file: string): void => {
      if (reached.has(file)) {
        return;
      }
      reached.add(file);
      const source = readFileSync(new URL(`src/${file}`, root), "utf8");
      expect(source, file).not.toMatch(/from "(@playwright\/test|playwright)"/);
      for (const [, relative] of source.matchAll(/from "(\.{1,2}\/[^"]+)\.js"/g)) {
        visit(new URL(`${relative}.ts`, new URL(`src/${file}`, root)).pathname.split("/src/").at(-1) as string);
      }
    };
    for (const entry of ["puppeteer.ts", "selenium-webdriver.ts", "webdriverio.ts", "cypress.ts", "cypress-plugin.ts", "testcafe.ts"]) {
      reached.clear();
      visit(entry);
      expect(reached.size, entry).toBeGreaterThan(5);
    }
  });

  it("has a core that names no test framework: an adapter alone does (src/adapters/)", () => {
    const files = readdirSync(new URL("src/core", root), { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".ts") && !file.startsWith("generated"),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(new URL(`src/core/${file}`, root), "utf8");
      expect(source, file).not.toMatch(/from "(@playwright\/test|playwright|puppeteer|cypress|webdriverio|selenium-webdriver)/);
      expect(source, file).not.toMatch(/\.\.\/adapters\//);
    }
  });

  it("asks for no server root nor workspace: the environment gives the server, the key its workspace", () => {
    const files = readdirSync(new URL("src", root), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
    for (const file of files) {
      const source = readFileSync(new URL(`src/${file}`, root), "utf8");
      expect(source, file).not.toMatch(/workspaceId|baseUrl/);
    }
  });
});

describe("the test matrix of .github/workflows/ci.yml", () => {
  it("crosses three Node LTS lines with the three last minors of Playwright", () => {
    expect(matrix?.NODE_VERSION).toHaveLength(3);
    expect(matrix?.PLAYWRIGHT_MINOR).toHaveLength(3);
  });

  it("has the lowest Node of the matrix as the engine, and each Node line even (an LTS)", () => {
    const lines = (matrix?.NODE_VERSION ?? []).map(Number);
    expect(pkg.engines.node).toBe(`>=${Math.min(...lines)}`);
    for (const line of lines) {
      expect(line % 2, `Node ${line}`).toBe(0);
    }
  });

  it("has consecutive Playwright minors: the lowest is the peer range's floor, the highest the one the tests install", () => {
    const minors = (matrix?.PLAYWRIGHT_MINOR ?? []).map((minor) => Number(minor.split(".")[1]));
    const [lowest, , highest] = minors;
    expect(minors).toEqual([lowest, (lowest ?? 0) + 1, (lowest ?? 0) + 2]);
    expect(pkg.peerDependencies["@playwright/test"]).toBe(`^1.${lowest}.0`);
    expect(pkg.devDependencies["@playwright/test"]).toMatch(new RegExp(`^1\\.${highest}\\.\\d+$`));
  });

  it("is played with a Playwright inside the peer range", () => {
    const installed = (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;
    const [major, minor] = installed.split(".").map(Number);
    const floor = Number(pkg.peerDependencies["@playwright/test"]?.split(".")[1]);

    expect(major, installed).toBe(1);
    expect(minor, installed).toBeGreaterThanOrEqual(floor);
  });
});
