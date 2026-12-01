import { z } from "zod";
import {
  isSingleUnicodeCodePoint,
  type Operation,
} from "./index.js";

const replicaSequenceSchema = z
  .object({
    contiguousPrefix: z.number().int().nonnegative(),
    additional: z.array(z.number().int().positive()),
  })
  .strict();

const versionSummarySchema = z.record(
  z.string().min(1).max(128),
  replicaSequenceSchema,
);

const elementIdSchema = z
  .object({
    replicaId: z.string().min(1).max(128),
    counter: z.number().int().positive(),
  })
  .strict();

const insertOperationSchema = z
  .object({
    type: z.literal("insert"),
    elementId: elementIdSchema,
    parentId: elementIdSchema.nullable(),
    value: z.string().refine(isSingleUnicodeCodePoint),
  })
  .strict();

const deleteOperationSchema = z
  .object({
    type: z.literal("delete"),
    elementId: elementIdSchema,
    operationId: elementIdSchema.optional(),
  })
  .strict();

export const operationSchema = z.discriminatedUnion("type", [
  insertOperationSchema,
  deleteOperationSchema,
]);

export const clientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("sync"),
      replicaId: z.string().uuid(),
      summary: versionSummarySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("operation"),
      operation: operationSchema,
    })
    .strict(),
]);

export const serverMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("sync"),
      replicaId: z.string().uuid(),
      role: z.enum(["owner", "editor", "viewer"]),
      summary: versionSummarySchema,
      operations: z.array(operationSchema),
    })
    .strict(),
  z
    .object({
      type: z.literal("operation"),
      operation: operationSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      code: z.string(),
    })
    .strict(),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;

export function operationId(operation: Operation): string {
  const id =
    operation.type === "insert"
      ? operation.elementId
      : (operation.operationId ?? operation.elementId);
  return `${operation.type}:${id.replicaId}:${id.counter}`;
}

export function operationReplicaId(
  operation: Operation,
): string {
  return operation.type === "insert"
    ? operation.elementId.replicaId
    : (operation.operationId ?? operation.elementId).replicaId;
}
