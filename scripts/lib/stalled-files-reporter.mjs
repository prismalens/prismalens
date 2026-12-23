// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A job ended by its time limit names no test (#1372). When a run goes quiet, this prints the
// files still running, and again for as long as the quiet lasts. It never changes the result.

export const QUIET_MS = 3 * 60_000;

const minutes = (ms) => `${Math.round(ms / 60_000)} min`;

/** What to print about a quiet run: each file a worker still holds, with its unfinished tests. */
export function stallReport({ quietMs, now, total, finished, running }) {
	const head = `No test activity for ${minutes(quietMs)}: ${finished} of ${total} files finished, ${running.length} still running.`;
	return [
		head,
		...running.map(
			(f) =>
				`  ${f.file} (${minutes(now - f.since)}): ${f.tests.length ? f.tests.join("; ") : "no test in progress, so loading, in a hook or closing"}`,
		),
	].join("\n");
}

export class StalledFilesReporter {
	constructor({
		quietMs = QUIET_MS,
		now = () => performance.now(),
		print = console.log,
	} = {}) {
		Object.assign(this, { quietMs, now, print });
	}

	onTestRunStart(specifications) {
		this.total = specifications.length;
		this.finished = 0;
		this.running = new Map();
		this.#active();
		clearInterval(this.timer);
		this.timer = setInterval(() => this.check(), this.quietMs / 6);
		this.timer.unref();
	}

	onTestModuleQueued(module) {
		this.#active();
		this.running.set(module.id, {
			file: module.relativeModuleId ?? module.moduleId,
			since: this.now(),
			tests: new Map(),
		});
	}

	onTestCaseReady(test) {
		this.#active();
		this.running.get(test.module.id)?.tests.set(test.id, test.fullName);
	}

	onTestCaseResult(test) {
		this.#active();
		this.running.get(test.module.id)?.tests.delete(test.id);
	}

	onTestModuleEnd(module) {
		this.#active();
		if (this.running.delete(module.id)) this.finished++;
	}

	onTestRunEnd() {
		clearInterval(this.timer);
	}

	check() {
		const now = this.now();
		if (now - this.printedAt < this.quietMs) return;
		this.printedAt = now;
		this.print(
			stallReport({
				quietMs: now - this.activeAt,
				now,
				total: this.total,
				finished: this.finished,
				running: [...this.running.values()].map((f) => ({
					...f,
					tests: [...f.tests.values()],
				})),
			}),
		);
	}

	#active() {
		this.activeAt = this.printedAt = this.now();
	}
}

/** Adds the reporter beside whichever ones a job names: `--reporter` replaces the config's own list. */
export function stalledFiles(options) {
	return {
		name: "stalled-files",
		configureVitest({ vitest }) {
			const { reporters } = vitest.config;
			if (!reporters.some((r) => r instanceof StalledFilesReporter))
				reporters.push(new StalledFilesReporter(options));
		},
	};
}
