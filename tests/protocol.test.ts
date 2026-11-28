import { describe, expect, it } from "vitest";
import {
  clientMessageSchema,
  operationId,
  operationReplicaId,
  serverMessageSchema,
} from "../packages/crdt/src/protocol.js";

describe("wire protocol validation", () => {
  it("accepts valid operations and derives the operation identity", () => {
    const parsed = clientMessageSchema.safeParse({
      type: "operation",
      operation: {
        type: "insert",
        elementId: { replicaId: "replica-1", counter: 1 },
        parentId: null,
        value: "\u{1F600}",
      },
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(operationId(parsed.data.operation)).toBe("insert:replica-1:1");
      expect(operationReplicaId(parsed.data.operation)).toBe("replica-1");
    }
  });

  it("rejects malformed and multi-code-point operations", () => {
    const malformed = {
      type: "operation",
      operation: {
        type: "insert",
        elementId: { replicaId: "replica-1", counter: 0 },
        parentId: null,
        value: "AB",
      },
    };

    expect(clientMessageSchema.safeParse(malformed).success).toBe(false);
    expect(
      clientMessageSchema.safeParse({
        type: "operation",
        operation: {
          type: "insert",
          elementId: { replicaId: "replica-1", counter: 1 },
          parentId: null,
          value: "\ud800",
        },
      }).success,
    ).toBe(false);
  });

  it("validates server synchronization messages", () => {
    expect(
      serverMessageSchema.safeParse({
        type: "sync",
        replicaId: "replica-1",
        role: "owner",
        operations: [],
      }).success,
    ).toBe(true);
  });
});
