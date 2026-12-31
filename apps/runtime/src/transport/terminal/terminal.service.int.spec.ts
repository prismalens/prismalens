// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Which folder a terminal may start in, on a real database and real folders. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test under 200 ms; at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "term-folder-")),
	);
	process.env.PRISMALENS_HOME = path.join(root, "d");
	return { root };
});

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { TerminalService } = await import("./terminal.service.js");

let prisma: InstanceType<typeof PrismaService>;
let terminal: InstanceType<typeof TerminalService>;
const id: Record<string, string> = {};

const folder = (name: string) => {
	const dir = join(env.root, name);
	mkdirSync(dir, { recursive: true });
	return dir;
};

const of = (project: string, member: string | null) =>
	terminal.folderOf({ thread: null, project, member });

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import(
		"../../store/migrator/index.js"
	);
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
	terminal = new TerminalService({} as never, prisma, {} as never);

	const project = async (name: string, sourceKind: string, url: string) => {
		id[name] = (
			await prisma.repository.create({
				data: { sourceKind, url, fullName: name },
			})
		).id;
	};
	const member = async (name: string, of: string, path: string) => {
		const row = await prisma.$transaction((tx) =>
			tx.projectMember.create({
				data: {
					repositoryId: id[of] as string,
					path,
					gitDir: join(path, ".git"),
					destination: name,
					position: 0,
				},
			}),
		);
		id[name] = row.id;
	};
	await project("shop", "folder", folder("shop"));
	await project("other", "folder", folder("other"));
	await project("remote", "url", "https://github.com/acme/remote");
	await member("api", "shop", folder("shop/api"));
	await member("lib", "other", folder("other/lib"));
	await member("gone", "shop", join(env.root, "shop", "gone"));
}, 60_000);

afterAll(async () => {
	await prisma.$disconnect();
	rmSync(env.root, { recursive: true, force: true, maxRetries: 5 });
});

describe("the folder a project's terminal starts in", () => {
	it("is the project's own folder when no repository is named", async () => {
		expect(await of(id.shop as string, null)).toBe(join(env.root, "shop"));
	});

	it("is the named repository's folder", async () => {
		expect(await of(id.shop as string, id.api as string)).toBe(
			join(env.root, "shop/api"),
		);
	});

	it.each([
		["a repository nobody knows", () => "no-such-member"],
		["another project's repository", () => id.lib as string],
		["a repository whose folder is gone", () => id.gone as string],
	])("is nowhere for %s, never the project's own", async (_name, member) => {
		expect(await of(id.shop as string, member())).toBeNull();
	});

	it("is nowhere for a project from a URL", async () => {
		expect(await of(id.remote as string, null)).toBeNull();
	});
});
