import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The settings of the Vision API, at compile time: an unknown setting does not compile, nor a
 * required one left out or `undefined` — the commit, the tag, the branch, the base branch —, nor a
 * check without its name — `tsc`, with the options of the package, on a file that must fail.
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const failing = fileURLToPath(new URL("types/unknown-setting.fail.ts", import.meta.url));
const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin/tsc");

/** The line of each error `tsc` gives on the failing file, from 1, the word it points at, and its text. */
function compileErrors(): { line: number; at: string; text: string }[] {
  // A project of the failing file alone, with the options of the package's tsconfig.json.
  const dir = mkdtempSync(join(tmpdir(), "delta-qa-vision-types-"));
  try {
    const project = join(dir, "tsconfig.json");
    writeFileSync(
      project,
      JSON.stringify({
        extends: join(root, "tsconfig.json"),
        compilerOptions: { noEmit: true, rootDir: root, typeRoots: [join(root, "node_modules/@types")] },
        files: [failing],
        include: [],
      }),
    );
    const run = spawnSync(process.execPath, [tsc, "-p", project, "--pretty", "false"], { cwd: root, encoding: "utf8" });
    if (run.error !== undefined) {
      throw run.error;
    }
    return parseErrors(`${run.stdout}${run.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `file(line,column): error TSn: text`, the lines of its chain indented below it. */
function parseErrors(output: string): { line: number; at: string; text: string }[] {
  const lines = readFileSync(failing, "utf8").split("\n");
  const errors: { line: number; at: string; text: string }[] = [];
  for (const text of output.split("\n").filter((text) => text.trim() !== "")) {
    const error = /^(.+)\((\d+),(\d+)\): error TS\d+: (.*)$/.exec(text);
    if (error === null) {
      const last = errors.at(-1);
      if (last === undefined || !/^\s/.test(text)) {
        throw new Error(`tsc says what is not an error of the failing file: ${text}`);
      }
      last.text += `\n${text}`;
      continue;
    }
    const [, file, line, column, message] = error as unknown as [string, string, string, string, string];
    if (resolve(root, file) !== failing) {
      throw new Error(`An error outside the failing file: ${text}`);
    }
    const source = lines[Number(line) - 1] ?? "";
    errors.push({ line: Number(line), at: /^[\w$]*/.exec(source.slice(Number(column) - 1))?.[0] ?? "", text: message });
  }
  return errors;
}

describe("the settings of the Vision API, at compile time", () => {
  it("refuses an unknown setting — of open or of a check, in a literal or held in a variable — a missing id, a commit, tag, branch or base branch left out or undefined, a null commit or branch, saveNewTests, a region that is not a locator, and a check without its name; compiles the others", () => {
    const source = readFileSync(failing, "utf8");
    const marked = source
      .split("\n")
      .map((text, index) => ({ line: index + 1, what: /\/\/ error: (\w+)$/.exec(text)?.[1] }))
      .filter((mark) => mark.what !== undefined);
    expect(marked.map((mark) => mark.what)).toEqual([
      "matchLevel", "saveNewTests", "held", "id",
      "commit", "commitNull", "commitUndefined", "tag", "tagUndefined", "branch", "branchNull", "branchUndefined", "baseBranch",
      "check", "ignoreRegions", "region",
    ]);

    const errors = compileErrors();

    expect([...new Set(errors.map((error) => error.line))]).toEqual(marked.map((mark) => mark.line));
    const at = (what: string) => errors.find((error) => error.line === marked.find((mark) => mark.what === what)?.line);
    expect(at("matchLevel")?.at).toBe("matchLevel");
    expect(at("saveNewTests")?.at).toBe("saveNewTests");
    expect(at("held")?.text).toContain("Types of property 'baselineEnvName' are incompatible");
    expect(at("id")?.text).toContain("Property 'id' is missing");
    for (const required of ["commit", "tag", "branch", "baseBranch"]) {
      expect(at(required)?.text).toContain(`Property '${required}' is missing`);
    }
    expect(at("commitNull")?.text).toContain("Type 'null' is not assignable to type 'string'");
    expect(at("commitUndefined")?.text).toContain("Type 'undefined' is not assignable to type 'string'");
    expect(at("branchNull")?.text).toContain("Type 'null' is not assignable to type 'string'");
    expect(at("branchUndefined")?.text).toContain("Type 'undefined' is not assignable to type 'string'");
    expect(at("tagUndefined")?.text).toContain("Type 'undefined' is not assignable to type 'string | null'");
    expect(at("check")?.text).toContain("Expected 1-2 arguments, but got 0");
    expect(at("ignoreRegions")?.at).toBe("ignoreRegions");
    expect(at("region")?.at).toBe("region");
  }, 60_000);
});
