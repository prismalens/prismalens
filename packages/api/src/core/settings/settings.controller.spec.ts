// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import { ACCESS_SCOPE } from "@prismalens/auth";
import { Logger } from "@prismalens/logger";
import { describe, expect, it, vi } from "vitest";
import type { HarnessService } from "../harness/harness.service.js";
import { SettingsController } from "./settings.controller.js";
import { ActiveRunsError, type SettingsService } from "./settings.service.js";
import { telemetryStub } from "../../../test/factories/index.js";
import type { HarnessRefreshService } from "../harness/harness-refresh.service.js";
import type { AgentSetupService } from "../harness/agent-setup.service.js";
import type { DiagnosticsService } from "./diagnostics.service.js";
import type { UpdateService } from "./update.service.js";

type Handler = (args: { input: { confirmation: string }; context: unknown }) => Promise<unknown>;

const paired = {
	request: {
		operator: {
			device: {
				id: "dev-paired",
				scopes: ["investigate:read", "investigate:operate"],
			},
		},
	},
};
const host = {
	request: {
		operator: {
			device: {
				id: "dev-host",
				scopes: ["investigate:read", "investigate:operate", ACCESS_SCOPE],
			},
		},
	},
};

function dangerHandlers(settings: Partial<SettingsService>) {
	const controller = new SettingsController(
		settings as SettingsService,
		{} as HarnessService,
		telemetryStub(),
		{} as UpdateService,
		{} as DiagnosticsService,
		{} as HarnessRefreshService,
		{} as AgentSetupService,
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
	it("refuses both resets with CONFLICT while an investigation is queued or running", async () => {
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

describe("SettingsController usage data (#673 w45)", () => {
	it("passes the notice and the switch through to the service as sent", async () => {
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
		const update = (
			controller.telemetry() as unknown as Record<
				string,
				{ "~orpc": { handler: (a: { input: unknown; context: unknown }) => Promise<unknown> } }
			>
		).update["~orpc"].handler;
		await update({ input: { enabled: false, dismissed: true }, context: host });
		expect(telemetry.update).toHaveBeenCalledWith({
			enabled: false,
			dismissed: true,
		});
	});

	it("refuses update to a paired device and saves for the owner", async () => {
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
		const update = (
			controller.telemetry() as unknown as Record<
				string,
				{ "~orpc": { handler: (a: { input: unknown; context: unknown }) => Promise<unknown> } }
			>
		).update["~orpc"].handler;
		await expect(async () =>
			update({ input: { enabled: false, dismissed: true }, context: paired }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(telemetry.update).not.toHaveBeenCalled();

		await update({ input: { enabled: false, dismissed: true }, context: host });
		expect(telemetry.update).toHaveBeenCalledWith({
			enabled: false,
			dismissed: true,
		});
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
		expect(install).toHaveBeenCalledWith("9.9.9", false);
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

	it("logs the owner's mark, then answers only after the log transport flushed", async () => {
		const order: string[] = [];
		const writes = vi.spyOn(Logger, "writes").mockReturnValue(true);
		const info = vi
			.spyOn(Logger.prototype, "info")
			.mockImplementation((m: string) => void order.push(`info ${m}`));
		let flushed = () => {};
		const flush = vi.spyOn(Logger, "flush").mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					order.push("flush");
					flushed = resolve;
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
			expect([answered, order]).toEqual([false, ["info Log mark teardown-1", "flush"]]);
			flushed();
			await expect(answer).resolves.toEqual({ written: true });
			expect(writes).toHaveBeenCalledWith("info");
		} finally {
			writes.mockRestore();
			info.mockRestore();
			flush.mockRestore();
		}
	});

	it("refuses a mark the log level would not write, and writes nothing", async () => {
		const writes = vi.spyOn(Logger, "writes").mockReturnValue(false);
		const info = vi.spyOn(Logger.prototype, "info");
		try {
			await expect(
				Promise.resolve().then(() =>
					logMark()({ input: { mark: "teardown-1" }, context: host }),
				),
			).rejects.toMatchObject({
				code: "PRECONDITION_FAILED",
				message: "The log level writes no info record, so the mark would not reach the log.",
			});
			expect(info).not.toHaveBeenCalled();
		} finally {
			writes.mockRestore();
			info.mockRestore();
		}
	});

	it("refuses a device that is not the owner and writes nothing", async () => {
		const info = vi.spyOn(Logger.prototype, "info");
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
