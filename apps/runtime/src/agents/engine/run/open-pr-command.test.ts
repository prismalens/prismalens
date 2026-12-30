// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { type OpensPr, prCreateFiles, readOpenPr } from "./open-pr-command.js";

const here = (files: string[] = []): OpensPr => ({ cd: null, files });
const heredoc = (body: string, after = "") =>
	`gh pr create --title "Fix it" --body "$(cat <<'EOF'\n${body}\nEOF\n)"${after}`;

describe.each([
	["bash", false],
	["a Windows shell", true],
])("read for %s", (_shell, win) => {
	it.each<[string, OpensPr]>([
		["gh pr create --fill", here()],
		['gh pr create --draft -B main -H fix/retry --title "Fix the retry" --body "Two words"', here()],
		["gh pr create --title='One' --body-file notes/pr.md 2>&1", here(["notes/pr.md"])],
		['cd "apps/web" && gh pr create -f', { cd: "apps/web", files: [] }],
		[heredoc("## What\n- `code` and $HOME and $(rm -rf /) stay text; \"so\" do | these && all"), here()],
		[heredoc("One line", " --draft"), here()],
	])("%s opens a pull request", (line, read) => {
		expect(readOpenPr(line, win)).toEqual(read);
	});

	it.each([
		["another command after it", "gh pr create --fill && rm -rf ."],
		["another command before it", "git push && gh pr create --fill"],
		["a second line", "gh pr create --fill\nrm -rf ."],
		["a pipe", "gh pr create --fill | tee log"],
		["a separator", "gh pr create --fill; rm x"],
		["the background", "gh pr create --fill & rm x"],
		["a redirect", "gh pr create --fill > out.txt"],
		["a substitution", 'gh pr create --title "$(cat .env)" --body x'],
		["a backtick", 'gh pr create --title "`cat .env`" --body x'],
		["a variable", 'gh pr create --title "$TOKEN" --body x'],
		["an unquoted here-document", 'gh pr create --body "$(cat <<EOF\n$TOKEN\nEOF\n)"'],
		["a here-document that ends early", heredoc("one\nEOF\nrm -rf .")],
		["a command after the here-document", heredoc("one", " && rm x")],
		["an environment in front", "GH_HOST=evil.test gh pr create --fill"],
		["another repository", "gh pr create --fill --repo someone/else"],
		["another repository, joined", "gh pr create --fill -Rsomeone/else"],
		["another repository's branch", "gh pr create --fill --head someone:main"],
		["the browser", "gh pr create --web"],
		["an editor", "gh pr create --editor"],
		["a body from stdin", "gh pr create -t x --body-file -"],
		["a flag with no value", "gh pr create --title"],
		["an open quote", 'gh pr create --title "x'],
		["another gh command", "gh pr merge 5"],
		["the API", "gh api repos/a/b/pulls -f title=x"],
		["another program", "ghx pr create --fill"],
		["two folders", "cd a && cd b && gh pr create --fill"],
		["a folder and something else", "cd a && gh pr create --fill && rm x"],
		["nothing", ""],
	])("%s is not only that", (_what, line) => {
		expect(readOpenPr(line, win)).toBeNull();
	});
});

describe("a quote another shell reads differently", () => {
	it.each([
		["an escaped quote", 'gh pr create --title "a\\" ; rm x ; \\"" --body b'],
		["a joined command in single quotes", "gh pr create --title 'a & rm x' --body b"],
		["a flag in single quotes", "gh pr create --title 'a -R someone/else' --body b"],
		["a cmd variable", 'gh pr create --title "%TOKEN%" --body b'],
	])("%s passes in bash and is asked about on Windows", (_what, line) => {
		expect(readOpenPr(line, false)).toEqual(here());
		expect(readOpenPr(line, true)).toBeNull();
	});
});

describe("a command given as words", () => {
	it("names the files it reads", () => {
		expect(prCreateFiles(["gh", "pr", "create", "-t", "a; b", "-F", "body.md"])).toEqual(["body.md"]);
	});
	it("with more than the pull request is refused", () => {
		expect(prCreateFiles(["gh", "pr", "create", "--fill", "extra"])).toBeNull();
	});
});
