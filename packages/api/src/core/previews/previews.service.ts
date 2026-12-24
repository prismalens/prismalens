// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { type PreviewId, previews } from "@prismalens/config/previews";
import type { Preview } from "@prismalens/contracts";
import { Logger } from "@prismalens/logger";
import { liveChanges } from "../live/live-changes.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { type PreviewState, previewKey, readPreview } from "./preview-state.js";

const logger = new Logger({ context: "Previews" });
const ISSUES = "https://github.com/prismalens/prismalens/issues/";

/** What a preview keeps running while it is on: a port, a timer, a watcher. */
export interface PreviewFollower {
	start(): Promise<unknown> | unknown;
	/**
	 * Ends what runs, and what a stop cut short by a quit left behind: also called at each start of
	 * PrismaLens while the preview is off, and after a `start` that failed part-way.
	 */
	stop(): Promise<unknown> | unknown;
}

/** A switch that moved, or was refused, with something a person must know. */
export class PreviewError extends Error {
	constructor(
		readonly code: "NOT_FOUND" | "INTERNAL_SERVER_ERROR",
		message: string,
	) {
		super(message);
	}
}

/**
 * Whether each preview is on: the one answer routes, agent tools, background work and
 * screens follow. A switch that can't be read counts as off.
 */
@Injectable()
export class PreviewsService implements OnApplicationBootstrap {
	private readonly followers = new Map<string, PreviewFollower[]>();
	/** Absent until known: a quit between "off" and `stop` may have left work behind. */
	private readonly work = new Map<string, "running" | "stopped">();
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly prisma: PrismaService) {}

	state(id: PreviewId): Promise<PreviewState> {
		return readPreview(this.prisma, id, (error) =>
			logger.error(`Preview ${id} is off: its switch can't be read`, error),
		);
	}

	async isOn(id: PreviewId): Promise<boolean> {
		return (await this.state(id)) === "on";
	}

	/** Runs `follower` while the preview is on. Call it before the app has started, from a constructor or `onModuleInit`. */
	follow(id: PreviewId, follower: PreviewFollower): void {
		this.followers.set(id, [...(this.followers.get(id) ?? []), follower]);
	}

	/** PrismaLens itself starts whether or not a preview can. */
	async onApplicationBootstrap(): Promise<void> {
		await this.reconcile();
	}

	/** Starts and stops followers to match the switches, after the settings changed under them. */
	reconcile(): Promise<void> {
		return this.next(async () => {
			for (const id of this.followers.keys())
				await this.match(id as PreviewId).catch((error) =>
					logger.error(`Preview ${id} did not start or stop cleanly`, error),
				);
			liveChanges.noteTopic("previews");
		});
	}

	async list(): Promise<Preview[]> {
		return Promise.all(
			previews.list().map(async (p) => {
				const state = await this.state(p.id as PreviewId);
				return {
					id: p.id,
					label: p.label,
					sentence: p.sentence,
					on: state === "on",
					problem: this.problemOf(p.id, state),
					turnedOff: {
						says: p.turnedOff.says,
						stopsWork: p.turnedOff.stopsWork === true,
					},
					issue: p.leaves.tracks.startsWith("#")
						? `${ISSUES}${p.leaves.tracks.slice(1)}`
						: null,
				};
			}),
		);
	}

	private problemOf(id: string, state: PreviewState): Preview["problem"] {
		if (state === "unreadable") return "unreadable";
		if (!this.followers.has(id)) return null;
		const work = this.work.get(id);
		if (state === "on") return work === "running" ? null : "not_started";
		return work === "stopped" ? null : "not_stopped";
	}

	/** On again for one that is on but failed to start tries it again. */
	set(id: string, on: boolean): Promise<Preview[]> {
		return this.next(async () => {
			const preview = previews.get(id);
			if (!preview)
				throw new PreviewError("NOT_FOUND", "There is no such preview.");
			// Saved first: from here every check refuses new work, whatever `stop` does.
			await this.save(id, on);
			try {
				await this.match(id as PreviewId);
			} catch (error) {
				logger.error(`Preview ${id} did not ${on ? "start" : "stop"}`, error);
				if (on) await this.save(id, false);
				throw new PreviewError(
					"INTERNAL_SERVER_ERROR",
					on
						? `${preview.label} couldn't start, so it is off.`
						: `${preview.label} is off, but part of it is still running. Restart PrismaLens to end it.`,
				);
			} finally {
				liveChanges.noteTopic("previews");
			}
			return this.list();
		});
	}

	private async save(id: string, on: boolean): Promise<void> {
		const row = { value: String(on), type: "boolean", category: "previews" };
		await this.prisma.setting.upsert({
			where: { key: previewKey(id) },
			create: { key: previewKey(id), ...row },
			update: row,
		});
	}

	private async match(id: PreviewId): Promise<void> {
		const followers = this.followers.get(id) ?? [];
		const state = await this.state(id);
		if (state === "on") {
			if (this.work.get(id) === "running") return;
			try {
				for (const f of followers) await f.start();
				this.work.set(id, "running");
			} catch (error) {
				await this.stop(id, followers).catch((e) =>
					logger.error(`Preview ${id} did not stop after a failed start`, e),
				);
				throw error;
			}
			return;
		}
		// Not a person's choice, so its running work is left alone; new work is refused all the same.
		if (state === "unreadable") return;
		if (this.work.get(id) !== "stopped") await this.stop(id, followers);
	}

	/** Every follower is stopped even when one fails; a failure leaves it known as not stopped. */
	private async stop(
		id: PreviewId,
		followers: readonly PreviewFollower[],
	): Promise<void> {
		const failed: unknown[] = [];
		for (const f of followers)
			try {
				await f.stop();
			} catch (error) {
				failed.push(error);
			}
		this.work.delete(id);
		if (failed.length)
			throw new AggregateError(failed, `preview ${id} did not stop`);
		this.work.set(id, "stopped");
	}

	/** One switch at a time, in the order they were pressed. */
	private next<T>(work: () => Promise<T>): Promise<T> {
		const done = this.queue.then(work);
		this.queue = done.catch(() => {});
		return done;
	}
}
