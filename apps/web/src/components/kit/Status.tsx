// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Ring } from "@/components/shared/Ring";
import { STATUS_DEFS, type StatusKind } from "@/lib/status-defs";
import { cn } from "@/lib/utils";
import type { StatusVocab } from "@/registry/status-words";
import { type FactId, fact as factAttr } from "./fact";

export {
	type FixRule,
	fixActionId,
	STATUS_DEFS,
	type StatusDef,
	type StatusKind,
	statusIcon,
	statusKinds,
	statusShort,
	statusText,
	statusTint,
	statusUrgency,
	statusWord,
} from "@/lib/status-defs";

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
