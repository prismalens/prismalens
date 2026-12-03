// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BadRequestException } from "@nestjs/common";
import { ACCESS_SCOPE } from "@prismalens/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourcesOverviewSchema } from "@prismalens/contracts/schemas";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import type { GitCredentialService } from "./git-credential.service.js";
import type { HostRepositoriesService } from "./host-repositories.service.js";
import type { IntegrationsService } from "./integrations.service.js";
import { IntegrationsController } from "./integrations.controller.js";
import { QueryFailed } from "./source-query.js";
import { OffOriginError, SourceConfigError } from "./source-request.js";
import { redactAddress, sourceErrorText, sourceProblem, SourcesService } from "./sources.service.js";

vi.mock("./source-request.js", async (importActual) => ({
	...(await importActual<typeof import("./source-request.js")>()),
	sourceRequestFn: vi.fn(),
}));

describe("SourcesService (#848 C17)", () => {
	let service: SourcesService;
	let mockPrisma: any;
	let mockIntegrations: any;
	let mockGitCredentials: any;
	let mockHostRepos: any;

	beforeEach(() => {
		mockPrisma = {
			connection: {
				findMany: vi.fn().mockResolvedValue([]),
				findFirst: vi.fn().mockResolvedValue(null),
				create: vi.fn(),
				update: vi.fn().mockResolvedValue({}),
			},
			integration: {
				findFirst: vi.fn().mockResolvedValue(null),
				create: vi.fn(),
			},
		};

		mockIntegrations = {
			baseUrlOf: vi.fn((c) => c.connectionConfig?.baseUrl ?? "http://prom.example:9090"),
			sourceCredential: vi.fn().mockResolvedValue({ state: "absent" }),
			probeHostToken: vi.fn().mockResolvedValue({ success: true, details: ["ok repo1"] }),
			createConnection: vi.fn().mockResolvedValue({ id: "new-conn-123" }),
			createIntegration: vi.fn().mockResolvedValue({ id: "new-int-123" }),
			findConnectionById: vi.fn().mockResolvedValue(null),
			updateConnection: vi.fn().mockResolvedValue({}),
		};

		mockHostRepos = {
			check: vi.fn().mockResolvedValue({
				ok: true,
				page: { repositories: [], hasMore: false },
			}),
		};

		mockGitCredentials = {
			hosts: vi.fn().mockResolvedValue([]),
			fingerprint: vi.fn().mockReturnValue("12345678"),
			invalidate: vi.fn(),
		};

		service = new SourcesService(
			mockPrisma as unknown as PrismaService,
			mockIntegrations as unknown as IntegrationsService,
			mockGitCredentials as unknown as GitCredentialService,
			mockHostRepos as unknown as HostRepositoriesService,
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("sourceProblem mapping", () => {
		it("maps status and errors to problems per §4 C17 truth table", () => {
			expect(sourceProblem("ACTIVE", null, "stored")).toBeNull();
			expect(sourceProblem("ACTIVE", "some message", "none")).toBeNull();
			expect(sourceProblem("CREDENTIALS_INVALID", null, "stored")).toBe("credential-refused");
			expect(sourceProblem("REFRESH_FAILED", null, "stored")).toBe("credential-refused");
			expect(sourceProblem("TOKEN_EXPIRED", "expired", "stored")).toBeNull();

			// Reach failures
			expect(sourceProblem("ERROR", "fetch failed", "none")).toBe("cant-reach");
			expect(sourceProblem("ERROR", "connect ECONNREFUSED 127.0.0.1:9090", "stored")).toBe("cant-reach");
			expect(sourceProblem("ERROR", "getaddrinfo ENOTFOUND prom.internal", "env")).toBe("cant-reach");
			expect(sourceProblem("ERROR", "request timed out after 5000ms", "none")).toBe("cant-reach");

			// 401 / 403
			expect(sourceProblem("ERROR", "prometheus answered 401 Unauthorized", "none")).toBe("needs-credential");
			expect(sourceProblem("ERROR", "prometheus answered 403 Forbidden", "none")).toBe("needs-credential");
			expect(sourceProblem("ERROR", "prometheus answered 401 Unauthorized", "stored")).toBe("credential-refused");
			expect(sourceProblem("ERROR", "prometheus answered 403 Forbidden", "stored")).toBe("credential-refused");

			// Other ERROR
			expect(sourceProblem("ERROR", "database corrupt", "stored")).toBeNull();
			expect(sourceProblem("ERROR", null, "stored")).toBeNull();
		});
	});

	describe("GET /sources (overview)", () => {
		it("gives credential: env for absent credential with same-origin token, and none for other-port", async () => {
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-same-origin",
					label: "Prom Same Origin",
					status: "ACTIVE",
					tokenExpiresAt: null,
					testedAt: new Date("2026-10-24T10:00:00Z"),
					lastErrorMessage: null,
					integration: { templateId: "prometheus", label: "Prometheus" },
					connectionConfig: { baseUrl: "http://prom.example:9090" },
					serviceMappings: [
						{ isEnabled: true, config: { enabled: true }, service: { id: "s1", name: "svc1" } },
						{ isEnabled: false, config: { enabled: true }, service: { id: "s2", name: "svc2" } },
					],
				},
				{
					id: "conn-other-port",
					label: "Prom Other Port",
					status: "ERROR",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: '{"pl":1,"kind":"reach"}',
					integration: { templateId: "prometheus", label: "Prometheus" },
					connectionConfig: { baseUrl: "http://prom.example:9091" },
					serviceMappings: [],
				},
				{
					id: "conn-stored-override",
					label: "Prom Stored",
					status: "ACTIVE",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: null,
					integration: { templateId: "prometheus", label: "Prometheus" },
					connectionConfig: { baseUrl: "http://prom.example:9090" },
					serviceMappings: [],
				},
			]);

			mockIntegrations.baseUrlOf.mockImplementation((c: any) => c.connectionConfig.baseUrl);
			mockIntegrations.sourceCredential.mockImplementation(async (id: string) => {
				if (id === "conn-stored-override") {
					return { state: "set", ok: true, credential: { kind: "bearer", token: "stored-token" } };
				}
				return { state: "absent" };
			});

			const env = {
				PROMETHEUS_URL: "http://prom.example:9090/subpath",
				PROMETHEUS_TOKEN: "env-secret-token",
			};

			const overview = await service.overview(env);

			expect(overview.sources).toHaveLength(3);
			const [sameOrigin, otherPort, stored] = overview.sources;

			expect(sameOrigin.credential).toBe("env");
			expect(sameOrigin.usedBy).toEqual([{ serviceId: "s1", name: "svc1" }]);
			expect(sameOrigin.alsoInAlertIntake).toBe(true);

			expect(otherPort.credential).toBe("none");
			expect(otherPort.problem).toBe("cant-reach");

			expect(stored.credential).toBe("stored");
			expect(stored.credentialKind).toBe("bearer");
			expect(stored.overridesEnv).toBe("PROMETHEUS_TOKEN");

			expect(SourcesOverviewSchema.safeParse(overview).success).toBe(true);
		});
	});

	describe("a URL with user:pass@ never leaves in a response (#848)", () => {
		it("overview redacts a stored address and its last error", async () => {
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-userinfo",
					label: "Prom",
					status: "ERROR",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: '{"pl":1,"kind":"reach"}',
					connectionConfig: { baseUrl: "https://user:sentinel@prom.example:9090" },
					integration: { templateId: "prometheus", label: "Prometheus" },
					serviceMappings: [],
				},
			]);
			mockIntegrations.baseUrlOf.mockImplementation((c: any) => c.connectionConfig.baseUrl);

			const overview = await service.overview({});

			expect(overview.sources[0]?.address).toBe("https://prom.example:9090");
			expect(overview.sources[0]?.problem).toBe("cant-reach");
			expect(overview.sources[0]?.lastErrorMessage).toBe(
				"Could not reach prom.example:9090: connection refused or host not found",
			);
			expect(JSON.stringify(overview)).not.toContain("sentinel");
		});

		it.each([
			["a single-slash legacy URL", "https:/user:sentinel@prom.example:9090"],
			["a password with a space", "https://user:sen tinel@prom.example:9090"],
			["a password with an @", "https://user:sen@tinel@prom.example:9090"],
			["a query credential", "https://prom.example:9090/?api_key=sentinel"],
			["a fragment credential", "https://prom.example:9090/#sentinel"],
			["slashless userinfo", "https:user:sentinel@prom.example:9090"],
			["a slashless query", "https:prom.example?api_key=sentinel"],
		])("overview redacts %s on the address and in the error text", async (_name, stored) => {
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-legacy",
					label: "Prom",
					status: "ERROR",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: `fetch failed: ${stored}/-/ready (ECONNREFUSED)`,
					connectionConfig: { baseUrl: stored },
					integration: { templateId: "prometheus", label: "Prometheus" },
					serviceMappings: [],
				},
			]);
			mockIntegrations.baseUrlOf.mockImplementation((c: any) => c.connectionConfig.baseUrl);

			const overview = await service.overview({});

			expect(JSON.stringify(overview)).not.toContain("sentinel");
			expect(JSON.stringify(overview)).not.toContain("tinel");
			expect(overview.sources[0]?.address).toMatch(/^https:\/+prom\.example(:9090)?\/?$/);
		});

		it.each([
			["slashless userinfo", "https:user:sentinel@prom.example:9090", "https://prom.example:9090"],
			["slashless query", "https:prom.example?api_key=sentinel", "https://prom.example"],
			["a password with a space", "https://user:sen tinel@prom.example:9090", "https://prom.example:9090"],
			["an @ in the password", "https://user:sen@tinel@prom.example:9090", "https://prom.example:9090"],
		])("redactAddress clears %s", (_name, stored, shown) => {
			expect(redactAddress(stored)).toBe(shown);
		});

		it.each(["//user:sentinel@prom.example", "user:sentinel@prom.example", "not a url sentinel"])(
			"redactAddress never returns an unparseable address: %s",
			(stored) => {
				expect(redactAddress(stored)).toBe("an address PrismaLens cannot show");
			},
		);

		describe("sourceErrorText writes PrismaLens's own sentence (#848)", () => {
			const coded = (code: string) => Object.assign(new Error("connect failed"), { code });
			const caused = (code: string) => new TypeError("fetch failed", { cause: coded(code) });
			const named = (name: string) => Object.assign(new Error("slow"), { name });
			const cases: [string, () => unknown, (host: string) => string][] = [
				["ECONNREFUSED in a fetch cause", () => caused("ECONNREFUSED"), (h) => `Could not reach ${h}: connection refused or host not found`],
				["ENOTFOUND", () => coded("ENOTFOUND"), (h) => `Could not reach ${h}: connection refused or host not found`],
				["EAI_AGAIN in a fetch cause", () => caused("EAI_AGAIN"), (h) => `Could not reach ${h}: connection refused or host not found`],
				["a bare fetch failed", () => new TypeError("fetch failed"), (h) => `Could not reach ${h}: connection refused or host not found`],
				["AbortError", () => named("AbortError"), (h) => `Could not reach ${h}: no answer in time`],
				["TimeoutError", () => named("TimeoutError"), (h) => `Could not reach ${h}: no answer in time`],
				["ETIMEDOUT in a fetch cause", () => caused("ETIMEDOUT"), (h) => `Could not reach ${h}: no answer in time`],
				["CERT_HAS_EXPIRED", () => caused("CERT_HAS_EXPIRED"), (h) => `Could not reach ${h}: its TLS certificate was not accepted`],
				["UNABLE_TO_VERIFY_LEAF_SIGNATURE", () => coded("UNABLE_TO_VERIFY_LEAF_SIGNATURE"), (h) => `Could not reach ${h}: its TLS certificate was not accepted`],
				["a redirect off the origin", () => new OffOriginError("https://x.example"), (h) => `Could not reach ${h}: it redirected elsewhere, which PrismaLens does not follow`],
				["an unusable credential", () => new SourceConfigError("secret words"), (h) => `Could not use the saved credential for ${h}`],
				["an HTTP status on the error", () => Object.assign(new Error("x"), { status: 503 }), (h) => `The source at ${h} answered 503`],
				["a QueryFailed HTTP status", () => new QueryFailed("the source answered HTTP 404"), (h) => `The source at ${h} answered 404`],
				["a JSON parse error", () => new SyntaxError("Unexpected token <"), (h) => `The source at ${h} sent a response this kind of source does not give`],
				["a schema error", () => named("ZodError"), (h) => `The source at ${h} sent a response this kind of source does not give`],
			];
			const hosts: [string, string, string][] = [
				["an IPv4 host", "http://10.0.0.5", "10.0.0.5"],
				["a host with a port", "https://user:pw@prom.example:9090/x?k=v", "prom.example:9090"],
				["an IPv6 host", "https://[::1]:9090", "[::1]:9090"],
			];
			for (const [hostName, address, host] of hosts)
				it.each(cases)(`${hostName}: %s`, (_signal, make, text) => {
					expect(sourceErrorText(make(), address)).toBe(text(host));
				});

			it("an error with no known signal reads the check failed, whatever its message says", () => {
				expect(sourceErrorText(new Error("sentinel"), "http://prom.example")).toBe("the check failed");
				expect(sourceErrorText("sentinel", "http://prom.example")).toBe("the check failed");
			});

			it("an address that does not parse is named as one PrismaLens cannot show", () => {
				expect(sourceErrorText(coded("ECONNREFUSED"), "not a url sentinel")).toBe(
					"Could not reach an address PrismaLens cannot show: connection refused or host not found",
				);
			});
		});

		it.each([
			["newline-split userinfo", "fetch failed: https://user:\nsentinel\n@prom.example/-/ready"],
			["two URLs in one token", "a,https://user:sentinel@other.example/b"],
			["a slashless credential", "fetch failed: https:user:sentinel@prom.example:9090"],
			["a query credential", "fetch failed: https://prom.example/?api_key=sen tinel"],
			["a credential cut by truncation", `${"x".repeat(1_980)} https:user:sentinel@prom.example`],
		])("a probe failure carrying %s echoes none of it", async (_name, message) => {
			const { sourceRequestFn } = await import("./source-request.js");
			vi.mocked(sourceRequestFn).mockReturnValue(async () => {
				throw new TypeError(message, { cause: { code: "ECONNREFUSED", message } });
			});

			const report = await service.test({
				type: "prometheus",
				url: "https://prom.example",
				credential: { kind: "none" },
			} as any);

			expect(report.probes[0]?.detail).toBe(
				"Could not reach prom.example: connection refused or host not found",
			);
			const all = JSON.stringify(report);
			for (const leaked of ["sentinel", "tinel", "user", "other.example"]) expect(all).not.toContain(leaked);
		});

		it.each([
			"fetch failed: https://user:\nsentinel\n@prom.example/-/ready",
			"a,https://user:sentinel@other.example/b",
			"Could not reach prom.example: https://user:\nsentinel\n@prom.example/-/ready",
			"Could not reach prom.example: https://prom.example/a,https://user:sentinel@other.example/b",
			"The source at prom.example answered 401 https:user:sentinel@prom.example",
		])("overview shows a stored error that is not a code as the last check failed: %s", async (stored) => {
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-old",
					label: "Prom",
					status: "ERROR",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: stored,
					connectionConfig: { baseUrl: "https://prom.example" },
					integration: { templateId: "prometheus", label: "Prometheus" },
					serviceMappings: [],
				},
			]);
			mockIntegrations.baseUrlOf.mockImplementation((c: any) => c.connectionConfig.baseUrl);

			const overview = await service.overview({});

			expect(overview.sources[0]?.lastErrorMessage).toBe("the last check failed");
			expect(JSON.stringify(overview)).not.toContain("sentinel");
		});

		it("overview renders a stored error code as its sentence", async () => {
			const written = '{"pl":1,"kind":"timeout"}';
			mockPrisma.connection.findMany.mockResolvedValue([
				{
					id: "conn-new",
					label: "Prom",
					status: "ERROR",
					tokenExpiresAt: null,
					testedAt: null,
					lastErrorMessage: written,
					connectionConfig: { baseUrl: "https://prom.example:9090" },
					integration: { templateId: "prometheus", label: "Prometheus" },
					serviceMappings: [],
				},
			]);
			mockIntegrations.baseUrlOf.mockImplementation((c: any) => c.connectionConfig.baseUrl);

			const overview = await service.overview({});

			expect(overview.sources[0]?.lastErrorMessage).toBe("Could not reach prom.example:9090: no answer in time");
			expect(overview.sources[0]?.problem).toBe("cant-reach");
		});

		it("a probe failure does not echo the draft URL's credentials", async () => {
			const { sourceRequestFn } = await import("./source-request.js");
			vi.mocked(sourceRequestFn).mockReturnValue(async () => {
				throw new TypeError(
					"Request cannot be constructed from a URL that includes credentials: https://user:sentinel@prom.example/-/ready",
				);
			});

			const report = await service.test({
				type: "prometheus",
				url: "https://user:sentinel@prom.example",
				credential: { kind: "none" },
			} as any);

			expect(report.ok).toBe(false);
			expect(JSON.stringify(report)).not.toContain("sentinel");
		});

		it.each([
			"fetch failed: https://prom.example/-/ready?api_key=sentinel",
			"fetch failed: https:/user:sentinel@prom.example/-/ready",
			"fetch failed: https://user:sen tinel@prom.example/-/ready",
			"fetch failed: https:user:sentinel@prom.example/-/ready",
			"fetch failed: //user:sentinel@prom.example/-/ready",
		])("a probe failure redacts %s", async (message) => {
			const { sourceRequestFn } = await import("./source-request.js");
			vi.mocked(sourceRequestFn).mockReturnValue(async () => {
				throw new TypeError(message);
			});

			const report = await service.test({
				type: "prometheus",
				url: "https://prom.example",
				credential: { kind: "none" },
			} as any);

			expect(report.ok).toBe(false);
			expect(JSON.stringify(report)).not.toContain("sentinel");
			expect(JSON.stringify(report)).not.toContain("tinel");
		});
	});

	describe("POST /sources/test (draft probe)", () => {
		it("a draft probe saves nothing and reports ok on 200", async () => {
			const { sourceRequestFn } = await import("./source-request.js");
			vi.mocked(sourceRequestFn).mockReturnValue(async () => ({ ok: true, status: 200 } as any));

			const draft = {
				type: "prometheus",
				url: "http://prom.example:9090",
				credential: { kind: "none" as const },
			};

			const report = await service.test(draft as any);
			expect(report.ok).toBe(true);
			expect(report.probes[0]?.detail).toContain("answered 200");

			expect(mockPrisma.connection.create).not.toHaveBeenCalled();
			expect(mockPrisma.connection.update).not.toHaveBeenCalled();
		});

		const repo = (fullName: string) => ({
			fullName,
			url: `https://github.com/${fullName}.git`,
			private: true,
			pushedAt: null,
		});
		const gitDraft = {
			type: "git-host-token",
			url: "github.com",
			credential: { kind: "bearer" as const, token: "ghp_draft" },
		};

		it("a git token with no saved repository is checked by its listing, never left untested", async () => {
			mockHostRepos.check.mockResolvedValueOnce({
				ok: true,
				page: { repositories: [repo("acme/a"), repo("acme/b"), repo("acme/c"), repo("acme/d")], hasMore: false },
			});
			mockIntegrations.probeHostToken.mockResolvedValueOnce({
				success: false,
				untested: true,
				details: ["No repository on github.com yet."],
			});

			const report = await service.test(gitDraft as any);
			expect(report.type).toBe("git-host-token");
			expect(report.untested).toBeUndefined();
			expect(report.ok).toBe(true);
			expect(report.probes).toEqual([
				{
					id: "list",
					capability: "List repositories on github.com",
					need: "required",
					why: "Signs in with the token and lists what Add project would show.",
					ok: true,
					detail: "Signed in. Sees 4 repositories, such as acme/a, acme/b, acme/c.",
				},
			]);
			expect(report.discovered).toEqual({ repositories: 4 });
			expect(mockHostRepos.check).toHaveBeenCalledWith("github.com", "ghp_draft", {});
			expect(mockPrisma.connection.create).not.toHaveBeenCalled();
		});

		it("says repository for one, and N+ when the host has more pages", async () => {
			mockHostRepos.check.mockResolvedValueOnce({ ok: true, page: { repositories: [repo("acme/a")], hasMore: false } });
			expect((await service.test(gitDraft as any)).probes[0]?.detail).toBe("Signed in. Sees 1 repository, such as acme/a.");
			mockHostRepos.check.mockResolvedValueOnce({ ok: true, page: { repositories: [repo("acme/a")], hasMore: true } });
			expect((await service.test(gitDraft as any)).probes[0]?.detail).toBe("Signed in. Sees 1+ repositories, such as acme/a.");
		});

		it("a token that signs in but sees no repository passes, and says so", async () => {
			const report = await service.test(gitDraft as any);
			expect(report.ok).toBe(true);
			expect(report.probes[0]?.detail).toBe(
				"Signed in, but the token sees no repositories. Check which repositories it can read.",
			);
		});

		it("a refused token fails on the list probe alone, without reading any saved repository", async () => {
			mockHostRepos.check.mockResolvedValueOnce({
				ok: false,
				refused: true,
				message: "github.com refused the token (401). Check that it was pasted whole and has not expired or been revoked.",
			});
			const report = await service.test(gitDraft as any);
			expect(report.ok).toBe(false);
			expect(report.probes).toEqual([
				{
					id: "list",
					capability: "List repositories on github.com",
					need: "required",
					why: "Signs in with the token and lists what Add project would show.",
					ok: false,
					detail: "github.com refused the token (401). Check that it was pasted whole and has not expired or been revoked.",
				},
			]);
			expect(mockIntegrations.probeHostToken).not.toHaveBeenCalled();
		});

		it("a listing that fails without a refusal passes only when every saved repository clones", async () => {
			const listFailed = { ok: false, refused: false, message: "github.com answered 403 when listing repositories; the token may lack the scope to list them." };
			mockHostRepos.check.mockResolvedValue(listFailed);
			mockIntegrations.probeHostToken.mockResolvedValueOnce({ success: true, details: ["ok acme/a", "ok acme/b"] });
			const clones = await service.test(gitDraft as any);
			expect(clones.ok).toBe(true);
			expect(clones.probes.map((p) => [p.id, p.ok])).toEqual([["list", false], ["repository-1", true], ["repository-2", true]]);

			mockIntegrations.probeHostToken.mockResolvedValueOnce({ success: false, details: ["ok acme/a", "rejected acme/b"] });
			expect((await service.test(gitDraft as any)).ok).toBe(false);

			mockIntegrations.probeHostToken.mockResolvedValueOnce({ success: false, untested: true, details: ["No repository on github.com yet."] });
			const none = await service.test(gitDraft as any);
			expect(none.ok).toBe(false);
			expect(none.probes.map((p) => p.id)).toEqual(["list"]);
		});

		it("a listing that passes still fails when the host rejects a saved repository's read", async () => {
			mockIntegrations.probeHostToken.mockResolvedValueOnce({ success: false, rejected: true, details: ["rejected acme/a"] });
			const report = await service.test(gitDraft as any);
			expect(report.ok).toBe(false);
			expect(report.probes.map((p) => [p.id, p.ok, p.detail])).toEqual([
				["list", true, "Signed in, but the token sees no repositories. Check which repositories it can read."],
				["repository-1", false, "rejected acme/a"],
			]);
		});

		it("only the scheme's declared non-secret fields reach the check, trimmed", async () => {
			await service.test({
				type: "git-host-token",
				url: "bitbucket.org",
				credential: { kind: "bearer", token: "bb-token" },
				fields: { workspace: "  acme-team  ", token: "smuggled", other: "x" },
			} as any);
			expect(mockHostRepos.check).toHaveBeenCalledWith("bitbucket.org", "bb-token", { workspace: "acme-team" });
		});

		it("rejects unsupported source type or credential kind with BadRequestException", async () => {
			await expect(
				service.test({
					type: "unsupported-type",
					url: "http://example.com",
					credential: { kind: "none" },
				} as any),
			).rejects.toThrowError(BadRequestException);

			await expect(
				service.test({
					type: "git-host-token",
					url: "github.com",
					credential: { kind: "none" },
				} as any),
			).rejects.toThrowError(BadRequestException);
		});
	});

	describe("POST /sources/connect", () => {
		it("connect without a passing probe leaves testedAt null (saveUntested)", async () => {
			const draft = {
				type: "prometheus",
				url: "http://prom.example:9090",
				credential: { kind: "none" as const },
				saveUntested: true,
			};

			const res = await service.connect(draft as any);
			expect(res.connectionId).toBe("new-conn-123");
			expect(res.report.untested).toBe(true);
			expect(mockIntegrations.createConnection).toHaveBeenCalled();
			expect(mockPrisma.connection.update).not.toHaveBeenCalled();
		});

		it("failing required probe returns connectionId: null and saves nothing", async () => {
			const { sourceRequestFn } = await import("./source-request.js");
			vi.mocked(sourceRequestFn).mockReturnValue(async () => ({ ok: false, status: 404 } as any));

			const draft = {
				type: "prometheus",
				url: "http://prom.example:9090",
				credential: { kind: "none" as const },
			};

			const res = await service.connect(draft as any);
			expect(res.connectionId).toBeNull();
			expect(res.report.ok).toBe(false);
			expect(mockIntegrations.createConnection).not.toHaveBeenCalled();
			expect(mockPrisma.connection.update).not.toHaveBeenCalled();
		});

		it("passing probe saves connection and sets testedAt", async () => {
			const { sourceRequestFn } = await import("./source-request.js");
			vi.mocked(sourceRequestFn).mockReturnValue(async () => ({ ok: true, status: 200 } as any));

			const draft = {
				type: "prometheus",
				url: "http://prom.example:9090",
				credential: { kind: "none" as const },
			};

			const res = await service.connect(draft as any);
			expect(res.connectionId).toBe("new-conn-123");
			expect(res.report.ok).toBe(true);
			expect(mockPrisma.connection.update).toHaveBeenCalledWith({
				where: { id: "new-conn-123" },
				data: { testedAt: expect.any(Date) },
			});
		});

		describe("replacing a saved git host token", () => {
			const passing = {
				ok: true,
				page: { repositories: [{ fullName: "acme-team/billing", url: "https://bitbucket.org/acme-team/billing.git", private: true, pushedAt: null }], hasMore: false },
			};
			const draft = {
				type: "git-host-token",
				url: "bitbucket.org",
				credential: { kind: "bearer" as const, token: "new-token" },
				fields: { workspace: "acme-team" },
				replaces: "conn-old",
			};
			const saved = (over: Record<string, unknown> = {}) => ({
				connectionId: "conn-old",
				label: "work token",
				templateId: "git-host-token",
				host: "bitbucket.org",
				...over,
			});

			it("updates that connection in place, with its credentials and fields, and clears the old token's failure", async () => {
				mockHostRepos.check.mockResolvedValueOnce(passing);
				mockGitCredentials.tokenFor = vi.fn().mockResolvedValue(saved());
				const res = await service.connect(draft as any);
				expect(res.connectionId).toBe("conn-old");
				expect(mockGitCredentials.tokenFor).toHaveBeenCalledWith("https://bitbucket.org/_/_", "conn-old");
				expect(mockIntegrations.createConnection).not.toHaveBeenCalled();
				expect(mockIntegrations.updateConnection).toHaveBeenCalledExactlyOnceWith("conn-old", {
					credentials: { token: "new-token" },
					connectionConfig: { workspace: "acme-team", host: "bitbucket.org" },
					status: "ACTIVE",
				});
				expect(mockPrisma.connection.update.mock.calls).toEqual([
					[
						{
							where: { id: "conn-old" },
							data: { lastErrorMessage: null, lastErrorAt: null, tokenExpiresAt: null, testedAt: expect.any(Date) },
						},
					],
				]);
			});

			it("renames the connection only when the draft's label differs from the saved one", async () => {
				mockGitCredentials.tokenFor = vi.fn().mockResolvedValue(saved());
				await service.connect({ ...draft, label: "work token" } as any);
				expect(mockPrisma.connection.update).toHaveBeenCalledTimes(1);
				mockPrisma.connection.update.mockClear();
				await service.connect({ ...draft, label: "ci token" } as any);
				expect(mockPrisma.connection.update.mock.calls[0]).toEqual([
					{ where: { id: "conn-old" }, data: { label: "ci token" } },
				]);
				expect(mockPrisma.connection.update).toHaveBeenCalledTimes(2);
			});

			it("writes a legacy github-token row's token where its template reads it, and leaves its config alone", async () => {
				mockGitCredentials.tokenFor = vi.fn().mockResolvedValue(
					saved({ templateId: "github-token", host: "github.com" }),
				);
				await service.connect({
					type: "git-host-token",
					url: "github.com",
					credential: { kind: "bearer", token: "ghp_new" },
					replaces: "conn-old",
				} as any);
				expect(mockIntegrations.updateConnection).toHaveBeenCalledExactlyOnceWith("conn-old", {
					credentials: { apiKey: "ghp_new", baseUrl: "https://api.github.com" },
					status: "ACTIVE",
				});
			});

			it("points a legacy GitHub Enterprise row at its host's /api/v3", async () => {
				mockGitCredentials.tokenFor = vi.fn().mockResolvedValue(
					saved({ templateId: "github-token", host: "ghe.corp.example" }),
				);
				await service.connect({
					type: "git-host-token",
					url: "ghe.corp.example",
					credential: { kind: "bearer", token: "ghp_new" },
					replaces: "conn-old",
				} as any);
				expect(mockIntegrations.updateConnection).toHaveBeenCalledExactlyOnceWith("conn-old", {
					credentials: { apiKey: "ghp_new", baseUrl: "https://ghe.corp.example/api/v3" },
					status: "ACTIVE",
				});
			});

			it("a saveUntested replace clears the failure but leaves testedAt alone", async () => {
				mockGitCredentials.tokenFor = vi.fn().mockResolvedValue(saved());
				const res = await service.connect({ ...draft, saveUntested: true } as any);
				expect(res.connectionId).toBe("conn-old");
				expect(res.report.untested).toBe(true);
				expect(mockPrisma.connection.update).toHaveBeenCalledExactlyOnceWith({
					where: { id: "conn-old" },
					data: { lastErrorMessage: null, lastErrorAt: null, tokenExpiresAt: null },
				});
			});

			it("a replacement the host refuses saves nothing and changes nothing", async () => {
				mockHostRepos.check.mockResolvedValueOnce({ ok: false, refused: true, message: "bitbucket.org refused the token (401)." });
				const res = await service.connect(draft as any);
				expect(res.connectionId).toBeNull();
				expect(mockIntegrations.updateConnection).not.toHaveBeenCalled();
				expect(mockPrisma.connection.update).not.toHaveBeenCalled();
			});

			it("a connection that is not a token on this host is refused with BadRequest naming the host", async () => {
				mockHostRepos.check.mockResolvedValueOnce(passing);
				mockGitCredentials.tokenFor = vi.fn().mockResolvedValue(null);
				await expect(service.connect(draft as any)).rejects.toThrowError(
					new BadRequestException("Only a bitbucket.org token can be replaced here"),
				);
				expect(mockGitCredentials.tokenFor).toHaveBeenCalledWith("https://bitbucket.org/_/_", "conn-old");
				expect(mockIntegrations.updateConnection).not.toHaveBeenCalled();
				expect(mockPrisma.connection.update).not.toHaveBeenCalled();
			});
		});
	});

	describe("IntegrationsController sources routes", () => {
		it("sourcesOverview, sourcesTest and sourcesConnect delegate to SourcesService", async () => {
			const controller = new IntegrationsController(
				mockIntegrations,
				mockGitCredentials,
				{} as any,
				undefined,
				service,
			);

			const overviewSpy = vi.spyOn(service, "overview").mockResolvedValueOnce({ sources: [], gitHosts: [] });
			const testSpy = vi.spyOn(service, "test").mockResolvedValueOnce({ ok: true, type: "t", host: "h", probes: [], discovered: {} });
			const connectSpy = vi.spyOn(service, "connect").mockResolvedValueOnce({ connectionId: "c1", report: { ok: true, type: "t", host: "h", probes: [], discovered: {} } });

			const overviewH = (controller.sourcesOverview() as any)["~orpc"]?.handler ?? controller.sourcesOverview();
			await overviewH({ context: {} });
			expect(overviewSpy).toHaveBeenCalled();

			const testH = (controller.sourcesTest() as any)["~orpc"]?.handler ?? controller.sourcesTest();
			await testH({ input: { type: "prometheus", url: "http://prom:9090" }, context: {} });
			expect(testSpy).toHaveBeenCalledWith({ type: "prometheus", url: "http://prom:9090" });

			const connectH = (controller.sourcesConnect() as any)["~orpc"]?.handler ?? controller.sourcesConnect();
			await connectH({
				input: { type: "prometheus", url: "http://prom:9090" },
				context: { request: { operator: { device: { scopes: [ACCESS_SCOPE] } } } },
			});
			expect(connectSpy).toHaveBeenCalledWith({ type: "prometheus", url: "http://prom:9090" });
		});
	});
});

describe("getJson (#848)", () => {
	it("names a 200 body that is not JSON by category, never by the parser's quote of it", async () => {
		const { getJson } = await import("./source-query.js");
		const src = {
			request: async () => new Response("sentinel-credential {", { status: 200 }),
		};

		const err = await getJson(src as never, "/api/v1/query", {}, new AbortController().signal).catch(
			(e: unknown) => e,
		);

		expect(err).toBeInstanceOf(QueryFailed);
		expect((err as Error).message).toBe("the source sent a response that is not valid JSON");
	});
});
