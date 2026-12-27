// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import util from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHostViewSchema } from "@prismalens/wire/schemas";
import { envTokenFor, GitCredential } from "../../agents/harness/git-credential.js";
import { GitFailure } from "../../agents/harness/git-failure.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { CredentialsService } from "./crypto/credentials.service.js";
import {
	GitCredentialAmbiguousError,
	GitCredentialService,
	type GitRepoRef,
} from "./git-credential.service.js";
import { type HostToken, isGitHostTemplate, pickOf, readHostToken } from "./host-token.js";
import { IntegrationsController } from "./integrations.controller.js";
import type { IntegrationsService } from "./integrations.service.js";

// Mock git-spawn so gitConfigRead and spawnGit can be controlled
vi.mock("../../agents/harness/git-spawn.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../agents/harness/git-spawn.js")>();
	return {
		...actual,
		gitConfigRead: vi.fn(),
		spawnGit: vi.fn(),
		effectiveGitUrl: vi.fn(async (url: string) => url),
	};
});

describe("GitCredentialService & host-token (#810)", () => {
	let service: GitCredentialService;
	let mockPrisma: any;
	let credentialsService: CredentialsService;
	let mockIntegrations: any;

	beforeEach(() => {
		mockPrisma = {
			connection: {
				findMany: vi.fn().mockResolvedValue([]),
				findUnique: vi.fn().mockResolvedValue(null),
				update: vi.fn().mockResolvedValue({}),
			},
			repository: {
				findMany: vi.fn().mockResolvedValue([]),
				findUnique: vi.fn().mockResolvedValue(null),
				update: vi.fn().mockResolvedValue({}),
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			},
		};

		const mockConfigService = {
			get: vi.fn().mockReturnValue("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
		};
		credentialsService = new CredentialsService(mockConfigService as any);

		mockIntegrations = {
			recordGitFailure: vi.fn().mockResolvedValue(undefined),
		};

		service = new GitCredentialService(
			mockPrisma as unknown as PrismaService,
			credentialsService,
			mockIntegrations as unknown as IntegrationsService,
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("projectAccess on a project that does not exist is a 404, Project not found", async () => {
		const id = "00000000-0000-4000-8000-000000000000";
		await expect(service.projectAccess(id)).rejects.toMatchObject({
			status: 404,
			message: "Project not found",
		});
		expect(mockPrisma.repository.findUnique).toHaveBeenCalledWith({ where: { id } });
	});

	it("T1: folder -> none, label folder", async () => {
		const ref: GitRepoRef = {
			sourceKind: "folder",
			url: "/home/user/project",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview).toEqual({
			source: "none",
			label: "folder",
			via: "none",
		});

		const cred = await service.resolveForUse(ref);
		expect(cred.display).toEqual({
			source: "none",
			label: "folder",
			via: "none",
		});
	});

	it("T2: scp URL -> machine/ssh, label machine git (ssh keys)", async () => {
		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "git@github.com:org/repo.git",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview).toEqual({
			source: "machine",
			label: "machine git (ssh keys)",
			via: "ssh keys",
		});

		const cred = await service.resolveForUse(ref);
		expect(cred.display).toEqual({
			source: "machine",
			label: "machine git (ssh keys)",
			via: "ssh keys",
		});
	});

	it("T2b: https URL with insteadOf rewriting to ssh -> machine/ssh via effectiveUrl", async () => {
		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.effectiveGitUrl).mockResolvedValueOnce("git@github.com:org/repo.git");

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview).toEqual({
			source: "machine",
			label: "machine git (ssh keys)",
			via: "ssh keys",
		});
	});

	it("T3: pick wins over a helper that answers", async () => {
		const connEnc = credentialsService.encrypt({ token: "ghp_picked" });
		const configEnc = credentialsService.encrypt({ host: "github.com" });
		const pickedConn = {
			id: "conn-picked",
			label: "Picked Token",
			status: "ACTIVE",
			tokenExpiresAt: null,
			lastErrorMessage: null,
			credentialsEnc: connEnc,
			connectionConfigEnc: configEnc,
			integration: {
				templateId: "git-host-token",
				label: "Git host token",
			},
		};

		mockPrisma.connection.findMany.mockResolvedValue([pickedConn]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		// Mock helper answering
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({
			stdout: "!gh auth git-credential",
			stderr: "",
		});

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: "conn-picked",
		};

		const preview = await service.preview(ref);
		expect(preview.source).toBe("connection");
		expect(preview.label).toBe("token Picked Token");
		expect(preview.connectionId).toBe("conn-picked");

		const cred = await service.resolveForUse(ref);
		expect(cred.display.source).toBe("connection");
		expect(cred.display.label).toBe("token Picked Token");
		expect(mockPrisma.connection.update).toHaveBeenCalledWith({
			where: { id: "conn-picked" },
			data: { lastUsedAt: expect.any(Date) },
		});
	});

	it("credential use keeps a pin after a cached URL rewrite is corrected", async () => {
		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: "conn-picked",
		};
		const wrongUrl = "https://other.example/org/repo.git";
		const gitSpawn = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawn.effectiveGitUrl).mockResolvedValueOnce(wrongUrl);
		mockPrisma.connection.findMany.mockResolvedValue([
			{
				id: ref.pick,
				label: "Picked Token",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: "ghp_picked" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
		]);
		mockPrisma.connection.findUnique.mockResolvedValue({ id: ref.pick });
		mockPrisma.repository.findMany.mockResolvedValue([
			{ id: "repo", metadata: JSON.stringify({ credentialConnectionId: ref.pick }) },
		]);

		expect((await service.preview(ref)).connectionId).toBeUndefined();
		vi.mocked(gitSpawn.effectiveGitUrl).mockResolvedValueOnce(ref.url);
		const credential = await service.resolveForUse(ref);

		expect(mockPrisma.repository.updateMany).not.toHaveBeenCalled();
		expect(credential.effectiveUrl).toBe(ref.url);
		expect(credential.display.connectionId).toBe(ref.pick);
	});

	it("T3b: pick on a connection in ERROR -> preview pinned-unusable and resolveForUse throws token-rejected", async () => {
		const connEnc = credentialsService.encrypt({ token: "ghp_err" });
		const configEnc = credentialsService.encrypt({ host: "github.com" });
		const errorConn = {
			id: "conn-err",
			label: "Error Token",
			status: "ERROR",
			tokenExpiresAt: null,
			lastErrorMessage: '{"pl":1,"kind":"token-rejected"}',
			credentialsEnc: connEnc,
			connectionConfigEnc: configEnc,
			integration: {
				templateId: "git-host-token",
				label: "Git host token",
			},
		};

		mockPrisma.connection.findMany.mockResolvedValue([errorConn]);

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: "conn-err",
		};

		const preview = await service.preview(ref);
		expect(preview.problem?.code).toBe("pinned-unusable");
		expect(preview.problem?.message).toContain("Pinned token Error Token is in error: github.com rejected token \"Error Token\". It was revoked or mistyped; replace it.; replace it or set Auto.");

		await expect(service.resolveForUse(ref)).rejects.toThrowError(GitFailure);
		await expect(service.resolveForUse(ref)).rejects.toMatchObject({
			code: "token-rejected",
			action: "replace-token",
		});
	});

	it("T3c: pick on an expired connection -> preview and resolveForUse report expired", async () => {
		const past = new Date(Date.now() - 3600_000);
		const connEnc = credentialsService.encrypt({ token: "ghp_exp" });
		const configEnc = credentialsService.encrypt({ host: "github.com" });
		const expiredConn = {
			id: "conn-exp",
			label: "Expired Picked Token",
			status: "ACTIVE",
			tokenExpiresAt: past,
			lastErrorMessage: null,
			credentialsEnc: connEnc,
			connectionConfigEnc: configEnc,
			integration: {
				templateId: "git-host-token",
				label: "Git host token",
			},
		};

		mockPrisma.connection.findMany.mockResolvedValue([expiredConn]);

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: "conn-exp",
		};

		const preview = await service.preview(ref);
		expect(preview.problem?.code).toBe("pinned-unusable");
		expect(preview.problem?.message).toContain("expired on");

		await expect(service.resolveForUse(ref)).rejects.toMatchObject({
			code: "token-expired",
		});
	});

	it("hosts() lists legacy repositories without their userinfo or query (#938)", async () => {
		mockPrisma.connection.findMany.mockResolvedValue([
			{
				id: "conn-a",
				label: "Token A",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: "ghp_a" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
		]);
		mockPrisma.repository.findMany.mockResolvedValue([
			{ id: "r1", url: "https://u:ghp_SENTINEL938@github.com/acme/api.git?token=QUERY_SENTINEL", metadata: null },
			{ id: "r2", url: "https://u:ghp_SENTINEL938@github.com/acme/web.git", metadata: JSON.stringify({ credentialConnectionId: "conn-a" }) },
		]);
		const hosts = await service.hosts({});
		const shown = JSON.stringify(hosts);
		expect(shown).toContain("https://github.com/acme/api.git");
		expect(shown).toContain("https://github.com/acme/web.git");
		expect(shown).not.toMatch(/SENTINEL/);
	});

	describe("an expired unpinned token falls through (#950)", () => {
		const expiredOnly = () => ({
			id: "conn-exp",
			label: "Expired Token",
			status: "ACTIVE",
			tokenExpiresAt: new Date(Date.now() - 3600_000),
			lastErrorMessage: null,
			credentialsEnc: credentialsService.encrypt({ token: "ghp_exp" }),
			connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
			integration: { templateId: "git-host-token", label: "Git host token" },
		});
		const unpinned: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};
		const expiredFrom = {
			source: "connection",
			label: "token Expired Token",
			code: "token-expired",
		};

		it("to a working env token, recording fallbackFrom", async () => {
			vi.stubEnv("GH_TOKEN", "ghp_env_ok");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([expiredOnly()]);
				const seen: string[] = [];
				const res = await service.withCredential(unpinned, async (cred) => {
					seen.push(cred.display.source);
					return "ok";
				});
				expect(seen).toEqual(["env"]);
				expect(res.credential.fallbackFrom).toEqual(expiredFrom);
				const preview = await service.preview(unpinned);
				expect(preview.source).toBe("env");
				expect(preview.fallbackFrom).toEqual(expiredFrom);
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("past env to public when nothing else holds a credential", async () => {
			vi.stubEnv("GH_TOKEN", "");
			vi.stubEnv("GITHUB_TOKEN", "");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([expiredOnly()]);
				const cred = await service.resolveForUse(unpinned);
				expect(cred.display.source).toBe("none");
				expect(cred.display.fallbackFrom).toEqual(expiredFrom);
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("and when the next credential fails too, the expired token's own failure is what surfaces", async () => {
			vi.stubEnv("GH_TOKEN", "ghp_env_refused");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([expiredOnly()]);
				await expect(
					service.withCredential(unpinned, async () => {
						throw new GitFailure("no-credential", "No credential for github.com.");
					}),
				).rejects.toMatchObject({
					code: "token-expired",
					message: expect.stringMatching(/Token "Expired Token" expired on/),
				});
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("a failure the token cannot explain surfaces as itself, with the expiry kept as fallbackFrom", async () => {
			vi.stubEnv("GH_TOKEN", "ghp_env_ok");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([expiredOnly()]);
				await expect(
					service.withCredential(unpinned, async () => {
						throw new GitFailure("unreachable", "Could not reach github.com.");
					}),
				).rejects.toMatchObject({ code: "unreachable" });
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("a row already marked TOKEN_EXPIRED is passed over with the same reason", async () => {
			vi.stubEnv("GH_TOKEN", "ghp_env_ok");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([
					{ ...expiredOnly(), status: "TOKEN_EXPIRED", tokenExpiresAt: null },
				]);
				const cred = await service.resolveForUse(unpinned);
				expect(cred.display.source).toBe("env");
				expect(cred.display.fallbackFrom).toEqual(expiredFrom);
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("the expiry stays the recorded reason when env is refused and the next credential works", async () => {
			vi.stubEnv("GH_TOKEN", "ghp_env_refused");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([expiredOnly()]);
				const res = await service.withCredential(unpinned, async (cred) => {
					if (cred.display.source === "env")
						throw new GitFailure("token-rejected", "refused");
					return "ok";
				});
				expect(res.credential.source).not.toBe("env");
				expect(res.credential.fallbackFrom).toEqual(expiredFrom);
			} finally {
				vi.unstubAllEnvs();
			}
		});

		it("but a pinned expired token still fails closed with its pin intact", async () => {
			vi.stubEnv("GH_TOKEN", "ghp_env_ok");
			try {
				mockPrisma.connection.findMany.mockResolvedValue([expiredOnly()]);
				const pinned = { ...unpinned, pick: "conn-exp" };
				await expect(service.resolveForUse(pinned)).rejects.toMatchObject({
					code: "token-expired",
				});
				expect(mockPrisma.repository.update).not.toHaveBeenCalled();
			} finally {
				vi.unstubAllEnvs();
			}
		});
	});

	it("T3d: pick on a connection for wrong host or deleted connection clears pick in use mode", async () => {
		mockPrisma.connection.findMany.mockResolvedValue([]);
		mockPrisma.connection.findUnique.mockResolvedValue({ id: "conn-other-host" });
		mockPrisma.repository.findMany.mockResolvedValue([
			{
				id: "repo-1",
				url: "https://github.com/org/repo.git",
				metadata: JSON.stringify({ credentialConnectionId: "conn-other-host" }),
			},
		]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: "conn-other-host",
		};

		const cred = await service.resolveForUse(ref);
		expect(cred.display.source).toBe("none");
		expect(mockPrisma.repository.updateMany).toHaveBeenCalledWith({
			where: {
				id: "repo-1",
				metadata: JSON.stringify({ credentialConnectionId: "conn-other-host" }),
			},
			data: { metadata: "{}" },
		});
	});

	it("T3e: dropping a pick loses to a concurrent script edit, recomputes from it and keeps the script", async () => {
		mockPrisma.connection.findMany.mockResolvedValue([]);
		mockPrisma.connection.findUnique.mockResolvedValue({ id: "conn-other-host" });
		const read = JSON.stringify({ credentialConnectionId: "conn-other-host" });
		const edited = JSON.stringify({
			credentialConnectionId: "conn-other-host",
			scripts: [{ id: "s1", name: "build", command: "pnpm build" }],
		});
		mockPrisma.repository.findMany.mockResolvedValue([{ id: "repo-1", url: "https://github.com/org/repo.git", metadata: read }]);
		// The script edit lands between the read and the write, so the first write matches nothing.
		mockPrisma.repository.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
		mockPrisma.repository.findUnique.mockResolvedValue({ metadata: edited });

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		await service.resolveForUse({
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: "conn-other-host",
		});

		expect(mockPrisma.repository.updateMany).toHaveBeenCalledTimes(2);
		expect(mockPrisma.repository.updateMany).toHaveBeenLastCalledWith({
			where: { id: "repo-1", metadata: edited },
			data: { metadata: JSON.stringify({ scripts: [{ id: "s1", name: "build", command: "pnpm build" }] }) },
		});
	});

	it("T4: helper answers -> label machine git (helper.sh, u) and no password=p in captured output", async () => {
		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) => {
			if (args.includes("credential.helper")) return { stdout: "/usr/local/bin/helper.sh", stderr: "" };
			if (args.includes("credential.useHttpPath")) return { stdout: "true", stderr: "" };
			return { stdout: "", stderr: "" };
		});

		vi.mocked(gitSpawnMod.spawnGit).mockImplementation(async (_args: string[], opts: any) => {
			if (opts?.onStdoutLine) {
				opts.onStdoutLine("username=u");
				opts.onStdoutLine("password=p");
			}
			return { stdout: "", stderr: "" };
		});

		let capturedLogs = "";
		const unhookStdout = vi.spyOn(process.stdout, "write").mockImplementation((str: any) => {
			capturedLogs += String(str);
			return true;
		});
		const unhookStderr = vi.spyOn(process.stderr, "write").mockImplementation((str: any) => {
			capturedLogs += String(str);
			return true;
		});

		try {
			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};

			const preview = await service.preview(ref);
			expect(preview).toEqual({
				source: "machine",
				label: "machine git (helper.sh, u)",
				via: "helper.sh",
			});
			expect(capturedLogs).not.toContain("password=p");
		} finally {
			unhookStdout.mockRestore();
			unhookStderr.mockRestore();
		}
	});

	it("a shell-function helper that embeds a token reaches neither the preview nor the host view (#848)", async () => {
		const fn = '!f() { echo "username=u"; echo "password=SENTINEL-tok"; }; f';
		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) =>
			args.includes("credential.helper") ? { stdout: fn, stderr: "" } : { stdout: "", stderr: "" },
		);
		vi.mocked(gitSpawnMod.spawnGit).mockImplementation(async (_args: string[], opts: any) => {
			opts?.onStdoutLine?.("username=u");
			opts?.onStdoutLine?.("password=p");
			return { stdout: "", stderr: "" };
		});
		mockPrisma.repository.findMany.mockResolvedValue([
			{ id: "r1", url: "https://github.com/org/repo.git", metadata: null },
		]);

		const preview = await service.preview({
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		});
		const hosts = await service.hosts({});

		expect(preview.via).toBe("a custom git credential helper");
		expect(hosts[0]?.machine).toEqual({ helper: "a custom git credential helper" });
		expect(JSON.stringify([preview, hosts])).not.toContain("SENTINEL");
	});

	it("T5: helper answers nothing -> host match", async () => {
		const connEnc = credentialsService.encrypt({ token: "ghp_tok" });
		const configEnc = credentialsService.encrypt({ host: "github.com" });
		const conn = {
			id: "conn-gh-1",
			label: "GitHub Account",
			status: "ACTIVE",
			tokenExpiresAt: null,
			lastErrorMessage: null,
			credentialsEnc: connEnc,
			connectionConfigEnc: configEnc,
			integration: {
				templateId: "git-host-token",
				label: "Git host token",
			},
		};
		mockPrisma.connection.findMany.mockResolvedValue([conn]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview.source).toBe("connection");
		expect(preview.label).toBe("token GitHub Account");
		expect(preview.connectionId).toBe("conn-gh-1");
	});

	it("T5b: helper probe timeout -> preview problem probe-timeout", async () => {
		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) => {
			if (args.includes("credential.helper")) return { stdout: "gh", stderr: "" };
			return { stdout: "", stderr: "" };
		});

		vi.mocked(gitSpawnMod.spawnGit).mockRejectedValueOnce(
			new gitSpawnMod.GitSpawnError("git credential timed out after 5 s", null, "", true),
		);

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview.problem?.code).toBe("probe-timeout");
		expect(preview.problem?.message).toBe("Your machine's git helper did not answer in 5 s.");
	});

	it("T6: two host matches -> ambiguous / GitCredentialAmbiguousError", async () => {
		const conn1Enc = credentialsService.encrypt({ token: "tok1" });
		const conn2Enc = credentialsService.encrypt({ token: "tok2" });
		const configEnc = credentialsService.encrypt({ host: "github.com" });
		mockPrisma.connection.findMany.mockResolvedValue([
			{
				id: "conn-1",
				label: "Token 1",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: conn1Enc,
				connectionConfigEnc: configEnc,
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
			{
				id: "conn-2",
				label: "Token 2",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: conn2Enc,
				connectionConfigEnc: configEnc,
				integration: { templateId: "git-host-token", label: "Git host token" },
			},
		]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview.source).toBe("none");
		expect(preview.label).toBe("no token chosen");
		expect(preview.problem?.code).toBe("ambiguous");
		expect(preview.problem?.candidates).toHaveLength(2);

		await expect(service.resolveForUse(ref)).rejects.toThrowError(GitCredentialAmbiguousError);
	});

	it("T7: nothing matches -> none, label public", async () => {
		mockPrisma.connection.findMany.mockResolvedValue([]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/public-repo.git",
			connectionId: null,
			pick: null,
		};

		const preview = await service.preview(ref);
		expect(preview).toEqual({
			source: "none",
			label: "public",
			via: "none",
		});

		const cred = await service.resolveForUse(ref);
		expect(cred.display).toEqual({
			source: "none",
			label: "public",
			via: "none",
		});
	});

	it("T8: lastUsedAt written by resolveForUse and not by preview", async () => {
		const connEnc = credentialsService.encrypt({ token: "ghp_tok" });
		const configEnc = credentialsService.encrypt({ host: "github.com" });
		const conn = {
			id: "conn-track-use",
			label: "Token Tracking",
			status: "ACTIVE",
			tokenExpiresAt: null,
			lastErrorMessage: null,
			credentialsEnc: connEnc,
			connectionConfigEnc: configEnc,
			integration: {
				templateId: "git-host-token",
				label: "Git host token",
			},
		};
		mockPrisma.connection.findMany.mockResolvedValue([conn]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		const ref: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};

		await service.preview(ref);
		expect(mockPrisma.connection.update).not.toHaveBeenCalled();

		await service.resolveForUse(ref);
		expect(mockPrisma.connection.update).toHaveBeenCalledWith({
			where: { id: "conn-track-use" },
			data: { lastUsedAt: expect.any(Date) },
		});
	});

	it("T8b: apiKey + baseUrl: https://ghe.corp/api/v3 on a github-token row matches ghe.corp and not github.com", async () => {
		const connEnc = credentialsService.encrypt({
			apiKey: "ghe_token",
			baseUrl: "https://ghe.corp/api/v3",
		});
		const conn = {
			id: "conn-ghes",
			label: "GHES Token",
			status: "ACTIVE",
			tokenExpiresAt: null,
			lastErrorMessage: null,
			credentialsEnc: connEnc,
			connectionConfigEnc: null,
			integration: {
				templateId: "github-token",
				label: "GitHub Personal Access Token",
			},
		};
		mockPrisma.connection.findMany.mockResolvedValue([conn]);

		const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
		vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

		// Should NOT match github.com
		const refPublic: GitRepoRef = {
			sourceKind: "url",
			url: "https://github.com/org/repo.git",
			connectionId: null,
			pick: null,
		};
		const previewPublic = await service.preview(refPublic);
		expect(previewPublic.source).toBe("none");
		expect(previewPublic.label).toBe("public");

		// SHOULD match ghe.corp
		const refGhes: GitRepoRef = {
			sourceKind: "url",
			url: "https://ghe.corp/org/repo.git",
			connectionId: null,
			pick: null,
		};
		const previewGhes = await service.preview(refGhes);
		expect(previewGhes.source).toBe("connection");
		expect(previewGhes.label).toBe("token GHES Token");
		expect(previewGhes.connectionId).toBe("conn-ghes");
	});

	it("T8c: fingerprint is HMAC with vault key and serialization never reveals token", async () => {
		const token = "super_secret_pat_value_12345";
		const host = "github.com";

		const vault1 = credentialsService.getVault();
		const fp1 = vault1.hmacHex(`${host}:${token}`).slice(0, 8);

		const otherConfig = {
			get: vi.fn().mockReturnValue("fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"),
		};
		const otherCredsService = new CredentialsService(otherConfig as any);
		const fp2 = otherCredsService.getVault().hmacHex(`${host}:${token}`).slice(0, 8);

		// Two vault keys produce two distinct fingerprints
		expect(fp1).not.toBe(fp2);
		expect(fp1).toHaveLength(8);

		const display = {
			source: "connection" as const,
			label: "token MyPAT",
			via: "git-host-token, fp " + fp1,
			connectionId: "conn-123",
			fingerprint: fp1,
		};
		const cred = new GitCredential(display, token, { host, effectiveUrl: `https://${host}/org/repo` });

		// Check serialization safety
		const str = JSON.stringify(cred);
		expect(str).not.toContain(token);
		expect(str).toContain(fp1);

		const inspected = util.inspect(cred);
		expect(inspected).not.toContain(token);
		expect(inspected).toContain(fp1);

		const spread = { ...cred };
		expect(JSON.stringify(spread)).not.toContain(token);

		const clonedDisplay = structuredClone(cred.display);
		expect(JSON.stringify(clonedDisplay)).not.toContain(token);

		// Auth header contains the basic auth with token
		const header = cred.authHeader(`https://${host}/org/repo`);
		expect(header).toMatch(/^Authorization: Basic /);
	});

	describe("fallback and withCredential", () => {
		it("an unpinned token refused with no-access falls through to the machine's git (#848)", async () => {
			const connEnc = credentialsService.encrypt({ token: "ghp_retry" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			const conn = {
				id: "conn-single",
				label: "Single Token",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: connEnc,
				connectionConfigEnc: configEnc,
				integration: { templateId: "git-host-token", label: "Git host token" },
			};
			mockPrisma.connection.findMany.mockResolvedValue([conn]);

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) => {
				if (args.includes("credential.helper")) return { stdout: "gh", stderr: "" };
				return { stdout: "", stderr: "" };
			});
			vi.mocked(gitSpawnMod.spawnGit).mockImplementation(async (_args: string[], opts: any) => {
				if (opts?.onStdoutLine) {
					opts.onStdoutLine("username=octocat");
					opts.onStdoutLine("password=pass");
				}
				return { stdout: "", stderr: "" };
			});

			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};

			let attempts = 0;
			const fn = async (c: GitCredential) => {
				attempts++;
				if (attempts === 1) {
					expect(c.display.source).toBe("connection");
					throw new GitFailure("no-access", "Token \"Single Token\" can't see org/repo");
				}
				expect(c.display.source).toBe("machine");
				return "success";
			};

			const res = await service.withCredential(ref, fn);
			expect(res.result).toBe("success");
			expect(res.credential.source).toBe("machine");
			expect(res.credential.fallbackFrom).toEqual({
				source: "connection",
				label: "token Single Token",
				code: "no-access",
			});
			expect(attempts).toBe(2);
		});

		it("logs a saved repository URL without its userinfo or query, on fall-through and on a failed preview (#848)", async () => {
			const conn = {
				id: "conn-single",
				label: "Single Token",
				status: "ACTIVE",
				tokenExpiresAt: null,
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: "ghp_retry" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			};
			mockPrisma.connection.findMany.mockResolvedValue([conn]);
			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) =>
				args.includes("credential.helper") ? { stdout: "gh", stderr: "" } : { stdout: "", stderr: "" },
			);
			vi.mocked(gitSpawnMod.spawnGit).mockImplementation(async (_args: string[], opts: any) => {
				opts?.onStdoutLine?.("username=octocat");
				opts?.onStdoutLine?.("password=pass");
				return { stdout: "", stderr: "" };
			});
			const logger = (service as any).logger;
			const lines: string[] = [];
			vi.spyOn(logger, "info").mockImplementation((m: unknown) => void lines.push(String(m)));
			vi.spyOn(logger, "warn").mockImplementation((m: unknown) => void lines.push(String(m)));
			const url = "https://user:sentinel@github.com/org/repo.git?api_key=sentinel";
			let attempts = 0;

			await service.withCredential({ sourceKind: "url", url, connectionId: null, pick: null }, async () => {
				if (++attempts === 1) throw new GitFailure("no-access", "Token can't see org/repo");
				return "ok";
			});
			mockPrisma.connection.findMany.mockRejectedValue(new Error("db down"));
			await service.preview({ sourceKind: "url", url, connectionId: null, pick: null });

			expect(lines.length).toBeGreaterThanOrEqual(2);
			expect(lines.join(" | ")).not.toContain("sentinel");
			expect(lines.join(" | ")).toContain("github.com/org/repo");
		});

		it("withCredential refuses as ambiguous before git runs when two saved tokens match (#848)", async () => {
			const conn1Enc = credentialsService.encrypt({ token: "tok1" });
			const conn2Enc = credentialsService.encrypt({ token: "tok2" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-1",
					label: "Token 1",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: conn1Enc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
				{
					id: "conn-2",
					label: "Token 2",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: conn2Enc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) => {
				if (args.includes("credential.helper")) return { stdout: "gh", stderr: "" };
				return { stdout: "", stderr: "" };
			});
			vi.mocked(gitSpawnMod.spawnGit).mockImplementation(async (_args: string[], opts: any) => {
				if (opts?.onStdoutLine) {
					opts.onStdoutLine("username=octocat");
					opts.onStdoutLine("password=pass");
				}
				return { stdout: "", stderr: "" };
			});

			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};

			const fn = vi.fn(async () => "never");
			await expect(service.withCredential(ref, fn)).rejects.toMatchObject({
				code: "ambiguous",
				action: "pick-credential",
			});
			expect(fn).not.toHaveBeenCalled();
		});

		it("does not retry fallback on SSH machine failures", async () => {
			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "git@github.com:org/repo.git",
				connectionId: null,
				pick: null,
			};

			let attempts = 0;
			await expect(
				service.withCredential(ref, async () => {
					attempts++;
					throw new GitFailure("machine-rejected", "Permission denied (publickey)");
				}),
			).rejects.toThrowError(GitFailure);

			expect(attempts).toBe(1);
		});

		it("records failure when fn throws GitFailure with token-rejected on a connection source", async () => {
			const connEnc = credentialsService.encrypt({ token: "ghp_fail" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-fail",
					label: "Fail Token",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};

			await expect(
				service.withCredential(ref, async () => {
					throw new GitFailure("token-rejected", "Authentication failed for token");
				}),
			).rejects.toThrowError(GitFailure);

			expect(mockIntegrations.recordGitFailure).toHaveBeenCalledWith(
				"conn-fail",
				expect.objectContaining({ code: "token-rejected" }),
			);
		});

		it("records the token's rejection when the fall-through attempt fails too (#848)", async () => {
			const connEnc = credentialsService.encrypt({ token: "ghp_retry_fail" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-retry-fail",
					label: "Retry Fail Token",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) => {
				if (args.includes("credential.helper")) return { stdout: "gh", stderr: "" };
				return { stdout: "", stderr: "" };
			});
			vi.mocked(gitSpawnMod.spawnGit).mockImplementation(async (_args: string[], opts: any) => {
				if (opts?.onStdoutLine) {
					opts.onStdoutLine("username=octocat");
					opts.onStdoutLine("password=pass");
				}
				return { stdout: "", stderr: "" };
			});

			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};

			const tokenErr = new GitFailure("token-rejected", "Token rejected");
			let attempts = 0;
			const thrown = await service
				.withCredential(ref, async () => {
					attempts++;
					if (attempts === 1) throw tokenErr;
					throw new GitFailure("machine-rejected", "Machine also refused");
				})
				.catch((e: unknown) => e);

			expect(attempts).toBe(2);
			expect(thrown).toBe(tokenErr);
			expect(thrown).toMatchObject({
				code: "token-rejected",
				message: "Token rejected",
			});

			expect(mockIntegrations.recordGitFailure).toHaveBeenCalledWith(
				"conn-retry-fail",
				expect.objectContaining({ code: "token-rejected" }),
			);
		});
	});

	describe("candidates and tokenFor", () => {
		it("candidates returns matching tokens for host", async () => {
			const connEnc = credentialsService.encrypt({ token: "t1" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "c-1",
					label: "T1",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const cands = await service.candidates("https://github.com/org/repo.git");
			expect(cands).toHaveLength(1);
			expect(cands[0].connectionId).toBe("c-1");

			const empty = await service.candidates("https://gitlab.com/org/repo.git");
			expect(empty).toHaveLength(0);
		});

		it("tokenFor returns HostToken when connectionId matches host", async () => {
			const connEnc = credentialsService.encrypt({ token: "t1" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "c-1",
					label: "T1",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const tok = await service.tokenFor("https://github.com/org/repo.git", "c-1");
			expect(tok).not.toBeNull();
			expect(tok?.token).toBe("t1");

			const wrongHost = await service.tokenFor("https://gitlab.com/org/repo.git", "c-1");
			expect(wrongHost).toBeNull();
		});
	});

	describe("legacy link preview", () => {
		it("surfaces legacy-link problem when repository was linked to a removed github-app connection", async () => {
			mockPrisma.connection.findMany.mockResolvedValue([]);
			mockPrisma.connection.findUnique.mockResolvedValue({
				integration: { templateId: "github-app" },
			});

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: "conn-legacy-app",
				pick: null,
			};

			const preview = await service.preview(ref);
			expect(preview.problem?.code).toBe("legacy-link");
			expect(preview.problem?.message).toContain("This repository was linked to a removed GitHub App connection");
		});
	});

	describe("host-token unit coverage", () => {
		it("isGitHostTemplate identifies gitHost templates", () => {
			expect(isGitHostTemplate("git-host-token")).toBe(true);
			expect(isGitHostTemplate("github-token")).toBe(true);
			expect(isGitHostTemplate("prometheus")).toBe(false);
			expect(isGitHostTemplate("unknown-template")).toBe(false);
		});

		it("pickOf extracts credentialConnectionId from object, stringified JSON, or null", () => {
			expect(pickOf({ credentialConnectionId: "c-pick" })).toBe("c-pick");
			expect(pickOf(JSON.stringify({ credentialConnectionId: "c-json" }))).toBe("c-json");
			expect(pickOf("invalid-json")).toBeNull();
			expect(pickOf(null)).toBeNull();
			expect(pickOf({})).toBeNull();
			expect(pickOf({ credentialConnectionId: "" })).toBeNull();
		});

		it("readHostToken returns null when template is not gitHost or decryption fails", () => {
			const badTemplateConn: any = {
				id: "c-bad",
				integration: { templateId: "prometheus" },
			};
			expect(readHostToken(badTemplateConn, credentialsService)).toBeNull();

			const decryptFailConn: any = {
				id: "c-fail",
				integration: { templateId: "git-host-token" },
				credentialsEnc: Buffer.from("invalid-encrypted-data"),
			};
			expect(readHostToken(decryptFailConn, credentialsService)).toBeNull();
		});

		it("readHostToken handles github-token baseUrl fallback and missing host/token", () => {
			const noHostConn: any = {
				id: "c-nohost",
				integration: { templateId: "git-host-token", label: "No Host" },
				credentialsEnc: credentialsService.encrypt({ token: "tok" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "" }),
				status: "ACTIVE",
			};
			expect(readHostToken(noHostConn, credentialsService)).toBeNull();

			const noTokenConn: any = {
				id: "c-notok",
				integration: { templateId: "git-host-token", label: "No Tok" },
				credentialsEnc: credentialsService.encrypt({}),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				status: "ACTIVE",
			};
			expect(readHostToken(noTokenConn, credentialsService)).toBeNull();

			// github-token reading baseUrl from config instead of creds
			const configBaseUrlConn: any = {
				id: "c-config-base",
				label: "",
				integration: { templateId: "github-token", label: "Integration Label Fallback" },
				credentialsEnc: credentialsService.encrypt({ apiKey: "secret" }),
				connectionConfigEnc: credentialsService.encrypt({ baseUrl: "https://ghe-config.corp/api/v3" }),
				status: "ACTIVE",
			};
			const res = readHostToken(configBaseUrlConn, credentialsService);
			expect(res).not.toBeNull();
			expect(res?.host).toBe("ghe-config.corp");
			expect(res?.label).toBe("Integration Label Fallback");
		});

		it("withCredential honours AbortSignal when aborted (#848)", async () => {
			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};
			const ac = new AbortController();
			ac.abort(new Error("checkout budget ran out"));
			await expect(
				service.withCredential(ref, async () => "done", ac.signal),
			).rejects.toThrow("checkout budget ran out");
		});

		it("resolveForUse refuses an aborted signal for a folder, and a stop that lands during markUsed (#848)", async () => {
			const folder: GitRepoRef = { sourceKind: "folder", url: "/home/user/project", connectionId: null, pick: null };
			const gone = new AbortController();
			gone.abort(new Error("stopped before start"));
			await expect(service.resolveForUse(folder, gone.signal)).rejects.toThrow("stopped before start");

			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-abort-use",
					label: "Token",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: credentialsService.encrypt({ token: "ghp_tok" }),
					connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);
			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });
			const mid = new AbortController();
			mockPrisma.connection.update.mockImplementationOnce(async () => {
				mid.abort(new Error("stopped during markUsed"));
				return {};
			});
			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};
			await expect(service.resolveForUse(ref, mid.signal)).rejects.toThrow("stopped during markUsed");
		});
	});

	describe("C12 git order: pin, stored token, env, machine git (#848)", () => {
		it("a stored token beats an answering helper (:292)", async () => {
			const connEnc = credentialsService.encrypt({ token: "ghp_stored" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-stored",
					label: "Stored Token",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({
				stdout: "!gh auth git-credential",
				stderr: "",
			});

			const ref: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo.git",
				connectionId: null,
				pick: null,
			};

			const preview = await service.preview(ref);
			expect(preview.source).toBe("connection");
			expect(preview.label).toBe("token Stored Token");

			const cred = await service.resolveForUse(ref);
			expect(cred.display.source).toBe("connection");
			expect(cred.display.label).toBe("token Stored Token");
		});

		it("resolves env GH_TOKEN when no stored token exists", async () => {
			const originalEnv = process.env;
			try {
				process.env = { ...originalEnv, GH_TOKEN: "ghp_env_token_123" };
				delete process.env.GITHUB_TOKEN;

				const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
				vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

				const ref: GitRepoRef = {
					sourceKind: "url",
					url: "https://github.com/org/repo.git",
					connectionId: null,
					pick: null,
				};

				const preview = await service.preview(ref);
				expect(preview.source).toBe("env");
				expect(preview.label).toBe("env GH_TOKEN");
				expect(preview.via).toBe("GH_TOKEN");
				expect((preview as any).envVar).toBe("GH_TOKEN");
				expect((preview as any).fingerprint).toHaveLength(8);

				const cred = await service.resolveForUse(ref);
				expect(cred.display.source).toBe("env");
				expect(cred.authHeader("https://github.com/org/repo.git")).toContain("Basic ");
				expect(cred.authHeader("https://gitlab.com/org/repo.git")).toBeUndefined();
			} finally {
				process.env = originalEnv;
			}
		});

		it("resolves GITHUB_ENTERPRISE_TOKEN with GH_HOST", async () => {
			const originalEnv = process.env;
			try {
				process.env = {
					...originalEnv,
					GH_HOST: "ghe.example.com",
					GITHUB_ENTERPRISE_TOKEN: "ghe_secret_token",
				};
				delete process.env.GH_ENTERPRISE_TOKEN;

				const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
				vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

				const ref: GitRepoRef = {
					sourceKind: "url",
					url: "https://ghe.example.com/org/repo.git",
					connectionId: null,
					pick: null,
				};

				const preview = await service.preview(ref);
				expect(preview.source).toBe("env");
				expect(preview.label).toBe("env GITHUB_ENTERPRISE_TOKEN");
				expect(preview.via).toBe("GITHUB_ENTERPRISE_TOKEN");

				expect(
					envTokenFor("ghe.example.com", {
						GH_HOST: "ghe.example.com",
						GITHUB_ENTERPRISE_TOKEN: "ghe_secret_token",
					}),
				).toEqual({
					variable: "GITHUB_ENTERPRISE_TOKEN",
					token: "ghe_secret_token",
				});
			} finally {
				process.env = originalEnv;
			}
		});

		it("an unpinned fall-through sets fallbackFrom", async () => {
			const originalEnv = process.env;
			try {
				process.env = { ...originalEnv, GH_TOKEN: "ghp_env_fallback" };

				const connEnc = credentialsService.encrypt({ token: "ghp_unpinned" });
				const configEnc = credentialsService.encrypt({ host: "github.com" });
				mockPrisma.connection.findMany.mockResolvedValue([
					{
						id: "conn-unpinned",
						label: "Unpinned Token",
						status: "ACTIVE",
						tokenExpiresAt: null,
						lastErrorMessage: null,
						credentialsEnc: connEnc,
						connectionConfigEnc: configEnc,
						integration: { templateId: "git-host-token", label: "Git host token" },
					},
				]);

				const ref: GitRepoRef = {
					sourceKind: "url",
					url: "https://github.com/org/repo.git",
					connectionId: null,
					pick: null,
				};

				let attempts = 0;
				const res = await service.withCredential(ref, async (cred) => {
					attempts++;
					if (attempts === 1) {
						expect(cred.display.source).toBe("connection");
						throw new GitFailure("no-access", "No access to repo");
					}
					expect(cred.display.source).toBe("env");
					return "ok";
				});

				expect(res.result).toBe("ok");
				expect(res.credential.source).toBe("env");
				expect(res.credential.fallbackFrom).toEqual({
					source: "connection",
					label: "token Unpinned Token",
					code: "no-access",
				});
			} finally {
				process.env = originalEnv;
			}
		});

		it("preservation: a pin beats env", async () => {
			const originalEnv = process.env;
			try {
				process.env = { ...originalEnv, GH_TOKEN: "ghp_env_token" };

				const connEnc = credentialsService.encrypt({ token: "ghp_pinned" });
				const configEnc = credentialsService.encrypt({ host: "github.com" });
				mockPrisma.connection.findMany.mockResolvedValue([
					{
						id: "conn-pinned",
						label: "Pinned Token",
						status: "ACTIVE",
						tokenExpiresAt: null,
						lastErrorMessage: null,
						credentialsEnc: connEnc,
						connectionConfigEnc: configEnc,
						integration: { templateId: "git-host-token", label: "Git host token" },
					},
				]);

				const ref: GitRepoRef = {
					sourceKind: "url",
					url: "https://github.com/org/repo.git",
					connectionId: null,
					pick: "conn-pinned",
				};

				const preview = await service.preview(ref);
				expect(preview.source).toBe("connection");
				expect(preview.label).toBe("token Pinned Token");
				expect(preview.connectionId).toBe("conn-pinned");
			} finally {
				process.env = originalEnv;
			}
		});

		it("preservation: two pinned repos resolve independently", async () => {
			const connAEnc = credentialsService.encrypt({ token: "ghp_a" });
			const connBEnc = credentialsService.encrypt({ token: "ghp_b" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-a",
					label: "Token A",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connAEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
				{
					id: "conn-b",
					label: "Token B",
					status: "ACTIVE",
					tokenExpiresAt: null,
					lastErrorMessage: null,
					credentialsEnc: connBEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			const refA: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo-a.git",
				connectionId: null,
				pick: "conn-a",
			};
			const refB: GitRepoRef = {
				sourceKind: "url",
				url: "https://github.com/org/repo-b.git",
				connectionId: null,
				pick: "conn-b",
			};

			const previewA = await service.preview(refA);
			const previewB = await service.preview(refB);

			expect(previewA.connectionId).toBe("conn-a");
			expect(previewA.label).toBe("token Token A");
			expect(previewB.connectionId).toBe("conn-b");
			expect(previewB.label).toBe("token Token B");
		});

		it("preservation: GH_TOKEN is never used for gitlab.com", async () => {
			const originalEnv = process.env;
			try {
				process.env = { ...originalEnv, GH_TOKEN: "ghp_env_token" };
				delete process.env.GITLAB_TOKEN;

				const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
				vi.mocked(gitSpawnMod.gitConfigRead).mockResolvedValue({ stdout: "", stderr: "" });

				const ref: GitRepoRef = {
					sourceKind: "url",
					url: "https://gitlab.com/org/repo.git",
					connectionId: null,
					pick: null,
				};

				const preview = await service.preview(ref);
				expect(preview.source).not.toBe("env");
				expect(envTokenFor("gitlab.com", { GH_TOKEN: "ghp_env_token" })).toBeNull();
			} finally {
				process.env = originalEnv;
			}
		});
	});

	describe("C16b git hosts API: hosts() and sourcesGitHosts (#848)", () => {
		it("lists git hosts with their order, stored, env, machine, ambiguous, and unpinnedRepos", async () => {
			const past = new Date(Date.now() - 3600_000);
			const connAEnc = credentialsService.encrypt({ token: "ghp_a" });
			const connBEnc = credentialsService.encrypt({ token: "ghp_b" });
			const connCEnc = credentialsService.encrypt({ token: "ghp_c_exp" });
			const configEnc = credentialsService.encrypt({ host: "github.com" });

			const testedTime = new Date("2026-10-24T12:00:00Z");

			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-gh-a",
					label: "Token A",
					status: "ACTIVE",
					tokenExpiresAt: null,
					testedAt: testedTime,
					lastErrorMessage: null,
					credentialsEnc: connAEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
				{
					id: "conn-gh-b",
					label: "Token B",
					status: "ACTIVE",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: null,
					credentialsEnc: connBEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
				{
					id: "conn-gh-exp",
					label: "Token Expired",
					status: "ACTIVE",
					tokenExpiresAt: past,
					testedAt: testedTime,
					lastErrorMessage: null,
					credentialsEnc: connCEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
				{
					id: "conn-gh-revoked",
					label: "Token Revoked",
					status: "REVOKED",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: null,
					credentialsEnc: connAEnc,
					connectionConfigEnc: configEnc,
					integration: { templateId: "git-host-token", label: "Git host token" },
				},
			]);

			mockPrisma.repository.findMany.mockResolvedValue([
				{
					id: "repo-1",
					url: "https://github.com/org/repo1.git",
					metadata: { credentialConnectionId: "conn-gh-a" },
				},
				{
					id: "repo-2",
					url: "https://github.com/org/repo2.git",
					metadata: null,
				},
				{
					id: "repo-3",
					url: "https://github.com/org/repo3.git",
					metadata: { credentialConnectionId: "conn-not-on-host" },
				},
				{
					id: "repo-gl",
					url: "https://gitlab.com/org/gl-repo.git",
					metadata: null,
				},
			]);

			const gitSpawnMod = await import("../../agents/harness/git-spawn.js");
			vi.mocked(gitSpawnMod.gitConfigRead).mockImplementation(async (args: string[]) => {
				if (args.includes("https://github.com/")) {
					return { stdout: "!gh auth git-credential", stderr: "" };
				}
				if (args.includes("https://gitlab.com/")) {
					return { stdout: "!glab auth git-credential", stderr: "" };
				}
				return { stdout: "", stderr: "" };
			});

			const env = {
				GH_TOKEN: "ghp_env_val",
				GITLAB_TOKEN: "glpat_env_val",
			};

			const hosts = await service.hosts(env as any);

			// Schema validation
			expect(hosts).toBeDefined();
			expect(hosts.every((h) => GitHostViewSchema.safeParse(h).success)).toBe(true);

			// Hosts sorted
			expect(hosts.map((h) => h.host)).toEqual(["github.com", "gitlab.com"]);

			const gh = hosts.find((h) => h.host === "github.com")!;
			// Order has pin, stored, env, machine
			expect(gh.order).toEqual(["pin", "stored", "env", "machine"]);
			// Revoked token is omitted from stored
			expect(gh.stored.map((s) => s.connectionId)).toEqual(["conn-gh-a", "conn-gh-b", "conn-gh-exp"]);
			// Expired status mapped to TOKEN_EXPIRED
			expect(gh.stored.find((s) => s.connectionId === "conn-gh-exp")?.status).toBe("TOKEN_EXPIRED");
			// testedAt ISO or null
			expect(gh.stored.find((s) => s.connectionId === "conn-gh-a")?.testedAt).toBe(testedTime.toISOString());
			expect(gh.stored.find((s) => s.connectionId === "conn-gh-b")?.testedAt).toBeNull();
			// pinnedRepos lists repo-1 for conn-gh-a
			expect(gh.stored.find((s) => s.connectionId === "conn-gh-a")?.pinnedRepos).toEqual([
				{ repositoryId: "repo-1", url: "https://github.com/org/repo1.git" },
			]);
			// unpinnedRepos includes unpinned repo-2 and repo-3 whose pick names a token not on this host
			expect(gh.unpinnedRepos).toEqual([
				{ repositoryId: "repo-2", url: "https://github.com/org/repo2.git" },
				{ repositoryId: "repo-3", url: "https://github.com/org/repo3.git" },
			]);
			// ambiguous: true because >1 stored tokens and at least one unpinned repo
			expect(gh.ambiguous).toBe(true);
			// env fingerprint 8 hex
			expect(gh.env).toEqual({
				variable: "GH_TOKEN",
				fingerprint: expect.stringMatching(/^[0-9a-f]{8}$/),
			});
			// machine helper parsed
			expect(gh.machine).toEqual({ helper: "gh" });

			const gl = hosts.find((h) => h.host === "gitlab.com")!;
			expect(gl.order).toEqual(["env", "machine"]);
			expect(gl.stored).toEqual([]);
			expect(gl.ambiguous).toBe(false);
			expect(gl.env).toEqual({
				variable: "GITLAB_TOKEN",
				fingerprint: expect.stringMatching(/^[0-9a-f]{8}$/),
			});
			expect(gl.machine).toEqual({ helper: "glab" });
		});

		it("orders hosts by the code-host registry, GitHub, GitLab, Bitbucket, then every other host by name", async () => {
			const connection = (id: string, host: string) => ({
				id,
				label: id,
				status: "ACTIVE",
				tokenExpiresAt: null,
				testedAt: null,
				lastErrorMessage: null,
				credentialsEnc: credentialsService.encrypt({ token: `tok-${id}` }),
				connectionConfigEnc: credentialsService.encrypt({ host }),
				integration: { templateId: "git-host-token", label: "Git host token" },
			});
			mockPrisma.connection.findMany.mockResolvedValue([
				connection("c-self", "gitlab.example.com"),
				connection("c-bb", "bitbucket.org"),
				connection("c-a", "a.example.com"),
				connection("c-gl", "gitlab.com"),
				connection("c-gh", "github.com"),
			]);
			mockPrisma.repository.findMany.mockResolvedValue([]);

			const hosts = await service.hosts({} as any);

			expect(hosts.map((h) => h.host)).toEqual([
				"github.com",
				"gitlab.com",
				"bitbucket.org",
				"a.example.com",
				"gitlab.example.com",
			]);
		});

		it("IntegrationsController.sourcesGitHosts calls gitCredentials.hosts()", async () => {
			const controller = new IntegrationsController(
				mockIntegrations,
				service,
			);
			const spy = vi.spyOn(service, "hosts").mockResolvedValueOnce([]);
			const orpc = controller.sourcesGitHosts() as any;
			const handler = orpc["~orpc"]?.handler ?? orpc;
			const res = await handler({ context: {} });
			expect(res).toEqual([]);
			expect(spy).toHaveBeenCalled();
		});

		it("readHostToken preserves testedAt date or null", () => {
			const testedAt = new Date("2026-10-24T12:00:00Z");
			const connWithTested: any = {
				id: "c-tested",
				integration: { templateId: "git-host-token", label: "Tested" },
				credentialsEnc: credentialsService.encrypt({ token: "tok" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				status: "ACTIVE",
				testedAt,
			};
			expect(readHostToken(connWithTested, credentialsService)?.testedAt).toEqual(testedAt);

			const connWithoutTested: any = {
				id: "c-untested",
				integration: { templateId: "git-host-token", label: "Untested" },
				credentialsEnc: credentialsService.encrypt({ token: "tok" }),
				connectionConfigEnc: credentialsService.encrypt({ host: "github.com" }),
				status: "ACTIVE",
			};
			expect(readHostToken(connWithoutTested, credentialsService)?.testedAt).toBeNull();
		});
	});
});
