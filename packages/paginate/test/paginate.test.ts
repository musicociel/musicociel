import { describe, expect, it } from "vitest";
import { paginate } from "../src/index.js";

describe("paginate", () => {
  it("places items on one page without mutating input", () => {
    const items = [
      { width: 40, height: 30 },
      { width: 60, height: 40 },
    ];
    const original = structuredClone(items);

    expect(
      paginate(items, {
        width: 200,
        height: 120,
        xMargin: 10,
        yMargin: 10,
        ySpace: 5,
      }),
    ).toEqual({
      pageCount: 1,
      minScale: 1,
      items: [
        {
          page: 0,
          left: 10,
          top: 10,
          scale: 1,
          width: 40,
          height: 30,
        },
        {
          page: 0,
          left: 10,
          top: 45,
          scale: 1,
          width: 60,
          height: 40,
        },
      ],
    });
    expect(items).toEqual(original);
  });

  it("starts another column when the current column runs out of height", () => {
    expect(
      paginate(
        [
          { width: 50, height: 35 },
          { width: 50, height: 35 },
          { width: 50, height: 35 },
        ],
        {
          width: 200,
          height: 100,
          xMargin: 10,
          yMargin: 10,
          xSpace: 10,
          ySpace: 5,
        },
      ),
    ).toEqual({
      pageCount: 1,
      minScale: 1,
      items: [
        { page: 0, left: 10, top: 10, scale: 1, width: 50, height: 35 },
        { page: 0, left: 10, top: 50, scale: 1, width: 50, height: 35 },
        { page: 0, left: 70, top: 10, scale: 1, width: 50, height: 35 },
      ],
    });
  });

  it("starts a new page when another column does not fit", () => {
    expect(
      paginate(
        [
          { width: 50, height: 40 },
          { width: 50, height: 40 },
          { width: 50, height: 40 },
        ],
        {
          width: 120,
          height: 100,
          xMargin: 10,
          yMargin: 10,
          xSpace: 10,
        },
      ),
    ).toMatchObject({
      pageCount: 2,
      items: [
        { page: 0, left: 10, top: 10 },
        { page: 0, left: 10, top: 50 },
        { page: 1, left: 10, top: 10 },
      ],
    });
  });

  it("uses the vertical margin as the default bottom margin", () => {
    const items = [
      { width: 50, height: 35 },
      { width: 50, height: 35 },
    ];
    const options = {
      width: 80,
      height: 100,
      xMargin: 0,
      yMargin: 10,
      xSpace: 20,
      ySpace: 0,
    };

    expect(paginate(items, options).pageCount).toBe(1);
    expect(paginate(items, { ...options, bottomMargin: 30 }).pageCount).toBe(2);
  });

  it("moves a widening column to a new page", () => {
    expect(
      paginate(
        [
          { width: 60, height: 50 },
          { width: 60, height: 50 },
          { width: 120, height: 10 },
        ],
        {
          width: 150,
          height: 100,
          xMargin: 10,
          yMargin: 10,
          xSpace: 10,
        },
      ),
    ).toMatchObject({
      pageCount: 2,
      items: [
        { page: 0, left: 10, top: 10 },
        { page: 1, left: 10, top: 10 },
        { page: 1, left: 10, top: 60 },
      ],
    });
  });

  it("keeps an item at the usable width on the first page", () => {
    const options = {
      width: 100,
      height: 100,
      xMargin: 10,
      yMargin: 0,
      xSpace: 0,
      ySpace: 0,
    };

    for (const width of [80, 80 + 1e-9]) {
      const result = paginate(
        [
          { width: 40, height: 10 },
          { width, height: 10 },
        ],
        options,
      );

      expect(result.pageCount).toBe(1);
      expect(result.items.map((item) => item.page)).toEqual([0, 0]);
    }
  });

  it("scales an oversized item proportionally and places it alone", () => {
    expect(
      paginate([{ width: 160, height: 120 }], {
        width: 100,
        height: 100,
        xMargin: 10,
        yMargin: 10,
      }),
    ).toEqual({
      pageCount: 1,
      minScale: 0.5,
      items: [
        {
          page: 0,
          left: 10,
          top: 10,
          scale: 0.5,
          width: 80,
          height: 60,
        },
      ],
    });
  });

  it("respects margins and spaces when positioning columns", () => {
    expect(
      paginate(
        [
          { width: 40, height: 30 },
          { width: 30, height: 30 },
        ],
        {
          width: 200,
          height: 70,
          xMargin: 12,
          yMargin: 8,
          xSpace: 14,
          ySpace: 6,
        },
      ),
    ).toMatchObject({
      pageCount: 1,
      items: [
        { page: 0, left: 12, top: 8 },
        { page: 0, left: 66, top: 8 },
      ],
    });
  });

  it("returns one empty page", () => {
    expect(paginate([], { width: 100, height: 100 })).toEqual({
      pageCount: 1,
      items: [],
      minScale: 1,
    });
  });
});
