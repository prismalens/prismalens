// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ServedModels, ServedModelsContext } from "./agents.js";

type Env = Readonly<Record<string, string | undefined>>;
type Table = Record<string, unknown>;

const table = (v: unknown): Table =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Table) : {};
const text = (v: unknown): string | undefined =>
	typeof v === "string" && v.trim() ? v.trim() : undefined;

// codex-rs model_provider_info.rs: the built-in local providers and their default ports.
const BUILT_IN: Record<string, (env: Env) => string> = {
	ollama: (env) =>
		env.CODEX_OSS_BASE_URL ??
		`http://localhost:${env.CODEX_OSS_PORT ?? "11434"}/v1`,
	lmstudio: () => "http://localhost:1234/v1",
};

interface Provider {
	id: string;
	baseUrl: string;
	headers: Record<string, string>;
}

async function providerOf(
	env: Env,
	readConfig: ServedModelsContext["readConfig"],
): Promise<Provider | null> {
	let config: Table;
	try {
		// Loaded here so the registry the browser imports does not carry a TOML parser.
		const { parse } = await import("smol-toml");
		config = parse((await readConfig("config.toml")) ?? "");
	} catch {
		return null;
	}
	const profile = table(table(config.profiles)[text(config.profile) ?? ""]);
	const id = text(profile.model_provider) ?? text(config.model_provider);
	if (!id || id === "openai") return null;
	const entry = table(table(config.model_providers)[id]);
	const baseUrl = text(entry.base_url) ?? BUILT_IN[id]?.(env);
	if (!baseUrl) return null;
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(table(entry.http_headers)))
		if (typeof v === "string") headers[k] = v;
	const key =
		text(entry.experimental_bearer_token) ??
		env[text(entry.env_key) ?? ""]?.trim();
	if (key) headers.authorization = `Bearer ${key}`;
	return { id, baseUrl, headers };
}

/** OpenAI's `{data: [{id}]}`, or `{models: [{id|name}]}` as some local servers answer. */
function idsIn(body: unknown): string[] | null {
	const b = table(body);
	const list = Array.isArray(b.data) ? b.data : b.models;
	if (!Array.isArray(list)) return null;
	return list.flatMap((m) => {
		const id = text(table(m).id) ?? text(table(m).name);
		return id ? [id] : [];
	});
}

/**
 * With a custom `model_provider`, codex-acp still lists OpenAI's bundled models beside the
 * configured one (EXTMODELS probe, codex-acp 2.12.1); keep what `{base_url}/models` serves.
 */
export async function codexServedModels(
	offered: readonly { id: string; name: string }[],
	{ env, current, readConfig }: ServedModelsContext,
	timeoutMs = 3_000,
): Promise<ServedModels | null> {
	const provider = await providerOf(env, readConfig);
	if (!provider) return null;
	if (!URL.canParse(provider.baseUrl)) return null;
	const url = new URL(provider.baseUrl);
	url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
	const shown = new URL(url);
	shown.username = shown.password = shown.search = shown.hash = "";
	let why: string;
	try {
		const signal = AbortSignal.timeout(timeoutMs);
		let res = await fetch(url, {
			headers: provider.headers,
			redirect: "manual",
			signal,
		});
		// Follow redirects only within base_url's origin, so the provider's headers stay there.
		let at = url;
		for (let hop = 0; hop < 5 && res.status >= 300 && res.status < 400; hop++) {
			const location = res.headers.get("location");
			const next =
				location && URL.canParse(location, at) ? new URL(location, at) : null;
			if (next?.origin !== url.origin) break;
			at = next;
			res = await fetch(next, {
				headers: provider.headers,
				redirect: "manual",
				signal,
			});
		}
		const body = res.ok ? await res.text() : "";
		let ids: string[] | null = null;
		try {
			ids = res.ok ? idsIn(JSON.parse(body)) : null;
		} catch {}
		if (ids) {
			const servedIds = new Set(ids);
			const kept = offered.filter(
				(m) => m.id === current || servedIds.has(m.id),
			);
			const listed = new Set(kept.map((m) => m.id));
			const added = ids
				.filter((id) => !listed.has(id))
				.map((id) => ({ id, name: id }));
			return { models: [...kept, ...added] };
		}
		why = res.ok ? "with a model list" : `(HTTP ${res.status})`;
	} catch (err) {
		why =
			err instanceof Error && err.name === "TimeoutError"
				? `in ${Math.round(timeoutMs / 1000)}s`
				: "(no connection)";
	}
	return {
		models: [...offered],
		note: `Codex's model provider ${provider.id} did not answer ${shown.href} ${why}, so these models may not be served there.`,
	};
}
