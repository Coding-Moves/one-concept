import './helpers/resolve-ts.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { formatScannableSummary } = await import('../src/services/conceptFormatting.ts');

test('preserves short summaries and already-structured Markdown verbatim', () => {
  const shortText =
    'An invariant is a rule that stays true while a system changes. Use it to check whether each operation keeps your data consistent.';
  assert.equal(formatScannableSummary(shortText), shortText);

  const markdown =
    '# A heading\n\nA **bold** paragraph with `code`.\n\n- First item\n- Second item';
  assert.equal(formatScannableSummary(markdown), markdown);

  const multiParagraph =
    'First paragraph explaining an idea clearly across several words.\n\nSecond paragraph giving additional context.';
  assert.equal(formatScannableSummary(multiParagraph), multiParagraph);
});

test('formats dense plain-text theory paragraphs into bullet points with bold key terms', () => {
  const dense =
    'A cache stores the result of expensive work so the next request can be served faster. The hard part is invalidation: knowing when the stored copy no longer matches the source of truth. Every cache trades freshness for speed, and good cache design makes that trade explicit with TTLs.';
  const formatted = formatScannableSummary(dense);
  const lines = formatted.split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines.every((line) => line.startsWith('- ')));
  assert.match(lines[0], /^\- \*\*A cache\*\* stores/);
  assert.match(lines[1], /^\- \*\*The hard part is invalidation:\*\*/);
  assert.match(lines[2], /^\- \*\*Every cache\*\* trades/);
});

test('does not split on abbreviations or inline code periods', () => {
  const dense =
    'Files use handles (e.g. descriptor 0 for stdin) so programs call `fs.read()` uniformly. A second sentence explains why kernels isolate open tables per process. A third sentence clarifies how redirection swaps descriptors cleanly.';
  const formatted = formatScannableSummary(dense);
  const lines = formatted.split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[0].includes('e.g. descriptor 0'));
  assert.ok(lines[0].includes('`fs.read()`'));
});

test('does not wrap lead-ins containing inline Markdown syntax in extra bold markers', () => {
  const dense =
    'See *emphasis*: this sentence keeps existing Markdown intact instead of nesting markers. Another sentence explains how [RFC 9110](https://example.com) — describes HTTP semantics safely. A third sentence ensures the paragraph exceeds the scannable threshold cleanly.';
  const formatted = formatScannableSummary(dense);
  const lines = formatted.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0].startsWith('- See *emphasis*:'), true);
  assert.equal(lines[1].includes('**[RFC 9110]'), false);
});
