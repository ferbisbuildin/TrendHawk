import { describe, expect, it } from "vitest";
import { _llmSlotState, llmSlot, LlmQueueTimeoutError } from "../llm";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe("llmSlot", () => {
  it("allows at most 2 concurrent calls and hands slots to queued callers in order", async () => {
    const a = deferred();
    const b = deferred();
    const order: string[] = [];
    const pa = llmSlot(async () => (await a.promise, order.push("a")));
    const pb = llmSlot(async () => (await b.promise, order.push("b")));
    const pc = llmSlot(async () => order.push("c"));
    await Promise.resolve();
    expect(_llmSlotState()).toEqual({ inflight: 2, queued: 1 });
    a.resolve();
    await pa;
    await pc;
    expect(order).toEqual(["a", "c"]);
    b.resolve();
    await pb;
    expect(_llmSlotState()).toEqual({ inflight: 0, queued: 0 });
  });

  it("fails cleanly when no slot frees up within the max queue wait", async () => {
    const hold = deferred();
    const p1 = llmSlot(() => hold.promise);
    const p2 = llmSlot(() => hold.promise);
    await expect(llmSlot(async () => "never", 20)).rejects.toBeInstanceOf(LlmQueueTimeoutError);
    expect(_llmSlotState()).toEqual({ inflight: 2, queued: 0 });
    hold.resolve();
    await Promise.all([p1, p2]);
    expect(_llmSlotState()).toEqual({ inflight: 0, queued: 0 });
  });

  it("releases the slot when the call throws", async () => {
    await expect(llmSlot(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(_llmSlotState()).toEqual({ inflight: 0, queued: 0 });
  });
});
