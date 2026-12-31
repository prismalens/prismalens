// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Settings → Tools: the MCP servers PrismaLens gives the person's agents (#1180 §3.3). */
import type {
	ApproveSharedServerInput,
	SharedMcpServerView,
	SharedSet,
	SharedSource,
	ToolServerCan,
} from "@prismalens/wire";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, Plug, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Read } from "@/components/kit/Read";
import { settingOf } from "@/components/kit/registry";
import { CommandSign } from "@/components/kit/signs";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOperator } from "@/hooks/use-operator";
import { useHarnesses, useHarnessSettings } from "@/lib/api/hooks";
import {
	useApproveSharedServer,
	useSharedSet,
	useSharedSources,
} from "@/lib/api/hooks/use-agent-setup-orpc";
import { all, useRead } from "@/lib/api/read";
import { cn } from "@/lib/utils";
import { PageActions } from "./PageTop";
import { type ShareRequest, ShareServerDialog } from "./ShareServerDialog";
import { StatePill } from "./source-words";
import { AccessAction, AccessBelow, useToolAccess } from "./ToolAccess";
import { ToolDetail } from "./ToolDetail";
import { problemLine, stateWord } from "./tool-access-text";
import {
	type AgentChoice,
	agentsLine,
	copySource,
	freeName,
	installedAgents,
	nameProblem,
	readTool,
	removedLine,
	serverLine,
} from "./tool-text";

export const RUNS_AS_YOU = "Runs on this computer, as you.";
export const ADD_ON_HOST =
	"Add and share servers on the computer running PrismaLens.";
export const NO_SIGN_IN = "Works if the service needs no key or sign-in.";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;

export type ToolSource = SharedSource & {
	transport: "stdio" | "http" | "sse" | null;
};

export function ToolMark({ transport }: { transport: string | null }) {
	const Icon = transport === "stdio" ? CommandSign : Plug;
	return (
		<span className="inline-flex size-8 shrink-0 items-center justify-center rounded-pool bg-surface-3">
			<Icon aria-hidden className="size-[18px] text-text-2" />
		</span>
	);
}

const MARKED = "[&>div>span:first-child]:w-8 [&>div]:gap-3 min-h-14";

/** What stops a server, or what changed since it was shared, and the button that settles it. */
export function ToolState({
	server,
	source,
	labelOf,
	onHost,
	onShare,
}: {
	server: SharedMcpServerView;
	/** The agent's entry it was copied from, while it is still there. */
	source: SharedSource | undefined;
	labelOf: (id: string) => string;
	onHost: boolean;
	onShare: (request: ShareRequest) => void;
}) {
	// Its state says what is missing once PrismaLens keeps one.
	const missing = !server.live && server.missingValues.length > 0;
	const changed = server.changedInSource && !!source;
	if (!missing && !changed) return null;
	return (
		<>
			<StatePill
				word={{
					text: missing
						? "Needs values"
						: `Changed in ${labelOf(server.fromAgent ?? "")}`,
					tone: "warn",
				}}
				testId={missing ? "tool-needs-values" : "tool-changed"}
			/>
			{onHost && source && (
				<Button
					variant="secondary"
					size="sm"
					className="relative z-10"
					aria-label={`${missing ? "Add values for" : "Copy again:"} ${server.name}`}
					onClick={() =>
						onShare({
							source,
							replace: { name: server.name, recipients: server.recipients },
						})
					}
					data-testid="tool-copy-again"
				>
					{missing ? "Add values" : "Copy again"}
				</Button>
			)}
		</>
	);
}

/** One line for an address or a command, and the name it makes, which the person may change. */
export function AddTool({
	agents,
	taken,
	signIn,
	onAdd,
	onClose,
}: {
	agents: readonly AgentChoice[];
	taken: readonly string[];
	/** PrismaLens can sign in to a server or hold its key. */
	signIn: boolean;
	/** Resolves once the server is saved. */
	onAdd: (input: ApproveSharedServerInput) => Promise<unknown>;
	onClose: () => void;
}) {
	const id = useId();
	const [line, setLine] = useState("");
	const [named, setNamed] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<Error | null>(null);
	const read = readTool(line);
	const typed = read && read.kind !== "problem" ? read : null;
	const name = named ?? (typed ? freeName(typed.name, taken) : "");
	const wrongName = name ? nameProblem(name, taken) : null;
	const problem = read?.kind === "problem" ? read.problem : wrongName;
	const submit = async () => {
		if (!typed || !name || problem || saving) return;
		setSaving(true);
		setError(null);
		try {
			await onAdd({
				name,
				def:
					typed.kind === "address"
						? { type: "http", url: typed.url, query: [], headers: [] }
						: {
								type: "stdio",
								command: typed.command,
								args: typed.args,
								env: [],
							},
				values: {},
				recipients: agents.map((a) => a.id),
				from: null,
			});
			onClose();
		} catch (e) {
			setError(e instanceof Error ? e : new Error(String(e)));
			setSaving(false);
		}
	};
	return (
		<SettingGroup
			title="Add an MCP server"
			testId="tools-adding"
			actions={
				<Button variant="text" size="sm" disabled={saving} onClick={onClose}>
					Cancel
				</Button>
			}
		>
			<form
				className="flex flex-wrap items-end gap-2 pt-2.5"
				onSubmit={(e) => {
					e.preventDefault();
					void submit();
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape" && !line && !saving) onClose();
				}}
			>
				<div className="flex min-w-0 flex-1 basis-64 flex-col gap-1 max-sm:basis-full">
					<label htmlFor={`${id}-line`} className="text-meta text-text-2">
						Address or command
					</label>
					<Input
						id={`${id}-line`}
						autoFocus
						autoComplete="off"
						autoCapitalize="off"
						spellCheck={false}
						value={line}
						onChange={(e) => setLine(e.target.value)}
						placeholder="mcp.example.com or npx some-server"
						aria-describedby={`${id}-says`}
						className="h-8 font-mono"
						data-testid="tools-add-line"
					/>
				</div>
				<div className="flex w-40 flex-col gap-1 max-sm:flex-1">
					<label htmlFor={`${id}-name`} className="text-meta text-text-2">
						Name
					</label>
					<Input
						id={`${id}-name`}
						autoComplete="off"
						autoCapitalize="off"
						spellCheck={false}
						value={name}
						onChange={(e) => setNamed(e.target.value || null)}
						maxLength={40}
						aria-invalid={!!wrongName}
						aria-describedby={`${id}-says`}
						className="h-8"
						data-testid="tools-add-name"
					/>
				</div>
				<Button
					type="submit"
					variant="primary"
					disabled={!typed || !name || !!problem || saving}
					data-testid="tools-add-submit"
				>
					{saving ? "Adding" : "Add"}
				</Button>
			</form>
			<div
				id={`${id}-says`}
				aria-live="polite"
				className="min-h-11 pt-1.5 text-meta text-text-3"
				data-testid="tools-add-says"
			>
				{problem ? (
					<p className="text-danger">{problem}</p>
				) : typed?.kind === "command" ? (
					<p>{RUNS_AS_YOU}</p>
				) : typed ? (
					<>
						{!signIn && <p>{NO_SIGN_IN}</p>}
						{typed.removed.length > 0 && <p>{removedLine(typed.removed)}</p>}
					</>
				) : null}
			</div>
			<MutationError error={error} className="mt-1" />
		</SettingGroup>
	);
}

/** One server agents share: what it is, who gets it, its state and the button that moves it on. */
function SharedTool({
	server,
	source,
	can,
	agents,
	labelOf,
	onHost,
	onShare,
}: {
	server: SharedMcpServerView;
	source: SharedSource | undefined;
	can: ToolServerCan | undefined;
	agents: readonly AgentChoice[];
	labelOf: (id: string) => string;
	onHost: boolean;
	onShare: (request: ShareRequest) => void;
}) {
	const { live } = server;
	const access = useToolAccess(server);
	const word = live && stateWord(live);
	const problem = live && problemLine(live);
	return (
		<Row
			testId={`tool-${server.name}`}
			className={cn(
				MARKED,
				"-mx-2 rounded-control px-2 after:inset-x-2 hover:bg-row-hover",
			)}
			lead={<ToolMark transport={server.transport} />}
			label={
				<Link
					to="/settings"
					search={{ tab: "tools", server: server.name }}
					className="block wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-control focus-visible:after:outline-2 focus-visible:after:outline-focus"
				>
					{server.name}
				</Link>
			}
			meta={
				<>
					<span className="block">
						{`${serverLine(server)} · ${agentsLine(server.recipients, agents, labelOf)}`}
					</span>
					{problem && <span className="block">{problem}</span>}
				</>
			}
			wholeMeta
			stackOnPhone
			trailing={
				<>
					<ToolState
						server={server}
						source={source}
						labelOf={labelOf}
						onHost={onHost}
						onShare={onShare}
					/>
					{word && <StatePill word={word} testId="tool-live" />}
					{live?.moreAccess && (
						<StatePill
							word={{ text: "Needs more access", tone: "warn" }}
							testId="tool-needs-access"
						/>
					)}
					{live && live.state !== "not-checked" && (
						<AccessAction
							server={server}
							live={live}
							can={can}
							access={access}
						/>
					)}
					<ChevronRight
						aria-hidden
						className="size-4 text-text-3 max-sm:hidden"
					/>
				</>
			}
			below={
				live && (
					<AccessBelow server={server} live={live} can={can} access={access} />
				)
			}
		/>
	);
}

/** The page as read; the page and the gallery draw it. */
export function ToolsView({
	set,
	sources,
	agents,
	labelOf,
	onHost,
	adding,
	onAdding,
	onAdd,
	onShare,
}: {
	set: SharedSet;
	sources: readonly ToolSource[];
	agents: readonly AgentChoice[];
	labelOf: (id: string) => string;
	/** Adding and sharing start programs or read an agent's files: the PrismaLens computer only. */
	onHost: boolean;
	adding: boolean;
	onAdding: (adding: boolean) => void;
	onAdd: (input: ApproveSharedServerInput) => Promise<unknown>;
	onShare: (request: ShareRequest) => void;
}) {
	const shared = settingOf("agent.sharedServers");
	const own = settingOf("tools.own");
	const origin = new Map(
		set.servers.map((s) => [s.name, copySource(sources, s)] as const),
	);
	const copied = new Set(origin.values());
	const only = sources.filter((s) => !copied.has(s));
	const none = set.servers.length === 0;
	const opener = useRef<HTMLButtonElement>(null);
	const was = useRef(adding);
	useEffect(() => {
		if (was.current && !adding) opener.current?.focus();
		was.current = adding;
	}, [adding]);
	const add = (
		<Button
			ref={opener}
			variant={none ? "primary" : "secondary"}
			onClick={() => onAdding(true)}
			data-testid="tools-add"
		>
			{!none && <Plus aria-hidden />}
			Add an MCP server
		</Button>
	);
	if (set.unreadable)
		return (
			<p role="status" className="text-body text-text-2">
				<span className="text-warn">This version can't read your tools.</span>{" "}
				They are still saved, and your agents don't get them until it can.
			</p>
		);
	return (
		<div data-testid="tools-page">
			{!onHost && (
				<p className="mb-4 text-meta text-text-3" data-testid="tools-host-only">
					{ADD_ON_HOST}
				</p>
			)}
			{adding && (
				<AddTool
					agents={agents}
					taken={set.servers.map((s) => s.name)}
					signIn={!!set.signIn}
					onAdd={onAdd}
					onClose={() => onAdding(false)}
				/>
			)}
			{onHost && !adding && !none && <PageActions>{add}</PageActions>}
			{none ? (
				!adding && (
					<Empty
						text="No shared tools yet"
						action={onHost ? add : undefined}
						testId="tools-none"
					/>
				)
			) : (
				<SettingGroup
					title={shared.label}
					count={set.servers.length}
					testId={shared.anchor}
				>
					<Pool>
						{set.servers.map((server) => (
							<SharedTool
								key={server.name}
								server={server}
								source={origin.get(server.name)}
								can={set.can}
								agents={agents}
								labelOf={labelOf}
								onHost={onHost}
								onShare={onShare}
							/>
						))}
					</Pool>
				</SettingGroup>
			)}
			{only.length > 0 && (
				<SettingGroup title={own.label} count={only.length} testId="tools-own">
					<Pool>
						{only.map((s) => (
							<Row
								key={`${s.agent}\n${s.path}\n${s.key}`}
								testId={`tool-own-${s.agent}-${s.key}`}
								className={MARKED}
								lead={<ToolMark transport={s.transport} />}
								label={s.key}
								meta={
									s.transport === "sse"
										? `${labelOf(s.agent)} · Older kind (SSE), can't be shared`
										: labelOf(s.agent)
								}
								trailing={
									onHost &&
									s.transport !== "sse" && (
										<Button
											variant="secondary"
											size="sm"
											aria-label={`Share ${s.key} from ${labelOf(s.agent)}`}
											onClick={() =>
												onShare({
													source: { agent: s.agent, path: s.path, key: s.key },
												})
											}
											data-testid="tool-share"
										>
											Share
										</Button>
									)
								}
							/>
						))}
					</Pool>
				</SettingGroup>
			)}
		</div>
	);
}

export function ToolsSettings({
	server: open,
	signIn,
}: {
	server?: string;
	/** How a sign-in in another tab came back; without a server, its link was not known. */
	signIn?: "done" | "failed";
}) {
	const navigate = useNavigate();
	// Both before the page: a server added while the agents were still loading would reach none of them.
	const tools = all({
		set: useRead("tools", useSharedSet()),
		agents: useRead("agents", useHarnesses()),
	});
	const own = useRead("own servers", useSharedSources());
	const sources = own.status === "ready" ? own.data : [];
	const { managesPairing } = useOperator();
	// The API takes a new server only from the host's own browser, which opens the app on localhost.
	const onHost = managesPairing && LOOPBACK.test(window.location.hostname);
	const owner = useHarnessSettings().data?.canEditRuntime !== false;
	const approve = useApproveSharedServer();
	const [adding, setAdding] = useState(false);
	const [sharing, setSharing] = useState<ShareRequest | null>(null);
	return (
		<Read
			read={tools}
			failed="Could not read your tools"
			empty={null}
			loading={<Loading rows={3} />}
		>
			{({ set, agents: { harnesses } }) => {
				const labelOf = (id: string) =>
					harnesses.find((h) => h.id === id)?.label ?? id;
				const agents = installedAgents(harnesses);
				const shown = set.servers.find((s) => s.name === open);
				return (
					<>
						{open ? (
							<ToolDetail
								name={open}
								server={shown}
								source={shown && copySource(sources, shown)}
								agents={agents}
								labelOf={labelOf}
								onHost={onHost}
								owner={owner}
								can={set.can}
								onShare={setSharing}
							/>
						) : (
							<>
								{signIn === "failed" && (
									<p
										role="status"
										className="mb-4 text-body text-text-2"
										data-testid="tools-sign-in-lost"
									>
										That sign-in link no longer works. Start again here.
									</p>
								)}
								<ToolsView
									set={set}
									sources={sources}
									agents={agents}
									labelOf={labelOf}
									onHost={onHost}
									adding={adding}
									onAdding={setAdding}
									onAdd={async (input) => {
										await approve.mutateAsync(input);
										// Its page is where a key or a sign-in goes.
										if (set.signIn && input.def.type === "http")
											void navigate({
												to: "/settings",
												search: { tab: "tools", server: input.name },
											});
									}}
									onShare={setSharing}
								/>
								{own.status === "loading" && <Loading rows={2} />}
								{own.status !== "disabled" && own.failed.length > 0 && (
									<div className="mt-8">
										<Problem
											text="Could not read your agents' own servers"
											onRetry={own.retry}
										/>
									</div>
								)}
							</>
						)}
						<ShareServerDialog
							request={sharing}
							onClose={() => setSharing(null)}
						/>
					</>
				);
			}}
		</Read>
	);
}
