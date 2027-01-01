import { describe, expect, it } from "vitest";
import { visibleLessonDiff } from "./reviewDiff";

describe("review change summaries", () => {
  it("hides reference URLs while retaining other curriculum changes", () => {
    const changes = visibleLessonDiff([
      {
        field: "curriculum",
        before: {
          objective: "Explain the original idea.",
          references: [{ title: "Old source", url: "https://old.example.test" }],
        },
        after: {
          objective: "Explain the corrected idea.",
          references: [{ title: "New source", url: "https://new.example.test" }],
        },
      },
      {
        field: "curriculum",
        before: { objective: "Same objective.", references: [{ url: "https://old.example.test" }] },
        after: { objective: "Same objective.", references: [{ url: "https://new.example.test" }] },
      },
      { field: "curriculum.references", before: "old", after: "new" },
      { field: "summary", before: "old theory", after: "new theory" },
    ]);

    expect(changes).toEqual([
      {
        field: "curriculum",
        before: { objective: "Explain the original idea." },
        after: { objective: "Explain the corrected idea." },
      },
      { field: "summary", before: "old theory", after: "new theory" },
    ]);
  });
});
