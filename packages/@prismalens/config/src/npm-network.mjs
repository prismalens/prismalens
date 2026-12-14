// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const ini = createRequire(import.meta.url)(
	fs.existsSync(new URL("./ini.cjs", import.meta.url)) ? "./ini.cjs" : "ini",
);

/** npm's proxy and CA settings stand in for unset env; read only when a download is needed. */
export function networkSettings(env = process.env, npmConfig = readNpmConfig) {
	const keys = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
	const out = {};
	const fromNpm =
		keys.some((k) => env[k]) && env.NODE_EXTRA_CA_CERTS ? {} : npmConfig(env);
	const proxy =
		keys.map((k) => env[k]).find(Boolean) ??
		fromNpm["https-proxy"] ??
		fromNpm.proxy;
	if (proxy) {
		out.HTTPS_PROXY = proxy;
		out.HTTP_PROXY = proxy;
		const noProxy = env.NO_PROXY ?? env.no_proxy ?? fromNpm.noproxy;
		if (noProxy) out.NO_PROXY = noProxy;
	}
	const ca = env.NODE_EXTRA_CA_CERTS ? null : fromNpm.cafile;
	if (ca) out.NODE_EXTRA_CA_CERTS = ca;
	return out;
}

const NPM_KEYS = ["https-proxy", "proxy", "noproxy", "cafile", "registry"];

/** @npmcli/config's env-replace: ${VAR}, ${VAR?} (empty when unset), backslash escapes. */
function envReplace(value, env) {
	return value.replace(
		/(?<!\\)(\\*)\$\{([^${}?]+)(\?)?\}/g,
		(orig, esc, name, modifier) => {
			const fallback = modifier === "?" ? "" : `\${${name}}`;
			const val = env[name] !== undefined ? env[name] : fallback;
			if (esc.length % 2) return orig.slice((esc.length + 1) / 2);
			return esc.slice(esc.length / 2) + val;
		},
	);
}

/** One npmrc's values for `NPM_KEYS`, parsed with npm's own ini and its value rules; {} when unreadable. */
export function parseNpmrc(text, env = process.env) {
	const out = {};
	let parsed;
	try {
		parsed = ini.parse(text);
	} catch {
		return out;
	}
	for (const key of NPM_KEYS) {
		const raw = parsed[key];
		if (
			raw === undefined ||
			raw === null ||
			(typeof raw === "object" && !Array.isArray(raw))
		)
			continue;
		const value = (Array.isArray(raw) ? raw : [raw])
			.map((v) => envReplace(String(v), env).trim())
			.filter(Boolean)
			.join(",");
		// cafile is a path to npm: a leading ~ is the home folder, and it is resolved.
		if (value && key === "cafile")
			out[key] = path.resolve(value.replace(/^~(?=$|[/\\])/, os.homedir()));
		else if (value) out[key] = value;
	}
	return out;
}

/** npm's local prefix: the nearest folder up from `cwd` with a package.json or node_modules. */
function localPrefix(cwd) {
	for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
		if (
			fs.existsSync(path.join(dir, "package.json")) ||
			fs.existsSync(path.join(dir, "node_modules"))
		)
			return dir;
		if (path.dirname(dir) === dir) return null;
	}
}

/**
 * npm's resolution for these keys, read from its files rather than `npm config get`, which
 * npm 11.19 refuses for proxy keys as protected: npm_config_* env, then the project, user and
 * global npmrc (https://docs.npmjs.com/cli/configuring-npm/npmrc).
 */
export function readNpmConfig(
	env = process.env,
	execPath = process.execPath,
	cwd = process.cwd(),
) {
	const read = (file) => {
		try {
			return parseNpmrc(fs.readFileSync(file, "utf8"), env);
		} catch {
			return {};
		}
	};
	const lower = Object.fromEntries(
		Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]),
	);
	const prefix =
		lower.npm_config_prefix ??
		(process.platform === "win32"
			? path.dirname(execPath)
			: path.dirname(path.dirname(execPath)));
	const global = read(
		lower.npm_config_globalconfig ?? path.join(prefix, "etc", "npmrc"),
	);
	const user = read(
		lower.npm_config_userconfig ?? path.join(os.homedir(), ".npmrc"),
	);
	const projectDir = localPrefix(cwd);
	const project = projectDir ? read(path.join(projectDir, ".npmrc")) : {};
	const fromEnv = {};
	for (const key of NPM_KEYS) {
		const value = lower[`npm_config_${key.replace("-", "_")}`];
		if (value) fromEnv[key] = value;
	}
	return { ...global, ...user, ...project, ...fromEnv };
}
