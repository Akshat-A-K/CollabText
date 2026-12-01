import {
  RgaDocument,
  type ElementId,
  type Operation,
} from "../packages/crdt/src/index.js";

const source = new RgaDocument("replica-A");
const operations: Operation[] = [];
let parentId: ElementId | null = null;
for (let index = 0; index < 100; index++) {
  const operation = source.insert(parentId, String.fromCharCode(97 + (index % 26)));
  operations.push(operation);
  parentId = operation.elementId;
}

const insertedMetadataBytes = source.metadataBytes;
const visibleIds = source.getVisibleElementIds();
for (const elementId of visibleIds.slice(0, 50)) {
  operations.push(source.delete(elementId));
}

const partialReplica = new RgaDocument("replica-B");
for (const operation of operations.slice(0, 100)) {
  partialReplica.apply(operation);
}

const summary = source.getVersionSummary();
const missingOperations = source.getMissingOperations(
  partialReplica.getVersionSummary(),
);
const fullSyncMessage = {
  type: "sync",
  replicaId: "replica-B",
  role: "editor",
  summary,
  operations,
};
const incrementalSyncMessage = {
  ...fullSyncMessage,
  operations: missingOperations,
};
const measureBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

console.log(
  JSON.stringify(
    {
      insertedCharacters: 100,
      tombstones: source.tombstoneCount,
      operationCount: operations.length,
      metadataBytesBeforeDeletes: insertedMetadataBytes,
      metadataBytesAfterDeletes: source.metadataBytes,
      fullSyncBytes: measureBytes(fullSyncMessage),
      incrementalSyncBytes: measureBytes(incrementalSyncMessage),
      missingOperationCount: missingOperations.length,
    },
    null,
    2,
  ),
);
