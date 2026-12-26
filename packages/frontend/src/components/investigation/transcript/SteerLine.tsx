// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { Hint } from "@/components/shared/Hint";
import { cn } from "@/lib/utils";

/** The line under a message: one height whatever it says, so its message never moves. */
export const UNDER_MESSAGE =
	"flex min-h-7 w-full min-w-0 items-center gap-1 text-meta text-text-3 max-md:min-h-9";

/** Under a message the agent gets while it works: the same line before it has read it and after. */
export function SteerLine({
	word,
	why,
	framed = false,
	children,
}: {
	word: "Sending" | "Steering" | "Steered";
	why?: string;
	/** Someone else's message, in its sender's frame. */
	framed?: boolean;
	children?: ReactNode;
}) {
	return (
		<div className={cn(UNDER_MESSAGE, framed ? "pl-[22px]" : "justify-end")}>
			<Hint label={why ?? word} when={!!why}>
				<span className="px-1" data-testid="steer-line">
					{word}
					{children}
				</span>
			</Hint>
		</div>
	);
}

/** What the line says once the message is in the conversation. */
export const SteeredLine = ({
	wentOn,
	framed,
}: {
	/** Its agent went on after it, which is all that agent can tell. */
	wentOn?: boolean;
	framed?: boolean;
}) => (
	<SteerLine
		word="Steered"
		framed={framed}
		why={
			wentOn
				? "The agent went on working after it got this. It can't say it read it"
				: "The agent read this while it worked"
		}
	/>
);
