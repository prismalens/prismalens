// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectScript } from "@prismalens/wire";
import { useSyncExternalStore } from "react";
import { PlaySign } from "@/components/kit/signs";
import { Hint } from "@/components/shared/Hint";
import { Press } from "@/components/shared/Press";
import { Ring } from "@/components/shared/Ring";
import { Swap } from "@/components/shared/Stay";
import { scriptKey, type TerminalStore } from "@/lib/terminal/store";
import { cn } from "@/lib/utils";
import { SMALL } from "./box/BoxRow";

/** One script in one place (`scriptKey`): whether it runs, and a person's press on it. */
export function useScript(
	store: TerminalStore,
	place: string,
	script: ProjectScript,
) {
	const key = scriptKey(place, script);
	const tab = useSyncExternalStore(
		store.subscribe,
		() => store.scriptTab(key)?.id,
		() => undefined,
	);
	return {
		/** False for a saved command with none for the computer PrismaLens runs on. */
		can: !script.id || script.line !== undefined,
		running: tab !== undefined,
		/** Runs it; while it runs, shows its terminal and starts no second copy. */
		press: () =>
			store.runScript(
				key,
				script.name,
				script.line ?? script.command,
				script.id,
			),
		stop: () => tab !== undefined && store.closeTab(tab),
	};
}

/** Play while it is idle; a ring while it runs, which opens its terminal. */
export function ScriptPlay({
	name,
	run,
	className,
}: {
	name: string;
	run: ReturnType<typeof useScript>;
	className?: string;
}) {
	const says = run.running
		? `${name} runs. Open its terminal`
		: `Run ${name} in a new terminal`;
	return (
		<Hint
			label={run.running ? "Open its terminal" : "Run in a new terminal"}
			side="bottom"
		>
			<Press
				aria-label={says}
				onClick={run.press}
				data-testid="script-play"
				data-is={run.running ? "running" : "idle"}
				className={cn(
					SMALL,
					"w-6 text-text-3 hover:text-text-1 touch:w-9",
					className,
				)}
			>
				<Swap is={run.running ? "running" : "idle"}>
					{run.running ? (
						<Ring className="size-3.5 text-accent" />
					) : (
						<PlaySign aria-hidden className="size-3.5" />
					)}
				</Swap>
			</Press>
		</Hint>
	);
}
