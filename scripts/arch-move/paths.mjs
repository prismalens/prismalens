// Repoints path and package-name strings (CI, scripts, configs, docs) at the new layout.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { destination } from "./map.mjs";

const git = (...a) =>
	execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const bare = {
	"packages/api": "apps/runtime",
	"packages/cli": "apps/runtime",
	"packages/frontend": "apps/web",
	"packages/desktop": "apps/desktop",
	"packages/@prismalens/contracts": "packages/wire",
	"packages/@prismalens/registry": "tools/registry",
};
const left = new Map();
function repoint(token) {
	const trail = token.endsWith("/") ? "/" : "";
	const t = token.replace(/\/$/, "");
	if (bare[t]) return bare[t] + trail;
	const to = destination(t + trail) ?? destination(`${t}/`)?.replace(/\/$/, "");
	if (to && to !== t + trail && to !== `${t}/`) return to;
	if (to === null) left.set(t, (left.get(t) ?? 0) + 1);
	return token;
}
const skip =
	/^(docs\/internals\/|pnpm-lock\.yaml|scripts\/arch-move\/|apps\/runtime\/npm-shrinkwrap|packages\/@prismalens\/database\/|scripts\/agent-locks\/)|CHANGELOG\.md$|\.(png|jpg|ico|woff2?|sql|zip|tgz|gif|webp|patch)$/;
let n = 0;
for (const f of git("ls-files", "-z")
	.split("\0")
	.filter((f) => f && !skip.test(f))) {
	let before;
	try {
		before = readFileSync(f, "utf8");
	} catch {
		continue;
	}
	const after = before
		.replace(
			/packages\/(?:@prismalens\/[a-z-]+|api|cli|frontend|desktop)(?![\w-])(?:\/[\w@.-]+)*\/?/g,
			repoint,
		)
		.replace(/packages\/@prismalens\/\*/g, "packages/*")
		.replace(
			/(--filter[ =]"?!?)@prismalens\/(api|auth|config|database|engine|integrations|logger)\b/g,
			"$1prismalens",
		)
		.replace(
			/(--filter[ =]"?!?)@prismalens\/(contracts|providers)\b/g,
			"$1@prismalens/wire",
		);
	if (after !== before) {
		writeFileSync(f, after);
		n++;
	}
}
console.log(`${n} files repointed`);
console.log(
	[...left].map(([k, v]) => `dropped, left as is: ${k} (${v})`).join("\n"),
);
