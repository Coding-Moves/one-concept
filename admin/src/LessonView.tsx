import { useState } from "react";
import type { Lesson } from "./types";
import { Field } from "./ui";
import { MarkdownText } from "./MarkdownText";
export function Value({ value }: { value: unknown }) {
  return (
    <pre className="plain-value">
      {typeof value === "string"
        ? value
        : (JSON.stringify(value, null, 2) ?? "Not provided")}
    </pre>
  );
}
export function LessonView({ body }: { body: Lesson }) {
  // Published legacy lessons may predate the curriculum and recall fields.
  // Show their available text without making an incomplete card look complete.
  const curriculum = body.curriculum;
  const packageData = body.learning_package;
  const prerequisites = Array.isArray(curriculum?.prerequisites)
    ? curriculum.prerequisites.filter((slug): slug is string => typeof slug === "string")
    : [];
  const flashcard = packageData?.flashcard;
  const questions = Array.isArray(packageData?.mcqs) ? packageData.mcqs : [];
  return (
    <div className="lesson-document">
      <section>
        <p className="eyebrow">01 · CONCEPT</p>
        <h2><MarkdownText value={body.title || "Untitled lesson"} inline /></h2>
        <h3>Theory</h3>
        <MarkdownText value={body.summary} />
      </section>
      <section className="example">
        <h3>Worked example</h3>
        <MarkdownText value={body.example} />
      </section>
      <section>
        <p className="eyebrow">02 · CURRICULUM</p>
        <h3>Learning objective</h3>
        {curriculum?.objective
          ? <MarkdownText value={curriculum.objective} />
          : <p>Learning objective needs to be added.</p>}
        <div className="metadata">
          <span>Difficulty {curriculum?.difficulty ?? "—"}</span>
          <span>Subtopic: {body.subtopic_slug}</span>
        </div>
        <h3>Prerequisites</h3>
        {prerequisites.length ? (
          <ul>
            {prerequisites.map((slug) => (
              <li key={slug}>{slug.replaceAll("-", " ")}</li>
            ))}
          </ul>
        ) : (
          <p>No prerequisites.</p>
        )}
      </section>
      <section>
        <p className="eyebrow">03 · RECALL</p>
        <h3>Flashcard</h3>
        {flashcard ? (
          <div className="flashcard">
            <span className="muted">FRONT</span>
            <MarkdownText value={flashcard.front} />
            <span className="muted">BACK</span>
            <MarkdownText value={flashcard.back} />
          </div>
        ) : <p>Flashcard needs to be added.</p>}
      </section>
      <section>
        <p className="eyebrow">04 · PRACTICE</p>
        <h3>All questions & answers</h3>
        {questions.length ? (
          questions.map((q, i) => (
            <article key={i} className="question">
              <h4>Question {i + 1}</h4>
              {q && typeof q === "object" ? (
                <>
                  <MarkdownText value={q.question} />
                  <ol type="A">
                    {Array.isArray(q.options)
                      ? q.options.map((o, n) => (
                          <li
                            key={n}
                            className={
                              q.correct_index === n ? "correct-answer" : ""
                            }
                          >
                            <MarkdownText value={o} inline />
                            {q.correct_index === n && (
                              <strong> · Correct answer</strong>
                            )}
                          </li>
                        ))
                      : null}
                  </ol>
                  {q.explanation && (
                    <>
                      <h4>Explanation</h4>
                      <MarkdownText value={q.explanation} />
                    </>
                  )}
                </>
              ) : <p>Question needs to be corrected.</p>}
            </article>
          ))
        ) : (
          <p>No valid question package available.</p>
        )}
      </section>
      {(body.model || body.prompt_version) && (
        <section className="muted">
          <h3>Generation record</h3>
          <p>
            Model: {body.model || "Unknown"} · Prompt version: {body.prompt_version || "Unknown"}
          </p>
        </section>
      )}
    </div>
  );
}
export function LessonEditor({
  body,
  onChange,
}: {
  body: Lesson;
  onChange: (b: Lesson) => void;
}) {
  const curriculum = body.curriculum || {
    objective: "",
    difficulty: 1,
    prerequisites: [],
    references: [],
  };
  const pack = body.learning_package || {
    flashcard: { front: "", back: "" },
    mcqs: [],
  };
  const references = Array.isArray(curriculum.references)
    ? curriculum.references
    : [];
  const [sourceMetadataOpen, setSourceMetadataOpen] = useState(
    () => references.length === 0,
  );
  function text(key: "title" | "summary" | "example", title: string) {
    return (
      <Field title={title}>
        <textarea
          value={body[key] || ""}
          onChange={(e) => onChange({ ...body, [key]: e.target.value })}
        />
      </Field>
    );
  }
  return (
    <div className="editor">
      <p className="muted">Theory and worked examples support Markdown, including headings, lists, links, inline code, and fenced code blocks. The preview shows the rendered result.</p>
      {text("title", "Title")}
      {text("summary", "Theory")}
      {text("example", "Worked example")}
      <Field title="Learning objective">
        <textarea
          value={curriculum.objective}
          onChange={(e) =>
            onChange({
              ...body,
              curriculum: { ...curriculum, objective: e.target.value },
            })
          }
        />
      </Field>
      <Field title="Difficulty">
        <select
          value={curriculum.difficulty}
          onChange={(e) =>
            onChange({
              ...body,
              curriculum: { ...curriculum, difficulty: Number(e.target.value) },
            })
          }
        >
          <option value={1}>Foundations</option>
          <option value={2}>Intermediate</option>
          <option value={3}>Advanced</option>
        </select>
      </Field>
      <Field title="Prerequisite slugs (comma separated)">
        <input
          value={curriculum.prerequisites.join(", ")}
          onChange={(e) =>
            onChange({
              ...body,
              curriculum: {
                ...curriculum,
                prerequisites: e.target.value
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean),
              },
            })
          }
        />
      </Field>
      <details
        className="source-metadata"
        open={sourceMetadataOpen}
        onToggle={(event) => setSourceMetadataOpen(event.currentTarget.open)}
      >
        <summary>
          Source metadata ({references.length || "required"})
        </summary>
        <div className="source-metadata-content">
          <p className="muted">
            Add at least one source record before saving a correction. Titles
            and URLs stay editable as text and do not appear as clickable links
            in lesson views.
          </p>
          {references.map((reference, index) => (
            <div key={index}>
              <Field title={`Source record ${index + 1} title`}>
                <input
                  value={reference.title}
                  onChange={(event) =>
                    onChange({
                      ...body,
                      curriculum: {
                        ...curriculum,
                        references: references.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, title: event.target.value }
                            : item,
                        ),
                      },
                    })
                  }
                />
              </Field>
              <Field title={`Source record ${index + 1} URL`}>
                <input
                  type="url"
                  value={reference.url}
                  onChange={(event) =>
                    onChange({
                      ...body,
                      curriculum: {
                        ...curriculum,
                        references: references.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, url: event.target.value }
                            : item,
                        ),
                      },
                    })
                  }
                />
              </Field>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...body,
                    curriculum: {
                      ...curriculum,
                      references: references.filter(
                        (_item, itemIndex) => itemIndex !== index,
                      ),
                    },
                  })
                }
              >
                Remove source record {index + 1}
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={references.length >= 10}
            onClick={() =>
              onChange({
                ...body,
                curriculum: {
                  ...curriculum,
                  references: [...references, { title: "", url: "" }],
                },
              })
            }
          >
            Add source record
          </button>
        </div>
      </details>
      <h3>Flashcard</h3>
      {(["front", "back"] as const).map((side) => (
        <Field key={side} title={`Flashcard ${side}`}>
          <textarea
            value={pack.flashcard[side]}
            onChange={(e) =>
              onChange({
                ...body,
                learning_package: {
                  ...pack,
                  flashcard: { ...pack.flashcard, [side]: e.target.value },
                },
              })
            }
          />
        </Field>
      ))}
      <h3>Three practice questions</h3>
      {Array.from({ length: 3 }, (_, i) => {
        const q = pack.mcqs[i] || {
          question: "",
          options: ["", "", "", ""],
          correct_index: 0,
        };
        function update(next: typeof q) {
          onChange({
            ...body,
            learning_package: {
              ...pack,
              mcqs: Array.from({ length: 3 }, (_, j) =>
                i === j
                  ? next
                  : pack.mcqs[j] || {
                      question: "",
                      options: ["", "", "", ""],
                      correct_index: 0,
                    },
              ),
            },
          });
        }
        return (
          <fieldset key={i}>
            <legend>Question {i + 1}</legend>
            <Field title="Question text">
              <textarea
                value={q.question}
                onChange={(e) => update({ ...q, question: e.target.value })}
              />
            </Field>
            {Array.from({ length: 4 }, (_, n) => (
              <Field key={n} title={`Option ${n + 1}`}>
                <input
                  value={q.options[n] || ""}
                  onChange={(e) =>
                    update({
                      ...q,
                      options: Array.from({ length: 4 }, (_, j) =>
                        j === n ? e.target.value : q.options[j] || "",
                      ),
                    })
                  }
                />
              </Field>
            ))}
            <Field title="Correct answer">
              <select
                value={q.correct_index}
                onChange={(e) =>
                  update({ ...q, correct_index: Number(e.target.value) })
                }
              >
                {[0, 1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    Option {n + 1}
                  </option>
                ))}
              </select>
            </Field>
          </fieldset>
        );
      })}
      <section className="editor-preview" aria-label="Lesson Markdown preview">
        <h3>Preview before saving</h3>
        <LessonView body={{ ...body, curriculum, learning_package: pack }} />
      </section>
    </div>
  );
}
