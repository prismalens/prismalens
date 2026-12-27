// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Inject, Injectable, Optional } from "@nestjs/common";
import {
	type AgentLimits,
	type HarnessStatus,
	usageWindowState,
} from "@prismalens/wire";
import type { AccountStop } from "@prismalens/wire/config/harness";
import { sanitizeUntrustedLine } from "../../agents/engine/index.js";
import { HarnessService } from "../../agents/harness/harness.service.js";
import { fail, type ToolOutcome } from "../../integrations/harness/index.js";
import { shownFullName } from "../../projects/repositories/serialize-repository.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	USAGE_READ,
	type UsageData,
} from "../../transport/gateway/tools/usage.js";
import type { ThreadCaller } from "./caller.js";
import { levelsUpTo } from "./inside-callers.service.js";
import { said } from "./said.js";
import { at } from "./thread-facts.service.js";

export interface CatalogInput {
	agent?: string;
	query?: string;
}

const PROJECTS_SHOWN = 50;
/** Models one agent's line names; `agent` gives them all. */
const MODELS_SHOWN = 8;
const USAGE_RANGE = "7d";

/** `pl_catalog`: what a start can name, how much room there is, and what each agent has left. */
@Injectable()
export class ThreadCatalog {
	constructor(
		private readonly prisma: PrismaService,
		private readonly harness: HarnessService,
		@Optional() @Inject(USAGE_READ) private readonly usage?: UsageData,
	) {}

	async show(caller: ThreadCaller, input: CatalogInput): Promise<ToolOutcome> {
		const refused = await caller.check("read", null);
		if (refused) return refused;
		const [status, limits] = await Promise.all([
			this.harness.getStatus(),
			// Limits are a help, never a reason to answer nothing.
			this.usage?.limits().catch(() => null) ?? null,
		]);
		const agents = status.harnesses.filter((h) => h.installed);
		const limitOf = (id: string) => limits?.agents.find((a) => a.agent === id);
		if (input.agent) {
			const wanted = input.agent.trim().toLowerCase();
			const agent = agents.find(
				(h) => h.id === wanted || h.label.toLowerCase() === wanted,
			);
			if (!agent)
				return fail(
					"not_found",
					`No agent "${sanitizeUntrustedLine(input.agent)}" is installed here.`,
					`Pass one of: ${agents.map((h) => h.id).join(", ") || "none is installed"}.`,
				);
			const lines = [
				...agentLines(agent, limitOf(agent.id), agent.models.entries.length),
			];
			if (!(await caller.limited?.())) {
				const used = await this.used(agent.id);
				// The app may have been limited to some projects while this was read.
				if (!(await caller.limited?.())) lines.push(used);
			}
			return (await caller.check("read", null)) ?? said(lines.join("\n"));
		}
		const [projects, level, room] = await Promise.all([
			this.projects(caller, input.query),
			caller.level(),
			caller.room(),
		]);
		const chosen = status.selection.runnable ? status.selection.harness : null;
		const lines = [
			...projects,
			"",
			"Agents:",
			...agents.map((h) =>
				[
					...agentLines(h, limitOf(h.id), MODELS_SHOWN),
					...(h.id === chosen ? ["the user's default"] : []),
				].join("; "),
			),
			"",
			`Permission levels you may give a thread: ${levelsUpTo(level).join(", ")}.`,
			room.off
				? "The user turned off starting threads for agents."
				: room.limit === undefined
					? `Threads running: ${room.running}.`
					: `Threads running: ${room.running} of ${room.limit}, so ${Math.max(0, room.limit - room.running)} more may start now.`,
		];
		return (await caller.check("read", null)) ?? said(lines.join("\n"));
	}

	private async projects(
		caller: ThreadCaller,
		query?: string,
	): Promise<string[]> {
		const rows = await this.prisma.repository.findMany({
			where: { AND: [{ removedAt: null }, await caller.projects()] },
			orderBy: { updatedAt: "desc" },
			select: {
				id: true,
				fullName: true,
				url: true,
				sourceKind: true,
				plain: true,
			},
		});
		const words = query?.toLowerCase();
		const named = rows
			.map((r) => ({ ...r, name: sanitizeUntrustedLine(shownFullName(r)) }))
			.filter((r) => !words || r.name.toLowerCase().includes(words));
		if (!named.length)
			return [
				words
					? "No project has that in its name."
					: caller.audience === "inside"
						? "This thread has no project."
						: "No projects.",
			];
		return [
			"Projects:",
			...named
				.slice(0, PROJECTS_SHOWN)
				.map(
					(r) =>
						`- ${r.name}: id ${r.id}${r.plain ? "; a plain folder with no git" : ""}`,
				),
			...(named.length > PROJECTS_SHOWN
				? [`${named.length - PROJECTS_SHOWN} more: narrow with \`query\`.`]
				: []),
		];
	}

	private async used(agent: string): Promise<string> {
		const summary = await this.usage
			?.summary({ range: USAGE_RANGE, agent })
			.catch(() => null);
		if (!summary) return "Token use isn't recorded here.";
		const { turns, tokens } = summary.totals;
		return `Used in the last 7 days: ${turns} turn${turns === 1 ? "" : "s"} in ${summary.threads} thread${summary.threads === 1 ? "" : "s"}; tokens ${Object.entries(
			tokens,
		)
			.map(([kind, n]) => `${kind} ${n}`)
			.join(", ")}.`;
	}
}

function agentLines(
	h: HarnessStatus,
	limits: AgentLimits | undefined,
	models: number,
): string[] {
	const names = h.models.entries.map((m) => m.id);
	const more = names.length - models;
	return [
		`- ${h.id} (${h.label}): ${readyWords(h)}`,
		`models ${names.slice(0, models).join(", ") || "not known yet"}${more > 0 ? ` and ${more} more` : ""}`,
		...(h.checked?.efforts?.length
			? [`efforts ${h.checked.efforts.map((e) => e.id).join(", ")}`]
			: []),
		...limitWords(limits),
	];
}

const STOPPED: Record<AccountStop["mode"], string> = {
	out_of_credit: "out of credit",
	key_rejected: "API key rejected",
	spend_cap: "spend cap reached",
};

function readyWords(h: HarnessStatus): string {
	if (h.off) return "turned off in Settings";
	const stops = h.accountStops ?? [];
	// No provider: the agent has one account, so nothing it runs gets past this.
	if (stops.some((s) => s.provider === null))
		return "its account stopped the last run; the user has to act";
	if (!h.runnable) return "not ready; the user can check it in Settings";
	if (!stops.length) return "ready";
	const stopped = stops.map(
		(s) => `${sanitizeUntrustedLine(s.provider ?? "")} (${STOPPED[s.mode]})`,
	);
	return [
		`ready, except models from ${stopped.join(", ")}`,
		...(h.readiness?.state === "account-stopped"
			? ["its default model is one of these, so name another"]
			: []),
	].join("; ");
}

function limitWords(limits: AgentLimits | undefined): string[] {
	if (!limits?.windows.length) return ["usage limit not known"];
	return limits.windows.map((w) => {
		const name = w.window ?? w.type ?? "usage";
		const used =
			usageWindowState(w) === "full"
				? "used up"
				: w.usedPercent === null
					? "not known"
					: `${Math.round(w.usedPercent)}% used`;
		return `${String(name).replaceAll("_", " ")} limit ${used}${w.resetsAt ? `, resets ${at(new Date(w.resetsAt))}` : ""}`;
	});
}
