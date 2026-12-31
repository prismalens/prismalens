// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const APPLY_TIMEOUT_MS = 10_000;

/** Reads a JSON file, or null while it is absent or half-written. */
async function readJson(path: string): Promise<Record<string, unknown> | null> {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch {
		return null;
	}
}

/**
 * Moves the stack API's wall clock forward by `ms` through the standby preload's
 * skip.json / applied.json protocol, and resolves once the API applied exactly this skip.
 * Only stacks started for the basic-journeys project run that preload (playwright.config.ts).
 */
export async function advanceBasicJourneyClock(
	workspaceDir: string,
	ms: number,
): Promise<void> {
	if (!Number.isInteger(ms) || ms <= 0)
		throw new Error(
			`advanceBasicJourneyClock needs a positive integer ms, got ${ms}`,
		);
	const dir = join(workspaceDir, "sim", "conditions", "standby");
	if (!existsSync(join(dir, "api.pid")))
		throw new Error(
			`No standby clock in ${dir}: run with --project=basic-journeys or PRISMALENS_E2E_BASIC_ONLY=1`,
		);
	const control = join(dir, "skip.json");
	const prior = await readJson(control);
	const seq = (Number(prior?.seq) || 0) + 1;
	const total = (Number(prior?.total ?? prior?.ms ?? 0) || 0) + ms;
	const staging = `${control}.${process.pid}.tmp`;
	await writeFile(staging, JSON.stringify({ seq, ms, total }));
	const until = Date.now() + APPLY_TIMEOUT_MS;
	// A Windows reader can briefly block replacement. Republish the same skip without advancing twice.
	for (;;) {
		try {
			await rename(staging, control);
			break;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (
				process.platform !== "win32" ||
				(code !== "EPERM" && code !== "EBUSY") ||
				Date.now() >= until
			) {
				await rm(staging, { force: true }).catch(() => {});
				throw error;
			}
			await sleep(50);
		}
	}
	const applied = join(dir, "applied.json");
	let last: unknown = null;
	while (Date.now() < until) {
		last = (await readJson(applied))?.seq ?? null;
		if (last === seq) return;
		await sleep(100);
	}
	throw new Error(
		`The API did not apply clock skip seq ${seq} (+${ms} ms) within ${APPLY_TIMEOUT_MS} ms; applied.json seq is ${String(last)}`,
	);
}
