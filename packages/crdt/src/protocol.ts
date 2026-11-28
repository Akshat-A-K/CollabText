import { z } from "zod";
import { isSingleUnicodeCodePoint } from "./index.js";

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

export const clientMessageSchema = z
  .object({
    type: z.literal("operation"),
    operation: operationSchema,
  })
  .strict();

export const serverMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("sync"),
      replicaId: z.string().min(1).max(128),
      role: z.enum(["owner", "editor", "viewer"]),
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

export function operationId(operation: ClientMessage["operation"]): string {
  const id =
    operation.type === "insert"
      ? operation.elementId
      : (operation.operationId ?? operation.elementId);
  return `${operation.type}:${id.replicaId}:${id.counter}`;
}

export function operationReplicaId(
  operation: ClientMessage["operation"],
): string {
  return operation.type === "insert"
    ? operation.elementId.replicaId
    : (operation.operationId ?? operation.elementId).replicaId;
}
