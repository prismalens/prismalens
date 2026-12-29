// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it, vi } from "vitest";
import { GitCredential } from "../../agents/harness/git-credential.js";

vi.unmock("./git-access.js");
const { verify } = await import("./git-access.js");

const credential = new GitCredential(
	{ source: "connection", label: "work", via: "git-host-token" },
	"tok-123",
	{ host: "github.com" },
);

afterEach(() => vi.unstubAllGlobals());

describe("verify", () => {
	it("answers denied with canRead false and does not follow a 301 for a renamed repository", async () => {
		const fetchMock = vi.fn(async (url: string) =>
			url.endsWith("/user")
				? Response.json({ login: "octo" })
				: new Response(null, {
						status: 301,
						headers: { Location: "https://api.github.com/repositories/42" },
					}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const access = await verify(
			"github.com",
			"https://github.com/acme/old-name.git",
			credential,
			"git-host-token",
		);

		expect(access).toMatchObject({
			host: "github.com",
			state: "denied",
			account: "octo",
			canRead: false,
		});
		expect(fetchMock).toHaveBeenLastCalledWith("https://api.github.com/repos/acme/old-name",expect.objectContaining({redirect:"manual"}));
 expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
			"https://api.github.com/user",
			"https://api.github.com/repos/acme/old-name",
		]);
	});
});
