// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LucideIcon } from "lucide-react";
import { Hint } from "@/components/shared/Hint";
import { Kbd } from "@/components/shell/RowAsk";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The keys that answer from where the person is; each button shows its own. */
export interface AnswerKeys {
	approve: string;
	decline: string;
}

/**
 * An approval's two answers. Every place that asks draws them here, no on the left and yes on
 * the right, so the hand never meets the other one where it expects this one.
 */
export function AskAnswers({
	busy,
	approve,
	decline,
	keys,
	size,
	className,
}: {
	busy: boolean;
	/** Absent when this ask takes no once-only yes. */
	approve?: {
		label: string;
		run: () => void;
		testId: string;
		icon?: LucideIcon;
		variant?: "primary" | "secondary" | "danger";
		/** What it does, when the label alone is short for it. */
		says?: string;
	};
	decline: {
		label: string;
		run: () => void;
		testId: string;
		/** It takes the words in the box with it, so it leads. */
		leads?: boolean;
	};
	keys?: AnswerKeys;
	size?: "sm";
	className?: string;
}) {
	const Icon = approve?.icon;
	const key = (k: string | undefined) =>
		k && (
			<>
				{" "}
				<Kbd>{k.replace("+", " ")}</Kbd>
			</>
		);
	return (
		<span
			className={cn(
				"ml-auto flex min-w-0 flex-wrap justify-end gap-1.5 max-sm:w-full max-sm:[&>button]:h-11 max-sm:[&>button]:flex-auto max-[280px]:flex-nowrap max-[280px]:[&>button]:min-w-min max-[280px]:[&>button]:px-1.5 max-[280px]:[&>button]:leading-tight max-[280px]:[&>button]:whitespace-normal",
				className,
			)}
			data-ask-answers
		>
			<Button
				variant={decline.leads ? "primary" : "secondary"}
				size={size}
				disabled={busy}
				onClick={decline.run}
				aria-keyshortcuts={keys?.decline}
				data-testid={decline.testId}
			>
				{decline.label}
				{key(keys?.decline)}
			</Button>
			{approve && (
				<Hint
					label={approve.says ?? approve.label}
					when={!!approve.says && approve.says !== approve.label}
				>
					<Button
						variant={approve.variant ?? "primary"}
						size={size}
						className={cn(
							approve.variant === "danger" && "ring-1 ring-current ring-inset",
						)}
						disabled={busy}
						onClick={approve.run}
						aria-keyshortcuts={keys?.approve}
						data-testid={approve.testId}
					>
						{Icon && <Icon aria-hidden className="max-[280px]:hidden" />}
						{approve.label}
						{key(keys?.approve)}
					</Button>
				</Hint>
			)}
		</span>
	);
}
