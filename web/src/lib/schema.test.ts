import { describe, expect, it } from "vitest";
import { Identification, Report, toPortableJsonSchema } from "./schema";
import { sampleReport } from "./testFixtures";

function visitObjects(node: unknown, fn: (o: Record<string, unknown>) => void) {
  if (Array.isArray(node)) return node.forEach((n) => visitObjects(n, fn));
  if (!node || typeof node !== "object") return;
  const o = node as Record<string, unknown>;
  if (o.type === "object") fn(o);
  Object.values(o).forEach((v) => visitObjects(v, fn));
}

describe("toPortableJsonSchema", () => {
  for (const [name, schema] of [["Identification", Identification], ["Report", Report]] as const) {
    it(`${name}: every object is closed with all properties required`, () => {
      const json = toPortableJsonSchema(schema);
      expect(json.$schema).toBeUndefined();
      let count = 0;
      visitObjects(json, (o) => {
        count++;
        expect(o.additionalProperties).toBe(false);
        expect(o.required).toEqual(Object.keys(o.properties as object));
      });
      expect(count).toBeGreaterThan(0);
      expect(JSON.stringify(json)).not.toMatch(/"(minimum|maximum|format|pattern|\$ref)"/);
    });
  }

  it("accepts the sample report", () => {
    expect(Report.parse(sampleReport)).toEqual(sampleReport);
  });
});
