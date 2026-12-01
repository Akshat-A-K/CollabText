import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RgaDocument, type Operation } from "../packages/crdt/src/index.js";
import { LocalDocumentStore } from "../apps/web/src/local-store.js";

let store: LocalDocumentStore;

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("collabtext");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Database deletion was blocked"));
  });
  store = await LocalDocumentStore.open(indexedDB);
});

afterEach(() => {
  store.close();
});

describe("LocalDocumentStore", () => {
  it("persists unique operations per document and restores tombstones", async () => {
    const insert: Operation = {
      type: "insert",
      elementId: { replicaId: "replica-A", counter: 1 },
      parentId: null,
      value: "A",
    };
    const deletion: Operation = {
      type: "delete",
      elementId: insert.elementId,
      operationId: { replicaId: "replica-A", counter: 2 },
    };
    await store.saveOperations("document-A", [insert, deletion, insert]);
    await store.saveOperations("document-B", [insert]);

    const restored = await store.loadOperations("document-A");
    expect(restored).toHaveLength(2);
    const document = new RgaDocument("replica-B");
    for (const operation of restored) {
      document.apply(operation);
    }

    expect(document.toString()).toBe("");
    expect(document.tombstoneCount).toBe(1);
    expect(await store.loadOperations("document-B")).toEqual([insert]);
  });
});
