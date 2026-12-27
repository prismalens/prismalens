// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lazySchema } from "@prismalens/wire/config/lazy-schema";
import { z } from "zod";
import { DEFAULT_PORT } from "../utils/home-marker.js";

/**
 * Global configuration schema.
 * Contains API server binding, public URLs, and security settings.
 */
export const globalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		// API Internal Binding
		PRISMALENS_HOST: z.coerce
			.string()
			.default("127.0.0.1")
			.describe(
				"API server bind address. Defaults to loopback: a non-loopback bind " +
					"(e.g. 0.0.0.0) exposes the app to the network and is an explicit opt-in.",
			),
		PRISMALENS_PORT: z.coerce
			.number()
			.default(DEFAULT_PORT)
			.describe(
				"API server port. Overrides the home's port (home.json) for one run.",
			),
		PRISMALENS_PROTOCOL: z
			.enum(["http", "https"])
			.default("http")
			.describe("API protocol (use http when behind Caddy reverse proxy)"),
		PRISMALENS_SSL_KEY: z
			.string()
			.optional()
			.describe("SSL key path (only for direct API access without proxy)"),
		PRISMALENS_SSL_CERT: z
			.string()
			.optional()
			.describe("SSL cert path (only for direct API access without proxy)"),

		// Public URLs (what external services/users see)
		PRISMALENS_PUBLIC_URL: z
			.string()
			.optional()
			.describe(
				"Public URL where PrismaLens is accessible (e.g., https://prismalens.example.com). Used for OAuth callbacks and emails.",
			),
		PRISMALENS_DOMAIN: z
			.string()
			.optional()
			.describe(
				"Domain for SSL certificate (used by Caddy reverse proxy for Let's Encrypt)",
			),

		// CORS / Security
		PRISMALENS_CORS_ORIGIN: z
			.string()
			.optional()
			.describe(
				"Allowed CORS origins for API (comma-separated). Defaults to PRISMALENS_PUBLIC_URL + localhost:3000",
			),
		PRISMALENS_ALLOWED_HOSTS: z
			.string()
			.optional()
			.describe(
				"Hostnames this server may be reached by (comma-separated). Requests whose " +
					"Host/Origin names anything else are rejected with 403 — the DNS-rebinding " +
					"defence. Loopback names and IP literals are always allowed; " +
					"PRISMALENS_PUBLIC_URL and PRISMALENS_DOMAIN are added automatically. " +
					'Set to "*" to disable the check entirely (not recommended).',
			),
	}),
);

export type ServerConfig = z.infer<typeof globalSchema>;
