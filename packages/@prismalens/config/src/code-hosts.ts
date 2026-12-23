// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProviderId } from "@prismalens/providers";
import {
	type CodeHostDef,
	codeHostOf,
	codeHosts,
} from "@prismalens/providers/code-hosts";

export {
	apiBaseOf,
	applyAuth,
	type CodeHostDef,
	type CodeHostFacts,
	type CodeHostField,
	fieldsOf,
	memberOf,
	schemeOf,
} from "@prismalens/providers/code-hosts";

/** A code host's member id, from the generated registry ids: `github`, `gitlab`, … */
export type CodeHostMember =
	Extract<ProviderId, `code-host.${string}`> extends `code-host.${infer M}`
		? M
		: never;

/** Every code host the app offers, in declared order: Git hosts and Add project list exactly these. */
export const CODE_HOSTS: readonly CodeHostDef[] = codeHosts();

/** The code host `host` belongs to; a host no member names is self-managed GitLab. */
export function codeHostFor(host: string): CodeHostDef {
	const c = codeHostOf(CODE_HOSTS, host);
	if (!c) throw new Error("no code host claims other hosts");
	return c;
}

/** The cloud host's own member, or undefined for a self-managed one. */
export const codeHostNamed = (host: string): CodeHostDef | undefined =>
	CODE_HOSTS.find((c) => c.facts.host === host.toLowerCase());

/** A host's sort key on every list: its member's order, then its name. */
export const codeHostOrder = (host: string): number =>
	codeHostNamed(host)?.order ?? Number.MAX_SAFE_INTEGER;
