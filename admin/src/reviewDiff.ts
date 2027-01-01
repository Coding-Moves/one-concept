export interface LessonDiff {
  field: string;
  before: unknown;
  after: unknown;
}

function withoutReferenceLinks(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const visible = { ...(value as Record<string, unknown>) };
  delete visible.references;
  return visible;
}

/** Keep source URLs out of reviewer change summaries while preserving other curriculum changes. */
export function visibleLessonDiff(diff: LessonDiff[] | undefined): LessonDiff[] {
  return (diff ?? []).flatMap((entry) => {
    if (/(^|\.)(references|source_links)$/.test(entry.field)) return [];
    if (entry.field !== "curriculum") return [entry];

    const before = withoutReferenceLinks(entry.before);
    const after = withoutReferenceLinks(entry.after);
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    return [{ ...entry, before, after }];
  });
}
