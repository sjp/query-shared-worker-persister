// @ts-check
import { parseSync, Visitor } from "vite";

/**
 * Every place `source`, the text of an ES module, refers to another module, in
 * the order they appear, with one-based line numbers.
 *
 * `import.meta` isn't a reference to another module. `__require` is the helper
 * the build replaces `require` with in a browser bundle.
 *
 * @type {(source: string) => { description: string; line: number }[]}
 */
export function findModuleReferences(source) {
  const { program, errors } = parseSync("module.js", source);
  if (errors.length > 0) {
    throw new SyntaxError(errors.map((error) => error.codeframe ?? error.message).join("\n"));
  }

  /** @type {{ description: string; line: number }[]} */
  const references = [];
  /** @type {(description: string, node: { start: number }) => void} */
  const report = (description, node) => {
    references.push({ description, line: source.slice(0, node.start).split("\n").length });
  };

  new Visitor({
    ImportDeclaration(node) {
      report("a static import", node);
    },
    ImportExpression(node) {
      report("a dynamic import", node);
    },
    ExportAllDeclaration(node) {
      report("a re-export from another module", node);
    },
    ExportNamedDeclaration(node) {
      if (node.source) {
        report("a re-export from another module", node);
      }
    },
    CallExpression(node) {
      const { callee } = node;
      if (
        callee.type === "Identifier" &&
        (callee.name === "require" || callee.name === "__require")
      ) {
        report("a require call", node);
      }
    },
  }).visit(program);

  return references;
}
