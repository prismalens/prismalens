// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Settings → Connected apps: apps outside PrismaLens that read and start the person's threads. */
import type { ToolClient, ToolClientRequest } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Plus } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Read } from "@/components/kit/Read";
import { settingOf } from "@/components/kit/registry";
import { Time } from "@/components/kit/Time";
import { PageActions } from "@/components/settings/PageTop";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Empty, Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import { useOperator } from "@/hooks/use-operator";
import { useToolClients } from "@/lib/api/hooks/use-tool-clients-orpc";
import { useRead } from "@/lib/api/read";
import { cn } from "@/lib/utils";
import { Answer } from "./Answer";
import { AppDetail } from "./AppDetail";
import { AppMark, AppUse } from "./AppParts";
import { limitsLine, offLine, type ProjectNames } from "./app-text";
import { Connect, PortHeld } from "./Connect";
import { type ProjectList, useProjectList, useProjectNames } from "./Limits";

export const OWNER_ONLY = "Only the owner manages connected apps.";
const ROW = "[&>div>span:first-child]:w-8 [&>div]:gap-3 min-h-14";

function AppRow({
	app,
	meta,
	trailing,
	below,
}: {
	app: ToolClient;
	meta: ReactNode;
	trailing?: ReactNode;
	below?: ReactNode;
}) {
	return (
		<Row
			testId={`app-${app.id}`}
			className={cn(
				ROW,
				!below &&
					"-mx-2 rounded-control px-2 after:inset-x-2 hover:bg-row-hover",
			)}
			lead={<AppMark kind={app.kind} />}
			label={
				<Link
					to="/settings"
					search={{ tab: "apps", app: app.id }}
					className={cn(
						"block truncate outline-none",
						below
							? "rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
							: "after:absolute after:inset-0 after:rounded-control focus-visible:after:outline-2 focus-visible:after:outline-focus",
					)}
				>
					{app.name}
				</Link>
			}
			meta={meta}
			stackOnPhone
			trailing={trailing}
			below={below}
		/>
	);
}

export function ConnectedAppsView({
	requests,
	clients,
	names,
	now,
	connecting,
	again,
	onConnecting,
	onAgain,
	renderAnswer,
	connect,
	renderAgain,
}: {
	requests: readonly ToolClientRequest[];
	clients: readonly ToolClient[];
	names: ProjectNames;
	now: number | null;
	connecting: boolean;
	/** The app that is off whose sign-in line is open. */
	again: string | null;
	onConnecting: (open: boolean) => void;
	onAgain: (id: string | null) => void;
	renderAnswer: (request: ToolClientRequest) => ReactNode;
	connect: ReactNode;
	renderAgain: (app: ToolClient) => ReactNode;
}) {
	const live = clients.filter((c) => c.state === "connected");
	const off = clients.filter((c) => c.state === "off");
	const none = !clients.length && !requests.length;
	const opener = useRef<HTMLButtonElement>(null);
	const was = useRef(connecting);
	useEffect(() => {
		if (was.current && !connecting) opener.current?.focus();
		was.current = connecting;
	}, [connecting]);
	const open = (
		<Button
			ref={opener}
			variant={none ? "primary" : "secondary"}
			onClick={() => onConnecting(true)}
			data-testid="app-connect-open"
		>
			{!none && <Plus aria-hidden />}
			Connect an app
		</Button>
	);
	return (
		<div data-testid="apps-page">
			{!none && !connecting && <PageActions>{open}</PageActions>}
			{requests.length > 0 && (
				<SettingGroup
					title="Wants to connect"
					count={requests.length}
					testId="apps-requests"
				>
					<Pool>
						{requests.map((r) => (
							<Row
								key={r.id}
								testId={`app-request-${r.id}`}
								className={ROW}
								lead={<AppMark kind={r.kind} />}
								label={<span className="wrap-anywhere">{r.name}</span>}
								meta={
									<>
										<Time at={r.askedAt} now={now} prefix="Asked" past ago />
										{` · Through ${r.through}`}
									</>
								}
								below={renderAnswer(r)}
							/>
						))}
					</Pool>
				</SettingGroup>
			)}
			{connecting && (
				<SettingGroup
					title="Connect an app"
					testId="apps-connecting"
					actions={
						<Button
							variant="text"
							size="sm"
							onClick={() => onConnecting(false)}
						>
							Cancel
						</Button>
					}
				>
					{connect}
				</SettingGroup>
			)}
			{none && !connecting && (
				<Empty text="No apps connected yet" action={open} testId="apps-none" />
			)}
			{live.length > 0 && (
				<SettingGroup
					title="Connected"
					count={live.length}
					testId={settingOf("apps.connected").anchor}
				>
					<Pool>
						{live.map((app) => (
							<AppRow
								key={app.id}
								app={app}
								meta={limitsLine(app.limits, names)}
								trailing={
									<>
										<span className="text-meta text-text-3">
											<AppUse app={app} now={now} />
										</span>
										<ChevronRight
											aria-hidden
											className="size-4 text-text-3 max-sm:hidden"
										/>
									</>
								}
							/>
						))}
					</Pool>
				</SettingGroup>
			)}
			{off.length > 0 && (
				<SettingGroup title="Disconnected" count={off.length} testId="apps-off">
					<Pool>
						{off.map((app) => (
							<AppRow
								key={app.id}
								app={app}
								meta={offLine(app)}
								trailing={
									<Button
										variant={again === app.id ? "text" : "secondary"}
										size="sm"
										className="relative z-10"
										aria-expanded={again === app.id}
										aria-label={
											again === app.id
												? `Cancel ${app.name}`
												: `Connect again: ${app.name}`
										}
										onClick={() => onAgain(again === app.id ? null : app.id)}
										data-testid="app-connect-again"
									>
										{again === app.id ? "Cancel" : "Connect again"}
									</Button>
								}
								below={again === app.id ? renderAgain(app) : undefined}
							/>
						))}
					</Pool>
				</SettingGroup>
			)}
		</div>
	);
}

/** Closes the open setup text once a request came in: what it waited for is here. */
function useCloseOnRequest(
	requests: readonly ToolClientRequest[] | undefined,
	close: () => void,
) {
	const seen = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!requests) return;
		const before = seen.current;
		seen.current = new Set(requests.map((r) => r.id));
		if (before && requests.some((r) => !before.has(r.id))) close();
	}, [requests, close]);
}

function AppsList({ list }: { list: ProjectList }) {
	const read = useRead("connected apps", useToolClients());
	const names = useProjectNames(list);
	const now = useNow();
	const [connecting, setConnecting] = useState(false);
	const [again, setAgain] = useState<string | null>(null);
	const close = useRef(() => {
		setConnecting(false);
		setAgain(null);
	}).current;
	useCloseOnRequest(
		read.status === "ready" ? read.data.requests : undefined,
		close,
	);
	return (
		<Read
			read={read}
			failed="Could not read your connected apps"
			empty={null}
			loading={<Loading rows={3} />}
		>
			{(data) =>
				data.enabled ? (
					<>
						<PortHeld addresses={data.addresses} />
						<ConnectedAppsView
							requests={data.requests}
							clients={data.clients}
							names={names}
							now={now}
							connecting={connecting}
							again={again}
							onConnecting={(open) => {
								setConnecting(open);
								setAgain(null);
							}}
							onAgain={(id) => {
								setAgain(id);
								setConnecting(false);
							}}
							renderAnswer={(r) => (
								<Answer key={r.id} request={r} list={list} />
							)}
							connect={<Connect addresses={data.addresses} />}
							renderAgain={(app) => (
								<Connect addresses={data.addresses} again={app} />
							)}
						/>
					</>
				) : (
					<Empty text="Connected apps are off" testId="apps-disabled" />
				)
			}
		</Read>
	);
}

export function ConnectedApps({ app }: { app?: string }) {
	const { managesPairing, isPending } = useOperator();
	const list = useProjectList();
	if (isPending) return <Loading rows={3} />;
	if (!managesPairing)
		return (
			<p className="text-body text-text-2" data-testid="apps-owner-only">
				{OWNER_ONLY}
			</p>
		);
	return app ? (
		<AppDetail key={app} id={app} list={list} />
	) : (
		<AppsList list={list} />
	);
}
