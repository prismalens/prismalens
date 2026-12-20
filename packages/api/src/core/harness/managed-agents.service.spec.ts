// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { firstValueFrom } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { AgentInstallError } from "./agent-artifact.js";
import { ManagedAgentsService } from "./managed-agents.service.js";

function setup(refresh = true) {
	const deferreds: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
	const channels = {
		refresh: vi.fn().mockResolvedValue(refresh),
		newest: vi.fn().mockResolvedValue({
			version: "1.2.3",
			artifact: { kind: "npm", size: 123, spec: "foo", integrity: "x" },
		}),
	};
	const installs = {
		install: vi.fn(
			(_agent: string, _version: string, _signal: AbortSignal) =>
				new Promise<void>((resolve, reject) => {
					deferreds.push({ resolve, reject });
				}),
		),
		remove: vi.fn().mockResolvedValue(undefined),
		phase: vi.fn().mockReturnValue("downloading"),
	};
	const select = vi.fn().mockResolvedValue(true);
	const harnessService = { prepareManagedSelection: vi.fn(() => select) };
	const modules = { get: () => ({ resetGeneration: () => 0, resetSince: () => false }) };
	const service = new ManagedAgentsService(channels as never, installs as never, harnessService as never, modules as never);
	return { service, channels, installs, harnessService, select, deferreds };
}

const cancelled = () => Object.assign(new Error(), { code: "cancelled" });

describe("ManagedAgentsService", () => {
	it("keeps the install until selection finishes and removal succeeds", async () => {
		const { service, installs, select, deferreds } = setup();
		let finish!: (selected: boolean) => void;
		const selecting = new Promise<void>((entered) => {
			select.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
				finish = resolve;
				entered();
			}));
		});
		await service.offer("codex");
		const outcome = firstValueFrom(service.outcomes);
		const job = service.start("codex", "1.2.3");
		deferreds[0].resolve();
		await selecting;
		await expect(service.maintain("codex", "remove")).rejects.toMatchObject({ code: "CONFLICT" });
		expect(installs.remove).not.toHaveBeenCalled();
		finish(true);
		await expect(outcome).resolves.toMatchObject({ ...job, result: "installed" });
		installs.remove.mockRejectedValueOnce(new AgentInstallError("cleanup"));
		await expect(service.maintain("codex", "remove")).rejects.toMatchObject({
			code: "CONFLICT", message: "Some files couldn't be deleted. Try Remove again.",
		});
		expect(service.status().map(({ id }) => id)).toEqual([job.id]);
		const removing = service.maintain("codex", "remove");
		expect(() => service.start("codex", "1.2.3")).toThrow("This agent's program is changing. Try again when it finishes.");
		await removing;
		expect(service.status()).toEqual([]);
	});

	it("offers the newest npm build when checks are on", async () => {
		const { service } = setup();
		expect(await service.offer("codex")).toEqual({ version: "1.2.3", source: "npm", size: 123 });
	});

	it.each(["cursor", "grok"] as const)("offers nothing for %s even when its refresh is true, and never asks for newest", async (agent) => {
		const { service, channels } = setup(true);
		expect(await service.offer(agent)).toBeNull();
		expect(channels.newest).not.toHaveBeenCalled();
	});

	it("offers nothing for codex when its refresh is false, and never asks for newest", async () => {
		const { service, channels } = setup(false);
		expect(await service.offer("codex")).toBeNull();
		expect(channels.newest).not.toHaveBeenCalled();
	});

	it("starts an install with a unique id and an abort signal, and reports its phase", async () => {
		const { service, installs } = setup();
		await service.offer("codex");
		const op = service.start("codex", "1.2.3");
		expect(op.id).toEqual(expect.any(String));
		expect(installs.install).toHaveBeenCalledWith("codex", "1.2.3", expect.any(AbortSignal), expect.any(Function), undefined);
		expect(service.status()).toEqual([expect.objectContaining({ agent: "codex", id: op.id, phase: "downloading" })]);
	});

	it("rejects a second start while the first is pending, without a second download", async () => {
		const { service, installs } = setup();
		await service.offer("codex");
		service.start("codex", "1.2.3");
		expect(() => service.start("codex", "1.2.3")).toThrow(/already downloading/);
		expect(installs.install).toHaveBeenCalledTimes(1);
	});

	it("rejects a version that was not offered, without a download", async () => {
		const { service, installs } = setup();
		await service.offer("codex");
		expect(() => service.start("codex", "9.9.9")).toThrow(/Check the available version/);
		expect(installs.install).not.toHaveBeenCalled();
	});

	it("aborts the install signal on cancel and reports cancelling", async () => {
		const { service, installs } = setup();
		await service.offer("codex");
		const op = service.start("codex", "1.2.3");
		service.cancel("codex", op.id);
		const signal = installs.install.mock.calls[0][2];
		expect(signal.aborted).toBe(true);
		expect(service.status()[0].phase).toBe("cancelling");
	});

	it("records cancelled when an aborted install rejects with code cancelled, and keeps settings", async () => {
		const { service, select, deferreds } = setup();
		await service.offer("codex");
		const op = service.start("codex", "1.2.3");
		service.cancel("codex", op.id);
		const settled = firstValueFrom(service.outcomes);
		deferreds[0].reject(cancelled());
		await settled;
		expect(service.status()[0].outcome?.result).toBe("cancelled");
		expect(select).not.toHaveBeenCalled();
	});

	it("records failed on any other rejection, and keeps settings", async () => {
		const { service, select, deferreds } = setup();
		await service.offer("codex");
		const op = service.start("codex", "1.2.3");
		const callback = vi.fn();
		service.outcomes.subscribe(callback);
		const settled = firstValueFrom(service.outcomes);
		deferreds[0].reject(new Error("boom"));
		await settled;
		const outcome = service.status()[0].outcome;
		expect(outcome).toEqual({
			id: op.id,
			result: "failed",
			kind: "agent-install",
			agent: "codex",
			version: "1.2.3",
			destination: "agent-settings",
			reason: "Couldn't download this copy.",
			occurredAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
		});
		expect(callback.mock.calls).toEqual([[outcome]]);
		expect(select).not.toHaveBeenCalled();
	});

	it("records installed on success and switches the agent to the managed source", async () => {
		const { service, harnessService, select, deferreds } = setup();
		await service.offer("codex");
		service.start("codex", "1.2.3");
		const settled = firstValueFrom(service.outcomes);
		deferreds[0].resolve();
		await settled;
		expect(service.status()[0].outcome?.result).toBe("installed");
		expect(select).toHaveBeenCalledTimes(1);
		expect(harnessService.prepareManagedSelection).toHaveBeenCalledWith("codex", expect.any(Function));
	});

	it("allows a retry of the offered version after settlement with a new id", async () => {
		const { service, installs, deferreds } = setup();
		await service.offer("codex");
		const first = service.start("codex", "1.2.3");
		const settled = firstValueFrom(service.outcomes);
		deferreds[0].reject(new Error("boom"));
		await settled;
		const second = service.start("codex", "1.2.3");
		expect(second.id).not.toBe(first.id);
		expect(installs.install).toHaveBeenCalledTimes(2);
	});

	it("ignores a stale cancel from a settled attempt so it cannot abort the new one", async () => {
		const { service, installs, deferreds } = setup();
		await service.offer("codex");
		const first = service.start("codex", "1.2.3");
		const settled = firstValueFrom(service.outcomes);
		deferreds[0].reject(new Error("boom"));
		await settled;
		service.start("codex", "1.2.3");
		service.cancel("codex", first.id);
		const secondSignal = installs.install.mock.calls[1][2];
		expect(secondSignal.aborted).toBe(false);
	});
});
