// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import {
	actingHeaders,
	askDeviceKey,
	deviceTokenFrom,
	fetchInstanceId,
		claimTerminalKey,
	claimTerminalKeyInBackground,
	operatorToken,
	parsePairingToken,
	storedCandidates,
	storedKeyFor,
} from "./session.js";

const baseUrl = "http://127.0.0.1:4100";
const cookieName = "prismalens.device.0123456789ab";

function response(
	status: number,
	body: unknown = {},
	setCookie: string[] = [],
): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		headers: { getSetCookie: () => setCookie },
	} as unknown as Response;
}

describe("parsePairingToken / deviceTokenFrom", () => {
	it("reads the token from pl pair's output, colour codes and all", () => {
		const out =
			"\n  http://localhost:4100/pair#AbC_-123\n\n\u001b[36mℹ\u001b[39m Open it in this machine's browser";
		expect(parsePairingToken(out)).toBe("AbC_-123");
		expect(parsePairingToken("no link here")).toBeNull();
	});

	it("reads the device token from Set-Cookie, and only that cookie", () => {
		expect(
			deviceTokenFrom([
				"other=1; Path=/",
				"prismalens.device=bare; Path=/",
				`${cookieName}=t%2Bk; Path=/; HttpOnly; SameSite=Lax`,
			], cookieName),
		).toBe("t+k");
		expect(deviceTokenFrom(["prismalens.device=bare"], cookieName)).toBeNull();
	});
});

describe("operatorToken", () => {
	it("keeps a stored token that still manages pairing, and pairs nothing", async () => {
		const pairOperator = vi.fn();
		const fetchImpl = vi.fn(async () =>
			response(200, { via: "device", scopes: ["admin:access"] }),
		);
		await expect(
			operatorToken({ baseUrl, cookieName, candidates: ["old"], pairOperator, fetchImpl }),
		).resolves.toBe("old");
		expect(pairOperator).not.toHaveBeenCalled();
		expect(fetchImpl).toHaveBeenCalledWith(`${baseUrl}/api/operator/whoami`, {
			headers: { authorization: "Bearer old" },
		});
	});

	it("pairs afresh when the stored token was revoked or lacks the access scope", async () => {
		for (const whoami of [
			response(401),
			response(200, { via: "device", scopes: ["threads:read"] }),
		]) {
			const fetchImpl = vi
				.fn()
				.mockResolvedValueOnce(whoami)
				.mockResolvedValueOnce(
					response(200, {}, [`${cookieName}=fresh; Path=/; HttpOnly`]),
				);
			const token = await operatorToken({
				baseUrl,
				cookieName,
				candidates: ["old"],
				pairOperator: async () => "http://localhost:4100/pair#link",
				fetchImpl,
			});
			expect(token).toBe("fresh");
			expect(fetchImpl).toHaveBeenLastCalledWith(
				`${baseUrl}/api/pairing/redeem`,
				expect.objectContaining({
					method: "POST",
					body: JSON.stringify({ token: "link", name: "Desktop app" }),
				}),
			);
		}
	});

	it("throws when pl pair printed no link or the redeem was refused", async () => {
		await expect(
			operatorToken({
				baseUrl,
				cookieName,
				candidates: [],
				pairOperator: async () => "nothing",
				fetchImpl: vi.fn(),
			}),
		).rejects.toThrow("printed no link");
		await expect(
			operatorToken({
				baseUrl,
				cookieName,
				candidates: [],
				pairOperator: async () => "/pair#link",
				fetchImpl: vi.fn(async () => response(400)),
			}),
		).rejects.toThrow("400");
	});
});

describe("the terminal key (#931)", () => {
	it("keeps the key a fresh redeem returns", async () => {
		const onTerminalKey = vi.fn();
		const onDeviceKey = vi.fn();
		const fetchImpl = vi.fn(async () =>
			response(200, { terminalKey: "tk", deviceKey: "dk" }, [`${cookieName}=fresh; Path=/; HttpOnly`]),
		);
		await operatorToken({
			baseUrl,
			cookieName,
			candidates: [],
			pairOperator: async () => "/pair#link",
			fetchImpl,
			onTerminalKey,
			onDeviceKey,
		});
		expect(onTerminalKey).toHaveBeenCalledWith("tk");
		expect(onDeviceKey).toHaveBeenCalledWith("dk");
	});

	it("claims a key for a stored session with a fresh operator link, pairing no second device", async () => {
		const fetchImpl = vi.fn(async () => response(200, { key: "tk", deviceKey: "dk" }));
		await expect(
			claimTerminalKey({
				baseUrl,
				token: "old",
				pairOperator: async () => "/pair#link",
				fetchImpl,
			}),
		).resolves.toEqual({ key: "tk", deviceKey: "dk" });
		expect(fetchImpl).toHaveBeenCalledWith(`${baseUrl}/api/terminal/key`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: baseUrl,
				authorization: "Bearer old",
			},
			body: JSON.stringify({ token: "link" }),
		});
		expect(fetchImpl).not.toHaveBeenCalledWith(`${baseUrl}/api/pairing/redeem`, expect.anything());
	});

	it("gives up quietly when the claim is refused: the panel then says why", async () => {
		await expect(
			claimTerminalKey({
				baseUrl,
				token: "old",
				pairOperator: async () => "/pair#link",
				fetchImpl: vi.fn(async () => response(403)),
			}),
		).resolves.toBeNull();
	});
});

describe("the key a window sends with every change", () => {
	it("asks the server once with its device token, for a window paired by an older version", async () => {
		const fetchImpl = vi.fn(async () => response(200, { deviceKey: "dk" }));
		await expect(
			askDeviceKey({ baseUrl, token: "old", fetchImpl }),
		).resolves.toBe("dk");
		expect(fetchImpl.mock.calls).toEqual([
			[
				`${baseUrl}/api/pairing/key`,
				{
					method: "POST",
					headers: { origin: baseUrl, authorization: "Bearer old" },
				},
			],
		]);
	});

	it.each([
		["refuses", async () => response(403)],
		["is older and has no such route", async () => response(404)],
		["cannot be reached", () => Promise.reject(new TypeError("fetch failed"))],
	])("has none when the server %s", async (_why, answer) => {
		await expect(
			askDeviceKey({ baseUrl, token: "old", fetchImpl: vi.fn(answer) }),
		).resolves.toBeNull();
	});

	it("goes beside the token, and is left out while the window has none", () => {
		expect(actingHeaders("t", "dk")).toEqual({
			authorization: "Bearer t",
			"x-prismalens-device-key": "dk",
		});
		expect(actingHeaders("t", undefined)).toEqual({
			authorization: "Bearer t",
		});
	});
});

describe("which stored key a window keeps", () => {
	it("prefers the key a fresh redeem returned", () => {
		expect(
			storedKeyFor({ fresh: "new", stored: "old", token: "a", storedToken: "a" }),
		).toBe("new");
	});

	it("reuses the stored key while the stored device token still holds", () => {
		expect(
			storedKeyFor({ fresh: undefined, stored: "old", token: "a", storedToken: "a" }),
		).toBe("old");
	});

	it("drops the stored key once a replacement device was paired", () => {
		expect(
			storedKeyFor({ fresh: undefined, stored: "old", token: "b", storedToken: "a" }),
		).toBeUndefined();
	});
});

describe("identity before credential", () => {
	const id = "0123456789ab-cdef";
	it("sends the stored token only to the instance it was recorded for", () => {
		expect(
			storedCandidates({ instanceId: id, expectedId: id, stored: "s" }),
		).toEqual(["s"]);
		expect(
			storedCandidates({ instanceId: id, expectedId: "other", stored: "s" }),
		).toEqual([]);
	});

	it("sends nothing before any identity is recorded", () => {
		expect(
			storedCandidates({ instanceId: id, expectedId: null, stored: "s" }),
		).toEqual([]);
	});

	it("a mismatch re-pairs without sending the old token", async () => {
		const fetchImpl = vi.fn(async () =>
			response(200, {}, [`${cookieName}=fresh; Path=/`]),
		);
		const token = await operatorToken({
			baseUrl,
			cookieName,
			candidates: storedCandidates({
				instanceId: id,
				expectedId: "other",
				stored: "old",
			}),
			pairOperator: async () => "/pair#link",
			fetchImpl,
		});
		expect(token).toBe("fresh");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain("Bearer old");
	});

	it("rejects API version 1 with the server version", async () => {
		await expect(fetchInstanceId(baseUrl, vi.fn(async () => response(200, { instanceId: id, apiVersion: 1, version: "0.5.11" })))).rejects.toMatchObject({ name: "OlderServerError", version: "0.5.11" });
	});
	it("rejects a 404 with no server version", async () => {
		await expect(fetchInstanceId(baseUrl, vi.fn(async () => response(404)))).rejects.toMatchObject({ name: "OlderServerError", version: null });
	});
	it("rejects API version 3 with the server version", async () => {
		await expect(fetchInstanceId(baseUrl, vi.fn(async () => response(200, { instanceId: id, apiVersion: 3, version: "0.7.0" })))).rejects.toMatchObject({ name: "NewerServerError", version: "0.7.0" });
	});
	it("returns the instance id for API version 2", async () => {
		await expect(fetchInstanceId(baseUrl, vi.fn(async () => response(200, { instanceId: id, apiVersion: 2, version: "0.6.0" })))).resolves.toBe(id);
	});
});

describe("the background terminal-key claim (#931)", () => {
	const claim = (over: Partial<Parameters<typeof claimTerminalKeyInBackground>[0]> = {}) => {
		const onKeys = vi.fn();
		const refusedAt = new Map<string, number>();
		const deps = {
			instanceId: "i1",
			baseUrl,
			token: "old",
			pairOperator: vi.fn(async () => "/pair#link"),
			fetchImpl: vi.fn(async () => response(200, { key: "tk", deviceKey: "dk" })),
			isCurrent: () => true,
			onKeys,
			refusedAt,
			now: () => 1_000,
			...over,
		};
		return { deps, onKeys, refusedAt };
	};

	it("hands the key over when the claim resolves", async () => {
		const { deps, onKeys } = claim();
		await claimTerminalKeyInBackground(deps);
		expect(onKeys).toHaveBeenCalledWith({ key: "tk", deviceKey: "dk" });
	});

	it("drops a key that arrives after the window moved to another session", async () => {
		const { deps, onKeys } = claim({ isCurrent: () => false });
		await claimTerminalKeyInBackground(deps);
		expect(onKeys).not.toHaveBeenCalled();
	});

	it("does not spend another operator link on an instance that just refused", async () => {
		const refused = claim({ fetchImpl: vi.fn(async () => response(403)) });
		await claimTerminalKeyInBackground(refused.deps);
		expect(refused.onKeys).not.toHaveBeenCalled();
		const again = claim({ refusedAt: refused.refusedAt, now: () => 2_000 });
		await claimTerminalKeyInBackground(again.deps);
		expect(again.deps.pairOperator).not.toHaveBeenCalled();
		const later = claim({
			refusedAt: refused.refusedAt,
			now: () => 1_000 + 11 * 60_000,
		});
		await claimTerminalKeyInBackground(later.deps);
		expect(later.onKeys).toHaveBeenCalledWith({ key: "tk", deviceKey: "dk" });
	});
});
