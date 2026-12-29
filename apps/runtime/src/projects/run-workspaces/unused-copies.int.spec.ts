// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What checking an unused copy costs, and that neither a start nor a quit waits for it, on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import childProcess, { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MIRROR_TIPS } from "@prismalens/agent-host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMirrorLocations, sweepUnusedMirrors } from "../../agents/harness/mirror-location.js";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { RunWorkspacesService } from "./run-workspaces.service.js";
import { startService, stopService } from "../../../test/support/running.js";

vi.setConfig({ testTimeout: 60_000 }); // a real start of the API; 3x the slowest expected case (#1154)

const HOLD = resolve("src/agents/harness/__fixtures__/hold-copy-check.mjs");
const BRANCHES = 300;

let tmp: string;
let home: string;
let copy: string;
let restoreHome: () => void;

const git = (args: string[], cwd = tmp, input?: string) =>
	execFileSync("git", args, { cwd, input, stdio: ["pipe", "pipe", "pipe"] }).toString().trim();

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const held = () => Number(readFileSync(process.env.PL_HELD_CHECK as string, "utf8"));

/** A copy as an earlier version left it, with no list of the branches it was cloned with; `extra` is on none of its remote's. */
function makeCopy(extra: boolean) {
	mkdirSync(dirname(copy), { recursive: true });
	git(["init", "-q", "--bare", copy]);
	git(["config", "remote.origin.mirror", "true"], copy);
	git(["config", "remote.origin.pushurl", "never-push://prismalens"], copy);
	const tree = git(["mktree"], copy, "");
	const make = (name: string) =>
		git(["-c", "user.name=T", "-c", "user.email=t@t.local", "commit-tree", tree, "-m", name], copy);
	const theirs = [make("one"), make("two")];
	const refs = Array.from({ length: BRANCHES }, (_, i) => `create refs/heads/b${i} ${theirs[i % 2]}`);
	if (extra) refs.push(`create refs/heads/z ${make("mine")}`);
	git(["update-ref", "--stdin"], copy, `${refs.join("\n")}\n`);
	writeFileSync(join(copy, MIRROR_TIPS), theirs.join("\n"));
}

/** Runs `work` and answers how many times git was started. */
async function gitCalls(work: () => Promise<unknown>): Promise<number> {
	const { execFile } = childProcess;
	let calls = 0;
	childProcess.execFile = Object.assign((...args: Parameters<typeof execFile>) => {
		calls++;
		return execFile(...args);
	}, execFile) as typeof execFile;
	syncBuiltinESMExports();
	try {
		await work();
	} finally {
		childProcess.execFile = execFile;
		syncBuiltinESMExports();
	}
	return calls;
}

const sweep = () => sweepUnusedMirrors(async () => new Set<string>());

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-unused-"));
	home = join(tmp, "app");
	copy = join(home, "repos", "git.test", "remote-1.git");
	restoreHome = openTestHome(home).restore;
	setMirrorLocations(null);
	vi.stubEnv("PL_HELD_CHECK", join(tmp, "held.pid"));
});

afterEach(() => {
	vi.restoreAllMocks();
	restoreHome();
	vi.unstubAllEnvs();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe(`an unused copy with ${BRANCHES} branches`, () => {
	it("goes after two git calls when its remote has them all", async () => {
		makeCopy(false);

		expect(await gitCalls(sweep)).toBe(2);

		expect(existsSync(copy)).toBe(false);
	});

	it("stays after two git calls when one of them is only here", async () => {
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		makeCopy(true);

		expect(await gitCalls(sweep)).toBe(2);

		expect(git(["log", "-1", "--format=%s", "z"], copy)).toBe("mine");
		expect(warn.mock.calls).toEqual([
			[`Kept the unused copy ${copy}: it holds a stash or commits its remote does not have`],
		]);
	});

	it("stays when git fails to compare them", async () => {
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		makeCopy(false);
		writeFileSync(join(copy, MIRROR_TIPS), "1".repeat(40));

		await sweep();

		expect(existsSync(join(copy, "HEAD"))).toBe(true);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain(`Could not clear the unused copy ${copy}: `);
	});
});

describe("while git is still looking at an unused copy", () => {
	it.each([
		{ clean: "the clean-up of unused copies", moved: false },
		{ clean: "the hourly clean-up of a former copies folder", moved: true },
	])("a quit stops $clean and leaves the copy", async ({ moved }) => {
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		makeCopy(false);
		const none = { findMany: async () => [], findUnique: async () => null };
		const service = new RunWorkspacesService({
			setting: {
				...none,
				findMany: async () =>
					moved
						? [
								{
									key: "runWorkspace.copies",
									value: JSON.stringify({ location: join(tmp, "copies"), previous: [join(home, "repos")] }),
								},
							]
						: [],
			},
			thread: none,
			repository: none,
			withRemoved: { repository: none },
		} as unknown as PrismaService);
		// Its own copy of the module: `release` undoes the hold, and a cached import would not hold again.
		const { release } = await import(`${pathToFileURL(HOLD).href}?moved=${moved}`);
		try {
			await startService(service);
			const cleaning = moved ? service.sweep() : service.retainFiles();
			await vi.waitFor(() => expect(held()).toBeGreaterThan(0), { timeout: 15_000 });
			expect(alive(held())).toBe(true);

			await stopService(service);
			await cleaning;

			expect(alive(held())).toBe(false);
		} finally {
			release();
			if (existsSync(process.env.PL_HELD_CHECK as string) && alive(held())) process.kill(held());
		}
		expect(existsSync(join(copy, "HEAD"))).toBe(true);
		expect(warn).not.toHaveBeenCalled();
	});

	it("the API says it is ready", async () => {
		makeCopy(false);
		const server = createServer();
		const port = await new Promise<number>((done) =>
			server.listen(0, "127.0.0.1", () => done((server.address() as { port: number }).port)),
		);
		await new Promise((done) => server.close(done));
		const logs = join(tmp, "logs");
		// The api package's `test` script builds dist first, so this starts the current build.
		const child = spawn(process.execPath, ["--import", pathToFileURL(HOLD).href, resolve("dist/src/bootstrap/main.js")], {
			env: {
				...process.env,
				NODE_ENV: "production",
				PRISMALENS_HOME: home,
				PRISMALENS_LOG_FILE_LOCATION: logs,
				PRISMALENS_HOST: "127.0.0.1",
				PRISMALENS_PORT: String(port),
				PRISMALENS_TELEMETRY: "off",
				PRISMALENS_UPDATE_CHECK: "off",
			},
			stdio: ["ignore", "ignore", "pipe"],
			windowsHide: true,
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => (stderr += String(chunk)));
		const exited = new Promise((done) => child.once("exit", done));
		const log = () =>
			existsSync(logs) ? readdirSync(logs).map((f) => readFileSync(join(logs, f), "utf8")).join("") : "";
		try {
			await vi.waitFor(
				() => {
					if (child.exitCode !== null) throw new Error(`The API exited: ${stderr}`);
					expect(held()).toBeGreaterThan(0);
				},
				{ timeout: 40_000, interval: 100 },
			);
			await vi.waitFor(() => expect(log()).toContain("PrismaLens API running on "), {
				timeout: 5_000,
				interval: 100,
			});
			expect(alive(held())).toBe(true);
		} finally {
			child.kill();
			await exited;
			if (existsSync(process.env.PL_HELD_CHECK as string) && alive(held())) process.kill(held());
		}
	});
});
