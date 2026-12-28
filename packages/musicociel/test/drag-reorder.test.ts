import { describe, expect, it } from "vitest";
import {
  autoScrollStep,
  dropIndex,
  moveToIndex,
} from "../src/client/lib/drag-reorder.js";

const items = ["a", "b", "c", "d"].map((id) => ({ id }));
const order = (list: { id: string }[]) => list.map((item) => item.id).join("");

describe("moveToIndex", () => {
  it("moves an entry to an absolute index in both directions", () => {
    expect(order(moveToIndex(items, "a", 2))).toBe("bcad");
    expect(order(moveToIndex(items, "d", 0))).toBe("dabc");
  });

  it("clamps the target index", () => {
    expect(order(moveToIndex(items, "b", 99))).toBe("acdb");
    expect(order(moveToIndex(items, "c", -1))).toBe("cabd");
  });

  it("returns the same list when nothing moves", () => {
    expect(moveToIndex(items, "b", 1)).toBe(items);
    expect(moveToIndex(items, "a", -1)).toBe(items);
    expect(moveToIndex(items, "missing", 0)).toBe(items);
  });
});

describe("dropIndex", () => {
  const midpoints = [10, 70, 130, 190];

  it("counts the other rows above the pointer", () => {
    expect(dropIndex(midpoints, 0, 0)).toBe(0);
    expect(dropIndex(midpoints, 0, 69)).toBe(0);
    expect(dropIndex(midpoints, 0, 140)).toBe(2);
    expect(dropIndex(midpoints, 3, 40)).toBe(1);
    expect(dropIndex(midpoints, 1, 500)).toBe(3);
  });

  it("keeps the row in place while the pointer stays over it", () => {
    expect(dropIndex(midpoints, 2, 100)).toBe(2);
    expect(dropIndex(midpoints, 2, 160)).toBe(2);
  });
});

describe("autoScrollStep", () => {
  it("only scrolls near the edges, faster the closer the pointer gets", () => {
    expect(autoScrollStep(300, 0, 600)).toBe(0);
    expect(autoScrollStep(64, 0, 600)).toBe(0);
    expect(autoScrollStep(32, 0, 600)).toBe(-7);
    expect(autoScrollStep(568, 0, 600)).toBe(7);
    expect(autoScrollStep(-50, 0, 600)).toBe(-14);
    expect(autoScrollStep(900, 0, 600)).toBe(14);
  });

  it("shrinks the edge zone in short containers", () => {
    expect(autoScrollStep(30, 0, 100)).toBe(0);
    expect(autoScrollStep(90, 0, 100)).toBeGreaterThan(0);
  });
});
