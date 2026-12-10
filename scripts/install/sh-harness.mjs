// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// install.sh run against a fake curl that serves a mirror directory and a GitHub directory, and a
// fake uname that makes the host linux-x64 whatever runs it, Git Bash on Windows included.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

export const INSTALLER = fileURLToPath(
	new URL("./install.sh", import.meta.url),
);
export const MIRROR = "https://downloads.prismalens.io";
export const GITHUB =
	"https://github.com/prismalens/prismalens/releases/download";
// A fake uname makes the host linux-x64 whatever runs the test, Git Bash on Windows included.
export const platform = "linux";
export const arch = "x64";
export const skip =
	spawnSync("sh", ["-c", "command -v tar sha256sum"]).status === 0
		? false
		: "needs sh with tar and sha256sum";
export const ARCHIVE = `prismalens-0.5.6-${platform}-${arch}.tar.gz`;

export const FAKE_CURL = `#!/bin/sh
url=
out=
speed=plain
prev=
for a in "$@"; do
	case "$a" in https://*) url=$a ;; --speed-limit) speed=stall ;; esac
	[ "$prev" != -o ] || out=$a
	prev=$a
done
case "$*" in *" -sIL "*|"-sIL "*)
	# HANG_SIZE: a redirect answers, then the final headers never come; only a total time limit ends it.
	[ "\${HANG_SIZE:-}" = 1 ] || exit 0
	printf 'HTTP/1.1 302 Found\\r\\nContent-Length: 5242880000\\r\\n\\r\\n'
	case "$*" in *--max-time*) exit 28 ;; esac
	sleep 60
	exit 0 ;;
esac
echo "$url $speed" >>"$FAKE_LOG"
case "$url" in
"${MIRROR}/"*) file="$MIRROR_ROOT/\${url#${MIRROR}/}" ;;
"${GITHUB}/"*) file="$GITHUB_ROOT/\${url#${GITHUB}/}" ;;
*) exit 6 ;;
esac
[ "\${FAIL_MIRROR_ARCHIVE:-}" != 1 ] || case "$url" in "${MIRROR}/"*.tar.gz) exit 18 ;; esac
[ -f "$file" ] || exit 22
cp "$file" "$out"
`;

export const UNAME = `#!/bin/sh
case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo Linux ;; esac
`;

/** A release archive whose pl prints `says`, alongside its SHA256SUMS. */
export function release(root, says, { sums = true, version = "0.5.6" } = {}) {
	const bundle = `prismalens-${version}-${platform}-${arch}`;
	const archive = `${bundle}.tar.gz`;
	const stage = mkdtempSync(join(tmpdir(), "pl-stage-"));
	const top = join(stage, bundle, "bin");
	mkdirSync(top, { recursive: true });
	for (const name of ["pl", "prismalens"]) {
		writeFileSync(join(top, name), `#!/bin/sh\necho "${says}"\n`);
		chmodSync(join(top, name), 0o755);
	}
	const dir = join(root, `v${version}`);
	mkdirSync(dir, { recursive: true });
	execFileSync("tar", ["-czf", archive, bundle], { cwd: stage });
	copyFileSync(join(stage, archive), join(dir, archive));
	const digest = createHash("sha256")
		.update(readFileSync(join(dir, archive)))
		.digest("hex");
	if (sums) writeFileSync(join(dir, "SHA256SUMS"), `${digest}  ${archive}\n`);
	return digest;
}

export function run(extraEnv = {}) {
	const work = mkdtempSync(join(tmpdir(), "pl-install-test-"));
	const mirror = join(work, "mirror");
	const github = join(work, "github");
	const bin = join(work, "fake");
	mkdirSync(bin);
	writeFileSync(join(bin, "curl"), FAKE_CURL);
	writeFileSync(join(bin, "uname"), UNAME);
	for (const name of ["curl", "uname"]) chmodSync(join(bin, name), 0o755);
	const log = join(work, "requests.log");
	writeFileSync(log, "");
	const go = (version = "0.5.6") =>
		spawnSync("sh", [INSTALLER], {
			encoding: "utf8",
			// A request with no time limit would hang here, not fail.
			timeout: 30_000,
			env: {
				PATH: `${bin}${delimiter}${process.env.PATH}`,
				HOME: join(work, "home"),
				PRISMALENS_INSTALL_DIR: join(work, "data"),
				PRISMALENS_INSTALL_BIN_DIR: join(work, "bin"),
				PRISMALENS_VERSION: version,
				PRISMALENS_ALLOW_DOWNGRADE: "",
				PRISMALENS_NO_MODIFY_PATH: "1",
				CI: "1",
				FAKE_LOG: log,
				MIRROR_ROOT: mirror,
				GITHUB_ROOT: github,
				...extraEnv,
			},
		});
	return {
		mirror,
		github,
		go,
		requests: () =>
			readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
		installed: () =>
			existsSync(join(work, "data", "runtime", "0.5.6", "bin", "pl")),
		pl: () =>
			execFileSync("sh", [join(work, "bin", "pl")], {
				encoding: "utf8",
				env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
			}).trim(),
	};
}
