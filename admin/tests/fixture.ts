import type { BrowserContext, Page, Route } from "@playwright/test";
export const uid = "00000000-0000-4000-8000-000000000001",
  rid = "10000000-0000-4000-8000-000000000001",
  rid2 = "10000000-0000-4000-8000-000000000002",
  cid = "20000000-0000-4000-8000-000000000001",
  tid = "30000000-0000-4000-8000-000000000001",
  sid = "40000000-0000-4000-8000-000000000001";
export const lesson = {
  title: "Database Migrations",
  summary:
    "Database migrations record schema changes as a sequence of versioned steps. A careful migration keeps data and application code compatible while teams ship improvements.",
  example:
    "Add a nullable column before deploying code that writes it. Backfill existing rows, then apply the constraint once every row is ready.",
  subtopic_slug: "databases",
  model: "test-provider",
  prompt_version: "v1",
  curriculum: {
    objective: "Plan a backwards-compatible database schema change.",
    difficulty: 2,
    prerequisites: ["database-indexes"],
    references: [
      {
        title: "PostgreSQL documentation",
        url: "https://www.postgresql.org/docs/",
      },
    ],
  },
  learning_package: {
    flashcard: {
      front: "Why are database migrations versioned?",
      back: "Versioned steps make changes reproducible and auditable.",
    },
    mcqs: [
      {
        question: "Which step preserves compatibility?",
        options: [
          "Add a nullable column",
          "Delete every record",
          "Skip a backup",
          "Remove the table",
        ],
        correct_index: 0,
      },
      {
        question: "When should you add a NOT NULL constraint?",
        options: [
          "Before planning",
          "After backfilling",
          "Never",
          "Before adding the column",
        ],
        correct_index: 1,
      },
      {
        question: "What does migration history provide?",
        options: [
          "An audit trail",
          "A password",
          "A new keyboard",
          "A leaderboard",
        ],
        correct_index: 0,
      },
    ],
  },
};
export async function fixture(
  context: BrowserContext,
  options: {
    caps?: string[];
    mfa?: boolean;
    enrollment?: boolean;
    onboarding?: boolean;
    requireMfa?: boolean;
    userId?: string;
    email?: string;
    name?: string;
    shared?: unknown;
    autoCorrection?: boolean;
    legacyIncomplete?: boolean;
    secondLesson?: boolean;
  } = {},
) {
  const member = {
    user_id: options.userId || uid,
    invited_email: options.email || "reviewer@example.test",
    status: "active",
    capabilities: options.caps || [
      "review",
      "approve",
      "publish",
      "manage_reviewers",
      "request_generation",
    ],
    requested_name: options.onboarding ? null : (options.name || "Amina Khan"),
    approved_name: options.onboarding ? null : (options.name || "Amina Khan"),
    require_mfa: options.requireMfa ?? true,
    version: 1,
  };
  const freshState = {
    status: "pending_review",
    token: "a".repeat(64),
    commandVersion: 1,
    body: structuredClone(lesson),
    liveBody: null as typeof lesson | null,
    baseVersion: 1,
    contentVersion: 1,
    events: [] as object[],
    approvedBy: null as string | null,
    assignedTo: null as string | null,
    reviewDueAt: null as string | null,
    expired: false,
    denied: false,
    uncertain: false,
    conflict: false,
    validationConflict: false,
    invalid: false,
    mfa: options.mfa || false,
    challenges: 0,
    commands: [] as any[],
    jobs: [] as any[],
    autoCorrection: options.autoCorrection || false,
    legacyIncomplete: options.legacyIncomplete || false,
    member,
    members: [member],
  };
  const state = (options.shared as typeof freshState | undefined) ?? freshState;
  const actorMember = options.shared ? member : state.member;
  const receipts = new Map<string, object>();
  const user = {
    id: actorMember.user_id,
    email: actorMember.invited_email,
    aud: "authenticated",
    role: "authenticated",
    created_at: new Date().toISOString(),
    app_metadata: {},
    user_metadata: {},
    factors:
      options.mfa && !options.enrollment
        ? [
            {
              id: sid,
              factor_type: "totp",
              status: "verified",
              friendly_name: "My authenticator",
            },
          ]
        : [],
  };
  function session() {
    const token =
      [
        { alg: "HS256" },
        {
          sub: actorMember.user_id,
          aud: "authenticated",
          exp: Math.floor(Date.now() / 1000) + 3600,
          iat: Math.floor(Date.now() / 1000),
          aal: state.mfa ? "aal1" : "aal2",
          session_id: sid,
        },
      ]
        .map((x) => Buffer.from(JSON.stringify(x)).toString("base64url"))
        .join(".") + ".test";
    return {
      access_token: token,
      refresh_token: "test-refresh",
      token_type: "bearer",
      expires_in: 3600,
      user,
    };
  }
  const fulfill = (route: Route, json: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(json),
      headers: {
        "x-supabase-api-version": "2024-01-01",
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
      },
    });
  await context.route("https://review-auth.test/**", async (route) => {
    if (route.request().method() === "OPTIONS") return fulfill(route, {});
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/logout")) return fulfill(route, {});
    if (path.endsWith("/recover")) return fulfill(route, {});
    if (path.endsWith("/factors") && route.request().method() === "POST")
      return fulfill(route, {
        id: sid,
        type: "totp",
        totp: {
          secret: "fixture-only",
          uri: "otpauth://totp/test",
          qr_code:
            '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="black"/></svg>',
        },
      });
    if (path.endsWith(`/factors/${sid}`) && route.request().method() === "DELETE") {
      user.factors.length = 0;
      return fulfill(route, { id: sid });
    }
    if (path.includes("/challenge"))
      return fulfill(route, {
        id: "challenge",
        expires_at: Date.now() + 60000,
      });
    if (path.includes("/verify")) {
      if (route.request().postDataJSON()?.code !== "123456")
        return fulfill(route, { code: "mfa_verification_failed", message: "Invalid code" }, 422);
      state.mfa = false;
      state.challenges++;
      return fulfill(route, session());
    }
    if (path.endsWith("/user")) {
      if (route.request().method() === "PUT" && state.mfa)
        return fulfill(route, {
          code: "insufficient_aal",
          message: "AAL2 session is required to update email or password when MFA is enabled.",
        }, 401);
      return fulfill(route, user);
    }
    return fulfill(route, session());
  });
  await context.route("http://127.0.0.1:8000/**", async (route) => {
    if (route.request().method() === "OPTIONS") return fulfill(route, {});
    if (state.expired)
      return fulfill(route, { detail: "Session expired" }, 401);
    if (state.denied) return fulfill(route, { detail: "No access" }, 403);
    const url = new URL(route.request().url()),
      path = url.pathname.replace("/v1/editorial", ""),
      method = route.request().method(),
      body = method === "GET" || method === "DELETE" ? null : route.request().postDataJSON();
    const detail = {
      id: rid,
      concept_id: cid,
      status: state.status,
      base_version: state.baseVersion,
      token: state.token,
      body: state.invalid ? null : state.body,
      source_body: { ...lesson, summary: "Previous explanation." },
      assigned_to: state.assignedTo,
      review_due_at: state.reviewDueAt,
      approved_by: state.approvedBy,
      diff: [
        {
          field: "summary",
          before: "Previous explanation.",
          after: state.body.summary,
        },
      ],
      validation: {
        valid: !state.invalid,
        errors: state.invalid
          ? [{ field: "body", message: "A complete lesson object is required" }]
          : [],
      },
      source_links: state.body.curriculum.references,
    };
    if (path === "/me")
      return fulfill(route, {
        member: actorMember,
        onboarding_required: !actorMember.requested_name,
        name_approval_pending:
          actorMember.requested_name !== actorMember.approved_name,
        mfa_required: actorMember.require_mfa && state.mfa,
      });
    if (path === "/me/authenticator" && method === "PATCH") {
      if (body.expected_version !== actorMember.version) return fulfill(route, { detail: "Account changed" }, 409);
      if (body.require_mfa === false && (state.mfa || state.challenges === 0))
        return fulfill(route, { detail: "Verify authenticator" }, 403);
      actorMember.require_mfa = body.require_mfa;
      actorMember.version++;
      return fulfill(route, actorMember);
    }
    if (path === "/me/profile") {
      Object.assign(actorMember, {
        requested_name: body.registered_name,
        version: 2,
      });
      return fulfill(route, actorMember);
    }
    if (path === "/taxonomy")
      return fulfill(route, {
        items: [
          {
            id: sid,
            name: "Databases",
            topic_id: tid,
            topic_name: "Software Engineering",
            is_active: true,
            topic_active: true,
          },
        ],
        next_cursor: null,
      });
    if (path === "/reviewers")
      return fulfill(
        route,
        method === "GET"
          ? { items: state.members, next_cursor: null }
          : actorMember,
        method === "GET" ? 200 : 201,
      );
    if (path.startsWith("/reviewers/") && method === "DELETE") {
      const subject = path.split("/")[2];
      const index = state.members.findIndex((item) => item.user_id === subject);
      if (index < 0) return fulfill(route, { detail: "Reviewer not found" }, 404);
      if (Number(url.searchParams.get("expected_version")) !== state.members[index].version)
        return fulfill(route, { detail: "Account changed" }, 409);
      state.members.splice(index, 1);
      return fulfill(route, { removed_user_id: subject, unassigned_count: 0 });
    }
    if (path === "/queue") {
      const kind = url.searchParams.get("kind"),
        status = url.searchParams.get("status"),
        search = url.searchParams.get("search");
      const matches =
        (!status || status === state.status) &&
        (!search ||
          lesson.title.toLowerCase().includes(search.toLowerCase())) &&
        (kind !== "published" || state.status === "published");
      const first = {
        ...detail,
        id: kind === "published" ? cid : rid,
        title: lesson.title,
        slug: "database-migrations",
        topic_name: "Software Engineering",
        subtopic_name: "Databases",
        topic_id: tid,
        subtopic_id: sid,
        content_version: state.contentVersion,
      };
      const second = {
        ...first,
        id: rid2,
        title: "Database Indexes",
        slug: "database-indexes",
        status: "pending_review",
      };
      const items = [
        ...(matches ? [first] : []),
        ...(options.secondLesson && kind === "revisions" &&
          (!status || status === "pending_review") &&
          (!search || second.title.toLowerCase().includes(search.toLowerCase()))
          ? [second] : []),
      ];
      return fulfill(route, {
        items,
        total: items.length,
        next_cursor: null,
      });
    }
    if (path === "/generation-jobs")
      return fulfill(route, { items: state.jobs, next_cursor: null });
    if (path.startsWith("/generation-supply/"))
      return fulfill(route, {
        published: 18,
        drafts: 3,
        pending: 10,
        generating: 0,
        failed: 0,
        review_load: 3,
        review_capacity: 25,
        review_blocked: false,
        planning_required: false,
        generation_enabled: true,
        editorial_auto_correction_enabled: true,
        provider_configured: true,
      });
    if (method === "POST") {
      state.commands.push(body);
      if (receipts.has(body.request_id))
        return fulfill(route, receipts.get(body.request_id));
      if (state.validationConflict && path.endsWith("/revisions"))
        return fulfill(route, {
          detail: { code: "review_conflict", message: "Unknown prerequisite missing-lesson" },
        }, 409);
      if (
        state.conflict ||
        (body.expected_token && body.expected_token !== state.token)
      )
        return fulfill(route, { detail: { code: "stale_revision" } }, 409);
      if (body.action === "approved" || body.action === "approve_and_publish") {
        state.status = body.action === "approved" ? "approved" : "published";
        state.approvedBy = actorMember.approved_name;
        if (body.action === "approve_and_publish") state.contentVersion++;
      } else if (body.action === "publish") {
        state.status = "published";
        state.contentVersion++;
      } else if (body.action === "assign") {
        state.assignedTo = body.assignee_id || null;
        state.reviewDueAt = body.review_due_at || null;
      } else if (
        body.action === "changes_requested" ||
        body.action === "rejected"
      )
        state.status = body.action;
      else if (body.action === "submit") state.status = "pending_review";
      else if (path.endsWith("/revisions")) {
        state.status = "draft";
        state.body = body.body;
      }
      if (path.endsWith("/generation-requests"))
        state.jobs = [
          {
            id: "job",
            concept_id: cid,
            source_revision_id: rid,
            result_revision_id: null,
            status: "pending",
            attempts: 0,
            token: state.token,
            failure_code: null,
          },
        ];
      if (body.action === "changes_requested" && state.autoCorrection)
        state.jobs = [
          {
            id: "auto-job",
            concept_id: cid,
            source_revision_id: rid,
            result_revision_id: null,
            status: "pending",
            attempts: 0,
            token: state.token,
            failure_code: null,
          },
        ];
      state.token = (++state.commandVersion).toString(16).padStart(64, "0");
      state.events.push({
        id: String(state.commandVersion),
        registered_name: actorMember.approved_name,
        action: body.action || "staged",
        note: body.note,
        created_at: new Date().toISOString(),
        details: {},
      });
      const result = {
        ...(path.startsWith("/concepts/") && path.endsWith("/actions")
          ? { concept_id: cid }
          : { revision_id: rid }),
        status: path.endsWith("/generation-requests")
          ? "pending"
          : state.status,
        token: state.token,
        published_version: state.status === "published" ? state.contentVersion : null,
        generation_status:
          body.action === "changes_requested" && state.autoCorrection
            ? "queued"
            : null,
      };
      receipts.set(body.request_id, result);
      if (state.uncertain) {
        state.uncertain = false;
        return route.abort();
      }
      return fulfill(route, result);
    }
    if (path.endsWith("/timeline"))
      return fulfill(route, { items: state.events, next_cursor: null });
    if (path.endsWith("/revisions"))
      return fulfill(route, {
        items: [
          {
            id: rid,
            status: state.status,
            base_version: state.baseVersion,
            created_at: new Date().toISOString(),
          },
        ],
        next_cursor: null,
      });
    if (path.startsWith("/concepts/"))
      return fulfill(route, {
        ...detail,
        id: cid,
        body: state.legacyIncomplete ? {
          title: state.body.title,
          summary: state.body.summary,
          example: state.body.example,
          subtopic_slug: state.body.subtopic_slug,
          curriculum: {},
          learning_package: { flashcard: null, mcqs: null },
        } : state.liveBody ?? state.body,
        concept_id: undefined,
        content_version: state.contentVersion,
        unchanged_legacy: true,
        validation: state.legacyIncomplete ? {
          valid: false,
          errors: [
            { field: "curriculum.objective", message: "Expected 15–500 characters" },
            { field: "learning_package.flashcard", message: "A flashcard is required" },
          ],
        } : detail.validation,
        source_links: state.legacyIncomplete ? [] : detail.source_links,
        provenance: state.approvedBy
          ? { registered_name: state.approvedBy }
          : null,
      });
    if (path.startsWith(`/revisions/${rid2}`) && options.secondLesson)
      return fulfill(route, {
        ...detail,
        id: rid2,
        status: "pending_review",
        body: { ...state.body, title: "Database Indexes" },
      });
    if (path.startsWith("/revisions/")) return fulfill(route, detail);
    return fulfill(route, { detail: "Unexpected fixture route " + path }, 404);
  });
  return state;
}
export async function login(page: Page, email = "reviewer@example.test") {
  await page.goto("/");
  await page.getByLabel("Email address").fill(email);
  await page
    .getByLabel("Password", { exact: true })
    .fill("private-fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
export async function openLesson(page: Page) {
  await page
    .getByRole("button")
    .filter({ hasText: "Database Migrations" })
    .click();
  await page.getByRole("heading", { name: "Review this lesson" }).waitFor();
}
export async function checkAll(page: Page) {
  await page.getByRole("checkbox", { name: /I checked the facts/ }).check();
  await page
    .getByLabel("Review note or comment")
    .fill("Checked the facts, theory, worked example, flashcard, and all answers.");
}
