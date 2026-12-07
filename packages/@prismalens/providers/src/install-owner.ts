// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export type InstallCommand = (
	platform: NodeJS.Platform,
	version?: string,
	channel?: "stable" | "nightly",
) => string;

export interface InstallOwnerSpec {
	kind: "installOwner";
	id: string;
	label: string;
	cli?: InstallCommand;
	desktop?: InstallCommand | string | null;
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
