// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	SharedMcpServerView,
	SharedServerPreview,
	SharedSet,
	SharedSource,
} from "@prismalens/wire";
import type React from "react";
import { act, useReducer } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type ReplaceTarget,
	SharedSetSettings,
	SharedSetView,
	ShareServerForm,
	type ShareState,
} from "./SharedSetSettings";

const live = vi.hoisted(() => ({
	set: undefined as unknown,
	sources: [] as unknown[],
	harnesses: [] as unknown[],
	sourcesLoading: false,
	preview: vi.fn(),
}));

vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => ({ data: { harnesses: live.harnesses } }),
	useHarnessSettings: () => ({ data: { canEditRuntime: true } }),
}));

vi.mock("@/lib/api/hooks/use-agent-setup-orpc", () => {
	const change = () => ({ mutate: vi.fn(), isPending: false, reset: vi.fn() });
	return {
		useSharedSet: () => ({ data: live.set, isError: false }),
		useSharedSources: () => ({
			data: live.sourcesLoading ? undefined : live.sources,
			isLoading: live.sourcesLoading,
		}),
		usePreviewSharedServer: () => ({ ...change(), mutate: live.preview }),
		useApproveSharedServer: change,
		useRemoveSharedServer: change,
		useRestoreSharedServer: change,
		useRevealSharedServerRow: change,
		useSetSharedMembership: change,
		useUpdateSharedSet: change,
	};
});

vi.mock("@/components/ui/select", async () => {
	const R = await import("react");
	const Ctx = R.createContext<{
		value?: string;
		onValueChange?: (v: string) => void;
	}>({});
	return {
		Select: ({
			value,
			onValueChange,
			children,
		}: {
			value?: string;
			onValueChange?: (v: string) => void;
			children: React.ReactNode;
		}) => (
			<Ctx.Provider value={{ value, onValueChange }}>{children}</Ctx.Provider>
		),
		SelectTrigger: () => null,
		SelectValue: () => null,
		SelectContent: ({ children }: { children: React.ReactNode }) => (
			<div data-testid="stub-select">{children}</div>
		),
		SelectItem: ({
			value,
			children,
		}: {
			value: string;
			children: React.ReactNode;
		}) => {
			const c = R.useContext(Ctx);
			return (
				<button
					type="button"
					aria-pressed={c.value === value}
					data-testid={`stub-option-${value}`}
					onClick={() => c.onValueChange?.(value)}
				>
					{children}
				</button>
			);
		},
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const AGENTS = [
	{ id: "claude-code", label: "Claude Code" },
	{ id: "codex", label: "Codex" },
];
const labelOf = (id: string) => AGENTS.find((a) => a.id === id)?.label ?? id;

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

const onPick = vi.fn();
const onReveal = vi.fn(async (row: number | "path") => REVEALED[String(row)]);
const onApprove = vi.fn();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	onPick.mockClear();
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
	await act(async () => byId(id)?.click());
};
const type = async (id: string, value: string) => {
	const el = byId(id) as HTMLInputElement;
	const set = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set;
	await act(async () => {
		set?.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
};
const approveDisabled = () =>
	(byId("share-approve") as HTMLButtonElement).disabled;

// The dialog's Approve; the form alone only reports whether it is ready.
let shareState: ShareState = { ready: false, approve: () => false };
let redrawApprove = () => {};
const onShareState = (next: ShareState) => {
	shareState = next;
	redrawApprove();
};
function ApproveStandIn() {
	const [, redraw] = useReducer((n: number) => n + 1, 0);
	redrawApprove = redraw;
	return (
		<button
			type="button"
			data-testid="share-approve"
			disabled={!shareState.ready}
			onClick={() => shareState.approve()}
		/>
	);
}

const renderForm = async (
	source: SharedSource,
	preview: SharedServerPreview,
	replace?: ReplaceTarget,
) => {
	await act(async () =>
		root.render(
			<>
				<ShareServerForm
					sources={[
						{ ...stdioSource, transport: "stdio" },
						{ ...httpSource, transport: "http" },
					]}
					agents={AGENTS}
					labelOf={labelOf}
					initial={source}
					replace={replace}
					preview={preview}
					previewing={false}
					onPick={onPick}
					onReveal={onReveal}
					onApprove={onApprove}
					onState={onShareState}
				/>
				<ApproveStandIn />
			</>,
		),
	);
};

describe("ShareServerForm", () => {
	it("shows every argument as dots until that row's Reveal, and Confirm waits for it", async () => {
		await renderForm(stdioSource, stdioPreview);
		expect(onPick).toHaveBeenCalledWith(stdioSource);
		expect(text("share-arg-0-value")).toBe("••••••");
		expect(text("share-arg-1-value")).toBe("••••••");
		expect((byId("share-arg-0-confirm") as HTMLButtonElement).disabled).toBe(
			true,
		);
		await click("share-arg-0-reveal");
		expect(onReveal).toHaveBeenCalledTimes(1);
		expect(onReveal).toHaveBeenCalledWith(0);
		expect(text("share-arg-0-value")).toBe("server.js");
		expect(text("share-arg-1-value")).toBe("••••••");
		expect((byId("share-arg-0-confirm") as HTMLButtonElement).disabled).toBe(
			false,
		);
	});

	it("keeps Approve disabled until every argument is confirmed or typed as Secret, then approves exactly what was shown", async () => {
		await renderForm(stdioSource, stdioPreview);
		expect(approveDisabled()).toBe(true);
		await click("share-arg-0-reveal");
		await click("share-arg-1-secret");
		await type("share-arg-1-secret-input", "s3cret");
		// Revealed but not confirmed: still not approvable.
		expect(approveDisabled()).toBe(true);
		await type("share-arg-1-secret-input", "");
		await click("share-arg-0-confirm");
		expect(approveDisabled()).toBe(true);
		expect(approveDisabled()).toBe(true);
		await type("share-arg-1-secret-input", "s3cret");
		expect(approveDisabled()).toBe(false);
		await click("share-approve");
		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onApprove).toHaveBeenCalledWith({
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
		});
		expect(text("share-form")).toContain(
			"Runs in each thread's folder. Give a script its full path.",
		);
		expect(text("share-form")).toContain(
			"Shared as shown to every agent you pick.",
		);
	});

	it("names what parsing took off the URL and approves only once the revealed path is confirmed", async () => {
		await renderForm(httpSource, httpPreview);
		expect(text("share-removed")).toBe("Removed from the URL: sign-in, query");
		expect(text("share-path-value")).toBe("••••••");
		expect(byId("share-path-secret")).toBeNull();
		expect(approveDisabled()).toBe(true);
		await click("share-path-reveal");
		expect(onReveal).toHaveBeenCalledWith("path");
		expect(approveDisabled()).toBe(true);
		await click("share-path-confirm");
		await click("share-recipient-codex");
		expect(approveDisabled()).toBe(false);
		await click("share-approve");
		expect(onApprove).toHaveBeenCalledWith({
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
		});
		expect(text("share-form")).not.toContain("Starts in each thread's folder");
	});

	it("Copy again approves under the shared name, not the source key, and only to the server's own recipients", async () => {
		const knowledge: SharedSource = {
			agent: "codex",
			path: "~/.codex/config.toml",
			key: "knowledge",
		};
		await renderForm(
			knowledge,
			{ ...httpPreview, source: knowledge },
			{ name: "tickets", recipients: ["codex"] },
		);
		await click("share-path-reveal");
		await click("share-path-confirm");
		await click("share-approve");
		expect(
			onApprove.mock.calls.map(([input]) => [input.name, input.recipients]),
		).toEqual([["tickets", ["codex"]]]);
	});

	it("Copy again keeps the selected server as the one replaced when its name is edited", async () => {
		const knowledge: SharedSource = {
			agent: "codex",
			path: "~/.codex/config.toml",
			key: "knowledge",
		};
		await renderForm(
			knowledge,
			{ ...httpPreview, source: knowledge },
			{ name: "tickets", recipients: ["codex"] },
		);
		await type("share-name", "other-server");
		await click("share-path-reveal");
		await click("share-path-confirm");
		await click("share-approve");
		expect([
			onApprove.mock.calls.map(([input]) => input.name),
			(byId("share-name") as HTMLInputElement).value,
			(byId("share-name") as HTMLInputElement).readOnly,
		]).toEqual([["tickets"], "tickets", true]);
	});

	it("names a secret argument's value apart from an env var the source already calls ARG_1", async () => {
		await renderForm(stdioSource, {
			...stdioPreview,
			args: [null],
			env: ["ARG_1"],
		});
		const envInput = container.querySelector<HTMLInputElement>(
			'[data-testid="share-value-ARG_1"] input',
		);
		const set = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			set?.call(envInput, "env-value");
			envInput?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await click("share-arg-0-secret");
		await type("share-arg-0-secret-input", "arg-value");
		await click("share-approve");
		expect(onApprove).toHaveBeenCalledWith({
			name: "docs-search",
			def: {
				type: "stdio",
				command: "/usr/bin/node",
				args: [{ value: "ARG_2" }],
				env: ["ARG_1"],
			},
			values: { ARG_1: "env-value", ARG_2: "arg-value" },
			recipients: ["claude-code", "codex"],
			from: { ...stdioSource, revision: "rev-docs" },
		});
	});
});

const server = (over: Partial<SharedMcpServerView>): SharedMcpServerView => ({
	name: "docs",
	transport: "stdio",
	command: "node",
	argCount: 2,
	host: null,
	valueNames: [],
	missingValues: [],
	recipients: ["claude-code"],
	changedInSource: false,
	fromAgent: null,
	fromSource: null,
	...over,
});

describe("SharedSetView", () => {
	const set: SharedSet = {
		decided: "shared",
		instructions: "Prefer read-only commands.",
		instructionsFor: ["claude-code"],
		revision: "r1",
		unreadable: false,
		servers: [
			server({ missingValues: ["DOCS_TOKEN"], valueNames: ["DOCS_TOKEN"] }),
			server({
				name: "tickets",
				transport: "http",
				command: null,
				argCount: 0,
				host: "mcp.example.com",
				recipients: ["claude-code", "codex"],
				changedInSource: true,
				fromAgent: "codex",
				fromSource: {
					agent: "codex",
					path: "~/.codex/config.toml",
					key: "knowledge",
				},
			}),
		],
	};
	const onCopyAgain = vi.fn();
	const onMember = vi.fn();
	const renderView = (
		onSaveInstructions: (text: string) => Promise<unknown> = async () =>
			undefined,
		saveError: unknown = null,
	) =>
		act(async () =>
			root.render(
				<SharedSetView
					set={set}
					agents={[...AGENTS, { id: "copilot", label: "GitHub Copilot" }]}
					labelOf={labelOf}
					canEdit
					saving={false}
					onSaveInstructions={onSaveInstructions}
					saveError={saveError}
					onShare={vi.fn()}
					onCopyAgain={onCopyAgain}
					onRemove={vi.fn()}
					onMember={onMember}
				/>,
			),
		);

	it("lists each server's transport, command and argument count or host, its recipients, Needs values and Changed in its agent with Copy again", async () => {
		await renderView();
		const docs = byId("shared-server-docs");
		const tickets = byId("shared-server-tickets");
		const inRow = (row: HTMLElement | null, id: string) =>
			row?.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
		expect(inRow(docs, "shared-server-line")).toBe(
			"stdio · node · 2 arguments",
		);
		expect(inRow(docs, "shared-server-recipients")).toBe("To Claude Code");
		expect(inRow(docs, "shared-server-needs-values")).toBe("Needs values");
		expect(inRow(docs, "shared-server-changed")).toBeNull();
		expect(inRow(tickets, "shared-server-line")).toBe("http · mcp.example.com");
		expect(inRow(tickets, "shared-server-recipients")).toBe(
			"To Claude Code, Codex",
		);
		expect(inRow(tickets, "shared-server-needs-values")).toBeNull();
		expect(inRow(tickets, "shared-server-changed")).toBe("Changed in Codex");
		await act(async () =>
			tickets
				?.querySelector<HTMLElement>('[data-testid="shared-server-copy-again"]')
				?.click(),
		);
		// The entry it was copied from, whatever name it was shared under.
		expect(onCopyAgain.mock.calls[0]?.[0]?.fromSource).toEqual({
			agent: "codex",
			path: "~/.codex/config.toml",
			key: "knowledge",
		});
		expect([
			onCopyAgain.mock.calls[0]?.[0]?.name,
			onCopyAgain.mock.calls[0]?.[0]?.recipients,
		]).toEqual(["tickets", ["claude-code", "codex"]]);
	});

	it("keeps the typed instructions when saving fails, and shows why", async () => {
		const save = vi.fn(async () => {
			throw new Error("Save failed");
		});
		await renderView(save, new Error("Save failed"));
		const area = byId("shared-set-instructions-input") as HTMLTextAreaElement;
		const set = Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			set?.call(area, "Cite the runbook.");
			area.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await click("shared-set-instructions-save");
		expect([
			save.mock.calls,
			(byId("shared-set-instructions-input") as HTMLTextAreaElement).value,
			text("shared-set-instructions-error"),
		]).toEqual([[["Cite the runbook."]], "Cite the runbook.", "Save failed"]);
	});

	it("keeps instructions typed while a save is pending once that save lands", async () => {
		let land: () => void = () => undefined;
		const save = vi.fn(() => new Promise<void>((r) => (land = r)));
		await renderView(save);
		const area = () =>
			byId("shared-set-instructions-input") as HTMLTextAreaElement;
		const set = Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		const typeIn = (value: string) =>
			act(async () => {
				set?.call(area(), value);
				area().dispatchEvent(new Event("input", { bubbles: true }));
			});
		await typeIn("Text A.");
		await click("shared-set-instructions-save");
		await typeIn("Text B.");
		await act(async () => land());
		expect([save.mock.calls, area().value]).toEqual([[["Text A."]], "Text B."]);
	});

	it("shows the instructions hint and the saved text", async () => {
		await renderView();
		expect(
			byId("shared-set-instructions")?.textContent?.startsWith(
				"InstructionsSent to agents and kept with each thread.",
			),
		).toBe(true);
		expect(
			(byId("shared-set-instructions-input") as HTMLTextAreaElement).value,
		).toBe("Prefer read-only commands.");
	});

	it("shows an agent that is in no server or the instructions unticked, and its switch adds it", async () => {
		await renderView();
		expect(
			byId("shared-set-agent-claude-code-switch")?.getAttribute("aria-checked"),
		).toBe("true");
		expect(
			byId("shared-set-agent-copilot-switch")?.getAttribute("aria-checked"),
		).toBe("false");
		await click("shared-set-agent-copilot-switch");
		expect(onMember).toHaveBeenCalledWith("copilot", true);
	});
});

describe("SharedSetSettings with a stored set this version can't read", () => {
	const NOTE = "Can't be read by this version";
	const render = async (unreadable: boolean) => {
		live.set = {
			decided: "shared",
			instructions: "",
			instructionsFor: [],
			revision: "r1",
			servers: [],
			unreadable,
		} satisfies SharedSet;
		await act(async () => root.render(<SharedSetSettings />));
	};
	const notes = () =>
		[...container.querySelectorAll("*")].filter(
			(el) => el.textContent === NOTE,
		);

	it("says so once, above the instructions row", async () => {
		await render(true);
		const note = notes().at(-1);
		const row = byId("shared-set-instructions");
		expect([
			container.textContent?.split(NOTE).length,
			note && row
				? note.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING
				: null,
		]).toEqual([2, Node.DOCUMENT_POSITION_FOLLOWING]);
	});

	it("disables Save when the set becomes unreadable with unsaved instructions", async () => {
		await render(false);
		const area = byId("shared-set-instructions-input") as HTMLTextAreaElement;
		const setter = Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			setter?.call(area, "Cite the runbook.");
			area.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const save = () =>
			byId("shared-set-instructions-save") as HTMLButtonElement;
		expect(save().disabled).toBe(false);
		await render(true);
		expect(save().disabled).toBe(true);
		await render(false);
		expect([area.value, save().disabled]).toEqual(["Cite the runbook.", false]);
	});

	it("says nothing of it for a readable set", async () => {
		await render(false);
		expect([
			byId("shared-set-instructions") !== null,
			container.textContent?.includes(NOTE),
		]).toEqual([true, false]);
	});
});

describe("SharedSetSettings Copy again", () => {
	const older = {
		agent: "codex",
		path: "~/.codex/config.toml",
		key: "tickets",
		transport: "http",
	};
	const copied = { ...older, path: "~/work/.codex/config.toml" };
	const copyAgain = async (
		from: SharedSource | null,
		sources: SharedSource[] = [older, copied],
	) => {
		live.preview.mockClear();
		live.sources = sources;
		live.set = {
			decided: "shared",
			instructions: "",
			instructionsFor: [],
			revision: "r1",
			servers: [
				server({
					name: "tickets",
					changedInSource: true,
					fromAgent: "codex",
					fromSource: from,
				}),
			],
			unreadable: false,
		} satisfies SharedSet;
		await act(async () => root.render(<SharedSetSettings />));
		await click("shared-server-copy-again");
	};

	it("opens the source whose path and key the server was copied from, among sources of one agent sharing its name or its path", async () => {
		const samePath = { ...copied, key: "wiki" };
		await copyAgain({ agent: "codex", path: copied.path, key: copied.key }, [
			samePath,
			older,
			copied,
		]);
		expect(live.preview.mock.calls).toEqual([[copied]]);
	});

	it("keeps Copy again off while the sources load, then opens the copied one", async () => {
		live.sourcesLoading = true;
		try {
			await copyAgain({ agent: "codex", path: copied.path, key: copied.key });
			const off = [
				(byId("shared-server-copy-again") as HTMLButtonElement).disabled,
				live.preview.mock.calls.length,
			];
			live.sourcesLoading = false;
			await act(async () => root.render(<SharedSetSettings />));
			await click("shared-server-copy-again");
			expect([off, live.preview.mock.calls]).toEqual([[true, 0], [[copied]]]);
		} finally {
			live.sourcesLoading = false;
		}
	});

	it("opens no source when the copied entry is gone", async () => {
		await copyAgain({ agent: "codex", path: "~/gone.toml", key: "tickets" });
		expect(live.preview.mock.calls).toEqual([]);
	});

	it("opens the agent's source of the same name when the server records no entry, not its first source", async () => {
		const first = { ...older, path: "~/a/.codex/config.toml", key: "wiki" };
		await copyAgain(null, [first, older]);
		expect(live.preview.mock.calls).toEqual([[older]]);
	});
});

describe("SharedSetSettings edits to a stored set this version can't read", () => {
	const INSTRUCTIONS = "Prefer read-only commands.";
	beforeEach(async () => {
		live.harnesses = AGENTS.map((a) => ({ ...a, installed: true }));
		live.set = {
			decided: "shared",
			instructions: INSTRUCTIONS,
			instructionsFor: ["claude-code"],
			revision: "r1",
			servers: [],
			unreadable: true,
		} satisfies SharedSet;
		await act(async () => root.render(<SharedSetSettings />));
	});
	afterEach(() => {
		live.harnesses = [];
	});
	/** Omitted or disabled. */
	const unavailable = (id: string) =>
		byId(id) === null || (byId(id) as HTMLButtonElement).disabled;

	it("offers no Share a server", () => {
		expect(unavailable("shared-set-share")).toBe(true);
	});

	it("offers no membership change for any agent", () => {
		expect(
			AGENTS.map((a) => unavailable(`shared-set-agent-${a.id}-switch`)),
		).toEqual([true, true]);
	});

	it("keeps the stored instructions visible and offers no edit or Save", () => {
		const area = byId(
			"shared-set-instructions-input",
		) as HTMLTextAreaElement | null;
		expect([
			area
				? area.value
				: text("shared-set-instructions")?.includes(INSTRUCTIONS),
			area === null || area.disabled || area.readOnly,
			unavailable("shared-set-instructions-save"),
		]).toEqual([area ? INSTRUCTIONS : true, true, true]);
	});

	it("does not say No shared servers yet", () => {
		expect([
			byId("shared-set-instructions") !== null,
			container.textContent?.includes("No shared servers yet"),
		]).toEqual([true, false]);
	});
});
