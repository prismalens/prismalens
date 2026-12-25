// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { SAFE_ENV_ALLOWLIST } from "@prismalens/agent-host";
import {
	ASK_REFUSAL,
	type AskQuestion,
	QUESTION_ASK_TIMEOUT_MS,
	questionTimeoutFrom,
	SECRET_ENV_NAME,
} from "@prismalens/contracts";
import type { OutgoingMessage } from "@prismalens/engine";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { CHECKOUT_BUSY } from "../../infrastructure/dispatch/checkout-lease.js";
import {
	DispatchService,
	FollowUpRefused,
	QUESTION_TIMEOUT_SETTING,
} from "../../infrastructure/dispatch/dispatch.service.js";
import { FOLDER_BUSY } from "../../infrastructure/dispatch/folder-lock.js";
import {
	fromPerson,
	fromSystem,
} from "../../infrastructure/dispatch/message-origin.js";
import {
	ASK_USER,
	AskConflict,
	AskForbidden,
	type ClosedAsk,
} from "../asks/asks.contract.js";
import { AsksService } from "../asks/asks.service.js";
import { CredentialsService } from "../integrations/crypto/credentials.service.js";
import { InvestigationsService } from "./investigations.service.js";

const logger = new Logger({ context: "ToolAsks" });

export const SECRET_REQUEST = "pl_secret_request";
const TERMINAL: ReadonlySet<string> = new Set([
	"completed",
	"failed",
	"cancelled",
]);
/** What the agent's env must keep: the launch floor's names, PrismaLens's own and git's. */
const REFUSED_PREFIXES = ["PRISMALENS_", "GIT_", "GH_"];
const REFUSED_NAMES: ReadonlySet<string> = new Set<string>(SAFE_ENV_ALLOWLIST);

/** Why `name` cannot carry a requested secret; null when it can. */
export function secretNameRefusal(name: string): string | null {
	if (!SECRET_ENV_NAME.test(name))
		return "Name it like an environment variable: capitals, digits and _, starting with a letter, at most 64 characters.";
	if (
		REFUSED_NAMES.has(name) ||
		REFUSED_PREFIXES.some((p) => name.startsWith(p))
	)
		return `${name} is one PrismaLens sets itself; pick another name.`;
	return null;
}

/** What the agent hears when its question closes. */
export function answerText(closed: ClosedAsk): string {
	const { ask } = closed;
	if (closed.outcome === "declined")
		return `The person skipped your question "${ask.title}" (pl_ask_user) and gave no answer. Go on without one.`;
	if (closed.outcome !== "answered" || closed.answer?.kind !== "question")
		return `Your question "${ask.title}" (pl_ask_user) was not answered: ${closed.outcome}. Decide without it, or ask again later.`;
	const lines = (ask.questions ?? []).map((q) => {
		const a =
			closed.answer?.kind === "question"
				? closed.answer.answers[q.id]
				: undefined;
		const picked = (a?.options ?? []).map(
			(id) => q.options.find((o) => o.id === id)?.label ?? id,
		);
		const other = a?.other ? [a.other] : [];
		const said = [...picked, ...other].join("; ") || "no answer";
		return `- ${q.prompt} → ${said}`;
	});
	return `The user answered your question (pl_ask_user):\n${lines.join("\n")}`;
}

@Injectable()
export class ToolAsksService {
	private settlementRevision = 0;
	private readonly pendingFiles = new Map<
		string,
		"waiting" | "admitting" | "blocked"
	>();

	constructor(
		private readonly prisma: PrismaService,
		private readonly asks: AsksService,
		private readonly dispatch: DispatchService,
		private readonly investigations: InvestigationsService,
		private readonly credentials: CredentialsService,
	) {}

	onModuleInit(): void {
		this.dispatch.onRunSettled(async (id, result) => {
			this.settlementRevision++;
			const blocked = [...this.pendingFiles].filter(
				([thread, state]) => thread !== id && state === "blocked",
			);
			if (result.outcome === "succeeded") await this.resumeWithFiles(id);
			else this.pendingFiles.delete(id);
			for (const [thread] of blocked) await this.resumeWithFiles(thread);
		});
	}

	private async resumeWithFiles(threadId: string): Promise<void> {
		const state = this.pendingFiles.get(threadId);
		if (!state || state === "admitting") return;
		this.pendingFiles.set(threadId, "admitting");
		let revision: number;
		do {
			revision = this.settlementRevision;
			const admitted = await this.admitFiles(threadId).catch(
				(error: unknown) => {
					if (
						error instanceof FollowUpRefused &&
						(error.message === FOLDER_BUSY || error.message === CHECKOUT_BUSY)
					)
						return false;
					logger.warn("Could not resume the thread with its secret files.");
					return false;
				},
			);
			if (this.pendingFiles.get(threadId) !== "admitting") return;
			if (admitted) {
				this.pendingFiles.delete(threadId);
				return;
			}
		} while (revision !== this.settlementRevision);
		this.pendingFiles.set(threadId, "blocked");
	}

	private async admitFiles(threadId: string): Promise<boolean> {
		const rows = await this.prisma.secretRequested.findMany({
			where: {
				investigationId: threadId,
				fileDelivery: true,
				consumedAt: null,
				answeredAt: { not: null },
			},
			select: { name: true },
		});
		if (!rows.length) return true;
		const names = rows.map(({ name }) => `$${name}`).join(", ");
		return this.dispatch.resumeInvestigation(
			threadId,
			fromPerson(
				`The user supplied the requested secrets. These variables point to private files for this turn: ${names}. Delete each file immediately after reading it. Never print its contents.`,
			),
			"queue",
			"chat",
		);
	}

	/** Opens a question ask; it returns at once and the answer comes as a message. */
	async question(
		runId: string,
		questions: AskQuestion[],
	): Promise<{ askId: string } | { error: string }> {
		const run = await this.investigations.findById(runId);
		if (!run) return { error: "This run is gone." };
		const timeout = await this.questionTimeout();
		const askId = randomUUID();
		const first = questions[0]?.prompt ?? "A question";
		await this.asks.open(runId, {
			askId,
			kind: "question",
			requiresHost: false,
			source: { kind: "tool", tool: ASK_USER, requestId: askId },
			title: first.slice(0, 500),
			expiresAt: new Date(clock.now() + timeout).toISOString(),
			questions,
		});
		this.deliverOnClose(askId);
		return { askId };
	}

	/** Opens a secret ask: a name and a reason, never a value field. */
	async secret(
		runId: string,
		input: { name: string; reason: string; delivery?: "env" | "file" },
	): Promise<{ requestId: string; name: string } | { error: string }> {
		const refused = secretNameRefusal(input.name);
		if (refused) return { error: refused };
		const run = await this.investigations.findById(runId);
		if (!run) return { error: "This run is gone." };
		const timeout = await this.questionTimeout();
		const requestId = randomUUID();
		await this.prisma.secretRequested.create({
			data: {
				investigationId: runId,
				requestId,
				name: input.name,
				fileDelivery: input.delivery === "file",
			},
		});
		await this.asks.open(runId, {
			askId: requestId,
			kind: "secret",
			requiresHost: true,
			source: { kind: "tool", tool: SECRET_REQUEST, requestId },
			title: input.name,
			detail: input.reason,
			// A request nobody answers closes like a question does, never waiting for good.
			expiresAt: new Date(clock.now() + timeout).toISOString(),
		});
		return { requestId, name: input.name };
	}

	/**
	 * The user's secret, write-only (#1024 spec B): encrypted at rest, the ask closes
	 * `answered`, and nothing that answers, logs or pushes carries the value.
	 */
	async answerSecret(
		threadId: string,
		requestId: string,
		value: string,
		host: boolean,
	): Promise<void> {
		if (!host) throw new AskForbidden(ASK_REFUSAL.secret);
		const row = await this.prisma.secretRequested.findUnique({
			where: { requestId },
		});
		if (!row || row.investigationId !== threadId)
			throw new AskConflict("No such request on this thread.");
		const ask = await this.asks.get(requestId);
		if (!ask || ask.closed)
			throw new AskConflict("This request is no longer waiting.");
		const won = await this.prisma.$transaction(async (tx) => {
			const set = await tx.secretRequested.updateMany({
				where: { requestId, answeredAt: null },
				data: {
					valueEnc: this.credentials.encryptToBase64(value),
					answeredAt: clock.date(),
				},
			});
			if (set.count !== 1) return false;
			// The newest value for a name is the one the run gets.
			const previous = {
				investigationId: threadId,
				name: row.name,
				requestId: { not: requestId },
			};
			await tx.secretRequested.deleteMany({
				where: { ...previous, fileDelivery: false },
			});
			await tx.secretRequested.updateMany({
				where: {
					...previous,
					fileDelivery: true,
					consumedAt: null,
					answeredAt: { not: null },
				},
				data: { consumedAt: clock.date() },
			});
			return true;
		});
		if (!won) throw new AskConflict("This request is no longer waiting.");
		await this.asks.close(requestId, "answered");
		if (row.fileDelivery) {
			// A queued message reuses the old process and cannot set its environment (#1365).
			this.pendingFiles.set(threadId, "waiting");
			const run = await this.investigations.findById(threadId);
			if (!run) this.pendingFiles.delete(threadId);
			else if (TERMINAL.has(run.status) && !run.liveTurn)
				await this.resumeWithFiles(threadId);
			return;
		}
		await this.deliver(
			threadId,
			fromPerson(
				`The user gave the secret you asked for. It is in the environment variable ${row.name} from the next time this session opens; refer to it by that name and never print its value.`,
			),
		).catch((e) =>
			logger.warn(`Could not tell the agent its secret is set: ${String(e)}`),
		);
	}

	/** Settings → Agent → "Questions from agents wait for", else the default. */
	private async questionTimeout(): Promise<number> {
		const set = await this.prisma.setting
			.findUnique({ where: { key: QUESTION_TIMEOUT_SETTING } })
			.then((row) => questionTimeoutFrom(row?.value))
			.catch(() => undefined);
		return set ?? QUESTION_ASK_TIMEOUT_MS;
	}

	private deliverOnClose(askId: string): void {
		this.asks.onClosed(askId, (closed) => {
			const text = answerText(closed);
			// An answer or a skip is the person's word to go on; a question nobody took up is not.
			const answered = closed.outcome === "answered";
			const goesOn = answered || closed.outcome === "declined";
			void this.deliver(
				closed.ask.threadId,
				answered ? fromPerson(text) : fromSystem(text),
				goesOn,
			).catch((e) =>
				logger.warn(`Could not hand the agent its answer: ${String(e)}`),
			);
		});
	}

	/** Queue `said` to a live run, or continue a finished one with it. */
	private async deliver(
		threadId: string,
		said: OutgoingMessage,
		resume = true,
	): Promise<void> {
		const run = await this.investigations.findById(threadId);
		if (!run) return;
		if (!TERMINAL.has(run.status)) {
			const state = await this.dispatch.sendMessage(
				threadId,
				said,
				"queue",
				[],
				undefined,
				randomUUID(),
			);
			if (state && state !== "conflict") return;
			// The run ended between the read and the send: continue it instead.
		}
		if (!resume) return;
		await this.dispatch.resumeInvestigation(threadId, said, "queue", "chat");
	}
}
