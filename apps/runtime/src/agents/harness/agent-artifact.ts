// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
	chmod,
	copyFile,
	glob,
	lstat,
	mkdir,
	readdir,
	readFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { getCACertificates } from "node:tls";
import { createBrotliDecompress } from "node:zlib";
import pacote from "pacote";
import { extract } from "tar";
import { fetch as download, EnvHttpProxyAgent } from "undici";
import { openPromise, parseExtraFields } from "yauzl";
import type { ComponentId, ManagedComponent } from "../../host/config/index.js";
import {
	networkSettings,
	readNpmConfig,
} from "../../host/config/npm-network.mjs";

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

// Public URLs use the launcher's proxy and CA, without npm's registry credentials.
export async function publicDownload(url: URL | string, signal?: AbortSignal) {
	const net = networkSettings(process.env);
	const tls = net.NODE_EXTRA_CA_CERTS
		? {
				ca: [
					...getCACertificates(),
					await readFile(net.NODE_EXTRA_CA_CERTS, "utf8"),
				],
			}
		: undefined;
	const dispatcher = new EnvHttpProxyAgent({
		httpProxy: net.HTTP_PROXY,
		httpsProxy: net.HTTPS_PROXY,
		noProxy: net.NO_PROXY,
		proxyTunnel: false,
		connect: tls,
		requestTls: tls,
		proxyTls: tls,
	});
	try {
		const response = await download(url, { signal, dispatcher });
		if (!response.ok) {
			await response.body?.cancel();
			throw new AgentInstallError("unavailable");
		}
		return response;
	} finally {
		// Graceful close waits for the caller to drain the response body.
		void dispatcher.close().catch(() => undefined);
	}
}

export class AgentInstallError extends Error {
	/** The release that answered a failed check; for a pair, its adapter. */
	release?: { component: ComponentId; version: string };
	constructor(
		readonly code:
			| "integrity"
			| "version"
			| "archive"
			| "cancelled"
			| "qualification"
			| "unavailable"
			| "rollback"
			| "stale"
			| "cleanup"
			| "busy",
		cause?: unknown,
	) {
		super(`Agent installation failed: ${code}`, { cause });
	}
}

async function fileHash(file: string, algorithm: "sha256" | "sha512") {
	const hash = createHash(algorithm);
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest();
}

export async function digest(file: string) {
	return (await fileHash(file, "sha256")).toString("hex");
}

function destination(dir: string, name: string) {
	const path = resolve(dir, name);
	const inside = relative(dir, path);
	if (
		!name ||
		win32.isAbsolute(name) ||
		/[\\:\0]/.test(name) ||
		name.split("/").includes("..") ||
		win32.isAbsolute(inside) ||
		inside.split(/[\\/]/)[0] === ".."
	)
		throw new AgentInstallError("archive");
	return path;
}

async function unpackTar(file: string, dir: string, npm: boolean) {
	await extract({
		file,
		cwd: dir,
		strict: true,
		strip: npm ? 1 : 0,
		onEntry(entry) {
			if (entry.type !== "File" && entry.type !== "Directory")
				throw new AgentInstallError("archive");
			destination(dir, entry.path);
			if (npm && !/^package(?:\/|$)/.test(entry.path))
				throw new AgentInstallError("archive");
		},
	});
}

function unsafeZipType(type: number) {
	return type !== 0 && type !== 0o100000 && type !== 0o040000;
}

function unsafeUnixField({ id, data }: { id: number; data: Buffer }) {
	if (id === 0x000d) return data.length !== 12;
	if (id === 0x756e)
		return data.length !== 14 || unsafeZipType(data.readUInt16LE(4) & 0o170000);
	return false;
}

async function unpackZip(file: string, dir: string, signal?: AbortSignal) {
	const zip = await openPromise(file, { strictFileNames: true });
	try {
		for await (const entry of zip.eachEntry()) {
			signal?.throwIfAborted();
			const path = destination(dir, entry.fileName);
			const mode = entry.externalFileAttributes >>> 16;
			const type = mode & 0o170000;
			const local = await zip.readLocalFileHeaderPromise(entry);
			if (
				unsafeZipType(type) ||
				entry.extraFields.some(unsafeUnixField) ||
				parseExtraFields(local.extraField).some(unsafeUnixField)
			)
				throw new AgentInstallError("archive");
			if (entry.fileName.endsWith("/") || type === 0o040000) {
				await mkdir(path, { recursive: true });
				continue;
			}
			await mkdir(dirname(path), { recursive: true });
			await pipeline(
				await zip.openReadStreamPromise(entry),
				createWriteStream(path, {
					flags: "wx",
					mode: mode === 0 ? 0o644 : mode & 0o777,
				}),
				{ signal },
			);
		}
	} finally {
		zip.close();
	}
}

function downloadFailed(error: unknown): never {
	if (error instanceof AgentInstallError) throw error;
	if (error instanceof Error && "code" in error && error.code === "EINTEGRITY")
		throw new AgentInstallError("integrity", error);
	throw new AgentInstallError("unavailable", error);
}

async function unpack(
	artifact: Artifact,
	row: ManagedComponent,
	dir: string,
	tmp: string,
	signal?: AbortSignal,
) {
	const file = join(tmp, "download.tgz");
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
			await pacote.tarball
				.file(artifact.spec, file, options)
				.catch(downloadFailed);
			return unpackTar(file, dir, true);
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
	const response = await publicDownload(url, signal).catch(downloadFailed);
	if (!response.body) throw new AgentInstallError("unavailable");
	await pipeline(response.body, createWriteStream(file), { signal }).catch(
		downloadFailed,
	);
	if (artifact.kind === "npm") {
		const hash = await fileHash(file, "sha512");
		if (`sha512-${hash.toString("base64")}` !== artifact.integrity)
			throw new AgentInstallError("integrity");
		return unpackTar(file, dir, true);
	}
	if (
		artifact.sha256 !== undefined &&
		(await digest(file)) !== artifact.sha256.toLowerCase()
	)
		throw new AgentInstallError("integrity");
	if (artifact.format === "exe") {
		await copyFile(file, join(dir, row.entry.replace("{exe}", ".exe")));
	} else if (artifact.format === "zip") {
		await unpackZip(file, dir, signal);
	} else {
		await unpackTar(file, dir, false);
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
