// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What the first-use journeys (#1239) share: a workspace emptied through Settings, Reset data,
 * a fixture git folder, Add project from Home, and a read of the words the app puts on a page.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { HARNESS_REGISTRY } from "@prismalens/config/harness";
import {
	THREAD_RECORDS_PATH,
	threadPath,
} from "@prismalens/contracts/thread-paths";
import {
	apiOriginOf,
	optIntoOwnAdapters,
	setFirstRunDone,
} from "../steps/product";

/** A git call as a person with a name would make it; the machine's own config never leaks in. */
export function git(cwd: string, ...args: string[]): string {
	return execFileSync(
		"git",
		["-c", "user.email=e2e@example.test", "-c", "user.name=E2E", ...args],
		{ cwd, encoding: "utf8" },
	).trim();
}

/** A folder named `name` holding one commit on `branch`: a project no other journey adds. */
export function fixtureRepo(name: string, branch = "main"): string {
	const dir = join(mkdtempSync(join(tmpdir(), "pl-e2e-fixture-")), name);
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", branch);
	writeFileSync(join(dir, "README.txt"), "hello\n");
	git(dir, "add", "README.txt");
	git(dir, "commit", "-q", "-m", "init");
	return dir;
}

/**
 * An empty workspace through Settings, Danger zone, Factory reset (it refuses while runs are live):
 * The projects Reset data leaves go too.
 */
export async function resetWorkspace(page: Page): Promise<void> {
	await expect
		.poll(
			async () => {
				for (const status of ["running", "pending"]) {
					const { data } = (await (
						await page.request.get(
							`/api${THREAD_RECORDS_PATH}?status=${status}&limit=100`,
						)
					).json()) as { data: { id: string }[] };
					for (const r of data)
						await page.request.post(`/api${threadPath(r.id)}/cancel`);
				}
				const reset = await page.request.post(
					"/api/settings/danger/factory-reset",
					{ data: { confirmation: "FACTORY RESET" } },
				);
				return reset.ok();
			},
			{ timeout: 30_000, intervals: [1_000] },
		)
		.toBe(true);
	// Factory reset also brings back first run's screen; journeys start past it, as pairing does.
	const origin = apiOriginOf(test.info().project.use.baseURL);
	await setFirstRunDone(page, true, origin);
	await optIntoOwnAdapters(page, origin);
	const { data } = (await (
		await page.request.get("/api/repositories?limit=100")
	).json()) as { data: { id: string }[] };
	for (const r of data) await page.request.delete(`/api/repositories/${r.id}`);
	await page.request.put("/api/settings/telemetry", {
		data: { choice: "off" },
	});
}

interface Harnesses {
	harnesses: { id: string; installed: boolean; checked: unknown | null }[];
}

const { companionBinary } = HARNESS_REGISTRY.codex;
if (!companionBinary) throw new Error("the registry names no Codex companion");
/** The CLI Codex's adapter drives, installed beside its fake. */
export const CODEX_COMPANION = companionBinary;

/**
 * The agent whose fake the stack's startup sweep never saw: only Codex's fake speaks the modes
 * its own session lists, so a run on it starts; the default fakes were checked at boot.
 */
const LATE_AGENT = {
	id: "codex",
	binary: "codex-acp",
	session: "codex",
} as const;

/**
 * First use's starting point: an agent on PATH that no check has ever read. The stack's startup
 * sweep checked the default fakes and Reset data keeps checks, so Codex's fake is installed after
 * the sweep and the default fakes are taken off PATH. A check lasts for the stack's life: this
 * fails, naming why, on a stack where Codex was already checked.
 */
export async function installUncheckedAgent(
	page: Page,
	agents: {
		install: (binaries: string[], session: string) => void;
		hide: () => void;
	},
): Promise<typeof LATE_AGENT> {
	const read = async () => {
		const res = await page.request.get("/api/settings/harnesses");
		expect(res.ok(), await res.text()).toBe(true);
		return ((await res.json()) as Harnesses).harnesses.find(
			(h) => h.id === LATE_AGENT.id,
		);
	};
	expect(
		(await read())?.checked ?? null,
		`agent ${LATE_AGENT.id} was never checked on this stack`,
	).toBeNull();
	agents.hide();
	agents.install([LATE_AGENT.binary, CODEX_COMPANION], LATE_AGENT.session);
	const row = await read();
	expect(row?.installed, `agent ${LATE_AGENT.id} is on PATH`).toBe(true);
	expect(
		row?.checked ?? null,
		`agent ${LATE_AGENT.id} has no check yet`,
	).toBeNull();
	return LATE_AGENT;
}

/** Home's Add project, typed path and Enter-equivalent submit; leaves the page on the new project. */
export async function addProjectFromHome(
	page: Page,
	dir: string,
): Promise<void> {
	await page.getByTestId("composer-subject").click();
	await page.getByRole("option", { name: "Add project" }).click();
	const dialog = page.getByTestId("add-project-dialog");
	await dialog.getByTestId("add-project-source").fill(dir);
	await dialog.getByTestId("add-project-submit").click();
	await expect(dialog).toBeHidden();
}

/**
 * Adds `dir` through the open Add dialog, or opens the project it already is: a worker's stack
 * keeps it between journeys. Leaves the page on the project.
 */
export async function addOrOpenProject(page: Page, dir: string): Promise<void> {
	await page.getByTestId("add-project-source").fill(dir);
	const open = page.getByTestId("add-project-open");
	const add = page.getByTestId("add-project-submit");
	// Add can be pressed before the card knows the folder is a project, so both presses are retried.
	await expect(async () => {
		if (await open.isVisible()) await open.click({ timeout: 2_000 });
		else await add.click({ timeout: 2_000 });
		await expect(page.getByTestId("project-page")).toBeVisible({
			timeout: 10_000,
		});
	}).toPass({ timeout: 40_000 });
}

/** Elements whose words come from the person's own project or thread, never from the app. */
export const USER_WORDS = [
	'[data-testid="project-name"]',
	// A project folder's name and path, its branch, a list row's source, and folder names on disk.
	'[data-testid="project-repository"] > :nth-child(2) > :first-child',
	'[data-testid="project-repository"] > :nth-child(2) > span > span:last-child',
	'[data-testid="project-folder-branch"]',
	'[data-testid="project-row-source"]',
	'[data-testid="add-project-entry"]',
	'[data-testid="add-project-up"]',
	'[data-testid="thread-title"]',
	'[data-testid="thread-row"]',
	'[data-testid="transcript"]',
].join(",");

/** The words that name an advanced surface, which a first-use resting state never carries. */
export const ADVANCED_WORDS = /incident|alert|service|webhook/i;

/**
 * Every visible text node and accessible name on the page, less the person's own words:
 * the app's own text, which a resting state is held to (#1239 §1).
 */
export async function appText(page: Page): Promise<string[]> {
	return page.evaluate((exclude) => {
		const out: string[] = [];
		const walker = document.createTreeWalker(
			document.body,
			NodeFilter.SHOW_TEXT,
		);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const el = n.parentElement;
			const text = n.textContent?.trim();
			if (!el || !text || el.closest(exclude) || !el.checkVisibility())
				continue;
			out.push(text);
		}
		for (const el of Array.from(document.querySelectorAll("[aria-label]"))) {
			if (el.closest(exclude) || !el.checkVisibility()) continue;
			out.push(el.getAttribute("aria-label") ?? "");
		}
		return out;
	}, USER_WORDS);
}

/** The app-owned strings on the page that name an incident, alert, service or webhook. */
export async function advancedWordsOn(page: Page): Promise<string[]> {
	return (await appText(page)).filter((t) => ADVANCED_WORDS.test(t));
}
