// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/agents @area:thread

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

type Instance = {
	id: string;
	home: string;
	label: string;
	signIn?: { command: string };
	signOut?: { command: string };
};

const harness = "claude-code";
const settings = "/settings?tab=agent&agent=claude-code";
const binaries = ["claude-agent-acp", "claude"];

function workspace() {
	const dir = process.env.PRISMALENS_E2E_WORKSPACE_DIR;
	if (!dir) throw new Error("The journey needs its own stack workspace");
	return dir;
}

function shell(command: string, configDir?: string) {
	const windows = process.platform === "win32";
	const shellPath = windows
		? join(
				process.env.SystemRoot ?? "C:\\Windows",
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell.exe",
			)
		: "/bin/sh";
	const args = windows ? ["-NoProfile", "-NonInteractive", "-Command"] : ["-c"];
	return execFileSync(shellPath, [...args, command], {
		encoding: "utf8",
		env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
		windowsHide: true,
	}).trim();
}

async function addInstance(page: Page, label: string): Promise<Instance> {
	const response = await page.request.post("/api/settings/agent-instances", {
		data: { harness, label },
	});
	expect(response.status(), await response.text()).toBe(200);
	const instance = (await response.json()) as Instance;
	expect(instance.label).toBe(label);
	return instance;
}

async function selectDefaultAgent(page: Page, id: string) {
	const response = await page.request.patch("/api/settings/harness", {
		data: { harness: id },
	});
	expect(response.status(), await response.text()).toBe(200);
}

async function check(page: Page, instance: Instance, state: string) {
	await page.getByTestId(`agent-instance-check-${instance.id}`).click();
	await expect(
		page.getByTestId(`agent-instance-state-${instance.id}`),
	).toHaveText(state);
}

async function copyAndRun(
	page: Page,
	instance: Instance,
	action: "sign-in" | "sign-out",
) {
	const chip = page.getByTestId(`agent-instance-${action}-${instance.id}-copy`);
	await expect(chip).toBeVisible();
	const response = await page.request.get("/api/settings/harnesses");
	expect(response.status(), await response.text()).toBe(200);
	const { instances } = (await response.json()) as { instances: Instance[] };
	const row = instances.find(({ id }) => id === instance.id);
	const command = (action === "sign-in" ? row?.signIn : row?.signOut)?.command;
	if (!command) throw new Error(`No ${action} command for ${instance.label}`);
	await expect(chip.locator("code")).toHaveText(command);
	await chip.getByRole("button", { name: "Copy command", exact: true }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(command);
	shell(command);
}

async function sendFromComposer(page: Page, option: string, prompt: string) {
	await visit(page, "/new");
	await page.getByTestId("composer-instance").click();
	await page.getByTestId(`composer-instance-${option}`).click();
	await page.getByTestId("composer-input").fill(prompt);
	await page.getByTestId("composer-send").click();
	await expect(page).toHaveURL(/\/threads\/[^/]+$/);
}

function accountReply(
	page: Page,
	account: string,
	apiKey: boolean,
	authToken: boolean,
) {
	return page
		.getByTestId("transcript")
		.getByText(
			`Account ${account}; API key ${apiKey}; auth token ${authToken}`,
			{ exact: true },
		);
}

test("Sign in, Check, Run and Sign out stay within the selected instance", async ({
	page,
	agents,
}) => {
	agents.install(binaries, "instance-auth");
	try {
		shell("claude auth login");
		expect(shell("claude auth status")).toBe('{"account":"external"}');
		const a = await addInstance(page, "Instance A");
		const b = await addInstance(page, "Instance B");
		expect(a.home).toBe(join(workspace(), "agents", "instances", a.id, "home"));

		await selectDefaultAgent(page, harness);

		await test.step("Run the copy command when the paired browser has no terminal", async () => {
			await page
				.context()
				.grantPermissions(["clipboard-read", "clipboard-write"]);
			await page.setViewportSize({ width: 390, height: 844 });
			await visit(page, settings, "agent-detail");
			await expect(
				page.getByTestId(`agent-instance-sign-in-${a.id}-copy`),
			).toBeVisible();
			await check(page, a, "Sign-in needed");
			await check(page, b, "Sign-in needed");
			await copyAndRun(page, a, "sign-in");
			expect(shell("claude auth status", a.home)).toBe(
				JSON.stringify({ account: a.id }),
			);
			await check(page, a, "Ready");
			await expect(page.getByTestId(`agent-instance-state-${b.id}`)).toHaveText(
				"Sign-in needed",
			);
		});

		await page.setViewportSize({ width: 1280, height: 720 });
		await sendFromComposer(
			page,
			a.id,
			"Which account is this isolated run using?",
		);
		await expect(accountReply(page, a.id, false, false)).toBeVisible();

		await page.setViewportSize({ width: 390, height: 844 });
		await visit(page, settings, "agent-instances");
		await copyAndRun(page, a, "sign-out");
		expect(existsSync(join(a.home, ".credentials.json"))).toBe(false);
		await check(page, a, "Sign-in needed");
		await expect(page.getByTestId(`agent-instance-state-${b.id}`)).toHaveText(
			"Sign-in needed",
		);
		expect(shell("claude auth status", b.home)).toBe("null");
		expect(shell("claude auth status")).toBe('{"account":"external"}');

		await page.setViewportSize({ width: 1280, height: 720 });
		await sendFromComposer(page, "own", "Which account is my own login using?");
		await expect(accountReply(page, "external", true, true)).toBeVisible();

		await selectDefaultAgent(page, "opencode");
		await visit(page, "/new");
		await page.getByTestId("agent-picker").click();
		await expect(page.getByTestId("rail-opencode")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("composer-instance")).toHaveCount(0);
	} finally {
		shell("claude auth logout");
	}
});

test("An isolated run discards host API keys and auth tokens", async ({
	page,
	agents,
}) => {
	agents.install(binaries, "instance-auth");
	const instance = await addInstance(page, "Credential check");
	shell("claude auth login", instance.home);
	try {
		const response = await page.request.post("/api/threads", {
			data: {
				subject: { kind: "none" },
				text: "Which credentials reached the isolated run?",
				harness,
				agentInstance: instance.id,
			},
		});
		expect(response.status(), await response.text()).toBe(200);
		const { threadId } = (await response.json()) as {
			threadId: string;
		};
		await visit(page, `/threads/${threadId}`, "transcript");
		await expect(accountReply(page, instance.id, false, false)).toBeVisible();
	} finally {
		shell("claude auth logout", instance.home);
	}
});

test("OpenCode 1.19.6 answers in an isolated instance, creates instance data and preserves host auth bytes", async ({
	page,
}) => {
	const binary = process.env.PRISMALENS_E2E_LIVE_OPENCODE;
	test.skip(
		!binary,
		"Set PRISMALENS_E2E_LIVE_OPENCODE to a scratch OpenCode 1.19.6 binary",
	);
	if (!binary) throw new Error("OpenCode binary is missing");
	test.setTimeout(120_000);
	expect(
		Object.keys(process.env).filter((key) => /_API_KEY$/i.test(key)),
	).toEqual([]);
	expect(
		execFileSync(binary, ["--version"], {
			windowsHide: true,
			encoding: "utf8",
		}).trim(),
	).toBe("1.19.6");
	const dataHome = process.env.XDG_DATA_HOME;
	if (!dataHome)
		throw new Error("The live journey needs a scratch XDG_DATA_HOME");
	const auth = join(dataHome, "opencode", "auth.json");
	const model = "opencode/deepseek-v4.1-flash-free";
	mkdirSync(join(dataHome, "opencode"), { recursive: true });
	const original = Buffer.from("{}\n");
	writeFileSync(auth, original, { flag: "wx" });

	const setup = await page.request.patch("/api/settings/harness", {
		data: {
			harness: "opencode",
			binaryPaths: { opencode: binary },
			models: { opencode: model },
			threadTitles: { enabled: false },
		},
	});
	expect(setup.status(), await setup.text()).toBe(200);
	await visit(page, "/settings?tab=agent&agent=opencode", "agent-instances");
	const label = "OpenCode isolated";
	await page.getByTestId("agent-instance-label").fill(label);
	const created = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/settings/agent-instances") &&
			response.request().method() === "POST",
	);
	await page.getByTestId("agent-instance-create").click();
	const response = await created;
	expect(response.status(), await response.text()).toBe(200);
	const instance = (await response.json()) as Instance;
	expect(instance.label).toBe(label);
	await check(page, instance, "Ready");
	await sendFromComposer(page, instance.id, "Reply with exactly ISOLATED_OK");
	await expect(
		page.getByTestId("transcript").getByText("ISOLATED_OK", { exact: true }),
	).toBeVisible({ timeout: 60_000 });
	const id = new URL(page.url()).pathname.split("/").at(-1);
	await expect
		.poll(
			async () => {
				const thread = await page.request.get(`/api${threadPath(String(id))}`);
				if (!thread.ok())
					throw new Error(`Reading thread returned ${thread.status()}`);
				return thread.json();
			},
			{ timeout: 30_000 },
		)
		.toMatchObject({ agentInstance: instance.id, model, status: "completed" });
	expect(readFileSync(auth)).toEqual(original);
	expect(statSync(join(instance.home, "data", "opencode")).isDirectory()).toBe(
		true,
	);
});
