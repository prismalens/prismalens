// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthTemplate } from "../../src/integrations/types.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 }); // holds the provider's answer 2 s past the stop; at least 5 s (#1154)

const TOKEN_URL = "https://acme.test/oauth/token";

// No template that ships signs in with OAuth, so the provider is the test's own.
vi.mock("../../src/integrations/templates/index.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/integrations/templates/index.js")>();
	const acme: AuthTemplate = {
		id: "acme",
		name: "Acme",
		version: "1.0.0",
		category: "vcs",
		authMode: "oauth2",
		oauth2: {
			authorizationUrl: "https://acme.test/oauth/authorize",
			tokenUrl: "https://acme.test/oauth/token",
			tokenAuthMethod: "body",
			rotatesRefreshToken: true,
		},
		authenticate: {},
		proxy: { baseUrl: "https://api.acme.test" },
		connectionCreation: { mode: "oauth_redirect" },
		postIntegrationCreation: { action: "oauth_redirect" },
		display: { authModeLabel: "OAuth2" },
	};
	return {
		...actual,
		getTemplate: (id: string) => (id === acme.id ? acme : actual.getTemplate(id)),
		getAllTemplates: () => [...actual.getAllTemplates(), acme],
	};
});

const pl = new ScenarioApp();

beforeAll(() => pl.boot(), 60_000);

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(() => pl.dispose());

describe("Stopping PrismaLens keeps a token its provider just replaced", () => {
	it("Given a provider's answer not yet stored, When PrismaLens stops, Then the new tokens are stored before the database closes and no other refresh is sent", async () => {
		const { CredentialsService } = await import("../../src/integrations/api/crypto/credentials.service.js");
		const { IntegrationsService } = await import("../../src/integrations/api/integrations.service.js");
		const { TokenRefreshProcessor } = await import("../../src/integrations/api/token-refresh.processor.js");
		const { observeSqliteCalls } = await import("../../src/store/index.js");
		const credentials = pl.resolve<InstanceType<typeof CredentialsService>>(CredentialsService)!;
		const integrations = pl.resolve<InstanceType<typeof IntegrationsService>>(IntegrationsService)!;
		const processor = pl.resolve<InstanceType<typeof TokenRefreshProcessor>>(TokenRefreshProcessor)!;
		const prisma = await pl.prisma();
		await prisma.integration.create({ data: { id: "acme-app", templateId: "acme", label: "Acme" } });
		const connect = (id: string, minutesAgo: number) =>
			prisma.connection.create({
				data: {
					id,
					integrationId: "acme-app",
					credentialsEnc: credentials.encrypt({ accessToken: `${id}-access-1`, refreshToken: `${id}-refresh-1` }),
					tokenExpiresAt: new Date(Date.now() - minutesAgo * 60_000),
				},
			});
		// The sweep takes the longest expired first.
		await connect("held", 60);
		await connect("next", 30);

		let answered!: () => void;
		const inFlight = new Promise<void>((r) => {
			answered = r;
		});
		let store!: (body: unknown) => void;
		const body = new Promise<unknown>((r) => {
			store = r;
		});
		const sent: string[] = [];
		const realFetch = globalThis.fetch;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			if (String(input) !== TOKEN_URL) return realFetch(input, init);
			sent.push(String(new URLSearchParams(init?.body as URLSearchParams).get("refresh_token")));
			return Object.assign(new Response(null, { status: 200 }), {
				json: () => {
					answered();
					return body;
				},
			});
		});
		let unobserve = () => {};
		const closed = new Promise<void>((r) => {
			unobserve = observeSqliteCalls((kind) => {
				if (kind === "dispose") r();
			});
		});

		const sweep = processor.runSweep();
		await inFlight;
		const stopped = pl.stop();
		await Promise.race([closed, sleep(2_000)]);
		const asked = await integrations.resolveAccessToken("next").catch((e: Error) => e.message);
		store({ access_token: "held-access-2", refresh_token: "held-refresh-2", expires_in: 3600 });
		await Promise.all([stopped, sweep]);
		unobserve();

		const file = new DatabaseSync(join(pl.workspace, "data", "data", "prismalens.db"), { readOnly: true });
		const rows = file.prepare("select id, credentialsEnc, status, consecutiveErrors from connections order by id").all();
		file.close();
		expect(
			rows.map((row) => ({ ...row, credentialsEnc: credentials.decrypt(row.credentialsEnc as Uint8Array) })),
		).toEqual([
			{
				id: "held",
				credentialsEnc: { accessToken: "held-access-2", refreshToken: "held-refresh-2", tokenType: "bearer" },
				status: "ACTIVE",
				consecutiveErrors: 0,
			},
			{
				id: "next",
				credentialsEnc: { accessToken: "next-access-1", refreshToken: "next-refresh-1" },
				status: "ACTIVE",
				consecutiveErrors: 0,
			},
		]);
		expect(sent).toEqual(["held-refresh-1"]);
		expect(asked).toBe("PrismaLens is stopping, so the token of connection next was not refreshed");
	});
});
