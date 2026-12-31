// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act, type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ScheduleForm } from "@/components/schedules/ScheduleForm";
import { AddAgentDialog } from "@/components/settings/AddAgentDialog";
import { CustomModelDialog } from "@/components/settings/CustomModelDialog";
import { ShareServerDialog } from "@/components/settings/ShareServerDialog";
import { SourceConnectDialog } from "@/components/settings/SourceConnectDialog";
import { useThreadCtx } from "@/components/shell/ThreadMenu";
import { loadEditorKit } from "@/components/thread/composer/editor/load-kit";
import { GitDialog } from "@/components/thread/panel/GitDialog";
import { ScriptDialog } from "@/components/thread/panel/ScriptDialog";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => () => Promise.resolve(),
	useRouter: () => ({
		state: { location: { href: "/", pathname: "/" } },
		subscribe: () => () => {},
		navigate: () => Promise.resolve(),
	}),
	Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

vi.setConfig({ testTimeout: 20_000 });

const FAILURE = "The host refused this change";
const wait = (ms = 30) =>
	act(async () => new Promise((r) => setTimeout(r, ms)));
/** Waits inside `act`, so a read that lands meanwhile updates React there too. */
const until = async (ready: () => boolean, ms = 8000) => {
	const deadline = Date.now() + ms;
	while (!ready() && Date.now() < deadline) await wait(10);
	if (!ready()) throw new Error(`never ready: ${ready}`);
};
const dialog = () =>
	document.querySelector<HTMLElement>("[data-behaviour=form-dialog]");
const discard = () => document.querySelector<HTMLElement>("[role=alertdialog]");
const tid = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const buttonNamed = (name: string, within: ParentNode = document) =>
	Array.from(within.querySelectorAll<HTMLElement>("button")).find(
		(b) => b.textContent?.trim() === name,
	) ?? null;
const press = async (el: Element | null | undefined) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => (el as HTMLElement).click());
	await wait();
};
const key = (name: string) =>
	act(async () => {
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: name,
				bubbles: true,
				cancelable: true,
			}),
		);
	});
type Field = HTMLInputElement | HTMLTextAreaElement;
const typeInto = (field: Field | null, value: string) =>
	act(async () => {
		if (!field) throw new Error("no field to type into");
		const proto =
			field instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
const typeInto_ = (id: string, value: string) =>
	typeInto(tid(id) as Field | null, value);
/** The first field a person would type into: an editable input or a textarea. */
const firstField = () =>
	dialog()?.querySelector<Field>(
		"form input:not([type=hidden]):not([readonly]):not([aria-hidden]), form textarea",
	) ?? null;
const submitButton = () =>
	dialog()?.querySelector<HTMLElement>("button[type=submit]") ?? null;
const cancelButton = () => buttonNamed("Cancel", dialog() ?? document);

/** The save's route: held while `hold` is set, failing once, then answering. */
function flaky(result: unknown) {
	const state = {
		calls: 0,
		failNext: true,
		hold: null as Promise<void> | null,
	};
	const call = async () => {
		state.calls++;
		await state.hold;
		if (state.failNext) {
			state.failNext = false;
			throw new Error(FAILURE);
		}
		return result;
	};
	const handler = (_req: ApiRequest) => call();
	return { state, call, handler };
}
type Flaky = ReturnType<typeof flaky>;

interface Use {
	name: string;
	/** The file under src that owns the `<FormDialog`. */
	file: string;
	/** Renders the opener button "Open it" and the dialog it opens. */
	mount: (save: Flaky) => ReactNode;
	/** Routes the surface reads. */
	api: ApiMap;
	/** The procedure the save calls; absent when the dialog hands the save to a prop. */
	route?: string;
	result?: unknown;
	/** What the first field holds, where another element takes that field over. */
	kept?: () => Promise<string | null | undefined>;
	/** Seeds the cache before it renders, for a dialog that loads its own preview. */
	queryClient?: () => QueryClient;
	/** Drives the dialog to the step whose submit saves. */
	fill?: () => Promise<void>;
	/** Whether a finished save closes it; a wizard step moves on instead. */
	closes?: boolean;
}

/** A button that opens a dialog which takes `open` as a prop. */
function Opener({
	children,
}: {
	children: (open: boolean, set: (o: boolean) => void) => ReactNode;
}) {
	const [open, set] = useState(false);
	return (
		<>
			<button type="button" onClick={() => set(true)}>
				Open it
			</button>
			{children(open, set)}
		</>
	);
}
const opener = () => buttonNamed("Open it");

const j = (text: string) => JSON.parse(text);
const SETTINGS = { harness: "claude-code", canEditRuntime: true };
const harness = j(
	'{"id":"claude-code","label":"Claude Code","binary":"claude","installed":true,"runnable":true,"tested":null,"install":"","defaultModel":null,"localDefault":{"permission":null},"modelVia":"acp","loginHint":"","envModel":null,"windowsOnlyPath":null,"cliBinary":"","configDir":null,"providerKeys":[],"envVars":[],"models":{"source":"harness","asOf":"","entries":[]},"checked":null}',
);
const harnessApi = (harnesses: object[]): ApiMap => ({
	"settings.harnesses.getSettings": SETTINGS,
	"settings.harnesses.getHarnesses": {
		harnesses,
		instances: [],
		selection: { harness: "claude-code" },
	},
});

const THREAD = "11111111-1111-1111-1111-111111111111";

/** Rename is `ThreadMenu`'s own dialog, opened by the menu's `rename` item. */
function RenameFromMenu() {
	const { ctx, dialog: menuDialog } = useThreadCtx({
		id: THREAD,
		title: "Old name",
		status: "idle",
		scheduleId: null,
		repositoryId: null,
		settledAt: null,
		pinnedAt: null,
		archivedAt: null,
	} as never);
	return (
		<>
			<button type="button" onClick={() => ctx.rename()}>
				Open it
			</button>
			{menuDialog}
		</>
	);
}

const shareSource = j(
	'{"agent":"claude-code","path":"~/.claude.json","key":"docs"}',
);
const sharePreview = j(
	'{"source":{"agent":"claude-code","path":"~/.claude.json","key":"docs"},"transport":"stdio","command":"node","args":[],"origin":null,"hasPath":false,"removed":[],"env":[],"headers":[],"revision":"rev-1"}',
);
const gitPreview = j(
	'{"files":["a.ts"],"message":"Fix the thing","head":"abcdef1234","branch":"feat","base":"main","title":"","body":"","host":"github","destination":"origin","revision":"r1","accounts":[]}',
);
const gitKey = ["git-preview", THREAD, "app", "commit"];
const probe = j(
	'{"ok":true,"untested":false,"type":"git-host-token","discovered":{"repositories":1},"probes":[]}',
);
const template = j(
	'{"id":"tpl-1","name":"Acme","connectionCreationMode":"form","connectionFields":[],"connectionCredentialFields":[]}',
);

const USES: Use[] = [
	{
		name: "schedules/ScheduleForm",
		file: "components/schedules/ScheduleForm.tsx",
		mount: () => (
			<Opener>
				{(open, set) => (
					<ScheduleForm
						open={open}
						onOpenChange={set}
						prefill={{
							brief: "Check it",
							subject: { kind: "none" },
							harness: "claude-code",
						}}
					/>
				)}
			</Opener>
		),
		api: {
			...harnessApi([harness]),
			"repositories.list": { data: [], meta: { total: 0 } },
			"schedules.preview": { next: [], error: null, dstNote: null },
		},
		route: "schedules.create",
		result: { id: "s1" },
		// Typing starts the message box's editor, which replaces the plain field typed into.
		kept: async () => {
			await act(async () => void (await loadEditorKit()));
			await until(() => tid("composer-input") !== null);
			return tid("composer-input")?.textContent;
		},
	},
	{
		name: "settings/CustomModelDialog",
		file: "components/settings/CustomModelDialog.tsx",
		mount: (save) => (
			<Opener>
				{(open, set) => (
					<CustomModelDialog
						model={open ? { id: "gw-a" } : null}
						onOpenChange={set}
						onSave={() => save.call()}
					/>
				)}
			</Opener>
		),
		api: {},
	},
	{
		name: "shell/ThreadMenu RenameDialog",
		file: "components/shell/ThreadMenu.tsx",
		mount: () => <RenameFromMenu />,
		api: { "operator.whoami": { via: "token", scopes: [] } },
		route: "threads.rename",
	},
	{
		name: "thread/panel/ScriptDialog",
		file: "components/thread/panel/ScriptDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) =>
					open && <ScriptDialog projectId="proj-1" onClose={() => set(false)} />
				}
			</Opener>
		),
		api: { "projectSettings.get": { members: [] } },
		route: "repositories.addScript",
		fill: async () => {
			await typeInto_("script-name", "unit tests");
			await typeInto_("script-command", "pnpm test:unit");
		},
	},
	{
		name: "thread/panel/GitDialog",
		file: "components/thread/panel/GitDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) =>
					open && (
						<GitDialog
							id={THREAD}
							repository="app"
							action="commit"
							suggested="feat"
							onClose={() => set(false)}
							onDone={() => set(false)}
						/>
					)
				}
			</Opener>
		),
		api: {},
		route: "threads.gitAction",
		result: { message: "Committed" },
		// The dialog reads its preview when it mounts; seeding it keeps the form there on open.
		queryClient: () => {
			const client = new QueryClient({
				defaultOptions: { queries: { retry: false } },
			});
			client.setQueryData(gitKey, gitPreview);
			return client;
		},
	},
	{
		name: "settings/ShareServerDialog",
		file: "components/settings/ShareServerDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) => (
					<ShareServerDialog
						request={open ? { source: shareSource } : null}
						onClose={() => set(false)}
					/>
				)}
			</Opener>
		),
		api: {
			...harnessApi([harness]),
			"settings.agentSetup.sharedSet": j(
				'{"unreadable":false,"decided":"shared","instructions":"","instructionsFor":[],"revision":"r1","servers":[]}',
			),
			"settings.agentSetup.previewSharedServer": sharePreview,
		},
		route: "settings.agentSetup.approveSharedServer",
		// Share is off until the source has been read.
		fill: async () => {
			await until(() => submitButton()?.hasAttribute("disabled") === false);
		},
	},
	{
		name: "settings/AddAgentDialog",
		file: "components/settings/AddAgentDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) => <AddAgentDialog open={open} onOpenChange={set} />}
			</Opener>
		),
		api: {
			...harnessApi([]),
			"settings.about.get": null,
			"agents.managed.status": { jobs: [], offer: null },
			"agents.updates.list": { rows: [] },
		},
		route: "settings.harnesses.updateSettings",
		result: SETTINGS,
		// Next on the Local ACP step is the first save a wizard step makes.
		fill: async () => {
			await press(tid("add-agent-tile-local"));
			await typeInto_("add-agent-command", "/bin/acp");
		},
		closes: false,
	},
	{
		name: "settings/SourceConnectDialog",
		file: "components/settings/SourceConnectDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) => (
					<SourceConnectDialog
						open={open}
						onOpenChange={set}
						forHost="github.com"
					/>
				)}
			</Opener>
		),
		api: { "sources.test": probe },
		route: "sources.connect",
		result: { connectionId: "conn-1", report: probe },
		// forHost opens on Details; Test token reaches the step that saves.
		fill: async () => {
			await typeInto(firstField(), "ghp_token_1234");
			await press(submitButton());
			await until(
				() =>
					dialog()?.querySelector("[data-testid=source-test-word]") !== null &&
					submitButton()?.hasAttribute("disabled") === false,
			);
		},
	},
];

async function show(use: Use) {
	const save = flaky(use.result ?? {});
	await renderWithApp(use.mount(save), {
		api: { ...use.api, ...(use.route ? { [use.route]: save.handler } : {}) },
		queryClient: use.queryClient?.(),
	});
	await until(() => opener() !== null);
	return save;
}

async function openIt() {
	const button = opener();
	await act(async () => button?.focus());
	await press(button);
	await until(() => dialog() !== null);
	expect(dialog()?.getAttribute("role")).toBe("dialog");
	return button;
}

const titled = (el: HTMLElement | null) =>
	document.getElementById(el?.getAttribute("aria-labelledby") ?? "")
		?.textContent;

describe.each(USES)("FormDialog in $name", (use) => {
	it(`asks "Discard changes?" on Escape once typed, and its Cancel keeps the typed value @behaviour:form-dialog#discard-changes`, async () => {
		await show(use);
		await openIt();
		await until(() => firstField() !== null);
		const field = firstField();
		await typeInto(field, "typed here");
		await key("Escape");
		await until(() => discard() !== null);
		expect(titled(discard())).toBe("Discard changes?");
		expect(dialog()).not.toBeNull();
		await press(buttonNamed("Cancel", discard() ?? document));
		await until(() => discard() === null);
		expect(dialog()).not.toBeNull();
		expect(await (use.kept?.() ?? firstField()?.value)).toBe("typed here");
	});

	it(`holds Escape and Cancel and sets aria-busy while its save is working @behaviour:form-dialog#held-while-working`, async () => {
		const save = await show(use);
		save.state.failNext = false;
		await openIt();
		await use.fill?.();
		let release!: () => void;
		save.state.hold = new Promise<void>((r) => {
			release = r;
		});
		await press(submitButton());
		await until(() => dialog()?.getAttribute("aria-busy") === "true");
		expect(save.state.calls).toBe(1);
		await key("Escape");
		await wait();
		await press(cancelButton());
		expect(dialog()).not.toBeNull();
		expect(discard()).toBeNull();
		expect(dialog()?.getAttribute("aria-busy")).toBe("true");
		await act(async () => release());
		if (use.closes === false) {
			await until(() => dialog()?.getAttribute("aria-busy") === "false");
		} else {
			await until(() => dialog() === null);
		}
	});

	it(`shows a failed save as a role=alert inside and stays open @behaviour:form-dialog#failure-inside`, async () => {
		const save = await show(use);
		await openIt();
		await use.fill?.();
		await press(submitButton());
		await until(
			() =>
				dialog()
					?.querySelector("[role=alert]")
					?.textContent?.includes(FAILURE) === true,
		);
		expect(save.state.calls).toBe(1);
		await until(() => dialog()?.getAttribute("aria-busy") === "false");
		expect(dialog()).not.toBeNull();
	});

	it(`focuses a field on open, not Close @behaviour:form-dialog#focus`, async () => {
		await show(use);
		await openIt();
		await until(() => dialog()?.contains(document.activeElement) === true);
		const active = document.activeElement as HTMLElement;
		expect(active.matches("input, textarea, [role=combobox]")).toBe(true);
		expect(active.textContent).not.toBe("Close");
	});

	it(`returns focus to the opener when Cancel closes it @behaviour:form-dialog#focus-returns`, async () => {
		await show(use);
		const button = await openIt();
		await press(cancelButton());
		await until(() => dialog() === null);
		await until(() => document.activeElement === button);
	});
});

describe("every FormDialog use has a row", () => {
	it("names no file whose <FormDialog count differs from its rows in the table", () => {
		const sources = import.meta.glob<string>(
			[
				"/src/**/*.tsx",
				"!/src/lint-fixture-kit1/**",
				"!/src/components/kit/lint-fixture-kit1.tsx",
			],
			{
				query: "?raw",
				import: "default",
				eager: true,
			},
		);
		const found: Record<string, number> = {};
		for (const [path, text] of Object.entries(sources)) {
			// FormDialog's own behaviour is held by FormDialog.test.tsx.
			if (/\.test\.tsx$|shared\/FormDialog\.tsx$/.test(path)) continue;
			const count = text.match(/<FormDialog\b/g)?.length ?? 0;
			if (count) found[path.replace("/src/", "")] = count;
		}
		const rows: Record<string, number> = {};
		for (const use of USES) rows[use.file] = (rows[use.file] ?? 0) + 1;
		expect(found).toEqual(rows);
	});
});
