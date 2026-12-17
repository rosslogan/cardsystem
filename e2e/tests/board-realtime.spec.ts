import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { E2E_PASSWORD, E2E_STATE_FILE } from "../config";

/** Base URL resolved from the ports chosen by global-setup. */
function baseUrl(): string {
  const state = JSON.parse(readFileSync(E2E_STATE_FILE, "utf8")) as { baseUrl?: string };
  if (!state.baseUrl) throw new Error("e2e state file is missing baseUrl");
  return state.baseUrl;
}

/**
 * Two-context realtime E2E.
 *
 * User A and User B are separate browser contexts on the same board. The test
 * verifies that card creation, card detail edits and card moves propagate
 * live (no manual reload), that presence is shared, and that a client which
 * loses its connection resyncs on reconnect.
 */

const USER_A = { name: "Alice E2E", email: "alice.e2e@example.test" };
const USER_B = { name: "Bob E2E", email: "bob.e2e@example.test" };

const WORKSPACE = "E2E Space";
const BOARD = "E2E Board";
const LIST_TODO = "To Do";
const LIST_DOING = "Doing";

async function registerUser(page: Page, user: { name: string; email: string }): Promise<void> {
  await page.goto(baseUrl());
  await page.getByTestId("auth-mode-register").click();
  await page.getByTestId("auth-name").fill(user.name);
  await page.getByTestId("auth-email").fill(user.email);
  await page.getByTestId("auth-password").fill(E2E_PASSWORD);
  await page.getByTestId("auth-submit").click();
  await expect(page.getByTestId("sign-out")).toBeVisible();
}

async function loginUser(page: Page, email: string): Promise<void> {
  await page.goto(baseUrl());
  await page.getByTestId("auth-email").fill(email);
  await page.getByTestId("auth-password").fill(E2E_PASSWORD);
  await page.getByTestId("auth-submit").click();
  await expect(page.getByTestId("sign-out")).toBeVisible();
}

async function createWorkspace(page: Page, name: string): Promise<void> {
  await page.getByTestId("workspace-create-input").fill(name);
  await page.getByTestId("workspace-create-submit").click();
  await expect(page.locator(`[data-testid="workspace-item"][data-workspace-name="${name}"]`)).toBeVisible();
}

async function selectWorkspace(page: Page, name: string): Promise<void> {
  await page.locator(`[data-testid="workspace-item"][data-workspace-name="${name}"]`).click();
  // The board-create form is visible to every workspace role (the member
  // invite form is owner/admin only).
  await expect(page.getByTestId("board-create-input")).toBeVisible();
}

async function createBoard(page: Page, name: string): Promise<void> {
  await page.getByTestId("board-create-input").fill(name);
  await page.getByTestId("board-create-submit").click();
  await expect(page.locator(`[data-testid="board-item"][data-board-name="${name}"]`)).toBeVisible();
}

async function openBoard(page: Page, name: string): Promise<void> {
  await page.locator(`[data-testid="board-item"][data-board-name="${name}"]`).click();
  await expect(page.getByTestId("board-name")).toHaveText(name);
}

async function addList(page: Page, name: string): Promise<void> {
  await page.getByTestId("add-list-input").fill(name);
  await page.getByTestId("add-list-submit").click();
  await expect(page.locator(`[data-testid="list-column"][data-list-name="${name}"]`)).toBeVisible();
}

async function addCard(page: Page, listName: string, title: string): Promise<void> {
  await page.getByTestId(`add-card-input-${listName}`).fill(title);
  await page
    .locator(`[data-testid="list-column"][data-list-name="${listName}"]`)
    .getByTestId("add-card-submit")
    .click();
  await expect(cardInList(page, listName, title)).toBeVisible();
}

function cardInList(page: Page, listName: string, title: string) {
  return page.locator(
    `[data-testid="list-column"][data-list-name="${listName}"] [data-testid="card"][data-card-title="${title}"]`,
  );
}

/** Pointer-driven drag of a card into another list column. */
async function dragCardToList(page: Page, cardTitle: string, targetList: string): Promise<void> {
  const card = page.locator(`[data-testid="card"][data-card-title="${cardTitle}"]`).first();
  const target = page.locator(`[data-testid="list-column"][data-list-name="${targetList}"]`);
  const cardBox = await card.boundingBox();
  const targetBox = await target.boundingBox();
  if (!cardBox || !targetBox) throw new Error("drag source or target not found");

  const startX = cardBox.x + cardBox.width / 2;
  const startY = cardBox.y + cardBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // Exceed the 6px activation distance before moving to the target.
  await page.mouse.move(startX + 16, startY + 16, { steps: 6 });
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height - 40, {
    steps: 20,
  });
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height - 30, {
    steps: 5,
  });
  await page.mouse.up();
}

test("two contexts see live card, move, edit and presence updates", async ({ browser }) => {
  const contextA: BrowserContext = await browser.newContext();
  const contextB: BrowserContext = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  try {
    await test.step("user B registers, then user A creates the workspace and board", async () => {
      await registerUser(pageB, USER_B);
      await registerUser(pageA, USER_A);
      await createWorkspace(pageA, WORKSPACE);
      await createBoard(pageA, BOARD);
    });

    await test.step("user A opens the board and creates two lists", async () => {
      await openBoard(pageA, BOARD);
      await addList(pageA, LIST_TODO);
      await addList(pageA, LIST_DOING);
    });

    await test.step("user A invites user B to the workspace", async () => {
      await pageA.getByTestId("back-to-dashboard").click();
      await selectWorkspace(pageA, WORKSPACE);
      await pageA.getByTestId("member-email-input").fill(USER_B.email);
      await pageA.getByTestId("member-add-submit").click();
      await expect(pageA.getByText(USER_B.email).first()).toBeVisible();
      // Re-open the board so both users are viewing it from here on.
      await openBoard(pageA, BOARD);
    });

    await test.step("user B picks up the invite and opens the same board", async () => {
      // B reloads once to pick up the new membership (this is a fresh page
      // load, not a realtime assertion).
      await pageB.reload();
      await selectWorkspace(pageB, WORKSPACE);
      await openBoard(pageB, BOARD);
      await expect(pageB.locator(`[data-testid="list-column"][data-list-name="${LIST_TODO}"]`)).toBeVisible();
    });

    await test.step("presence is shared across both contexts", async () => {
      await expect(pageA.getByTestId("presence-pill")).toHaveCount(2);
      await expect(pageB.getByTestId("presence-pill")).toHaveCount(2);
    });

    await test.step("a card created by A appears in B without a reload", async () => {
      await addCard(pageA, LIST_TODO, "Sprint task");
      await expect(cardInList(pageB, LIST_TODO, "Sprint task")).toBeVisible();
    });

    await test.step("a card detail edit by A appears in B without a reload", async () => {
      await cardInList(pageA, LIST_TODO, "Sprint task").click();
      await expect(pageA.getByTestId("card-modal")).toBeVisible();
      await pageA.getByTestId("card-title-input").fill("Sprint task v2");
      await pageA.getByTestId("card-description-input").fill("Edited live by user A");
      await pageA.getByTestId("card-save").click();
      await pageA.getByTestId("card-close").click();

      await expect(cardInList(pageB, LIST_TODO, "Sprint task v2")).toBeVisible();
    });

    await test.step("a move by A lands in the other list in B without a reload", async () => {
      await dragCardToList(pageA, "Sprint task v2", LIST_DOING);
      await expect(cardInList(pageA, LIST_DOING, "Sprint task v2")).toBeVisible();
      await expect(cardInList(pageB, LIST_DOING, "Sprint task v2")).toBeVisible();
    });

    await test.step("B resyncs after a disconnect", async () => {
      await contextB.setOffline(true);
      // The client notices the dropped socket and reports itself offline. Socket
      // IO only detects a dead transport after its ping timeout (~45s), so this
      // one assertion needs a longer window than the default 15s.
      await expect(pageB.getByTestId("board-connection")).toContainText("offline", {
        timeout: 60_000,
      });

      await addCard(pageA, LIST_TODO, "Created while B was offline");
      await expect(cardInList(pageB, LIST_TODO, "Created while B was offline")).toHaveCount(0);

      // Reconnecting re-joins the room and refetches the board snapshot.
      await contextB.setOffline(false);
      await expect(cardInList(pageB, LIST_TODO, "Created while B was offline")).toBeVisible();
      await expect(pageB.getByTestId("board-connection")).toContainText("live");
    });
  } finally {
    await contextA.close();
    await contextB.close();
  }
});
