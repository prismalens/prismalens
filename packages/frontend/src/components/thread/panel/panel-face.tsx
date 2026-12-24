// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentState } from "@prismalens/contracts";
import { SUBAGENT_WORD } from "@/lib/subagents";
import { cn } from "@/lib/utils";
import { SubagentMark } from "../SubagentNode";
import type { TabFace } from "./PanelDock";
import {
	PR_TONE_WORD,
	type PullRequestView,
	prIcon,
	prMarkClass,
} from "./PullRequests";
import type { DockTab } from "./panel-layout";
import type { DiffScope, PanelSearch } from "./panel-model";
import { panelTabOf } from "./panel-tabs";

/** What the tabs of a thread are about, as the page has read it. */
export interface FaceFacts {
	prs: readonly PullRequestView[];
	subagents: readonly {
		sessionId: string;
		title: string;
		state: SubagentState;
	}[];
	/** The page an event published, by its key; undefined when the window does not hold it. */
	pageTitle?: (key: string) => string | undefined;
	/** The thread's kind in a word. */
	subject: string | null;
}

const SCOPE_NAME: Record<DiffScope, string> = {
	all: "Changes",
	turn: "Changes, one turn",
	uncommitted: "Uncommitted",
	outside: "Changes, outside",
};

export const PrIcon = ({ pr }: { pr: PullRequestView }) => {
	const Icon = prIcon(pr.tone);
	return <Icon className={cn("size-3.5", prMarkClass(pr.tone))} />;
};

/** A tab's short name and mark: `#331`, `pool.ts`, a sub-agent's title. */
export function faceOf(
	tab: DockTab,
	at: PanelSearch,
	facts: FaceFacts,
): TabFace {
	const { icon: Icon, label } = panelTabOf(tab.type);
	const plain = { name: label, icon: <Icon className="size-3.5" /> };
	if (tab.type === "file")
		return { ...plain, name: tab.key?.split(/[/:]/).pop() ?? label };
	switch (tab.type) {
		case "changes":
			// Two views of the diff are told apart by what differs.
			return { ...plain, name: SCOPE_NAME[at.scope ?? "all"] };
		case "kind":
			return { ...plain, name: facts.subject ?? label };
		case "page":
			return {
				...plain,
				name: (tab.key && facts.pageTitle?.(tab.key)) || label,
			};
		case "pull-request": {
			const pr = facts.prs.find((p) => p.id === tab.key);
			if (!pr) return plain;
			return {
				name: `#${pr.number}`,
				icon: <PrIcon pr={pr} />,
				state: PR_TONE_WORD[pr.tone],
			};
		}
		case "sub-agent": {
			const agent = facts.subagents.find((s) => s.sessionId === tab.key);
			if (!agent) return plain;
			return {
				name: agent.title,
				icon: <SubagentMark state={agent.state} />,
				state: SUBAGENT_WORD[agent.state],
			};
		}
		default:
			return plain;
	}
}
