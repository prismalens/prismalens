// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
	chmod,
	copyFile,
	glob,
	lstat,
	readdir,
	readFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress } from "node:zlib";
import type { ManagedComponent } from "@prismalens/config";
import { networkSettings, readNpmConfig } from "@prismalens/config/npm-network";
import extractZip from "extract-zip";
import pacote from "pacote";
import { extract } from "tar";

export type Artifact =
	| {
			kind: "npm";
			spec: string;
			integrity: string;
			size?: number;
			registry?: string;
	  }
	| {
			kind: "archive";
			url: string;
			sha256?: string;
			format: "tar" | "zip" | "exe";
			cmd?: string;
			args?: string[];
	  };

export async function npmOptions(registry?: string) {
	const config: Record<string, string> = readNpmConfig(
		process.env,
		process.execPath,
		process.cwd(),
		true,
	);
	const net = networkSettings(process.env, () => config);
	const selected = registry ?? config.registry ?? "https://registry.npmjs.org/";
	const { host, pathname } = new URL(selected);
	const scope = `//${host}${pathname.replace(/\/?$/, "/")}`;
	const credentials = Object.fromEntries(
		Object.entries(config).filter(([key]) => {
			if (!key.startsWith("//")) return false;
			return scope.startsWith(
				key.slice(0, key.lastIndexOf(":")).replace(/\/?$/, "/"),
			);
		}),
	);
	return {
		...credentials,
		registry: selected,
		proxy: net.HTTPS_PROXY,
		noProxy: net.NO_PROXY,
		ca: net.NODE_EXTRA_CA_CERTS
			? await readFile(net.NODE_EXTRA_CA_CERTS, "utf8")
			: undefined,
		ignoreScripts: true,
	};
}

export class AgentInstallError extends Error {
	constructor(
		readonly code:
			| "integrity"
			| "version"
			| "archive"
			| "cancelled"
			| "qualification"
			| "unavailable"
			| "rollback"
			| "busy",
		cause?: unknown,
	) {
		super(`Agent installation failed: ${code}`, { cause });
	}
}

export async function digest(file: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest("hex");
}

async function unpack(
	artifact: Artifact,
	row: ManagedComponent,
	dir: string,
	tmp: string,
	signal?: AbortSignal,
) {
	if (artifact.kind === "npm") {
		if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(artifact.integrity))
			throw new AgentInstallError("integrity");
		if (!/^https?:/.test(artifact.spec)) {
			const options = {
				...(await npmOptions(artifact.registry)),
				cache: tmp,
				integrity: artifact.integrity,
				signal,
			};
			await pacote.extract(artifact.spec, dir, options);
			return;
		}
	}
	const url = new URL(artifact.kind === "npm" ? artifact.spec : artifact.url);
	if (
		url.protocol !== "https:" &&
		!(
			url.protocol === "http:" &&
			["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
		)
	)
		throw new AgentInstallError("unavailable");
	const file = join(tmp, "download.tgz");
	const response = await fetch(url, { signal });
	if (!response.ok || !response.body) {
		await response.body?.cancel().catch(() => undefined);
		throw new AgentInstallError("unavailable");
	}
	await pipeline(response.body, createWriteStream(file), { signal });
	if (artifact.kind === "npm") {
		await pacote.extract(file, dir, {
			cache: tmp,
			integrity: artifact.integrity,
		});
		return;
	}
	if (
		artifact.sha256 !== undefined &&
		(await digest(file)) !== artifact.sha256.toLowerCase()
	)
		throw new AgentInstallError("integrity");
	if (artifact.format === "exe") {
		await copyFile(file, join(dir, row.entry.replace("{exe}", ".exe")));
	} else if (artifact.format === "zip") {
		await extractZip(file, {
			dir,
			onEntry(entry) {
				if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000)
					throw new AgentInstallError("archive");
			},
		});
	} else {
		await extract({
			file,
			cwd: dir,
			strict: true,
			filter: (_name, entry) =>
				"type" in entry &&
				(entry.type === "File" || entry.type === "Directory"),
		});
	}
}

async function one(dir: string, pattern: string, directory: boolean) {
	let found: string | undefined;
	for await (const name of glob(
		pattern.replace("{exe}", process.platform === "win32" ? ".exe" : ""),
		{ cwd: dir },
	)) {
		if (found) throw new AgentInstallError("archive");
		found = join(dir, name);
	}
	if (!found) throw new AgentInstallError("archive");
	const stat = await lstat(found);
	if (!(directory ? stat.isDirectory() : stat.isFile()))
		throw new AgentInstallError("archive");
	return found;
}

export async function stageArtifact(
	artifact: Artifact,
	row: ManagedComponent,
	dir: string,
	tmp: string,
	signal?: AbortSignal,
) {
	try {
		await unpack(artifact, row, dir, tmp, signal);
		const pattern =
			artifact.kind === "archive" && artifact.format !== "exe" && artifact.cmd
				? artifact.cmd.replaceAll("\\", "/").replace(/^\.\//, "")
				: row.entry;
		if (
			artifact.kind === "archive" &&
			artifact.cmd &&
			!/^[\w.-]+(?:\/[\w.-]+)*$/.test(pattern.replace("{exe}", ""))
		)
			throw new AgentInstallError("archive");
		if (pattern.split("/").includes(".."))
			throw new AgentInstallError("archive");
		let entry = await one(dir, pattern, false);
		if (row.decompress === "br") {
			const output = entry.slice(0, -3);
			await pipeline(
				createReadStream(entry),
				createBrotliDecompress(),
				createWriteStream(output, { flags: "wx" }),
				{ signal },
			);
			entry = output;
		}
		await chmod(entry, 0o755);
		const pathDirs: string[] = [];
		for (const pattern of row.pathDirs ?? []) {
			const folder = await one(dir, pattern, true);
			for (const item of await readdir(folder, { withFileTypes: true })) {
				if (item.isFile()) await chmod(join(folder, item.name), 0o755);
			}
			pathDirs.push(folder);
		}
		return { entry, pathDirs, env: { ...row.env } };
	} catch (error) {
		if (error instanceof AgentInstallError) throw error;
		throw new AgentInstallError(
			error instanceof Error && "code" in error && error.code === "EINTEGRITY"
				? "integrity"
				: "archive",
			error,
		);
	}
}
