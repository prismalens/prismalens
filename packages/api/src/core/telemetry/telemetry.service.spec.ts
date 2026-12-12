// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_IDS } from "@prismalens/config/harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service.js";
import {
	ALLOWED_PROPERTY_VALUES,
	classifyError,
	DURATION_BUCKETS,
	durationBucket,
	ERROR_CLASSES,
	integrationKindFor,
	runMode,
	build,
	sanitize,
	type TelemetryEvent,
	type TelemetryEventProps,
	TelemetryService,
	telemetryForcedOff,
	telemetryInternal,
	triggerFor,
} from "./telemetry.service.js";

function fakePrisma() {
	const rows = new Map<string, { value: string }>();
	return {
		rows,
		setting: {
			findUnique: vi.fn(
				async ({ where }: { where: { key: string } }) =>
					rows.get(where.key) ?? null,
			),
			upsert: vi.fn(
				async ({
					where,
					create,
					update,
				}: {
					where: { key: string };
					create: { value: string };
					update: { value: string };
				}) => {
					rows.set(where.key, { value: rows.has(where.key) ? update.value : create.value });
				},
			),
		},
	};
}

function setup(
	clock?: () => Date,
	env: NodeJS.ProcessEnv = process.env,
	version = "0.0.1",
) {
	const prisma = fakePrisma();
	const fetchImpl = vi.fn(
		async (_url: string, _init: RequestInit) =>
			new Response(null, { status: 200 }),
	);
	const boot = () =>
		new TelemetryService(
			prisma as unknown as PrismaService,
			fetchImpl as unknown as typeof fetch,
			clock,
			env,
			version,
		);
	const service = boot();
	const sent = () =>
		fetchImpl.mock.calls.map(
			([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>,
		);
	const events = () => sent().map((e) => e.event);
	const propsOf = (index: number) =>
		sent()[index].properties as Record<string, unknown>;
	/** Start send-path tests with a saved choice and the two install events. */
	const optIn = async () => {
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({
				installId: "install-1",
				choice: "on",
				chosenAt: "2026-09-24T00:00:00.000Z",
			}),
		});
		await service.checkInstallActive();
	};
	const stored = () =>
		JSON.parse(prisma.rows.get("TELEMETRY")?.value ?? "null") as Record<
			string,
			unknown
		> | null;
	return {
		prisma,
		service,
		boot,
		fetchImpl,
		sent,
		events,
		propsOf,
		optIn,
		stored,
	};
}

/**
 * Holds the next row upsert until `release()`. Race `reached` against the caller,
 * then check `row()`: it stays undefined if the caller finished without writing.
 */
function pauseNextUpsert(prisma: ReturnType<typeof fakePrisma>) {
	const write = prisma.setting.upsert.getMockImplementation();
	if (!write) throw new Error("fakePrisma has no upsert to pause");
	let release = () => {};
	const gate = new Promise<void>((r) => {
		release = r;
	});
	let signal = () => {};
	const reached = new Promise<void>((r) => {
		signal = r;
	});
	let row: Record<string, unknown> | undefined;
	prisma.setting.upsert.mockImplementationOnce(async (args) => {
		row = JSON.parse(args.create.value) as Record<string, unknown>;
		signal();
		await gate;
		return write(args);
	});
	return { reached, release: () => release(), row: () => row };
}

/**
 * Pin every force-off input, so what these tests assert depends on the code
 * rather than on the shell that started them.
 *
 * All three are read from the live `process.env` on each capture, by design.
 * `CI` is the one that bites hardest — it is set in GitHub Actions and not on a
 * laptop, so a send-path test would pass locally and fail only in CI — but a
 * developer with `PRISMALENS_TELEMETRY=off` or `DO_NOT_TRACK=1` exported would
 * see the same class of failure, in the opposite direction. The individual
 * force-off cases stub their own variable afterwards, which overrides this.
 */
beforeEach(() => {
	vi.stubEnv("CI", "");
	vi.stubEnv("PRISMALENS_TELEMETRY", "");
	vi.stubEnv("DO_NOT_TRACK", "");
	vi.stubEnv("PRISMALENS_NOTICE_TTY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("Telemetry consent regressions", () => {
	it("does not consume setup when opted out between marker and send", async () => {
		const { service, prisma, events, stored } = setup();
		prisma.rows.set("TELEMETRY", { value: JSON.stringify({ installId: "install-1", choice: "on", chosenAt: "2026-10-06T10:00:00.000Z" }) });
		const held = pauseNextUpsert(prisma);
		const check = service.checkInstallActive();
		await Promise.race([held.reached, check]);
		const save = service.update({ choice: "off" });
		held.release();
		await Promise.all([check, save]);
		expect(events()).toEqual([]);
		expect(stored()).toMatchObject({ choice: "off" });
		expect(stored()).not.toHaveProperty("setupReported");
	});

	it("reports a view after consent even if the same report was viewed before consent", async () => {
		const { service, sent } = setup();
		await service.captureReportViewed("inv-1");
		expect(sent()).toEqual([]);
		await service.update({ choice: "on" });
		await service.captureReportViewed("inv-1");
		await service.captureReportViewed("inv-1");
		const views = sent().filter((event) => event.event === "report_viewed");
		expect(views).toHaveLength(1);
		expect(views[0]).toMatchObject({ event: "report_viewed", properties: { app_version: "0.0.1" } });
		expect(JSON.stringify(views[0])).not.toContain("inv-1");
	});

	it("reports setup and activity when opting in without waiting for the hourly check", async () => {
		const { service, events } = setup();
		await service.update({ choice: "on" });
		for (let i = 0; i < 50; i++) await Promise.resolve();
		expect(events()).toEqual(["setup_completed", "install_active"]);
	});

	it("returns the written off choice when a subsequent read fails", async () => {
		const { service, prisma } = setup();
		const write = prisma.setting.upsert.getMockImplementation();
		if (!write) throw new Error("fakePrisma has no upsert");
		prisma.setting.upsert.mockImplementationOnce(async (args) => {
			await write(args);
			prisma.setting.findUnique.mockRejectedValueOnce(new Error("read failed"));
		});
		await expect(service.update({ choice: "off" })).resolves.toEqual({ choice: "off", enabled: false, forcedOff: false, recentlySent: [] });
	});

	it("fakePrisma stores the update value when a row already exists", async () => {
		const prisma = fakePrisma();
		prisma.rows.set("TELEMETRY", { value: "old" });
		await prisma.setting.upsert({ where: { key: "TELEMETRY" }, create: { value: "create" }, update: { value: "update" } });
		expect(prisma.rows.get("TELEMETRY")).toEqual({ value: "update" });
	});
});

describe("TelemetryService explicit consent", () => {
	it("creates an unset row on first boot and sends nothing", async () => {
		const { service, events, stored } = setup();
		await service.onApplicationBootstrap();
		service.onModuleDestroy();
		await service.capture("service_added", { source: "git" });
		await service.captureFirstWebhook("prometheus");
		expect(events()).toEqual([]);
		expect(await service.isEnabled()).toBe(false);
		expect(stored()).toEqual({
			installId: expect.stringMatching(
				/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
			),
			choice: null,
			chosenAt: null,
		});
	});

	it.each([
		{
			name: "an old notice row",
			row: {
				enabled: true,
				installId: "install-1",
				noticedAt: "2026-10-06T10:00:00.000Z",
				dismissedAt: "2026-10-06T11:00:00.000Z",
			},
		},
		{
			name: "a #602 row",
			row: { enabled: false, installId: "install-1" },
		},
		{
			name: "an on choice missing chosenAt",
			row: { installId: "install-1", choice: "on" },
		},
		{
			name: "an install-id-only row",
			row: { installId: "install-1" },
		},
	])("replaces $name with an unset row and sends nothing", async ({ row }) => {
		const { prisma, service, events, stored } = setup(() => new Date("2026-10-07T10:00:00.000Z"));
		const original = JSON.stringify(row);
		prisma.rows.set("TELEMETRY", { value: original });
		await service.onApplicationBootstrap();
		service.onModuleDestroy();
		await service.capture("service_added", { source: "git" });
		await service.captureFirstWebhook("prometheus");
		expect.soft(await service.getSettings()).toEqual({
			choice: null,
			enabled: false,
			forcedOff: false,
			recentlySent: [],
		});
		expect.soft(await service.isEnabled()).toBe(false);
		expect.soft(events()).toEqual([]);
		expect(stored()).toEqual({ installId: expect.stringMatching(/^[0-9a-f-]{36}$/), choice: null, chosenAt: null });
		expect(stored()?.installId).not.toBe(row.installId);
		expect(prisma.setting.upsert).toHaveBeenCalledTimes(1);
	});

	it("stamps an on choice and sends a capture in the same process", async () => {
		const chosenAt = "2026-10-07T10:00:00.000Z";
		const { service, prisma, events, stored } = setup(() => new Date(chosenAt));
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({ installId: "install-1", choice: null, chosenAt: null }),
		});
		const saved = await service.update({ choice: "on" });
		await service.capture("service_added", { source: "git" });

		expect.soft(events().filter((event) => event === "service_added")).toEqual([
			"service_added",
		]);
		expect.soft(saved).toMatchObject({ choice: "on", enabled: true, forcedOff: false });
		expect.soft(await service.isEnabled()).toBe(true);
		expect(stored()).toMatchObject({ installId: "install-1", choice: "on", chosenAt });
	});

	it("sends nothing for a capture queued before the off write completes or after it", async () => {
		const { service, prisma, events, stored } = setup(() => new Date("2026-10-07T10:00:00.000Z"));
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({ installId: "install-1", choice: "on", chosenAt: "2026-10-06T10:00:00.000Z" }),
		});
		const held = pauseNextUpsert(prisma);
		const save = service.update({ choice: "off" });
		await Promise.race([held.reached, save]);
		const queued = service.capture("service_added", { source: "git" });
		held.release();
		const [saved] = await Promise.all([save, queued]);
		await service.capture("report_viewed", {});

		expect(saved).toMatchObject({ choice: "off", enabled: false, forcedOff: false });
		expect(stored()).toMatchObject({ choice: "off", chosenAt: "2026-10-07T10:00:00.000Z" });
		expect(await service.isEnabled()).toBe(false);
		expect(events()).toEqual([]);
	});

	it.each([
		["PRISMALENS_TELEMETRY", "off"],
		["DO_NOT_TRACK", "1"],
		["CI", "true"],
	])("%s=%s disables sending despite a saved on choice", async (name, value) => {
		vi.stubEnv(name, value);
		const { prisma, service, events } = setup();
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({ installId: "install-1", choice: "on", chosenAt: "2026-10-06T10:00:00.000Z" }),
		});
		await service.checkInstallActive();
		await service.captureFirstWebhook("prometheus");
		await service.capture("service_added", { source: "git" });
		expect(await service.getSettings()).toEqual({
			choice: "on", enabled: false, forcedOff: true, recentlySent: [],
		});
		expect(await service.isEnabled()).toBe(false);
		expect(events()).toEqual([]);
	});

	it("ignores PRISMALENS_NOTICE_TTY on first boot and restart", async () => {
		let now = new Date("2026-10-07T10:00:00.000Z");
		const { service, boot, events, stored } = setup(() => now);
		vi.stubEnv("PRISMALENS_NOTICE_TTY", "1");
		await service.onApplicationBootstrap();
		service.onModuleDestroy();
		const beforeRestart = stored();
		now = new Date("2026-10-07T11:00:00.000Z");
		const next = boot();
		await next.onApplicationBootstrap();
		next.onModuleDestroy();
		await next.capture("service_added", { source: "git" });

		expect.soft(beforeRestart).toMatchObject({ choice: null, chosenAt: null });
		expect.soft(stored()).toEqual(beforeRestart);
		expect.soft(await next.isEnabled()).toBe(false);
		expect(events()).toEqual([]);
	});

	it("replaces an invalid row before saving a choice", async () => {
		const chosenAt = "2026-10-07T10:00:00.000Z";
		const { prisma, service, stored } = setup(() => new Date(chosenAt));
		const persistent = {
			installId: "install-1",
			setupReported: true,
			firstWebhookReported: true,
			lastActiveDay: "2026-10-06",
		};
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({
				...persistent,
				enabled: true,
				noticedAt: "2026-10-06T10:00:00.000Z",
				dismissedAt: "2026-10-06T11:00:00.000Z",
			}),
		});
		await service.update({ choice: "off" });

		expect(stored()).toEqual({ installId: expect.stringMatching(/^[0-9a-f-]{36}$/), choice: "off", chosenAt });
		expect(stored()?.installId).not.toBe(persistent.installId);
	});
});

describe("TelemetryService (#602)", () => {
	it("reports setup once, then events with only the allowed fields", async () => {
		const { service, optIn, sent, propsOf } = setup();
		await optIn();
		await service.checkInstallActive();
		await service.capture("run_started", {
			harness: "opencode",
			trigger: "webhook",
		});

		const events = sent();
		expect(events.map((e) => e.event)).toEqual([
			"setup_completed",
			"install_active",
			"run_started",
		]);
		expect(Object.keys(events[2]).sort()).toEqual([
			"api_key",
			"distinct_id",
			"event",
			"properties",
			"timestamp",
		]);
		expect(Object.keys(propsOf(2)).sort()).toEqual([
			"$geoip_disable",
			"$lib",
			"$lib_version",
			"$process_person_profile",
			"app_version",
			"arch",
			"build",
			"harness",
			"node_major",
			"os",
			"run_mode",
			"trigger",
		]);
		expect(events[2].distinct_id).toBe(events[0].distinct_id);
	});

	it("disables PostHog's server-side geolocation on every event", async () => {
		const { service, optIn, sent, propsOf } = setup();
		await optIn();
		await service.capture("report_viewed", {});
		expect(sent()).toHaveLength(3);
		for (let i = 0; i < 3; i++) {
			// Without this PostHog attaches $ip and city-level $geoip_* at ingest.
			expect(propsOf(i).$geoip_disable).toBe(true);
			expect(propsOf(i).$process_person_profile).toBe(false);
		}
	});

	it("identifies itself in place of an SDK, at the app version", async () => {
		const { optIn, propsOf } = setup();
		await optIn();
		expect(propsOf(0).$lib).toBe("prismalens-api");
		expect(propsOf(0).$lib_version).toBe(propsOf(0).app_version);
		expect(typeof propsOf(0).app_version).toBe("string");
	});

	it("carries the common fields on every event", async () => {
		const { optIn, propsOf } = setup();
		await optIn();
		expect(propsOf(0).run_mode).toBe("npm");
		expect(propsOf(0).build).toBe("dev");
		expect(propsOf(0).os).toBe(process.platform);
		expect(propsOf(0).arch).toBe(process.arch);
		expect(propsOf(0).node_major).toBe(
			Number.parseInt(process.versions.node, 10),
		);
	});

	it("reports one terminal state per investigation, as a bucket and a class", async () => {
		const { service, optIn, sent, propsOf } = setup();
		await optIn();
		const startedAt = new Date(Date.now() - 3 * 60_000);
		await service.captureFinished("inv-1", "failed", {
			startedAt,
			error: "claude not found on PATH",
		});
		await service.captureFinished("inv-1", "failed", { startedAt });
		await service.captureFinished("inv-2", "completed", { startedAt });
		const finished = sent().filter(
			(e) => e.event === "run_finished",
		);
		expect(finished).toHaveLength(2);
		expect(propsOf(2)).toMatchObject({
			state: "failed",
			duration_bucket: "1-5m",
			error_class: "harness_unavailable",
		});
		expect(propsOf(3)).toMatchObject({
			state: "completed",
			error_class: "none",
		});
	});

	it("reports a report view once per investigation, not once per poll", async () => {
		const { service, optIn, sent } = setup();
		await optIn();
		await service.captureReportViewed("inv-1");
		await service.captureReportViewed("inv-1");
		await service.captureReportViewed("inv-2");
		expect(sent().filter((e) => e.event === "report_viewed")).toHaveLength(2);
	});

	it("reports the first webhook once per install, and remembers it on disk", async () => {
		const { prisma, service, optIn, sent } = setup();
		await optIn();
		await service.captureFirstWebhook("prometheus");
		await service.captureFirstWebhook("prometheus");
		await service.captureFirstWebhook("generic");
		expect(
			sent().filter((e) => e.event === "first_webhook_received"),
		).toHaveLength(1);

		// A restart must not re-report it: the marker lives beside the install id.
		const restarted = new TelemetryService(
			prisma as unknown as PrismaService,
			(async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
		);
		expect(
			JSON.parse(prisma.rows.get("TELEMETRY")?.value ?? "{}")
				.firstWebhookReported,
		).toBe(true);
		await expect(
			restarted.captureFirstWebhook("generic"),
		).resolves.toBeUndefined();
	});

	it("isEnabled answers before a caller gathers properties", async () => {
		const { service, optIn } = setup();
		expect(await service.isEnabled()).toBe(false);
		await optIn();
		expect(await service.isEnabled()).toBe(true);
		vi.stubEnv("PRISMALENS_TELEMETRY", "off");
		expect(await service.isEnabled()).toBe(false);
	});

	it("never throws when the network fails", async () => {
		const { service, optIn, fetchImpl } = setup();
		await optIn();
		fetchImpl.mockRejectedValue(new TypeError("fetch failed"));
		await expect(
			service.capture("service_added", { source: "git" }),
		).resolves.toBeUndefined();
	});

	it("derives run_mode from PRISMALENS_RUN_MODE", async () => {
		const { service, optIn, propsOf } = setup();
		await optIn();

		vi.stubEnv("PRISMALENS_RUN_MODE", "electron");
		await service.capture("report_viewed", {});

		vi.stubEnv("PRISMALENS_RUN_MODE", "something-else");
		await service.capture("incident_closed", {});

		expect(propsOf(2).run_mode).toBe("electron");
		expect(propsOf(3).run_mode).toBe("npm");

		expect(runMode({ PRISMALENS_RUN_MODE: "electron" })).toBe("electron");
		expect(runMode({ PRISMALENS_RUN_MODE: "npm" })).toBe("npm");
		expect(runMode({})).toBe("npm");
		expect(runMode({ PRISMALENS_RUN_MODE: "other" }, "/usr/bin/node")).toBe("npm");
		expect(runMode({ PRISMALENS_INSTALL: "standalone" }, "/x/node")).toBe(
			"installer",
		);
		expect(
			runMode({}, "/opt/homebrew/Cellar/prismalens/0.5.1/libexec/node/bin/node"),
		).toBe("homebrew");
		expect(
			runMode({}, "C:\\Users\\me\\scoop\\apps\\prismalens\\0.5.1\\node\\node.exe"),
		).toBe("scoop");

	});

	it("reports build=release only for a published release, 0.5.0 or later without a pre-release suffix", async () => {
		vi.stubEnv("NODE_ENV", "production");
		const checkout = setup(undefined, process.env, "0.0.1");
		await checkout.optIn();
		expect(checkout.propsOf(0).build).toBe("dev");
		expect(checkout.propsOf(0).app_version).toBe("0.0.1");

		vi.stubEnv("NODE_ENV", "development");
		const published = setup(undefined, process.env, "0.5.3");
		await published.optIn();
		expect(published.propsOf(0).build).toBe("release");

		expect(build("0.5.3")).toBe("release");
		expect(build("0.5.0")).toBe("release");
		expect(build("0.6.0")).toBe("release");
		expect(build("1.0.0")).toBe("release");
		expect(build("0.6.0-rc.1")).toBe("dev");
		expect(build("0.5.0-rc.3")).toBe("dev");
		expect(build("0.4.9")).toBe("dev");
		expect(build("0.0.2")).toBe("dev");
		expect(build("0.0.0")).toBe("dev");
		expect(build("")).toBe("dev");
	});

	it("PRISMALENS_TELEMETRY=internal sends under an internal- id and keeps the stored id", async () => {
		vi.stubEnv("PRISMALENS_TELEMETRY", "internal");
		const { service, optIn, sent, stored } = setup();
		await optIn();
		await service.capture("report_viewed", {});
		expect(sent().map((e) => e.distinct_id)).toEqual([
			"internal-install-1",
			"internal-install-1",
			"internal-install-1",
		]);
		expect(stored()?.installId).toBe("install-1");
		const recent = (await service.getSettings()).recentlySent;
		expect(recent[0].payload.distinct_id).toBe("internal-install-1");
		expect((await service.getSettings()).forcedOff).toBe(false);

		vi.stubEnv("PRISMALENS_TELEMETRY", "");
		await service.capture("incident_closed", {});
		expect(sent()[3].distinct_id).toBe("install-1");
	});

	it("every payload has timestamp equal to UTC midnight of the injected clock", async () => {
		const clockLate = () => new Date("2026-09-25T23:59:59.999Z");
		const lateSetup = setup(clockLate);
		await lateSetup.optIn();
		await lateSetup.service.capture("report_viewed", {});
		expect(lateSetup.sent().map((event) => event.timestamp)).toEqual(Array(3).fill("2026-09-25T00:00:00.000Z"));

		const clockEarly = () => new Date("2026-09-26T00:01:00.000Z");
		const earlySetup = setup(clockEarly);
		await earlySetup.optIn();
		await earlySetup.service.capture("report_viewed", {});
		expect(earlySetup.sent().map((event) => event.timestamp)).toEqual(Array(3).fill("2026-09-26T00:00:00.000Z"));
	});

	it("sends install_active at most once per UTC day when enabled and not forced off", async () => {
		let currentTime = new Date("2026-09-25T12:00:00.000Z");
		const clock = () => currentTime;
		const { prisma, service, fetchImpl, sent } = setup(clock);
		const active = () => sent().filter((e) => e.event === "install_active");

		// A #602 row the owner declined: bootstrap sends nothing
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({ enabled: false, installId: "install-1" }),
		});
		await service.onApplicationBootstrap();
		expect(sent()).toHaveLength(0);
		service.onModuleDestroy();

		// Opt-in and bootstrap together send one install_active
		await service.update({ choice: "on" });
		await service.onApplicationBootstrap();
		await vi.waitFor(() => expect(active()).toHaveLength(1));

		// Calling bootstrap again the same UTC day sends nothing
		await service.onApplicationBootstrap();
		expect(active()).toHaveLength(1);

		// Simulated restart: new service over the same stored row does not send again the same day
		const restarted = new TelemetryService(
			prisma as unknown as PrismaService,
			fetchImpl as unknown as typeof fetch,
			clock,
		);
		await restarted.onApplicationBootstrap();
		expect(active()).toHaveLength(1);

		// Sent again the next UTC day
		currentTime = new Date("2026-09-26T08:00:00.000Z");
		await restarted.onApplicationBootstrap();
		expect(active()).toHaveLength(2);

		// Nothing when forced off
		currentTime = new Date("2026-09-27T08:00:00.000Z");
		vi.stubEnv("PRISMALENS_TELEMETRY", "off");
		await restarted.onApplicationBootstrap();
		expect(active()).toHaveLength(2);

		// Clean up interval
		service.onModuleDestroy();
		restarted.onModuleDestroy();
	});

	it("restores the previous active day and sends nothing when opting out during the marker write", async () => {
		const { prisma, service, stored, events } = setup(
			() => new Date("2026-09-26T12:00:00.000Z"),
		);
		prisma.rows.set("TELEMETRY", {
			value: JSON.stringify({
				installId: "install-1",
				choice: "on",
				chosenAt: "2026-09-24T00:00:00.000Z",
				setupReported: true,
				lastActiveDay: "2026-09-25",
			}),
		});
		const held = pauseNextUpsert(prisma);
		const check = service.checkInstallActive();
		await Promise.race([held.reached, check]);
		expect(held.row()).toMatchObject({ lastActiveDay: "2026-09-26" });
		const save = service.update({ choice: "off" });
		held.release();
		await Promise.all([check, save]);
		expect(stored()).toMatchObject({
			choice: "off",
			lastActiveDay: "2026-09-25",
		});
		expect(events()).toEqual([]);
	});

	it("an opt-out saved while the daily marker's write is in flight stays off, and nothing is sent or listed (#1243)", async () => {
		let now = new Date("2026-09-25T12:00:00.000Z");
		const { prisma, service, optIn, fetchImpl, events, stored } = setup(
			() => now,
		);
		await optIn();
		expect(events()).toEqual(["setup_completed", "install_active"]);
		const listedBefore = (await service.getSettings()).recentlySent;
		expect(listedBefore.map((e) => e.payload.event)).toEqual([
			"install_active",
			"setup_completed",
		]);
		fetchImpl.mockClear();

		now = new Date("2026-09-26T12:00:00.000Z");
		const held = pauseNextUpsert(prisma);
		const marker = service.checkInstallActive();
		await Promise.race([held.reached, marker]);
		// The held write is the day's marker, carrying consent as it was before the save.
		expect(held.row()).toMatchObject({
			choice: "on",
			lastActiveDay: "2026-09-26",
		});

		const saved = service.update({ choice: "off" });
		// Let the save run as far as it can before the marker's write lands.
		for (let i = 0; i < 50; i++) await Promise.resolve();
		held.release();
		const [acknowledged] = await Promise.all([saved, marker]);

		expect(acknowledged.enabled).toBe(false);
		expect(acknowledged.recentlySent).toEqual(listedBefore);
		expect(stored()?.choice).toBe("off");
		expect(fetchImpl).not.toHaveBeenCalled();
		const after = await service.getSettings();
		expect(after.enabled).toBe(false);
		expect(after.recentlySent).toEqual(listedBefore);

		// Still off on the next day's check.
		now = new Date("2026-09-27T12:00:00.000Z");
		await service.checkInstallActive();
		expect(stored()?.choice).toBe("off");
		expect(fetchImpl).not.toHaveBeenCalled();
		expect((await service.getSettings()).recentlySent).toEqual(listedBefore);
	});

	it("stamps install_active with the UTC midnight of the day it marked, even when the marker write crosses midnight (#1243)", async () => {
		let now = new Date("2026-09-25T12:00:00.000Z");
		const { prisma, service, optIn, fetchImpl, sent, stored } = setup(
			() => now,
		);
		await optIn();
		fetchImpl.mockClear();
		const stamps = () => sent().map((e) => [e.event, e.timestamp]);

		now = new Date("2026-09-26T23:59:59.900Z");
		const held = pauseNextUpsert(prisma);
		const marker = service.checkInstallActive();
		await Promise.race([held.reached, marker]);
		expect(held.row()).toMatchObject({ lastActiveDay: "2026-09-26" });
		// Nothing has gone out yet, so the send happens after the clock has crossed.
		expect(stamps()).toEqual([]);

		now = new Date("2026-09-27T00:00:00.100Z");
		held.release();
		await marker;
		expect(stored()?.lastActiveDay).toBe("2026-09-26");
		expect(stamps()).toEqual([["install_active", "2026-09-26T00:00:00.000Z"]]);

		// The new day is still unmarked: it goes out once, however often it is checked.
		await service.checkInstallActive();
		await service.checkInstallActive();
		expect(stored()?.lastActiveDay).toBe("2026-09-27");
		expect(stamps()).toEqual([
			["install_active", "2026-09-26T00:00:00.000Z"],
			["install_active", "2026-09-27T00:00:00.000Z"],
		]);
	});

	it("maintains a recentlySent ring buffer of the last 20 posted payloads without api_key, newest first", async () => {
		const { service, optIn, fetchImpl } = setup();
		expect((await service.getSettings()).recentlySent).toEqual([]);

		await optIn(); // sends setup_completed and install_active
		const initialSettings = await service.getSettings();
		expect(initialSettings.recentlySent).toHaveLength(2);
		expect(initialSettings.recentlySent[0].payload).not.toHaveProperty("api_key");
		expect(initialSettings.recentlySent[1].payload.event).toBe("setup_completed");

		// Send 25 more events
		for (let i = 1; i <= 25; i++) {
			await service.capture("service_added", { source: "local" });
		}

		const settings = await service.getSettings();
		expect(settings.recentlySent).toHaveLength(20);
		for (const entry of settings.recentlySent) {
			expect(entry.payload).not.toHaveProperty("api_key");
			expect(entry.payload).toHaveProperty("event");
			expect(entry.payload).toHaveProperty("distinct_id");
			expect(entry.payload).toHaveProperty("timestamp");
			expect(entry.payload).toHaveProperty("properties");
		}
		// Newest first: the 25th service_added is index 0
		expect(settings.recentlySent[0].payload.event).toBe("service_added");

		// Pushed when fetch is dispatched, even if fetch fails
		fetchImpl.mockRejectedValue(new Error("network failure"));
		await service.capture("incident_closed", {});
		const afterFailed = await service.getSettings();
		expect(afterFailed.recentlySent[0].payload.event).toBe("incident_closed");
	});
});

/**
 * The property that the whole design rests on. One representative value per
 * event, then an assertion over the payload rather than over the source.
 */
describe("no event property is free text", () => {
	const SAMPLES: { [E in TelemetryEvent]: TelemetryEventProps[E] } = {
		setup_completed: {},
		service_added: { source: "local" },
		integration_configured: { kind: "github" },
		first_webhook_received: { provider: "prometheus" },
		run_started: { harness: "claude-code", trigger: "manual" },
		run_finished: {
			state: "failed",
			duration_bucket: ">15m",
			error_class: "timeout",
		},
		report_viewed: {},
		// Wired at both call sites since #661 merged: the Markdown export route
		// and the Slack delivery attempt.
		report_exported: { target: "markdown" },
		incident_closed: {},
		install_active: {},
	};

	/**
	 * The only strings not drawn from a closed enum. Both are this build's own
	 * version, fixed at compile time — not anything read from the install.
	 */
	const VERSION_FIELDS = ["app_version", "$lib_version"];
	const LIB_FIELDS = ["$lib"];

	it("covers every event in the taxonomy", () => {
		expect(Object.keys(SAMPLES).sort()).toEqual(
			[
				"first_webhook_received",
				"incident_closed",
				"install_active",
				"integration_configured",
				"run_finished",
				"run_started",
				"report_exported",
				"report_viewed",
				"service_added",
				"setup_completed",
			].sort(),
		);
	});

	it("sends only enums, buckets, booleans and bounded numbers", async () => {
		const { service, optIn, sent } = setup();
		await optIn();
		for (const [event, props] of Object.entries(SAMPLES)) {
			await service.capture(
				event as TelemetryEvent,
				props as TelemetryEventProps[TelemetryEvent],
			);
		}
		const events = sent();
		expect(events.length).toBeGreaterThanOrEqual(
			Object.keys(SAMPLES).length,
		);
		for (const payload of events) {
			const props = payload.properties as Record<string, unknown>;
			for (const [key, value] of Object.entries(props)) {
				if (typeof value === "boolean") continue;
				if (VERSION_FIELDS.includes(key)) {
					expect(typeof value).toBe("string");
					continue;
				}
				if (LIB_FIELDS.includes(key)) {
					expect(value).toBe("prismalens-api");
					continue;
				}
				const allowed = ALLOWED_PROPERTY_VALUES[key];
				expect(
					allowed,
					`property "${key}" is not declared in ALLOWED_PROPERTY_VALUES`,
				).toBeDefined();
				if (allowed === "number") {
					expect(Number.isInteger(value)).toBe(true);
					continue;
				}
				expect(
					allowed as readonly unknown[],
					`property "${key}" carried an undeclared value`,
				).toContain(value);
			}
		}
	});

	it("drops an undeclared property or value rather than sending it", () => {
		expect(
			sanitize({
				source: "local",
				// A call site that tried to smuggle content through:
				repo_name: "acme/payments",
				error_class: "a raw error message",
				harness: "some-new-harness",
			}),
		).toEqual({ source: "local" });
	});

	it("declares only closed sets, so a value can never be arbitrary", () => {
		for (const [key, allowed] of Object.entries(ALLOWED_PROPERTY_VALUES)) {
			if (allowed === "number") continue;
			expect(Array.isArray(allowed), `${key} must be a closed set`).toBe(true);
			expect((allowed as readonly unknown[]).length).toBeGreaterThan(0);
		}
	});
});

describe("buckets and classes", () => {
	it("buckets a duration into one of four ranges", () => {
		expect(durationBucket(0)).toBe("<1m");
		expect(durationBucket(59_999)).toBe("<1m");
		expect(durationBucket(60_000)).toBe("1-5m");
		expect(durationBucket(5 * 60_000 - 1)).toBe("1-5m");
		expect(durationBucket(5 * 60_000)).toBe("5-15m");
		expect(durationBucket(15 * 60_000)).toBe(">15m");
		// An unknown start time is not a fingerprint either.
		expect(durationBucket(Number.NaN)).toBe("<1m");
		expect(DURATION_BUCKETS).toContain(durationBucket(1));
	});

	it("reduces an error to a class and never carries its text", () => {
		expect(classifyError("completed", null)).toBe("none");
		expect(classifyError("cancelled", "anything")).toBe("cancelled");
		expect(classifyError("failed", "spawn claude ENOENT")).toBe(
			"harness_unavailable",
		);
		expect(classifyError("failed", "Request timed out after 300s")).toBe(
			"timeout",
		);
		expect(classifyError("failed", "fatal: could not clone repository")).toBe(
			"repo_unavailable",
		);
		expect(classifyError("failed", "401 Unauthorized")).toBe("auth");
		expect(classifyError("failed", "connect ECONNREFUSED 127.0.0.1")).toBe(
			"network",
		);
		expect(classifyError("failed", "process exited with code 2")).toBe(
			"harness_exited",
		);
		expect(
			classifyError("failed", "something nobody has seen before"),
		).toBe("other");
		for (const text of ["", null, undefined]) {
			expect(ERROR_CLASSES).toContain(classifyError("failed", text));
		}
	});

	it("maps a trigger type to how the run was asked for", () => {
		expect(triggerFor("manual")).toBe("manual");
		expect(triggerFor("auto_critical")).toBe("webhook");
		expect(triggerFor("auto_tier")).toBe("webhook");
		expect(triggerFor("alert_threshold")).toBe("webhook");
		// Neither, rather than mislabelled as a webhook.
		expect(triggerFor("scheduled")).toBe("other");
		expect(triggerFor(null)).toBe("other");
		// A chat run says so, whatever started it (#673).
		expect(triggerFor("manual", "chat")).toBe("chat");
		expect(triggerFor("manual", "investigation")).toBe("manual");
	});

	it("reduces an integration template to its vendor", () => {
		expect(integrationKindFor("github-app")).toBe("github");
		expect(integrationKindFor("github-token")).toBe("github");
		expect(integrationKindFor("git-host-token", "github.com")).toBe("github");
		expect(integrationKindFor("git-host-token", "gitlab.com")).toBe("other");
		expect(integrationKindFor("render")).toBe("render");
		expect(integrationKindFor("slack-webhook")).toBe("slack");
		expect(integrationKindFor("some-vendor-nobody-shipped")).toBe("other");
	});

	it("only ever names a harness this build knows", () => {
		expect(ALLOWED_PROPERTY_VALUES.harness).toEqual([...HARNESS_IDS, null]);
	});
});

describe("telemetryForcedOff", () => {
	it("reads off, 0 and false", () => {
		for (const v of ["off", "0", "false", "OFF"]) {
			expect(telemetryForcedOff({ PRISMALENS_TELEMETRY: v })).toBe(true);
		}
		expect(telemetryForcedOff({})).toBe(false);
		expect(telemetryForcedOff({ PRISMALENS_TELEMETRY: "on" })).toBe(false);
		expect(telemetryForcedOff({ PRISMALENS_TELEMETRY: "internal" })).toBe(
			false,
		);
	});

	it("off still wins over internal: it is one variable, and DO_NOT_TRACK or CI beside internal forces off", async () => {
		expect(telemetryInternal({ PRISMALENS_TELEMETRY: " Internal " })).toBe(true);
		expect(telemetryInternal({ PRISMALENS_TELEMETRY: "off" })).toBe(false);
		expect(telemetryInternal({})).toBe(false);
		expect(
			telemetryForcedOff({ PRISMALENS_TELEMETRY: "internal", CI: "true" }),
		).toBe(true);
		expect(
			telemetryForcedOff({ PRISMALENS_TELEMETRY: "internal", DO_NOT_TRACK: "1" }),
		).toBe(true);

		vi.stubEnv("PRISMALENS_TELEMETRY", "off");
		const { service, optIn, sent } = setup();
		await optIn();
		await service.capture("report_viewed", {});
		expect(sent()).toEqual([]);
	});

	it("honours DO_NOT_TRACK, but only when it is actually set", () => {
		expect(telemetryForcedOff({ DO_NOT_TRACK: "1" })).toBe(true);
		expect(telemetryForcedOff({ DO_NOT_TRACK: "true" })).toBe(true);
		expect(telemetryForcedOff({ DO_NOT_TRACK: "0" })).toBe(false);
		expect(telemetryForcedOff({ DO_NOT_TRACK: "" })).toBe(false);
	});

	it("is off in CI, which cannot consent", () => {
		expect(telemetryForcedOff({ CI: "true" })).toBe(true);
		expect(telemetryForcedOff({ CI: "1" })).toBe(true);
		expect(telemetryForcedOff({ CI: "" })).toBe(false);
	});
});
