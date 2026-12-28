// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineClosed } from "@prismalens/wire/registry";
import {
	Ban,
	CheckCheck,
	CircleCheck,
	CircleDashed,
	CircleHelp,
	CirclePause,
	CircleStop,
	Clock3,
	Hand,
	Hourglass,
	type LucideIcon,
	ShieldAlert,
	TriangleAlert,
} from "lucide-react";
import { Ring } from "@/components/shared/Ring";
import { causeFixes } from "@/lib/stop-causes";
import { cn } from "@/lib/utils";
import type { StatusVocab } from "@/registry/status-words";
import type { ActionId } from "./actions";
import { type FactId, fact as factAttr } from "./fact";

/** The closed set of statuses a kit surface shows (pattern sheet §0.6 and §9.1, #1101). */
export type StatusKind =
	| "approval"
	| "question"
	| "limited"
	| "blocked"
	| "failed"
	| "interrupted"
	| "working"
	| "waiting"
	| "stopped"
	| "paused"
	| "done"
	| "settled"
	| "idle";

/**
 * The registered action that fixes a status (#1125). Blocked's depends on its
 * stop mode (`key_rejected`) or host stop (`disk_full`); anything else has none.
 */
export type FixRule =
	| ActionId
	| {
			readonly byCause: Readonly<Record<string, ActionId>>;
			readonly else: ActionId | null;
	  };

export interface StatusDef {
	word: string;
	/** The row's slot word when shorter than `word`; null where the icon says it (Done). */
	short?: string | null;
	icon: string;
	text: string;
	Icon: LucideIcon | null;
	/** Lower comes first wherever statuses are sorted: Home, the list, notifications. */
	urgency: number;
	/** Needs-you statuses only: the one action a card offers. */
	fix?: FixRule;
	/** A failure strip's wash in this status's colour; warn when absent. */
	wash?: string;
}

/**
 * Only the icon is tinted (sheet §9.1). Strong colour is for needs-you and
 * failed; working is the accent ring; the rest stay neutral and quiet.
 */
export const STATUS_DEFS: Readonly<Record<StatusKind, StatusDef>> = {
	approval: {
		word: "Approval needed",
		short: "Approval",
		icon: "text-warn",
		text: "text-text-1",
		Icon: ShieldAlert,
		urgency: 0,
	},
	question: {
		word: "Question",
		icon: "text-warn",
		text: "text-text-1",
		Icon: CircleHelp,
		urgency: 0,
	},
	blocked: {
		word: "Blocked",
		icon: "text-danger",
		text: "text-text-1",
		Icon: Ban,
		urgency: 1,
		wash: "bg-danger/10",
		fix: { byCause: causeFixes, else: null },
	},
	failed: {
		word: "Failed",
		icon: "text-danger",
		text: "text-text-1",
		Icon: TriangleAlert,
		urgency: 1,
		wash: "bg-danger/10",
		// A signed-out agent's fix is its own sign-in, never Retry alone.
		fix: {
			byCause: { sign_in: "needs.signIn", checks: "needs.fixChecks" },
			else: "needs.retry",
		},
	},
	// PrismaLens's own restart cut the run off: nothing broke, so warn, and Resume picks it up.
	interrupted: {
		word: "Interrupted",
		icon: "text-warn",
		text: "text-text-1",
		Icon: CirclePause,
		urgency: 1,
		// A sign-in cut resumes only once signed in, so its fix is the sign-in first.
		fix: { byCause: { sign_in: "needs.signIn" }, else: "needs.resume" },
	},
	working: {
		word: "Working",
		icon: "text-accent",
		text: "text-text-2",
		Icon: null,
		urgency: 3,
	},
	// Limited waits on a clock, never on the user: warn on the icon only, never danger (sheet §10).
	limited: {
		word: "Limited",
		icon: "text-warn",
		text: "text-text-2",
		Icon: Clock3,
		urgency: 2,
		fix: "needs.retryNow",
	},
	waiting: {
		word: "Waiting",
		icon: "text-text-3",
		text: "text-text-2",
		Icon: Hourglass,
		urgency: 4,
	},
	stopped: {
		word: "Stopped",
		icon: "text-text-3",
		text: "text-text-2",
		Icon: CircleStop,
		urgency: 5,
	},
	// Messages wait behind a stop, usually the person's own: quiet, and never counted as needing them.
	paused: {
		word: "Stopped",
		icon: "text-text-3",
		text: "text-text-2",
		Icon: Hand,
		urgency: 5,
		fix: "needs.resumeLine",
	},
	done: {
		word: "Done",
		icon: "text-text-3",
		text: "text-text-2",
		Icon: CircleCheck,
		urgency: 5,
	},
	settled: {
		word: "Settled",
		icon: "text-text-3",
		text: "text-text-2",
		Icon: CheckCheck,
		urgency: 6,
	},
	idle: {
		word: "Idle",
		icon: "text-text-3",
		text: "text-text-2",
		Icon: CircleDashed,
		urgency: 6,
	},
};

/** A status as a word, a shape and a colour; the word may be overridden, the shape may not. */
export function Status({
	kind,
	word,
	showWord = true,
	className,
	fact = "status",
	vocab = "thread",
}: {
	kind: StatusKind;
	word?: string;
	showWord?: boolean;
	className?: string;
	/** The fact it shows: a PR's state reads `pr`; null for another thread's, which is not this screen's. */
	fact?: FactId | null;
	/** The word list the gallery checks the word against (registry/status-words.ts); null for a caption. */
	vocab?: StatusVocab | null;
}) {
	const s = STATUS_DEFS[kind];
	const text = word ?? s.word;
	return (
		<span
			className={cn("inline-flex min-w-0 items-center gap-1.5", className)}
			data-status={kind}
			{...factAttr(fact ?? undefined)}
		>
			<span className={cn("flex shrink-0", s.icon)}>
				{s.Icon ? (
					<s.Icon aria-hidden className="size-3.5 stroke-[1.75]" />
				) : (
					<Ring className="size-3.5 text-accent" />
				)}
			</span>
			{showWord ? (
				<span
					className={cn("truncate font-medium", s.text)}
					data-status-word={vocab ?? undefined}
				>
					{text}
				</span>
			) : (
				<span className="sr-only" data-status-word={vocab ?? undefined}>
					{text}
				</span>
			)}
		</span>
	);
}

export const statusWord = (kind: StatusKind) => STATUS_DEFS[kind].word;

/** The row's slot word: the shortest in the closed set, or null where the icon says it. */
export const statusShort = (kind: StatusKind) => {
	const s = STATUS_DEFS[kind];
	return s.short === undefined ? s.word : s.short;
};

/** The icon's tint class (sheet §9.1, §10). */
export const statusTint = (kind: StatusKind) => STATUS_DEFS[kind].icon;

/** The word's class: full strength for statuses that need you or broke. */
export const statusText = (kind: StatusKind) => STATUS_DEFS[kind].text;

/** The status's own shape; null for Working, which draws the ring. */
export const statusIcon = (kind: StatusKind) => STATUS_DEFS[kind].Icon;

/** Sort key: needs-you first (asks, then stops that broke, then clocks). */
export const statusUrgency = (kind: StatusKind) => STATUS_DEFS[kind].urgency;

/** The action id that fixes this status for this cause, or null when it needs none. */
export function fixActionId(
	kind: StatusKind,
	cause?: string | null,
): ActionId | null {
	const rule = STATUS_DEFS[kind].fix;
	if (!rule) return null;
	if (typeof rule === "string") return rule;
	return (cause && rule.byCause[cause]) || rule.else;
}

/** The status kinds as a closed kind, each with its urgency and needs-you fix (#1125). */
export const statusKinds = defineClosed(
	"statusKind",
	Object.keys(STATUS_DEFS) as StatusKind[],
	STATUS_DEFS,
);
