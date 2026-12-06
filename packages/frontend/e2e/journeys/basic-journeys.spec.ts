// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, join, normalize } from "node:path";
import { expect, type Page } from "@playwright/test";
import { CODE_HOSTS, memberOf } from "@prismalens/config/code-hosts";
import { HARNESS_IDS } from "@prismalens/config/harness";
import type {
	InvestigationEventsPage,
	InvestigationWithRelations,
	PullRequest,
} from "@prismalens/contracts";
import {
	TITLE as HOSTED_TITLE,
	NUMBER,
	OPENER,
	OPENER_LOG,
	OWNER,
} from "../../../../scripts/fakes/basic-journey-hosts.mjs";
import manifest from "../../../../scripts/fakes/basic-journeys.json" with {
	type: "json",
};
import { test } from "../steps/fixtures";
import { BASIC_JOURNEY, prepareBasicAgent } from "./basic-journey-agent";
import { escapeRegExp } from "./default-agent";
import { git } from "./fresh-workspace";

const {
	ready: START_REPLY,
	continued: FOLLOW_UP_REPLY,
	command: COMMAND,
} = BASIC_JOURNEY;
const DOCUMENT = "Read this from the local checkout.";

const hostFixtures: Readonly<Record<string, { prPath: string | null }>> =
	manifest.codeHosts;
const hosts = [
	{ id: "none", domain: null },
	...CODE_HOSTS.map((host) => ({
		id: memberOf(host),
		domain: host.facts.host,
	})),
];

function stackWorkspace() {
	const dir = process.env.PRISMALENS_E2E_WORKSPACE_DIR;
	if (!dir) throw new Error("Missing the browser test stack workspace");
	return dir;
}

test.use({
	viewport: { width: 1440, height: 900 },
	actionTimeout: 15_000,
	navigationTimeout: 30_000,
});
test.describe.configure({ retries: 0, timeout: 180_000 });

async function addProject(page: Page, dir: string, name: string) {
	await page.goto("/settings?tab=projects&add=1");
	await page.getByTestId("add-project-source").fill(dir);
	await page.getByTestId("add-project-submit").click();
	await expect(page).toHaveURL(/\/projects\/[^/]+$/);
	await expect(page.getByTestId("project-page")).toBeVisible();
	await expect(page.getByTestId("project-name")).toHaveText(name);
}

async function send(page: Page, message: string) {
	await page.getByTestId("composer-input").fill(message);
	await page.getByTestId("composer-send").click();
}

function reply(page: Page, text: string) {
	return page.getByTestId("transcript-prose").filter({
		hasText: new RegExp(`^\\s*${escapeRegExp(text)}\\s*$`),
	});
}

async function runOf(
	page: Page,
	id: string,
): Promise<InvestigationWithRelations> {
	const res = await page.request.get(`/api/investigations/${id}`);
	expect(res.status(), await res.text()).toBe(200);
	return res.json();
}

async function finished(page: Page, id: string) {
	await expect
		.poll(async () => (await runOf(page, id)).status)
		.toBe("completed");
}

function rowOf(page: Page, id: string) {
	return page.getByTestId("thread-row").and(page.locator(`[data-id="${id}"]`));
}

function rowWrap(page: Page, id: string) {
	return page.getByTestId("thread-row-wrap").filter({ has: rowOf(page, id) });
}

async function receiptCount(page: Page, id: string, option: string) {
	const res = await page.request.get(
		`/api/investigations/${id}/events?limit=200`,
	);
	expect(res.status(), await res.text()).toBe(200);
	const { events }: InvestigationEventsPage = await res.json();
	return events.filter(
		(event) =>
			event.kind === "agent_step" && event.text === BASIC_JOURNEY.reply(option),
	).length;
}

async function answer(
	page: Page,
	id: string,
	action: "allow" | "deny",
	option: string,
) {
	const button = page.getByTestId(`ask-dock-${action}`);
	await expect(button).toBeVisible();
	const dock = page.getByTestId("ask-dock");
	await expect(dock.getByTestId("ask-dock-title")).toHaveText(COMMAND);
	const previous = await receiptCount(page, id, option);
	const askId = await dock.getAttribute("data-ask-id");
	const response = page.waitForResponse(
		(res) =>
			res.request().method() === "POST" &&
			new URL(res.url()).pathname === `/api/investigations/${id}/asks/${askId}`,
	);
	await button.click();
	const res = await response;
	expect(res.status(), await res.text()).toBe(200);
	expect(await res.json()).toEqual({
		outcome: action === "allow" ? "approved" : "denied",
	});
	await expect.poll(() => receiptCount(page, id, option)).toBe(previous + 1);
	await expect(dock).toHaveCount(0);
	await finished(page, id);
}

async function assertAlwaysBlocked(page: Page, id: string, option: string) {
	const dock = page.getByTestId("ask-dock");
	await expect(dock.getByTestId("ask-dock-title")).toHaveText(COMMAND);
	const response = page.waitForResponse(
		(res) =>
			res.request().method() === "POST" &&
			new URL(res.url()).pathname.startsWith(`/api/investigations/${id}/asks/`),
	);
	await dock.getByTestId("ask-dock-always").click();
	const res = await response;
	expect(res.request().postDataJSON()).toMatchObject({
		answer: { kind: "permission", decision: "approve", scope: "always" },
	});
	expect(res.status(), await res.text()).toBe(400);
	expect(await res.json()).toMatchObject({
		code: "BAD_REQUEST",
		message: "Always allow is for a schedule's runs.",
	});
	await expect(dock.getByTestId("ask-dock-title")).toHaveText(COMMAND);
	await expect(reply(page, BASIC_JOURNEY.reply(option))).toHaveCount(0);
}

async function openAndAssertPr(
	page: Page,
	id: string,
	url: string,
	title: string,
) {
	const res = await page.request.post(`/api/threads/${id}/pull-requests`, {
		data: { url },
	});
	expect(res.status(), await res.text()).toBe(200);
	const pr: PullRequest = await res.json();
	expect(pr).toMatchObject({ number: NUMBER, url });
	await page.reload();
	await page.getByTestId("panel-toggle").click();
	await page.getByTestId("pr-row").getByRole("button").click();
	await expect(page.getByTestId("pr-view-title")).toHaveText(title);
	await expect(
		page.getByRole("link", { name: "Open on the host" }),
	).toHaveAttribute("href", url);
	await page.getByTestId("pr-view-back").click();
}

async function assertFolderOpen(page: Page, id: string, dir: string) {
	const log = join(stackWorkspace(), OPENER_LOG);
	const opened = page.waitForResponse((res) =>
		new URL(res.url()).pathname.endsWith(
			`/run-workspaces/${id}/open-in-editor`,
		),
	);
	await page.getByTestId("details-open-with").click();
	await page.getByTestId("menu-openIn.system").click();
	const res = await opened;
	expect(res.status(), await res.text()).toBe(200);
	expect(await res.json()).toEqual({ opened: true, editor: "system" });
	expect(
		JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1) ?? "null"),
	).toEqual({
		command: OPENER,
		args: [realpathSync(dir)],
	});
}

async function openFile(page: Page) {
	await page.getByTestId("panel-tab-files").click();
	await page.getByTestId("files-mode-all").click();
	await page
		.getByRole("tree", { name: /All files at/ })
		.getByRole("treeitem", { name: "README.txt" })
		.click();
	await expect(
		page.getByTestId("file-view-code").getByText(DOCUMENT, { exact: true }),
	).toBeVisible();
}

for (const agentId of HARNESS_IDS) {
	for (const host of hosts) {
		test(`[${agentId} / ${host.id}] add a project, start and reopen chat, continue, answer asks, use the sidebar and settle`, async ({
			page,
		}, testInfo) => {
			const agent = await prepareBasicAgent(page, agentId, testInfo);
			try {
				const root = join(stackWorkspace(), "journey-fixtures");
				mkdirSync(root, { recursive: true });
				const dir = mkdtempSync(join(root, `basic-${agentId}-${host.id}-`));
				const name = basename(dir);
				git(dir, "init", "-q", "-b", "main");
				writeFileSync(join(dir, "README.txt"), `${DOCUMENT}\n`);
				git(dir, "add", "README.txt");
				git(dir, "commit", "-qm", "Fixture");
				const remote = host.domain
					? `https://${host.domain}/${OWNER}/${name}`
					: null;
				if (remote) git(dir, "remote", "add", "origin", `${remote}.git`);

				const id =
					await test.step("Add and open the local project, then start a thread and read its reply", async () => {
						await addProject(page, dir, name);
						await send(page, `Start the journey in ${name}`);
						await expect(page).toHaveURL(/\/threads\/[^/?]+$/);
						const id = new URL(page.url()).pathname.split("/").at(-1) ?? "";
						await expect(reply(page, START_REPLY)).toBeVisible();
						await finished(page, id);
						expect((await runOf(page, id)).harness).toBe(agentId);
						return id;
					});

				await test.step("Click the existing thread and read its recorded reply", async () => {
					await page.getByTestId("nav-new").click();
					await expect(page).toHaveURL(/\/new(?:\?|$)/);
					await rowOf(page, id).click();
					await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
					await expect(reply(page, START_REPLY)).toBeVisible();
				});

				await test.step("Continue on the same thread after reload", async () => {
					await page.reload();
					const accepted = page.waitForResponse(
						(res) =>
							res.request().method() === "POST" &&
							new URL(res.url()).pathname ===
								`/api/investigations/${id}/messages`,
					);
					await send(page, "Continue the journey");
					const res = await accepted;
					expect(res.status(), await res.text()).toBe(202);
					expect(await res.json()).toMatchObject({ state: "resumed" });
					await expect(reply(page, FOLLOW_UP_REPLY)).toBeVisible();
					await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
					await finished(page, id);
				});

				await test.step("Allow once, then reject the same tool on its next request", async () => {
					await send(page, BASIC_JOURNEY.prompts.once);
					await expect(page.getByTestId("ask-dock-title")).toHaveText(COMMAND);
					await test.step("Known failure: clicking a thread waiting for approval opens its ask instead of chat", async () => {
						await page.getByTestId("nav-new").click();
						await expect(page).toHaveURL(/\/new(?:\?|$)/);
						const row = rowOf(page, id);
						await expect(row).toHaveAttribute("data-state", "approval");
						await expect(
							rowWrap(page, id).getByTestId("row-answer"),
						).toBeAttached();
						await row.click();
						await expect(page.getByTestId("row-ask-subject")).toHaveText(
							COMMAND,
						);
						await expect(page).toHaveURL(/\/new(?:\?|$)/);
					});
					await page.goto(`/threads/${id}`);
					await answer(page, id, "allow", agent.once);
					await expect(
						reply(page, BASIC_JOURNEY.reply(agent.once)),
					).toHaveCount(1);
					await send(page, BASIC_JOURNEY.prompts.reject);
					await answer(page, id, "deny", agent.reject);
					await expect(
						reply(page, BASIC_JOURNEY.reply(agent.reject)),
					).toHaveCount(1);
				});

				const always = agent.always;
				if (always) {
					await test.step("Known failure: Always allow in an interactive thread is rejected as schedule-only", async () => {
						await send(page, BASIC_JOURNEY.prompts.always);
						await assertAlwaysBlocked(page, id, always);
						await answer(page, id, "deny", agent.reject);
					});
				}

				if (always && agentId === "opencode") {
					await test.step("Known failure on live updates: an identical OpenCode reply can be missing until reload", async () => {
						expect(await receiptCount(page, id, agent.reject)).toBe(2);
						const rejected = reply(page, BASIC_JOURNEY.reply(agent.reject));
						await expect(rejected.first()).toBeVisible();
						const visible = await rejected.count();
						expect([1, 2]).toContain(visible);
						if (visible === 1)
							testInfo.annotations.push({
								type: "known failure",
								description:
									"Live chat shows one of two stored OpenCode replies",
							});
						await page.reload();
						await expect(rejected).toHaveCount(2);
					});
					await test.step("Known failure: after Always allow, OpenCode still shows Ask always in Settings and asks again", async () => {
						await page.goto("/settings?tab=permissions");
						const setting = page.getByTestId(
							`permissions-agent-${agentId}-select`,
						);
						await expect(setting).toHaveText("Ask always");
						await expect(
							page
								.getByTestId("permissions-settings")
								.getByText(COMMAND, { exact: true }),
						).toHaveCount(0);
						await rowOf(page, id).click();
						await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
						await expect(page.getByTestId("thread-page")).toBeVisible();
						await send(page, BASIC_JOURNEY.prompts.again);
						await answer(page, id, "deny", agent.reject);
					});
				}

				await test.step("Known failure: opening the right panel hides the local folder action", async () => {
					await page.getByTestId("panel-toggle").click();
					const panel = page.getByTestId("thread-panel");
					await expect(
						panel.getByTestId("panel-section-machine"),
					).toBeVisible();
					await expect(panel.getByTestId("details-open-with")).toHaveCount(0);
					await panel
						.getByRole("button", { name: "Close the panel", exact: true })
						.click();
				});

				await test.step("Open the folder through the docked details action", async () => {
					const run = await runOf(page, id);
					expect(
						run.workspace?.repos.map((repo) => normalize(repo.url)),
					).toEqual([dir]);
					await assertFolderOpen(page, id, run.workspace?.cwd ?? "");
				});

				const path = hostFixtures[host.id].prPath;
				if (remote && path) {
					await test.step("Open the linked change request from the right panel", () =>
						openAndAssertPr(
							page,
							id,
							`${remote}/${path}`,
							host.id === "bitbucket" ? `${OWNER}/${name}` : HOSTED_TITLE,
						));
				} else {
					await test.step("A folder without a code host has no change request", async () => {
						await page.getByTestId("panel-toggle").click();
						await expect(
							page.getByTestId("panel-section-machine"),
						).toBeVisible();
						await expect(page.getByTestId("pr-row")).toHaveCount(0);
					});
				}
				await test.step("Open the checkout's committed file from the right panel", () =>
					openFile(page));

				await test.step("Settle the thread from its list row", async () => {
					const sidebar = page.getByTestId("sidebar");
					const row = rowOf(page, id);
					await row.hover();
					await rowWrap(page, id).getByTestId("thread-settle").click();
					await expect(page.getByTestId("settle-undo")).toBeEnabled();
					await expect(
						sidebar
							.getByTestId("thread-section-threads")
							.locator(`[data-id="${id}"]`),
					).toHaveCount(0);
					const updateList = sidebar.getByTestId("list-update");
					if (await updateList.isVisible())
						await test.step("Known failure: the list-update button can cover the Settled disclosure", async () => {
							await expect(updateList).toHaveAccessibleName(
								"1 row moved. Update the list",
							);
							await updateList.click();
							await expect(updateList).toHaveCount(0);
						});
					const settled = sidebar.getByTestId("settled-toggle");
					if ((await settled.getAttribute("aria-expanded")) === "false")
						await settled.press("Enter");
					await expect(
						sidebar
							.getByTestId("thread-section-settled")
							.getByRole("link")
							.and(row),
					).toBeVisible();
				});
			} finally {
				await agent.cleanup();
			}
		});
	}
}
