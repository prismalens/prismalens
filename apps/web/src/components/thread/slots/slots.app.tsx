// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/wire/config/harness";
import { useNavigate } from "@tanstack/react-router";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import {
	agentCurrentModel,
	useAgentChoice,
} from "@/components/agent/agent-choice";
import { Strip } from "@/components/kit/Strip";
import { autoResumeBody } from "@/components/thread/session/auto-resume";
import type {
	LimitDock as LimitDockPart,
	SwitchChoices,
} from "@/components/thread/session/LimitDock";
import {
	ConnectionDock,
	DiskDock,
	GoneDock,
	InterruptedDock,
	PausedJobsDock,
	RepoFailedDock,
} from "@/components/thread/session/StopDocks";
import { useToast } from "@/hooks/use-toast";
import { useScheduledItems } from "@/lib/api/hooks/use-scheduled-orpc";
import {
	useRetryNow,
	useSetAutoResume,
} from "@/lib/api/hooks/use-session-orpc";
import {
	useResumeThread,
	useThread,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import {
	useThreadRootActions,
	useThreadRoots,
} from "@/lib/api/hooks/use-threads-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { lazyPart } from "@/lib/lazy";
import { accountLink, stopMode, stopStrip } from "@/lib/provider-stop";
import { notResumedReason } from "@/lib/restart";
import { stopCause } from "@/lib/stop-causes";
import { useDraftText } from "@/lib/thread-drafts";
import { threadLogin } from "@/lib/thread-login";
import { DOCK_ORDER, type LaneSlots, type SlotContext } from "./types";

// Docks the thread shows over its box load when one is drawn (#1101 category 12); the
// connection dock stays, since a dropped link could not fetch it.
const LimitDock = lazyPart(
	() =>
		import("@/components/thread/session/LimitDock").then((m) => m.LimitDock),
	// The stop and its time show at once on a slow link; the actions follow (#1101 cat 17).
	({ limit }: ComponentProps<typeof LimitDockPart>) => {
		const { head, detail } = stopStrip(limit);
		const blocked = stopCause(stopMode(limit)).state === "blocked";
		return (
			<div className="contents" data-testid="limit-dock" data-state="loading">
				<Strip
					status={blocked ? "blocked" : "limited"}
					head={head}
					detail={detail}
				/>
			</div>
		);
	},
);

/** The box's text, read here so that typing redraws this dock and not the page. */
function LimitDockWithDraft(
	props: Omit<ComponentProps<typeof LimitDock>, "draft">,
) {
	return <LimitDock {...props} draft={useDraftText(props.snoozeKey ?? null)} />;
}

/** The note a switch to another model sends: the same session picks its turn up. */
const SWITCH_NOTE = "Continue where you left off.";
/** Another agent never started the work; the handoff before this note holds the messages it means. */
const TAKE_OVER_NOTE = "Take over from here and finish what I last asked for.";

/**
 * UI 3's page slots (#1024, #1101): the provider-stop dock (usage limit, rate limit,
 * busy provider, Blocked), Interrupted by restart, and the quiet connection dock.
 * Only UI 3 edits this file.
 */

const SKIP_UNDO_MS = 5_000;
export function useAppSlots(ctx: SlotContext): LaneSlots {
	const { threadId, live } = ctx;
	const inv = useThread(threadId ?? "").data;
	const { harnesses, instances } = useAgentChoice();
	const navigate = useNavigate();
	const autoResume = useSetAutoResume(threadId ?? "");
	const retry = useRetryNow(threadId ?? "");
	const resume = useResumeThread("inline");
	const scheduled = useScheduledItems(live ? null : (threadId ?? null));
	const [resumeError, setResumeError] = useState<string | null>(null);
	const { toast } = useToast();
	// One skip at a time: a second click inside the Undo window would outlive its Undo.
	const skipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const skipToast = useRef<{ dismiss: () => void } | null>(null);
	const [skipping, setSkipping] = useState(false);
	const cancelSkip = () => {
		if (skipTimer.current) clearTimeout(skipTimer.current);
		skipTimer.current = null;
		skipToast.current?.dismiss();
		skipToast.current = null;
		setSkipping(false);
	};
	const cutTurn = inv?.cut?.turnId;
	// A skip is offered for one thread's one cut: leaving either drops it and its error.
	const skipScope = useRef("");
	useEffect(() => {
		skipScope.current = `${threadId}:${cutTurn}`;
		return () => {
			if (skipTimer.current) clearTimeout(skipTimer.current);
			skipTimer.current = null;
			skipToast.current?.dismiss();
			skipToast.current = null;
			setSkipping(false);
			setResumeError(null);
		};
	}, [threadId, cutTurn]);
	const limit = !live && threadId ? inv?.session?.limit : undefined;
	const agent = harnesses.find((h) => h.id === inv?.harness);
	const choices: SwitchChoices = {
		// Another model continues here only where the page can send (the thread page).
		models: (ctx.send ? (agent?.models.entries ?? []) : [])
			.filter((m) => m.id !== inv?.model)
			.slice(0, 8)
			.map((m) => ({ id: m.id, label: m.name })),
		// Another agent takes the thread over by a handoff, so the message and level carry (#1166).
		agents: (ctx.send ? harnesses : [])
			.filter((h) => h.runnable && h.id !== inv?.harness)
			.map((h) => ({ id: h.id, label: h.label })),
	};
	const notSwitched = (to: string) => (e: unknown) =>
		toast({
			title: `Not switched to ${to}`,
			description: getErrorMessage(e),
			variant: "destructive",
		});
	const mode = limit ? stopMode(limit) : null;
	const pending = autoResume.isPending || retry.isPending;
	// No reset brings a deleted folder back, so its dock goes in place of the limit's.
	const folderGone = inv?.endReason === "folder_gone";
	const stopDock = limit && !folderGone && (
		<LimitDockWithDraft
			limit={limit}
			snoozeKey={threadId ?? undefined}
			pending={pending}
			onDontResume={() => autoResume.mutate(autoResumeBody.dontResume())}
			onSendAtReset={(m) => autoResume.mutate(autoResumeBody.sendAtReset(m))}
			onResumeAtReset={() => autoResume.mutate(autoResumeBody.resumeAtReset())}
			onRemoveQueued={() =>
				autoResume.mutate(autoResumeBody.removeQueued(limit.autoResume))
			}
			onSend={() => retry.mutate()}
			onRetryNow={() => retry.mutate()}
			onUpdateKey={() =>
				void navigate({
					to: "/settings",
					search: {
						tab: "agent",
						agent: (inv?.harness ?? undefined) as HarnessId | undefined,
						...(inv?.repositoryId ? { repositoryId: inv.repositoryId } : {}),
					},
				})
			}
			account={
				mode && stopCause(mode).account
					? accountLink(
							inv?.harness,
							stopCause(mode).account?.page ?? "billing",
							// A thread that named no model ran on the agent's own: its provider's page.
							inv?.model ?? (agent ? agentCurrentModel(agent)?.id : null),
						)
					: null
			}
			switchChoices={choices}
			onSwitchModel={(model) =>
				ctx
					.send?.(SWITCH_NOTE, { model })
					.catch(
						notSwitched(
							choices.models.find((m) => m.id === model)?.label ?? model,
						),
					)
			}
			onSwitchAgent={(id) =>
				ctx
					.send?.(TAKE_OVER_NOTE, { harness: id as HarnessId })
					.catch(notSwitched(harnesses.find((h) => h.id === id)?.label ?? id))
			}
		/>
	);
	// The run page has its own Interrupted line and Resume.
	const interrupted =
		ctx.page === "thread" && !live && !!threadId && !!inv?.cut;
	const interruptedDock = interrupted && inv && (
		<InterruptedDock
			cause={inv.cut?.cause}
			signIn={
				inv.cut?.login
					? threadLogin(
							harnesses.find((h) => h.id === inv.cut?.login?.harness),
							instances,
							inv.cut.login.agentInstance,
						)
					: threadLogin(agent, instances, inv.agentInstance)
			}
			notResumed={notResumedReason(inv.error)}
			pending={resume.isPending}
			skipping={skipping}
			error={resumeError}
			onUndo={cancelSkip}
			onResume={() => {
				setResumeError(null);
				if (!inv.cut) return;
				// Resume wins over a skip still inside its Undo window.
				cancelSkip();
				resume.mutate(
					{ id: inv.id, turnId: inv.cut.turnId },
					{ onError: (e) => setResumeError(getErrorMessage(e)) },
				);
			}}
			onSkip={() => {
				setResumeError(null);
				const cut = inv.cut;
				if (!cut || skipTimer.current) return;
				setSkipping(true);
				// Setting a message aside starts a new session: it waits out an Undo first (#1334 L3-03).
				// Undo lives only in the dock, which outlives a replaced toast: one action, one button.
				skipToast.current = toast({
					title: "Carrying on without the refused message",
					duration: SKIP_UNDO_MS,
				});
				skipTimer.current = setTimeout(() => {
					skipTimer.current = null;
					setSkipping(false);
					// Sent: the toast goes even while hovered.
					skipToast.current?.dismiss();
					skipToast.current = null;
					resume.mutate(
						{ id: inv.id, turnId: cut.turnId, skip: true },
						{ onError: (e) => setResumeError(getErrorMessage(e)) },
					);
				}, SKIP_UNDO_MS);
			}}
		/>
	);
	// No disk for its worktree: the agent never ran, so there is no session stop to dock.
	const hostStop =
		!live && threadId && inv?.status === "failed" && (!limit || folderGone)
			? inv.endReason
			: null;
	const roots = useThreadRoots(
		threadId ?? "",
		["disk_full", "repo_failed", "folder_gone"].includes(hostStop ?? ""),
	);
	const rootActions = useThreadRootActions();
	const act = Object.values(rootActions);
	const rootsPending = act.some((a) => a.isPending) || roots.isFetching;
	const failedAct = act.find((a) => a.error)?.error ?? roots.error;
	const rootsError = failedAct ? getErrorMessage(failedAct) : null;
	const checkRoots = () => {
		// An earlier action's refusal is about what this read replaces.
		for (const a of act) a.reset();
		void roots.refetch();
	};
	const again = (without?: string[]) =>
		rootActions.startAgain.mutate({
			id: threadId ?? "",
			...(without ? { without } : {}),
		});
	const goneDock =
		hostStop === "folder_gone" ? (
			<GoneDock
				roots={roots.data}
				pending={rootsPending}
				error={rootsError}
				onContinue={() =>
					rootActions.continueInNew.mutate({ id: threadId ?? "" })
				}
				onStop={() => rootActions.stopGone.mutate({ id: threadId ?? "" })}
				onCheck={checkRoots}
			/>
		) : hostStop === "repo_failed" ? (
			<RepoFailedDock
				roots={roots.data}
				pending={rootsPending}
				error={rootsError}
				onTryAgain={() => again()}
				onWithout={(memberId) => again([memberId])}
				onCheck={checkRoots}
			/>
		) : null;
	const diskDock = hostStop === "disk_full" && (
		<DiskDock
			onTryAgain={roots.data?.canStartAgain ? () => again() : undefined}
			pending={rootsPending}
			error={rootsError}
			onFreeSpace={() =>
				void navigate({ to: "/settings", search: { tab: "runs" } })
			}
		/>
	);
	return {
		dock: [
			diskDock
				? {
						id: "disk-full",
						order: DOCK_ORDER.usageLimit,
						node: diskDock,
						strip: true as const,
					}
				: null,
			goneDock
				? {
						id: "repositories",
						order: DOCK_ORDER.usageLimit,
						node: goneDock,
						strip: true as const,
					}
				: null,
			{
				id: "connection",
				order: DOCK_ORDER.connection,
				node: <ConnectionDock />,
				strip: true,
			},
			stopDock
				? {
						id: "usage-limit",
						order: DOCK_ORDER.usageLimit,
						node: stopDock,
						strip: true as const,
					}
				: null,
			interruptedDock
				? {
						id: "interrupted",
						order: DOCK_ORDER.interrupted,
						node: interruptedDock,
						strip: true as const,
					}
				: null,
			!live && scheduled.stopped && !ctx.lineHeld
				? {
						id: "paused-jobs",
						order: DOCK_ORDER.pausedJobs,
						node: (
							<PausedJobsDock
								line={scheduled.stopped}
								pending={scheduled.resume.isPending}
								error={
									scheduled.resume.error
										? getErrorMessage(scheduled.resume.error)
										: null
								}
								onResume={() => scheduled.resume.mutate()}
							/>
						),
						strip: true as const,
					}
				: null,
		],
	};
}
