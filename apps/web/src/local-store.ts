import type { Operation } from "../../../packages/crdt/src/index.js";
import { operationId } from "../../../packages/crdt/src/protocol.js";

type StoredOperation = {
  documentId: string;
  key: string;
  operation: Operation;
};

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionResult(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction was aborted"));
  });
}

export class LocalDocumentStore {
  private constructor(private readonly database: IDBDatabase) {}

  public static open(factory: IDBFactory): Promise<LocalDocumentStore> {
    return new Promise((resolve, reject) => {
      const request = factory.open("collabtext", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("operations", {
          keyPath: ["documentId", "key"],
        });
        store.createIndex("documentId", "documentId", { unique: false });
      };
      request.onsuccess = () => resolve(new LocalDocumentStore(request.result));
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open IndexedDB"));
      request.onblocked = () =>
        reject(new Error("IndexedDB is blocked by another CollabText tab"));
    });
  }

  public async loadOperations(documentId: string): Promise<Operation[]> {
    const transaction = this.database.transaction("operations", "readonly");
    const done = transactionResult(transaction);
    const request = transaction
      .objectStore("operations")
      .index("documentId")
      .getAll(IDBKeyRange.only(documentId)) as IDBRequest<StoredOperation[]>;
    const records = await requestResult(request);
    await done;
    return records
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((record) => record.operation);
  }

  public async saveOperations(
    documentId: string,
    operations: readonly Operation[],
  ): Promise<void> {
    if (operations.length === 0) {
      return;
    }

    const transaction = this.database.transaction("operations", "readwrite");
    const done = transactionResult(transaction);
    const store = transaction.objectStore("operations");
    for (const operation of operations) {
      const record: StoredOperation = {
        documentId,
        key: operationId(operation),
        operation,
      };
      store.put(record);
    }
    await done;
  }

  public close(): void {
    this.database.close();
  }
}

export function getReplicaId(documentId: string): string {
  const key = `collabtext:replica:${documentId}`;
  const stored = sessionStorage.getItem(key);
  if (stored !== null) {
    return stored;
  }

  const replicaId = crypto.randomUUID();
  sessionStorage.setItem(key, replicaId);
  return replicaId;
}
