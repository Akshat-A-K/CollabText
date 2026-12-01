export type ReplicaId = string;

export type ElementId = {
  replicaId: ReplicaId;
  counter: number;
};

export type InsertOperation = {
  type: "insert";
  elementId: ElementId;
  parentId: ElementId | null;
  value: string;
};

export type DeleteOperation = {
  type: "delete";
  elementId: ElementId;
  operationId?: ElementId;
};

export type Operation = InsertOperation | DeleteOperation;

export type ReplicaSequence = {
  contiguousPrefix: number;
  additional: number[];
};

export type VersionSummary = Record<ReplicaId, ReplicaSequence>;

type Element = InsertOperation & {
  deleted: boolean;
};

const rootKey = "HEAD";

function idKey(id: ElementId | null): string {
  return id === null ? rootKey : `${id.replicaId}:${id.counter}`;
}

function compareIds(left: ElementId, right: ElementId): number {
  const counterOrder = right.counter - left.counter;
  return counterOrder !== 0
    ? counterOrder
    : left.replicaId.localeCompare(right.replicaId);
}

export function isSingleUnicodeCodePoint(value: string): boolean {
  const characters = [...value];
  if (characters.length !== 1) {
    return false;
  }
  const codePoint = characters[0]?.codePointAt(0);
  return codePoint !== undefined && (codePoint < 0xd800 || codePoint > 0xdfff);
}

export class RgaDocument {
  private elements = new Map<string, Element>();
  private children = new Map<string, ElementId[]>();
  private deletedBeforeInsert = new Set<string>();
  private operations = new Map<string, Operation>();
  private nextCounter = 1;

  public constructor(public replicaId: ReplicaId) {}

  public insert(parentId: ElementId | null, value: string): InsertOperation {
    if (!isSingleUnicodeCodePoint(value)) {
      throw new Error("RGA insert currently accepts exactly one Unicode code point");
    }

    const operation: InsertOperation = {
      type: "insert",
      elementId: { replicaId: this.replicaId, counter: this.nextCounter++ },
      parentId,
      value,
    };
    this.apply(operation);
    return operation;
  }

  public delete(elementId: ElementId): DeleteOperation {
    const operation: DeleteOperation = {
      type: "delete",
      elementId,
      operationId: {
        replicaId: this.replicaId,
        counter: this.nextCounter++,
      },
    };
    this.apply(operation);
    return operation;
  }

  public apply(operation: Operation): boolean {
    const operationKey = this.operationKey(operation);
    if (this.operations.has(operationKey)) {
      return false;
    }

    this.operations.set(operationKey, operation);
    const operationId = this.operationId(operation);
    if (operationId.counter >= this.nextCounter) {
      this.nextCounter = operationId.counter + 1;
    }
    if (operation.type === "delete") {
      return this.applyDelete(operation.elementId);
    }

    return this.applyInsert(operation);
  }

  public toString(): string {
    return this.linearizedElements()
      .filter((element) => !element.deleted)
      .map((element) => element.value)
      .join("");
  }

  public get elementCount(): number {
    return this.elements.size;
  }

  public get tombstoneCount(): number {
    return [...this.elements.values()].filter((element) => element.deleted)
      .length;
  }

  public get metadataBytes(): number {
    const metadata = {
      elements: [...this.elements.values()].map((element) => ({
        elementId: element.elementId,
        parentId: element.parentId,
        deleted: element.deleted,
      })),
      operationIds: [...this.operations.keys()].sort(),
    };
    return new TextEncoder().encode(JSON.stringify(metadata)).length;
  }

  public getVisibleElementIds(): ElementId[] {
    return this.linearizedElements()
      .filter((element) => !element.deleted)
      .map((element) => element.elementId);
  }

  public hasOperation(operationId: ElementId): boolean {
    return (
      this.operations.has(`insert:${idKey(operationId)}`) ||
      this.operations.has(`delete:${idKey(operationId)}`)
    );
  }

  public getVersionSummary(): VersionSummary {
    const countersByReplica = new Map<ReplicaId, number[]>();
    for (const operation of this.operations.values()) {
      const operationId = this.operationId(operation);
      const counters = countersByReplica.get(operationId.replicaId) ?? [];
      counters.push(operationId.counter);
      countersByReplica.set(operationId.replicaId, counters);
    }

    const summary: VersionSummary = {};
    for (const [replicaId, counters] of countersByReplica) {
      const uniqueCounters = [...new Set(counters)].sort((left, right) => left - right);
      let contiguousPrefix = 0;
      while (uniqueCounters.includes(contiguousPrefix + 1)) {
        contiguousPrefix++;
      }

      summary[replicaId] = {
        contiguousPrefix,
        additional: uniqueCounters.filter((counter) => counter > contiguousPrefix),
      };
    }
    return summary;
  }

  public getMissingOperations(summary: VersionSummary): Operation[] {
    return [...this.operations.values()].filter(
      (operation) => !this.summaryContains(summary, this.operationId(operation)),
    );
  }

  private operationId(operation: Operation): ElementId {
    return operation.type === "insert"
      ? operation.elementId
      : (operation.operationId ?? operation.elementId);
  }

  private operationKey(operation: Operation): string {
    return `${operation.type}:${idKey(this.operationId(operation))}`;
  }

  private summaryContains(summary: VersionSummary, operationId: ElementId): boolean {
    const replicaSummary = summary[operationId.replicaId];
    if (replicaSummary === undefined) {
      return false;
    }

    return (
      operationId.counter <= replicaSummary.contiguousPrefix ||
      replicaSummary.additional.includes(operationId.counter)
    );
  }

  private applyInsert(operation: InsertOperation): boolean {
    const key = idKey(operation.elementId);
    if (this.elements.has(key)) {
      return false;
    }

    const element: Element = {
      ...operation,
      deleted: this.deletedBeforeInsert.has(key),
    };
    this.elements.set(key, element);

    const parentKey = idKey(operation.parentId);
    const siblings = this.children.get(parentKey) ?? [];
    siblings.push(operation.elementId);
    siblings.sort(compareIds);
    this.children.set(parentKey, siblings);
    return true;
  }

  private applyDelete(elementId: ElementId): boolean {
    const key = idKey(elementId);
    const element = this.elements.get(key);

    if (element === undefined) {
      const wasAlreadyPending = this.deletedBeforeInsert.has(key);
      this.deletedBeforeInsert.add(key);
      return !wasAlreadyPending;
    }

    if (element.deleted) {
      return false;
    }

    element.deleted = true;
    return true;
  }

  private linearizedElements(): Element[] {
    const result: Element[] = [];

    const visit = (parentId: ElementId | null): void => {
      for (const childId of this.children.get(idKey(parentId)) ?? []) {
        const child = this.elements.get(idKey(childId));
        if (child === undefined) {
          continue;
        }

        result.push(child);
        visit(child.elementId);
      }
    };

    visit(null);
    return result;
  }
}
