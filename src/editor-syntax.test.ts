import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { rowNode } from "../editor/diff-rows";

test("TypeScript diff lines highlight syntax and preserve changed-word marks", () => {
  GlobalRegistrator.register();
  try {
    const row = rowNode(
      { kind: "add", old: null, new: 1, text: 'const value = "hello";' },
      () => true,
      [[6, 11]],
      "example.ts",
    );
    assert.equal(row.querySelector(".code")?.textContent, 'const value = "hello";');
    assert.equal(row.querySelector(".hljs-keyword")?.textContent, "const");
    assert.equal(row.querySelector(".hljs-string")?.textContent, '"hello"');
    assert.equal(row.querySelector(".word")?.textContent, "value");
    assert.ok(row.querySelector("button.plus"));
  } finally {
    GlobalRegistrator.unregister();
  }
});

test("unknown file types remain plain text", () => {
  GlobalRegistrator.register();
  try {
    const row = rowNode(
      { kind: "add", old: null, new: 1, text: "<unsafe>" },
      () => true,
      undefined,
      "file.unknown",
    );
    assert.equal(row.querySelector(".code")?.textContent, "<unsafe>");
    assert.equal(row.querySelector(".hljs-keyword"), null);
  } finally {
    GlobalRegistrator.unregister();
  }
});
