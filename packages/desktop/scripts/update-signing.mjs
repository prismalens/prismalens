// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	derivePublicKeyPem,
	parseUpdateManifestYaml,
	resignUpdateManifest,
} from "builder-util";
import { parse, stringify } from "yaml";

export function signFeed(text, privateKeys) {
	const file = "update manifest";
	return resignUpdateManifest(
		parseUpdateManifestYaml(text, file),
		privateKeys,
		file,
	).content;
}

export function trustKeys(privateKeys) {
	return privateKeys.map(derivePublicKeyPem);
}

// The user afterPack hook runs after the builder writes app-update.yml and before the macOS seal.
export default function afterPack({ packager, appOutDir }) {
	const file = join(packager.getResourcesDir(appOutDir), "app-update.yml");
	const config = parse(readFileSync(file, "utf8"));
	config.updateManifestPublicKeys = JSON.parse(
		process.env.PRISMALENS_UPDATE_PUBLIC_KEYS,
	);
	writeFileSync(file, stringify(config));
}
