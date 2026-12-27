// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { NeedsCtx } from "@/components/home/needs.actions";
import { causeOf, stopOf } from "@/components/home/needs-cause";
import { useOperator } from "@/hooks/use-operator";
import { agentFacts } from "@/lib/agent-facts";
import { useResumeInvestigation } from "@/lib/api/hooks/use-investigations-orpc";
import { useResumeLine } from "@/lib/api/hooks/use-scheduled-orpc";
import { useRetryNow } from "@/lib/api/hooks/use-session-orpc";
import { useHarnesses } from "@/lib/api/hooks/use-settings-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { signInCommand } from "@/lib/failure-words";
import { notice } from "@/lib/feedback";
import { getErrorMessage } from "@/lib/get-error-message";
import { accountLink } from "@/lib/provider-stop";
import { stopCause } from "@/lib/stop-causes";
import type { ListNode } from "@/lib/thread-list";
import { threadLogin } from "@/lib/thread-login";
import { heldLine } from "@/lib/thread-status";

/** The context a card's registered fix actions run with. */
export function useNeedsCtx(node: ListNode): NeedsCtx {
	const navigate = useNavigate();
	const retry = useRetryNow(node.id);
	const resume = useResumeInvestigation();
	const line = useResumeLine(node.id);
	const { operates } = useOperator();
	const tell = useMutation({
		meta: { ownError: "Its own toast names what failed" },
		mutationFn: ({ text, retry }: { text: string; retry?: true }) =>
			orpc.investigations.message.call({
				id: node.id,
				text,
				mode: "queue",
				kind: "chat",
				...(retry ? { retry } : {}),
			}),
		onError: (e) =>
			notice({
				title: "Message not sent",
				description: getErrorMessage(e),
				variant: "destructive",
			}),
	});
	const t = node.thread;
	const cause = causeOf(node);
	// A sign_in cut of a switch names the login it switched to; otherwise the thread's own.
	const login = (cause === "sign_in" && node.info.login) || {
		harness: t.harness,
		agentInstance: t.agentInstance ?? null,
	};
	// Only an isolated login needs the list: its command names its own folder.
	const harnesses = useHarnesses(cause === "sign_in" && !!login.agentInstance);
	const stop = stopOf(node);
	const view = stop ? stopCause(stop) : null;
	const link = view?.account
		? accountLink(t.harness, view.account.page, t.model)
		: null;
	const url = link?.url ?? null;
	const command = login.agentInstance
		? (threadLogin(
				harnesses.data?.harnesses.find((h) => h.id === login.harness),
				harnesses.data?.instances,
				login.agentInstance,
			)?.command ?? null)
		: signInCommand(agentFacts(login.harness)?.loginHint);
	const failingPr = t.pr?.tone === "failing" ? t.pr.number : null;
	return {
		updateKey: () =>
			void navigate({
				to: "/settings",
				search: {
					tab: "agent",
					agent: (t.harness ?? undefined) as HarnessId | undefined,
				},
			}),
		account: () => {
			if (url) window.open(url, "_blank", "noopener");
		},
		accountLabel: link?.label ?? "",
		signInCommand: command,
		freeSpace: () =>
			void navigate({ to: "/settings", search: { tab: "runs" } }),
		retryNow: () => retry.mutate(),
		tell: (text) => tell.mutate({ text }),
		retryTurn: () => tell.mutate({ text: "Try that again.", retry: true }),
		retrySends: t.retrySends,
		checksOn: node.info.checks?.number ?? failingPr,
		resume: () => {
			const turnId = node.info.turnId;
			if (turnId) resume.mutate({ id: node.id, turnId });
		},
		resumeLine: () => line.mutate(undefined),
		facts: {
			is: {
				held: operates && !!heldLine(t),
				key: view?.fix === "needs.updateKey",
				credit: !!url && view?.fix === "needs.addCredit",
				cap: !!url && view?.fix === "needs.raiseCap",
				// A message sent stays sent: the row leaves this state once its agent starts.
				busy:
					retry.isPending ||
					resume.isPending ||
					line.isPending ||
					tell.isPending ||
					tell.isSuccess,
				sent: tell.isPending || tell.isSuccess,
				disk: cause === "disk_full",
				signIn: cause === "sign_in" && !!command,
				interrupted: node.info.status === "interrupted",
				failed: node.info.status === "failed" && cause === null,
				checks: cause === "checks" || failingPr !== null,
			},
		},
	};
}
