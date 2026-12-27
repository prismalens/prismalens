// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ToolClient,
	ToolClientEvent,
	ToolClientKind,
	ToolClientLimits,
} from "@prismalens/contracts";
import { ACCESS_LEVEL_LABEL } from "@prismalens/contracts";
import { agentFacts } from "@/lib/agent-facts";
import { formatDate } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";

/** An app that is also an agent goes by the agent's name. */
export const kindLabel = (kind: ToolClientKind): string =>
	agentFacts(kind)?.label ?? "Another app";

export const SCOPE_LABEL: Record<ToolClientLimits["scope"], string> = {
	work: "Read, start and reply",
	view: "Read only",
};

export type ProjectNames = ReadonlyMap<string, string>;

/** Null is every project; an empty list is none, never every one. */
export function projectsLine(
	projects: ToolClientLimits["projects"],
	names: ProjectNames,
): string {
	if (!projects) return "All projects";
	if (projects.length === 0) return "No projects";
	const only = projects.length === 1 && names.get(projects[0] as string);
	return (
		only ||
		`${projects.length} ${projects.length === 1 ? "project" : "projects"}`
	);
}

export function limitsLine(limits: ToolClientLimits, names: ProjectNames) {
	const can =
		limits.scope === "view"
			? SCOPE_LABEL.view
			: `Up to ${ACCESS_LEVEL_LABEL[limits.level]}`;
	return `${can} · ${projectsLine(limits.projects, names)}`;
}

/** Why an app is off, with the day where the day says something. */
export function offLine({ offReason, offAt }: ToolClient): string {
	switch (offReason) {
		case "unused":
			return "Not used for 30 days";
		case "token_reused":
			return "Signed out: its sign-in may have been copied";
		case "reset":
			return "Signed out: PrismaLens lost its list of disconnected apps";
		default:
			return offAt ? `Disconnected ${formatDate(offAt)}` : "Disconnected";
	}
}

const DID: Record<ToolClientEvent["what"], string> = {
	connected: "Connected",
	disconnected: "Disconnected",
	limits_changed: "Limits changed",
	read: "Read",
	started: "Started",
	sent: "Sent a message",
	stopped: "Stopped",
	organized: "Organized",
	denied: "Refused",
};

/** A reason newer than this page has no words here, and is left out. */
const WHY: Partial<Record<string, string>> = {
	off: "it was disconnected",
	inside_agent: "an agent PrismaLens started was using it",
	view_only: "it can only read",
	above_level: "above its highest permission",
	some_projects: "it isn't allowed all projects",
	not_found: "no thread it can reach",
	limit_reached: "too many threads",
	too_many_calls: "too many calls",
	not_settleable: "the thread can't be settled now",
	unused: "not used for 30 days",
	token_reused: "its sign-in may have been copied",
	reset: "PrismaLens lost its list of disconnected apps",
};

export function eventLine({ what, reason, count }: ToolClientEvent): string {
	const why = reason ? WHY[reason] : undefined;
	const times = count > 1 ? `, ${count} times` : "";
	return `${DID[what]}${why ? `: ${why}` : ""}${times}`;
}

/** Who did it, where that isn't the app whose page this is. */
export const BY_LABEL: Record<ToolClientEvent["by"], string | null> = {
	app: null,
	person: "You",
	prismalens: "PrismaLens",
};

/** What went wrong with an answer; the code's own refusals say what to do next. */
export function answerError(error: Error | null, page = false): Error | null {
	const data = (
		error as { data?: { reason?: string; triesLeft?: number } } | null
	)?.data;
	if (data?.reason === "code_needed")
		// The page has no code field: its browser is known as the owner's once it is read again.
		return new Error(
			page
				? "Not allowed yet. Press Allow again."
				: "Enter the code shown on the sign-in page.",
		);
	if (data?.reason === "code_wrong")
		return new Error(
			`Wrong code. ${data.triesLeft} ${data.triesLeft === 1 ? "try" : "tries"} left.`,
		);
	return error && new Error(getErrorMessage(error));
}
