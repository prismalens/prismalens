// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	authorOf,
	originOf,
	partsOf,
	type SaidMessage,
} from "@prismalens/contracts";
import { markLook } from "@/components/kit/marks";

/** Who sent a message, as a row says it: "You", a thread or job by name, or PrismaLens. */
export function senderName(m: SaidMessage): string {
	const { kind, name } = originOf(m);
	const author = authorOf(m);
	if (m.via?.restart && author === "system") return "PrismaLens";
	if (kind === "person") return "You";
	if (kind === "system") return "PrismaLens";
	const word = markLook("inbound", kind === "child" ? "thread" : kind).word;
	return name || word || (author === "thread" ? "A thread" : "PrismaLens");
}

/** A sender named inside a message: where its words start, and its app when one wrote them. */
export interface MessageSender {
	at: number;
	name: string;
	/** The person's own words: an app may call itself "You", so the name can't say so. */
	you?: true;
	app?: string;
}

/** Who wrote which words of `m`, when a connected app wrote any of them; null for every other message. */
export function appSenders(m: SaidMessage): MessageSender[] | null {
	const parts = m.parts?.length ? m.parts : partsOf(m);
	if (!parts.some((p) => p.origin.kind === "app")) return null;
	const senders: MessageSender[] = [];
	let from = 0;
	let last = "";
	for (const { origin, text } of parts) {
		const at = Math.max(from, m.text.indexOf(text, from));
		from = at + text.length;
		const who = `${origin.kind}:${origin.id ?? origin.name ?? ""}`;
		if (who === last) continue;
		last = who;
		senders.push({
			at,
			name: senderName({ text, origin }),
			...(authorOf({ text, origin }) === "you" ? { you: true } : {}),
			...(origin.kind === "app" && origin.id ? { app: origin.id } : {}),
		});
	}
	return senders;
}
