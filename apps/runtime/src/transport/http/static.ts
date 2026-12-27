// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import { HttpError } from "../../shared/utils/http-error.js";

/** The paths the server answers itself, never with the page. */
const NOT_THE_PAGE = /^\/(?:api(?:\/.*)?|orpc\/.+|health(?:\/.*)?)$/i;

/**
 * Where the built SPA lives. `pl up` sets PRISMALENS_STATIC_DIR; the fallback is the packaged
 * layout, `public/` at the package root, from the compiled `dist/src/transport/http/static.js`.
 */
function staticRoot(): string {
	return (
		process.env.PRISMALENS_STATIC_DIR ||
		resolve(
			dirname(fileURLToPath(import.meta.url)),
			"..",
			"..",
			"..",
			"..",
			"public",
		)
	);
}

/** One process on one port serves the built frontend too (#237); nothing in a tree with no build. */
export async function serveWebPage(app: Express): Promise<void> {
	const root = staticRoot();
	if (!(await stat(root).catch(() => null))) return;
	app.use(
		express.static(root, {
			// Bundle files are named by their hash: a revisit on a slow link asks for none of them.
			setHeaders: (res, path) => {
				if (/[\\/]assets[\\/]/.test(path))
					res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
			},
		}),
	);
	app.get("/{*any}", (req, res, next) => {
		if (NOT_THE_PAGE.test(req.path)) return next();
		res.sendFile("index.html", { root }, (error) => {
			if (!error) return;
			if (res.headersSent) res.destroy();
			else
				next(new HttpError(404, `Cannot ${req.method} ${req.originalUrl}`));
		});
	});
}
