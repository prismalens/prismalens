// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A run's page, an Ask's, or a new conversation (#811), with the record and dialogs it reads.
 * The run is the one in the URL, else the one just started, else the latest. `#step-N` opens a step, `?call=`
 * a cited tool call, `?file=` a cited file at the run's commit, `?panel=` the right panel's tab (#973).
 */
import { isWorkflowLive } from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ReopenDialog } from "@/components/incidents/ReopenDialog";
import { ResolveDialog } from "@/components/incidents/ResolveDialog";
import {
	DRAFT,
	type DraftChoice,
	type IncidentRecord,
	IncidentRecordContext,
	type RunStart,
} from "@/components/incidents/record-context";
import { openRun } from "@/components/incidents/run-facts";
import { useInvestigationRun } from "@/components/investigation/useInvestigationRun";
import { RunPage } from "@/components/run/RunPage";
import { Loading, NotFound, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
	timelineKeys,
	useCreateTimelineEntry,
	useInvestigationReadiness,
	useTimeline,
} from "@/lib/api/hooks";
import { incidentKeys } from "@/lib/api/hooks/use-incidents-orpc";
import { investigationKeys } from "@/lib/api/hooks/use-investigations-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { getErrorMessage } from "@/lib/get-error-message";
import { isNotFound } from "@/lib/not-found";
import { type PanelTab, panelSearch } from "@/lib/panel-search";
import { prefetchRun } from "@/lib/run-prefetch";
import type { RunVerb } from "@/lib/run-verb";

export const Route = createFileRoute(
	"/_authenticated/incidents/$id/conversation",
)({
	validateSearch: (
		search: Record<string, unknown>,
	): {
		thread?: string;
		call?: string;
		file?: string;
		panel?: PanelTab;
	} => ({
		...(typeof search.thread === "string" ? { thread: search.thread } : {}),
		...(typeof search.call === "string" ? { call: search.call } : {}),
		...panelSearch(search),
	}),
	// The record, the run and its history start beside the page's code, never awaited (#1130).
	loader: ({ params, context, location }) => {
		const run = (location.search as { thread?: unknown }).thread;
		void prefetchRun(
			context.queryClient,
			params.id,
			typeof run === "string" && /^[0-9a-f-]{36}$/.test(run) ? run : undefined,
		).catch(() => {});
	},
	component: IncidentConversation,
});

type DraftState = {
	choice?: DraftChoice;
	text: string;
	verb?: RunVerb;
	files?: File[];
};
// Drafts outlive the page: open Services, come Back, and the box reads as it was left (#893).
const keptDrafts: Record<string, DraftState> = {};

function IncidentConversation() {
	const { id } = Route.useParams();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const queryClient = useQueryClient();
	const { toast } = useToast();
	const { isReady: agentReady, blockedReason } = useInvestigationReadiness();

	const {
		data: incident,
		isLoading,
		isFetching,
		error,
		refetch,
	} = useQuery(orpc.incidents.get.queryOptions({ input: { id } }));
	const { data: timeline = [], isLoading: timelineLoading } = useTimeline(id);
	const createNote = useCreateTimelineEntry();

	const [startedId, setStartedId] = useState<string | null>(null);
	const [drafts, setDrafts] = useState<Record<string, DraftState>>(() => ({
		...keptDrafts,
	}));
	const draftOf = drafts[id] ?? { text: "" };
	const setDraft = (patch: Partial<DraftState>) =>
		setDrafts((all) => {
			const next = { ...(all[id] ?? { text: "" }), ...patch };
			keptDrafts[id] = next;
			return { ...all, [id]: next };
		});

	const runs = incident?.investigations ?? [];
	const started =
		startedId && runs.some((r) => r.id === startedId) ? startedId : null;
	// With no run in the URL, the first settled read picks it once: a run that starts
	// later must not replace the page, or the message being typed on it.
	const [opened, setOpened] = useState<{ id: string; run: string } | null>(
		null,
	);
	const latest = openRun(runs)?.id ?? DRAFT;
	if (search.thread) {
		if (opened) setOpened(null);
	} else if (incident && !isFetching && opened?.id !== id)
		setOpened({ id, run: latest });
	const kept =
		opened?.id === id &&
		(opened.run === DRAFT || runs.some((r) => r.id === opened.run))
			? opened.run
			: latest;
	const selected = search.thread ?? started ?? kept;
	const draft = selected === DRAFT;
	const investigationId = draft ? null : selected;
	const run = useInvestigationRun(investigationId);

	// Resolve and Reopen each write a Timeline entry (#673 walk 4).
	const invalidateIncident = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: incidentKeys.all() }),
			queryClient.invalidateQueries({ queryKey: timelineKeys.all() }),
		]);
	const onStarted = (runId: string | undefined) => {
		invalidateIncident();
		queryClient.invalidateQueries({ queryKey: investigationKeys.all() });
		setDraft({ text: "", choice: undefined, verb: undefined, files: [] });
		if (!runId) return;
		setStartedId(runId);
		navigate({
			to: "/incidents/$id/conversation",
			params: { id },
			search: { thread: runId },
			replace: true,
		});
	};
	const investigateMutation = useMutation(
		orpc.incidents.investigate.mutationOptions(),
	);
	const chatMutation = useMutation(orpc.incidents.chat.mutationOptions());
	const failed = (title: string) => (err: unknown) =>
		toast({
			title,
			description: getErrorMessage(err),
			variant: "destructive",
		});
	const [closeOpen, setCloseOpen] = useState(false);
	const closeMutation = useMutation({
		...orpc.incidents.close.mutationOptions(),
		onSuccess: () => {
			setCloseOpen(false);
			return invalidateIncident();
		},
		onError: failed("Not resolved"),
	});
	const cancelMutation = useMutation({
		...orpc.investigations.cancel.mutationOptions(),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: investigationKeys.all() }),
		onError: failed("Stop did not reach the investigation"),
	});
	const [editOpen, setEditOpen] = useState(false);
	const editCause = useMutation({
		...orpc.incidents.update.mutationOptions(),
		onSuccess: () => {
			setEditOpen(false);
			return invalidateIncident();
		},
		onError: failed("Cause not saved"),
	});
	const [reopenOpen, setReopenOpen] = useState(false);
	const reopenMutation = useMutation({
		...orpc.incidents.update.mutationOptions(),
		onSuccess: () => {
			setReopenOpen(false);
			return invalidateIncident();
		},
		onError: failed("Not reopened"),
	});

	const liveRun =
		runs.find(
			(r) =>
				isWorkflowLive(r.status) ||
				(r.id === run.investigation?.id && run.isActive),
		) ?? null;
	const startInput = (start: RunStart) => ({
		...(start.acceptRating ? { acceptRating: true } : {}),
		...(start.accessLevel ? { accessLevel: start.accessLevel } : {}),
		...(start.agentMode ? { agentMode: start.agentMode } : {}),
		...(start.harness ? { harness: start.harness } : {}),
		...(start.model !== undefined ? { model: start.model || null } : {}),
		...(start.effort !== undefined ? { effort: start.effort } : {}),
		...(start.attachments?.length ? { attachments: start.attachments } : {}),
		...(start.attachments?.length && start.attachmentsAt
			? { attachmentsAt: start.attachmentsAt }
			: {}),
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: mutation objects change identity every render; their pending state is listed.
	const record: IncidentRecord | null = useMemo(() => {
		if (!incident) return null;
		return {
			incident,
			runs,
			investigationId,
			draft,
			selectRun: (next: string) =>
				navigate({
					search: (prev) => ({ ...prev, thread: next }),
					replace: true,
				}),
			newRun: (prefill) => {
				if (prefill)
					setDraft({
						...(prefill.choice ? { choice: prefill.choice } : {}),
						...(prefill.verb ? { verb: prefill.verb } : {}),
						...(prefill.text !== undefined ? { text: prefill.text } : {}),
						...(prefill.files ? { files: prefill.files } : {}),
					});
				navigate({
					to: "/incidents/$id/conversation",
					params: { id },
					search: { thread: DRAFT },
				});
			},
			draftChoice: draftOf.choice ?? {},
			setDraftChoice: (choice) => setDraft({ choice }),
			draftText: draftOf.text,
			setDraftText: (text) => setDraft({ text }),
			draftVerb: draftOf.verb,
			setDraftVerb: (verb) => setDraft({ verb }),
			draftFiles: draftOf.files ?? [],
			setDraftFiles: (files) => setDraft({ files }),
			run,
			liveRun,
			investigateBlocked: agentReady ? undefined : blockedReason,
			investigate: async (start = {}) => {
				const data = await investigateMutation.mutateAsync({
					id,
					...(start.text ? { brief: start.text } : {}),
					...startInput(start),
				});
				onStarted(data.investigationId);
			},
			chat: async (start) => {
				const data = await chatMutation.mutateAsync({
					id,
					text: start.text,
					...startInput(start),
					...start.context,
				});
				onStarted(data.investigationId);
			},
			isStarting: investigateMutation.isPending || chatMutation.isPending,
			openClose: () => setCloseOpen(true),
			openEditCause: () => setEditOpen(true),
			openReopen: () => setReopenOpen(true),
			addNote: (text, onDone, onError) =>
				createNote.mutate(
					{ incidentId: id, title: text, type: "comment", source: "user" },
					{
						onSuccess: () => onDone?.(),
						onError: (error) => {
							failed("Note not saved")(error);
							onError?.(error);
						},
					},
				),
			isSavingNote: createNote.isPending,
			timeline,
			timelineLoading,
		};
	}, [
		incident,
		runs,
		investigationId,
		draft,
		draftOf.choice,
		draftOf.text,
		draftOf.verb,
		draftOf.files,
		run,
		liveRun,
		agentReady,
		blockedReason,
		investigateMutation.isPending,
		chatMutation.isPending,
		createNote.isPending,
		timeline,
		timelineLoading,
		id,
	]);

	if (isLoading) return <IncidentSkeleton />;
	// A failed refetch (the run tree polls this query) keeps the page it already has.
	if (!incident || !record) {
		const back = (
			<Button variant="text" size="sm" asChild>
				<Link to="/new">Back home</Link>
			</Button>
		);
		return (
			<div className="px-4 pt-6 sm:px-6">
				{error && !isNotFound(error, id) ? (
					<Problem
						text="This incident did not load."
						onRetry={() => void refetch()}
						back={back}
					/>
				) : (
					<NotFound
						text="No incident has this address. It may have been deleted, or the link is wrong."
						back={back}
					/>
				)}
			</div>
		);
	}

	return (
		<IncidentRecordContext.Provider value={record}>
			<div
				className="flex h-full min-h-0 flex-col"
				data-testid="incident-record-frame"
			>
				<div className="min-h-0 flex-1">
					<RunPage />
				</div>
				<ReopenDialog
					open={reopenOpen}
					onOpenChange={setReopenOpen}
					incidentNumber={incident.number}
					isPending={reopenMutation.isPending}
					onConfirm={() =>
						reopenMutation.mutate({ id, status: "investigating" })
					}
				/>
				<ResolveDialog
					open={closeOpen}
					onOpenChange={setCloseOpen}
					incident={incident}
					isPending={closeMutation.isPending || cancelMutation.isPending}
					onConfirm={(cause) => {
						const closeIt = () => closeMutation.mutate({ id, ...cause });
						// Stop the live turn first, so it does not report into a resolved incident (#673 w59).
						if (!liveRun) return closeIt();
						cancelMutation.mutate({ id: liveRun.id }, { onSuccess: closeIt });
					}}
				/>
				<ResolveDialog
					mode="edit"
					open={editOpen}
					onOpenChange={setEditOpen}
					incident={incident}
					isPending={editCause.isPending}
					onConfirm={(cause) =>
						editCause.mutate({
							id,
							actualCause: cause.actualCause ?? "",
							actualCauseCategory: cause.actualCauseCategory ?? null,
						})
					}
				/>
			</div>
		</IncidentRecordContext.Provider>
	);
}

function IncidentSkeleton() {
	return (
		<div className="flex h-full flex-col">
			<div data-title-row className="h-(--header-h) shrink-0 bg-surface-1" />
			<div className="mx-auto w-full max-w-(--reading-w) px-4 pt-6">
				<Loading rows={5} />
			</div>
		</div>
	);
}
