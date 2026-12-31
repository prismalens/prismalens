// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import { call } from "@orpc/server";
import { ACCESS_SCOPE } from "../auth/index.js";
import { getAppDataDir } from "../config/index.js";
import { launch } from "../../projects/run-workspaces/editors.js";
import { Logger } from "../logger/index.js";
import { describe, expect, it, vi } from "vitest";
import type { HarnessService } from "../../agents/harness/harness.service.js";
import { SettingsController } from "./settings.controller.js";
import { ActiveRunsError, type SettingsService } from "./settings.service.js";
import { telemetryStub } from "../../../test/factories/index.js";
import type { HarnessRefreshService } from "../../agents/harness/harness-refresh.service.js";
import type { AgentSetupService } from "../../agents/harness/agent-setup.service.js";
import type { DiagnosticsService } from "./diagnostics.service.js";
import type { UpdateService } from "./update.service.js";
import type { Preview } from "@prismalens/wire";
import type { PreviewsService } from "../previews/previews.service.js";

vi.mock("../../projects/run-workspaces/editors.js", async (original) => ({
	...(await original<typeof import("../../projects/run-workspaces/editors.js")>()),
	launch: vi.fn(async () => true),
}));

type Handler = (args: { input: { confirmation: string }; context: unknown }) => Promise<unknown>;

const paired = {
	request: {
		operator: {
			device: {
				id: "dev-paired",
				scopes: ["threads:read", "threads:operate"],
			},
		},
	},
};
const host = {
	request: {
		operator: {
			device: {
				id: "dev-host",
				scopes: ["threads:read", "threads:operate", ACCESS_SCOPE],
			},
		},
	},
};

function dangerHandlers(settings: Partial<SettingsService>, previews?: Partial<PreviewsService>) {
	const controller = new SettingsController(
		settings as SettingsService,
		{} as HarnessService,
		telemetryStub(),
		{} as UpdateService,
		{} as DiagnosticsService,
		{} as HarnessRefreshService,
		{} as AgentSetupService,
		previews as PreviewsService | undefined,
	);
	const procedures = controller.danger() as unknown as Record<
		string,
		{ "~orpc": { handler: Handler } }
	>;
	return {
		resetData: procedures.resetData["~orpc"].handler,
		factoryReset: procedures.factoryReset["~orpc"].handler,
	};
}

describe("SettingsController danger zone (#605 edge 28)", () => {
	it("refuses both resets with CONFLICT while a thread is queued or running", async () => {
		const settings = {
			activeRunCount: vi.fn(async () => 2),
			resetData: vi.fn(),
			factoryReset: vi.fn(),
		};
		const h = dangerHandlers(settings);

		await expect(
			h.resetData({ input: { confirmation: "RESET" }, context: host }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			h.factoryReset({ input: { confirmation: "FACTORY RESET" }, context: host }),
		).rejects.toBeInstanceOf(ORPCError);
		expect(settings.resetData).not.toHaveBeenCalled();
		expect(settings.factoryReset).not.toHaveBeenCalled();
	});

	// The pre-check is friendly, not decisive: a run claimed between the count and
	// the deletes still has to stop the reset (#662 review).
	it("maps a refusal raised inside the reset transaction to the same CONFLICT", async () => {
		const settings = {
			activeRunCount: vi.fn(async () => 0),
			factoryReset: vi.fn(async () => {
				throw new ActiveRunsError(1);
			}),
		};
		const h = dangerHandlers(settings as unknown as Partial<SettingsService>);

		await expect(
			h.factoryReset({ input: { confirmation: "FACTORY RESET" }, context: host }),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("resets when nothing is running", async () => {
		const settings = {
			activeRunCount: vi.fn(async () => 0),
			factoryReset: vi.fn(async () => ({ success: true, message: "done" })),
		};
		const h = dangerHandlers(settings);

		await expect(
			h.factoryReset({ input: { confirmation: "FACTORY RESET" }, context: host }),
		).resolves.toEqual({ success: true, message: "done" });
	});

	it("names each preview still running after a factory reset, and none when all stopped", async () => {
		const settings = {
			activeRunCount: vi.fn(async () => 0),
			factoryReset: vi.fn(async () => ({ success: true, message: "done" })),
		};
		const problems = ["not_stopped", null, "not_stopped"];
		const h = dangerHandlers(settings, {
			whileWiping: (work) => work(),
			list: async () => ["Alpha", "Beta", "Gamma"].map((label, i) => ({ label, problem: problems[i] }) as Preview),
		});
		const reset = () => h.factoryReset({ input: { confirmation: "FACTORY RESET" }, context: host });

		expect(await reset()).toEqual({ success: true, message: "done", stillRunning: ["Alpha", "Gamma"] });
		problems.fill(null);
		expect(await reset()).toEqual({ success: true, message: "done" });
	});

	it("refuses resetData to a paired device and runs it for the owner", async () => {
		const settings = {
			activeRunCount: vi.fn(async () => 0),
			resetData: vi.fn(async () => ({ success: true, message: "done" })),
		};
		const h = dangerHandlers(settings);

		await expect(
			h.resetData({ input: { confirmation: "RESET" }, context: paired }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(settings.resetData).not.toHaveBeenCalled();

		await expect(
			h.resetData({ input: { confirmation: "RESET" }, context: host }),
		).resolves.toEqual({ success: true, message: "done" });
		expect(settings.resetData).toHaveBeenCalledOnce();
	});

	it("refuses factoryReset to a paired device and runs it for the owner", async () => {
		const settings = {
			activeRunCount: vi.fn(async () => 0),
			factoryReset: vi.fn(async () => ({ success: true, message: "done" })),
		};
		const h = dangerHandlers(settings);

		await expect(
			h.factoryReset({ input: { confirmation: "FACTORY RESET" }, context: paired }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(settings.factoryReset).not.toHaveBeenCalled();

		await expect(
			h.factoryReset({ input: { confirmation: "FACTORY RESET" }, context: host }),
		).resolves.toEqual({ success: true, message: "done" });
		expect(settings.factoryReset).toHaveBeenCalledOnce();
	});
});

describe("SettingsController usage data", () => {
	function setup() {
		const telemetry = telemetryStub();
		const controller = new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetry,
			{} as UpdateService,
			{} as DiagnosticsService,
			{} as HarnessRefreshService,
			{} as AgentSetupService,
		);
		const update = (input: unknown, context: typeof host) =>
			call(controller.telemetry().update, input as never, {
				context: context as never,
			});
		return { telemetry, update };
	}

	it("refuses a paired device and passes the owner's choice through unchanged", async () => {
		const { telemetry, update } = setup();
		const input = { choice: "off" };
		await expect(update(input, paired)).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "Only the owner can change usage data.",
		});
		expect(telemetry.update).toHaveBeenCalledTimes(0);

		await expect(update(input, host)).resolves.toEqual({
			choice: "off", enabled: false, forcedOff: false, recentlySent: [],
		});
		expect(telemetry.update).toHaveBeenCalledExactlyOnceWith(input);
	});

	it("requires a choice and rejects the obsolete fields and unknown keys", async () => {
		const { telemetry, update } = setup();
		const invalid = [
			{},
			{ choice: null },
			{ choice: "later" },
			{ choice: "off", enabled: false },
			{ choice: "off", noticed: true },
			{ choice: "off", dismissed: true },
			{ choice: "off", unknown: true },
		];
		const outcomes = await Promise.allSettled(invalid.map((input) => update(input, host)));
		expect(outcomes).toEqual(
			invalid.map(() => ({
				status: "rejected",
				reason: expect.objectContaining({ code: "BAD_REQUEST" }),
			})),
		);
		expect(telemetry.update).toHaveBeenCalledTimes(0);
	});
});

describe("SettingsController host-only update routes (#724)", () => {
	type Proc = { "~orpc": { handler: (a: unknown) => Promise<unknown> } };

	function controller(update: Partial<UpdateService>, diagnostics: Partial<DiagnosticsService>) {
		return new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetryStub(),
			update as UpdateService,
			diagnostics as DiagnosticsService,
			{} as HarnessRefreshService,
		{} as AgentSetupService,
		);
	}

	it("refuses diagnostics to a paired device and runs them for the host", async () => {
		const run = vi.fn(() => ({ checks: [], ranAt: "now" }));
		const about = controller({}, { run }).about() as unknown as Record<string, Proc>;
		await expect(
			about.diagnostics["~orpc"].handler({ input: undefined, context: paired }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await about.diagnostics["~orpc"].handler({ input: undefined, context: host });
		expect(run).toHaveBeenCalledOnce();
	});

	it("refuses Check now to a paired device and runs it for the host", async () => {
		const aboutFor = vi.fn(async () => ({}));
		const update = controller({ aboutFor } as never, {}).update() as unknown as Record<string, Proc>;
		await expect(update.check["~orpc"].handler({ input: undefined, context: paired })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(aboutFor).not.toHaveBeenCalled();
		await update.check["~orpc"].handler({ input: undefined, context: host });
		expect(aboutFor).toHaveBeenCalledWith(true, true);
	});

	it("passes who is asking to install, and maps a refusal to its status", async () => {
		const { UpdateRefused } = await import("./update.service.js");
		const install = vi.fn(async () => {
			throw new UpdateRefused("FORBIDDEN", "host only");
		});
		const update = controller({ install }, {}).update() as unknown as Record<string, Proc>;
		await expect(
			update.install["~orpc"].handler({ input: { version: "9.9.9" }, context: paired }),
		).rejects.toMatchObject({ code: "FORBIDDEN", message: "host only" });
		expect(install).toHaveBeenCalledWith("9.9.9", false, undefined);
	});

	it("passes who is asking to take back a held install, and maps a refusal to its status", async () => {
		const { UpdateRefused } = await import("./update.service.js");
		const status = { phase: "idle" as const, version: "1.0.0", draining: false, upgradeCommand: "pl upgrade" };
		const cancelHeld = vi
			.fn<UpdateService["cancelHeld"]>()
			.mockImplementationOnce(() => {
				throw new UpdateRefused("FORBIDDEN", "host only");
			})
			.mockReturnValue(status);
		const update = controller({ cancelHeld }, {}).update() as unknown as Record<string, Proc>;
		await expect(
			update.cancelHeld["~orpc"].handler({ input: undefined, context: paired }),
		).rejects.toMatchObject({ code: "FORBIDDEN", message: "host only" });
		await expect(
			update.cancelHeld["~orpc"].handler({ input: undefined, context: host }),
		).resolves.toStrictEqual(status);
		expect(cancelHeld.mock.calls).toStrictEqual([[false], [true]]);
	});
});

describe("SettingsController PrismaLens set routes (#1180 §3.3)", () => {
	type Proc = { "~orpc": { handler: (args: { input: unknown; context: unknown }) => Promise<unknown> } };
	const SOURCE = { agent: "codex", path: "/home/u/.codex/config.toml", key: "docs" };
	// The host's own browser: the owner, from loopback, with a same-host origin.
	const local = {
		request: {
			...host.request,
			socket: { remoteAddress: "127.0.0.1", localPort: 3000 },
			headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
		},
	};

	it("refuses the preview and a reveal to a paired device without reading the source, and answers the host", async () => {
		const preview = vi.fn(async () => ({ shown: "preview" }));
		const reveal = vi.fn(async () => ({ shown: "row" }));
		const routes = new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetryStub(),
			{} as UpdateService,
			{} as DiagnosticsService,
			{} as HarnessRefreshService,
			{ preview, reveal } as unknown as AgentSetupService,
		).agentSetupRoutes() as unknown as Record<string, Proc>;
		const call = async (name: string, input: unknown, context: unknown) => routes[name]?.["~orpc"].handler({ input, context });
		await expect(call("previewSharedServer", { source: SOURCE }, paired)).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(call("revealSharedServerRow", { source: SOURCE, row: 0 }, paired)).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect([preview.mock.calls.length, reveal.mock.calls.length]).toEqual([0, 0]);
		expect(await call("previewSharedServer", { source: SOURCE }, local)).toEqual({ shown: "preview" });
		expect(await call("revealSharedServerRow", { source: SOURCE, row: 0 }, local)).toEqual({ shown: "row" });
	});

	it("lets only an owner change a server's agents, on this computer or another", async () => {
		const setServerAgents = vi.fn(async () => ({ name: "docs" }));
		const route = new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetryStub(),
			{} as UpdateService,
			{} as DiagnosticsService,
			{} as HarnessRefreshService,
			{ setServerAgents, showServer: async (row: unknown) => row } as unknown as AgentSetupService,
		).setToolServerAgents() as unknown as Proc;
		const input = { name: "docs", agents: ["codex"] };
		const call = async (context: unknown) => route["~orpc"].handler({ input, context });
		await expect(call(paired)).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(setServerAgents.mock.calls).toEqual([]);
		const remoteOwner = { request: { ...host.request, socket: { remoteAddress: "192.168.1.20", localPort: 3000 }, headers: {} } };
		expect(await call(remoteOwner)).toEqual({ name: "docs" });
		expect(setServerAgents.mock.calls).toEqual([["docs", ["codex"]]]);
	});

	it("reads a server's definition only to the owner's own session on this computer", async () => {
		const serverDefinition = vi.fn(async () => ({ type: "stdio" }));
		const route = new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetryStub(),
			{} as UpdateService,
			{} as DiagnosticsService,
			{} as HarnessRefreshService,
			{ serverDefinition } as unknown as AgentSetupService,
		).toolServerDefinition() as unknown as Proc;
		const call = async (context: unknown) => route["~orpc"].handler({ input: { name: "docs" }, context });
		const remoteOwner = { request: { ...host.request, socket: { remoteAddress: "192.168.1.20", localPort: 3000 }, headers: {} } };
		await expect(call(paired)).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(call(remoteOwner)).rejects.toMatchObject({ code: "FORBIDDEN", message: "This only works on the computer running PrismaLens." });
		expect(serverDefinition.mock.calls).toEqual([]);
		expect(await call(local)).toEqual({ type: "stdio" });
		expect(serverDefinition.mock.calls).toEqual([["docs"]]);
	});

	it("refuses approving a shared server to an owner session that is not the host's own", async () => {
		const approveSharedServer = vi.fn(async () => ({}));
		const routes = new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetryStub(),
			{} as UpdateService,
			{} as DiagnosticsService,
			{} as HarnessRefreshService,
			{ approveSharedServer } as unknown as AgentSetupService,
		).agentSetupRoutes() as unknown as Record<string, Proc>;
		const remoteOwner = { request: { ...host.request, socket: { remoteAddress: "192.168.1.20", localPort: 3000 }, headers: {} } };
		await expect(
			Promise.resolve().then(() => routes.approveSharedServer["~orpc"].handler({ input: {}, context: remoteOwner })),
		).rejects.toMatchObject({ code: "FORBIDDEN", message: "This only works on the computer running PrismaLens." });
		expect(approveSharedServer).not.toHaveBeenCalled();
	});
});

describe("SettingsController log mark (#1372)", () => {
	function logMark() {
		const controller = new SettingsController(
			{} as SettingsService,
			{} as HarnessService,
			telemetryStub(),
			{} as UpdateService,
			{} as DiagnosticsService,
			{} as HarnessRefreshService,
			{} as AgentSetupService,
		);
		const routes = controller.about() as unknown as Record<
			string,
			{ "~orpc": { handler: (args: { input: { mark: string }; context: unknown }) => Promise<unknown> } }
		>;
		return routes.logMark["~orpc"].handler;
	}

	it("writes the owner's mark at any log level, then answers only after the log transport flushed", async () => {
		const order: string[] = [];
		const mark = vi
			.spyOn(Logger, "mark")
			.mockImplementation((m: string) => void order.push(`mark ${m}`));
		let flushed = () => {};
		const flush = vi.spyOn(Logger, "flush").mockImplementation(
			() =>
				new Promise<boolean>((resolve) => {
					order.push("flush");
					flushed = () => resolve(true);
				}),
		);
		try {
			let answered = false;
			const answer = logMark()({ input: { mark: "teardown-1" }, context: host }).then(
				(r) => {
					answered = true;
					return r;
				},
			);
			for (let i = 0; i < 10; i++) await Promise.resolve();
			expect([answered, order]).toEqual([false, ["mark Log mark teardown-1", "flush"]]);
			flushed();
			await expect(answer).resolves.toEqual({ written: true });
		} finally {
			mark.mockRestore();
			flush.mockRestore();
		}
	});

	it("answers with an error when the log file can't hold the mark", async () => {
		const mark = vi.spyOn(Logger, "mark").mockImplementation(() => {});
		const flush = vi.spyOn(Logger, "flush").mockResolvedValue(false);
		try {
			await expect(
				logMark()({ input: { mark: "teardown-1" }, context: host }),
			).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: "The log file can't be written." });
		} finally {
			mark.mockRestore();
			flush.mockRestore();
		}
	});

	it("refuses a device that is not the owner and writes nothing", async () => {
		const info = vi.spyOn(Logger, "mark");
		try {
			await expect(
				Promise.resolve().then(() =>
					logMark()({ input: { mark: "teardown-1" }, context: paired }),
				),
			).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the owner can mark the log." });
			expect(info).not.toHaveBeenCalled();
		} finally {
			info.mockRestore();
		}
	});
});

describe("About workspace folder", () => {
	it("refuses paired devices and opens the server workspace for the owner", async () => {
		const controller = new SettingsController({} as SettingsService, {} as HarnessService, telemetryStub(), {} as UpdateService, {} as DiagnosticsService, {} as HarnessRefreshService, {} as AgentSetupService);
		const open = controller.about().openFolder;
		await expect(call(open, undefined, { context: paired as never })).rejects.toMatchObject({ code: "FORBIDDEN", message: "This only works on the computer running PrismaLens." });
		expect(launch).not.toHaveBeenCalled();
		const localHost = { request: { ...host.request, socket: { remoteAddress: "127.0.0.1", localPort: 3000 }, headers: { host: "localhost:3000", origin: "http://localhost:3000" } } };
		await expect(call(open, undefined, { context: localHost as never })).resolves.toEqual({ opened: true });
		expect(launch).toHaveBeenCalledExactlyOnceWith(process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open", [getAppDataDir()]);
	});
});
