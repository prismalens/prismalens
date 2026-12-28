// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The unused-copy sweep running while `addSource` is still adding a URL, on real git. */
import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { telemetryStub } from "../../../test/factories/index.js";
import { MACHINE_CREDENTIAL, type GitCredential } from "../../agents/harness/git-credential.js";
import { setMirrorLocations, sweepUnusedMirrors } from "../../agents/harness/mirror-location.js";
import { mirrorPathFor, RepoSourceService } from "../../agents/harness/repo-source.service.js";
import { Logger } from "../../host/logger/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import type { GitCredentialService } from "../../integrations/api/git-credential.service.js";
import { RepositoriesService } from "./repositories.service.js";

vi.setConfig({ testTimeout: 30_000 }); // real git clone; 3x the slowest expected case, at least 5 s (#1154)

const URL_ADDED = "https://git.test/remote.git";

const git = (args: string[], cwd: string) =>
	execFileSync("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

let tmp: string;
let restoreHome: () => void;
let mirror: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "pl-add-sweep-"));
	const work = join(tmp, "work");
	git(["init", "-q", "-b", "main", work], tmp);
	writeFileSync(join(work, "a.txt"), "v1");
	git(["add", "a.txt"], work);
	git(["-c", "user.email=t@t.local", "-c", "user.name=T", "commit", "-q", "-m", "init"], work);
	git(["clone", "-q", "--bare", work, join(tmp, "remote.git")], tmp);
	const config = join(tmp, "gitconfig");
	const base = `file://${tmp.replaceAll("\\", "/")}/`;
	git(["config", "--file", config, `url.${base}.insteadOf`, "https://git.test/"], tmp);
	vi.stubEnv("GIT_CONFIG_GLOBAL", config);
	restoreHome = openTestHome(join(tmp, "app")).restore;
	setMirrorLocations(null);
	mirror = mirrorPathFor(URL_ADDED, join(tmp, "app", "repos"));
	vi.spyOn(Logger.prototype, "info").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	setMirrorLocations(null);
	restoreHome();
	vi.unstubAllEnvs();
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

/** A sweep that sees no row for any URL, and whether the copy was on disk before and after it ran. */
async function sweepNow() {
	const before = existsSync(join(mirror, "HEAD"));
	const done = sweepUnusedMirrors(async () => new Set<string>());
	// Not awaited outright: a sweep that waits for the add to finish must not deadlock here.
	await Promise.race([done, nextTurn()]);
	return { before, after: existsSync(join(mirror, "HEAD")), done };
}

/** The real service and git; `validated` and `register` are where a test gets between its steps. */
function service(hooks: { validated?: () => Promise<void>; register: () => Promise<void> }) {
	const tx = {
		repository: {
			findFirst: async () => null,
			findMany: async () => [],
			create: async ({ data }: { data: Record<string, unknown> }) => ({ id: "repo-1", ...data }),
		},
	};
	const prisma = {
		repository: { findFirst: async () => null },
		$transaction: async (fn: (client: typeof tx) => unknown) => {
			await hooks.register();
			return fn(tx);
		},
		get withRemoved() {
			return prisma;
		},
	};
	const credentials = {
		withAccess: async (_ref: unknown, fn: (cred: GitCredential) => Promise<unknown>) => {
			const result = await fn(MACHINE_CREDENTIAL);
			await hooks.validated?.();
			return { result, credential: MACHINE_CREDENTIAL.display };
		},
	};
	return new RepositoriesService(
		prisma as unknown as PrismaService,
		new RepoSourceService(),
		credentials as unknown as GitCredentialService,
		telemetryStub(),
	);
}

describe("sweeping unused copies while a URL is being added", () => {
	it("keeps the copy while the URL is still being validated", async () => {
		let swept: Awaited<ReturnType<typeof sweepNow>> | undefined;
		const added = await service({
			validated: async () => {
				swept = await sweepNow();
			},
			register: async () => {},
		}).addSource({ source: URL_ADDED });
		await swept?.done;

		expect({ before: swept?.before, after: swept?.after }).toEqual({ before: true, after: true });
		expect(added.syncError).toBeNull();
		expect(existsSync(join(mirror, "HEAD"))).toBe(true);
	});

	it("keeps the copy while the row is not yet registered", async () => {
		let swept: Awaited<ReturnType<typeof sweepNow>> | undefined;
		const added = await service({
			register: async () => {
				swept = await sweepNow();
			},
		}).addSource({ source: URL_ADDED });
		await swept?.done;

		expect({ before: swept?.before, after: swept?.after }).toEqual({ before: true, after: true });
		expect(added.url).toBe(URL_ADDED);
		expect(existsSync(join(mirror, "HEAD"))).toBe(true);
	});

	it("lets a later sweep remove the copy after registration fails", async () => {
		const adding = service({
			register: async () => {
				throw new Error("database is locked");
			},
		}).addSource({ source: URL_ADDED });
		await expect(adding).rejects.toThrow("database is locked");
		expect(existsSync(join(mirror, "HEAD"))).toBe(true);

		await sweepUnusedMirrors(async () => new Set<string>());

		expect(existsSync(mirror)).toBe(false);
	});
});
