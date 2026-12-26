import { describe, expect, it } from "vitest";
import {
  matchesQuery,
  paginate,
  parsePageParams,
  type PageParams,
} from "../src/pagination.js";

describe("auth pagination", () => {
  it("matches every whitespace token without case or diacritic sensitivity", () => {
    expect(matchesQuery("Église Saint-Paul", "eglise paul")).toBe(true);
    expect(matchesQuery("Église Saint-Paul", "eglise choir")).toBe(false);
  });

  it("trims and caps queries and clamps offset and limit", () => {
    const params = parsePageParams(
      new URLSearchParams({
        q: `  ${"x".repeat(120)}  `,
        offset: "-5",
        limit: "500",
      }),
    );
    expect(params).toEqual({
      q: "x".repeat(100),
      offset: 0,
      limit: 200,
    });
    expect(parsePageParams(new URLSearchParams("offset=3&limit=0"))).toEqual({
      q: "",
      offset: 3,
      limit: 1,
    });
    expect(parsePageParams(new URLSearchParams()).limit).toBe(50);
  });

  it("filters before slicing and reports the filtered total past the end", () => {
    const params: PageParams = {
      q: "choir",
      offset: 4,
      limit: 2,
    };
    const result = paginate(
      ["Choir Alpha", "Solo", "Église Choir", "Choir Beta"],
      params,
      (item) => item,
    );
    expect(result).toEqual({
      items: [],
      total: 3,
      offset: 4,
      limit: 2,
    });
  });
});
