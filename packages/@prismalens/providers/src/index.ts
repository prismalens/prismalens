// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export {
	type AccessLevel,
	type AgentDef,
	type AgentFacts,
	type AgentSpec,
	type CatalogueSource,
	type CheckedModes,
	defineAgent,
	type InstallChannel,
	installCommand,
	isAgent,
	type Lines,
	modeNamed,
	noModeLines,
	offers,
} from "./agent/family.ts";
export {
	type AuthApply,
	type AuthScheme,
	defineEntryPoint,
	defineProvider,
	type EntryPointDef,
	type EntryPointSpec,
	FAMILIES,
	type Family,
	isSecret,
	type Operation,
	type ProviderDef,
	type ProviderSpec,
	type SignInMethod,
	type Skip,
	type StoredId,
	secret,
	secretFields,
} from "./descriptor.ts";
export {
	type ProviderId,
	type ProviderIdMap,
	ProviderRegistry,
	type Resolved,
} from "./registry.ts";

import { builtIn } from "./registry.gen.ts";
import { ProviderRegistry } from "./registry.ts";

export { agents } from "./agents.ts";
export type { InstallOwnerSpec } from "./install-owner.ts";

type EntryModules = typeof builtIn;
type ModuleExports<T> = T extends object ? T[keyof T] : never;
type InstallOwnerEntry = Extract<
	ModuleExports<EntryModules[keyof EntryModules]>,
	{ kind: "installOwner" }
>;

export const installOwners = Object.values(builtIn)
	.flatMap((entries) => Object.values(entries))
	.filter(
		(entry): entry is InstallOwnerEntry =>
			typeof entry === "object" &&
			entry !== null &&
			"kind" in entry &&
			entry.kind === "installOwner",
	);

/** The built-in members; a module's members join through `contribute`. */
export const providers = new ProviderRegistry(builtIn);
