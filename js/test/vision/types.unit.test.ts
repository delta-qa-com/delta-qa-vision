import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The settings of the Vision API, at compile time: an unknown setting does not compile, nor a
 * required one left out or `undefined` — the commit, the tag, the branch, the base branch —, nor a
 * check without its name — `tsc`, with the options of the package, on a file that must fail.
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const failing = fileURLToPath(new URL("types/unknown-setting.fail.ts", import.meta.url));

/** The line of each error `tsc` gives on the failing file, from 1, the source it points at, and its text. */
function compileErrors(): { line: number; at: string; text: string }[] {
  const config = ts.getParsedCommandLineOfConfigFile(`${root}tsconfig.json`, { noEmit: true }, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  });
  if (!config) {
    throw new Error("tsconfig.json of the package cannot be read");
  }
  const program = ts.createProgram([failing], { ...config.options, noEmit: true, rootDir: root });
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => {
    if (diagnostic.file?.fileName !== failing || diagnostic.start === undefined) {
      throw new Error(`An error outside the failing file: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
    }
    return {
      line: diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1,
      at: diagnostic.file.text.slice(diagnostic.start, diagnostic.start + (diagnostic.length ?? 0)),
      text: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    };
  });
}

describe("the settings of the Vision API, at compile time", () => {
  it("refuses an unknown setting — of open or of a check, in a literal or held in a variable — a missing id, a commit, tag, branch or base branch left out or undefined, a null commit or branch, saveNewTests, a region that is not a locator, and a check without its name; compiles the others", () => {
    const source = ts.sys.readFile(failing);
    if (source === undefined) {
      throw new Error(`${failing} is missing`);
    }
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
