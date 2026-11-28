import { describe, expect, it } from "vitest";
import { RgaDocument } from "../packages/crdt/src/index.js";
import { applyTextChange } from "../apps/web/src/edit.js";

function documentWithText(text: string): RgaDocument {
  const document = new RgaDocument("A");
  let parentId = null;
  for (const value of text) {
    parentId = document.insert(parentId, value).elementId;
  }
  return document;
}

describe("applyTextChange", () => {
  it("inserts in the middle without moving existing text", () => {
    const document = documentWithText("abc");

    const operations = applyTextChange(document, "axbc");

    expect(operations).toHaveLength(1);
    expect(document.toString()).toBe("axbc");
  });

  it("inserts at the beginning and deletes a selected range", () => {
    const document = documentWithText("abc");
    applyTextChange(document, "zabc");

    const operations = applyTextChange(document, "zac");

    expect(operations).toHaveLength(1);
    expect(document.toString()).toBe("zac");
  });

  it("replaces text containing surrogate-pair characters", () => {
    const document = documentWithText("hi");

    applyTextChange(document, "h\u{1F600}");

    expect(document.toString()).toBe("h\u{1F600}");
  });
});
