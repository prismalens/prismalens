// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { SUBAGENT_WORD } from "@/lib/subagents";
import { SubagentMark } from "../SubagentNode";
import { PR_TONE_WORD, prMarkClass } from "./PullRequests";
import { type FaceFacts, PrIcon } from "./panel-face";
import type { PanelTabId } from "./panel-tabs";

/** What a type holds in this thread now: a mark and a count, never a sentence. */
export interface OpenState {
	/** Drawn at 14 px, in the state's colour. */
	mark?: ReactNode;
	count: ReactNode;
	/** Beside the count where there is room. */
	word?: string;
	/** The whole of it, for a screen reader. */
	said: string;
	tone?: string;
}

const PR_FIRST = ["failing", "attention", "ready", "open", "draft"] as const;
const SUBAGENT_FIRST = ["running", "failed", "completed"] as const;

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Each type's live state, the one that asks for the most attention; a type with none is absent. */
export function openStates(o: {
	totals: { added: number; removed: number } | null;
	facts: Pick<FaceFacts, "prs" | "subagents">;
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
			word: "open",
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
			word,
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
			word,
			said: `${n} ${word}`,
			...(state === "failed" ? { tone: "text-danger" } : {}),
		};
		break;
	}
	return out;
}
