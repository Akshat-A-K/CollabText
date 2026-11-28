import type { Operation } from "../../crdt/src/index.js";

export type SimulatedMessage = {
  id: number;
  sourceId: string;
  targetId: string;
  operation: Operation;
};

export interface ReplicaEndpoint {
  readonly id: string;
  receive(operation: Operation): boolean;
}

export class SimulatedNetwork {
  private readonly replicas = new Map<string, ReplicaEndpoint>();
  private readonly connected = new Set<string>();
  private readonly queue: SimulatedMessage[] = [];
  private nextMessageId = 1;

  public register(replica: ReplicaEndpoint): void {
    if (this.replicas.has(replica.id)) {
      throw new Error(`Replica "${replica.id}" is already registered`);
    }

    this.replicas.set(replica.id, replica);
    this.connected.add(replica.id);
  }

  public broadcast(
    sourceId: string,
    operation: Operation,
  ): void {
    this.assertRegistered(sourceId);
    for (const targetId of this.replicas.keys()) {
      if (targetId !== sourceId) {
        this.send(sourceId, targetId, operation);
      }
    }
  }

  public send(
    sourceId: string,
    targetId: string,
    operation: Operation,
  ): void {
    this.assertRegistered(sourceId);
    this.assertRegistered(targetId);
    this.queue.push({
      id: this.nextMessageId++,
      sourceId,
      targetId,
      operation,
    });
  }

  public disconnect(replicaId: string): void {
    this.assertRegistered(replicaId);
    this.connected.delete(replicaId);
  }

  public reconnect(replicaId: string): void {
    this.assertRegistered(replicaId);
    this.connected.add(replicaId);
  }

  public duplicatePendingMessage(index: number, copies = 1): void {
    const message = this.queue[index];
    if (message === undefined) {
      throw new Error(`No pending message at index ${index}`);
    }
    if (!Number.isInteger(copies) || copies < 1) {
      throw new Error("copies must be a positive integer");
    }

    for (let copy = 0; copy < copies; copy++) {
      this.queue.splice(index + 1 + copy, 0, {
        ...message,
        id: this.nextMessageId++,
      });
    }
  }

  public deliverNext(index = 0): boolean {
    const message = this.queue[index];
    if (message === undefined || !this.connected.has(message.targetId)) {
      return false;
    }

    this.queue.splice(index, 1);
    this.replicas.get(message.targetId)!.receive(message.operation);
    return true;
  }

  public deliverAll(): number {
    let delivered = 0;
    let madeProgress = true;
    while (madeProgress) {
      madeProgress = false;
      for (let index = this.queue.length - 1; index >= 0; index--) {
        if (this.deliverNext(index)) {
          delivered++;
          madeProgress = true;
        }
      }
    }
    return delivered;
  }

  public get pendingMessages(): readonly SimulatedMessage[] {
    return this.queue;
  }

  private assertRegistered(replicaId: string): void {
    if (!this.replicas.has(replicaId)) {
      throw new Error(`Replica "${replicaId}" is not registered`);
    }
  }
}
