// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	PROJECT_SCRIPT_COMMAND_MAX,
	PROJECT_SCRIPT_NAME_MAX,
	type ProjectMember,
} from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { StoredScript } from "@/lib/script-moments";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ScriptDialog, scriptErrors } from "./ScriptDialog";

const ID = "00000000-0000-4000-8000-000000000001";
const MEMBER = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const member = (
	n: number,
	relative: string,
	over: Partial<ProjectMember> = {},
): ProjectMember => ({
	id: MEMBER(n),
	path: `/work/shop/${relative}`,
	relative,
	added: false,
	ignored: false,
	missing: false,
	destination: relative,
	override: {},
	...over,
});
const SEVERAL = [
	member(2, ""),
	member(3, "api"),
	member(4, "web"),
	member(5, "old", { ignored: true }),
];

const SAVED: StoredScript = {
	id: "s-1",
	runner: "custom",
	name: "test",
	command: "pnpm test",
};
const FULL: StoredScript = {
	...SAVED,
	windows: "pnpm.cmd test",
	folder: { memberId: MEMBER(3), path: "tools" },
	moments: ["worktree-made", "worktree-removed"],
};

async function dialog({
	script,
	members = [],
	refusal = null as string | null,
}: {
	script?: StoredScript;
	members?: ProjectMember[];
	refusal?: string | null;
} = {}) {
	const onClose = vi.fn();
	/** Every save the dialog sent. */
	const sent: { route: string; params: unknown; body: unknown }[] = [];
	const save =
		(route: string) =>
		({ params, body }: ApiRequest) => {
			sent.push({ route, params, body });
			if (refusal) throw new Error(refusal);
			return { scripts: [] };
		};
	const app = await renderWithApp(
		<ScriptDialog
			projectId={ID}
			{...(script ? { script } : {})}
			onClose={onClose}
		/>,
		{
			api: {
				"projectSettings.get": {
					id: ID,
					revision: 1,
					members,
					canEdit: true,
				},
				"repositories.addScript": save("add"),
				"repositories.updateScript": save("update"),
			},
		},
	);
	const at = <T extends HTMLElement = HTMLElement>(id: string) =>
		document.querySelector<T>(`[data-testid="${id}"]`);
	await waitForUi(() => expect(at("script-name")).not.toBeNull());
	await waitForUi(() => expect(app.queryClient.isFetching()).toBe(0));
	const value = (id: string) => at<HTMLInputElement>(id)?.value;
	const type = async (id: string, text: string) => {
		const el = at<HTMLInputElement>(id);
		if (!el) throw new Error(`no field ${id}`);
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(el, text);
			el.dispatchEvent(new Event("input", { bubbles: true }));
		});
	};
	const click = async (id: string) => {
		const el = at(id);
		if (!el) throw new Error(`nothing to click: ${id}`);
		await act(async () => el.click());
	};
	const options = () => [
		...document.querySelectorAll<HTMLElement>('[role="option"]'),
	];
	const openRepositories = async () => {
		await act(async () => {
			at("script-repository")?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
		});
		await waitForUi(() => expect(options().length).toBeGreaterThan(0));
		return options().map((o) => o.textContent);
	};
	const pick = async (word: string) => {
		const found = options().find((o) => o.textContent === word);
		if (!found) throw new Error(`no option ${word}`);
		await act(async () => {
			found.dispatchEvent(
				new PointerEvent("pointerup", {
					bubbles: true,
					button: 0,
					pointerType: "mouse",
				}),
			);
			found.click();
		});
	};
	const submit = async () => {
		await click("script-save");
	};
	const closed = async () => {
		await waitForUi(() => expect(onClose).toHaveBeenCalledTimes(1));
		await waitForUi(() => expect(app.queryClient.isMutating()).toBe(0));
	};
	return {
		...app,
		onClose,
		sent,
		at,
		value,
		type,
		click,
		openRepositories,
		pick,
		submit,
		closed,
	};
}

const checked = (el: HTMLElement | null) => el?.getAttribute("aria-checked");

describe("scriptErrors", () => {
	it("returns empty errors for valid name and command", () => {
		const errors = scriptErrors("dev", "pnpm dev");
		expect(errors.name).toBeUndefined();
		expect(errors.command).toBeUndefined();
	});

	it("returns validation error when name is empty or whitespace", () => {
		const errors = scriptErrors("   ", "pnpm dev");
		expect(errors.name).toBe("Name it");
		expect(errors.command).toBeUndefined();
	});

	it("returns validation error when name exceeds max length", () => {
		const longName = "a".repeat(PROJECT_SCRIPT_NAME_MAX + 1);
		const errors = scriptErrors(longName, "pnpm dev");
		expect(errors.name).toBe(`At most ${PROJECT_SCRIPT_NAME_MAX} characters`);
	});

	it("returns validation error when command is empty or whitespace", () => {
		const errors = scriptErrors("dev", "  ");
		expect(errors.name).toBeUndefined();
		expect(errors.command).toBe("Type a command");
	});

	it("returns validation error when command exceeds max length", () => {
		const longCmd = "a".repeat(PROJECT_SCRIPT_COMMAND_MAX + 1);
		const errors = scriptErrors("dev", longCmd);
		expect(errors.command).toBe(
			`At most ${PROJECT_SCRIPT_COMMAND_MAX} characters`,
		);
	});

	it("returns validation error when command contains newlines or control characters", () => {
		const errors = scriptErrors("dev", "pnpm dev\npnpm test");
		expect(errors.command).toBe("One line, no control characters");
	});

	it("checks a Windows line only when one is typed", () => {
		expect(scriptErrors("dev", "pnpm dev", "   ")).toStrictEqual({});
		expect(scriptErrors("dev", "pnpm dev", "a\tb")).toStrictEqual({
			windows: "One line, no control characters",
		});
	});
});

describe("ScriptDialog", () => {
	const title = () =>
		document.querySelector('[data-testid="script-dialog"] h2')?.textContent;
	const fields = (p: Awaited<ReturnType<typeof dialog>>) => [
		p.value("script-name"),
		p.value("script-command"),
		p.value("script-windows"),
		p.value("script-folder"),
		checked(p.at("script-worktree-made")),
		checked(p.at("script-worktree-removed")),
	];

	it("renders add script mode with empty inputs", async () => {
		const p = await dialog();
		expect(title()).toBe("Add script");
		expect(fields(p)).toEqual(["", "", "", "", "false", "false"]);
		expect(p.at("script-repository")).toBeNull();
	});

	it("renders edit script mode with every saved value filled in", async () => {
		const p = await dialog({ script: FULL, members: SEVERAL });
		expect(title()).toBe("Edit script");
		expect(fields(p)).toEqual([
			"test",
			"pnpm test",
			"pnpm.cmd test",
			"tools",
			"true",
			"true",
		]);
		expect(p.at("script-repository")?.textContent).toBe("api");
	});

	it("shows validation error messages when submitting empty form", async () => {
		const p = await dialog();
		await p.submit();
		expect(p.at("script-name-error")?.textContent).toBe("Name it");
		expect(p.at("script-command-error")?.textContent).toBe("Type a command");
		expect(p.at("script-windows-error")).toBeNull();
		expect(p.sent).toStrictEqual([]);
		expect(p.onClose).not.toHaveBeenCalled();
	});

	it("says a Windows line with a control character is wrong under that field, and saves nothing", async () => {
		const p = await dialog();
		await p.type("script-name", "build");
		await p.type("script-command", "pnpm build");
		await p.type("script-windows", "a\tb");
		await p.submit();
		expect(p.at("script-windows-error")?.textContent).toBe(
			"One line, no control characters",
		);
		expect(p.at("script-name-error")).toBeNull();
		expect(p.at("script-command-error")).toBeNull();
		expect(p.sent).toStrictEqual([]);
		expect(p.onClose).not.toHaveBeenCalled();
	});

	it("sends a new script as its name and command only while nothing else is filled", async () => {
		const p = await dialog();
		await p.type("script-name", " build ");
		await p.type("script-command", "pnpm build");
		await p.type("script-windows", "  ");
		await p.type("script-folder", "  ");
		await p.submit();
		await p.closed();
		expect(p.sent).toStrictEqual([
			{
				route: "add",
				params: { id: ID },
				body: { name: "build", command: "pnpm build" },
			},
		]);
	});

	it("sends every filled field: the Windows line, the repository, the path inside it and the moments", async () => {
		const p = await dialog({ members: SEVERAL });
		await p.type("script-name", "seed");
		await p.type("script-command", "make seed");
		await p.type("script-windows", "make.exe seed");
		expect(await p.openRepositories()).toEqual([
			"Every repository",
			"/work/shop/",
			"api",
			"web",
		]);
		await p.pick("web");
		await p.type("script-folder", " db ");
		await p.click("script-worktree-removed");
		await p.submit();
		await p.closed();
		expect(p.sent).toStrictEqual([
			{
				route: "add",
				params: { id: ID },
				body: {
					name: "seed",
					command: "make seed",
					windows: "make.exe seed",
					folder: { memberId: MEMBER(4), path: "db" },
					moments: ["worktree-removed"],
				},
			},
		]);
	});

	it("offers no repository choice to a project that holds only its own folder", async () => {
		const p = await dialog({ members: [member(2, "")] });
		expect(p.at("script-repository")).toBeNull();
		expect(p.at("script-folder")).not.toBeNull();
	});

	it("submits valid update form and triggers onClose on success", async () => {
		const p = await dialog({ script: SAVED });
		await p.type("script-command", "pnpm test:unit");
		await p.submit();
		await p.closed();
		expect(p.sent).toStrictEqual([
			{
				route: "update",
				params: { id: ID, scriptId: "s-1" },
				body: { name: "test", command: "pnpm test:unit" },
			},
		]);
	});

	it("drops a cleared field from what an edit sends", async () => {
		const p = await dialog({ script: FULL, members: SEVERAL });
		await p.type("script-windows", "");
		await p.type("script-folder", "");
		await p.openRepositories();
		await p.pick("Every repository");
		await p.click("script-worktree-made");
		await p.click("script-worktree-removed");
		await p.submit();
		await p.closed();
		expect(p.sent).toStrictEqual([
			{
				route: "update",
				params: { id: ID, scriptId: "s-1" },
				body: { name: "test", command: "pnpm test" },
			},
		]);
	});

	it("displays server error when save mutation fails", async () => {
		const p = await dialog({ refusal: "Database error saving script" });
		await p.type("script-name", "build");
		await p.type("script-command", "pnpm build");
		await p.submit();
		await waitForUi(() =>
			expect(
				document.querySelector('[data-testid="script-dialog"] [role="alert"]')
					?.textContent,
			).toBe("Database error saving script"),
		);
		await waitForUi(() => expect(p.queryClient.isMutating()).toBe(0));
		expect(p.onClose).not.toHaveBeenCalled();
	});
});
