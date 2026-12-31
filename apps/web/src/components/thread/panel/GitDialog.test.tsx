// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { notifyManager } from "@tanstack/react-query";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type ApiRequest, renderWithAppSync } from "@/test/render";
import { GitDialog } from "./GitDialog";

beforeAll(() => notifyManager.setNotifyFunction((notify) => act(notify)));
afterAll(() => notifyManager.setNotifyFunction((notify) => notify()));

const FILES = Array.from({ length: 100 }, (_, i) => `src/f${i}.ts`);

const preview = {
	files: FILES,
	revision: "rev1",
	branch: "feat/a",
	message: "Update files",
	head: "0123456789abcdef",
	base: "main",
	title: "t",
	body: "",
	host: "github",
	destination: "origin",
};

async function open(over: Partial<typeof preview> = {}, suggested = "x") {
	const sent: ApiRequest[] = [];
	const app = renderWithAppSync(
		<GitDialog
			id="t1"
			repository="api"
			action="commit"
			suggested={suggested}
			onClose={vi.fn()}
			onDone={vi.fn()}
		/>,
		{
			api: {
				"threads.gitAction": (req: ApiRequest) => {
					sent.push(req);
					const cmd = (req.body as { command: { action: string } }).command;
					return cmd.action === "preview"
						? { message: "ok", preview: { ...preview, ...over } }
						: { message: "Committed" };
				},
			},
		},
	);
	await vi.waitFor(() =>
		expect(document.body.querySelector('[role="checkbox"]')).not.toBeNull(),
	);
	return { app, sent };
}

const boxes = () =>
	[...document.body.querySelectorAll<HTMLElement>('[role="checkbox"]')].filter(
		(b) => FILES.some((f) => b.closest("label")?.textContent === f),
	);
const selectAll = () =>
	[...document.body.querySelectorAll<HTMLElement>('[role="checkbox"]')].find(
		(b) => b.closest("label")?.textContent?.trim() === "Select all",
	);
const click = (el: HTMLElement | undefined) =>
	act(async () => {
		el?.click();
	});
const checked = () =>
	boxes().filter((b) => b.getAttribute("aria-checked") === "true").length;

describe("GitDialog commit file selection", () => {
	it("checks all 100 changed files initially and enables Commit", async () => {
		await open();
		expect(boxes()).toHaveLength(100);
		expect(checked()).toBe(100);
		expect(selectAll()?.getAttribute("aria-checked")).toBe("true");
		const submit = document.body.querySelector<HTMLButtonElement>(
			"button[type=submit]",
		);
		expect(submit?.textContent).toBe("Commit");
		expect(submit?.disabled).toBe(false);
	});

	it("shows Select all as mixed after one file is unchecked", async () => {
		await open();
		await click(boxes()[3]);
		expect(checked()).toBe(99);
		expect(boxes()[3]?.getAttribute("aria-checked")).toBe("false");
		expect(selectAll()?.getAttribute("aria-checked")).toBe("mixed");
	});

	it("clears every file, blocks Commit, then reselects all 100", async () => {
		await open();
		await click(selectAll());
		expect(checked()).toBe(0);
		expect(selectAll()?.getAttribute("aria-checked")).toBe("false");
		const submit = document.body.querySelector<HTMLButtonElement>(
			"button[type=submit]",
		);
		expect(submit?.disabled).toBe(true);
		expect(document.body.textContent).toContain("Select files to commit.");
		await click(selectAll());
		expect(checked()).toBe(100);
		expect(selectAll()?.getAttribute("aria-checked")).toBe("true");
		expect(submit?.disabled).toBe(false);
	});

	it("sends exactly the files left checked", async () => {
		const { sent } = await open();
		await click(selectAll());
		await click(boxes()[0]);
		await click(boxes()[99]);
		await act(async () => {
			document.body
				.querySelector<HTMLButtonElement>("button[type=submit]")
				?.click();
		});
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		expect(sent[1]?.body).toMatchObject({
			command: {
				action: "commit",
				files: ["src/f0.ts", "src/f99.ts"],
				message: "Update files",
				revision: "rev1",
			},
		});
	});
});

describe("GitDialog commit on a detached HEAD", () => {
	const branchInput = () =>
		[...document.body.querySelectorAll<HTMLLabelElement>("label")]
			.find((l) => l.textContent?.startsWith("Branch name"))
			?.querySelector<HTMLInputElement>("input");

	it("shows the suggested branch name and sends the edited one with the commit", async () => {
		const { sent } = await open({ branch: "" }, "pl/suggested");
		expect(branchInput()?.value).toBe("pl/suggested");
		const input = branchInput() as HTMLInputElement;
		await act(async () => {
			const set = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			set?.call(input, "feat/mine");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			document.body
				.querySelector<HTMLButtonElement>("button[type=submit]")
				?.click();
		});
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		expect(sent[1]?.body).toMatchObject({
			command: { action: "commit", branch: "feat/mine", revision: "rev1" },
		});
	});
});
