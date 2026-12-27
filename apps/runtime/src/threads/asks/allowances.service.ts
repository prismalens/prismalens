// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
	type Allowance,
	type AskAllowance,
	AskAllowanceSchema,
} from "@prismalens/wire";
import { z } from "zod";
import { shownRepoName } from "../../agents/harness/git-credential.js";
import * as clock from "../../host/clock.js";
import { Logger } from "../../host/logger/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import { DispatchService } from "../dispatch/dispatch.service.js";

const KEY = "ALLOWANCES";
const logger = new Logger({ context: "Allowances" });

const HeldSchema = AskAllowanceSchema.extend({
	id: z.string().uuid(),
	place: z.object({ kind: z.enum(["project", "thread"]), id: z.string() }),
	at: z.string().datetime(),
	everywhere: z.boolean().default(false),
	askId: z.string().uuid().optional(),
});
type Held = z.infer<typeof HeldSchema>;
type Place = Held["place"];
/** An ask answered Always allow, and what that covers. */
interface PendingAllow {
	threadId: string;
	askId: string;
	allow: AskAllowance;
}

const samePlace = (a: Place, b: Place) => a.kind === b.kind && a.id === b.id;

/** Whether it answers an ask raised in this place. */
const countsIn = (a: Held, place: Place | null) =>
	a.everywhere || (!!place && samePlace(a.place, place));

/**
 * What a person always allows, by project, or by thread outside one, or everywhere. PrismaLens answers the
 * agent with it, so it works on every agent and ends the moment it is taken back.
 */
@Injectable()
export class AllowancesService {
	/** What live runs read at each ask; every read and write of the row refreshes it. */
	private held: Held[] = [];
	private line: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly prisma: PrismaService,
		dispatch: DispatchService,
	) {
		dispatch.allowances = (threadId) => this.forThread(threadId);
	}

	/** The thread's standing allowances, read anew at each call. */
	private async forThread(threadId: string): Promise<() => readonly Held[]> {
		const place = await this.placeOf(threadId);
		await this.next(() => this.read());
		return () => this.held.filter((a) => countsIn(a, place));
	}

	/** Remembers it for the ask's project; what comes back undoes only this call. */
	async add({
		threadId,
		askId,
		allow,
	}: PendingAllow): Promise<() => Promise<void>> {
		const nothing = async () => {};
		const place = await this.placeOf(threadId);
		if (!place) return nothing;
		return this.next(async () => {
			const held = await this.read();
			const { kind, rule, label } = allow;
			if (
				held.some(
					(a) => a.kind === kind && a.rule === rule && countsIn(a, place),
				)
			)
				return nothing;
			const id = randomUUID();
			const at = clock.date().toISOString();
			const added = {
				kind,
				rule,
				label,
				id,
				place,
				at,
				everywhere: false,
				askId,
			};
			await this.write([...held, added]);
			return () => this.take(id);
		});
	}

	/** Null when it is no longer held. */
	async setEverywhere(
		id: string,
		everywhere: boolean,
	): Promise<Allowance[] | null> {
		const found = await this.next(async () => {
			const held = await this.read();
			if (!held.some((a) => a.id === id)) return false;
			await this.write(
				held.map((a) => (a.id === id ? { ...a, everywhere } : a)),
			);
			return true;
		});
		return found ? this.list() : null;
	}

	async remove(id: string): Promise<Allowance[]> {
		await this.take(id);
		return this.list();
	}

	/** Newest first; one that counts only in a project or thread now gone is not listed. */
	async list(): Promise<Allowance[]> {
		const held = await this.next(() => this.read());
		const ids = (kind: Place["kind"]) => [
			...new Set(
				held.flatMap((a) => (a.place.kind === kind ? [a.place.id] : [])),
			),
		];
		const [projects, threads] = await Promise.all([
			this.prisma.repository.findMany({
				where: { id: { in: ids("project") }, removedAt: null },
				select: { id: true, sourceKind: true, fullName: true },
			}),
			this.prisma.thread.findMany({
				where: { id: { in: ids("thread") } },
				select: { id: true, title: true },
			}),
		]);
		const names = new Map([
			...projects.map(
				(p) =>
					[`project:${p.id}`, shownRepoName(p.sourceKind, p.fullName)] as const,
			),
			...threads.map((t) => [`thread:${t.id}`, t.title || "Thread"] as const),
		]);
		return held
			.flatMap((a) => {
				const name = names.get(`${a.place.kind}:${a.place.id}`);
				return name === undefined && !a.everywhere
					? []
					: [{ ...a, place: { ...a.place, name: name ?? null } }];
			})
			.reverse();
	}

	private take(id: string): Promise<void> {
		return this.next(async () => {
			const held = await this.read();
			if (held.some((a) => a.id === id))
				await this.write(held.filter((a) => a.id !== id));
		});
	}

	private async placeOf(threadId: string): Promise<Place | null> {
		const row = await this.prisma.thread.findUnique({
			where: { id: threadId },
			select: { repositoryId: true },
		});
		if (!row) return null;
		return row.repositoryId
			? { kind: "project", id: row.repositoryId }
			: { kind: "thread", id: threadId };
	}

	/** One at a time, so two answers never write over each other. */
	private next<T>(job: () => Promise<T>): Promise<T> {
		const run = this.line.then(job, job);
		this.line = run.catch(() => {});
		return run;
	}

	/** An unreadable row allows nothing. A live run may ask mid-read, so `held` changes only once it is known. */
	private async read(): Promise<Held[]> {
		const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
		this.held = row ? this.parsed(row.value) : [];
		return this.held;
	}

	private parsed(value: string): Held[] {
		try {
			return z.array(HeldSchema).parse(JSON.parse(value));
		} catch (error) {
			logger.error("The always-allowed list can't be read", error);
			return [];
		}
	}

	private async write(held: Held[]): Promise<void> {
		const row = {
			value: JSON.stringify(held),
			type: "json",
			category: "permissions",
		};
		await this.prisma.setting.upsert({
			where: { key: KEY },
			create: { key: KEY, ...row },
			update: row,
		});
		this.held = held;
		liveChanges.noteTopic("allowances");
	}
}
