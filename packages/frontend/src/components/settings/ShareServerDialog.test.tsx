// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SharedServerPreview, SharedSource } from "@prismalens/contracts";
import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ReplaceTarget,
	ShareServerForm,
	type ShareState,
} from "./ShareServerDialog";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

const AGENTS = [
	{ id: "claude-code", label: "Claude Code" },
	{ id: "codex", label: "Codex" },
];
const stdioSource: SharedSource = {
	agent: "codex",
	path: "~/.codex/config.toml",
	key: "Docs Search",
};
const stdioPreview: SharedServerPreview = {
	source: stdioSource,
	transport: "stdio",
	command: "/usr/bin/node",
	args: [null, null],
	origin: null,
	hasPath: false,
	removed: [],
	env: ["DOCS_TOKEN"],
	headers: [],
	revision: "rev-docs",
};
const httpSource: SharedSource = {
	agent: "claude-code",
	path: "~/.claude.json",
	key: "tickets",
};
const httpPreview: SharedServerPreview = {
	source: httpSource,
	transport: "http",
	command: null,
	args: [],
	origin: "https://mcp.example.com",
	hasPath: true,
	removed: ["sign-in", "query"],
	env: [],
	headers: ["Authorization"],
	revision: "rev-tickets",
};
const REVEALED: Record<string, string> = {
	"0": "server.js",
	"1": "--key=abc",
	path: "/v1/mcp",
};

const onReveal = vi.fn(async (row: number | "path") => REVEALED[String(row)]);
const onApprove = vi.fn();
let container: HTMLDivElement;
let root: Root;
let shareState: ShareState = { ready: false, approve: () => false };
let redraw = () => {};

// The dialog's Share; the form alone only reports whether it is ready.
function ShareStandIn() {
	const [, next] = useReducer((n: number) => n + 1, 0);
	redraw = next;
	return (
		<button
			type="button"
			data-testid="share-approve"
			disabled={!shareState.ready}
			onClick={() => shareState.approve()}
		/>
	);
}

beforeEach(() => {
	shareState = { ready: false, approve: () => false };
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	onReveal.mockClear();
	onApprove.mockClear();
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const byId = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => byId(id)?.textContent ?? null;
const click = async (id: string) => {
	const el = byId(id);
	if (!el) throw new Error(`no ${id}`);
	await act(async () => el.click());
};
const typeInto = (el: Element | null, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(el, value);
		el?.dispatchEvent(new Event("input", { bubbles: true }));
	});
const type = (id: string, value: string) => typeInto(byId(id), value);
const approveDisabled = () =>
	(byId("share-approve") as HTMLButtonElement).disabled;

const renderForm = (
	preview: SharedServerPreview,
	replace?: ReplaceTarget,
	taken: string[] = replace ? [replace.name] : [],
) =>
	act(async () =>
		root.render(
			<>
				<ShareServerForm
					agents={AGENTS}
					taken={taken}
					replace={replace}
					preview={preview}
					onReveal={onReveal}
					onApprove={onApprove}
					onState={(next) => {
						shareState = next;
						redraw();
					}}
				/>
				<ShareStandIn />
			</>,
		),
	);

describe("sharing a server", () => {
	it("starts with every argument and value hidden, and one button shows all the arguments", async () => {
		await renderForm(stdioPreview);
		expect([text("share-arg-0-value"), text("share-arg-1-value")]).toEqual([
			"••••••",
			"••••••",
		]);
		expect(
			container.querySelector<HTMLInputElement>(
				'[data-testid="share-value-DOCS_TOKEN"] input',
			)?.type,
		).toBe("password");
		expect(onReveal.mock.calls).toEqual([]);
		expect(text("share-show")).toBe("Show arguments");
		await click("share-show");
		expect(onReveal.mock.calls).toEqual([[0], [1]]);
		expect([text("share-arg-0-value"), text("share-arg-1-value")]).toEqual([
			"server.js",
			"--key=abc",
		]);
		expect(byId("share-show")).toBeNull();
	});

	it("stays off until every argument is shown or typed as Secret, then approves what was shown", async () => {
		await renderForm(stdioPreview);
		expect(approveDisabled()).toBe(true);
		await click("share-show");
		await click("share-arg-1-secret");
		await type("share-arg-1-secret-input", "");
		expect(approveDisabled()).toBe(true);
		await type("share-arg-1-secret-input", "s3cret");
		expect(approveDisabled()).toBe(false);
		await click("share-approve");
		expect(onApprove.mock.calls).toEqual([
			[
				{
					name: "docs-search",
					def: {
						type: "stdio",
						command: "/usr/bin/node",
						args: ["server.js", { value: "ARG_2" }],
						env: ["DOCS_TOKEN"],
					},
					values: { ARG_2: "s3cret" },
					recipients: ["claude-code", "codex"],
					from: { ...stdioSource, revision: "rev-docs" },
				},
			],
		]);
		expect(text("share-form")).toContain(
			"Starts in each thread's folder. A script needs its full path.",
		);
	});

	it("names what was taken off the URL, and approves the shown path for the agents picked", async () => {
		await renderForm(httpPreview);
		expect(text("share-removed")).toBe("Removed from the URL: sign-in, query");
		expect(text("share-path-value")).toBe("••••••");
		expect(byId("share-path-secret")).toBeNull();
		expect(approveDisabled()).toBe(true);
		expect(text("share-show")).toBe("Show path");
		await click("share-show");
		expect(onReveal.mock.calls).toEqual([["path"]]);
		await click("share-recipient-codex");
		await click("share-approve");
		expect(onApprove.mock.calls).toEqual([
			[
				{
					name: "tickets",
					def: {
						type: "http",
						url: "https://mcp.example.com/v1/mcp",
						query: [],
						headers: ["Authorization"],
					},
					values: {},
					recipients: ["claude-code"],
					from: { ...httpSource, revision: "rev-tickets" },
				},
			],
		]);
		expect(text("share-form")).not.toContain("Starts in each thread's folder");
	});

	it("is off with no agent picked", async () => {
		await renderForm(httpPreview);
		await click("share-show");
		await click("share-recipient-claude-code");
		await click("share-recipient-codex");
		expect(approveDisabled()).toBe(true);
	});

	it("Copy again keeps the server's name, read-only, and starts from its own agents", async () => {
		const knowledge = { ...stdioSource, key: "knowledge" };
		await renderForm(
			{ ...httpPreview, source: knowledge },
			{ name: "tickets", recipients: ["codex"] },
		);
		await type("share-name", "other-server");
		await click("share-show");
		await click("share-approve");
		expect([
			onApprove.mock.calls.map(([i]) => [i.name, i.recipients]),
			(byId("share-name") as HTMLInputElement).value,
			(byId("share-name") as HTMLInputElement).readOnly,
		]).toEqual([[["tickets", ["codex"]]], "tickets", true]);
	});

	it("names a secret argument's value apart from an env var the source already calls ARG_1", async () => {
		await renderForm({ ...stdioPreview, args: [null], env: ["ARG_1"] });
		await typeInto(
			container.querySelector('[data-testid="share-value-ARG_1"] input'),
			"env-value",
		);
		await click("share-arg-0-secret");
		await type("share-arg-0-secret-input", "arg-value");
		await click("share-approve");
		expect(onApprove.mock.calls.map(([i]) => [i.def.args, i.values])).toEqual([
			[[{ value: "ARG_2" }], { ARG_1: "env-value", ARG_2: "arg-value" }],
		]);
	});

	it("says a used name stays as it is, and shares under the free one", async () => {
		await renderForm(httpPreview, undefined, ["tickets"]);
		expect(text("share-name-hint")).toBe(
			"You already have tickets. It stays as it is.",
		);
		expect((byId("share-name") as HTMLInputElement).value).toBe("tickets-2");
		await click("share-show");
		await click("share-approve");
		expect(onApprove.mock.calls.map(([i]) => i.name)).toEqual(["tickets-2"]);
	});

	it.each([
		["a free name", undefined, []],
		["Copy again", { name: "tickets", recipients: ["codex"] }, ["tickets"]],
	])("has no such hint for %s", async (_case, replace, taken) => {
		await renderForm(httpPreview, replace, taken);
		expect([byId("share-name") !== null, byId("share-name-hint")]).toEqual([
			true,
			null,
		]);
	});
});
