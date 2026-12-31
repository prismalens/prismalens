// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AgentLoadout,
	SharedServerPreview,
	SharedSet,
	ToolServerCan,
	ToolServerExtras,
} from "@prismalens/wire";
import { HARNESS_IDS, HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { AgentLoadoutView } from "@/components/settings/AgentLoadout";
import { SharedInstructionsView } from "@/components/settings/SharedInstructions";
import { ShareServerForm } from "@/components/settings/ShareServerDialog";
import {
	ClientForm,
	KeyForm,
	ToolAccess,
} from "@/components/settings/ToolAccess";
import {
	ToolDefinition,
	ToolDetailView,
} from "@/components/settings/ToolDetail";
import {
	type ToolSource,
	ToolsView,
} from "@/components/settings/ToolsSettings";
import type { GallerySection } from "./gallery";

const noop = () => {};
const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

// The first three agents the registry lists, so the gallery names no agent by hand.
const AGENTS = HARNESS_IDS.slice(0, 3).map((id) => ({
	id,
	label: HARNESS_REGISTRY[id].label,
}));
const [A, B, C] = AGENTS.map((a) => a.id);
const labelOf = (id: string) => AGENTS.find((a) => a.id === id)?.label ?? id;

const loadout: AgentLoadout = {
	agent: A,
	repositoryId: "r-1",
	profile: "own",
	readAt: hoursAgo(0),
	readable: true,
	report: { at: hoursAgo(2), threadId: "t-1" },
	staleReport: null,
	items: [
		{
			kind: "instructions",
			name: "CLAUDE.md",
			scope: "global",
			path: "~/.claude/CLAUDE.md",
			disk: true,
			reported: hoursAgo(2),
			state: "loads",
		},
		{
			kind: "skill",
			name: "review",
			scope: "global",
			path: "~/.claude/skills/review",
			disk: true,
			reported: null,
			state: "found",
		},
		{
			kind: "mcp",
			name: "github",
			scope: "repo",
			path: ".mcp.json",
			disk: true,
			reported: hoursAgo(2),
			state: "in-project",
		},
		{
			kind: "mcp",
			name: "pl-tickets",
			scope: "prismalens",
			path: null,
			disk: false,
			reported: null,
			state: "not-sent",
			note: "Not sent: needs values",
		},
		{
			kind: "hook",
			name: "PreToolUse",
			scope: "global",
			path: "~/.claude/settings.json",
			disk: true,
			reported: null,
			state: "failed",
		},
	],
};

const set: SharedSet = {
	unreadable: false,
	decided: "shared",
	instructions:
		"Prefer read-only commands. Name the file and line for every claim.",
	instructionsFor: [A, B],
	signIn: false,
	revision: "r1",
	servers: [
		{
			name: "docs",
			transport: "stdio",
			command: "node",
			argCount: 2,
			host: null,
			valueNames: ["DOCS_TOKEN"],
			missingValues: ["DOCS_TOKEN"],
			recipients: [A, B],
			changedInSource: false,
			fromAgent: B,
			fromSource: {
				agent: B,
				path: "~/.config/agent/config.json",
				key: "docs",
			},
		},
		{
			name: "tickets",
			transport: "http",
			command: null,
			argCount: 0,
			host: "mcp.example.com",
			valueNames: [],
			missingValues: [],
			recipients: [A],
			changedInSource: true,
			fromAgent: C,
			fromSource: {
				agent: C,
				path: "~/.config/agent/config.json",
				key: "tickets",
			},
		},
	],
};

const MANY: SharedSet["servers"] = Array.from({ length: 32 }, (_, i) => ({
	name: i ? `server-${i + 1}` : "internal-knowledge-base-search-staging-2",
	transport: "http",
	command: null,
	argCount: 0,
	host: i
		? "mcp.example.com"
		: "knowledge-base-search.staging.internal.eu-central-1.example-corporation.com",
	valueNames: [],
	missingValues: i ? [] : ["AUTHORIZATION"],
	recipients: [A, B, C],
	changedInSource: false,
	fromAgent: null,
	fromSource: null,
}));

const live = (over: Partial<ToolServerExtras>): ToolServerExtras => ({
	revision: "r1",
	state: "ready",
	since: null,
	problem: null,
	ways: ["sign-in", "client-id", "key"],
	client: null,
	returnAddress: "http://localhost:3001/api/mcp/sign-in/tickets/return",
	signsInAt: null,
	moreAccess: null,
	network: [],
	unattended: null,
	tools: null,
	...over,
});
const can: ToolServerCan = {
	addAddress: true,
	addCommand: true,
	enterKey: true,
	signIn: true,
	because: null,
	computer: "studio-pc",
};
const ASKS: ToolServerExtras["network"] = [
	{
		id: "q1",
		host: "auth.example.com",
		port: 443,
		address: "192.168.1.20",
		what: "sign-in",
	},
];
const STATES: [string, Partial<ToolServerExtras>][] = [
	["tickets", { state: "signed-in" }],
	[
		"issues",
		{
			state: "signed-in",
			moreAccess: { tools: ["create_issue"], access: ["write"] },
		},
	],
	["metrics", { state: "key-saved" }],
	["wiki", { state: "needs-sign-in", signsInAt: "auth.example.com" }],
	["chat", { state: "signing-in" }],
	["errors", { state: "sign-in-ended" }],
	["code", { state: "needs-key", problem: "no-self-registration" }],
	["pages", { state: "key-refused" }],
	["docs", { state: "unreachable", problem: "certificate" }],
	["old", { state: "unusable", problem: "old-transport", ways: [] }],
	["intranet", { state: "needs-sign-in", network: ASKS }],
	["new", { state: "not-checked" }],
];
const LIVE: SharedSet = {
	...set,
	signIn: true,
	can,
	servers: STATES.map(([name, over]) => ({
		name,
		transport: "http",
		command: null,
		argCount: 0,
		host: `${name}.example.com`,
		valueNames: [],
		missingValues: [],
		recipients: [A, B, C],
		changedInSource: false,
		fromAgent: null,
		fromSource: null,
		live: live(over),
	})),
};

const sources: ToolSource[] = [
	...set.servers.flatMap((v) =>
		v.fromSource ? [{ ...v.fromSource, transport: v.transport }] : [],
	),
	{
		agent: A,
		path: "~/.config/agent/config.json",
		key: "browser",
		transport: "stdio",
	},
	{
		agent: C,
		path: "~/.config/agent/config.json",
		key: "metrics",
		transport: "sse",
	},
];

const preview: SharedServerPreview = {
	source: { agent: B, path: "~/.config/agent/config.json", key: "docs" },
	transport: "stdio",
	command: "/usr/local/bin/node",
	args: [null, null],
	origin: null,
	hasPath: false,
	removed: [],
	env: ["DOCS_TOKEN"],
	headers: [],
	revision: "r-docs",
};

/** Settings → Agents and Tools (#1180 §3.1-§3.3): What loads, shared instructions, the tools and sharing one. */
export const agentsGallery: GallerySection[] = [
	{
		id: "settings-agent-loadout",
		title:
			"Agent: What loads, with a report, a project server and one not sent",
		render: () => (
			<div className="max-w-[42rem]">
				<AgentLoadoutView loadout={loadout} now={NOW} />
			</div>
		),
	},
	{
		id: "settings-agent-loadout-unreadable",
		title:
			"Agent: What loads for an agent PrismaLens cannot read, after a changed setup",
		render: () => (
			<div className="max-w-[42rem]">
				<AgentLoadoutView
					loadout={{
						...loadout,
						readable: false,
						report: null,
						staleReport: { at: hoursAgo(26), threadId: "t-0" },
						items: [],
					}}
					now={NOW}
				/>
			</div>
		),
	},
	{
		id: "settings-shared-instructions",
		title: "Agents: shared instructions and who gets them",
		render: () => (
			<div className="max-w-[42rem]">
				<SharedInstructionsView
					set={set}
					agents={AGENTS}
					saving={false}
					saveError={null}
					onSave={async () => undefined}
					onAgents={noop}
				/>
			</div>
		),
	},
	{
		id: "settings-tools",
		title:
			"Tools: one needing values, one changed at its source, two in an agent's own setup",
		render: () => (
			<div className="max-w-[42rem]">
				<ToolsView
					set={set}
					sources={sources}
					agents={AGENTS}
					labelOf={labelOf}
					onHost
					adding={false}
					onAdding={noop}
					onAdd={async () => undefined}
					onShare={noop}
				/>
			</div>
		),
	},
	{
		id: "settings-tools-none",
		title: "Tools: none yet",
		render: () => (
			<div className="max-w-[42rem]">
				<ToolsView
					set={{ ...set, servers: [] }}
					sources={[]}
					agents={AGENTS}
					labelOf={labelOf}
					onHost
					adding={false}
					onAdding={noop}
					onAdd={async () => undefined}
					onShare={noop}
				/>
			</div>
		),
	},
	{
		id: "settings-tools-many",
		title: "Tools: the most it holds, with a long name and a long address",
		render: () => (
			<div className="max-w-[42rem]">
				<ToolsView
					set={{ ...set, servers: MANY }}
					sources={[]}
					agents={AGENTS}
					labelOf={labelOf}
					onHost
					adding={false}
					onAdding={noop}
					onAdd={async () => undefined}
					onShare={noop}
				/>
			</div>
		),
	},
	{
		id: "settings-tools-states",
		title: "Tools: every state of a server's sign-in or key",
		render: () => (
			<div className="max-w-[42rem]">
				<ToolsView
					set={LIVE}
					sources={[]}
					agents={AGENTS}
					labelOf={labelOf}
					onHost
					adding={false}
					onAdding={noop}
					onAdd={async () => undefined}
					onShare={noop}
				/>
			</div>
		),
	},
	{
		id: "settings-tools-access",
		title: "Tools: a server's Access, in each state",
		render: () => (
			<div className="max-w-[42rem]">
				{LIVE.servers.map(
					(server) =>
						server.live && (
							<ToolAccess
								key={server.name}
								server={server}
								live={server.live}
								can={can}
							/>
						),
				)}
			</div>
		),
	},
	{
		id: "settings-tools-ways",
		title: "Tools: entering a key, and the person's own client",
		render: () => (
			<div className="max-w-[42rem]">
				{LIVE.servers.slice(0, 1).map((server) => (
					<KeyForm
						key={server.name}
						server={server}
						saving={false}
						onSave={noop}
						onClient={noop}
					/>
				))}
				<ClientForm
					returnAddress="http://localhost:3001/api/mcp/sign-in/tickets/return"
					saving={false}
					onSave={noop}
					onKey={noop}
				/>
			</div>
		),
	},
	{
		id: "settings-tools-one",
		title: "Tools: one tool's page",
		render: () => (
			<div className="max-w-[42rem]">
				{set.servers.slice(0, 1).map((server) => (
					<ToolDetailView
						key={server.name}
						server={server}
						source={server.fromSource ?? undefined}
						agents={AGENTS}
						labelOf={labelOf}
						onHost
						owner
						saveError={null}
						definition={
							<ToolDefinition
								def={{
									type: "stdio",
									command: "/usr/local/bin/node",
									args: ["server.js", { value: "ARG_1" }],
									env: ["DOCS_TOKEN"],
								}}
							/>
						}
						onAgents={noop}
						onShare={noop}
						onRemove={noop}
					/>
				))}
			</div>
		),
	},
	{
		id: "settings-tools-share",
		title: "Tools: sharing a server, every argument as dots until revealed",
		render: () => (
			<div className="max-w-[40rem]">
				<ShareServerForm
					agents={AGENTS}
					taken={["docs"]}
					preview={preview}
					onReveal={async () => "server.js"}
					onApprove={noop}
					onState={noop}
				/>
			</div>
		),
	},
];
