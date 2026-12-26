// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolveSpec, type ThreadContext } from "@prismalens/contracts";
import { act, type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConnectedApps } from "@/components/apps/ConnectedApps";
import { RemoveProject } from "@/components/projects/RemoveProject";
import { KeptWorkspaces } from "@/components/run/KeptWorkspaces";
import {
	EnvironmentRows,
	ModelsSection,
	RuntimeFields,
} from "@/components/settings/AgentDetail";
import { AgentInstances } from "@/components/settings/AgentInstances";
import { AgentProgram } from "@/components/settings/AgentProgram";
import { UpdateAvailable } from "@/components/settings/about/UpdatesPanel";
import { BrowserSettings } from "@/components/settings/BrowserSettings";
import { DangerZoneSettings } from "@/components/settings/DangerZoneSettings";
import { DevicesTab } from "@/components/settings/DevicesTab";
import { GitHostsSettings } from "@/components/settings/GitHostsSettings";
import { UnattendedGithubRow } from "@/components/settings/HarnessSettings";
import { PermissionsSettings } from "@/components/settings/PermissionsSettings";
import { PreviewsSettings } from "@/components/settings/PreviewsSettings";
import { ToolsSettings } from "@/components/settings/ToolsSettings";
import { DeleteThreadDialog } from "@/components/shell/DeleteThreadDialog";
import { SettleDialog } from "@/components/shell/SettleDialog";
import { ScheduleRows } from "@/components/thread/box/BoxSchedules";
import { useKeptRows } from "@/components/thread/box/turn-rows";
import { GitOutcome } from "@/components/thread/git/GitOutcome";
import { OverLine } from "@/components/thread/over/OverLine";
import { KindTab } from "@/components/thread/panel/KindTab";
import { PrFinish } from "@/components/thread/panel/PrFinish";
import { PrSubscriptions } from "@/components/thread/panel/PrSubscriptions";
import { RewindDialog } from "@/components/thread/RewindDialog";
import type { RewindTarget } from "@/components/thread/use-rewind";
import { useThreadJobs } from "@/lib/api/hooks/use-scheduled-orpc";
import { Route as ScheduleRoute } from "@/routes/_authenticated/schedules/$id";
import { applied, BATCH, counted } from "@/test/batch";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { api, appList, choose, client, limits } from "@/test/tool-clients";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useParams: () => ({ id: "id-1" }),
		useSearch: () => ({}),
	}),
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

const FAILURE = "The host refused this change";
const wait = (ms = 30) =>
	act(async () => new Promise((r) => setTimeout(r, ms)));
/** Waits inside `act`, so a read that lands meanwhile updates React there too. */
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 100 && !ready(); i++) await wait(10);
	if (!ready()) throw new Error(`never ready: ${ready}`);
};
const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]");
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
const buttonNamed = (name: string, within: ParentNode = document) =>
	Array.from(
		within.querySelectorAll<HTMLElement>("button, [role=switch]"),
	).find((b) => b.textContent?.trim() === name) ?? null;
const scrim = () =>
	act(async () => {
		Array.from(document.querySelectorAll("[data-float=scrim]"))
			.at(-1)
			?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
const typeInto = (input: HTMLInputElement | null, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});

/** The real mutation's route: held, failing once, then answering. */
function flaky(result: unknown) {
	const state = {
		sent: [] as unknown[],
		failNext: true,
		hold: null as Promise<void> | null,
	};
	const handler = async (req: ApiRequest) => {
		state.sent.push({ ...req.params, ...(req.body as object | undefined) });
		await state.hold;
		if (state.failNext) {
			state.failNext = false;
			throw new Error(FAILURE);
		}
		return result;
	};
	return { state, handler };
}

interface Use {
	name: string;
	/** The file under src that owns the `<Confirm`. */
	file: string;
	mount: () => ReactNode;
	/** Other routes the surface reads. */
	api: ApiMap;
	/** The procedure the Confirm's action calls, and what it sends. */
	route: string;
	result?: unknown;
	sends: unknown;
	/** The control that opens it. */
	opener: () => HTMLElement | null;
	word?: string;
	/** For an opener that is not a plain press, such as a select's option. */
	open?: () => Promise<void>;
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

/** Fixtures are JSON text: the table reads as rows, not as object literals. */
const j = (text: string) => JSON.parse(text);
const tid = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const THREAD = "11111111-1111-1111-1111-111111111111";
const SETTINGS = { harness: "claude-code", canEditRuntime: true };
const settingsApi = {
	"settings.harnesses.getSettings": SETTINGS,
	"settings.harnesses.getHarnesses": {
		harnesses: [],
		instances: [],
		selection: { harness: "claude-code" },
	},
};
const device = j(
	'{"id":"dev-1","name":"Pixel","userAgent":null,"current":false,"createdAt":"2026-01-01T00:00:00Z","lastSeenAt":null,"push":null,"canStartRuns":false}',
);
const sub = {
	...j(
		'{"id":"sub-1","threadId":"thread-1","prId":"pr-1","pr":"acme/subs#7","url":"https://github.com/acme/subs/pull/7","host":"github","createdBy":"agent","summary":"Failing checks.","state":"active","paused":null,"hostError":null,"deliveryFailing":null,"endReason":null,"endNote":null,"counts":{"delivered":2,"waiting":2,"filtered":0,"withdrawn":0,"alreadySent":0},"since":"2026-11-17T10:00:00.000Z","lastDeliveredAt":null,"lastReadAt":null,"endedAt":null}',
	),
	spec: resolveSpec("agent", {
		events: ["checks"],
		delivery: "wake",
		once: false,
	}),
};
const projectContext: Extract<ThreadContext, { kind: "project" }> = j(
	'{"threadId":"th-1","title":"Thread","machine":{"hostName":"h","os":"linux","isHost":true,"isOwner":true},"agent":{"harness":"agent","model":"m","effort":null},"workspace":null,"lineage":[],"plan":null,"pullRequests":[],"kind":"project","project":{"id":"proj-1","name":"Webapp"},"scripts":[{"id":"s-1","runner":"custom","name":"unit tests","command":"pnpm test:unit"}]}',
);
const rewindRepo = j(
	'{"repo":"app","state":"ok","head":"h1","tree":"t1","revert":[{"path":"src/a.ts","status":"modified"}],"duringTurn":[],"kept":[],"commits":0}',
);
const restorePreview = j(
	'{"op":"op-1","repo":"app","block":null,"overwrite":["src/a.ts"],"created":[],"damaged":[],"head":"h1","tree":"t1","backup":"b1","now":"n1"}',
);
const rewind = (target: RewindTarget) => () => (
	<Opener>
		{(open, set) => (
			<RewindDialog
				threadId={THREAD}
				target={open ? target : null}
				onClose={() => set(false)}
				onKept={() => {}}
			/>
		)}
	</Opener>
);
const opens = () => buttonNamed("Open it");

const harness = (over: object = {}) => ({
	...j(
		'{"id":"claude-code","label":"Claude Code","binary":"claude","installed":true,"runnable":true,"tested":null,"install":"","defaultModel":null,"localDefault":{"permission":null},"modelVia":"acp","loginHint":"","envModel":null,"windowsOnlyPath":null,"cliBinary":"","configDir":null,"providerKeys":[],"envVars":[],"models":{"source":"harness","asOf":"","entries":[]},"checked":null}',
	),
	...over,
});
const agentApi = (agent: object, settings: object = {}) => ({
	"settings.harnesses.getHarnesses": {
		harnesses: [agent],
		instances: [],
		selection: { harness: "claude-code" },
	},
	"settings.harnesses.getSettings": { ...SETTINGS, ...settings },
});
const UPDATE = "settings.harnesses.updateSettings";
const pointer = (el: Element | null | undefined, type: string) =>
	act(async () => {
		el?.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				button: 0,
				ctrlKey: false,
				pointerType: "mouse",
			}),
		);
	});
/** A Radix select picks the way a pointer does: press the trigger, then the option. */
const pickFullAccess = async () => {
	await pointer(tid("permissions-agent-claude-code-select"), "pointerdown");
	const option = Array.from(document.querySelectorAll("[role=option]")).find(
		(o) => o.textContent === "Full access",
	);
	await pointer(option, "pointerdown");
	await pointer(option, "pointerup");
};
const envRemove = () =>
	document.querySelector<HTMLElement>(
		'[data-testid="env-row-ANTHROPIC_BASE_URL"] [data-testid="env-remove"]',
	);
const program = {
	cli: { active: "1.19.6", previous: null, sizeOnDisk: 150_000_000 },
	adapter: null,
};

const running = {
	id: "commands",
	label: "Commands",
	sentence: "Keep a command running.",
	on: true,
	problem: null,
	turnedOff: { says: "Commands are stopped.", stopsWork: true },
	issue: null,
};

/** What the app's chrome and its lists read on any page. */
const chrome: ApiMap = {
	...settingsApi,
	"threads.asks": { asks: [] },
	"repositories.list": { data: [], total: 0 },
	"schedules.preview": { next: [] },
	"sources.gitHosts": [],
	"sources.hostImages": { enabled: true },
	"runWorkspaces.get": {},
	"drafts.get": null,
	"threads.getSettings": {},
};
const routePage = (route: { options: { component?: unknown } }) => () => {
	const Page = route.options.component as () => ReactNode;
	return <Page />;
};
const openMenu = async () => {
	await pointer(tid("schedule.header-more"), "pointerdown");
	await wait();
	await press(tid("menu-delete"));
};

const BoxScheduleRows = () => {
	const actions = useThreadJobs(THREAD);
	const kept = useKeptRows(actions.list.data?.jobs ?? [], "turn");
	return (
		<ScheduleRows actions={actions} context={projectContext} kept={kept} />
	);
};

const USES: Use[] = [
	{
		name: "apps/AppDetail disconnect",
		file: "components/apps/AppDetail.tsx",
		mount: () => <ConnectedApps app="app-1" />,
		api: api({
			"toolClients.manage.list": appList({
				clients: [client({ running: 2 })],
			}),
		}),
		route: "toolClients.manage.disconnect",
		result: {
			client: client({ state: "off", offReason: "disconnected" }),
			threads: [],
		},
		sends: { id: "app-1", stopRunning: false },
		opener: () => tid("app-disconnect"),
	},
	{
		name: "apps/Limits full access",
		file: "components/apps/Limits.tsx",
		mount: () => <ConnectedApps app="app-1" />,
		api: api({ "toolClients.manage.list": appList({ clients: [client()] }) }),
		route: "toolClients.manage.update",
		result: client({ limits: limits({ level: "full-access" }) }),
		sends: { id: "app-1", limits: limits({ level: "full-access" }) },
		opener: () => tid("app-level"),
		open: async () => {
			await choose("app-level", "Full access");
			await wait();
		},
	},
	{
		name: "thread/over/OverLine",
		file: "components/thread/over/OverLine.tsx",
		mount: () => (
			<OverLine
				threadId={THREAD}
				live={false}
				agent="claude-code"
				plan={null}
				pulls={[]}
				toolConnections={undefined}
				onOpenPr={() => {}}
			/>
		),
		api: {
			"threads.commands": j(
				'{"commands":[{"id":"cmd-1","command":"pnpm test --watch","reason":"Keep it running","startedAt":"2026-01-01T00:00:00Z"}]}',
			),
		},
		route: "threads.stopCommand",
		result: { stopped: true },
		sends: { id: THREAD, commandId: "cmd-1" },
		opener: () => tid("over-commands"),
		open: async () => {
			await press(tid("over-commands"));
			await until(() => tid("over-command-stop") !== null);
			await press(tid("over-command-stop"));
		},
	},
	{
		name: "thread/box/BoxSchedules",
		file: "components/thread/box/BoxSchedules.tsx",
		mount: () => <BoxScheduleRows />,
		api: {
			"threads.cron": j(
				'{"jobs":[{"id":"job-1","name":"Error rate","schedule":"0 9 * * *","prompt":"Read it","createdBy":"agent","skipIfBusy":false,"paused":null,"recurring":true,"next":null,"expires":null,"pending":false,"lastFiredAt":null,"skipped":0,"createdAt":"2026-01-01T00:00:00Z"}]}',
			),
		},
		route: "threads.deleteCron",
		result: { removed: true },
		sends: { id: THREAD, jobId: "job-1" },
		opener: () => {
			const row = document.querySelector<HTMLElement>(
				'[data-testid="details-schedule"] [aria-expanded=false], [data-testid="details-schedule"][aria-expanded=false]',
			);
			row?.click();
			return tid("details-job-delete");
		},
	},
	{
		name: "thread/GitOutcome abort merge",
		file: "components/thread/git/GitOutcome.tsx",
		mount: () => (
			<GitOutcome
				result={{
					message: "Merge conflict",
					conflicts: ["a.txt"],
					mergeHead: "abc123",
					mergeAttempt: "try1",
				}}
				abort={{
					id: THREAD,
					repository: "app",
					head: "feat",
					expectedHead: "def456",
				}}
				close={vi.fn()}
				retry={vi.fn()}
			/>
		),
		api: {},
		route: "threads.gitAction",
		result: { message: "Merge aborted." },
		sends: {
			id: THREAD,
			repository: "app",
			command: {
				action: "abort",
				head: "feat",
				expectedHead: "def456",
				mergeHead: "abc123",
				mergeAttempt: "try1",
			},
		},
		opener: () => buttonNamed("Abort merge"),
	},
	{
		name: "run/KeptWorkspaces",
		file: "components/run/KeptWorkspaces.tsx",
		mount: () => <KeptWorkspaces runId="run-1" />,
		api: {
			"runWorkspaces.listForRun": j(
				'{"canEdit":true,"workspaces":[{"dir":"/w/a","serviceId":null,"method":"worktree","keptAt":"2026-01-01T00:00:00Z","reason":"changed"}]}',
			),
		},
		route: "runWorkspaces.remove",
		result: { removed: true, reason: "removed-by-user" },
		sends: { runId: "run-1", dir: "/w/a" },
		opener: () => buttonNamed("Remove"),
	},
	{
		name: "thread/panel/KindTab",
		file: "components/thread/panel/KindTab.tsx",
		mount: () => <KindTab context={projectContext} />,
		api: {},
		route: "repositories.removeScript",
		sends: { id: "proj-1", scriptId: "s-1" },
		opener: () => tid("script-remove-open"),
	},
	{
		name: "thread/panel/PrFinish",
		file: "components/thread/panel/PrFinish.tsx",
		mount: () => (
			<PrFinish
				id="thread-1"
				pr={{
					id: "pr-1",
					number: 42,
					host: "github",
					can: { rerunCheck: true },
					repo: "acme/shop",
					title: "Update",
					url: "https://github.com/acme/shop/pull/42",
					state: "open",
					tone: "open",
					checks: { state: "passing", total: 1, failed: 0, pending: 0 },
					review: "none",
					conflicts: false,
					source: "branch",
					fetchedAt: null,
					account: "you",
					complete: true,
					canMerge: true,
					mergeMethods: ["squash"],
					baseRef: "main",
					headSha: "a".repeat(40),
					mergeState: "clean",
				}}
			/>
		),
		api: {},
		route: "threads.prFinish",
		result: { state: "confirmed" },
		sends: {
			id: "thread-1",
			prId: "pr-1",
			headSha: "a".repeat(40),
			baseRef: "main",
			account: "you",
			action: "merge",
			method: "squash",
			confirmKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
		},
		opener: () => buttonNamed("Merge"),
	},
	{
		name: "thread/panel/PrSubscriptions",
		file: "components/thread/panel/PrSubscriptions.tsx",
		mount: () => <PrSubscriptions threadId="thread-1" prId="pr-1" />,
		api: {
			"prSubscriptions.list": { subscriptions: [sub], statusEnabled: true },
		},
		route: "prSubscriptions.cancel",
		sends: { id: "thread-1", subscriptionId: "sub-1" },
		opener: () => tid("pr-sub-cancel"),
	},
	{
		name: "settings/DevicesTab",
		file: "components/settings/DevicesTab.tsx",
		mount: () => <DevicesTab />,
		api: {
			"operator.whoami": { via: "token", scopes: ["admin:access"] },
			"pairing.manage.listDevices": { devices: [device] },
		},
		route: "pairing.manage.revokeDevice",
		sends: { id: "dev-1" },
		opener: () => tid("device-revoke"),
	},
	{
		name: "settings/HarnessSettings UnattendedGithubRow",
		file: "components/settings/HarnessSettings.tsx",
		mount: () => <UnattendedGithubRow />,
		api: settingsApi,
		route: "settings.harnesses.updateSettings",
		sends: { unattendedGithub: true },
		opener: () => tid("harness-unattended-github"),
	},
	{
		name: "settings/ToolDetail",
		file: "components/settings/ToolDetail.tsx",
		mount: () => <ToolsSettings server="docs" />,
		api: {
			...settingsApi,
			"operator.whoami": { via: "token", scopes: ["admin:access"] },
			"settings.agentSetup.sharedSources": [],
			"settings.agentSetup.sharedSet": j(
				'{"unreadable":false,"decided":"shared","instructions":"","instructionsFor":[],"revision":"r1","servers":[{"name":"docs","transport":"stdio","command":"node","argCount":0,"host":null,"valueNames":[],"missingValues":[],"recipients":[],"changedInSource":false,"fromAgent":null,"fromSource":null}]}',
			),
		},
		route: "settings.agentSetup.removeSharedServer",
		sends: { name: "docs" },
		opener: () => buttonNamed("Remove"),
	},
	{
		name: "settings/BrowserSettings",
		file: "components/settings/BrowserSettings.tsx",
		mount: () => <BrowserSettings />,
		api: {
			"browser.getSettings": { agentBrowser: true, links: "system" },
			"operator.whoami": { via: "token", scopes: ["admin:access"] },
		},
		route: "browser.clear",
		sends: {},
		result: { browsers: { desktop: false, web: true } },
		// Held until the operator read says this is the host.
		opener: () =>
			document.querySelector<HTMLElement>(
				'[data-testid="browser-clear"]:not([disabled])',
			),
	},
	{
		name: "settings/PreviewsView",
		file: "components/settings/PreviewsView.tsx",
		mount: () => <PreviewsSettings />,
		api: {
			"operator.whoami": { via: "token", scopes: ["admin:access"] },
			"previews.list": [running],
		},
		route: "previews.set",
		sends: { id: "commands", on: false },
		result: [{ ...running, on: false }],
		opener: () =>
			document.querySelector<HTMLElement>(
				'[data-testid="preview-switch-commands"]:not([disabled])',
			),
	},
	{
		name: "settings/DangerZoneSettings reset",
		file: "components/settings/DangerZoneSettings.tsx",
		mount: () => <DangerZoneSettings />,
		api: { "settings.about.get": null },
		route: "settings.danger.resetData",
		sends: { confirmation: "RESET" },
		opener: () => buttonNamed("Reset data"),
		word: "RESET",
	},
	{
		name: "settings/DangerZoneSettings factory",
		file: "components/settings/DangerZoneSettings.tsx",
		mount: () => <DangerZoneSettings />,
		api: { "settings.about.get": null },
		route: "settings.danger.factoryReset",
		sends: { confirmation: "FACTORY RESET" },
		opener: () => buttonNamed("Factory reset"),
		word: "FACTORY RESET",
	},
	{
		name: "shell/SettleDialog",
		file: "components/shell/SettleDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) =>
					open && (
						<SettleDialog
							thread={{ id: "t-1", title: "T" }}
							onClose={() => set(false)}
						/>
					)
				}
			</Opener>
		),
		api: {
			"threads.settlePreview": j(
				'{"wakes":1,"watches":0,"crons":0,"running":0,"worktrees":[]}',
			),
		},
		route: "threads.settle",
		result: { ids: ["t-1"], previous: [], undoUntil: null, ended: null },
		sends: { id: "t-1", settled: true },
		opener: opens,
	},
	{
		name: "shell/DeleteThreadDialog",
		file: "components/shell/DeleteThreadDialog.tsx",
		mount: () => (
			<Opener>
				{(open, set) =>
					open && (
						<DeleteThreadDialog
							thread={{ id: THREAD, title: "T" }}
							onClose={() => set(false)}
						/>
					)
				}
			</Opener>
		),
		api: { "threads.countBatch": counted("delete", 1) },
		route: "threads.applyBatch",
		result: applied("delete"),
		sends: { batchId: BATCH },
		opener: opens,
	},
	{
		name: "thread/RewindDialog edit",
		file: "components/thread/RewindDialog.tsx",
		mount: rewind({ mode: "edit", seq: 3, text: "Use port 8080" }),
		api: {
			"threads.rewindPreview": {
				...j(
					'{"seq":3,"messageOrdinal":7,"revision":12,"block":null,"turns":1,"stays":[],"session":{"via":"fork","why":null}}',
				),
				repos: [rewindRepo],
			},
		},
		route: "threads.rewind",
		result: j(
			'{"state":"done","sent":true,"reverted":[],"kept":[],"rewindId":"rw-1"}',
		),
		sends: j(
			`{"id":"${THREAD}","seq":3,"text":"Use port 8080","expect":{"messageOrdinal":7,"revision":12,"repos":{"app":{"head":"h1","tree":"t1"}}},"include":[]}`,
		),
		opener: opens,
	},
	{
		name: "thread/RewindDialog undo",
		file: "components/thread/RewindDialog.tsx",
		mount: rewind({ mode: "undo", rewindId: "rw-1", turns: 1 }),
		api: {},
		route: "threads.rewindUndo",
		result: { state: "done", restored: [], kept: [] },
		sends: { id: THREAD, rewindId: "rw-1" },
		opener: opens,
	},
	{
		name: "thread/RewindDialog restore",
		file: "components/thread/RewindDialog.tsx",
		mount: rewind({ mode: "restore", op: "op-1" }),
		api: {
			"threads.rewindRestorePreview": restorePreview,
			"investigations.getChangesPatch": {
				state: "ok",
				patch: "",
				at: "absent",
			},
		},
		route: "threads.rewindRestore",
		result: { state: "done", restored: [], kept: [] },
		sends: {
			id: THREAD,
			op: "op-1",
			expect: { head: "h1", tree: "t1" },
			include: [],
		},
		opener: opens,
	},
	{
		name: "settings/DeleteConnectionDialog (GitHostsSettings)",
		file: "components/settings/DeleteConnectionDialog.tsx",
		mount: () => <GitHostsSettings />,
		api: {
			"sources.gitHosts": j(
				'[{"host":"github.com","order":["stored"],"ambiguous":false,"stored":[{"connectionId":"s-1","label":"work","fingerprint":"fp","status":"ACTIVE","testedAt":null,"pinnedRepos":[]}],"env":null,"machine":null,"unpinnedRepos":[]}]',
			),
			"sources.hostImages": { enabled: true },
			"integrations.getConnectionDeletionImpact": {
				repositories: [],
				connections: [],
			},
			"settings.threadContext.get": {},
			"operator.whoami": { via: "token", scopes: [] },
		},
		route: "integrations.deleteConnection",
		sends: { id: "s-1" },
		opener: () => tid("host-delete-token"),
	},
	{
		name: "settings/PermissionsSettings",
		file: "components/settings/PermissionsSettings.tsx",
		mount: () => <PermissionsSettings />,
		api: { ...agentApi(harness()), "allowances.list": [] },
		route: UPDATE,
		sends: { accessLevels: { "claude-code": "full-access" } },
		opener: () => tid("permissions-agent-claude-code-select"),
		open: pickFullAccess,
	},
	{
		name: "settings/AgentDetail custom model",
		file: "components/settings/AgentDetail.tsx",
		mount: () => <ModelsSection agent={harness() as never} />,
		api: agentApi(harness(), { customModels: { "claude-code": ["gw-a"] } }),
		route: UPDATE,
		sends: { customModels: { "claude-code": [] } },
		opener: () => tid("custom-model-remove"),
	},
	{
		name: "settings/AgentDetail local agent",
		file: "components/settings/AgentDetail.tsx",
		mount: () => <RuntimeFields id={"local" as never} />,
		api: agentApi(harness({ id: "local", label: "Local agent" }), {
			localAgent: { command: "/bin/acp", args: [] },
		}),
		route: UPDATE,
		sends: { localAgent: null },
		opener: () => buttonNamed("Remove local agent"),
	},
	{
		name: "settings/AgentDetail variable",
		file: "components/settings/AgentDetail.tsx",
		mount: () => <EnvironmentRows id={"claude-code" as never} />,
		api: agentApi(
			harness({
				envVars: [{ name: "ANTHROPIC_BASE_URL", state: "set", inEnv: false }],
			}),
		),
		route: UPDATE,
		sends: { env: { "claude-code": { ANTHROPIC_BASE_URL: null } } },
		opener: envRemove,
	},
	{
		name: "settings/AgentProgram",
		file: "components/settings/AgentProgram.tsx",
		mount: () => (
			<AgentProgram
				id={"opencode" as never}
				agent={
					harness({
						id: "opencode",
						label: "OpenCode",
						readiness: {
							ready: true,
							shared: false,
							state: "ready",
							missing: null,
							binary: { source: "managed", version: "1.19.6", path: "p" },
							adapter: null,
						},
					}) as never
				}
			/>
		),
		api: {
			...agentApi(harness({ id: "opencode" })),
			"agents.managed.status": { jobs: [], offer: null },
			"agents.updates.list": { rows: [] },
			"settings.about.get": {
				checkForUpdates: true,
				autoInstall: "off",
				update: { available: false, latest: null },
			},
			"agents.managed.program": program,
		},
		route: "agents.managed.remove",
		sends: { agent: "opencode", target: "cli" },
		opener: () => buttonNamed("Remove PrismaLens's copy"),
	},
	{
		name: "settings/about/UpdatesPanel",
		file: "components/settings/about/UpdatesPanel.tsx",
		mount: () => (
			<UpdateAvailable
				about={
					{
						version: "0.5.2",
						upgradeCommand: "pl upgrade",
						update: {
							available: true,
							latest: "0.6.0",
							notes: null,
							install: { available: true, liveTurns: 2 },
						},
					} as never
				}
				liveRuns={2}
			/>
		),
		api: {
			"settings.update.status": {
				phase: "downloading",
				version: "0.6.0",
				upgradeCommand: "pl upgrade",
				draining: true,
			},
		},
		route: "settings.update.install",
		sends: { version: "0.6.0", whenBusy: "stop" },
		opener: () => tid("about-install"),
	},
	{
		name: "settings/AgentInstances",
		file: "components/settings/AgentInstances.tsx",
		mount: () => <AgentInstances agent={harness() as never} />,
		api: {
			"settings.harnesses.getHarnesses": {
				harnesses: [harness()],
				instances: [
					{
						id: "cwork00000000000000000001",
						harness: "claude-code",
						label: "Work",
						home: "/instances/cwork00000000000000000001/home",
						localDefault: { permission: null },
						endpoint: null,
						createdAt: "2026-01-01T00:00:00Z",
						checked: null,
					},
				],
				selection: { harness: "claude-code" },
			},
		},
		route: "agents.instances.remove",
		sends: { id: "cwork00000000000000000001" },
		opener: () => buttonNamed("Remove"),
	},
	{
		name: "routes/schedules/$id",
		file: "routes/_authenticated/schedules/$id.tsx",
		mount: routePage(ScheduleRoute),
		api: {
			...chrome,
			"schedules.get": j(
				'{"schedule":{"id":"id-1","name":"Check","enabled":true,"subject":"none","description":"Daily","recurrence":{"type":"interval","everyMinutes":60,"anchorAt":"2026-11-10T00:00:00.000Z"},"missedPolicy":"skip"},"canEdit":true,"hostName":"host","ticks":[],"nextCursor":null}',
			),
		},
		route: "schedules.remove",
		sends: { id: "id-1" },
		opener: () => tid("schedule.header-more"),
		open: openMenu,
	},
	{
		name: "projects/RemoveProject",
		file: "components/projects/RemoveProject.tsx",
		mount: () => (
			<Opener>
				{(open, set) => (
					<RemoveProject
						id="repo-1"
						name="acme/demo"
						open={open}
						onOpenChange={set}
					/>
				)}
			</Opener>
		),
		api: {
			"repositories.removal": { threads: 0, running: 0, schedules: 0 },
		},
		route: "repositories.delete",
		sends: { id: "repo-1", stopRunning: false },
		opener: () => buttonNamed("Open it"),
	},
];

async function show(use: Use) {
	const failing = flaky(use.result ?? {});
	const app = await renderWithApp(use.mount(), {
		api: { ...use.api, [use.route]: failing.handler },
	});
	await until(() => use.opener() !== null);
	return { app, ...failing };
}

async function openIt(use: Use) {
	const opener = use.opener();
	await act(async () => opener?.focus());
	await (use.open ? use.open() : press(opener));
	expect(dialog()?.getAttribute("data-behaviour")).toBe("confirm");
	if (use.word)
		await typeInto(dialog()?.querySelector("input") ?? null, use.word);
	// A body that waits on a preview holds the main button until it has loaded.
	await until(() => ok()?.hasAttribute("disabled") === false);
	return opener;
}
/** The main button is the last one in the dialog. */
const ok = () =>
	Array.from(dialog()?.querySelectorAll<HTMLElement>("button") ?? []).pop() ??
	null;
const cancel = () => buttonNamed("Cancel", dialog() ?? document);

describe.each(USES)("Confirm in $name", (use) => {
	it("R5: stays open on a failure with its message inside, runs again from the same button and closes on success", async () => {
		const { state } = await show(use);
		await openIt(use);
		await press(ok());
		expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain(
			FAILURE,
		);
		expect(state.sent).toEqual([use.sends]);
		await press(ok());
		expect(dialog()).toBeNull();
		expect(state.sent).toEqual([use.sends, use.sends]);
	});

	it("R4: Escape and the scrim cancel when idle, and neither they nor Cancel close it while working", async () => {
		const { state } = await show(use);
		state.failNext = false;
		await openIt(use);
		await key("Escape");
		await wait();
		expect(dialog()).toBeNull();
		await openIt(use);
		await scrim();
		await wait();
		expect(dialog()).toBeNull();
		expect(state.sent).toEqual([]);
		let release!: () => void;
		state.hold = new Promise<void>((r) => {
			release = r;
		});
		await openIt(use);
		await press(ok());
		await press(ok());
		await key("Escape");
		await scrim();
		await press(cancel());
		expect(dialog()?.getAttribute("aria-busy")).toBe("true");
		expect(state.sent).toEqual([use.sends]);
		await act(async () => release());
		await wait();
		expect(dialog()).toBeNull();
	});

	it("R6: closing after success returns focus to the opener while it is still there", async () => {
		const { state } = await show(use);
		state.failNext = false;
		const opener = await openIt(use);
		await press(ok());
		expect(dialog()).toBeNull();
		expect(document.activeElement).toBe(opener);
	});

	it("R6: closing returns focus to the opener", async () => {
		await show(use);
		const opener = await openIt(use);
		await press(cancel());
		expect(dialog()).toBeNull();
		expect(document.activeElement).toBe(opener);
	});
});

describe("removing a custom model while another settings save is pending", () => {
	it("holds Remove until the added model is in the list, then keeps it", async () => {
		let saved = ["gw-a", "gw-b"];
		let release!: () => void;
		const held = new Promise<void>((r) => {
			release = r;
		});
		const sent: string[][] = [];
		const settings = () => ({
			...SETTINGS,
			customModels: { "claude-code": saved },
		});
		await renderWithApp(<ModelsSection agent={harness() as never} />, {
			api: {
				...agentApi(harness(), {}),
				"settings.harnesses.getSettings": settings,
				[UPDATE]: async (req: ApiRequest) => {
					const next = (req.body as { customModels: Record<string, string[]> })
						.customModels["claude-code"] as string[];
					sent.push(next);
					if (sent.length === 1) await held;
					saved = next;
					return settings();
				},
			},
		});
		await until(() => tid("custom-model-remove") !== null);
		const input = tid("custom-model-input") as HTMLInputElement;
		await typeInto(input, "gw-c");
		await act(async () => input.form?.requestSubmit());
		await wait();
		expect(sent).toEqual([["gw-a", "gw-b", "gw-c"]]);
		await press(tid("custom-model-remove"));
		expect(ok()?.hasAttribute("disabled")).toBe(true);
		await press(ok());
		expect(sent.length).toBe(1);
		await act(async () => release());
		await until(() => ok()?.hasAttribute("disabled") === false);
		await press(ok());
		expect(sent[1]).toEqual(["gw-b", "gw-c"]);
		expect(dialog()).toBeNull();
	});
});

describe("every Confirm use has a row", () => {
	it("names no file whose <Confirm count differs from its rows in the table", () => {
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
			// FormDialog's one Confirm is its Discard changes, held by FormDialog.test.tsx.
			if (/\.test\.tsx$|shared\/FormDialog\.tsx$/.test(path)) continue;
			const count = text.match(/<Confirm\b/g)?.length ?? 0;
			if (count) found[path.replace("/src/", "")] = count;
		}
		const rows: Record<string, number> = {};
		for (const use of USES) rows[use.file] = (rows[use.file] ?? 0) + 1;
		expect(found).toEqual(rows);
	});
});
