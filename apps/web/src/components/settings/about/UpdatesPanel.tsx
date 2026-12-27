// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type About,
	isWorkflowLive,
	type UpdateInstallStatus,
} from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { Confirm } from "@/components/shared/Confirm";
import { Ring } from "@/components/shared/Ring";
import { SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useOperator } from "@/hooks/use-operator";
import { useThreadFeed } from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { copyPending } from "@/lib/clipboard";
import { desktopBridge } from "@/lib/desktop";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import { Markdown, type MarkdownComponents } from "@/lib/markdown-render";
import { tellSaveError } from "@/lib/save-errors";
import { CommandLine } from "../AboutSettings";
import {
	blockedWords,
	canInstall,
	idleInstallBlocked,
	UPDATES_WORD,
	type UpdatesValue,
	updatesPrefs,
	updatesValue,
} from "./update-words";

/** Release notes' links open beside the app. */
const NOTES: MarkdownComponents = {
	a: ({ node: _node, ...props }) => (
		<a
			{...props}
			target="_blank"
			rel="noreferrer"
			className="text-accent hover:underline"
		/>
	),
};

const aboutKey = () => orpc.settings.about.get.queryKey();

export function useDesktopUpdate(about?: About) {
	const client = useQueryClient();
	const invoke =
		about?.channel === "electron" ? desktopBridge()?.update : undefined;
	const channel = about?.updateChannel?.current;
	const queryKey = ["desktop-update", channel];
	const action = useMutation({
		meta: { ownError: "The Updates row says it failed" },
		mutationFn: async (command: "check" | "restart") =>
			invoke?.(command) ?? null,
		onSuccess(next) {
			client.setQueryData(queryKey, next);
			void client.invalidateQueries({ queryKey: aboutKey() });
		},
	});
	const status = useQuery({
		queryKey,
		enabled: !!invoke,
		queryFn: () => invoke?.("status") ?? null,
		retry: false,
		refetchInterval: ({ state }) => {
			if (!state.data) return false;
			return state.data.phase === "downloading" ||
				state.data.phase === "checking" ||
				action.isPending
				? 1500
				: 10_000;
		},
	});
	const state = status.data;
	if (!invoke || !state || !about || state.channel !== channel) return null;
	const { update } = about;
	const downloading = state.phase === "downloading";
	const checking =
		!downloading &&
		(state.phase === "checking" ||
			(action.isPending && action.variables === "check"));
	const ready = state.phase === "ready";
	const useCached = state.phase === "idle" && !state.version;
	const failed =
		status.isError ||
		action.isError ||
		state.phase === "failed" ||
		(useCached && update.check === "failed");
	const version =
		state.version ?? (useCached && update.available ? update.latest : null);
	const matches = version && version === update.latest;
	const points = update.notes
		?.split(/^#{1,6} Highlights\s*$/im)
		.at(-1)
		?.split(/^(?:#|Plus \d+ |Full changelog)/m)[0];
	const highlights =
		matches &&
		points
			?.split("\n")
			.filter((line) => /^[-*+]\s+\S/.test(line))
			.slice(0, 5)
			.join("\n");
	function label() {
		if (checking) return "Checking for updates";
		if (failed) {
			if (ready) return "Couldn’t restart to update";
			if (status.isError) return "Couldn’t read update status";
			return state?.version ? "Download failed" : "Couldn’t check for updates";
		}
		if (downloading) return `Downloading PrismaLens ${version}`;
		if (ready) return `PrismaLens ${version} is ready`;
		if (version) return `PrismaLens ${version} is available`;
		if (about?.updateChannel?.leavingNightly)
			return "Waiting for the next stable";
		return state?.phase === "current"
			? `Up to date on ${channel}`
			: "Check for updates";
	}
	return (
		<SettingRow
			label={
				<span role="status" className="wrap-anywhere">
					{label()}
				</span>
			}
			testId="desktop-update"
			description={<span>You have {about.version}</span>}
			below={
				<>
					{failed && !checking && (
						<p role="status" className="text-body text-text-2 wrap-anywhere">
							{action.error
								? getErrorMessage(action.error)
								: (state.reason ?? "Check your connection and try again.")}
						</p>
					)}
					{ready && (
						<p className="text-body text-text-2">
							Restart to install, or quit when no threads are running.
						</p>
					)}
					{highlights && (
						<div
							data-testid="update-highlights"
							className="text-body text-text-2 wrap-anywhere [&_ul]:list-disc [&_ul]:pl-5"
						>
							<Markdown components={NOTES}>{highlights}</Markdown>
						</div>
					)}
					{matches && update.releaseNotesUrl && (
						<a
							className="inline-flex min-h-6 items-center gap-1 text-body text-accent hover:underline"
							href={update.releaseNotesUrl}
							target="_blank"
							rel="noreferrer"
						>
							Release notes <ExternalLink aria-hidden className="size-3" />
						</a>
					)}
				</>
			}
		>
			{checking || downloading ? (
				<Ring />
			) : (
				<ActionButton
					action="setting.updateDesktop"
					ctx={{
						link: "#desktop-update",
						facts: {},
						updateDesktop: () =>
							action.mutateAsync(ready ? "restart" : "check"),
					}}
					size="sm"
					variant="secondary"
					disabled={action.isPending}
				>
					{ready
						? "Restart to update"
						: failed
							? "Retry"
							: version
								? "Download update"
								: "Check now"}
				</ActionButton>
			)}
		</SettingRow>
	);
}

/** About → Updates: Notify me, Install when idle, or Never check. Host only. */
export function UpdatesRow({ about }: { about: About }) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const { managesPairing: host } = useOperator();
	const save = useMutation({
		...orpc.settings.update.prefs.mutationOptions(),
		onSuccess: (next) => {
			queryClient.setQueryData(aboutKey(), next);
			void queryClient.invalidateQueries({
				queryKey: orpc.agents.updates.key(),
			});
		},
	});
	const idleBlocked = idleInstallBlocked(about);
	const value = updatesValue(about);
	return (
		<SettingRow
			label={<span id="about-updates-label">Updates</span>}
			description={
				!host
					? "Only the computer running PrismaLens can change this."
					: about.update.disabledBy
						? `${about.update.disabledBy} turns the check off`
						: value === "idle" && !idleBlocked
							? "PrismaLens installs when no turn is running; each agent it installed, when no turn uses it."
							: about.channel === "electron"
								? "Notify me checks for releases without downloading them."
								: idleBlocked
									? `Install when idle: ${blockedWords(idleBlocked)}`
									: "Installs never interrupt a run"
			}
			testId="about-updates-row"
		>
			<Select
				value={value}
				onValueChange={(v) => save.mutate(updatesPrefs(v as UpdatesValue))}
				disabled={!host || save.isPending || !!about.update.disabledBy}
			>
				<SelectTrigger
					aria-labelledby="about-updates-label"
					className="w-44"
					data-testid="about-updates-select"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{(Object.keys(UPDATES_WORD) as UpdatesValue[]).map((k) => (
						<SelectItem
							key={k}
							value={k}
							disabled={k === "idle" && !!idleBlocked && value !== "idle"}
						>
							{UPDATES_WORD[k]}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

/** Live runs in the thread feed the sidebar already holds; undefined until it loads. */
function useLiveRunCount(enabled: boolean): number | undefined {
	const feed = useThreadFeed({}, enabled);
	if (!enabled || !feed.data) return undefined;
	return feed.data.pages
		.flatMap((p) => p.units)
		.flatMap((u) => u.threads)
		.filter((t) => isWorkflowLive(t.status)).length;
}

/** Any Install that is taken, of any version, ends the last one's refusal. */
const INSTALL = "update:install";

const WORKING = new Set<UpdateInstallStatus["phase"]>([
	"downloading",
	"verifying",
	"installing",
	"restarting",
]);

export const PHASE_WORD: Record<UpdateInstallStatus["phase"], string> = {
	idle: "",
	downloading: "Downloading",
	verifying: "Verifying",
	installing: "Installing",
	restarting: "Restarting",
	failed: "Install failed",
	done: "Restarting",
};

/**
 * An available update: Install and restart on an installer copy (idle only),
 * else the upgrade command; the notes below. It never interrupts work.
 */
export function UpdateAvailable({
	about,
	liveRuns: given,
}: {
	about: About;
	/** Live runs, for the busy words; read from the sidebar's own feed when absent. */
	liveRuns?: number;
}) {
	const { orpc } = useHost();
	const counted = useLiveRunCount(about.update.install?.blockedBy === "busy");
	const liveRuns = given ?? counted;
	const queryClient = useQueryClient();
	const [started, setStarted] = useState(false);
	const [choosing, setChoosing] = useState(false);
	const latest = about.update.latest;
	const idleFor = about.update.install?.idleFor;
	const install = useMutation({
		...orpc.settings.update.install.mutationOptions({
			meta: { ownError: "The line under Install", saves: INSTALL },
		}),
		onSuccess: (next) => {
			if (next.phase !== "idle") setStarted(true);
		},
		// About may be an hour old: a turn that started since makes the server refuse, so ask again.
		onError: async (error) => {
			if ((error as { code?: string }).code !== "CONFLICT") return;
			await queryClient.refetchQueries({ queryKey: aboutKey() });
			const fresh = queryClient.getQueryData<About>(aboutKey());
			if ((fresh?.update.install?.liveTurns ?? 0) > 0) setChoosing(true);
			// The offer went, and this panel with it.
			if (!fresh?.update.available) void tellSaveError(error, INSTALL);
		},
	});
	// A held install starts on the server's tick, so watch it as closely as one started here,
	// and keep watching after About stops showing the hold, until it's taken back.
	const [watching, setWatching] = useState(false);
	const held = !!latest && idleFor === latest;
	useEffect(() => {
		if (held) setWatching(true);
	}, [held]);
	const cancelHeld = useMutation({
		...orpc.settings.update.cancelHeld.mutationOptions({
			meta: { ownError: "The line beside Cancel" },
		}),
		onSuccess: async () => {
			setWatching(false);
			await queryClient.invalidateQueries({ queryKey: aboutKey() });
		},
	});
	const tracking = started || watching || held;
	const status = useQuery({
		...orpc.settings.update.status.queryOptions(),
		enabled: tracking,
		// The server goes away while it restarts; keep asking until it answers on the new version.
		refetchInterval: tracking ? 1500 : false,
		retry: true,
	});
	useEffect(() => {
		if (tracking && status.data && latest && status.data.version === latest)
			if (status.data.phase === "idle" || status.data.phase === "done")
				window.location.reload();
	}, [tracking, status.data, latest]);
	const liveTurns = about.update.install?.liveTurns ?? 0;
	// Turn hints don't refresh About, so the open choice asks for the count itself.
	useEffect(() => {
		if (!choosing) return;
		const timer = setInterval(
			() => void queryClient.refetchQueries({ queryKey: aboutKey() }),
			2000,
		);
		return () => clearInterval(timer);
	}, [choosing, queryClient]);
	// The server can drop a hold on its own (another offer), and the status doesn't say so.
	useEffect(() => {
		if (!held) return;
		const timer = setInterval(
			() => void queryClient.refetchQueries({ queryKey: aboutKey() }),
			5000,
		);
		return () => clearInterval(timer);
	}, [held, queryClient]);
	const installAs = async (whenBusy: "idle" | "stop") => {
		if (!latest) return;
		const next = await install.mutateAsync({ version: latest, whenBusy });
		if (next.phase === "idle")
			await queryClient.invalidateQueries({ queryKey: aboutKey() });
	};
	const phase = tracking
		? (status.data?.phase ?? (started ? "restarting" : "idle"))
		: "idle";
	const working = WORKING.has(phase) || phase === "done";
	const blocker = about.update.install?.blockedBy;
	const installer = about.update.install && blocker !== "not_installer";
	const channel = about.updateChannel;

	return (
		<div className="grid gap-3" data-testid="about-update-available">
			{installer ? (
				<div className="flex flex-wrap items-center gap-3">
					<Button
						disabled={!canInstall(about) || !latest}
						// Focusable while it works, so focus can come back here from the choice.
						aria-disabled={working || install.isPending || undefined}
						onClick={() => {
							if (working || install.isPending) return;
							if (liveTurns > 0) setChoosing(true);
							else if (latest) install.mutate({ version: latest });
						}}
						data-testid="about-install"
					>
						{working && <Ring className="size-4" />}
						{working ? PHASE_WORD[phase] : "Install and restart"}
					</Button>
					{!working && blocker && (
						<span
							className="text-meta text-text-3"
							data-testid="about-install-blocked"
						>
							{blockedWords(blocker, liveRuns)}
						</span>
					)}
					{!working &&
						!blocker &&
						channel?.current === "nightly" &&
						channel.nightlyBlockedBy && (
							<span
								className="text-meta text-text-3"
								data-testid="about-install-blocked"
							>
								This copy follows stable
							</span>
						)}
					{!working && idleFor === latest && (
						<span
							className="text-meta text-text-3"
							data-testid="about-install-idle"
						>
							Installs when the running turns end
						</span>
					)}
					{!working && held && (
						<ActionButton
							action="setting.cancelHeldUpdate"
							ctx={{
								link: "#about-install",
								facts: {},
								cancelHeld: () => cancelHeld.mutateAsync({}).catch(() => {}),
							}}
							size="sm"
							variant="ghost"
							data-testid="about-install-idle-cancel"
						>
							Cancel
						</ActionButton>
					)}
					{cancelHeld.error && (
						<span
							className="text-meta text-text-3"
							role="status"
							data-testid="about-install-cancel-error"
						>
							{getErrorMessage(cancelHeld.error)}
						</span>
					)}
					{status.data?.draining && (
						<span
							className="text-meta text-text-3"
							data-testid="about-install-draining"
						>
							New work waits for the restart
						</span>
					)}
				</div>
			) : (
				<CommandLine command={about.upgradeCommand} />
			)}
			<Confirm
				open={choosing}
				onOpenChange={setChoosing}
				title="Stop the running turns and install?"
				description={`${liveTurns === 1 ? "1 turn is" : `${liveTurns} turns are`} running. Installing now stops them; each can continue once after the restart.`}
				confirmLabel="Stop them and install"
				onConfirm={() => installAs("stop")}
				second={{
					label: "Install when idle",
					onConfirm: () => installAs("idle"),
				}}
				testId="about-install-choice"
			/>
			{(install.error || status.data?.error) && (
				<p
					className="text-meta text-danger"
					role="alert"
					data-testid="about-install-error"
				>
					{install.error ? getErrorMessage(install.error) : status.data?.error}
				</p>
			)}
			{about.update.notes && (
				<div
					className="max-h-72 overflow-y-auto rounded-surface bg-surface-1 px-3 py-2 text-body text-text-2"
					data-testid="about-release-notes"
				>
					<Markdown components={NOTES}>{about.update.notes}</Markdown>
				</div>
			)}
			<CheckNowButton />
		</div>
	);
}

/** Check now: `POST /settings/update/check`, its answer replacing About's. */
export function CheckNowButton() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const check = useMutation({
		...orpc.settings.update.check.mutationOptions(),
		onSuccess: (next) => queryClient.setQueryData(aboutKey(), next),
	});
	return (
		<div className="mt-3">
			<Button
				variant="secondary"
				size="sm"
				disabled={check.isPending}
				onClick={() => check.mutate({})}
				data-testid="about-check-now"
			>
				{check.isPending ? "Checking" : "Check now"}
			</Button>
		</div>
	);
}

/** About → Help: copy the doctor's checks, on the host only. */
export function CopyDiagnosticsRow() {
	const { orpc } = useHost();
	const { managesPairing: host } = useOperator();
	const [copied, setCopied] = useState(false);
	const diag = useQuery({
		...orpc.settings.about.diagnostics.queryOptions(),
		enabled: false,
	});
	const copy = async () => {
		// The pending copy keeps the click's permission while the checks run.
		const text = diag.refetch().then(({ data }) => {
			if (!data) throw new Error("no diagnostics");
			const lines = data.checks
				.map(
					(c) =>
						`${c.status.padEnd(4)} ${c.label}: ${c.detail}${c.fix ? ` (${c.fix})` : ""}`,
				)
				.join("\n");
			return `PrismaLens diagnostics, ${data.ranAt}\n${lines}`;
		});
		if (
			await copyPending(text, undefined, {
				file: "diagnostics.txt",
				source: "diagnostics",
			})
		)
			setCopied(true);
	};
	return (
		<SettingRow
			label="Diagnostics"
			description={
				host ? "What pl doctor checks, redacted" : "Copy on the host machine"
			}
			testId="about-diagnostics-row"
		>
			<Button
				variant="secondary"
				size="sm"
				disabled={!host || diag.isFetching}
				onClick={() => void copy()}
				data-testid="about-copy-diagnostics"
			>
				{diag.isFetching ? "Copying" : copied ? "Copied" : "Copy diagnostics"}
			</Button>
		</SettingRow>
	);
}
