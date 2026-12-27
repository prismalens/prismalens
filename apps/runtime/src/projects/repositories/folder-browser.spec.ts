// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCESS_SCOPE } from "../../host/auth/index.js";
import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browseFolders } from "./folder-browser.js";
import type { RepositoryIconService } from "./repository-icon.service.js";
import { RepositoriesController } from "./repositories.controller.js";
import type { RepositoriesService } from "./repositories.service.js";

let root: string;
beforeEach(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "pl-browse-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const dirLink = (target: string, path: string) =>
	symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");

describe("the host's folder listing (#1020)", () => {
	it("lists folders only: a file's name never comes back", async () => {
		mkdirSync(join(root, "api"));
		mkdirSync(join(root, ".cache"));
		writeFileSync(join(root, "secret-plans.txt"), "x");
		const got = await browseFolders(root);
		expect(got.ok).toBe(true);
		if (!got.ok) return;
		expect(got.entries.map((e) => e.name)).toEqual([".cache", "api"]);
		expect(got.entries.find((e) => e.name === ".cache")?.hidden).toBe(true);
		expect(JSON.stringify(got)).not.toContain("secret-plans");
	});

	it("names a folder stored with a private-use colon by the colon, keeping its real path", async () => {
		mkdirSync(join(root, "C"));
		const got = await browseFolders(root);
		expect(got.ok && got.entries.map((e) => e.name)).toEqual(["C:"]);
		expect(got.ok && got.entries[0]?.path).toBe(join(root, "C"));
	});

	it("never lists or follows a link or junction", async () => {
		const outside = mkdtempSync(join(tmpdir(), "pl-outside-"));
		try {
			mkdirSync(join(outside, "behind-the-link"));
			dirLink(outside, join(root, "door"));
			const got = await browseFolders(root);
			expect(got.ok && got.entries).toEqual([]);
			expect(await browseFolders(join(root, "door"))).toMatchObject({
				ok: false,
				error: "not-folder",
			});
			expect(JSON.stringify(await browseFolders(root))).not.toContain(
				"behind-the-link",
			);
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});

	it("refuses a path that reaches its folder through a linked parent (#1020)", async () => {
		mkdirSync(join(root, "real", "inner"), { recursive: true });
		dirLink(join(root, "real"), join(root, "alias"));
		expect(await browseFolders(join(root, "alias", "inner"))).toMatchObject({
			ok: false,
			error: "link",
		});
		const fine = await browseFolders(join(root, "real", "inner"));
		expect(fine.ok).toBe(true);
	});

	// Only Windows is sure to find a folder by another letter case or an 8.3 short name.
	it.skipIf(process.platform !== "win32")(
		"lists a folder typed in another spelling under the disk's own name",
		async () => {
			mkdirSync(join(root, "Shop", "api"), { recursive: true });
			const got = await browseFolders(join(root, "sHOP"));
			expect(got.ok && [got.path, got.entries.map((e) => e.path)]).toEqual([
				join(root, "Shop"),
				[join(root, "Shop", "api")],
			]);
		},
	);

	it("marks git folders and says when the folder itself is in a repo", async () => {
		mkdirSync(join(root, "shop", ".git"), { recursive: true });
		mkdirSync(join(root, "shop", "api"));
		mkdirSync(join(root, "notes"));
		const top = await browseFolders(root);
		expect(top.ok && top.entries.map((e) => [e.name, e.git])).toEqual([
			["notes", false],
			["shop", true],
		]);
		const inner = await browseFolders(join(root, "shop", "api"));
		expect(inner.ok && inner.git).toBe(true);
		expect(inner.ok && inner.root).toBe(join(root, "shop"));
		const shop = await browseFolders(join(root, "shop"));
		expect(shop.ok && [shop.git, "root" in shop]).toEqual([true, false]);
		expect(inner.ok && inner.parent).toBe(join(root, "shop"));
	});

	it("caps the count and says it was cut", async () => {
		for (const n of ["a", "b", "c", "d"]) mkdirSync(join(root, n));
		const got = await browseFolders(root, { max: 2 });
		expect(got.ok && got.entries.length).toBe(2);
		expect(got.ok && got.truncated).toBe(true);
	});

	it("tells missing, not a folder, not absolute and timeout apart", async () => {
		writeFileSync(join(root, "f"), "x");
		expect(await browseFolders(join(root, "nope"))).toMatchObject({
			ok: false,
			error: "missing",
		});
		expect(await browseFolders(join(root, "f"))).toMatchObject({
			ok: false,
			error: "not-folder",
		});
		expect(await browseFolders("relative/dir")).toMatchObject({
			ok: false,
			error: "not-absolute",
		});
		expect(await browseFolders(root, { readMs: 0 })).toMatchObject({
			ok: false,
			error: "timeout",
		});
	});

	it("null and ~ list the host's home", async () => {
		mkdirSync(join(root, "code"));
		const home = await browseFolders(null, { home: root });
		expect(home.ok && home.path).toBe(root);
		const tilde = await browseFolders("~/code", { home: root });
		expect(tilde.ok && tilde.path).toBe(join(root, "code"));
	});
});

describe("host-only folder routes (#1020)", () => {
	const service = { startGit: vi.fn() };
	const controller = new RepositoriesController(
		service as unknown as RepositoriesService,
		{} as RepositoryIconService,
	);
	// biome-ignore lint/suspicious/noExplicitAny: oRPC handler extraction
	const procs = controller.repositories() as Record<string, any>;
	const device = {
		operator: { device: { scopes: [] } },
	} as unknown as Request;
	const host = {
		operator: { device: { scopes: [ACCESS_SCOPE] } },
	} as unknown as Request;

	it("a paired device gets 403 for the listing and for Start git here", async () => {
		await expect(
			procs.browseFolders["~orpc"].handler({
				input: { path: root },
				context: { request: device },
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			procs.startGit["~orpc"].handler({
				input: { id: "00000000-0000-4000-8000-000000000000" },
				context: { request: device },
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(service.startGit).not.toHaveBeenCalled();
	});

	it("the host's own session lists", async () => {
		mkdirSync(join(root, "api"));
		const got = await procs.browseFolders["~orpc"].handler({
			input: { path: root },
			context: { request: host },
		});
		expect(got.ok && got.entries.map((e: { name: string }) => e.name)).toEqual([
			"api",
		]);
	});

	it("says where the repository holding a listed folder stands", async () => {
		mkdirSync(join(root, "shop", ".git"), { recursive: true });
		writeFileSync(join(root, "shop", ".git", "HEAD"), "ref: refs/heads/dev\n");
		writeFileSync(
			join(root, "shop", ".git", "config"),
			'[remote "origin"]\n\turl = git@github.com:Acme/Shop.git\n',
		);
		mkdirSync(join(root, "shop", "api"));
		const got = await procs.browseFolders["~orpc"].handler({
			input: { path: join(root, "shop", "api") },
			context: { request: host },
		});
		expect(got.root).toBe(join(root, "shop"));
		expect(got.place).toEqual({
			state: "here",
			branch: "dev",
			empty: true,
			remote: {
				host: "github.com",
				name: "Acme/Shop",
				url: "https://github.com/acme/shop",
			},
		});
	});
});
