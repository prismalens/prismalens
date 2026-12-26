// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentState } from "@prismalens/contracts";
import type { ReactNode } from "react";
import { SUBAGENT_WORD } from "@/lib/subagents";
import { cn } from "@/lib/utils";
import { SubagentMark } from "../SubagentNode";
import {
	PR_TONE_WORD,
	type PullRequestView,
	prIcon,
	prMarkClass,
} from "./PullRequests";
import type { PanelTabId } from "./panel-tabs";

/** What a type holds in this thread now: a mark and a count, never a sentence. */
export interface OpenState {
	/** Drawn at 14 px, in the state's colour. */
	mark?: ReactNode;
	count: ReactNode;
	/** The whole of it, for a screen reader. */
	said: string;
	tone?: string;
}

/** The pull requests and sub-agents of the thread, as the page has read them. */
export interface OpenFacts {
	prs: readonly PullRequestView[];
	subagents: readonly { sessionId: string; state: SubagentState }[];
}

const PrIcon = ({ pr }: { pr: PullRequestView }) => {
	const Icon = prIcon(pr.tone);
	return <Icon className={cn("size-3.5", prMarkClass(pr.tone))} />;
};

const PR_FIRST = ["failing", "attention", "ready", "open", "draft"] as const;
const SUBAGENT_FIRST = ["running", "failed", "completed"] as const;

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Each type's live state, the one that asks for the most attention; a type with none is absent. */
export function openStates(o: {
	totals: { added: number; removed: number } | null;
	facts: OpenFacts;
	/** Shells still running. */
	shells: number;
}): Partial<Record<PanelTabId, OpenState>> {
	const { totals, facts, shells } = o;
	const out: Partial<Record<PanelTabId, OpenState>> = {};
	if (totals && (totals.added || totals.removed))
		out.changes = {
			count: (
				<>
					<span className="text-ok">+{totals.added}</span>{" "}
					<span className="text-danger">−{totals.removed}</span>
				</>
			),
			said: `${plural(totals.added, "line")} added, ${totals.removed} removed`,
		};
	if (shells)
		out.terminal = {
			count: shells,
			said: `${plural(shells, "shell")} open`,
		};
	for (const tone of PR_FIRST) {
		const own = facts.prs.filter((p) => p.tone === tone);
		if (!own[0]) continue;
		const word = PR_TONE_WORD[tone].toLowerCase();
		const loud = tone === "failing" || tone === "attention";
		out["pull-requests"] = {
			mark: <PrIcon pr={own[0]} />,
			count: own.length,
			said: `${own.length} ${word}`,
			...(loud ? { tone: prMarkClass(tone) } : {}),
		};
		break;
	}
	for (const state of SUBAGENT_FIRST) {
		const n = facts.subagents.filter((s) => s.state === state).length;
		if (!n) continue;
		const word = SUBAGENT_WORD[state].toLowerCase();
		out["sub-agents"] = {
			mark: <SubagentMark state={state} />,
			count: n,
			said: `${n} ${word}`,
			...(state === "failed" ? { tone: "text-danger" } : {}),
		};
		break;
	}
	return out;
}
