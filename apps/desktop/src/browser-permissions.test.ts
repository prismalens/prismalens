// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SID = "S-1-5-21-1-2-3-1001";
const LPAC =
	"S-1-15-3-1024-395641907-2340533657-1796656376-1949871151-3167452726-3934347287-2361051074-3061173417";
const MODIFY = "0x1301bf";

const state = vi.hoisted(() => ({
	user: { sid: "", local: false },
	onCall: undefined as ((args: string[]) => void) | undefined,
	saves: [] as string[],
	calls: [] as string[][],
}));

vi.mock("prismalens/host/config", () => ({
	windowsUser: () => state.user,
	windowsUserSid: () => state.user.sid,
	icacls: (args: string[]) => {
		state.calls.push(args);
		state.onCall?.(args);
		if (args[1] !== "/save") return;
		// Each /save reads the next scripted ACL; the last one repeats.
		const sddl = state.saves.length > 1 ? state.saves.shift() : state.saves[0];
		writeFileSync(args[2], Buffer.from(`desktop\r\n${sddl}\r\n`, "utf16le"));
	},
}));

import { prepareProfileDirectory } from "./browser-permissions.js";

const platform = Object.getOwnPropertyDescriptor(process, "platform");
let scratch = "";
let guest = "";

beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "pl-perm-test-"));
	guest = join(scratch, "desktop", "guest");
	state.saves = [];
	state.calls = [];
	state.onCall = undefined;
	state.user = { sid: SID, local: true };
	Object.defineProperty(process, "platform", { value: "win32" });
});

afterEach(() => {
	if (platform) Object.defineProperty(process, "platform", platform);
	rmSync(scratch, { recursive: true, force: true });
});

const ace = (sid: string, rights = "FA", flags = "OICI") =>
	`(A;${flags};${rights};;;${sid})`;
const reset = () => state.calls.filter((c) => c[1] === "/reset");

describe("prepareProfileDirectory on Windows", () => {
	it("repairs explicit extra grants by resetting and restoring the three private grants", () => {
		const root = join(scratch, "desktop");
		const safe = `D:P${ace(SID)}${ace("SY")}${ace("BA")}`;
		state.saves = [safe + ace("S-1-5-32-545")];
		const grants = [SID, "S-1-5-18", "S-1-5-32-544"].map(id => `*${id}:(OI)(CI)F`);
		state.onCall = (args) => {
			if (args[0] === root && args[1] === "/reset") state.saves = ["D:AI"];
			if (state.saves[0] === "D:AI" && args[0] === root && args[1] === "/inheritance:r" &&
				args[2] === "/grant:r" && args.slice(3).sort().join() === grants.sort().join())
				state.saves = [safe];
		};
		expect(prepareProfileDirectory(guest)).toBe(root);
		expect(state.saves).toEqual([safe]);
	});

	it.each([
		["entries in another order", `D:PAI${ace("SY")}${ace(SID)}${ace("BA")}`],
		["a protected ACL without AI", `D:P${ace("BA")}${ace("SY")}${ace(SID)}`],
		[
			"numeric SIDs in place of BA and SY",
			`D:PAI${ace("S-1-5-32-544")}${ace("S-1-5-18")}${ace(SID)}`,
		],
		[
			"Chromium's network service package with Modify",
			`D:PAI${ace("BA")}${ace("SY")}${ace(SID)}${ace(LPAC, MODIFY)}`,
		],
		[
			"that package first",
			`D:P${ace(LPAC, MODIFY)}${ace(SID)}${ace("SY")}${ace("BA")}`,
		],
	])("accepts %s and returns the parent", (_name, sddl) => {
		state.saves = [sddl];
		expect(prepareProfileDirectory(guest)).toBe(join(scratch, "desktop"));
	});

	it.each([
		["explicit Users", ace("S-1-5-32-545")],
		["an explicit other account", ace("S-1-5-21-9-9-9-1500")],
		["an inherited other account", ace("S-1-5-21-9-9-9-1500", "FA", "OICIID")],
	])("rejects %s after trying to restrict, with the actual SDDL", (_n, extra) => {
		const sddl = `D:PAI${ace("BA")}${ace("SY")}${ace(SID)}${extra}`;
		state.saves = [sddl];
		expect(() => prepareProfileDirectory(guest)).toThrow(
			new Error(`Unexpected browser permissions for ${state.user.sid}: ${sddl}`),
		);
		expect(reset()).toEqual([[join(scratch, "desktop"), "/reset"]]);
	});
});

describe("prepareProfileDirectory for a local Administrator", () => {
	const ADMIN_SID = "S-1-5-21-3860137085-3581361286-3366684211-500";
	const ADMIN_SDDL = `D:PAI${ace("BA")}${ace("SY")}${ace("LA")}`;

	it("accepts the descriptor Windows wrote for the built-in local Administrator (RID 500)", () => {
		state.user = { sid: ADMIN_SID, local: true };
		state.saves = [ADMIN_SDDL];
		expect(prepareProfileDirectory(guest)).toBe(join(scratch, "desktop"));
	});

	it("refuses LA as an extra grant for a local RID 1001 user, with the actual SDDL", () => {
		state.user = { sid: SID, local: true };
		const sddl = `D:PAI${ace("BA")}${ace("SY")}${ace(SID)}${ace("LA")}`;
		state.saves = [sddl];
		expect(() => prepareProfileDirectory(guest)).toThrow(
			new Error(`Unexpected browser permissions for ${state.user.sid}: ${sddl}`),
		);
		expect(reset()).toEqual([[join(scratch, "desktop"), "/reset"]]);
	});

	it("refuses LA for a domain RID 500 user, with the actual SDDL", () => {
		state.user = { sid: ADMIN_SID, local: false };
		state.saves = [ADMIN_SDDL];
		expect(() => prepareProfileDirectory(guest)).toThrow(
			new Error(`Unexpected browser permissions for ${state.user.sid}: ${ADMIN_SDDL}`),
		);
		expect(reset()).toEqual([[join(scratch, "desktop"), "/reset"]]);
	});

	it("still accepts the numeric SID of a local RID 500 user", () => {
		state.user = { sid: ADMIN_SID, local: true };
		state.saves = [`D:PAI${ace("BA")}${ace("SY")}${ace(ADMIN_SID)}`];
		expect(prepareProfileDirectory(guest)).toBe(join(scratch, "desktop"));
	});
});
