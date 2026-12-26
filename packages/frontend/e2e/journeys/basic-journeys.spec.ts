// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core @area:thread/panel/pr

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import {
	errors,
	expect,
	type Locator,
	type Page,
	type TestInfo,
} from "@playwright/test";
import { CODE_HOSTS, memberOf } from "@prismalens/config/code-hosts";
import { HARNESS_IDS } from "@prismalens/config/harness";
import type {
	InvestigationEventsPage,
	InvestigationWithRelations,
	PullRequest,
	ThreadAsks,
} from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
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
import { openNewThread } from "../new-thread";
import { test } from "../steps/fixtures";
import { BASIC_JOURNEY, prepareBasicAgent } from "./basic-journey-agent";
import { advanceBasicJourneyClock } from "./basic-journey-clock";
import { escapeRegExp } from "./default-agent";
import { git } from "./fresh-workspace";
import { openFromList } from "./panel-tabs";

const {
	ready: START_REPLY,
	continued: FOLLOW_UP_REPLY,
	command: COMMAND,
} = BASIC_JOURNEY;
const DOCUMENT = "Read this from the local checkout.";
const REMOTES_CACHE_MS = 60_000;
const STALE_REMOTE = "a freshly added project is missing from cached remotes";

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

function checkout(label: string, domain: string | null) {
	const root = join(stackWorkspace(), "journey-fixtures");
	mkdirSync(root, { recursive: true });
	const dir = mkdtempSync(join(root, `basic-${label}-`));
	const name = basename(dir);
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "README.txt"), `${DOCUMENT}\n`);
	git(dir, "add", "README.txt");
	git(dir, "commit", "-qm", "Fixture");
	const remote = domain ? `https://${domain}/${OWNER}/${name}` : null;
	if (remote) git(dir, "remote", "add", "origin", `${remote}.git`);
	return { dir, name, remote };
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

async function readPermissionReply(page: Page, option: string) {
	const receipt = reply(page, BASIC_JOURNEY.reply(option));
	const newest = page.getByTestId("transcript-new");
	await expect(receipt.or(newest).first()).toBeVisible();
	if (await newest.isVisible()) {
		await test.step("Jump to the one new reply", async () => {
			await expect(newest).toHaveText("New messages");
			await newest.click();
		});
	}
	await expect(receipt).toHaveCount(1);
}

async function runOf(
	page: Page,
	id: string,
): Promise<InvestigationWithRelations> {
	const res = await page.request.get(`/api${threadPath(id)}`, {
		maxRetries: 2,
		timeout: 25_000,
	});
	expect(res.status(), await res.text()).toBe(200);
	return res.json();
}

async function finished(page: Page, id: string) {
	await expect
		.poll(async () => (await runOf(page, id)).status, { timeout: 30_000 })
		.toBe("completed");
}

function rowOf(page: Page, id: string) {
	return page.getByTestId("thread-row").and(page.locator(`[data-id="${id}"]`));
}

function rowWrap(page: Page, id: string) {
	return page.getByTestId("thread-row-wrap").filter({ has: rowOf(page, id) });
}

async function storedReplyCount(page: Page, id: string, message: string) {
	const res = await page.request.get(`/api${threadPath(id)}/events?limit=200`, {
		maxRetries: 2,
		timeout: 25_000,
	});
	expect(res.status(), await res.text()).toBe(200);
	const { events }: InvestigationEventsPage = await res.json();
	return events.filter(
		(event) => event.kind === "agent_step" && event.text === message,
	).length;
}

async function visibleInLiveChat(locator: Locator) {
	try {
		await locator.waitFor({ state: "visible", timeout: 15_000 });
		return true;
	} catch (error) {
		if (!(error instanceof errors.TimeoutError)) throw error;
		return false;
	}
}

async function permissionDock(page: Page, id: string, testInfo: TestInfo) {
	const dock = page.getByTestId("ask-dock");
	if (!(await visibleInLiveChat(dock))) {
		await expect(rowOf(page, id)).toHaveAttribute("data-state", "approval");
		const res = await page.request.get("/api/threads/asks", { maxRetries: 2 });
		expect(res.status(), await res.text()).toBe(200);
		const { asks }: ThreadAsks = await res.json();
		const pending = asks.filter(({ ask }) => ask.threadId === id);
		expect(pending).toMatchObject([
			{ ask: { kind: "permission", title: COMMAND }, ended: false },
		]);
		if (!(await dock.isVisible())) {
			const bug =
				"The live chat omits an open permission request shown in the thread list";
			await test.step(`Known failure: ${bug}`, async () => {
				testInfo.annotations.push({ type: "known failure", description: bug });
				await page.reload();
			});
		}
		await expect(dock).toHaveAttribute("data-ask-id", pending[0].ask.askId);
	}
	await expect(dock.getByTestId("ask-dock-subject")).toHaveText(COMMAND);
	return dock;
}

async function followUpReply(page: Page, id: string, testInfo: TestInfo) {
	const message = reply(page, FOLLOW_UP_REPLY);
	if (await visibleInLiveChat(message)) return;
	await expect
		.poll(() => storedReplyCount(page, id, FOLLOW_UP_REPLY), {
			timeout: 30_000,
		})
		.toBe(1);
	if (await message.isVisible()) return;
	const bug = "The live chat omits a follow-up reply stored in the thread";
	await test.step(`Known failure: ${bug}`, async () => {
		testInfo.annotations.push({ type: "known failure", description: bug });
		await page.reload();
		await expect(message).toBeVisible();
	});
}

async function answer(
	page: Page,
	id: string,
	action: "allow" | "always" | "deny",
	option: string,
	testInfo: TestInfo,
) {
	const dock = await permissionDock(page, id, testInfo);
	const button = dock.getByTestId(`ask-dock-${action}`);
	await expect(button).toBeVisible();
	const message = BASIC_JOURNEY.reply(option);
	const previous = await storedReplyCount(page, id, message);
	const askId = await dock.getAttribute("data-ask-id");
	const response = page.waitForResponse(
		(res) =>
			res.request().method() === "POST" &&
			new URL(res.url()).pathname === `/api${threadPath(id)}/asks/${askId}`,
	);
	await button.click();
	const res = await response;
	expect(res.request().postDataJSON()).toMatchObject({
		answer:
			action === "deny"
				? { kind: "permission", decision: "deny" }
				: {
						kind: "permission",
						decision: "approve",
						scope: action === "allow" ? "once" : "always",
					},
	});
	expect(res.status(), await res.text()).toBe(200);
	expect(await res.json()).toEqual({
		outcome: action === "deny" ? "denied" : "approved",
		...(action === "always"
			? {
					standing: {
						kind: "exact",
						label: COMMAND,
						place: "project",
						id: expect.stringMatching(/^[0-9a-f-]{36}$/),
					},
				}
			: {}),
	});
	await expect
		.poll(() => storedReplyCount(page, id, message))
		.toBe(previous + 1);
	await expect(dock).toHaveCount(0);
	await finished(page, id);
}

async function openAndAssertPr(
	page: Page,
	id: string,
	url: string,
	testInfo: TestInfo,
) {
	const link = () =>
		page.request.post(`/api/threads/${id}/pull-requests`, {
			data: { url },
			timeout: 30_000,
		});
	let res = await link();
	if (res.status() === 400) {
		await test.step(`Known failure: ${STALE_REMOTE}`, async () => {
			const kind = url.includes("/-/merge_requests/")
				? "merge request"
				: "pull request";
			expect(await res.json()).toMatchObject(staleRemoteError(kind));
			testInfo.annotations.push({
				type: "known failure",
				description: STALE_REMOTE,
			});
			await advanceBasicJourneyClock(stackWorkspace(), REMOTES_CACHE_MS);
		});
		res = await link();
	}
	expect(res.status(), await res.text()).toBe(200);
	const pr: PullRequest = await res.json();
	const canonicalUrl = url.toLowerCase();
	expect(pr).toMatchObject({ number: NUMBER, url: canonicalUrl });
	await page.reload();
	await page.getByTestId("panel-toggle").click();
	await openFromList(page, "pull-requests");
	await page.getByTestId("pr-row").getByRole("button").click();
	await expect(page.getByTestId("pr-view-title")).toHaveText(HOSTED_TITLE);
	await expect(
		page.getByRole("link", { name: "Open on the host" }),
	).toHaveAttribute("href", canonicalUrl);
}

function staleRemoteError(kind: "merge request" | "pull request") {
	return {
		code: "BAD_REQUEST",
		message: `That ${kind} is not on a repository PrismaLens knows. Add the repository first.`,
	};
}

async function assertStaleRemote(page: Page, id: string, firstUrl: string) {
	const path = `/api/threads/${id}/pull-requests`;
	const link = (url: string) =>
		page.request.post(path, { data: { url }, maxRetries: 2, timeout: 30_000 });
	await advanceBasicJourneyClock(stackWorkspace(), REMOTES_CACHE_MS);
	const warmed = await link(firstUrl);
	expect(warmed.status(), await warmed.text()).toBe(200);
	const { dir, name, remote } = checkout("remotes-cache", "gitlab.com");
	await addProject(page, dir, name);
	const url = `${remote}/${hostFixtures.gitlab.prPath}`;
	const refused = await link(url);
	expect(refused.status(), await refused.text()).toBe(400);
	expect(await refused.json()).toMatchObject(staleRemoteError("merge request"));
	await advanceBasicJourneyClock(stackWorkspace(), REMOTES_CACHE_MS);
	const accepted = await link(url);
	expect(accepted.status(), await accepted.text()).toBe(200);
	expect(await accepted.json()).toMatchObject({
		number: NUMBER,
		url: url.toLowerCase(),
	});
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
	const event = JSON.parse(
		readFileSync(log, "utf8").trim().split("\n").at(-1) ?? "null",
	) as { command: string; args: string[] };
	expect(isAbsolute(event.command), event.command).toBe(true);
	expect(basename(event.command).toLowerCase()).toBe(OPENER);
	expect(event.args.map((arg) => realpathSync.native(arg))).toEqual([
		realpathSync.native(dir),
	]);
}

async function openFile(page: Page) {
	await openFromList(page, "files");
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
			const setupStarted = Date.now();
			const agent = await prepareBasicAgent(page, agentId, testInfo);
			try {
				const { dir, name, remote } = checkout(
					`${agentId}-${host.id}`,
					host.domain,
				);
				// A cold runner can spend half the budget on setup; the journey keeps its own.
				testInfo.setTimeout(testInfo.timeout + Date.now() - setupStarted);

				const id =
					await test.step("Add and open the local project, then start a thread and read its reply", async () => {
						await addProject(page, dir, name);
						await page.getByTestId("project-go-new").click();
						await expect(page).toHaveURL(/\/new\?project=/);
						await send(page, `Start the journey in ${name}`);
						await expect(page).toHaveURL(/\/threads\/[^/?]+$/);
						const id = new URL(page.url()).pathname.split("/").at(-1) ?? "";
						await expect(reply(page, START_REPLY)).toBeVisible({
							timeout: 30_000,
						});
						await finished(page, id);
						expect((await runOf(page, id)).harness).toBe(agentId);
						return id;
					});

				await test.step("Click the existing thread and read its recorded reply", async () => {
					await openNewThread(page);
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
							new URL(res.url()).pathname === `/api${threadPath(id)}/messages`,
					);
					await send(page, "Continue the journey");
					const res = await accepted;
					expect(res.status(), await res.text()).toBe(202);
					expect(await res.json()).toMatchObject({ state: "resumed" });
					await followUpReply(page, id, testInfo);
					await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
					await finished(page, id);
				});

				await test.step("Allow once, then reject the same tool on its next request", async () => {
					await send(page, BASIC_JOURNEY.prompts.once);
					await permissionDock(page, id, testInfo);
					await test.step("Open the same ask from the sidebar by pointing at its row or with Space, and from the row in chat", async () => {
						await openNewThread(page);
						await expect(page).toHaveURL(/\/new(?:\?|$)/);
						const row = rowOf(page, id);
						const wrap = rowWrap(page, id);
						const card = page.getByTestId("row-ask-card");
						const subject = card.getByTestId("row-ask-subject");
						await expect(row).toHaveAttribute("data-state", "approval");
						await wrap.hover();
						await expect(card).toBeVisible();
						await expect(subject).toHaveText(COMMAND);
						await expect(page).toHaveURL(/\/new(?:\?|$)/);
						await row.press("Escape");
						await expect(card).toHaveCount(0);

						await row.press("Space");
						await expect(card).toBeVisible();
						await expect(subject).toHaveText(COMMAND);
						await expect(page).toHaveURL(/\/new(?:\?|$)/);
						await row.press("Escape");
						await expect(card).toHaveCount(0);

						await row.click();
						await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
						const dock = page.getByTestId("ask-dock");
						await expect(dock).toBeVisible();
						await expect(dock.getByTestId("ask-dock-subject")).toHaveText(
							COMMAND,
						);
						await expect(card).toHaveCount(0);
					});
					await answer(page, id, "allow", agent.once, testInfo);
					await readPermissionReply(page, agent.once);
					await send(page, BASIC_JOURNEY.prompts.reject);
					await answer(page, id, "deny", agent.reject, testInfo);
					await readPermissionReply(page, agent.reject);
				});

				await test.step("Always allow answers this agent once, and the same command then runs unasked", async () => {
					await send(page, BASIC_JOURNEY.prompts.always);
					await answer(page, id, "always", agent.once, testInfo);
					await send(page, BASIC_JOURNEY.prompts.always);
					await expect
						.poll(
							() => storedReplyCount(page, id, BASIC_JOURNEY.reply(agent.once)),
							{ timeout: 30_000 },
						)
						.toBe(3);
					await finished(page, id);
					await expect(page.getByTestId("ask-dock")).toHaveCount(0);
				});

				await test.step("Settings keeps the agent's Ask always default, lists the allowed command and takes it back", async () => {
					await page.goto("/settings?tab=permissions");
					const setting = page.getByTestId(
						`permissions-agent-${agentId}-select`,
					);
					await expect(setting).toHaveText("Ask always");
					const allowed = page
						.getByTestId("permissions-always-row")
						.filter({ hasText: name });
					await expect(allowed).toHaveCount(1);
					await expect(allowed).toContainText(COMMAND);
					await allowed.getByTestId("permissions-always-remove").click();
					await expect(allowed).toHaveCount(0);
					// Settings takes the whole window; the list is back on Home.
					await page.getByRole("button", { name: "Back" }).click();
					await rowOf(page, id).click();
					await expect(page).toHaveURL(new RegExp(`/threads/${id}$`));
					await expect(page.getByTestId("thread-page")).toBeVisible();
				});
				await test.step("Taken back, the same command asks again and can be denied", async () => {
					await send(page, BASIC_JOURNEY.prompts.again);
					await answer(page, id, "deny", agent.reject, testInfo);
				});

				if (agentId === "opencode") {
					await test.step("Known failure on live updates: an identical OpenCode reply can be missing until reload", async () => {
						expect(
							await storedReplyCount(
								page,
								id,
								BASIC_JOURNEY.reply(agent.reject),
							),
						).toBe(2);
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
				}

				await test.step("The details box offers the local folder action", async () => {
					await expect(
						page.getByTestId("details-dock").getByTestId("details-open-with"),
					).toBeVisible();
				});

				await test.step("Open the folder through the docked details action", async () => {
					const run = await runOf(page, id);
					expect(
						run.workspace?.repos.map((repo) => realpathSync.native(repo.url)),
					).toEqual([realpathSync.native(dir)]);
					await assertFolderOpen(page, id, run.workspace?.cwd ?? "");
				});

				const path = hostFixtures[host.id].prPath;
				if (remote && path) {
					await test.step("Open the linked change request from the right panel", () =>
						openAndAssertPr(page, id, `${remote}/${path}`, testInfo));
				} else {
					await test.step("A folder without a code host has no change request", async () => {
						await page.getByTestId("panel-toggle").click();
						await openFromList(page, "pull-requests");
						await expect(
							page.locator('[data-tab="pull-requests"]'),
						).toContainText("No pull requests");
						await expect(page.getByTestId("pr-row")).toHaveCount(0);
					});
				}
				await test.step("Open the checkout's committed file from the right panel", () =>
					openFile(page));

				await test.step("Settle the thread from its list row", async () => {
					const sidebar = page.getByTestId("sidebar");
					const row = rowOf(page, id);
					await row.hover();
					const settledResponse = page.waitForResponse(
						(res) =>
							res.request().method() === "POST" &&
							new URL(res.url()).pathname === `/api/threads/${id}/settle`,
					);
					await rowWrap(page, id).getByTestId("thread-settle").click();
					const res = await settledResponse;
					expect(res.status(), await res.text()).toBe(200);
					expect(await res.json()).toMatchObject({
						ids: [id],
						previous: [{ id, settledAt: null }],
					});
					const updateList = sidebar.getByTestId("list-update");
					if (await updateList.isVisible())
						await test.step("Known failure: the list-update button can cover the Settled disclosure", async () => {
							await expect(updateList).toHaveAccessibleName("Update the list");
							await updateList.click();
							await expect(updateList).toHaveCount(0);
						});
					await page.reload();
					const settled = sidebar.getByTestId("settled-toggle");
					await expect(settled).toBeVisible();
					if ((await settled.getAttribute("aria-expanded")) === "false")
						await settled.press("Enter");
					await expect(
						sidebar
							.getByTestId("thread-section-settled")
							.getByRole("link")
							.and(row),
					).toBeVisible();
					await expect(
						sidebar
							.getByTestId("thread-section-threads")
							.getByTestId("thread-row")
							.and(row),
					).toHaveCount(0);
				});
				if (agentId === "codex" && host.id === "gitlab" && remote && path)
					await test.step(`Known failure: ${STALE_REMOTE} until expiry`, () =>
						assertStaleRemote(page, id, `${remote}/${path}`));
				// A person's fork of an interactive-only agent is not automation (#1549).
				if (agentId === "cursor" && host.id === "none")
					await test.step("A person's fork of a Cursor thread runs on Cursor", async () => {
						const text = "Fork the journey by hand";
						const res = await page.request.post(`/api/threads/${id}/fork`, {
							data: { id, mode: "fork", text },
							timeout: 30_000,
						});
						expect(res.status(), await res.text()).toBe(200);
						const { investigationId } = (await res.json()) as {
							investigationId: string;
						};
						await finished(page, investigationId);
						expect((await runOf(page, investigationId)).harness).toBe("cursor");
						await page.goto(`/threads/${investigationId}`);
						await expect(
							page.getByTestId("transcript-operator").filter({ hasText: text }),
						).toHaveCount(1);
						await expect(reply(page, START_REPLY)).toBeVisible();
					});
			} finally {
				await agent.cleanup();
			}
		});
	}
}
