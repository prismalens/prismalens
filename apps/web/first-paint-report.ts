// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Plugin } from "vite";
import { FIRST_PAINT } from "./src/lib/first-paint.ts";

/** The modules each page's first paint renders from: its layout, its route, and parts it opens at once. */
const PAGES: Record<string, readonly RegExp[]> = {
	home: [
		/[\\/]routes[\\/]_authenticated\.tsx\?tsr-split=component$/,
		/[\\/]_authenticated[\\/]index\.tsx\?tsr-split=component$/,
		/[\\/]_authenticated[\\/]new\.tsx\?tsr-split=component$/,
	],
	thread: [
		/[\\/]routes[\\/]_authenticated\.tsx\?tsr-split=component$/,
		/[\\/]threads[\\/]\$id\.tsx\?tsr-split=component$/,
	],
	diff: [
		/[\\/]routes[\\/]_authenticated\.tsx\?tsr-split=component$/,
		/[\\/]threads[\\/]\$id\.tsx\?tsr-split=component$/,
		/[\\/]thread[\\/]diff[\\/]DiffSurface\.tsx$/,
	],
};

/** zod itself, which any runtime schema from `@prismalens/wire` brings along. */
const ZOD =
	/node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?zod[\\/]/;

/** The registry's own files: the collector, the kinds, and every collected declaration. */
const REGISTRY =
	/[\\/]src[\\/](?:registry[\\/]|.*\.(?:actions|blocks|conditions|lenses|settings|surface)\.ts$)/;

/** What no first paint may load, by reason; each renders only behind a route that loads it. */
export const NOT_AT_FIRST_PAINT: Readonly<Record<string, RegExp>> = {
	"a code-host provider, which only Settings → Git hosts and Add project render":
		/[\\/]wire[\\/](?:src|dist)[\\/]providers[\\/](?:code-host[\\/]|code-hosts\.|registry\.code-host\.gen\.)/,
	"the UI SDK, which only parts loaded after first content draw with":
		/[\\/]@ui-sdk[\\/]/,
};

const AGENT_PICKER =
	/[\\/]src[\\/]components[\\/](?:agent[\\/]AgentPicker|kit[\\/]Picker)\.tsx$/;
const PICKER_WHY =
	"the agent picker, which a thread opens only from its composer";

/** What one page's first paint may not load, by page and reason, beside `NOT_AT_FIRST_PAINT`. */
export const NOT_ON_PAGE: Readonly<
	Record<string, Readonly<Record<string, RegExp>>>
> = {
	thread: { [PICKER_WHY]: AGENT_PICKER },
	diff: { [PICKER_WHY]: AGENT_PICKER },
};

/** Each module id `NOT_AT_FIRST_PAINT`, or `page`'s `NOT_ON_PAGE` rules, name, with its reason, sorted. */
export function notAtFirstPaint(
	ids: Iterable<string>,
	page?: string,
): string[] {
	const rules = {
		...NOT_AT_FIRST_PAINT,
		...(page ? NOT_ON_PAGE[page] : undefined),
	};
	const out = new Set<string>();
	for (const id of ids)
		for (const [why, re] of Object.entries(rules))
			if (re.test(id)) out.add(`${id}: ${why}`);
	return Array.from(out).sort();
}

/**
 * Writes `<dist>/first-paint.json` from the client build's chunk graph: the gzip bytes each page
 * loads before its first content (entry, the page's chunks, their static imports and CSS), and
 * the registry's share of the shell. `scripts/entry-budget.mjs` holds both to budgets (#1101).
 * Then adds the served HTML's preloads (`preloadHints`).
 */
export function firstPaintReport(dist: string): Plugin[] {
	const scripts: Record<string, string[]> = {};
	const report: Plugin = {
		name: "prismalens:first-paint-report",
		apply: "build",
		applyToEnvironment: (env) => env.name === "client",
		generateBundle(_options, bundle) {
			const chunks = Object.values(bundle).filter((o) => o.type === "chunk");
			const byName = new Map(Object.values(bundle).map((o) => [o.fileName, o]));
			const gz = new Map<string, number>();
			const size = (fileName: string) => {
				let n = gz.get(fileName);
				if (n === undefined) {
					const o = byName.get(fileName);
					const body = !o ? "" : o.type === "chunk" ? o.code : o.source;
					n = gzipSync(body).length;
					gz.set(fileName, n);
				}
				return n;
			};
			const forbidden = new Set<string>();
			const pages: Record<
				string,
				{ bytes: number; files: number; zod: number }
			> = {};
			const modules: Record<
				string,
				{ id: string; gzip: number; by: string[]; kept: string[] }[]
			> = {};
			const short = (id: string) =>
				id.replace(/^.*?[\\/](node_modules[\\/]|src[\\/])/, "$1");
			for (const [page, roots] of Object.entries(PAGES)) {
				const files = new Set<string>();
				const queue = chunks
					.filter(
						(c) =>
							c.isEntry ||
							c.moduleIds.some((id) => roots.some((r) => r.test(id))),
					)
					.map((c) => c.fileName);
				for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
					if (files.has(f)) continue;
					files.add(f);
					const c = byName.get(f);
					if (c?.type !== "chunk") continue;
					queue.push(...c.imports);
					// index.html's own stylesheet is on every page; the ceilings were set without it.
					if (!c.isEntry)
						c.viteMetadata?.importedCss.forEach((css) => {
							files.add(css);
						});
				}
				let bytes = 0;
				files.forEach((f) => {
					bytes += size(f);
				});
				scripts[page] = Array.from(files).filter((f) => f.endsWith(".js"));
				const ids = Array.from(files).flatMap((f) => {
					const c = byName.get(f);
					return c?.type === "chunk"
						? c.moduleIds.map((id) =>
								id.replace(/^.*?[\\/](?=(?:apps|packages)[\\/])/, ""),
							)
						: [];
				});
				for (const line of notAtFirstPaint(ids, page)) forbidden.add(line);
				// What each module adds, gzipped alone: a ranking, not a sum of the page's bytes.
				modules[page] = Array.from(files)
					.flatMap((f) => {
						const c = byName.get(f);
						return c?.type === "chunk" ? Object.entries(c.modules) : [];
					})
					.map(([id, m]) => ({
						id: short(id),
						gzip: m.code ? gzipSync(m.code).length : 0,
						// Its static importers, to walk back to why a module is on the first paint.
						by: (this.getModuleInfo(id)?.importers ?? []).map(short),
						kept: m.renderedExports,
					}))
					.sort((a, b) => b.gzip - a.gzip);
				// A schema loads with the route that validates with it; the shell holds none (#1130).
				const zod = modules[page]
					.filter((m) => ZOD.test(m.id))
					.reduce((n, m) => n + m.gzip, 0);
				pages[page] = { bytes, files: files.size, zod };
			}
			const shell = chunks.find((c) => c.name === "shell");
			let all = 0;
			let registry = 0;
			for (const [id, m] of Object.entries(shell?.modules ?? {})) {
				all += m.renderedLength;
				if (REGISTRY.test(id)) registry += m.renderedLength;
			}
			mkdirSync(dist, { recursive: true });
			writeFileSync(
				join(dist, "first-paint.json"),
				`${JSON.stringify(
					{
						pages,
						forbidden: Array.from(forbidden).sort(),
						registryShareOfShell: all
							? Math.round((registry / all) * 1000) / 1000
							: 0,
						registryBytes: registry,
						shellBytes: all,
					},
					null,
					"\t",
				)}\n`,
			);
			writeFileSync(
				join(dist, "first-paint-modules.json"),
				`${JSON.stringify(modules, null, "\t")}\n`,
			);
			// Every module's static importers, re-exporting barrels included, for tracing a module
			// back to the route that pulls it onto a first paint.
			const graph: Record<string, string[]> = {};
			Array.from(this.getModuleIds()).forEach((id) => {
				graph[short(id)] = (this.getModuleInfo(id)?.importers ?? []).map(short);
			});
			writeFileSync(
				join(dist, "first-paint-graph.json"),
				JSON.stringify(graph),
			);
		},
	};
	// Every plugin's HTML pass is over once the files are written.
	const html: Plugin = {
		name: "prismalens:first-paint-preloads",
		apply: "build",
		applyToEnvironment: (env) => env.name === "client",
		writeBundle() {
			const file = join(dist, "client", "index.html");
			writeFileSync(
				file,
				entryAfterFrame(preloadHints(readFileSync(file, "utf8"), scripts)),
			);
		},
	};
	return [report, html];
}

/**
 * Vite preloads the entry's own imports (React and the shell). The landing page's chunks are
 * added by path (`FIRST_PAINT`), so the route's code downloads while the shell evaluates
 * (#1101 category 12).
 */
export function preloadHints(
	html: string,
	scripts: Record<string, readonly string[]>,
): string {
	const inHead = Array.from(
		html.matchAll(
			/<(?:link rel="modulepreload"|script type="module")[^>]*? (?:href|src)="\/([^"]+)"[^>]*>(?:<\/script>)?/g,
		),
	);
	const last = inHead.at(-1);
	if (!last)
		throw new Error("index.html has no module script to follow with preloads");
	const head = new Set(inHead.map((m) => m[1]));
	const byPath = FIRST_PAINT.map((p) => [
		p.path.source,
		(scripts[p.name] ?? []).filter((f) => !head.has(f)).map((f) => `/${f}`),
	]);
	const add = `<script>(function(){var P=${JSON.stringify(byPath)},p=location.pathname+location.search;for(var i=0;i<P.length;i++)if(new RegExp(P[i][0]).test(p)){P[i][1].forEach(function(h){var l=document.createElement('link');l.rel='modulepreload';l.href=h;document.head.appendChild(l);});return;}})();</script>`;
	const at = last.index + last[0].length;
	return html.slice(0, at) + add + html.slice(at);
}

/**
 * Vite moves the entry's script into the head, where files that arrive at once run the whole app
 * before the boot frame's first paint. At the end of the body the frame paints first.
 */
export function entryAfterFrame(html: string): string {
	const entry = html.match(/<script type="module"[^>]*><\/script>/)?.[0];
	const end = html.lastIndexOf("</body>");
	if (!entry || end < 0)
		throw new Error(
			"index.html has no module script or no body to end with it",
		);
	return (html.slice(0, end) + entry + html.slice(end)).replace(entry, "");
}
