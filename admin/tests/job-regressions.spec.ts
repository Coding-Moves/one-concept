import { test, expect } from "@playwright/test";
import { fixture, login, openLesson, rid, rid2, cid } from "./fixture";
test("returning to review refreshes AI jobs and announces a completed correction", async ({
  page,
  context,
}) => {
  const state = await fixture(context);
  state.jobs = [
    {
      id: rid,
      concept_id: cid,
      source_revision_id: rid,
      status: "pending",
      attempts: 0,
      token: state.token,
    },
  ];
  await login(page);
  await openLesson(page);
  await expect(
    page.getByRole("button", { name: "Cancel AI request" }),
  ).toBeVisible();
  state.jobs[0] = {
    ...state.jobs[0],
    status: "ready_for_review",
    result_revision_id: rid2,
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByText(/AI correction #.*is ready for review/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open corrected draft" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel AI request" }),
  ).toHaveCount(0);
});

test("AI Requests refreshes and announces a completed draft on tab return", async ({
  page,
  context,
}) => {
  const state = await fixture(context);
  state.jobs = [
    {
      id: rid,
      concept_id: cid,
      source_revision_id: rid,
      result_revision_id: null,
      status: "pending",
      attempts: 1,
      token: state.token,
      failure_code: null,
    },
  ];
  await login(page);
  await page.getByRole("button", { name: "AI requests", exact: true }).click();
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();

  state.jobs[0] = {
    ...state.jobs[0],
    status: "ready_for_review",
    result_revision_id: rid2,
  };
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByText(/AI correction #.*is ready for review/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Review corrected draft" }).click();
  await expect(page).toHaveURL(new RegExp(`id=${rid2}.*from=generation`));
});
