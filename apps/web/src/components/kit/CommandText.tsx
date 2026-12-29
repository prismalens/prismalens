// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Fragment, type ReactNode } from "react";
import { type Paint, shellLang, usePaint } from "@/lib/highlight";
import { useMode } from "@/lib/providers/theme-provider";

/** `-n prod` and `--since 2h`: a flag and its short value, never split across lines. */
export function commandPairs(text: string): { at: number; text: string }[] {
	const words = text.split(/(\s+)/);
	const out: { at: number; text: string }[] = [];
	let at = 0;
	for (let i = 0; i < words.length; i++) {
		const w = words[i] ?? "";
		const gap = words[i + 1];
		const next = words[i + 2];
		const joined =
			/^-{1,2}[\w-]+$/.test(w) && gap === " " && next && !next.startsWith("-")
				? `${w} ${next}`
				: w;
		out.push({ at, text: joined });
		at += joined.length;
		if (joined !== w) i += 2;
	}
	return out;
}

/** `text` from one place to another, in the colours that fall there. */
export function painted(
	text: string,
	paint: readonly Paint[] | null,
	from = 0,
	to = text.length,
): ReactNode {
	if (!paint) return text.slice(from, to);
	const out: ReactNode[] = [];
	let at = from;
	for (const p of paint) {
		if (p.to <= at) continue;
		if (p.from >= to) break;
		const start = Math.max(p.from, at);
		if (start > at) out.push(text.slice(at, start));
		const stop = Math.min(p.to, to);
		out.push(
			<span key={start} style={{ color: p.color }}>
				{text.slice(start, stop)}
			</span>,
		);
		at = stop;
	}
	if (at < to) out.push(text.slice(at, to));
	return out;
}

/**
 * A command in its language's colours, wherever one is shown. Colour is all that arrives late, so
 * nothing moves. It wraps between flag-value pairs (#1101) and copies as written.
 */
export function CommandText({
	text,
	lang = shellLang(text),
	from = 0,
	to = text.length,
}: {
	text: string;
	/** Null leaves it plain: a path, or a call that is no command. */
	lang?: string | null;
	/** Only this part of it, coloured as it is in the whole. */
	from?: number;
	to?: number;
}) {
	const paint = usePaint(text, lang ? { lang } : {}, useMode());
	// Only a pair needs an element; the rest runs together, so a very long command draws fast.
	const out: ReactNode[] = [];
	let at = from;
	for (const p of commandPairs(text.slice(from, to))) {
		if (!/\S\s\S/.test(p.text)) continue;
		const start = from + p.at;
		const stop = start + p.text.length;
		out.push(
			<Fragment key={at}>{painted(text, paint, at, start)}</Fragment>,
			<span key={start} className="inline-block max-w-full whitespace-pre-wrap">
				{painted(text, paint, start, stop)}
			</span>,
		);
		at = stop;
	}
	out.push(<Fragment key={at}>{painted(text, paint, at, to)}</Fragment>);
	return out;
}
