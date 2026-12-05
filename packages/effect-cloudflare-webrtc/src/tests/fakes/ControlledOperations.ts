// Call hold only when the underlying API admits an operation. In particular,
// WebRTC's own signaling queue still determines which calls can overlap.
export class ControlledOperations {
  private nextId = 0;
  private readonly active = new Map<
    number,
    {
      id: number;
      name: string;
      resolve: () => void;
      reject: (error: Error) => void;
    }
  >();

  get pending() {
    return [...this.active.values()];
  }

  hold(name: string): Promise<void> {
    const id = this.nextId++;
    const result = Promise.withResolvers<void>();
    this.active.set(id, {
      id,
      name,
      resolve: () => {
        if (this.active.delete(id)) result.resolve();
      },
      reject: (error) => {
        if (this.active.delete(id)) result.reject(error);
      }
    });
    return result.promise;
  }

  releaseAll() {
    for (const operation of this.pending) operation.resolve();
  }
}
