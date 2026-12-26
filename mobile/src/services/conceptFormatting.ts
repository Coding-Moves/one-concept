/**
 * Formats dense plain-text lesson summaries into concise scannable bullet
 * points with bold key terms, while preserving already-structured Markdown
 * (lists, headings, code blocks, blockquotes, tables, multi-paragraph prose)
 * and short 1–2 sentence summaries untouched.
 */

const ALREADY_STRUCTURED_RE =
  /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|~~~|\|.*\|)/m;

const ABBREVIATION_PLACEHOLDER = '\u0001';
const ABBREVIATIONS_RE =
  /\b(e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|Prof|St|Fig|No|Eq|Approx|U\.S|U\.K)\./gi;

function splitSentences(text: string): string[] {
  // Protect inline code spans and common abbreviations from sentence splits.
  const codeSpans: string[] = [];
  let protectedText = text.replace(/`[^`]+`/g, (match) => {
    codeSpans.push(match);
    return `\u0002${codeSpans.length - 1}\u0003`;
  });
  protectedText = protectedText.replace(
    ABBREVIATIONS_RE,
    (match) => `${match.slice(0, -1)}${ABBREVIATION_PLACEHOLDER}`
  );

  const rawParts = protectedText
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“‘(\u0002])/)
    .map((part) =>
      part
        .replaceAll(ABBREVIATION_PLACEHOLDER, '.')
        .replace(/\u0002(\d+)\u0003/g, (_, idx) => codeSpans[Number(idx)] ?? '')
        .trim()
    )
    .filter(Boolean);

  return rawParts;
}

function emphasizeKeyTerm(sentence: string): string {
  // Leave sentences that already use bold/links/code at the start untouched.
  if (sentence.includes('**') || sentence.includes('__') || /^\[/.test(sentence)) {
    return sentence;
  }

  // 1. Colon lead-in ("Key term: explanation...")
  const colonMatch = /^([^:]{2,48}):(\s+.+)$/.exec(sentence);
  if (colonMatch && !/[`*_[\]]/.test(colonMatch[1]) && !colonMatch[1].includes('http')) {
    return `**${colonMatch[1].trim()}:**${colonMatch[2]}`;
  }

  // 2. Definition/subject verb ("Gradient descent is...", "A hash table maps...")
  const subjectMatch =
    /^([A-Za-z0-9][A-Za-z0-9'’()\-/\s]{1,40}?)(\s+(?:is|are|lets|let|describes|tells|stores|maps|means|works|uses|computes|measures|provides|prevents|ensures|represents|combines|separates|tracks|handles|creates|runs|trades)\b.*)$/.exec(
      sentence
    );
  if (
    subjectMatch &&
    subjectMatch[1].split(/\s+/).length <= 5 &&
    !subjectMatch[1].includes('`') &&
    !/^(It|This|That|These|Those|They|There|Here|You|We)$/i.test(subjectMatch[1].trim())
  ) {
    return `**${subjectMatch[1].trim()}**${subjectMatch[2]}`;
  }

  // 3. Em-dash or introductory clause ("Statelessness — ...", "On Linux, ...")
  const dashMatch = /^([^—–]{3,38})(\s+[—–]\s+.+)$/.exec(sentence);
  if (dashMatch && !/[`*_[\]]/.test(dashMatch[1])) {
    return `**${dashMatch[1].trim()}**${dashMatch[2]}`;
  }

  return sentence;
}

export function formatScannableSummary(summary: string): string {
  const trimmed = summary.trim();
  if (!trimmed) return summary;

  // Never alter already-structured Markdown or deliberately multi-paragraph copy.
  if (ALREADY_STRUCTURED_RE.test(trimmed) || trimmed.includes('\n\n')) {
    return summary;
  }

  const singleLine = trimmed.replace(/\s+/g, ' ');
  const sentences = splitSentences(singleLine);

  // Preserve short summaries (1–2 brief sentences) as clean prose.
  const isDense =
    (sentences.length >= 3 && singleLine.length >= 160) ||
    (sentences.length >= 2 && singleLine.length >= 200);
  if (!isDense) {
    return summary;
  }

  return sentences.map((sentence) => `- ${emphasizeKeyTerm(sentence)}`).join('\n');
}
