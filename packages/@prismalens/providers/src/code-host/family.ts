// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import {
	type AuthApply,
	type AuthScheme,
	defineProvider,
	isSecret,
	type ProviderDef,
	type ProviderSpec,
} from "../descriptor.ts";

/**
 * One git host's credential contract: where its REST API lives, how a token signs it, which
 * extra fields it takes, and the git user a clone sends. Settings → Sources and Add project
 * both read it, and a token's check is its repository listing, so the two never differ.
 */
export interface CodeHostFacts {
	/** The cloud host, e.g. `bitbucket.org`. */
	readonly host: string;
	/** Its REST root, and the one a self-managed host of the same product takes (`{host}` filled in). */
	readonly api: { readonly cloud: string; readonly selfManaged?: string };
	/** Takes any host no other member names (self-managed GitLab has no fixed name). */
	readonly claimsOtherHosts?: true;
	/** Where the user makes the token, opened from the form. */
	readonly tokenPage: string;
}

export type CodeHostSpec = ProviderSpec<"code-host"> & {
	readonly facts: CodeHostFacts;
	readonly auth: { readonly schemes: readonly [AuthScheme] };
};
export type CodeHostDef = CodeHostSpec & { readonly kind: "provider" };

export const defineCodeHost = (spec: CodeHostSpec): CodeHostDef =>
	defineProvider(spec) as CodeHostDef;

export const isCodeHost = (p: ProviderDef): p is CodeHostDef =>
	p.family === "code-host" &&
	typeof (p as CodeHostDef).facts?.host === "string";

/** The member part of `code-host.<member>`: what the UI keys rows, icons and forms on. */
export const memberOf = (p: CodeHostDef): string =>
	p.id.slice("code-host.".length);

/** The member for `host`: the one naming it, else the one that claims other hosts. */
export function codeHostOf(
	hosts: readonly CodeHostDef[],
	host: string,
): CodeHostDef | undefined {
	const h = host.toLowerCase();
	return (
		hosts.find((c) => c.facts.host === h) ??
		hosts.find((c) => c.facts.claimsOtherHosts)
	);
}

/** The REST root for `host` under member `c`. */
export function apiBaseOf(c: CodeHostDef, host: string): string {
	const h = host.toLowerCase();
	if (h === c.facts.host || !c.facts.api.selfManaged) return c.facts.api.cloud;
	return c.facts.api.selfManaged.replace("{host}", h);
}

/** The single scheme a member signs with. */
export const schemeOf = (c: CodeHostDef): AuthScheme => c.auth.schemes[0];

/** A form field a scheme declares, in declared order, for any screen to render. */
export interface CodeHostField {
	readonly name: string;
	readonly label: string;
	readonly description?: string;
	readonly placeholder?: string;
	readonly secret: boolean;
	readonly required: boolean;
}

export function fieldsOf(c: CodeHostDef): CodeHostField[] {
	return Object.entries(schemeOf(c).fields).map(([name, f]) => {
		const meta = (z.globalRegistry.get(f) ?? {}) as {
			title?: string;
			description?: string;
			placeholder?: string;
		};
		return {
			name,
			label: meta.title ?? name,
			...(meta.description ? { description: meta.description } : {}),
			...(meta.placeholder ? { placeholder: meta.placeholder } : {}),
			secret: isSecret(f),
			required: !f.safeParse(undefined).success,
		};
	});
}

/** `{{field}}` in an apply template filled from `values`; undefined when one is missing. */
export function applyAuth(
	apply: AuthApply,
	values: Readonly<Record<string, string | undefined>>,
): { name: string; value: string } | undefined {
	let missing = false;
	const fill = (t: string) =>
		t.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
			const v = values[k];
			if (!v) missing = true;
			return v ?? "";
		});
	let out: { name: string; value: string };
	if ("bearer" in apply)
		out = { name: "authorization", value: `Bearer ${fill(apply.bearer)}` };
	else if ("basic" in apply) {
		const pair = `${fill(apply.basic.user)}:${fill(apply.basic.password)}`;
		const bytes = String.fromCharCode(...new TextEncoder().encode(pair));
		out = { name: "authorization", value: `Basic ${btoa(bytes)}` };
	} else
		out = {
			name: apply.header.name.toLowerCase(),
			value: fill(apply.header.value),
		};
	return missing ? undefined : out;
}
