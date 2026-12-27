// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	HARNESS_IDS,
	HARNESS_REGISTRY,
	type HarnessId,
} from "@prismalens/wire/config/harness";
import {
	AgentInstanceIdSchema,
	type AgentReadiness,
	HarnessSettingsSchema,
} from "@prismalens/wire/schemas";
import { z } from "zod";
import { accountStopsOf } from "../agents/harness/account-stops.js";
import { AgentChannels } from "../agents/harness/agent-channels.js";
import { readLaunchCopies } from "../agents/harness/agent-install.service.js";
import type { ResolvedInstance } from "../agents/harness/agent-instance.service.js";
import {
	accountKey,
	agentPair,
	agentReadiness,
	checkInputs,
	checkRuntimeKey,
	replacementNotice,
} from "../agents/harness/agent-readiness.js";
import {
	ChecksSnapshotSchema,
	HarnessModelsService,
} from "../agents/harness/harness-models.service.js";
import { HarnessProbeService } from "../agents/harness/harness-probe.service.js";
import { checksInBackground } from "../agents/harness/harness-refresh.service.js";
import {
	SHARED_SERVERS_KEY,
	StoredServersSchema,
} from "../agents/harness/shared-servers.js";
import { cleanUseDefaults } from "../agents/harness/use-defaults.js";
import {
	DATABASE_FILE,
	existingEncryptionKey,
	homePaths,
	readHomeMarker,
} from "../host/config/index.js";
import { previewLines } from "../host/previews/preview-state.js";
import { TokenVault } from "../integrations/index.js";
import { repeatedRunWarning } from "./run-warning.js";

const status = {
	ready: "Ready",
	off: "Off",
	missing: "Not installed",
	unchecked: "Not checked yet",
	"sign-in-needed": "Sign-in needed",
	"login-unread": "Sign-in not checked",
	"account-stopped": "Provider account stopped it",
	failed: "Check failed",
	incompatible: "Incompatible",
} satisfies Record<AgentReadiness["state"], string>;

const StoredHarnessSettingsSchema = HarnessSettingsSchema.extend({
	useDefaults: z.transform(cleanUseDefaults).optional(),
});

async function snapshot(home: string) {
	const path = join(home, DATABASE_FILE);
	if (!readHomeMarker(home) || !existsSync(path)) return null;
	const { openReadOnlyDatabase } = await import("../store/readonly.js");
	const db = openReadOnlyDatabase(path);
	try {
		const read = async (key: string) => {
			const row = await db.setting.findUnique({
				where: { key },
				select: { value: true },
			});
			return row ? (JSON.parse(row.value) as unknown) : undefined;
		};
		const servers = await db.setting.findUnique({
			where: { key: SHARED_SERVERS_KEY },
			select: { value: true },
		});
		return {
			previews: await previewLines(db),
			unreadable: servers && setReadFailure(servers.value),
			settings: StoredHarnessSettingsSchema.parse(
				(await read("HARNESS")) ?? { harness: "auto" },
			),
			stored: z
				.partialRecord(z.enum(HARNESS_IDS), z.record(z.string(), z.string()))
				.parse((await read("HARNESS_ENV")) ?? {}),
			checks: ChecksSnapshotSchema.safeParse(await read("HARNESS_CHECKS")).data,
			instances: await db.agentInstance.findMany({
				orderBy: { createdAt: "asc" },
			}),
		};
	} finally {
		await db.$disconnect();
	}
}

function setReadFailure(value: string): "decrypt" | "schema" | null {
	try {
		const key = existingEncryptionKey();
		if (!key) return "decrypt";
		const servers = TokenVault.fromHex(key).decryptJSON<unknown>(
			Buffer.from(value, "base64"),
		);
		return StoredServersSchema.safeParse(servers).success ? null : "schema";
	} catch {
		return "decrypt";
	}
}

function decrypted(
	rows: Record<string, string> | undefined,
): Record<string, string> {
	if (!rows || !Object.keys(rows).length) return {};
	const secret = existingEncryptionKey();
	if (!secret) throw new Error("Agent credentials unavailable");
	const vault = TokenVault.fromHex(secret);
	return Object.fromEntries(
		Object.entries(rows).map(([name, value]) => [
			name,
			vault.decryptJSON<string>(Buffer.from(value, "base64")),
		]),
	);
}

export async function agentDoctor(): Promise<string[]> {
	const paths = homePaths();
	const lines = repeatedRunWarning();
	const data = await snapshot(paths.home);
	lines.push(...(data?.previews ?? []));
	if (data?.unreadable)
		lines.push(
			"PrismaLens set: can't be read by this version; nothing is sent until it is.",
		);
	if (data?.unreadable === "schema")
		lines.push(
			"This affects shared servers only. Saved instructions still go to their recipients.",
		);
	const compat = await new AgentChannels({
		home: paths.home,
		checksOn: () => false,
	}).compatibility();
	const settings = {
		...(data?.settings ?? HarnessSettingsSchema.parse({ harness: "auto" })),
		copies: await readLaunchCopies(paths),
	};
	const stored = data?.stored ?? {};
	const models = new HarnessModelsService();
	const probe = new HarnessProbeService(models);
	const logins = new Map<string, ResolvedInstance>(
		HARNESS_IDS.map((id) => [
			id,
			{ key: id, harness: id, id: null, home: null },
		]),
	);
	for (const i of data?.instances ?? []) {
		const harness = HARNESS_IDS.find((id) => id === i.harness);
		if (harness && AgentInstanceIdSchema.safeParse(i.id).success)
			logins.set(i.id, {
				key: i.id,
				harness,
				id: i.id,
				home: join(paths.agentInstance(i.id), "home"),
			});
	}
	models.restore(
		{ v: 1, agents: {}, accountStops: data?.checks?.accountStops },
		() => null,
		(key) => {
			const inst = logins.get(key);
			return inst ? accountKey(inst, settings, stored) : null;
		},
	);
	const saved = Object.fromEntries(
		Object.entries(stored).map(([id, rows]) => [id, Object.keys(rows)]),
	);
	for (const id of HARNESS_IDS) {
		const row = HARNESS_REGISTRY[id];
		if (!row.binary && !settings.localAgent) continue;
		if (row.legacy) {
			const saved =
				settings.harness === id ||
				settings.added?.includes(id) ||
				settings.models?.[id] ||
				Object.keys(stored[id] ?? {}).length > 0 ||
				settings.binaryPaths?.[id] ||
				process.env.PRISMALENS_HARNESS === id;
			const notice = await replacementNotice(id, settings);
			if (notice) {
				if (saved) lines.push(row.label + ": " + notice);
				continue;
			}
			if (!saved && agentPair(id, settings).missing) continue;
		}
		const targets: (ResolvedInstance & { label: string })[] = [
			{ key: id, harness: id, id: null, home: null, label: row.label },
		];
		for (const instance of data?.instances ?? []) {
			if (
				instance.harness !== id ||
				!AgentInstanceIdSchema.safeParse(instance.id).success
			)
				continue;
			targets.push({
				key: instance.id,
				harness: id,
				id: instance.id,
				home: join(paths.agentInstance(instance.id), "home"),
				label: `${row.label} · ${instance.label}`,
			});
		}
		for (const inst of targets) {
			const manualCheck = `${inst.label}: Check in Settings → Agents.`;
			try {
				const pair = agentPair(id, settings);
				const key = checkRuntimeKey(inst, settings, stored, pair);
				const entry = data?.checks?.agents[inst.key];
				if (entry)
					models.restore({ v: 1, agents: { [inst.key]: entry } }, () => key);
				const off = settings.off?.includes(id) ?? false;
				const needsCheck =
					data && !off && !pair.missing && !models.checked(inst.key);
				if (needsCheck && !checksInBackground(id)) {
					lines.push(manualCheck);
					continue;
				}
				const runtime = checkInputs(
					inst,
					settings,
					inst.id || pair.missing ? {} : decrypted(stored[id]),
				);
				if (needsCheck) {
					await probe.check(
						id,
						runtime,
						{ key, current: () => checkRuntimeKey(inst, settings, stored) },
						1,
						{ key: inst.key, requireIsolation: true, nonInteractive: true },
					);
				}
				const checked = models.checked(inst.key);
				const stops = accountStopsOf(
					models.accountStops(),
					id,
					inst.key,
					saved,
				);
				const model =
					settings.models?.[id] ?? models.runModel(id, inst.key, stops);
				const versionRefusal = inst.id
					? models.versionRefusal(id, inst.id)
					: null;
				const verdict = agentReadiness({
					launch: runtime.launch,
					managedMissing: pair.managedMissing,
					compat,
					id,
					isolated: !!inst.id,
					env: inst.id ? {} : { ...process.env, ...runtime.env },
					missing: pair.missing,
					off,
					checked,
					model,
					stops,
					versionRefusal,
				});
				lines.push(
					`${doctorLabel(inst.label, verdict)}: ${doctorDetail(id, verdict, versionRefusal)}`,
				);
			} catch {
				lines.push(manualCheck);
			}
		}
	}
	return lines;
}

function doctorLabel(
	label: string,
	{ binary, adapter, rating }: AgentReadiness,
) {
	let line = label;
	if (binary?.version) {
		const source =
			binary.source === "managed"
				? "PrismaLens copy"
				: `your install, ${binary.path}`;
		line += ` ${binary.version} (${source})`;
	}
	if (adapter?.version)
		line += ` · adapter ${adapter.version} (${adapter.source === "own" ? "your install" : "PrismaLens copy"})`;
	if (rating && rating.rating !== "supported")
		line += `: ${rating.rating === "broken" ? "broken" : "limited support"}: ${rating.note ?? ""}`;
	return line;
}

function doctorDetail(
	id: HarnessId,
	verdict: AgentReadiness,
	refusal: string | null,
) {
	const row = HARNESS_REGISTRY[id];
	if (verdict.missing !== null) {
		if (verdict.fellBack === "managed-missing")
			return `${verdict.missing} missing. Repair in Settings → Agents → ${row.label}`;
		const url =
			row.installUrl ??
			(row.channel && "npm" in row.channel
				? `https://www.npmjs.com/package/${row.channel.npm}`
				: row.install);
		return `${verdict.missing} missing. Install: ${url}`;
	}
	return `${refusal ?? status[verdict.state]}${verdict.shared ? " (shared sign-in)" : ""}`;
}
