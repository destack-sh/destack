import { join } from "node:path";
import type { Environment } from "@destack/environment";
import { PackageRole } from "@destack/package";
import {
    type ModifiersBase,
    type Node,
    ModifierFlags,
    type SourceFile,
    isCallExpression,
    isClassDeclaration,
    isFunctionDeclaration,
    isIdentifier,
    isInterfaceDeclaration,
    isIntersectionTypeNode,
    isParenthesizedTypeNode,
    isPropertyAccessExpression,
    isUnionTypeNode,
    isObjectLiteralExpression,
    isConstructorDeclaration,
    isGetAccessorDeclaration,
    isMethodDeclaration,
    isMethodSignatureDeclaration,
    isPropertyAssignment,
    isPropertyDeclaration,
    isPropertySignatureDeclaration,
    isSetAccessorDeclaration,
    isShorthandPropertyAssignment,
    isStringLiteral,
    isTypeAliasDeclaration,
    isTypeLiteralNode,
    isVariableStatement,
} from "typescript/unstable/ast";
import { API, SymbolFlags } from "typescript/unstable/async";
import { readDefinition } from "../check/configuration.ts";
import { type ToolResult, runBun } from "../check/tool.ts";
import type { Diagnostic } from "../diagnostic/diagnostic.ts";
import { CheckError } from "../error/index.ts";
import { Toolchain } from "../toolchain/index.ts";
import { Workspace } from "../workspace/index.ts";
import { classifyLines } from "./markdown.ts";

/** The directory a package's README listings are compiled in, with their own tsconfig. */
export const README_DIRECTORY = "node_modules/.cache/destack/readme";

/** The directory a package's README names resolve in, beside the workspace's exports. */
export const README_NAMES_DIRECTORY = "node_modules/.cache/destack/readme-names";

/** The directory a package's README excerpts are parsed in, beside the files they quote. */
export const README_EXCERPTS_DIRECTORY = "node_modules/.cache/destack/readme-excerpts";

/** A code name without members: a type, a constant, or a function written as a signature. */
const CODE_NAME =
    /(?<![\w$.-])(?:[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*(?![\w$-])|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[a-z][A-Za-z0-9]*(?=\((?:\s*(?:\.\.\.)?[A-Za-z_$][\w$]*\s*(?:,\s*(?:\.\.\.)?[A-Za-z_$][\w$]*\s*)*)?\)))/gu;

/** An identifier of a listing. */
const IDENTIFIER = /[A-Za-z_$][\w$]*/gu;

/** A fenced listing with its language and info, or a heading of the second or third level. */
const BLOCK = /^```(\w*)([^\n]*)\n([\s\S]*?)^```$|^#{2,3} (.*)$/gmu;

/** The info of an excerpt's fence: the file it quotes, relative to the package. */
const EXCERPT_INFO = /^ excerpt (\S+)$/u;

/** A README's TypeScript listing: its section, its language and its body. */
export interface ReadmeListing {
    /** The heading of the listing's section, such as `Tunnels`. */
    readonly section: string;
    /** The listing's language, `ts` or `tsx`. */
    readonly language: "ts" | "tsx";
    /** The listing's code. */
    readonly body: string;
}

/** A README's quote of a source file's declarations, after a fence like `ts excerpt src/a.ts`. */
export interface ReadmeExcerpt {
    /** The quoted file, relative to the package. */
    readonly path: string;
    /** The quoted declarations, each member as in the file without its body. */
    readonly body: string;
    /** The zero-based line of the fence. */
    readonly line: number;
}

/** A code name in a README's prose, and its line. */
export interface ReadmeName {
    /** The name. */
    readonly name: string;
    /** The zero-based line. */
    readonly line: number;
}

/** A package README's TypeScript listings, the listings of each section compiled as one module. */
export const Readme = {
    /** Read a README's TypeScript listings in order, each with the section it is in. */
    listings(markdown: string): ReadmeListing[] {
        // walk the headings and listings in order
        let section = "";
        const listings: ReadmeListing[] = [];
        for (const [, language, info = "", body = "", heading] of markdown.matchAll(BLOCK)) {
            // enter a section
            if (heading !== undefined) {
                section = heading.trim();
            }
            // take a TypeScript listing, leaving out excerpts
            else if ((language === "ts" || language === "tsx") && !EXCERPT_INFO.test(info)) {
                listings.push({ section, language, body });
            }
        }

        return listings;
    },

    /** Read a README's excerpts in order. */
    excerpts(markdown: string): ReadmeExcerpt[] {
        return [...markdown.matchAll(BLOCK)].flatMap(({ 2: info = "", 3: body = "", index }) => {
            const path = EXCERPT_INFO.exec(info)?.[1];
            const line = markdown.slice(0, index).split("\n").length - 1;

            return path === undefined ? [] : [{ path, body, line }];
        });
    },

    /** Read the code names in backticks outside the comparison that no listing has. */
    names(markdown: string): ReadmeName[] {
        // read the identifiers of the listings, which compile on their own
        const listed = new Set(
            [...Readme.listings(markdown), ...Readme.excerpts(markdown)].flatMap(
                (listing) => listing.body.match(IDENTIFIER) ?? [],
            ),
        );

        // read the prose lines of each section but the comparison
        let section = "";
        const lines = classifyLines(markdown).flatMap(({ text, region }, line) => {
            section = text.startsWith("## ") ? text.slice(3).trim() : section;

            return region === "prose" && section !== "Comparison" ? [{ text, line }] : [];
        });

        // read the code names in backticks, leaving out keys such as Control+r and string text
        return lines.flatMap(({ text, line }) =>
            [...text.matchAll(/`([^`]+)`/gu)]
                .map(([, span = ""]) => span)
                .filter((span) => !span.includes("+"))
                .flatMap((span) => [
                    ...span.replaceAll(/"[^"]*"|'[^']*'/gu, "").matchAll(CODE_NAME),
                ])
                .map(([name]) => ({ name, line }))
                .filter(({ name }) => !listed.has(name)),
        );
    },

    /** Find the code names of a package's README that no export of its workspace or global has. */
    async resolve(directory: string, environment: Environment<"files">): Promise<Diagnostic[]> {
        // read the README's code names, none without a README
        const { files } = environment;
        const source = join(directory, "README.md");
        const names = (await files.exists(source))
            ? Readme.names(await files.readTextFile(source))
            : [];
        if (names.length === 0) {
            return [];
        }

        // list the module of each export of the workspace's packages
        const workspace = await Workspace.read(directory, files);
        if (workspace === undefined) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `package '${directory}' is invalid: missing workspace`,
            );
        }
        const modules = await workspace.exports(files);

        // import each module as a namespace, with JSX on so .tsx modules load
        const folder = join(directory, README_NAMES_DIRECTORY);
        const file = join(folder, "names.ts");
        const imports = modules.map(
            (module, position) =>
                `import type * as module${position} from ${JSON.stringify(module)};`,
        );
        const program = `${imports.join("\n")}\nexport {};\n`;
        const configuration = {
            extends: "../../../../tsconfig.json",
            compilerOptions: { jsx: "preserve" },
            include: [],
            files: ["names.ts"],
        };
        await files.mkdir(folder, { recursive: true });
        await files.writeTextFile(file, program);
        await files.writeTextFile(join(folder, "tsconfig.json"), JSON.stringify(configuration));

        // open the program in TypeScript, closing it once read
        const api = new API({ cwd: directory });
        try {
            // read the exports of each module, refusing one that does not load
            const snapshot = await api.updateSnapshot({
                openProjects: [join(folder, "tsconfig.json")],
            });
            const [project] = snapshot.getProjects();
            if (project === undefined) {
                throw CheckError.of(
                    "CONFIGURATION_INVALID",
                    `program '${file}' is invalid: missing`,
                );
            }
            const { checker } = project;
            const positions = imports.map(
                (_, position) =>
                    program.indexOf(`* as module${position} from`) +
                    `* as module${position} from "`.length,
            );
            const symbols = await checker.getSymbolAtPosition(file, positions);
            const known = new Set<string>();
            for (const [position, symbol] of symbols.entries()) {
                if (symbol === undefined) {
                    throw CheckError.of(
                        "CONFIGURATION_INVALID",
                        `module '${modules[position]}' is invalid: it does not load`,
                    );
                }
                for (const { name } of await checker.getExportsOfModule(symbol)) {
                    known.add(name);
                }
            }

            // report each name that no export or global has
            const at = { document: file, position: program.length };
            const meaning = SymbolFlags.Value | SymbolFlags.Type | SymbolFlags.Namespace;
            const missing: Diagnostic[] = [];
            for (const { name, line } of names) {
                const isGlobal =
                    !known.has(name) &&
                    (await checker.resolveName(name, meaning, at, false)) !== undefined;
                if (!known.has(name) && !isGlobal) {
                    missing.push({
                        code: "markdown(readme-name)",
                        message: `name '${name}' is missing: no export, global or listing has it`,
                        severity: "error",
                        filename: "README.md",
                        labels: [{ span: { offset: 0, length: 0, line: line + 1, column: 1 } }],
                    });
                }
            }

            return missing;
        } finally {
            await api.close();
        }
    },

    /** Find the members of a package's README excerpts that differ from the files they quote. */
    async compare(directory: string, environment: Environment<"files">): Promise<Diagnostic[]> {
        // read the README's excerpts, none without a README
        const { files } = environment;
        const source = join(directory, "README.md");
        const excerpts = (await files.exists(source))
            ? Readme.excerpts(await files.readTextFile(source))
            : [];
        if (excerpts.length === 0) {
            return [];
        }

        // write each excerpt as a file beside the program that parses the quoted files
        const folder = join(directory, README_EXCERPTS_DIRECTORY);
        await files.remove(folder, { recursive: true, force: true });
        await files.mkdir(folder, { recursive: true });
        const pairs = excerpts.map((excerpt, position) => ({
            excerpt,
            listed: join(folder, `${position + 1}.ts`),
            quoted: join(directory, excerpt.path),
        }));
        for (const { excerpt, listed } of pairs) {
            await files.writeTextFile(listed, excerpt.body);
        }
        const configuration = {
            extends: "../../../../tsconfig.json",
            include: [],
            files: [
                ...pairs.map(({ listed }) => listed),
                ...new Set(pairs.map(({ quoted }) => quoted)),
            ],
        };
        await files.writeTextFile(join(folder, "tsconfig.json"), JSON.stringify(configuration));

        // open the program in TypeScript, closing it once read
        const api = new API({ cwd: directory });
        try {
            const snapshot = await api.updateSnapshot({
                openProjects: [join(folder, "tsconfig.json")],
            });
            const [project] = snapshot.getProjects();
            if (project === undefined) {
                throw CheckError.of(
                    "CONFIGURATION_INVALID",
                    `program '${folder}' is invalid: missing`,
                );
            }

            // compare each member of each excerpt with the member of the quoted file
            const differences: Diagnostic[] = [];
            for (const { excerpt, listed, quoted } of pairs) {
                const report = (message: string) =>
                    differences.push({
                        code: "markdown(readme-excerpt)",
                        message,
                        severity: "error",
                        filename: "README.md",
                        labels: [
                            { span: { offset: 0, length: 0, line: excerpt.line + 1, column: 1 } },
                        ],
                    });

                // read both files, refusing a quoted file that does not exist
                const listing = await project.program.getSourceFile(listed);
                const file = await project.program.getSourceFile(quoted);
                if (listing === undefined || file === undefined) {
                    report(`excerpt '${excerpt.path}' is invalid: no such file`);
                    continue;
                }

                // refuse an excerpt without members, which would compare nothing
                const quotes = Members.of(listing);
                if (quotes.size === 0) {
                    report(`excerpt '${excerpt.path}' is invalid: no members to compare`);
                    continue;
                }

                // match each quoted member by its declaration's name and its own name,
                //  any of the declarations that share the name, such as a type and its value
                const members = Members.of(file);
                for (const [key, texts] of quotes) {
                    const originals = members.get(key);
                    for (const text of texts) {
                        // report a member the source does not declare
                        if (originals === undefined) {
                            report(
                                `member '${key}' is missing: '${excerpt.path}' does not declare it`,
                            );
                        }
                        // report a member whose text differs from every declaration
                        else if (!originals.includes(text)) {
                            const alternatives = originals.join("' or '");
                            report(
                                `member '${key}' differs from '${excerpt.path}': '${alternatives}'`,
                            );
                        }
                    }
                }
            }

            return differences;
        } finally {
            await api.close();
        }
    },

    /** Typecheck a package's README listings in their own program, none for an app without one. */
    async check(
        directory: string,
        toolchain: Toolchain,
        environment: Environment<"files" | "process">,
    ): Promise<ToolResult> {
        // read the README, which every library has and an app or a bridge may leave out
        const { files } = environment;
        const source = join(directory, "README.md");
        const definition = await readDefinition(directory, files);
        const isOptional = definition !== undefined && PackageRole.isInstallable(definition.role);
        const isWritten = await files.exists(source);
        if (!isWritten && isOptional) {
            return { code: 0, stdout: "", stderr: "" };
        } else if (!isWritten) {
            throw CheckError.of(
                "CONFIGURATION_INVALID",
                `package '${directory}' is invalid: missing README.md`,
            );
        }

        // skip compiling when the README has no TypeScript listings
        const listings = Readme.listings(await files.readTextFile(source));
        if (listings.length === 0) {
            return { code: 0, stdout: "", stderr: "" };
        }

        // group the listings by section, so a section declares its fixtures once
        const sections = Map.groupBy(listings, (listing) => listing.section);
        const modules = [...sections.values()].map((group, position) => {
            const language = group.some((listing) => listing.language === "tsx") ? "tsx" : "ts";
            const body = group.map((listing) => listing.body).join("\n");

            return { name: `${position + 1}.${language}`, body };
        });

        // write each section as a module of its own, replacing the last run's
        const folder = join(directory, README_DIRECTORY);
        await files.remove(folder, { recursive: true, force: true });
        await files.mkdir(folder, { recursive: true });
        for (const { name, body } of modules) {
            await files.writeTextFile(join(folder, name), `${body}export {};\n`);
        }
        const names = modules.map(({ name }) => name);

        // compile them on the package's tsconfig, as rustdoc compiles doc listings apart from the crate
        const configuration = {
            extends: "../../../../tsconfig.json",
            include: [],
            files: names,
        };
        await files.writeTextFile(join(folder, "tsconfig.json"), JSON.stringify(configuration));

        return await runBun(
            [
                "check",
                "--no-script",
                "--project",
                folder,
                "--no-pretty",
                ...names.map((name) => join(folder, name)),
            ],
            "bun check",
            directory,
            environment,
        );
    },
};

/** The members of a file's top-level declarations, each without its body. */
const Members = {
    /** Read the members of a file's declarations as `Declaration.member`, and its functions. */
    of(file: SourceFile): Map<string, string[]> {
        // collect the texts of each key, which a type and its value may share
        const members = new Map<string, string[]>();
        const add = (key: string, text: string) => {
            members.set(key, [...(members.get(key) ?? []), text]);
        };
        for (const statement of file.statements) {
            // read a function as a member of its own, keyed by its name
            if (isFunctionDeclaration(statement) && statement.name !== undefined) {
                add(statement.name.text, Members.text(statement, statement.body, file));
            }

            // read the members of each declaration
            for (const [declaration, containers] of Members.containers(statement)) {
                for (const node of containers.flatMap((container) => Members.elements(container))) {
                    const member = Members.member(node);
                    if (member !== undefined) {
                        add(`${declaration}.${member.name}`, Members.text(node, member.end, file));
                    }
                }
            }
        }

        return members;
    },

    /** List the named declarations of a statement, each with the nodes that contain its members. */
    containers(statement: Node): [string, Node[]][] {
        // read a class or an interface whole
        if (isClassDeclaration(statement) || isInterfaceDeclaration(statement)) {
            return statement.name === undefined ? [] : [[statement.name.text, [statement]]];
        }
        // read the type literals of a type alias
        else if (isTypeAliasDeclaration(statement)) {
            return [[statement.name.text, Members.types(statement.type)]];
        }
        // read the type literal and the object literals of each variable
        else if (isVariableStatement(statement)) {
            return statement.declarationList.declarations.flatMap((declaration) => {
                if (!isIdentifier(declaration.name)) {
                    return [];
                }
                const typed = declaration.type === undefined ? [] : Members.types(declaration.type);
                const literals =
                    declaration.initializer === undefined
                        ? []
                        : Members.literals(declaration.initializer);
                const entry: [string, Node[]] = [declaration.name.text, [...typed, ...literals]];

                return [entry];
            });
        }
        // read a function by its name alone
        else if (isFunctionDeclaration(statement)) {
            return statement.name === undefined ? [] : [[statement.name.text, []]];
        }

        return [];
    },

    /** Find the type literals of a type, also inside intersections, unions and parentheses. */
    types(type: Node): Node[] {
        // take a type literal
        if (isTypeLiteralNode(type)) {
            return [type];
        }
        // look into each part of an intersection or a union
        else if (isIntersectionTypeNode(type) || isUnionTypeNode(type)) {
            return type.types.flatMap((part) => Members.types(part));
        }
        // look inside parentheses
        else if (isParenthesizedTypeNode(type)) {
            return Members.types(type.type);
        }

        return [];
    },

    /** Find the object literals of an expression and its calls, like `schema.object({ … })`. */
    literals(expression: Node): Node[] {
        // take an object literal
        if (isObjectLiteralExpression(expression)) {
            return [expression];
        }
        // look into each argument of a call, and into the call it chains on
        else if (isCallExpression(expression)) {
            const callee = isPropertyAccessExpression(expression.expression)
                ? Members.literals(expression.expression.expression)
                : [];
            const literals = expression.arguments.flatMap((argument) => Members.literals(argument));

            return [...callee, ...literals];
        }

        return [];
    },

    /** List the members of a class, an interface, a type literal or an object literal. */
    elements(container: Node): readonly Node[] {
        // read the members of a class, an interface or a type literal
        if (
            isClassDeclaration(container) ||
            isInterfaceDeclaration(container) ||
            isTypeLiteralNode(container)
        ) {
            return container.members;
        }
        // read the properties of an object literal
        else if (isObjectLiteralExpression(container)) {
            return container.properties;
        }

        return [];
    },

    /** Read a member's name, `static` first when static, and the node its text ends before. */
    member(node: Node): { readonly name: string; readonly end: Node | undefined } | undefined {
        // read the name of the member and the node its text ends before
        let declaration:
            | { readonly name: Node; readonly end: Node | undefined; readonly isStatic: boolean }
            | undefined;

        // name a constructor by its keyword
        if (isConstructorDeclaration(node)) {
            return { name: "constructor", end: node.body };
        }
        // end a method or an accessor before its body
        else if (
            isMethodDeclaration(node) ||
            isGetAccessorDeclaration(node) ||
            isSetAccessorDeclaration(node)
        ) {
            declaration = { name: node.name, end: node.body, isStatic: Members.isStatic(node) };
        }
        // end a class property before its initializer
        else if (isPropertyDeclaration(node)) {
            declaration = {
                name: node.name,
                end: node.initializer,
                isStatic: Members.isStatic(node),
            };
        }
        // take a signature or an object property whole
        else if (
            isPropertySignatureDeclaration(node) ||
            isMethodSignatureDeclaration(node) ||
            isPropertyAssignment(node) ||
            isShorthandPropertyAssignment(node)
        ) {
            declaration = { name: node.name, end: undefined, isStatic: false };
        }

        // name the member by an identifier or a string, leaving private members out
        const { name, end, isStatic } = declaration ?? {};
        if (name === undefined || !(isIdentifier(name) || isStringLiteral(name))) {
            return undefined;
        }

        return { name: isStatic === true ? `static ${name.text}` : name.text, end };
    },

    /** Report whether a class member is static. */
    isStatic(member: ModifiersBase): boolean {
        return (member.modifierFlags & ModifierFlags.Static) !== 0;
    },

    /** Read a member's text from its doc comment to the node its declaration ends before. */
    text(member: Node, end: Node | undefined, file: SourceFile): string {
        // read from the doc comment
        const start = member.jsDoc?.[0]?.getStart(file) ?? member.getStart(file);
        const text = file.text.slice(start, end?.getStart(file) ?? member.end);

        // collapse spaces, and drop spaces inside brackets, trailing commas and the closing separator
        const collapsed = text.replaceAll(/\s+/gu, " ");
        const tight = collapsed
            .replaceAll(/,?\s*([)\]}>])/gu, "$1")
            .replaceAll(/([([{<])\s+/gu, "$1");

        return tight.trim().replace(/\s*[;,=]$/u, "");
    },
};
