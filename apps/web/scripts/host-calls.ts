// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A call through the module's own `client` or `orpc` always reaches the page's server, even in a
 * thread of a paired host. A query key names no host, so building one there is fine.
 */
import { globSync, readFileSync } from "node:fs";
import ts from "typescript";

/** What belongs to the page's own server, whichever host is on screen. */
const HOME_ONLY: Record<string, string> = {
	"src/lib/first-run-gate.ts": "the first run of this server",
	"src/lib/person-settings.ts": "what follows the person is kept at home",
	"src/lib/push.ts": "this origin's service worker",
	"src/routes/_authenticated.tsx": "the page's own sign-in and first run",
};
const KEYS = new Set([
	"key",
	"queryKey",
	"infiniteKey",
	"mutationKey",
	"streamedKey",
]);

/** Whether a function or block around it binds the same name, as `const { orpc } = useHost()` does. */
function shadowed(id: ts.Identifier): boolean {
	const binds = (b: ts.BindingName): boolean =>
		ts.isIdentifier(b)
			? b.text === id.text
			: b.elements.some((e) => ts.isBindingElement(e) && binds(e.name));
	for (let at: ts.Node = id.parent; at.parent; at = at.parent) {
		if (ts.isFunctionLike(at) && at.parameters.some((p) => binds(p.name)))
			return true;
		if (
			ts.isBlock(at) &&
			at.statements.some(
				(s) =>
					ts.isVariableStatement(s) &&
					s.declarationList.declarations.some((d) => binds(d.name)),
			)
		)
			return true;
	}
	return false;
}

const calls: string[] = [];
for (const file of globSync("src/**/*.{ts,tsx}")) {
	const name = file.replaceAll("\\", "/");
	if (/\.test\.|^src\/test\/|^src\/lib\/host\//.test(name) || HOME_ONLY[name])
		continue;
	const text = readFileSync(file, "utf8");
	if (!text.includes("/orpc-client")) continue;
	const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
	const mine = new Set<string>();
	for (const s of source.statements)
		if (
			ts.isImportDeclaration(s) &&
			/\/orpc-client$/.test((s.moduleSpecifier as ts.StringLiteral).text)
		) {
			const names = s.importClause?.namedBindings;
			if (names && ts.isNamedImports(names))
				for (const e of names.elements)
					if (/^(client|orpc)$/.test((e.propertyName ?? e.name).text))
						mine.add(e.name.text);
		}
	const visit = (n: ts.Node): void => {
		if (ts.isImportDeclaration(n)) return;
		if (
			ts.isIdentifier(n) &&
			mine.has(n.text) &&
			ts.isPropertyAccessExpression(n.parent) &&
			n.parent.expression === n &&
			!shadowed(n)
		) {
			let at: ts.Node = n.parent;
			while (
				ts.isPropertyAccessExpression(at.parent) &&
				at.parent.expression === at
			)
				at = at.parent;
			if (!KEYS.has((at as ts.PropertyAccessExpression).name.text)) {
				const { line } = source.getLineAndCharacterOfPosition(n.getStart());
				calls.push(`${name}:${line + 1} ${at.getText()}`);
			}
		}
		ts.forEachChild(n, visit);
	};
	visit(source);
}
if (calls.length) {
	console.error(
		`These always call the page's own server. Take \`client\` or \`orpc\` from \`useHost()\`, or from \`hostSession(host)\` outside a component:\n${calls.join("\n")}`,
	);
	process.exit(1);
}
console.log("host calls: pass");
