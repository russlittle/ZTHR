/** Browser shim for node:async_hooks (AsyncLocalStorage) used by blocks bundled into static pages. */
export class AsyncLocalStorage<T> {
  private stack: T[] = [];
  getStore(): T | undefined { return this.stack[this.stack.length - 1]; }
  run<R>(store: T, fn: (...args: unknown[]) => R, ...args: unknown[]): R {
    this.stack.push(store);
    try { return fn(...args); } finally { this.stack.pop(); }
  }
}
