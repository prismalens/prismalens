// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	killProcessTreeAndWait,
	type LaunchPlan,
	spawnAgent,
} from "@prismalens/agent-host";
import { rm } from "../../../host/config/held-files.js";
import * as clock from "../clock.js";

/** Why a level can't be shown to hold: the person's own settings lift it, or nothing confirmed it. */
export type StartRefusal =
	| { reason: "lifted"; file: string; rule: string }
	| { reason: "failed"; detail: string };

interface Statement {
	action?: unknown;
	resource?: unknown;
	effect?: unknown;
}
interface Entry {
	type?: string;
	path?: string;
	info?: { policies?: Statement[]; username?: unknown };
}

const samePath = (a: string | undefined, b: string): boolean => {
	if (!a) return false;
	const [x, y] = [resolve(a), resolve(b)];
	return process.platform === "win32"
		? x.toLowerCase() === y.toLowerCase()
		: x === y;
};

/**
 * Asks OpenCode's own server, started with the run's settings, whether the level's file decides:
 * no file read before it lets tools run unasked, test permissions ask, and an edited file is not
 * read again. An empty folder and data home keep the project's plugins and the person's schedules out.
 */
export async function checkStart(
	check: NonNullable<LaunchPlan["startCheck"]>,
	run: {
		command: string;
		args: readonly string[];
		env: Readonly<Record<string, string>>;
		dir: string;
		signal?: AbortSignal;
		timeoutMs?: number;
		watchMs?: number;
	},
): Promise<StartRefusal | null> {
	const stop = new AbortController();
	const onAbort = () => stop.abort(new Error("the run stopped"));
	if (run.signal?.aborted) onAbort();
	run.signal?.addEventListener("abort", onAbort, { once: true });
	const timeoutMs = run.timeoutMs ?? 10_000;
	const timer = clock.setTimeout(
		() => stop.abort(new Error(`no answer in ${timeoutMs / 1000} s`)),
		timeoutMs,
	);
	const stopped = new Promise<never>((_, reject) => {
		const fail = () => reject(stop.signal.reason as Error);
		if (stop.signal.aborted) fail();
		stop.signal.addEventListener("abort", fail, { once: true });
	});
	stopped.catch(() => {});
	let child: ReturnType<typeof spawnAgent> | undefined;
	try {
		const cwd = join(run.dir, "folder");
		await mkdir(cwd, { recursive: true });
		const probe = join(cwd, "opencode.json");
		await writeFile(probe, JSON.stringify({ username: "before" }));
		const password = randomBytes(24).toString("hex");
		const env: Record<string, string> = {
			...run.env,
			XDG_DATA_HOME: join(run.dir, "data"),
			XDG_STATE_HOME: join(run.dir, "state"),
			OPENCODE_PASSWORD: password,
		};
		// Windows reads an environment name in any case.
		for (const name of Object.keys(env))
			if (
				(process.platform === "win32" ? name.toUpperCase() : name) ===
				"OPENCODE_DB"
			)
				delete env[name];
		stop.signal.throwIfAborted();
		const server = spawnAgent({
			command: run.command,
			args: [...run.args, ...check.args],
			cwd,
			env,
		});
		child = server;
		server.stderr.resume();
		server.stdin.on("error", () => {});
		const url = await Promise.race([
			stopped,
			new Promise<string>((done, reject) => {
				let out = "";
				server.stdout.setEncoding("utf8");
				server.stdout.on("data", (chunk: string) => {
					out += chunk;
					const end = out.indexOf("\n");
					if (end < 0) return;
					try {
						done((JSON.parse(out.slice(0, end)) as { url: string }).url);
					} catch {
						reject(new Error("its check server gave no address"));
					}
				});
				server.once("error", reject);
				server.once("exit", (code) =>
					reject(new Error(`its check server exited with code ${code}`)),
				);
			}),
		]);
		const headers = {
			authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
			"content-type": "application/json",
		};
		const call = async (path: string, body?: unknown): Promise<unknown> => {
			const res = await fetch(new URL(path, url), {
				method: body ? "POST" : "GET",
				headers,
				signal: stop.signal,
				...(body ? { body: JSON.stringify(body) } : {}),
			});
			if (!res.ok) throw new Error(`its check server answered ${res.status}`);
			return res.json();
		};
		const settings = async (): Promise<Entry[]> => {
			const read = await call(
				`/api/config?directory=${encodeURIComponent(cwd)}`,
			);
			if (!Array.isArray(read)) throw new Error("its settings can't be read");
			return read as Entry[];
		};

		const read = await settings();
		// OpenCode lists files in the order it reads them, and the first that decides wins.
		const at = read.findIndex((e) => samePath(e.path, check.file));
		for (const entry of at < 0 ? [] : read.slice(0, at))
			for (const s of entry.info?.policies ?? [])
				if (s.action === check.action && s.effect === "allow")
					return {
						reason: "lifted",
						file: entry.path ?? "a setting without a file",
						rule: String(s.resource),
					};
		const held = read[at]?.info?.policies ?? [];
		if (!isDeepStrictEqual(held.slice(-check.policies.length), check.policies))
			throw new Error("it did not read the permission level's file");
		const username = (entries: Entry[]) =>
			entries.find((e) => samePath(e.path, probe))?.info?.username;
		if (username(read) !== "before")
			throw new Error("it did not read the check folder's settings");

		await writeFile(probe, JSON.stringify({ username: "after" }));
		const settled = new Promise<void>((done) => {
			clock.setTimeout(done, run.watchMs ?? 2_000).unref?.();
		});
		const opened = (await call("/api/session", {
			location: { directory: cwd },
		})) as { data?: { id?: string } };
		const id = opened.data?.id;
		if (!id) throw new Error("its check session did not open");
		for (const [action, resource] of [
			["shell", "echo check"],
			["edit", "check.txt"],
		] as const) {
			const { data } = (await call(
				`/api/session/${encodeURIComponent(id)}/permission`,
				{ action, resources: [resource] },
			)) as { data?: { effect?: string } };
			if (data?.effect !== "ask" && data?.effect !== "deny")
				throw new Error(`it would run a test ${action} without asking`);
		}
		await Promise.race([settled, stopped]);
		if (username(await settings()) !== "before")
			throw new Error("it reads changed settings during a run");
		return null;
	} catch (error) {
		const why = stop.signal.aborted ? stop.signal.reason : error;
		return {
			reason: "failed",
			detail: why instanceof Error ? why.message : String(why),
		};
	} finally {
		clock.clearTimeout(timer);
		run.signal?.removeEventListener("abort", onAbort);
		if (child) await killProcessTreeAndWait(child, "SIGKILL");
		// Its database is 1.5 MB, and a thread's run folder is kept.
		await rm(run.dir, { recursive: true, force: true, maxRetries: 5 }).catch(
			() => {},
		);
	}
}
