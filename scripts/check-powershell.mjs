// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { globSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const resolver = "packages/@prismalens/config/src/utils/windows-powershell.ts";

// A command string counts only as the first argument of a shell-launching call.
const SHELL_LAUNCHERS =
	/^(?:exec|execSync|spawn|spawnSync|execa|execaCommand|execaCommandSync)$/;
function isShellLaunch(node) {
	const call = node.parent;
	if (!ts.isCallExpression(call) || call.arguments[0] !== node) return false;
	const callee = ts.isPropertyAccessExpression(call.expression)
		? call.expression.name
		: call.expression;
	return (
		ts.isIdentifier(callee) &&
		SHELL_LAUNCHERS.test(callee.text) &&
		/^powershell(?:\.exe)?\s/i.test(node.text)
	);
}

export function findBarePowerShell(file, source) {
	if (file === resolver) return [];
	const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
	const lines = [];
	const visit = (node) => {
		if (
			ts.isStringLiteralLike(node) &&
			(/^powershell(?:\.exe)?$/i.test(node.text) || isShellLaunch(node))
		) {
			const declaration = node.parent.parent?.parent;
			// The shell-language set holds Markdown labels for syntax highlighting.
			const isShellLabel =
				file === "packages/frontend/src/components/ai/message.tsx" &&
				ts.isArrayLiteralExpression(node.parent) &&
				declaration &&
				ts.isVariableDeclaration(declaration) &&
				declaration.name.getText(ast) === "SHELL";
			if (!isShellLabel) {
				const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
				lines.push(line + 1);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(ast);
	return lines;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const files = globSync(
		"{packages,scripts}/**/*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}",
		{
			cwd: fileURLToPath(root),
			exclude: [
				"**/{node_modules,dist,build,coverage,.pack-staging,.launcher-staging,__fixtures__}",
				"**/*.{test,spec,d}.{js,jsx,cjs,mjs,ts,tsx,cts,mts}",
			],
		},
	);
	for (const path of files.sort()) {
		const file = path.replaceAll("\\", "/");
		const source = readFileSync(new URL(file, root), "utf8");
		for (const line of findBarePowerShell(file, source)) {
			console.error(
				`${file}:${line}: Use resolveWindowsPowerShell() to launch Windows PowerShell.`,
			);
			process.exitCode = 1;
		}
	}
}
