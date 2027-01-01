// @ts-check
import { describe, expect, it } from "vitest";
import { findModuleReferences } from "./module-references.mjs";

describe("findModuleReferences", () => {
  it.each([
    ["a static import", 'import { a } from "./a.js";'],
    ["a static import", 'import "./a.js";'],
    ["a static import", 'import{a}from"./a.js";'],
    ["a dynamic import", 'await import("./a.js");'],
    ["a dynamic import", "const load = (name) => `${import(name)}`;"],
    ["a re-export from another module", 'export * from "./a.js";'],
    ["a re-export from another module", 'export * as a from "./a.js";'],
    ["a re-export from another module", 'export {\n  a,\n  b as c,\n} from "./a.js";'],
    ["a re-export from another module", 'export {} from "./a.js";'],
    ["a require call", 'const a = require("./a.js");'],
    ["a require call", '__require("./a.js");'],
  ])("reports %s: %s", (description, code) => {
    expect(findModuleReferences(`// A comment.\n\n${code}\n`)).toEqual([{ description, line: 3 }]);
  });

  it("reports every reference in order", () => {
    const source = 'import "a";\nrequire("b");\nexport * from "c";\nimport("d");\n';

    expect(findModuleReferences(source)).toEqual([
      { description: "a static import", line: 1 },
      { description: "a require call", line: 2 },
      { description: "a re-export from another module", line: 3 },
      { description: "a dynamic import", line: 4 },
    ]);
  });

  it.each([
    ["a line comment", '// import "./a.js"; require("./a.js")'],
    ["a block comment", '/*\nimport "./a.js";\nexport * from "./a.js";\n*/'],
    ["a string", 'const text = \'import "./a.js"; require("./a.js")\';'],
    ["a template", 'const text = `\nimport "./a.js";\n${1}\nimport("./a.js")`;'],
    ["a regular expression", "const pattern = /import('a')|require('a')/;"],
    ["a regular expression after a condition", "if (true) /'import(a)/.test('');"],
    ["import.meta", "const url = import.meta.url;"],
    ["a local export", "const a = 1;\nexport { a };\nexport const b = 2;"],
    ["a mention of require", 'const supported = typeof require !== "undefined";'],
  ])("ignores %s", (_name, source) => {
    expect(findModuleReferences(source)).toEqual([]);
  });

  it("throws on source that doesn't parse", () => {
    expect(() => findModuleReferences("const a = (;")).toThrow(SyntaxError);
  });
});
