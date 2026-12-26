// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One shared MCP server's page: what it is, which agents get it, and Remove. */
import type {
	SharedMcpDef,
	SharedMcpServerView,
	SharedSource,
	ToolServerCan,
} from "@prismalens/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { Read } from "@/components/kit/Read";
import { Confirm } from "@/components/shared/Confirm";
import { Mono } from "@/components/shared/Mono";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
	useRemoveSharedServer,
	useSetToolServerAgents,
	useToolServerDefinition,
} from "@/lib/api/hooks/use-agent-setup-orpc";
import { useRead } from "@/lib/api/read";
import type { ShareRequest } from "./ShareServerDialog";
import { ToolAccess } from "./ToolAccess";
import { ToolMark, ToolState } from "./ToolsSettings";
import { type AgentChoice, definitionLines, serverLine } from "./tool-text";

/** What runs, as typed. */
export function ToolDefinition({ def }: { def: SharedMcpDef }) {
	return (
		<Mono
			className="block rounded-control bg-surface-3 px-3 py-2 text-meta wrap-anywhere whitespace-pre-wrap text-text-1"
			data-testid="tool-definition"
		>
			{definitionLines(def).join("\n")}
		</Mono>
	);
}

function ReadDefinition({ name }: { name: string }) {
	const read = useRead("definition", useToolServerDefinition(name));
	return (
		<Read
			read={read}
			failed="Could not read it"
			empty={null}
			loading={<Loading rows={1} />}
		>
			{(def) => <ToolDefinition def={def} />}
		</Read>
	);
}

export function ToolDetailView({
	server,
	source,
	agents,
	labelOf,
	onHost,
	owner,
	can,
	saveError,
	definition,
	onAgents,
	onShare,
	onRemove,
}: {
	server: SharedMcpServerView;
	source: SharedSource | undefined;
	agents: readonly AgentChoice[];
	labelOf: (id: string) => string;
	onHost: boolean;
	/** Changes its agents or removes it; another device's owner may too. */
	owner: boolean;
	/** What this device may do about signing in; absent while that is off. */
	can?: ToolServerCan;
	saveError: Error | null;
	/** What runs, drawn once asked for: an argument can hold a key. */
	definition: ReactNode;
	onAgents: (ids: string[]) => void;
	onShare: (request: ShareRequest) => void;
	onRemove: () => void;
}) {
	const [shown, setShown] = useState(false);
	const what = server.transport === "stdio" ? "command" : "address";
	return (
		<>
			<div className="mb-6 flex min-w-0 flex-wrap items-center gap-3">
				<ToolMark transport={server.transport} />
				<div className="min-w-0 flex-1 max-sm:basis-[calc(100%-2.75rem)]">
					<h2
						className="wrap-anywhere text-title font-semibold text-text-1"
						data-testid="tool-detail-title"
					>
						{server.name}
					</h2>
					<p className="text-meta wrap-anywhere text-text-3">
						<Mono>{serverLine(server)}</Mono>
						{server.fromAgent && ` · Copied from ${labelOf(server.fromAgent)}`}
					</p>
				</div>
				<span className="flex flex-wrap items-center gap-2 max-sm:pl-11">
					<ToolState
						server={server}
						source={source}
						labelOf={labelOf}
						onHost={onHost}
						onShare={onShare}
					/>
					{onHost && (
						<Button
							variant="secondary"
							size="sm"
							aria-expanded={shown}
							onClick={() => setShown(!shown)}
							data-testid="tool-show"
						>
							{shown ? `Hide ${what}` : `Show ${what}`}
						</Button>
					)}
					<Button
						variant="secondary"
						size="sm"
						disabled={!owner}
						onClick={onRemove}
						data-testid="tool-remove"
					>
						Remove
					</Button>
				</span>
				{onHost && shown && <div className="basis-full">{definition}</div>}
			</div>
			{server.live && (
				<ToolAccess server={server} live={server.live} can={can} />
			)}
			<SettingGroup title="Agents that get it" testId="tool-agents">
				<Pool>
					{agents.map((a) => (
						<Row
							key={a.id}
							testId={`tool-agent-${a.id}`}
							lead={<AgentMark id={a.id} className="size-4" />}
							label={a.label}
							trailing={
								<Switch
									checked={server.recipients.includes(a.id)}
									disabled={!owner}
									aria-label={`${server.name} for ${a.label}`}
									onCheckedChange={(on) =>
										onAgents(
											on
												? [...server.recipients, a.id]
												: server.recipients.filter((id) => id !== a.id),
										)
									}
								/>
							}
						/>
					))}
				</Pool>
				<MutationError error={saveError} className="mt-2" />
			</SettingGroup>
		</>
	);
}

export function ToolDetail({
	name,
	server,
	source,
	agents,
	labelOf,
	onHost,
	owner,
	can,
	onShare,
}: {
	name: string;
	/** Undefined once it is removed, or for a link to one that never was. */
	server: SharedMcpServerView | undefined;
	source: SharedSource | undefined;
	agents: readonly AgentChoice[];
	labelOf: (id: string) => string;
	onHost: boolean;
	/** Changes its agents or removes it; another device's owner may too. */
	owner: boolean;
	can?: ToolServerCan;
	onShare: (request: ShareRequest) => void;
}) {
	const setAgents = useSetToolServerAgents();
	const remove = useRemoveSharedServer();
	const navigate = useNavigate();
	const [removing, setRemoving] = useState(false);
	return (
		<div data-testid="tool-detail">
			<Link
				to="/settings"
				search={{ tab: "tools" }}
				className="mb-4 inline-flex min-h-6 items-center gap-1.5 text-body text-text-2 hover:text-text-1"
				data-testid="tool-detail-back"
			>
				<ArrowLeft className="size-4" aria-hidden />
				All tools
			</Link>
			{server ? (
				<ToolDetailView
					server={{
						...server,
						// Until a change is saved the switches show it, so a second one builds on it.
						recipients:
							(setAgents.isPending && setAgents.variables?.agents) ||
							server.recipients,
					}}
					source={source}
					agents={agents}
					labelOf={labelOf}
					onHost={onHost}
					owner={owner}
					can={can}
					saveError={setAgents.error}
					definition={<ReadDefinition name={name} />}
					onAgents={(ids) => setAgents.mutate({ name, agents: ids })}
					onShare={onShare}
					onRemove={() => setRemoving(true)}
				/>
			) : (
				<p className="text-body text-text-2">You have no tool named {name}.</p>
			)}
			<Confirm
				open={removing}
				onOpenChange={setRemoving}
				title={`Remove ${name}?`}
				description={
					server?.valueNames.length || server?.live?.state === "signed-in"
						? "Your agents lose it, and its key or sign-in is deleted."
						: "Your agents lose it. You can add it again."
				}
				confirmLabel="Remove"
				onConfirm={async () => {
					await remove.mutateAsync({ name });
					void navigate({ to: "/settings", search: { tab: "tools" } });
				}}
			/>
		</div>
	);
}
