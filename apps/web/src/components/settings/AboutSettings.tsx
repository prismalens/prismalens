// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { About, UpdateChannel } from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { ExternalLink, FolderOpen } from "lucide-react";
import { useEffect } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { Help } from "@/components/kit/Help";
import { settingOf } from "@/components/kit/registry";
import { Text } from "@/components/kit/Text";
import { CopyButton } from "@/components/shared/CopyButton";
import { Mono } from "@/components/shared/Mono";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Loading, Problem } from "@/components/shared/State";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useOperator } from "@/hooks/use-operator";
import { useAgentUpdates } from "@/lib/api/hooks/use-managed-agents";
import { formatDateTime } from "@/lib/format-time";
import { formatValue } from "@/lib/format-value";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import { openOnHost } from "@/lib/open-on-host";
import { ownError } from "@/lib/save-errors";
import {
	CheckNowButton,
	CopyDiagnosticsRow,
	UpdateAvailable,
	UpdatesRow,
	useDesktopUpdate,
} from "./about/UpdatesPanel";
import { DangerZoneSettings } from "./DangerZoneSettings";
import { useAbout } from "./use-about";

export const CHANNEL_LABEL: Record<About["channel"], string> = {
	npm: "npm",
	installer: "the installer",
	homebrew: "Homebrew",
	scoop: "Scoop",
	electron: "the desktop app",
};

/** Settings → About and the nav dot share one query (#717). */
export { useAbout };

/** Stable or nightly (#1024). Nightly is off where this copy's owner has none (#1239), and an env override can't be changed here. */
function ReleaseChannelRow({ about }: { about: About }) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const save = useMutation({
		...orpc.settings.update.prefs.mutationOptions({
			meta: { ownError: "The Release channel row's description" },
		}),
		onSuccess: (data) =>
			queryClient.setQueryData(orpc.settings.about.get.queryKey(), data),
	});
	const channel = about.updateChannel;
	if (!channel) return null;
	// Why Nightly is off is a live state of this copy: shown below the row in full, never a clamped hint.
	const blocked =
		!save.error && !channel.fromEnv && channel.nightlyBlockedBy
			? (channel.nightlyBlockedText ??
				`This copy, installed with ${CHANNEL_LABEL[about.channel]}, follows stable`)
			: null;
	const description = blocked
		? undefined
		: save.error
			? save.error.message
			: channel.fromEnv
				? "PRISMALENS_UPDATE_CHANNEL sets it; unset it to choose here"
				: channel.current === "nightly"
					? "A build of main each night its checks pass"
					: "Tested releases. Nightly gets a build of main each night its checks pass";
	return (
		<SettingRow
			label="Release channel"
			description={description}
			below={
				(blocked ?? channel.leavingNightly) && (
					<p className="text-meta text-text-2">
						{blocked ?? channel.leavingNightly}
					</p>
				)
			}
		>
			<Select
				value={channel.current}
				disabled={channel.fromEnv || save.isPending}
				onValueChange={(value) =>
					save.mutate({ channel: value as UpdateChannel })
				}
			>
				<SelectTrigger
					aria-label="Release channel"
					data-testid="about-release-channel"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="stable">Stable</SelectItem>
					<SelectItem
						value="nightly"
						disabled={channel.nightlyBlockedBy !== null}
					>
						Nightly
					</SelectItem>
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

const HELP_LINKS = (notes: string | null) => [
	{ label: "Docs", href: "https://docs.prismalens.io" },
	{ label: "Issues", href: "https://github.com/prismalens/prismalens/issues" },
	{
		label: "Release notes",
		href: notes ?? "https://github.com/prismalens/prismalens/releases",
	},
];

/** A command to run, in mono, with the one Copy button (look ruling §2). */
function updateCheckOff(about: About): boolean {
	return (
		!!about.update.disabledBy ||
		about.update.check === "disabled" ||
		about.checkForUpdates === false
	);
}

function updateCheckFailed(about: About): boolean {
	const { update } = about;
	return (
		!updateCheckOff(about) &&
		(update.check === "failed" || (!update.check && !update.latest))
	);
}

function updateLabel(about: About): string {
	const { update } = about;
	if (about.updateAction?.kind === "source") return "Development checkout";
	if (updateCheckOff(about)) return "The update check is off";
	if (updateCheckFailed(about)) return "Update check failed";
	if (update.check === "pending") return "Waiting for release downloads";
	if (update.available && update.latest)
		return `PrismaLens ${update.latest} is available`;
	if (about.updateChannel?.leavingNightly) return "Waiting for the next stable";
	return about.updateChannel
		? `Up to date on ${about.updateChannel.current}`
		: "You're on the newest release";
}

export function CommandLine({ command }: { command: string }) {
	return (
		<div className="flex min-w-0 items-center gap-2">
			<code className="flex min-w-0 flex-1 rounded-control bg-well-in-pool px-2.5 py-1 font-mono text-meta text-text-1">
				<Text overflow="truncate">{command}</Text>
			</code>
			<CopyButton value={command} />
		</div>
	);
}

/**
 * `pl reset` for the folder shown, quoted for the host's shell: a plain one resets the terminal's default.
 * Windows double quotes work in cmd and PowerShell, except that PowerShell expands `$` and backticks in them.
 */
export function resetCommand(about: About): string {
	const dir = about.workspaceDir;
	const quoted =
		about.runtime?.platform !== "win32"
			? `'${dir.replace(/'/g, "'\\''")}'`
			: /[$`]/.test(dir)
				? `'${dir.replace(/'/g, "''")}'`
				: `"${dir}"`;
	return `pl reset --home ${quoted}`;
}

function StorageRow() {
	const { orpc } = useHost();
	const client = useQueryClient();
	const options = orpc.runWorkspaces.orphans.queryOptions();
	const orphans = useQuery({
		...options,
		refetchOnMount: "always",
		refetchOnWindowFocus: false,
	});
	const clean = useMutation({
		meta: { notASave: true, ownError: "The Storage row's status line" },
		mutationFn: () => orpc.runWorkspaces.clean.call(),
		onSuccess: async () => {
			const preview = { queryKey: options.queryKey };
			await client.cancelQueries(preview);
			await client.invalidateQueries(preview);
		},
	});
	const status = clean.isPending
		? "Clearing caches"
		: clean.isError
			? `Could not clear caches: ${getErrorMessage(clean.error)}`
			: clean.data
				? clean.data.bytes === 0
					? "Nothing to clear."
					: `Freed ${formatValue(clean.data.bytes, "bytes")}`
				: null;
	return (
		<>
			<SettingRow
				testId="setting-storage"
				label={
					<>
						Storage
						<p className="mt-0.5 text-meta font-normal text-text-2">
							Clears caches, old backups and unused worktrees, never threads or
							changes.
						</p>
					</>
				}
				description={
					<span>
						{orphans.isPending
							? "Checking storage"
							: orphans.isError
								? "Could not check storage"
								: `Can be freed: ${formatValue(orphans.data.bytes, "bytes")}`}
					</span>
				}
				below={
					status && (
						<p role="status" className="text-meta text-text-2">
							{status}
						</p>
					)
				}
			>
				<ActionButton
					action="setting.clearCaches"
					ctx={{
						link: "#setting-storage",
						clearCaches: () => clean.mutateAsync(),
						facts: {},
					}}
					variant="text"
					data-testid="about-clear-caches"
				>
					Clear caches
				</ActionButton>
			</SettingRow>
			{orphans.data?.skipped.map(({ path, command }) => (
				<SettingRow
					key={path}
					label="Kept local changes"
					description={<Mono>{path}</Mono>}
					below={
						<div className="grid min-w-0 gap-1">
							<p className="text-meta text-text-2">
								Discard this worktree and its changes:
							</p>
							<CommandLine command={command} />
						</div>
					}
				/>
			))}
		</>
	);
}

/** Where everything is kept, Open folder on the host, and the command that starts over. */
function WorkspaceRow({ about }: { about: About }) {
	const { orpc } = useHost();
	const { managesPairing: owner } = useOperator();
	const open = () =>
		void openOnHost(
			ownError(
				"openOnHost says what failed",
				orpc.settings.about.openFolder.call(),
			),
			{ key: "open:workspace", what: "The folder did not open" },
		);
	return (
		<>
			<SettingRow
				label="Workspace"
				description={<Mono>{about.workspaceDir}</Mono>}
				testId="about-workspace"
			>
				{owner && (
					<Button
						type="button"
						variant="text"
						onClick={open}
						data-testid="about-open-folder"
					>
						<FolderOpen />
						Open folder
					</Button>
				)}
				<CopyButton value={about.workspaceDir} variant="text" />
			</SettingRow>
			{owner && <StorageRow />}
			<SettingRow
				label="Finished run workspaces"
				description={
					<>
						Removed when PrismaLens starts, as{" "}
						<Link
							to="/settings"
							search={{ tab: "runs" }}
							className="text-accent hover:underline"
						>
							Runs
						</Link>{" "}
						says
					</>
				}
				testId="about-workspace-sweep"
			/>
			{about.channel !== "electron" && (
				<SettingRow
					label="Start over"
					below={<CommandLine command={resetCommand(about)} />}
					testId="about-reset"
				/>
			)}
		</>
	);
}

/** Agent updates live on each agent's page; About only says how many wait there. */
function AgentUpdatesLine() {
	const updates = useAgentUpdates();
	if (updates.isError)
		return (
			<SettingRow
				label="Couldn't check for agent updates"
				testId="about-agent-updates"
			>
				<Button variant="text" size="sm" onClick={() => void updates.refetch()}>
					Retry
				</Button>
			</SettingRow>
		);
	const count = updates.data?.rows.filter((row) => row.update).length ?? 0;
	if (!count) return null;
	return (
		<SettingRow
			label={`${count} agent ${count === 1 ? "update" : "updates"} available`}
			testId="about-agent-updates"
		>
			<Link
				to="/settings"
				search={{ tab: "agent" }}
				className="inline-flex min-h-6 items-center text-body text-accent hover:underline"
			>
				Open Agents
			</Link>
		</SettingRow>
	);
}

export function AboutSettings() {
	const { data: about, isError, refetch } = useAbout();
	const desktopUpdate = useDesktopUpdate(
		about && !updateCheckOff(about) ? about : undefined,
	);
	const { hash } = useLocation();
	// The old Danger zone tab lands here (#848); the section mounts after About loads.
	useEffect(() => {
		if (about && hash === "danger-zone")
			document
				.getElementById("danger-zone")
				?.scrollIntoView({ block: "start" });
	}, [about, hash]);

	if (isError) {
		return (
			<Problem
				text="This install's details did not load."
				onRetry={() => refetch()}
			/>
		);
	}
	if (!about) return <Loading rows={4} />;

	const { update } = about;
	return (
		<>
			<SettingGroup title="This install" testId="about-install">
				<Pool>
					<SettingRow
						label="Version"
						description={
							<span className="inline-flex items-center gap-2">
								<Mono>
									{about.version}
									{about.build ? `, build ${about.build}` : ""}
								</Mono>
								{about.updateChannel?.nightlyBuild && (
									<Badge variant="secondary" data-testid="about-nightly-build">
										Nightly
									</Badge>
								)}
							</span>
						}
					/>
					{about.updateChannel && (
						<SettingRow
							label="Channel"
							description={
								<span>
									{about.updateChannel.current === "nightly"
										? "Nightly"
										: "Stable"}
								</span>
							}
							testId="about-channel"
						/>
					)}
					<SettingRow
						label="Installed with"
						description={
							<span>{about.ownerLabel ?? CHANNEL_LABEL[about.channel]}</span>
						}
					/>
					<WorkspaceRow about={about} />
					{about.logsDir && (
						<SettingRow
							label="Logs"
							description={
								<>
									<Mono>{about.logsDir}</Mono> ·{" "}
									<Mono>PRISMALENS_LOG_LEVEL=debug</Mono> for full startup
									detail
								</>
							}
							testId="about-logs"
						>
							<CopyButton value={about.logsDir} variant="text" />
						</SettingRow>
					)}
					{about.runtime && (
						<SettingRow
							label="Runtime"
							description={
								<span>{`Node ${about.runtime.node}, ${about.runtime.os} ${about.runtime.arch}`}</span>
							}
							testId="about-runtime"
						/>
					)}
					<SettingRow
						label={
							<span className="inline-flex min-w-0 items-center gap-1">
								Last database backup
								<Help
									about="Last database backup"
									text="Made before each migration. To go back a version, restore it in place of data/prismalens.db."
								/>
							</span>
						}
						testId="about-backup"
						description={
							about.latestBackup ? (
								<Mono>{about.latestBackup}</Mono>
							) : (
								<span>None yet</span>
							)
						}
					>
						{about.latestBackup && (
							<CopyButton value={about.latestBackup} variant="text" />
						)}
					</SettingRow>
				</Pool>
			</SettingGroup>
			<SettingGroup
				title={settingOf("about.updates").label}
				testId={settingOf("about.updates").anchor}
			>
				<Pool>
					{desktopUpdate ?? (
						<SettingRow
							label={updateLabel(about)}
							description={
								update.disabledBy ? (
									<>
										<Mono>{update.disabledBy}</Mono> is set; unset it to hear
										about new releases
									</>
								) : about.updateAction?.kind === "source" ? (
									about.updateAction.label
								) : updateCheckOff(about) ? (
									"Turn on update checks to hear about new releases."
								) : update.available ? (
									`You have ${about.version}`
								) : update.checkedAt ? (
									`Checked ${formatDateTime(update.checkedAt)}, sending nothing about this install`
								) : (
									"PrismaLens asks GitHub once a day; the request carries nothing about this install"
								)
							}
							below={
								updateCheckFailed(about) ? (
									<p className="text-meta text-text-2">
										Check your connection and try again.
									</p>
								) : update.check === "pending" ? (
									<p className="text-meta text-text-2">
										Check again when the downloads are ready.
									</p>
								) : update.available &&
									about.channel === "electron" &&
									about.updateAction?.kind === "download" ? (
									<p className="text-body text-text-2 wrap-anywhere">
										{about.updateInstruction ?? about.updateAction.label}
									</p>
								) : update.available &&
									about.channel === "electron" &&
									about.updateAction?.kind === "command" ? (
									<CommandLine command={about.updateAction.command} />
								) : (
									update.available &&
									about.channel !== "electron" && (
										<UpdateAvailable about={about} />
									)
								)
							}
						>
							{update.available && about.updateAction?.kind === "download" && (
								<a
									className="inline-flex items-center gap-1 text-body text-accent hover:underline"
									href={about.updateAction.url}
									target="_blank"
									rel="noreferrer"
								>
									Open download page <ExternalLink className="size-3" />
								</a>
							)}
							{update.available &&
								update.releaseNotesUrl &&
								about.updateAction?.kind !== "download" && (
									<a
										className="inline-flex items-center gap-1 text-body text-accent hover:underline"
										href={update.releaseNotesUrl}
										target="_blank"
										rel="noreferrer"
									>
										Release notes <ExternalLink className="size-3" />
									</a>
								)}
						</SettingRow>
					)}
					<UpdatesRow about={about} />
					<AgentUpdatesLine />
					<ReleaseChannelRow about={about} />
					{update.feed && (
						<SettingRow
							label="Update feed"
							description="PRISMALENS_UPDATE_FEED"
							testId="about-update-feed"
						>
							<span className="break-all font-mono text-body">
								{update.feed}
							</span>
						</SettingRow>
					)}
				</Pool>
				{!desktopUpdate && !update.available && !updateCheckOff(about) && (
					<CheckNowButton />
				)}
			</SettingGroup>
			<SettingGroup title="Help" testId="about-help">
				<Pool>
					<CopyDiagnosticsRow />
					<SettingRow label="Links" testId="about-links">
						<span className="flex flex-wrap gap-3 text-body">
							{HELP_LINKS(update.releaseNotesUrl).map((l) => (
								<a
									key={l.label}
									className="inline-flex items-center gap-1 text-accent hover:underline"
									href={l.href}
									target="_blank"
									rel="noreferrer"
								>
									{l.label} <ExternalLink className="size-3" />
								</a>
							))}
						</span>
					</SettingRow>
				</Pool>
			</SettingGroup>
			<div id="danger-zone" className="mt-8 scroll-mt-4">
				<DangerZoneSettings />
			</div>
		</>
	);
}
