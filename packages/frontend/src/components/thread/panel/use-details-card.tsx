// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PullRequest,
	RunWorkspace,
	ThreadContext,
} from "@prismalens/contracts";
import { type ReactElement, useState } from "react";
import { Surface } from "@/components/kit/Surface";
import { Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { orpc } from "@/lib/api/orpc-client";
import { compose } from "@/lib/compose";
import { getErrorMessage } from "@/lib/get-error-message";
import { lazyPart } from "@/lib/lazy";
import { gitAsk } from "../git/git-state";
import type { DetailsCtx, DialogAction, EditorChoice } from "./details.actions";
import { branchPr, gitAction, hostOfUrl } from "./git-action";

// The card's actions read the registry; they load with the card (#1101 category 12).
const GitDialog = lazyPart(
	() => import("./GitDialog").then((m) => m.GitDialog),
	<Loading rows={1} />,
);
const DetailsActions = lazyPart(() =>
	import("./DetailsActions").then((m) => m.DetailsActions),
);
const DetailsFolder = lazyPart(() =>
	import("./DetailsActions").then((m) => m.DetailsFolder),
);

/**
 * The box's live parts: its one git action, the folder opener with the terminal
 * behind it, and the surface that gives them to right-click and the palette.
 */
export function useDetailsCard(o: {
	threadId: string;
	running?: boolean;
	context: ThreadContext | undefined;
	workspace: RunWorkspace | null | undefined;
	/** The panel's PR list once read, with whether the branch was looked up. */
	pulls: { pullRequests: PullRequest[]; statusEnabled: boolean } | undefined;
	terminal: boolean;
	openPr: (pr: PullRequest | undefined) => void;
	openTerminal: () => void;
	/** Reads the diff and the change request's checks again. */
	reread?: () => void;
}) {
	const { context, workspace } = o;
	const [dialog, setDialog] = useState<{
		action: DialogAction;
		repository: string;
		id: string;
	} | null>(null);
	const [selection, select] = useState<string>();
	const repos = context?.workspace?.repos ?? [];
	const current = repos.find((r) => r.name === selection);
	const repo = current
		? current.branch
			? current
			: undefined
		: repos.find((r) => r.branch);
	// A detached worktree has no branch row to act on; its own repo carries the action (#1176 F2).
	// With several, the one that has work, not just the first (#1176 F2).
	const detached = repo
		? []
		: current
			? [current]
			: repos.filter((r) => r.detached);
	const loose =
		detached.find(
			(r) =>
				(!!r.tip && r.tip !== r.head) ||
				(r.additions !== null &&
					r.deletions !== null &&
					r.additions + r.deletions > 0),
		) ?? detached[0];
	const work = repo ?? loose;
	const prs = o.pulls?.pullRequests ?? context?.pullRequests ?? [];
	const branch = repo?.branch ?? null;
	const own = branchPr(prs, branch);
	const primary = context
		? gitAction({
				layout: context.workspace?.layout ?? null,
				branch,
				ahead: repo?.ahead ?? null,
				changed:
					work && work.additions !== null && work.deletions !== null
						? work.additions + work.deletions > 0
						: null,
				pullRequests: prs,
				lookedUp: !!o.pulls?.statusEnabled,
				git: context.git?.state ?? null,
				// A detached worktree with no name to offer has no branch action.
				detached: !!loose && !!context.workspace?.suggestedBranch,
				moved: !!loose?.tip && loose.tip !== loose.head,
			})
		: null;
	const folder = !!context?.workspace && !!context.machine.isHost;
	// Without an editor the host opens its saved default; the split names and changes it.
	const open = (editor?: EditorChoice) =>
		void orpc.runWorkspaces.openInEditor
			.call({ id: o.threadId, ...(editor ? { editor } : {}) })
			.then((r) =>
				r.opened ? null : toast({ title: "The folder did not open" }),
			)
			.catch((e: unknown) =>
				// Only the owner-only rejection says host-only; any other failure carries its own text.
				(e as { code?: string } | null)?.code === "FORBIDDEN"
					? toast({ title: "Opens only on the host" })
					: toast({
							title: "The folder did not open",
							description: getErrorMessage(e),
						}),
			);
	const gitEnabled = !!work && !!context?.machine.isOwner;
	const canPush =
		!!branch && work?.gitHost !== null && work?.gitHost !== "other";
	const ctx: DetailsCtx = {
		gitDialog: (action) => {
			if (work) setDialog({ action, repository: work.name, id: o.threadId });
		},
		branch:
			branch ??
			(context?.git && "branch" in context.git ? context.git.branch : null),
		git: context?.git ?? null,
		...(context?.git ? { gitAsk: gitAsk(context.git) } : {}),
		...(o.reread ? { reread: o.reread } : {}),
		host:
			own?.host ??
			work?.gitHost ??
			hostOfUrl(workspace?.repos.find((r) => r.sourceKind === "url")?.url),
		...(own ? { pr: { number: own.number, repo: own.repo } } : {}),
		ask: compose,
		openPr: () => o.openPr(own),
		openFolder: () => open(),
		openTerminal: o.openTerminal,
		...(loose && context?.workspace?.suggestedBranch
			? {
					newBranch: {
						name: context.workspace.suggestedBranch,
						pushable:
							loose.gitHost === undefined
								? !!loose.pushable
								: loose.gitHost === "github" || loose.gitHost === "gitlab",
						...(repos.length > 1 ? { repo: loose.name } : {}),
					},
				}
			: {}),
		...(context
			? {
					opener: {
						os: context.machine.os,
						owner: !!context.machine.isOwner,
						open,
					},
				}
			: {}),
		facts: {
			is: {
				...(primary ? { [primary]: true } : {}),
				...(gitEnabled
					? {
							commit: true,
							publish: !!branch && work?.gitHost === null,
							createBranch: true,
							push: canPush,
							createPr: canPush && !own,
							running: !!o.running,
						}
					: {}),
				folder,
				terminal: folder && o.terminal,
			},
		},
	};
	const actions =
		primary || gitEnabled ? (
			<>
				{gitEnabled && repos.length > 1 && (
					<fieldset
						aria-label="Git repository"
						className="flex flex-wrap gap-1"
					>
						{repos.map((r) => (
							<Button
								type="button"
								variant="secondary"
								key={r.name}
								aria-pressed={work.name === r.name}
								onClick={() => select(r.name)}
							>
								{r.name}
							</Button>
						))}
					</fieldset>
				)}
				<DetailsActions ctx={ctx} primary={primary} />
				{dialog?.id === o.threadId && (
					<GitDialog
						key={o.threadId}
						id={o.threadId}
						repository={dialog.repository}
						action={dialog.action}
						suggested={context?.workspace?.suggestedBranch ?? ""}
						onClose={() => setDialog(null)}
						onDone={() => {
							setDialog(null);
						}}
					/>
				)}
			</>
		) : undefined;
	const folderOpener = folder ? <DetailsFolder ctx={ctx} /> : undefined;
	/** The card inside its registered surface; the transcript beside it is not part of it. */
	const wrap = (card: ReactElement) => (
		<Surface id="thread.details" ctx={ctx}>
			<div>{card}</div>
		</Surface>
	);
	return { actions, folder: folderOpener, wrap, primary, ctx };
}
