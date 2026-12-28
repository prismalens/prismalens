// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export type InstallCommand = (
	platform: NodeJS.Platform,
	version?: string,
	channel?: "stable" | "nightly",
) => string;

/** What puts an older `version` back over the newer one installed from `channel`. */
export type GoBackCommand = (
	platform: NodeJS.Platform,
	version: string,
	installed: { channel: "stable" | "nightly"; surface: "cli" | "desktop" },
) => string;

export type AdmissionOs = "linux" | "darwin" | "win32";

/** What candidate admission installs and boots per OS before a channel goes public (#1468). */
export interface InstallOwnerAdmission {
	os: AdmissionOs[];
	/** `scripts/release-artifacts.mjs` ROWS ids this owner installs. */
	artifacts?: string[];
	/** Publish jobs that make this owner's channel; required when one of them is enabled. */
	jobs?: string[];
}

export interface InstallOwnerSpec {
	kind: "installOwner";
	id: string;
	label: string;
	/** Whether releases ship this owner, so admission must cover it. */
	distributed: boolean;
	admission?: InstallOwnerAdmission;
	cli?: InstallCommand;
	desktop?: InstallCommand | string | null;
	/** Without it, an older version is a download from its release page. */
	goBack?: GoBackCommand;
	nightly?: string;
	stamp?: string;
	format?: string;
	selfUpdate?: "nsis" | "appimage";
	packages?: {
		stable: { cli: string; desktop: string };
		nightly: { cli: string; desktop: string };
	};
}

export function defineInstallOwner<const Spec extends InstallOwnerSpec>(
	spec: Spec,
): Spec {
	return spec;
}
