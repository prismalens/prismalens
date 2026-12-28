// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	acpPlatform,
	bundledDistributions,
} from "@prismalens/wire/config/acp-registry";
import { HARNESS_REGISTRY } from "@prismalens/wire/config/harness";
import { checkPlatform } from "npm-install-checks";
import pacote from "pacote";
import { z } from "zod";
import * as clock from "../../host/clock.js";
import { rename, rm } from "../../host/config/held-files.js";
import {
	bundledAgentCompat,
	type ComponentId,
	compareVersions,
	isNewer,
	managedComponents,
	readAgentCompat,
} from "../../host/config/index.js";
import {
	AgentInstallError,
	type Artifact,
	npmOptions,
	publicDownload,
} from "./agent-artifact.js";

interface ChannelOptions {
	home: string;
	registry?: string;
	acpUrl?: string;
	compatUrl?: string;
	checksOn: () => boolean | Promise<boolean>;
}
type Offer = { version: string; artifact: Artifact };
const hour = 3_600_000;
const binary = z.object({
	archive: z.string().url(),
	cmd: z.string().min(1),
	args: z.array(z.string()).default([]),
	sha256: z
		.string()
		.regex(/^[a-f0-9]{64}$/i)
		.optional(),
});
const distribution = z.object({
	id: z.string(),
	version: z.string().regex(/^\d[\w.+-]*$/),
	distribution: z.object({ binary: z.record(z.string(), z.unknown()) }),
});
const ADAPTERS = "@prismalens/agent-adapters";
type AdapterManifest = pacote.Manifest & {
	prismalens?: { adapters?: Record<string, string> };
};
function adapterVendor(component: ComponentId) {
	return Object.values(HARNESS_REGISTRY).find(
		(row) => row.managed?.adapter === component,
	)?.adapterPackage;
}
const registry = z.object({ agents: z.array(z.unknown()).min(1) });

async function cacheJson(dir: string, name: string, value: unknown) {
	const temp = join(dir, `.cache-${randomUUID()}`);
	await mkdir(dir, { recursive: true });
	try {
		await writeFile(temp, JSON.stringify(value), { flag: "wx" });
		await rename(temp, join(dir, name));
	} finally {
		await rm(temp, { force: true });
	}
}
async function json(url: string) {
	const response = await publicDownload(url, AbortSignal.timeout(15000));
	return response.json();
}

export class AgentChannels {
	private readonly cache: string;
	private compatDue = 0;
	private registryDue = 0;
	private distributions: unknown[] = bundledDistributions;
	private reading?: Promise<void>;
	private readonly packuments = new Map<
		string,
		Promise<pacote.Packument & pacote.PackumentResult>
	>();
	constructor(private readonly options: ChannelOptions) {
		this.cache = join(options.home, "cache", "agents");
	}

	async compatibility() {
		try {
			return readAgentCompat(
				JSON.parse(await readFile(join(this.cache, "compat.json"), "utf8")),
			);
		} catch {
			return bundledAgentCompat;
		}
	}

	async refresh() {
		if (!(await this.options.checksOn())) return false;
		if (clock.now() < this.compatDue) return true;
		this.compatDue = clock.now() + hour;
		await json(
			this.options.compatUrl ??
				"https://raw.githubusercontent.com/prismalens/prismalens/agent-compat/agent-compat.json",
		)
			.then((raw) => cacheJson(this.cache, "compat.json", readAgentCompat(raw)))
			.catch(() => undefined);
		return true;
	}

	private async archive(id: string, pin?: string): Promise<Offer | null> {
		const platform = acpPlatform(process.platform, process.arch);
		if (pin && !/^\d[\w.+-]*$/.test(pin)) return null;
		const name = `${id}-${platform}-${pin}.json`;
		if (clock.now() >= this.registryDue) {
			this.registryDue = clock.now() + hour;
			this.reading = json(
				this.options.acpUrl ??
					"https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
			)
				.then((raw) => {
					this.distributions = registry.parse(raw).agents;
				})
				.catch(() => undefined);
		}
		await this.reading;
		const item = distribution.safeParse(
			this.distributions.find(
				(agent) =>
					typeof agent === "object" &&
					agent !== null &&
					"id" in agent &&
					agent.id === id,
			),
		);
		const current =
			item.success && (!pin || item.data.version === pin) ? item.data : null;
		const version = pin ?? current?.version;
		if (!version) return null;
		let result = binary.safeParse(current?.distribution.binary[platform]);
		if (pin && result.success) await cacheJson(this.cache, name, result.data);
		else if (pin) {
			const saved = await readFile(join(this.cache, name), "utf8")
				.then((text) => JSON.parse(text))
				.catch(() => null);
			result = binary.safeParse(saved);
		}
		if (!result.success) return null;
		const { archive: url, ...rest } = result.data;
		const path = new URL(url).pathname;
		return {
			version,
			artifact: {
				kind: "archive",
				url,
				...rest,
				format: path.endsWith(".exe")
					? "exe"
					: path.endsWith(".zip")
						? "zip"
						: "tar",
			},
		};
	}

	private async npm() {
		return {
			...(await npmOptions(this.options.registry)),
			cache: join(this.cache, "npm"),
			retry: { retries: 0 },
			timeout: 15000,
			packumentCache: new Map<string, pacote.Packument>(),
		};
	}

	/** One read at a time: two at once write one npm cache file, which Windows refuses. */
	private packument(name: string) {
		const open = this.packuments.get(name);
		if (open) return open;
		const read = this.npm()
			.then((options) =>
				pacote.packument(name, { ...options, fullMetadata: true }),
			)
			.finally(() => this.packuments.delete(name));
		this.packuments.set(name, read);
		return read;
	}

	private async offer(
		component: ComponentId,
		pin?: string,
		active?: string,
		baseline = false,
	): Promise<Offer | null> {
		const { channel } = managedComponents[component];
		if (channel.kind === "acp-registry") return this.archive(channel.id, pin);
		const options = await this.npm();
		const artifact = (
			name: string,
			manifest: Pick<pacote.Manifest, "version" | "dist">,
		): Artifact => {
			const { integrity, unpackedSize: size } = manifest.dist;
			if (!integrity) throw new AgentInstallError("integrity");
			if (!/^\d[\w.+-]*$/.test(manifest.version))
				throw new AgentInstallError("unavailable");
			return {
				kind: "npm",
				spec: `${name}@${manifest.version}`,
				integrity,
				size,
				registry: this.options.registry,
			};
		};
		if (channel.kind === "adapters") {
			const vendor = adapterVendor(component);
			if (!vendor) return null;
			const name = ADAPTERS;
			const { versions } = await this.packument(name);
			for (const key of Object.keys(versions).sort(
				(left, right) => compareVersions(right, left) ?? 0,
			)) {
				const manifest = versions[key] as AdapterManifest;
				const version = manifest.prismalens?.adapters?.[vendor];
				if (
					version &&
					(pin ? version === pin : !active || isNewer(version, active))
				)
					return { version, artifact: artifact(name, manifest) };
			}
			return null;
		}
		const wrapper = await pacote.packument(channel.package, options);
		const version = pin ?? wrapper["dist-tags"][channel.distTag];
		const dependencies = wrapper.versions[version]?.optionalDependencies ?? {};
		let fallback: Offer | null = null;
		for (const [key, range] of Object.entries(dependencies)) {
			if (/-baseline(?:-musl)?$/.test(key) !== baseline) continue;
			const spec = range.startsWith("npm:")
				? range.slice(4)
				: `${key}@${range}`;
			if (!/^(?:@[\w.-]+\/)?[\w.-]+@\d[\w.+-]*$/.test(spec)) continue;
			const manifest = await pacote
				.manifest(spec, {
					...options,
					fullMetadata: true,
				})
				.catch((error: unknown) => {
					if (
						error instanceof Error &&
						"code" in error &&
						error.code === "E404"
					)
						return null;
					throw error;
				});
			if (!manifest) continue;
			const libc =
				"libc" in manifest
					? manifest.libc
					: key.endsWith("-musl")
						? ["musl"]
						: undefined;
			try {
				checkPlatform({ ...manifest, libc });
			} catch {
				continue;
			}
			const offer = {
				version,
				artifact: artifact(spec.slice(0, spec.lastIndexOf("@")), manifest),
			};
			if (libc || !manifest.os?.includes("linux")) return offer;
			fallback ??= offer;
		}
		return fallback;
	}

	newest(component: ComponentId, active?: string) {
		return this.offer(component, undefined, active);
	}

	/** Releases newer than `active`, newest first, so a broken newest has something to fall back to. */
	async newer(component: ComponentId, active: string): Promise<string[]> {
		const { channel } = managedComponents[component];
		const newest = (await this.newest(component, active))?.version;
		const published: (string | undefined)[] = [newest];
		// The ACP registry lists one version of each agent.
		if (channel.kind !== "acp-registry") {
			const { versions, "dist-tags": tags } = await this.packument(
				channel.kind === "npm" ? channel.package : ADAPTERS,
			);
			const vendor = adapterVendor(component);
			for (const manifest of Object.values(versions) as AdapterManifest[]) {
				if (manifest.deprecated) continue;
				if (channel.kind === "adapters")
					published.push(vendor && manifest.prismalens?.adapters?.[vendor]);
				else if (isNewer(tags[channel.distTag] ?? "", manifest.version))
					published.push(manifest.version);
			}
		}
		return [...new Set(published)]
			.filter((version) => version !== undefined)
			.filter((version) => isNewer(version, active))
			.sort((left, right) => compareVersions(right, left) ?? 0);
	}

	async resolve(component: ComponentId, version: string, baseline = false) {
		const found = await this.offer(component, version, undefined, baseline);
		if (!found) throw new AgentInstallError("unavailable");
		return found.artifact;
	}
}
