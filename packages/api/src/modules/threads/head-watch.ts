// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import * as clock from "../../core/clock.js";
import { gitDirOf } from "../investigations/remote-heads.js";

const LOOK_MS = 500;
/** A thread nobody has read for this long is no longer shown anywhere. */
const SHOWN_MS = 30 * 60_000;
const MOST = 50;

interface Watched {
	dirs: readonly string[];
	seen: string;
	readAt: number;
	looking: boolean;
}

/** Where each folder's HEAD points and how far its log has grown: a switch, a commit or a reset moves one. */
async function headsOf(dirs: readonly string[]): Promise<string> {
	const all = await Promise.all(
		dirs.map(async (dir) => {
			const gitDir = await gitDirOf(dir);
			if (!gitDir) return "";
			const [head, log] = await Promise.all([
				readFile(join(gitDir, "HEAD"), "utf8").catch(() => ""),
				stat(join(gitDir, "logs", "HEAD")).catch(() => null),
			]);
			return `${head.trim()} ${log?.size ?? 0}`;
		}),
	);
	return all.join("\n");
}

/**
 * Tells when a shown thread's folders move to another branch or commit. An agent's or a person's
 * own `git` writes no row, so the change stream hears of it only here. It polls two small files:
 * an open folder watch would hold a worktree Windows is asked to delete.
 */
export class HeadWatch {
	private readonly shown = new Map<string, Watched>();
	private timer: ReturnType<typeof clock.setInterval> | undefined;

	constructor(private readonly moved: (thread: string) => void) {}

	/** Call before reading the folders, so a move during the read is still told. */
	async follow(thread: string, dirs: readonly string[]): Promise<void> {
		if (!dirs.length) {
			this.shown.delete(thread);
			return;
		}
		const seen = await headsOf(dirs);
		const was = this.shown.get(thread);
		// This read may be one page's; the others showing the thread still have to hear of the move.
		if (was && was.dirs.join() === dirs.join() && was.seen !== seen)
			this.moved(thread);
		this.shown.delete(thread);
		this.shown.set(thread, {
			dirs,
			seen,
			readAt: clock.now(),
			looking: false,
		});
		if (this.shown.size > MOST)
			this.shown.delete(this.shown.keys().next().value as string);
		this.timer ??= clock.setInterval(() => this.look(), LOOK_MS);
		this.timer.unref();
	}

	stop(): void {
		clock.clearInterval(this.timer);
		this.timer = undefined;
		this.shown.clear();
	}

	private look(): void {
		for (const [thread, w] of this.shown) {
			if (clock.now() - w.readAt > SHOWN_MS) this.shown.delete(thread);
			// An unplugged drive can hold a read for many seconds: one at a time.
			else if (!w.looking) void this.check(thread, w);
		}
		if (!this.shown.size) this.stop();
	}

	private async check(thread: string, w: Watched): Promise<void> {
		w.looking = true;
		const now = await headsOf(w.dirs);
		w.looking = false;
		if (now === w.seen || this.shown.get(thread) !== w) return;
		w.seen = now;
		this.moved(thread);
	}
}
