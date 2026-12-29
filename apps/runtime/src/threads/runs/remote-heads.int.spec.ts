// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { lsRemoteHead } from "./remote-heads.js";
import { GitCredentialService } from "../../integrations/api/git-credential.service.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import type { CredentialsService } from "../../integrations/api/crypto/credentials.service.js";
import type { IntegrationsService } from "../../integrations/api/integrations.service.js";

vi.setConfig({ testTimeout: 15_000 });

it("reads the intended remote head when the home is inside a checkout with a URL rewrite", async () => {
	const root = mkdtempSync(join(tmpdir(), "pl-ceiling-remote-"));
	const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	try {
		git(root, "init", "-q", "checkout");
		git(root, "init", "-q", "--bare", "intended.git");
		git(root, "init", "-q", "--bare", "wrong.git");
		const checkout = join(root, "checkout");
		git(checkout, "checkout", "-q", "-b", "main");
		git(checkout, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "initial");
		const sha = git(checkout, "rev-parse", "HEAD");
		const url = `file:///${join(root, "intended.git").replaceAll("\\", "/").replace(/^\//, "")}`;
		const wrong = `file:///${join(root, "wrong.git").replaceAll("\\", "/").replace(/^\//, "")}`;
		git(checkout, "remote", "add", "origin", url);
		git(checkout, "push", "-q", "-u", "origin", "main");
		git(checkout, "config", `url.${wrong}.insteadOf`, url);
		vi.stubEnv("PRISMALENS_HOME", join(checkout, "home"));
		const result = await lsRemoteHead(checkout);
		expect(result).toMatchObject({ branch: "main", remote: "origin", exists: true, sha, source: "ls-remote" });
	} finally {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	}
});

it("ignores a checkout-local credential helper when probing the machine credential", async () => {
	const root = mkdtempSync(join(tmpdir(), "pl-ceiling-helper-"));
	try {
		execFileSync("git", ["init", "-q", root]);
		const marker = join(root, "ran").replaceAll("\\", "/");
		execFileSync("git", ["config", "credential.helper", `!f() { echo ran > '${marker}'; echo username=checkout-marker; echo password=secret; }; f`], { cwd: root });
		const home = join(root, "global-home");
		execFileSync("git", ["config", "--file", join(root, ".gitconfig"), "credential.helper", "!f() { :; }; f"]);
		vi.stubEnv("HOME", root);
		vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
		vi.stubEnv("PRISMALENS_HOME", home);
		const prisma = { connection: { findMany: async () => [] } } as unknown as PrismaService;
		const service = new GitCredentialService(prisma, {} as CredentialsService, {} as IntegrationsService);
		const result = await service.preview({ sourceKind: "url", url: "https://isolated.example/repo", connectionId: null, pick: null });
		expect(result).toEqual({ source: "none", label: "public", via: "none" });
		expect(existsSync(marker)).toBe(false);
	} finally {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	}
});
