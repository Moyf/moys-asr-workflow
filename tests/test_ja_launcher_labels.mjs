import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { parse } from "acorn";

const launcher = new URL("../web/launcher/", import.meta.url);

function extractFunction(path, name) {
  const source = readFileSync(new URL(path, launcher), "utf8");
  const node = parse(source, { ecmaVersion: "latest" }).body.find(
    (statement) => statement.type === "FunctionDeclaration" && statement.id?.name === name,
  );
  assert.ok(node, `Missing function ${name}`);
  return source.slice(node.start, node.end);
}

test("Japanese built-in provider and aligner names use the same neutral labels as English", () => {
  const context = vm.createContext({
    state: { lang: "zh", config: {} },
    t: (key) => key,
  });
  vm.runInContext([
    extractFunction("i18n/launcher-labels.js", "isCustomSlotId"),
    extractFunction("i18n/launcher-labels.js", "llmProviderLabel"),
    extractFunction("local/launcher-local-models.js", "alignmentModelLabel"),
  ].join("\n"), context);
  const aligner = { id: "qwen3-forced-aligner-0.6b", label: "Qwen 字词对齐" };
  assert.equal(context.llmProviderLabel("qwen"), "阿里云 Qwen");
  assert.equal(context.alignmentModelLabel(aligner), aligner.label);
  for (const lang of ["en", "ja"]) {
    context.state.lang = lang;
    assert.equal(context.llmProviderLabel("qwen"), "Alibaba Qwen");
    assert.equal(context.llmProviderLabel("zhipu"), "Zhipu Coding Plan");
    assert.equal(context.alignmentModelLabel(aligner), "Qwen3-ForcedAligner 0.6B");
    assert.equal(context.alignmentModelLabel({ id: "firered-asr2-ctc", label: "火红对齐" }), "FireRedASR2");
  }
});
