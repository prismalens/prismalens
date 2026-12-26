// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { shortTime } from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Clamp, estimateLines } from "@/components/kit/Clamp";
import { Mark } from "@/components/kit/Mark";
import { markLook } from "@/components/kit/marks";
import { THREAD_LINES } from "@/lib/fold";
import { cn } from "@/lib/utils";
import { AppName } from "./Author";

const NAME = "font-medium text-text-1";
const NAME_LINK = cn(NAME, "hover:underline");
const PATH_THREAD = /^\/threads\/([\w-]+)$/;

export interface Sender {
	/** Its kind, as `marks.ts` knows the senders. */
	source: string;
	name: string;
	/** The connected app, whose name opens its page. */
	app?: string;
	threadId?: string;
	/** Where else its name leads. */
	link?: string;
}

function SenderLink({ name, app, threadId, link }: Omit<Sender, "source">) {
	if (app)
		return (
			<span className={NAME}>
				<AppName id={app} name={name} />
			</span>
		);
	const id = threadId ?? PATH_THREAD.exec(link ?? "")?.[1];
	if (id)
		return (
			<Link
				to="/threads/$id"
				params={{ id }}
				className={NAME_LINK}
				data-testid="transcript-starter"
			>
				{name}
			</Link>
		);
	if (link)
		return (
			<a href={link} className={NAME_LINK}>
				{name}
			</a>
		);
	return <span className={NAME}>{name}</span>;
}

/**
 * A message its reader did not type, whoever sent it: full width, the sender's icon, its name as
 * the way to it, the time, and three lines of its words.
 */
export function SenderFrame({
	source,
	mark,
	at,
	note,
	text,
	quiet = false,
	failed = false,
	testId = "sender-clamp",
	children,
	...sender
}: Sender & {
	/** In place of the sender's icon, such as a state that needs a look. */
	mark?: ReactNode;
	/** When it came. */
	at?: string;
	/** What there is to say about it, after the name. */
	note?: ReactNode;
	/** Its words, for how long it is; `children` draws them. */
	text: string;
	/** It still waits. */
	quiet?: boolean;
	/** Its note is a cause: it wraps, never cut off. */
	failed?: boolean;
	testId?: string;
	children?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const state = source === "child" ? "thread" : source;
	const locale =
		typeof navigator === "undefined" ? undefined : navigator.language;
	return (
		<>
			<div className="flex min-w-0 items-center gap-2 text-meta">
				{mark ?? (
					<Mark
						id="inbound"
						state={state}
						word={markLook("inbound", state).word ?? source}
					/>
				)}
				<span
					className={cn(
						"min-w-0 text-text-2",
						failed ? "[overflow-wrap:anywhere]" : "truncate",
					)}
				>
					<SenderLink {...sender} />
					{note}
				</span>
				{at && (
					<span className="ml-auto shrink-0 text-text-3 tabular-nums">
						{shortTime(new Date(at), locale)}
					</span>
				)}
			</div>
			{children && (
				<div className="ml-[22px]">
					<Clamp
						lines={THREAD_LINES}
						over={estimateLines(text, 70) > THREAD_LINES}
						open={open}
						onToggle={() => setOpen((o) => !o)}
						testId={testId}
					>
						<div
							dir="auto"
							className={cn(
								"relative pl-3 text-body [overflow-wrap:anywhere]",
								"before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:rounded-full",
								quiet
									? "text-text-2 before:bg-surface-3"
									: "text-text-1 before:bg-surface-4",
							)}
						>
							{children}
						</div>
					</Clamp>
				</div>
			)}
		</>
	);
}
