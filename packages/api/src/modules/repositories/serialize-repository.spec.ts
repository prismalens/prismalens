// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { tmpdir } from "node:os";
import { join } from "node:path";
import { signToneFor } from "@prismalens/contracts";
import type { Repository as PrismaRepository } from "@prismalens/database";
import { describe, expect, it } from "vitest";
import { serializeRepository } from "./serialize-repository.js";

const SENTINEL = "ghp_SENTINEL938";

function row(url: string, sourceKind = "url", fullName = "acme/api"): PrismaRepository {
	const at = new Date("2026-10-01T00:00:00Z");
	return {
		id: "repo-1",
		url,
		sourceKind,
		fullName,
		createdAt: at,
		updatedAt: at,
		syncedAt: null,
		metadata: null,
		overrides: null,
	} as unknown as PrismaRepository;
}

const credentialFor = async () => ({ source: "none" as const, label: "public", via: "none" });

describe("serializeRepository legacy rows (#938)", () => {
	it.each([
		`git@github.com:acme/api.git?token=${SENTINEL}`,
		`git+https://u:${SENTINEL}@git.example/x`,
		`git+https://${SENTINEL}@git.example/x`,
	])("%s comes back without the credential", async (url) => {
		const out = await serializeRepository(row(url), credentialFor);
		expect(JSON.stringify(out)).not.toContain(SENTINEL);
	});

	it("a root address whose fullName was the address itself comes back without it", async () => {
		const url = `https://github.com/?token=${SENTINEL}`;
		const out = await serializeRepository(row(url, "url", url), credentialFor);
		expect(JSON.stringify(out)).not.toContain(SENTINEL);
	});

	it("a clean row keeps its fullName", async () => {
		const out = await serializeRepository(row("https://github.com/acme/api.git"), credentialFor);
		expect(out.fullName).toBe("acme/api");
	});
});

describe("serializeRepository sign and place", () => {
	const logo = () => ({
		iconUrl: "https://x/logo.png",
		iconSource: "host" as const,
	});
	const url = "https://github.com/Acme/Shop.git";

	it("a git URL stands at its address: here, on its synced branch, with owner and name as written", async () => {
		const out = await serializeRepository(
			{ ...row(url, "url", "Acme/Shop"), syncBranch: "main" },
			credentialFor,
		);
		expect(out.place).toEqual({
			state: "here",
			branch: "main",
			remote: {
				host: "github.com",
				name: "Acme/Shop",
				url: "https://github.com/acme/shop",
			},
		});
	});

	it.each([
		["the found logo while none was chosen", null, "logo", "https://x/logo.png"],
		["no logo once the letter is chosen", "letter", "letter", undefined],
	])("shows %s", async (_, chosen, kind, iconUrl) => {
		const out = await serializeRepository(
			{
				...row(url),
				overrides:
					chosen && JSON.stringify({ sign: { kind: chosen, tone: 4 } }),
			},
			credentialFor,
			logo,
		);
		expect(out.sign).toEqual({
			kind,
			tone: chosen ? 4 : signToneFor("acme/api"),
			foundLogo: "https://x/logo.png",
		});
		expect(out.iconUrl).toBe(iconUrl);
	});

	it("serves a chosen picture from the project's own address, which changes with the picture", async () => {
		const shown = async (picture: string) =>
			(
				await serializeRepository(
					{
						...row(url),
						overrides: JSON.stringify({
							sign: { kind: "picture", tone: 4, picture },
						}),
					},
					credentialFor,
					logo,
				)
			).iconUrl;
		const one = await shown("data:image/png;base64,AAAA");
		expect(one).toMatch(
			/^\/api\/repositories\/repo-1\/picture\?v=[0-9a-f]{12}$/,
		);
		expect(await shown("data:image/png;base64,BBBB")).not.toBe(one);
	});

	it("counts the repositories of a grouped folder, leaving out ignored ones", async () => {
		const at = join(tmpdir(), "pl-serialize-group");
		const out = await serializeRepository(
			{
				...row(at, "folder", "group"),
				plain: true,
				members: [
					{ path: join(at, "web"), ignored: false },
					{ path: join(at, "api"), ignored: false },
					{ path: join(at, "old"), ignored: true },
				],
			},
			credentialFor,
		);
		expect(out.repositories).toBe(2);
		expect(out).not.toHaveProperty("members");
	});
});
