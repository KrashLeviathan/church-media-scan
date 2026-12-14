import { describe, expect, it } from "vitest";
import { ratingLabel } from "./rating";

describe("ratingLabel", () => {
  it("labels movie and TV ratings", () => {
    expect(ratingLabel("PG-13", "movie")).toBe("Rated PG-13");
    expect(ratingLabel("Rated PG for mild peril", "movie")).toBe("Rated PG");
    expect(ratingLabel("MPAA: R", "movie")).toBe("Rated R");
    expect(ratingLabel("TV-14", "tv")).toBe("Rated TV-14");
    expect(ratingLabel("tv-ma (language)", "tv")).toBe("Rated TV-MA");
  });

  it("labels game ratings with their meaning", () => {
    expect(ratingLabel("ESRB T", "game")).toBe("Rated T (Teen)");
    expect(ratingLabel("E10+", "game")).toBe("Rated E10+ (Everyone 10+)");
    expect(ratingLabel("Rated M for Mature", "game")).toBe("Rated M (Mature 17+)");
    expect(ratingLabel("PEGI 12", "game")).toBe("Rated PEGI 12");
  });

  it("marks explicit music, and nothing else for music", () => {
    expect(ratingLabel("Explicit", "music")).toBe("Explicit lyrics");
    expect(ratingLabel("Parental Advisory", "music")).toBe("Explicit lyrics");
    expect(ratingLabel("Clean", "music")).toBeNull();
  });

  it("leaves out what isn't an official rating", () => {
    for (const [raw, type] of [
      ["none", "movie"],
      ["Not rated", "movie"],
      ["", "tv"],
      ["Ages 8-12", "book"],
      ["Grades 3-7", "book"],
      ["PG", "book"],
      ["Teen", "game"],
      ["R&B", "movie"],
    ] as const) {
      expect(ratingLabel(raw, type), raw).toBeNull();
    }
  });
});
