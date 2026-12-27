// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "citty";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ home: "", serviceHome: "", unit: "", installed: false, log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), success: vi.fn(), start: vi.fn() } }));
vi.mock("consola", () => ({ default: h.log, consola: h.log }));
vi.mock("node:child_process", async (original) => ({ ...(await original<typeof import("node:child_process")>()), spawnSync: vi.fn(() => ({ status: 0, stdout: "", stderr: "" })) }));
vi.mock("../host/config/index.js", async (original) => ({
	...(await original<typeof import("../host/config/index.js")>()),
	getAppDataDir: () => h.home,
	serviceManagerKind: () => "systemd",
	serviceUnitPath: () => h.unit,
	installedService: () => h.installed ? { workspace: h.serviceHome, port: 6473 } : null,
	installChannel: () => "npm",
}));
vi.mock("./up-console.js", async (original) => ({ ...(await original<typeof import("./up-console.js")>()), waitForReady: async () => true }));
vi.mock("../host/auth/index.js", async (original) => ({ ...(await original<typeof import("../host/auth/index.js")>()), createPairingLinkInWorkspace: async () => ({ token: "test-token" }), buildPairingUrl: () => "http://localhost:6500/pair" }));
import service from "./service.js";
import upgrade from "./upgrade.js";

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-marker-commands-"));
	h.home = join(root, "home");
	h.serviceHome = join(root, "service-home");
	h.unit = join(root, "units", "prismalens.service");
	h.installed = false;
	vi.clearAllMocks();
	vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
});
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

it("service install opens a fresh home and writes the requested port in its unit", async () => {
	await runCommand(service, { rawArgs: ["install", "--port", "6500"] });
	expect(process.exit).not.toHaveBeenCalled();
	expect(JSON.parse(readFileSync(join(h.home, "home.json"), "utf8"))).toMatchObject({ format: 1 });
	expect(readFileSync(h.unit, "utf8")).toContain('Environment="PRISMALENS_PORT=6500"');
});

it("upgrade refuses the installed service's legacy workspace before changing its channel", async () => {
	mkdirSync(h.serviceHome);
	writeFileSync(join(h.serviceHome, "prismalens.db"), "legacy bytes");
	h.installed = true;
	await expect(runCommand(upgrade, { rawArgs: ["--channel", "stable"] })).rejects.toThrow("exit 1");
	expect(h.log.error).toHaveBeenCalledWith(`${h.serviceHome} holds a PrismaLens 0.5 workspace, which 0.6.0 doesn't open. Nothing was changed. To start fresh, move it aside with "pl reset --set-aside" (renames it to ${h.serviceHome}-0.5-<yyyymmdd>), or set PRISMALENS_HOME to another folder. To keep using it, install PrismaLens 0.5 again.`);
	expect(readdirSync(h.serviceHome)).toEqual(["prismalens.db"]);
	expect(readFileSync(join(h.serviceHome, "prismalens.db"), "utf8")).toBe("legacy bytes");
	expect(existsSync(join(h.serviceHome, "config/channel.json"))).toBe(false);
});
