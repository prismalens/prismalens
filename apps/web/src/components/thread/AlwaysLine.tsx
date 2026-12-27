// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Allowance } from "@prismalens/wire";
import { CircleCheck, FolderClosed, Globe, Undo2 } from "lucide-react";
import { useState } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { Press } from "@/components/shared/Press";
import {
	useRemoveAllowance,
	useSetAllowanceEverywhere,
} from "@/lib/api/hooks/use-allowances-orpc";
import { ALWAYS_PLACE, allowanceLine } from "@/lib/ask-lines";
import { cn } from "@/lib/utils";

/** An Always allow answer, while it holds: what it covers, where, and both ways to change that. */
export function AlwaysLine({ allowed }: { allowed: Allowance }) {
	const { mutateAsync: remove } = useRemoveAllowance();
	const { mutateAsync: setEverywhere } = useSetAllowanceEverywhere();
	const { id, everywhere, place } = allowed;
	const [whole, setWhole] = useState(false);
	const words = `Always allowed ${ALWAYS_PLACE[everywhere ? "everywhere" : place.kind]}:`;
	const own = `Only ${ALWAYS_PLACE[place.kind]}`;
	const move = everywhere ? own : "In every project";
	const Move = everywhere ? FolderClosed : Globe;
	const ctx = {
		title: allowed.label,
		own,
		setEverywhere: (to: boolean) => setEverywhere({ id, everywhere: to }),
		undo: () => remove(id),
		facts: { is: { everywhere } },
	};
	return (
		<Surface id="decision.always" ctx={ctx}>
			<li
				className="group/always flex min-w-0 items-start gap-2 text-meta text-text-3"
				data-testid="always-line"
			>
				<CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0" />
				{allowed.kind === "exact" ? (
					<span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
						<span className="shrink-0">{words}</span>{" "}
						<Press
							aria-expanded={whole}
							onClick={() => setWhole((w) => !w)}
							className={cn(
								"min-w-0 rounded-control text-left font-mono text-text-2 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-0!",
								whole
									? "basis-full whitespace-pre-wrap [overflow-wrap:anywhere]"
									: "flex-1 basis-24",
							)}
							data-testid="always-line-command"
						>
							{whole ? (
								allowed.label
							) : (
								<Text
									overflow="truncate"
									told
									className="block pointer-coarse:whitespace-nowrap"
								>
									{allowed.label}
								</Text>
							)}
						</Press>
					</span>
				) : (
					<span className="min-w-0 [overflow-wrap:anywhere]">
						{words}{" "}
						<span className="text-text-2">{allowanceLine(allowed)}</span>
					</span>
				)}
				<span className="-my-1 flex shrink-0 opacity-0 transition-opacity duration-(--dur-fast) group-focus-within/always:opacity-100 group-hover/always:opacity-100 touch:hidden">
					<Hint label={move}>
						<ActionButton
							action="decision.place"
							ctx={ctx}
							variant="text"
							size="icon-sm"
							aria-label={move}
							data-testid="always-line-place"
						>
							<Move aria-hidden />
						</ActionButton>
					</Hint>
					<Hint label="Undo">
						<ActionButton
							action="decision.undo"
							ctx={ctx}
							variant="text"
							size="icon-sm"
							aria-label="Undo"
							data-testid="always-line-undo"
						>
							<Undo2 aria-hidden />
						</ActionButton>
					</Hint>
				</span>
			</li>
		</Surface>
	);
}
