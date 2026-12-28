import { describe, expect, it } from "vitest";
import {
  BroadcastLiveChannel,
  type BroadcastChannelLike,
} from "../src/client.js";

function createFakeBroadcastChannelClass() {
  const channels = new Map<string, Set<FakeChannel>>();
  class FakeChannel implements BroadcastChannelLike {
    private listeners = new Set<(event: { data: unknown }) => void>();
    constructor(readonly name: string) {
      const set = channels.get(name) ?? new Set();
      set.add(this);
      channels.set(name, set);
    }
    postMessage(message: unknown): void {
      for (const peer of channels.get(this.name) ?? []) {
        if (peer === this) continue;
        for (const listener of peer.listeners) listener({ data: message });
      }
    }
    addEventListener(
      _type: "message",
      listener: (event: { data: unknown }) => void,
    ): void {
      this.listeners.add(listener);
    }
    removeEventListener(
      _type: "message",
      listener: (event: { data: unknown }) => void,
    ): void {
      this.listeners.delete(listener);
    }
    close(): void {
      channels.get(this.name)?.delete(this);
      this.listeners.clear();
    }
  }
  return FakeChannel;
}

describe("BroadcastLiveChannel", () => {
  it("delivers messages between same-channel peers and isolates different channels", () => {
    const FakeChannel = createFakeBroadcastChannelClass();
    const operator = new BroadcastLiveChannel<{ type: string; slide?: number }>(
      "room:1",
      FakeChannel,
    );
    const projector = new BroadcastLiveChannel<{
      type: string;
      slide?: number;
    }>("room:1", FakeChannel);
    const other = new BroadcastLiveChannel<{ type: string; slide?: number }>(
      "room:2",
      FakeChannel,
    );

    const receivedProjector: unknown[] = [];
    const receivedOther: unknown[] = [];
    projector.subscribe((msg) => receivedProjector.push(msg));
    other.subscribe((msg) => receivedOther.push(msg));

    operator.send({ type: "state", slide: 2 });
    expect(receivedProjector).toEqual([{ type: "state", slide: 2 }]);
    expect(receivedOther).toEqual([]);

    operator.close();
    projector.close();
    other.close();
    expect(operator.connected.get()).toBe(false);
    expect(() => operator.send({ type: "state", slide: 3 })).toThrow();
  });
});
