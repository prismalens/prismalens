// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Claude Code on a free OpenRouter model, for the nightly demo. The app and its agent talk to a proxy
// on this machine that adds the key, so no process that runs agent-written code is ever given it.
import { createServer } from "node:http";

/** Pinned: a `~latest` alias could move to a model that can't do the run. */
export const OPENROUTER_MODEL = "nvidia/nemotron-3.5-super-vl:free";

/** OpenRouter's own request fields: each can send a call to another model or add a paid extra. */
const ROUTING = [
	"fallbacks",
	"models",
	"route",
	"preset",
	"provider",
	"plugins",
];

const OPENROUTER = "https://openrouter.ai/api";

/**
 * Why OpenRouter could not serve the model, or undefined when the answer is anything else.
 * @param {number} status @param {string} body @param {string} model
 */
export function unavailable(status, body, model) {
	if (status === 429)
		return /per-day/.test(body)
			? `${model}: 429, the key's free requests for today are used up`
			: `${model}: 429, OpenRouter limited the request rate`;
	if (status === 404 || (status === 400 && /not a valid model/i.test(body)))
		return `${model}: ${status}, OpenRouter no longer offers it`;
	if (
		status === 502 ||
		status === 503 ||
		(status === 400 && /DEGRADED/.test(body))
	)
		return `${model}: ${status}, its provider is down or degraded`;
	return undefined;
}

/**
 * The environment that sends every model Claude Code may pick, background calls included, to `model`.
 * @param {string} url @param {string} model @returns {Record<string, string>}
 */
export const claudeEnv = (url, model) => ({
	ANTHROPIC_BASE_URL: url,
	ANTHROPIC_AUTH_TOKEN: "held-by-the-demo-proxy",
	ANTHROPIC_API_KEY: "",
	ANTHROPIC_DEFAULT_FABLE_MODEL: model,
	ANTHROPIC_DEFAULT_OPUS_MODEL: model,
	ANTHROPIC_DEFAULT_SONNET_MODEL: model,
	ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
	ANTHROPIC_SMALL_FAST_MODEL: model,
	CLAUDE_CODE_SUBAGENT_MODEL: model,
	CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	CLAUDE_CODE_MAX_RETRIES: "2",
});

/**
 * @typedef {{
 *   url: string,
 *   startRun(): void,
 *   unavailable(): string | undefined,
 *   spent(): Promise<number>,
 *   close(): void,
 * }} Gateway `unavailable` is why OpenRouter could not serve the last model call since
 *   `startRun`, if it couldn't; `spent` is what the key has cost in USD since it was made.
 */

/**
 * Forwards model calls for `model` alone, with the key added, and refuses every other request.
 * @param {{ key: string, model: string, upstream?: string }} p @returns {Promise<Gateway>}
 */
export async function openGateway({ key, model, upstream = OPENROUTER }) {
	if (!model.endsWith(":free"))
		throw new Error(`${model} is not a free OpenRouter model`);
	const authorization = `Bearer ${key}`;
	/** @type {string | undefined} */
	let cause;
	let run = 0;
	/** @type {Set<AbortController>} */
	const open = new Set();
	const server = createServer(async (req, res) => {
		const refuse = (/** @type {number} */ status, /** @type {string} */ why) =>
			res.writeHead(status, { "content-type": "application/json" }).end(
				JSON.stringify({
					type: "error",
					error: { type: "invalid_request_error", message: why },
				}),
			);
		const upstreamCall = new AbortController();
		// A call that outlives its run is no evidence about the next one.
		const during = run;
		const settle = (/** @type {string | undefined} */ why) => {
			if (during === run) cause = why;
		};
		let forwarded = false;
		res.on("close", () => upstreamCall.abort());
		open.add(upstreamCall);
		try {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const path = (req.url ?? "").split("?")[0];
			if (
				req.method !== "POST" ||
				!/^\/v1\/messages(\/count_tokens)?$/.test(path)
			)
				return refuse(404, "the demo proxy serves model calls only");
			const body = Buffer.concat(chunks);
			const asked = JSON.parse(body.toString("utf8"));
			if (asked.model !== model)
				return refuse(400, `the demo proxy serves ${model} only`);
			const routing = ROUTING.find((field) => field in asked);
			if (routing) return refuse(400, `the demo proxy takes no ${routing}`);
			/** @type {Record<string, string>} */
			const headers = { authorization, "content-type": "application/json" };
			for (const name of ["anthropic-version", "anthropic-beta"]) {
				const value = req.headers[name];
				if (typeof value === "string") headers[name] = value;
			}
			forwarded = true;
			const up = await fetch(upstream + req.url, {
				method: "POST",
				headers,
				body,
				signal: upstreamCall.signal,
			});
			/** @type {Record<string, string>} */
			const back = {
				"content-type": up.headers.get("content-type") ?? "application/json",
			};
			const wait = up.headers.get("retry-after");
			if (wait) back["retry-after"] = wait;
			if (!up.ok) {
				const text = await up.text();
				settle(unavailable(up.status, text, model));
				res.writeHead(up.status, back).end(text);
				return;
			}
			settle(undefined);
			res.writeHead(up.status, back);
			for await (const c of up.body ?? []) res.write(c);
			res.end();
		} catch {
			if (forwarded) settle(undefined);
			if (res.headersSent) res.destroy();
			else refuse(502, "the demo proxy could not complete the call");
		} finally {
			open.delete(upstreamCall);
		}
	});
	await new Promise((done, fail) => {
		server.once("error", fail);
		server.listen(0, "127.0.0.1", () => done(undefined));
	});
	// The proxy must not keep a finished demo alive.
	server.unref();
	const { port } = /** @type {import("node:net").AddressInfo} */ (
		server.address()
	);
	return {
		url: `http://127.0.0.1:${port}`,
		startRun() {
			run++;
			cause = undefined;
		},
		unavailable: () => cause,
		async spent() {
			const res = await fetch(`${upstream}/v1/key`, {
				headers: { authorization },
				signal: AbortSignal.timeout(30_000),
			});
			if (!res.ok) throw new Error(`OpenRouter's key check → ${res.status}`);
			const usage = (await res.json()).data?.usage;
			if (typeof usage !== "number")
				throw new Error("OpenRouter's key check names no usage");
			return usage;
		},
		close() {
			for (const c of open) c.abort();
			server.close();
			server.closeAllConnections();
		},
	};
}
