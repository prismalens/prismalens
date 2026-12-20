// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { authorOf, originOf, type SaidMessage } from "@prismalens/contracts";
import { markLook } from "@/components/kit/marks";

/** Who sent a message, as a row says it: "You", a thread or job by name, or PrismaLens. */
export function senderName(m: SaidMessage): string {
	if (m.via?.restart) return "PrismaLens";
	const { kind, name } = originOf(m);
	if (kind === "person") return "You";
	if (kind === "system") return "PrismaLens";
	const word = markLook("inbound", kind === "child" ? "thread" : kind).word;
	return name || word || (authorOf(m) === "thread" ? "A thread" : "PrismaLens");
}
