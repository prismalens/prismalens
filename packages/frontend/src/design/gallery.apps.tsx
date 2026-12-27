// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	SignInView,
	ToolClient,
	ToolClientEvent,
	ToolClientLimits,
	ToolClientRequest,
} from "@prismalens/contracts";
import type { ReactNode } from "react";
import { AllowedLine, AnswerForm } from "@/components/apps/Answer";
import { ActivityList, AppDetailView } from "@/components/apps/AppDetail";
import { ConnectView, SetupLines } from "@/components/apps/Connect";
import { ConnectedAppsView } from "@/components/apps/ConnectedApps";
import { SignInPageView } from "@/components/apps/SignInPage";
import { SettingGroup } from "@/components/shared/SettingRow";
import { fixtureId, type GallerySection } from "./gallery";

const noop = () => {};
const NOW = Date.now();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const CONNECTED_AT = "2026-10-12T09:00:00Z";

const PROJECTS = ["checkout-api", "docs", "infra", "mobile-app"].map(
	(name) => ({
		id: fixtureId(`p-${name}`),
		name: `acme/${name}`,
	}),
);
const list = { projects: PROJECTS, failed: null };
const names = new Map(PROJECTS.map((p) => [p.id, p.name]));
const START: ToolClientLimits = {
	scope: "work",
	level: "auto",
	projects: null,
};

const claude: ToolClient = {
	id: fixtureId("app-claude"),
	name: "Claude Code",
	kind: "claude-code",
	state: "connected",
	offReason: null,
	offAt: null,
	limits: START,
	address: "local",
	through: "localhost:6474",
	allowedAt: CONNECTED_AT,
	lastUsedAt: minutesAgo(2),
	running: 2,
};
const codex: ToolClient = {
	...claude,
	id: fixtureId("app-codex"),
	name: "Codex",
	kind: "codex",
	limits: { scope: "view", level: "auto", projects: ["p-checkout-api"] },
	lastUsedAt: minutesAgo(190),
	running: 0,
};
const off = (
	id: string,
	name: string,
	offReason: ToolClient["offReason"],
): ToolClient => ({
	...codex,
	id: fixtureId(id),
	name,
	kind: "other",
	state: "off",
	offReason,
	offAt: CONNECTED_AT,
});

const request: ToolClientRequest = {
	id: fixtureId("ask-1"),
	name: "Claude Code",
	kind: "claude-code",
	state: "asking",
	clientId: null,
	limits: START,
	through: "localhost:6474",
	returnsTo: "localhost",
	needsCode: true,
	nameInUse: false,
	askedAt: minutesAgo(1),
	expiresAt: minutesAgo(-4),
};

const answer = (
	r: ToolClientRequest,
	opts: { page?: boolean; error?: Error } = {},
) => (
	<AnswerForm
		request={r}
		list={list}
		page={opts.page}
		busy={null}
		error={opts.error ?? null}
		onAllow={noop}
		onRefuse={noop}
	/>
);

const page = (
	props: Partial<Parameters<typeof ConnectedAppsView>[0]>,
): ReactNode => (
	<div className="max-w-[42rem]">
		<ConnectedAppsView
			requests={[]}
			clients={[]}
			names={names}
			now={NOW}
			connecting={false}
			again={null}
			onConnecting={noop}
			onAgain={noop}
			renderAnswer={(r) => answer(r)}
			connect={null}
			renderAgain={() => null}
			{...props}
		/>
	</div>
);

const DOORS = {
	local: { state: "open", url: "http://localhost:6474/mcp" },
	https: { state: "open", url: "https://desk.example.com/mcp" },
} as const;
const SETUP = {
	url: DOORS.local.url,
	add: `claude mcp add --scope user --transport http prismalens-threads ${DOORS.local.url}\nclaude mcp login prismalens-threads`,
	signIn: "claude mcp login prismalens-threads",
};

const detail = (app: ToolClient, activity: ReactNode, stopped = false) => (
	<div className="max-w-[42rem]">
		<AppDetailView
			app={app}
			limits={app.limits}
			list={list}
			now={NOW}
			error={null}
			stopped={
				stopped
					? [
							{
								thread: {
									id: fixtureId("t-1"),
									title: "Update the refund docs",
								},
								result: "not_stopped",
								wakes: [],
							},
							{
								thread: {
									id: fixtureId("t-2"),
									title: "Watch the release checks",
								},
								result: "stopped",
								wakes: ["timer"],
							},
						]
					: []
			}
			stopping={false}
			onStop={noop}
			activity={activity}
			again={null}
			onAgain={noop}
			onName={noop}
			onLimits={noop}
			onDisconnect={noop}
			onRemove={noop}
		/>
	</div>
);

const event = (
	n: number,
	what: ToolClientEvent["what"],
	more: Partial<ToolClientEvent> = {},
): ToolClientEvent => ({
	id: fixtureId(`e-${n}`),
	at: minutesAgo(n * 7),
	by: "app",
	what,
	thread: null,
	count: 1,
	reason: null,
	...more,
});
const checkout = { id: fixtureId("t-3"), title: "Fix the flaky checkout test" };
const EVENTS = [
	event(1, "started", { thread: checkout }),
	event(2, "read", { thread: checkout, count: 12 }),
	event(3, "denied", { reason: "above_level" }),
	event(4, "limits_changed", { by: "person" }),
	event(5, "connected", { by: "person" }),
];

/** The page covers the window; a transformed box keeps it in its card. */
const signIn = (view: SignInView) => (
	<div className="relative h-[460px] overflow-hidden rounded-pool [transform:translateZ(0)]">
		<SignInPageView
			view={view}
			renderAnswer={(r) => answer(r, { page: true })}
		/>
	</div>
);

/** Settings → Connected apps, and the page a connecting app opens. */
export const appsGallery: GallerySection[] = [
	{
		id: "settings-apps",
		title: "Connected apps: one asks, two connected, three off",
		render: () =>
			page({
				requests: [request],
				clients: [
					claude,
					codex,
					off("app-old", "Laptop helper", "disconnected"),
					off("app-unused", "Release bot", "unused"),
					off("app-copied", "Night runner", "token_reused"),
				],
			}),
	},
	{
		id: "settings-apps-none",
		title: "Connected apps: none yet",
		render: () => page({}),
	},
	{
		id: "settings-apps-requests",
		title:
			"Connected apps: a wrong code, a name already connected, and one allowed that hasn't finished",
		render: () =>
			page({
				requests: [
					request,
					{
						...request,
						id: fixtureId("ask-2"),
						name: "Codex",
						kind: "codex",
						needsCode: false,
						nameInUse: true,
					},
					{
						...request,
						id: fixtureId("ask-3"),
						name: "Release bot",
						kind: "other",
						state: "allowed",
					},
				],
				renderAnswer: (r) =>
					r.state === "allowed" ? (
						<AllowedLine />
					) : (
						answer(
							r,
							r.needsCode
								? {
										error: Object.assign(new Error("code"), {
											data: { reason: "code_wrong", triesLeft: 3 },
										}),
									}
								: {},
						)
					),
			}),
	},
	{
		id: "settings-apps-connect",
		title: "Connected apps: what to add in an app, then nothing arrives",
		render: () => (
			<div className="max-w-[42rem]">
				{[false, true].map((late) => (
					<SettingGroup key={String(late)} title="Connect an app">
						<div className="flex flex-col gap-2 pt-2.5 pb-2">
							<ConnectView
								kind={late ? "other" : "claude-code"}
								onKind={noop}
								where="local"
								onWhere={noop}
								addresses={DOORS}
							>
								<SetupLines
									setup={late ? { ...SETUP, add: null, signIn: null } : SETUP}
									kind={late ? "other" : "claude-code"}
									again={false}
									late={late}
								/>
							</ConnectView>
						</div>
					</SettingGroup>
				))}
			</div>
		),
	},
	{
		id: "settings-apps-many",
		title: "Connected apps: long names and one letter",
		render: () =>
			page({
				clients: [
					"supercalifragilisticexpialidocious-runne",
					"Nightly release helper, workshop machine",
					"é",
					"発売準備チェック",
				].map((name, i) => ({
					...claude,
					id: fixtureId(`app-long-${i}`),
					name,
					kind: "other",
					running: i === 0 ? 12 : 0,
					lastUsedAt: i === 1 ? null : minutesAgo(3000),
				})),
			}),
	},
	{
		id: "settings-apps-one",
		title: "Connected apps: one app's page",
		render: () =>
			detail(
				claude,
				<SettingGroup title="Activity">
					<ActivityList events={EVENTS} now={NOW} />
				</SettingGroup>,
			),
	},
	{
		id: "settings-apps-off",
		title: "Connected apps: an app disconnected, two threads left behind",
		render: () =>
			detail(
				{ ...off("app-gone", "Laptop helper", "disconnected"), running: 1 },
				null,
				true,
			),
	},
	{
		id: "app-sign-in",
		title: "The page an app opens: the owner's browser",
		render: () => signIn({ view: "answer", request }),
	},
	{
		id: "app-sign-in-code",
		title: "The page an app opens: any other browser",
		render: () =>
			signIn({
				view: "wait",
				name: "Claude Code",
				kind: "claude-code",
				code: "482913",
				expiresAt: minutesAgo(-4),
			}),
	},
	{
		id: "app-sign-in-end",
		title: "The page an app opens: connected, then ended",
		render: () => (
			<div className="flex flex-col gap-3">
				{signIn({ view: "connected", name: "Codex", kind: "codex" })}
				{signIn({ view: "ended" })}
			</div>
		),
	},
];
