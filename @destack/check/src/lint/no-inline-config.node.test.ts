import { describe, expect, it, test } from "vitest";
import { RuleTester } from "oxlint/plugins-dev";
import { rules } from "./plugin.ts";
import { directiveLine } from "./no-inline-config.ts";

RuleTester.describe = describe;
RuleTester.it = it;

/** The tester running each rule's valid and invalid cases. */
const tester = new RuleTester();

/** The lint settings listing this package as the workspace's one Destack package. */
const SETTINGS = {
    destack: {
        packages: [{ directory: "@destack/check", name: "@destack/check" }],
        entrypoints: ["@destack/check/src/main.ts"],
        roles: {
            "@destack/check": "library",
            "@destack/machine": "builtin",
            "@example/notes": "app",
        },
    },
};

/** A part of the kit. */
const PART = "/workspace/@destack/ui/src/card/card.tsx";

/** The module this package's bin runs. */
const ENTRYPOINT = new URL("../../src/main.ts", import.meta.url).pathname;

/** The settings of a package whose package.json describes it as checking packages. */
const DESCRIBED = {
    destack: {
        ...SETTINGS.destack,
        packages: [
            { directory: "@destack/check", name: "@destack/check", description: "Check packages." },
        ],
    },
};

/** The handle module path of a Destack package. */
const PACKAGE_HANDLE = new URL("../../src/package.ts", import.meta.url).pathname;
/** The index module path of a Destack package. */
const PACKAGE_INDEX = new URL("../../src/index.ts", import.meta.url).pathname;
/** A package source path for rules that depend on the module location. */
const SOURCE = new URL("../../src/note/note.ts", import.meta.url).pathname;

/** A host module path of the environment package, which alone reaches the host's effects. */
const ENVIRONMENT_HOST = "/workspace/@destack/environment/src/file/bun.ts";

/** A test kit module path of a Destack package, which only its tests import. */
const TEST_KIT = new URL("../../src/test/notes.ts", import.meta.url).pathname;

/** A test module path of a Destack package. */
const TEST = new URL("../../src/note/note.test.ts", import.meta.url).pathname;

/** The test runner's configuration at a package's root. */
const TEST_CONFIGURATION = new URL("../../vitest.config.ts", import.meta.url).pathname;

tester.run("require-jsdoc", rules["require-jsdoc"], {
    valid: [
        "/** The note title. */\nexport const title = 1;",
        "/** A note. */\nclass Note {\n    /** The title. */\n    title = 1;\n}",
        'export * from "./note.ts";',
        {
            code: "/** A note. */\nclass Note {\n    /** Write a value. */\n    write(value: string): void;\n    write(value: number): void;\n    write(value: unknown) {}\n}",
            filename: SOURCE,
        },
        {
            code: "/** A note. */\nclass Note {\n    /** Write a value. */\n    #write(value: string): void;\n    #write(value: number): void;\n    #write(value: unknown) {}\n}",
            filename: SOURCE,
        },
        {
            code: "export default defineConfiguration({ test: {} });",
            filename: new URL("../../vitest.config.ts", import.meta.url).pathname,
        },
    ],
    invalid: [
        { code: "export const title = 1;", errors: [{ messageId: "missing" }] },
        {
            code: "export default defineConfiguration({ test: {} });",
            filename: SOURCE,
            errors: [{ messageId: "missing" }],
        },
        {
            code: "/** A note. */\nclass Note {\n    title = 1;\n}",
            errors: [{ messageId: "missing" }],
        },
        { code: "/** The title. */\n\nconst title = 1;", errors: [{ messageId: "missing" }] },
        {
            code: "/** A note. */\nclass Note {\n    /** Write text. */\n    #write(value: string) {}\n    write(value: string) {}\n}",
            filename: SOURCE,
            errors: [{ messageId: "missing" }],
        },
    ],
});

tester.run("jsdoc-sentence", rules["jsdoc-sentence"], {
    valid: [
        "/** Send a message. */\nfunction send() {}",
        "/**\n * Send a message.\n *\n * Retry once on timeout.\n */\nfunction send() {}",
        `/** Send a message to every member${" ".repeat(55)}at once. */\nfunction send() {}`,
    ],
    invalid: [
        { code: "/** send a message. */\nfunction send() {}", errors: [{ messageId: "capital" }] },
        { code: "/** Send a message */\nfunction send() {}", errors: [{ messageId: "period" }] },
        {
            code: "/** Send a message. Retry once. */\nfunction send() {}",
            errors: [{ messageId: "sentence" }],
        },
        {
            code: "/**\n * Send a message.\n * Retry once.\n */\nfunction send() {}",
            errors: [{ messageId: "header" }],
        },
        { code: "/** Notes. */\n\nimport x from 'x';", errors: [{ messageId: "detached" }] },
        {
            code: `/** Send a message to every member of the space ${"and each of its guests ".repeat(3)}at once. */\nfunction send() {}`,
            errors: [{ messageId: "width" }],
        },
    ],
});

tester.run("comment-style", rules["comment-style"], {
    valid: [
        "// read each note",
        "// SpaceService creates spaces",
        "// NOTE #Performance: scans every note",
        "// read each note\n//  and its revisions",
        "// read each note\n// TODO #Cleanup: batch the reads",
        "// ================================================================================\n// Binary operator precedence\n// ================================================================================\n// read each operator",
        '/// <reference types="bun" />',
    ],
    invalid: [
        {
            code: "// Read each note",
            output: "// read each note",
            errors: [{ messageId: "lowercase" }],
        },
        {
            code: "// read each note.",
            output: "// read each note",
            errors: [{ messageId: "period" }],
        },
        { code: "//read", errors: [{ messageId: "space" }] },
        { code: "// TODO fix this", errors: [{ messageId: "tag" }] },
        { code: "// read - then write", errors: [{ messageId: "dash" }] },
        {
            code: "// read each note\n// and its revisions",
            errors: [{ messageId: "continuation" }],
        },
    ],
});

tester.run("branch-comment-position", rules["branch-comment-position"], {
    valid: [
        "// small\nif (a) {\n    b();\n}\n// large\nelse {\n    c();\n}",
        "if (a) {\n    // only\n    b();\n}",
    ],
    invalid: [
        {
            code: "if (a) {\n    // small\n    b();\n} else {\n    c();\n}",
            errors: [{ messageId: "position" }],
        },
    ],
});

tester.run("padding-before-return", rules["padding-before-return"], {
    valid: [
        "function f() {\n    a();\n    b();\n\n    return 1;\n}",
        "function f() {\n    return 1;\n}",
        "function f() {\n    a();\n    b();\n\n    // stop listening\n    return () => a();\n}",
    ],
    invalid: [
        {
            code: "function f() {\n    a();\n    b();\n    return 1;\n}",
            output: "function f() {\n    a();\n    b();\n\n    return 1;\n}",
            errors: [{ messageId: "blank" }],
        },
        {
            code: "function f() {\n    a();\n    b();\n    // stop listening\n    return () => a();\n}",
            output: "function f() {\n    a();\n    b();\n\n    // stop listening\n    return () => a();\n}",
            errors: [{ messageId: "blank" }],
        },
    ],
});

tester.run("require-block-comment", rules["require-block-comment"], {
    valid: [
        "function f() {\n    // read\n    a();\n    b();\n\n    // write\n    c();\n    d();\n\n    return 1;\n}",
        "function f() {\n    a();\n    return 1;\n}",
    ],
    invalid: [
        {
            code: "function f() {\n    // read\n    a();\n    b();\n\n    c();\n    d();\n}",
            errors: [{ messageId: "missing" }],
        },
    ],
});

tester.run("prevent-abbreviations", rules["prevent-abbreviations"], {
    valid: ["const directory = 1;", "function f(message) {}"],
    invalid: [
        { code: "const dir = 1;", errors: [{ messageId: "word" }] },
        { code: "function f(msg) {}", errors: [{ messageId: "word" }] },
    ],
});

tester.run("boolean-prefix", rules["boolean-prefix"], {
    valid: ["const isOpen = a === b;", "const count = a + b;", "let hasNotes = false;"],
    invalid: [
        { code: "const open = a === b;", errors: [{ messageId: "prefix" }] },
        { code: "let changed = false;", errors: [{ messageId: "prefix" }] },
    ],
});

tester.run("error-message-style", rules["error-message-style"], {
    valid: [
        'throw new Error("note not found");',
        'throw new Error("HTTP request failed");',
        "throw new Error(`machine '${name}' stopped:\\n${log}`);",
        "throw new Error(`${object.name} '${id}' not found`);",
        "throw new Error(`${object.name} records are bound`);",
        "throw new Error(`object '${object.name}' has no text field '${field}'`);",
        "throw new Error(`object '${owner.name}' has no text field '${field}'`);",
        "throw new Error(`cannot copy column '${entry.column}'`);",
        "throw new Error(`cannot copy column ${entry.column}`);",
        {
            code: "throw new CallError(\"NOT_FOUND\", { message: `note '${id}' not found` });",
            filename: SOURCE,
        },
        { code: "const failure = new CallError(code, options);", filename: SOURCE },
        {
            code: 'const failure = new CallError("FORBIDDEN", { ...options });',
            filename: SOURCE,
        },
        'import { UpdateError } from "./error.ts"; throw UpdateError.of("INSTALL", "staged release digest must match its manifest");',
        "const failure = new NoteError(message);",
        'const Note = new Map(); Note.of("DRAFT", "Draft.");',
        'throw CallError.http("NOT_FOUND", { message: "note not found" });',
        'throw new FamilyError(failure, "note not found");',
        'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_NOT_FOUND", `note \'${id}\' not found`);',
        'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_UNREACHABLE", "could not reach the notes server");',
        'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_INVALID", "note \'n1\' is invalid: its title must not be empty");',
        'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_DENIED", "note \'n1\' is forbidden: the caller cannot write it");',
        'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_BLOCKED", "cannot edit note \'n1\': it is locked");',
        'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_UNAUTHENTICATED", "authentication required: token expired");',
        "throw new Error(`note '${name}' is invalid: takes ${size} bytes of at most ${MAX_NOTE_BYTES}`);",
        "throw new Error(`note '${name}' is invalid: takes ${size + 1} bytes`);",
        "throw new Error(`region '${region.code}' is unavailable`);",
        'const notes = new Map([["Note", "Draft."]]);',
    ],
    invalid: [
        {
            code: "throw new Error(`note '${name}' is invalid: has '${count}' tags of at most '${MAX_TAGS}'`);",
            output: "throw new Error(`note '${name}' is invalid: has ${count} tags of at most '${MAX_TAGS}'`);",
            errors: [{ messageId: "unquote" }],
        },
        {
            code: 'throw new Error("Note not found.");',
            output: 'throw new Error("note not found");',
            errors: [{ messageId: "style" }],
        },
        {
            code: 'reject(new TypeError("Missing note."));',
            output: 'reject(new TypeError("missing note"));',
            errors: [{ messageId: "style" }],
        },
        {
            code: 'import { UpdateError } from "./error.ts"; throw UpdateError.of("INSTALL", `Unsafe archive path: \'${path}\'.`);',
            output: 'import { UpdateError } from "./error.ts"; throw UpdateError.of("INSTALL", `unsafe archive path: \'${path}\'`);',
            errors: [{ messageId: "style" }],
        },
        {
            code: "throw new Error(`installation '${name}' not found in ${space}.`);",
            output: "throw new Error(`installation '${name}' not found in '${space}'`);",
            errors: [{ messageId: "quote" }],
        },
        {
            code: 'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_NOT_FOUND", `no note \'${id}\'`);',
            errors: [{ messageId: "shape" }],
        },
        {
            code: 'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_INVALID", "the note is invalid");',
            errors: [{ messageId: "shape" }],
        },
        {
            code: 'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_BLOCKED", "note must be unlocked first");',
            errors: [{ messageId: "shape" }],
        },
        {
            code: 'import { NoteError } from "./error.ts"; throw NoteError.of("NOTE_INVALID", "note is invalid: an illegal title");',
            errors: [{ messageId: "word" }],
        },
        {
            code: 'throw new Error("failed to load the note");',
            errors: [{ messageId: "word" }],
        },
        {
            code: "throw new TypeError(`${owner}.${name} answered ${response.status}`);",
            output: "throw new TypeError(`'${owner}.${name}' answered ${response.status}`);",
            errors: [{ messageId: "quote" }],
        },
        {
            code: 'const Update = defineErrorFamily(owner, {}); throw Update.of("INSTALL", "Staged release digest must match its manifest.");',
            output: 'const Update = defineErrorFamily(owner, {}); throw Update.of("INSTALL", "staged release digest must match its manifest");',
            errors: [{ messageId: "style" }],
        },
        {
            code: 'throw CallError.http("NOT_FOUND", { message: "Note not found." });',
            output: 'throw CallError.http("NOT_FOUND", { message: "note not found" });',
            errors: [{ messageId: "style" }],
        },
        {
            code: 'throw CallError.http("NOT_FOUND");',
            errors: [{ messageId: "missing" }],
        },
        {
            code: 'throw new FamilyError(failure, "Note not found.");',
            output: 'throw new FamilyError(failure, "note not found");',
            errors: [{ messageId: "style" }],
        },
        {
            code: 'throw new CallError("NOT_FOUND");',
            filename: SOURCE,
            errors: [{ messageId: "missing" }],
        },
        {
            code: 'throw new CallError("FORBIDDEN", { data: { permission: "read" } });',
            filename: SOURCE,
            errors: [{ messageId: "missing" }],
        },
        {
            code: 'throw new CallError("FORBIDDEN", { message: "Permission denied." });',
            output: 'throw new CallError("FORBIDDEN", { message: "permission denied" });',
            filename: SOURCE,
            errors: [{ messageId: "style" }],
        },
        {
            code: 'throw CallError.http("BAD_REQUEST", { message: "failed to parse request" });',
            filename: SOURCE,
            errors: [{ messageId: "word", data: { word: "failed to" } }],
        },
        {
            code: 'throw Failure.http("NOT_FOUND", "No space found.");',
            output: 'throw Failure.http("NOT_FOUND", "no space found");',
            filename: SOURCE,
            errors: [{ messageId: "style" }],
        },
        {
            code: 'throw Failure.http("NOT_FOUND", "no space found");',
            filename: SOURCE,
            errors: [{ messageId: "leadingNo" }],
        },
        {
            code: 'import { NoteError } from "./error.ts";\nthrow NoteError.peer("UPSTREAM", 503, "failed to reach upstream");',
            filename: SOURCE,
            errors: [{ messageId: "word", data: { word: "failed to" } }],
        },
        {
            code: 'throw new TypeError("no endpoint takes it");',
            filename: SOURCE,
            errors: [{ messageId: "leadingNo" }],
        },
    ],
});

tester.run("deterministic-handler", rules["deterministic-handler"], {
    valid: [
        "defineHandler(task, { archive: (call) => call.update({ archivedAt: call.now }) });",
        "const taskServer = { methods: { export: { prepare: async () => fetch(url), handle: (call) => call.prepared } } };",
        "const startedAt = Date.now();",
        "defineHandler(task, { archive: (call) => call.update({ at: new Date(call.now) }) });",
        'workflowServer(digest, { run: async (step) => step.run("roll", schema.number(), async () => Math.random()) });',
    ],
    invalid: [
        {
            code: "defineHandler(task, { archive: (call) => call.update({ archivedAt: Date.now() }) });",
            errors: [{ messageId: "call", data: { name: "Date.now()", replacement: "call.now" } }],
        },
        {
            code: "function taskServer() { return { methods: { draw: { handle: async () => Math.random() } } }; }",
            errors: [
                {
                    messageId: "call",
                    data: { name: "Math.random()", replacement: "call.random()" },
                },
            ],
        },
        {
            code: "defineServer(tasks, { objects: { task: { methods: { check: { authorize: async () => { await fetch(url); } } } } } });",
            errors: [
                { messageId: "call", data: { name: "fetch()", replacement: "a prepare phase" } },
            ],
        },
        {
            code: "defineHandler(task, { create: (call, next) => next(call.with({ id: crypto.randomUUID(), at: new Date() })) });",
            errors: [
                {
                    messageId: "call",
                    data: {
                        name: "crypto.randomUUID()",
                        replacement: "call.deriveId(type.identity)",
                    },
                },
                { messageId: "call", data: { name: "new Date()", replacement: "call.now" } },
            ],
        },
        {
            code: "workflowServer(digest, { run: async (step) => { const at = Date.now(); await fetch(url); return new Date(); } });",
            errors: [
                {
                    messageId: "step",
                    data: { name: "Date.now()", replacement: "step.run(name, schema, work)" },
                },
                {
                    messageId: "step",
                    data: { name: "fetch()", replacement: "step.run(name, schema, work)" },
                },
                {
                    messageId: "step",
                    data: { name: "new Date()", replacement: "step.run(name, schema, work)" },
                },
            ],
        },
    ],
});

tester.run("no-ambient-effect", rules["no-ambient-effect"], {
    valid: [
        { code: "const counted = body.pipeThrough(counting);", filename: ENVIRONMENT_HOST },
        { code: 'import { validate } from "uuid";', filename: SOURCE },
        { code: "const loaders: Record<string, Bun.Loader> = {};", filename: SOURCE },
        { code: "const answer = await environment.network.fetch(request);", filename: SOURCE },
        {
            code: "function read(fetch: typeof globalThis.fetch, process: { env: object }) {\n    return [fetch(url), process.env];\n}",
            filename: SOURCE,
        },
        { code: "const now = environment.clock.now();", filename: SOURCE },
        {
            code: "interface Tab { readonly location: string; history(): void }\nconst areas = { sessionStorage: 1, localStorage: 2 };\nconst shown = settings.sessionStorage;",
            filename: SOURCE,
        },
        {
            code: 'const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(text);',
            filename: SOURCE,
        },
        { code: 'import { join } from "node:path";', filename: SOURCE },
        {
            code: 'import { createHash, createCipheriv, hkdfSync, type Hash } from "node:crypto";\nexport { createHash } from "node:crypto";',
            filename: SOURCE,
        },
        { code: "const at = new Date(environment.clock.now());", filename: SOURCE },
        { code: "const value = options.process.env;", filename: SOURCE },
        { code: 'const text = at.toLocaleString("en-US");', filename: SOURCE },
        { code: 'const gzip = environment.compression.compress("gzip");', filename: SOURCE },
        {
            code: 'const { process } = environment;\nconst child = process.spawn(["git"]);',
            filename: SOURCE,
        },
        {
            code: "await navigator.clipboard.writeText(text);\nnavigator.vibrate(200);\nconst online = navigator.onLine;",
            filename: SOURCE,
        },
        {
            code: 'import { history } from "@destack/setting";\nconst owner = history.package;',
            filename: SOURCE,
        },
        {
            code: 'import { history } from "./setting.ts";\nconst owner = history.package;\nconst { definition } = history;',
            filename: SOURCE,
        },
        {
            code: 'import { readFile } from "node:fs/promises";\nconst now = Date.now();',
            filename: ENVIRONMENT_HOST,
        },
    ],
    invalid: [
        {
            code: "const counted = body.pipeThrough(counting);\nawait body.pipeTo(writable);",
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: ".pipeThrough", replacement: "Pipe.through" },
                },
                { messageId: "effect", data: { name: ".pipeTo", replacement: "Pipe.to" } },
            ],
        },
        {
            code: "const active = context.active();\nconst span = trace.getActiveSpan();",
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: {
                        name: "context.active",
                        replacement: "environment.telemetry.context.active",
                    },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "trace.getActiveSpan",
                        replacement: "trace.getSpan(environment.telemetry.context.active())",
                    },
                },
            ],
        },
        {
            code: "const answer = await fetch(url);\nconst socket = new WebSocket(url);",
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "fetch", replacement: "environment.network.fetch" },
                },
                {
                    messageId: "effect",
                    data: { name: "new WebSocket", replacement: "environment.network.websocket" },
                },
            ],
        },
        {
            code: 'import { createHash, randomUUID } from "node:crypto";\nimport * as crypto from "crypto";',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: {
                        name: "node:crypto's randomUUID",
                        replacement: "environment.random or environment.crypto",
                    },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "all of crypto",
                        replacement: "environment.random or environment.crypto",
                    },
                },
            ],
        },
        {
            code: 'export { randomUUID } from "node:crypto";\nconst fs = await import("node:fs/promises");',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: {
                        name: "node:crypto's randomUUID",
                        replacement: "environment.random or environment.crypto",
                    },
                },
                {
                    messageId: "effect",
                    data: { name: "node:fs/promises", replacement: "environment.files" },
                },
            ],
        },
        {
            code: 'import { v4, v7, validate } from "uuid";',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "uuid's v4", replacement: "Uuid.v4(environment.random)" },
                },
                {
                    messageId: "effect",
                    data: { name: "uuid's v7", replacement: "Uuid.v7(environment)" },
                },
            ],
        },
        {
            code: 'const gzip = new CompressionStream("gzip");\nconst text = at.toLocaleString();\nconst tracer = trace.getTracer("notes");\nconst format = new Intl.DateTimeFormat();',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: {
                        name: "new CompressionStream",
                        replacement: "environment.compression.compress",
                    },
                },
                {
                    messageId: "effect",
                    data: { name: "toLocaleString()", replacement: "environment.locale" },
                },
                {
                    messageId: "effect",
                    data: { name: "trace.getTracer", replacement: "environment.telemetry.tracers" },
                },
                {
                    messageId: "effect",
                    data: { name: "Intl without a locale", replacement: "environment.locale" },
                },
            ],
        },
        {
            code: 'import { readFile } from "node:fs/promises";',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "node:fs/promises", replacement: "environment.files" },
                },
            ],
        },
        {
            code: "const home = process.env.HOME;\nconst at = new Date();",
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "process.env", replacement: "environment.process.variables" },
                },
                {
                    messageId: "effect",
                    data: { name: "new Date()", replacement: "new Date(environment.clock.now())" },
                },
            ],
        },
        {
            code: 'const git = Bun.which("git");\nconst version = process.version;\nconst host = globalThis["process"];\nconst isNode = "process" in globalThis;',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "Bun.which", replacement: "the environment" },
                },
                {
                    messageId: "effect",
                    data: { name: "process.version", replacement: "environment.process" },
                },
                {
                    messageId: "effect",
                    data: { name: "globalThis.process", replacement: "environment.process" },
                },
                {
                    messageId: "effect",
                    data: { name: "globalThis.process", replacement: "environment.process" },
                },
            ],
        },
        {
            code: 'import { connect } from "node:net";\nconst { subtle } = crypto;\nconst { env } = process;\nglobalThis.console = logger;',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "node:net", replacement: "environment.network.connect" },
                },
                {
                    messageId: "effect",
                    data: { name: "crypto.subtle", replacement: "environment.crypto" },
                },
                {
                    messageId: "effect",
                    data: { name: "process.env", replacement: "environment.process.variables" },
                },
                {
                    messageId: "effect",
                    data: { name: "globalThis.console", replacement: "environment.process.stderr" },
                },
            ],
        },
        {
            code: "const shown = new Window(workspace, { session: sessionStorage });",
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "sessionStorage", replacement: "environment.storage.session" },
                },
            ],
        },
        {
            code: 'const theme = localStorage.getItem("theme");\nconst path = window.location.pathname;\nconst lock = await navigator.locks.request("sync", work);\nconst events = new EventSource(url);',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: {
                        name: "localStorage.getItem",
                        replacement: "environment.storage.local",
                    },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "window.location",
                        replacement: "environment.navigation.currentEntry",
                    },
                },
                {
                    messageId: "effect",
                    data: { name: "navigator.locks", replacement: "environment.locks" },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "new EventSource",
                        replacement: "a streamed environment.network.fetch",
                    },
                },
            ],
        },
        {
            code: 'import { trace } from "@opentelemetry/api";\nconst tracer = trace.getTracer("notes");\nnavigator.sendBeacon(url, body);',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "trace.getTracer", replacement: "environment.telemetry.tracers" },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "navigator.sendBeacon",
                        replacement: "environment.network.fetch",
                    },
                },
            ],
        },
        {
            code: 'setTimeout(retry, 10);\nconst bytes = await crypto.subtle.digest("SHA-256", data);\nrequestAnimationFrame(draw);\nrequestIdleCallback(save);\nconst dark = window.matchMedia("(prefers-color-scheme: dark)");\nclearTimeout(retrying);\ncancelAnimationFrame(drawing);\nclearInterval(polling);\ncancelIdleCallback(saving);',
            filename: SOURCE,
            errors: [
                {
                    messageId: "effect",
                    data: { name: "setTimeout", replacement: "environment.clock.setTimeout" },
                },
                {
                    messageId: "effect",
                    data: { name: "crypto.subtle", replacement: "environment.crypto" },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "requestAnimationFrame",
                        replacement: "environment.display.frame",
                    },
                },
                {
                    messageId: "effect",
                    data: { name: "requestIdleCallback", replacement: "environment.display.idle" },
                },
                {
                    messageId: "effect",
                    data: { name: "window.matchMedia", replacement: "environment.display.media" },
                },
                {
                    messageId: "effect",
                    data: { name: "clearTimeout", replacement: "environment.clock.clearTimeout" },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "cancelAnimationFrame",
                        replacement: "environment.display.frame with a signal",
                    },
                },
                {
                    messageId: "effect",
                    data: { name: "clearInterval", replacement: "environment.clock.clearInterval" },
                },
                {
                    messageId: "effect",
                    data: {
                        name: "cancelIdleCallback",
                        replacement: "environment.display.idle with a signal",
                    },
                },
            ],
        },
    ],
});

tester.run("no-system-environment", rules["no-system-environment"], {
    valid: [
        {
            code: 'import { BunEnvironment } from "@destack/environment/bun";\nconst environment = BunEnvironment.system;',
            filename: ENTRYPOINT,
            settings: SETTINGS,
        },
        {
            code: 'import { Crypto } from "./crypto.ts";\nconst crypto = Crypto.system;',
            filename: ENVIRONMENT_HOST,
            settings: SETTINGS,
        },
        {
            code: 'import { BunEnvironment } from "@destack/environment/bun";\nexport default defineConfiguration({}, BunEnvironment.system);',
            filename: "/workspace/@destack/check/vitest.config.ts",
            settings: SETTINGS,
        },
        { code: "const crypto = environment.crypto;", filename: SOURCE, settings: SETTINGS },
        {
            code: 'import { Theme } from "./theme.ts";\nconst theme = Theme.system;',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'import type { Clock } from "@destack/environment";\nfunction read(Clock: { system: number }) {\n    return Clock.system;\n}',
            filename: SOURCE,
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: 'import { Crypto, Environment } from "@destack/environment";\nimport { BrowserEnvironment } from "@destack/environment/browser";\nconst crypto = Crypto.system;\nconst environment = Environment.system;\nconst browser = BrowserEnvironment.system;',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                { messageId: "system", data: { name: "Crypto.system" } },
                { messageId: "system", data: { name: "Environment.system" } },
                { messageId: "system", data: { name: "BrowserEnvironment.system" } },
            ],
        },
        {
            code: 'import * as environment from "@destack/environment";\nimport { Random } from "@destack/environment";\nconst clock = environment.Clock.system;\nconst { system } = Random;\nconst random = Random["system"];',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                { messageId: "system", data: { name: "environment.Clock.system" } },
                { messageId: "system", data: { name: "Random.system" } },
                { messageId: "system", data: { name: "Random.system" } },
            ],
        },
    ],
});

tester.run("exact-optional", rules["exact-optional"], {
    valid: [
        "const title = schema.string().exactOptional();",
        "const title = field.string().max(80).optional();",
        "const title = parser.optional(value);",
    ],
    invalid: [
        { code: "const title = schema.string().optional();", errors: [{ messageId: "optional" }] },
        { code: "const release = Version.optional();", errors: [{ messageId: "optional" }] },
    ],
});

tester.run("method-signature-style", rules["method-signature-style"], {
    valid: [
        {
            code: "interface Handler { readonly handle: (call: Call) => Promise<void>; }",
            filename: SOURCE,
        },
        { code: "type Reader = { readonly read: (key: string) => string };", filename: SOURCE },
        { code: "interface Named { get name(): string; }", filename: SOURCE },
        { code: "interface Codec<Value> { encode(value: Value): string; }", filename: SOURCE },
        {
            code: "type Codec<Value> = { encode(value: readonly Value[]): string };",
            filename: SOURCE,
        },
    ],
    invalid: [
        {
            code: "interface Handler { handle(call: Call): Promise<void>; }",
            filename: SOURCE,
            errors: [{ messageId: "method", data: { name: "handle" } }],
        },
        {
            code: "type Reader = { read(key: string): string };",
            filename: SOURCE,
            errors: [{ messageId: "method", data: { name: "read" } }],
        },
    ],
});

tester.run("no-import-alias", rules["no-import-alias"], {
    valid: [
        'import { note } from "./note.ts";',
        'import * as notes from "./note.ts";',
        'import { Symbol as TypeScriptSymbol } from "typescript";',
    ],
    invalid: [
        { code: 'import { note as entry } from "./note.ts";', errors: [{ messageId: "alias" }] },
    ],
});

tester.run("no-overload-cast", rules["no-overload-cast"], {
    valid: [
        { code: "function read(id: string): Note { return notes.get(id); }", filename: SOURCE },
        {
            code: "class Store {\n    read(id: string): Note { return this.notes.get(id); }\n}",
            filename: SOURCE,
        },
        {
            code: "function match<Value>(value: Typed<Value>, list: Value[]): SQL;\nfunction match(value: SQLWrapper, list: unknown[]): SQL;\nfunction match(value: SQLWrapper, list: unknown[]): SQL { return membership(value, list); }",
            filename: SOURCE,
        },
    ],
    invalid: [
        {
            code: "function read(id: string): Note;\nfunction read(ids: string[]): Note[];\n/**\n * Read one note or several.\n *\n * @construct an identifier reads its note and a list reads each note in order\n */\nfunction read(input: string | string[]): unknown { return lookup(input); }",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "function methods<Object>(object: Object): Methods<Object>;\n/**\n * Build each method's caller.\n *\n * @construct each key is a method of the object, whose caller the mapped type above describes\n */\nfunction methods(object: unknown): unknown { return build(object); }",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "function read<Value>(): Value;\nfunction read(): unknown { return value; }",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "function read<Value>(): Value;\n/** Read the value. @construct */\nfunction read(): unknown { return value; }",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "export function read(id: string): Note;\nexport function read(id: string): unknown { return notes.get(id); }",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "class Store {\n    read(): Note;\n    read(): unknown { return this.note; }\n}",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "function read(id: string): Note;\nfunction read(ids: string[]): Note[];\nfunction read(input: string | string[]): unknown { return lookup(input); }",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "namespace Notes {\n    export function read<Value>(): Value;\n    export function read(): unknown { return value; }\n}",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
        {
            code: "function outer() {\n    function read<Value>(): Value;\n    function read(): unknown { return value; }\n    return read;\n}",
            filename: SOURCE,
            errors: [{ messageId: "cast" }],
        },
    ],
});

tester.run("no-partial-assertions", rules["no-partial-assertions"], {
    valid: [
        { code: "expect(title).toBe('note');", filename: "/package/tests/note.test.ts" },
        {
            code: "expect(id).toEqual(expect.stringMatching(/^note-[0-9a-f]+$/));",
            filename: "/package/tests/note.test.ts",
        },
    ],
    invalid: [
        {
            code: "expect(title).toContain('no');",
            filename: "/package/tests/note.test.ts",
            errors: [{ messageId: "partial" }],
        },
    ],
});

tester.run("no-test-timeout", rules["no-test-timeout"], {
    valid: [
        { code: "test('save a note', async () => {});", filename: "/package/tests/note.test.ts" },
        {
            code: "await expect.poll(() => saved).toBe(true);",
            filename: "/package/tests/note.test.ts",
        },
        { code: "open({ timeout: 5000 });", filename: "/package/src/note.ts" },
        {
            code: "expect(options).toEqual({ testTimeout: 5000 });",
            filename: "/package/tests/note.test.ts",
        },
    ],
    invalid: [
        {
            code: "test('save a note', async () => {}, 5000);",
            filename: "/package/tests/note.test.ts",
            errors: [{ messageId: "timeout" }],
        },
        {
            code: "test('save a note', { timeout: 5000 }, async () => {});",
            filename: "/package/tests/note.test.ts",
            errors: [{ messageId: "timeout" }],
        },
        {
            code: "beforeAll(async () => {}, 5000);",
            filename: "/package/tests/note.test.ts",
            errors: [{ messageId: "timeout" }],
        },
        {
            code: "await expect.poll(() => saved, { timeout: 2000 }).toBe(true);",
            filename: "/package/tests/note.test.ts",
            errors: [{ messageId: "timeout" }],
        },
        {
            code: "export default { test: { testTimeout: 5000 } };",
            filename: "/package/vitest.config.ts",
            errors: [{ messageId: "key" }],
        },
    ],
});

tester.run("no-missing-translations", rules["no-missing-translations"], {
    valid: [
        { code: "const text = tag`Saved`;", filename: SOURCE, settings: SETTINGS },
        { code: "const text = verbatim`Saved`;", filename: SOURCE, settings: SETTINGS },
        { code: "const text = t`Saved`;", filename: TEST, settings: SETTINGS },
        { code: "const text = t`Saved`;", filename: TEST_KIT, settings: SETTINGS },
    ],
    invalid: [
        {
            code: "const text = t`Saved the note`;",
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ message: "\u0000\u0000Saved the note" }],
        },
        {
            code: "const text = t`Saved the note`;",
            filename: SOURCE.replace("note.ts", "note.example.ts"),
            settings: SETTINGS,
            errors: [{ message: "\u0000\u0000Saved the note" }],
        },
        {
            code: "const text = t`Saved`;",
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ message: "\u0000\u0000Saved" }],
        },
        {
            code: 'const text = t`${name} in ${argument("list")}`;',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ message: "\u0000\u0000{$p0} in {$list}" }],
        },
        {
            code: 'const text = t`${plural(count, { one: "# row", other: "# rows" })} selected`;',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "\u0000\u0000.input {$p0 :number}\n.match $p0\none {{{$p0} row selected}}\n* {{{$p0} rows selected}}",
                },
            ],
        },
        {
            code: 'const text = t`${select(argument("kind"), { note: "a note", other: "it" })}`;',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "\u0000\u0000.input {$kind :string}\n.match $kind\nnote {{a note}}\n* {{it}}",
                },
            ],
        },
        {
            code: 'const text = t.context("action", { note: "Saves the open note" })`Save`;',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ message: "action\u0000Saves the open note\u0000Save" }],
        },
        {
            code: 'const text = () => menu`Save`;\nconst menu = t.context("action");',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ message: "action\u0000\u0000Save" }],
        },
    ],
});

tester.run("message-style", rules["message-style"], {
    valid: [
        {
            code: "const text = t`Your data stays in the space.`;",
            filename: SOURCE,
            settings: SETTINGS,
        },
        { code: "const text = t`These files do not fit`;", filename: SOURCE, settings: SETTINGS },
        { code: "const text = t`It already exists.`;", filename: TEST, settings: SETTINGS },
    ],
    invalid: [
        {
            code: "const text = t`Its data stays if you uninstall it.`;",
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message: "write what 'Its' refers to in 'Its data stays if you uninstall it.'",
                },
            ],
        },
        {
            code: 'const text = t.context("label")`${app} failed. It tries again.`;',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ message: "write what 'It' refers to in '… failed. It tries again.'" }],
        },
    ],
});

tester.run("message-context", rules["message-context"], {
    valid: [
        { code: "const text = t`Saved the note`;", filename: SOURCE, settings: SETTINGS },
        { code: "const text = t`Saved ${name}`;", filename: SOURCE, settings: SETTINGS },
        {
            code: 'const text = t.context("action")`Save`;',
            filename: SOURCE,
            settings: SETTINGS,
        },
        { code: "const text = t`Saved`;", filename: TEST, settings: SETTINGS },
    ],
    invalid: [
        {
            code: "const text = t`Saved`;",
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        'say what \'Saved\' is where it shows: t.context("action" | "label" | "option" | "title")',
                },
            ],
        },
    ],
});

tester.run("valid-package-handle", rules["valid-package-handle"], {
    valid: [
        { code: "export default definePackage({});", filename: PACKAGE_HANDLE, settings: SETTINGS },
        { code: "const notes = definePackage({});", filename: TEST, settings: SETTINGS },
        { code: "export const notes = definePackage({});", filename: TEST_KIT, settings: SETTINGS },
        {
            code: "export default definePackage({ description: t`Check packages.` });",
            filename: PACKAGE_HANDLE,
            settings: DESCRIBED,
        },
    ],
    invalid: [
        {
            code: "export const notes = definePackage({});",
            filename: PACKAGE_HANDLE,
            settings: SETTINGS,
            errors: [{ messageId: "missing" }, { messageId: "location" }],
        },
        {
            code: "export default definePackage({});",
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "location" }],
        },
        {
            code: "export default definePackage({ description: t`Lint packages.` });",
            filename: PACKAGE_HANDLE,
            settings: DESCRIBED,
            errors: [{ messageId: "description", data: { handle: "Lint packages." } }],
        },
        {
            code: "export default definePackage({ description: t`Check ${count} packages.` });",
            filename: PACKAGE_HANDLE,
            settings: DESCRIBED,
            errors: [{ messageId: "description", data: { handle: "" } }],
        },
    ],
});

tester.run("no-manifest-import", rules["no-manifest-import"], {
    valid: [
        { code: 'import note from "./note.ts";', filename: SOURCE, settings: SETTINGS },
        {
            code: 'import manifest from "../../package.json" with { type: "json" };',
            filename: "/tmp/site/src/main.ts",
            settings: SETTINGS,
        },
        {
            code: 'import definition from "@destack/object/destack.json" with { type: "json" };',
            filename: SOURCE.replace("/src/", "/src/test/"),
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: 'import definition from "../../destack.json" with { type: "json" };',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "manifest" }],
        },
    ],
});

tester.run("no-universe-publish", rules["no-universe-publish"], {
    valid: [
        {
            code: 'published({ to: "universe" });',
            filename: SOURCE,
            settings: {
                destack: {
                    ...SETTINGS.destack,
                    roles: { ...SETTINGS.destack.roles, "@destack/check": "builtin" },
                },
            },
        },
        { code: "published({ to: space });", filename: SOURCE, settings: SETTINGS },
    ],
    invalid: [
        {
            code: 'published({ to: "universe", where: { visibility: "public" } });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "'@destack/check' is invalid: only builtin packages publish to the universe",
                },
            ],
        },
    ],
});

tester.run("menu-media", rules["menu-media"], {
    valid: [
        {
            code: '<DropdownMenuItem><DropdownMenuMedia><Icon icon="lock" /></DropdownMenuMedia>Lock</DropdownMenuItem>;',
            filename: PART,
            settings: SETTINGS,
        },
        {
            code: '<ContextMenuItem>Lock<Button><Icon icon="plus" /></Button></ContextMenuItem>;',
            filename: PART,
            settings: SETTINGS,
        },
        {
            code: '<PanelMenuItem><Icon icon="lock" />Lock</PanelMenuItem>;',
            filename: PART,
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: '<DropdownMenuRadioItem value="lock"><Icon icon="lock" />Lock</DropdownMenuRadioItem>;',
            filename: PART,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "icon of 'DropdownMenuRadioItem' is invalid: put it into 'DropdownMenuMedia', which aligns the rows of a menu",
                },
            ],
        },
        {
            code: "<ContextMenuSubTrigger><Show when={icon}>{(shown) => <Icon icon={shown()} />}</Show>Lock</ContextMenuSubTrigger>;",
            filename: PART,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "icon of 'ContextMenuSubTrigger' is invalid: put it into 'ContextMenuMedia', which aligns the rows of a menu",
                },
            ],
        },
    ],
});

tester.run("method-icon", rules["method-icon"], {
    valid: [
        {
            code: 'defineObject({ methods: ({ method }) => ({ send: method.mutation({ title: t`Send`, icon: "send" }), handle: method.query({ title: t`Suggest handle`, isHidden: true }), check: method.query({ title: t`Check`, target: "scope" }), lease: method.mutation({ title: t`Lease`, visibility: "package" }), poll: method.query({ permission: "read" }) }) });',
            filename: SOURCE,
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: "defineObject({ methods: ({ method }) => ({ send: method.mutation({ title: t`Send` }) }) });",
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "method 'send' is invalid: menus offer a titled method, so give it an 'icon', or 'isHidden: true' where only its own control offers it",
                },
            ],
        },
    ],
});

tester.run("permission-name", rules["permission-name"], {
    valid: [
        {
            code: 'defineObject({ access: { permissions: { read: relation("owner"), write: relation("owner"), publish: relation("owner") } } });',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'defineObject({ container: "scope", access: { permissions: { manage: relation("owner"), reveal: permission("manage") } } });',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'defineObject({ access: { permissions: ["read", "create", "write", "publish"] } });',
            filename: SOURCE,
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: 'defineObject({ access: { permissions: { read: relation("owner"), own: relation("owner") } } });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "permission 'own' is invalid: name what its holders do, since relations name who they are",
                },
            ],
        },
        {
            code: 'new Policy(owner, { name: "note", permissions: ["read", "update"] });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message: "permission 'update' is invalid: 'write' covers it",
                },
            ],
        },
        {
            code: 'defineObject({ access: { permissions: { write: relation("owner"), rotate: permission("write") } } });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "permission 'rotate' is invalid: it only repeats 'write', so methods ask for 'write'",
                },
            ],
        },
        {
            code: 'const SHARED = { read: none(), update: none() }; const BASE = { edit: none() }; new Policy(owner, { name: "note", permissions: SHARED }); new Policy(owner, { name: "card", permissions: { ...BASE, own: none() } });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                { message: "permission 'update' is invalid: 'write' covers it" },
                { message: "permission 'edit' is invalid: 'write' covers it" },
                {
                    message:
                        "permission 'own' is invalid: name what its holders do, since relations name who they are",
                },
            ],
        },
    ],
});

tester.run("package-layout", rules["package-layout"], {
    valid: [
        {
            code: 'import notes from "@example/notes/client";',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'import { Machine } from "@destack/machine";',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'import type { NotesHost } from "@example/notes/server";',
            filename: SOURCE,
            settings: SETTINGS,
        },
        { code: 'import server from "@example/notes/server";', filename: TEST, settings: SETTINGS },
        {
            code: 'import { viewTests } from "@destack/view/test";',
            filename: TEST_CONFIGURATION,
            settings: SETTINGS,
        },
        { code: 'import { z } from "zod";', filename: SOURCE, settings: SETTINGS },
    ],
    invalid: [
        {
            code: 'import server from "@example/notes/server";',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "'@destack/check' is invalid: imports '@example/notes/server', private to its package",
                },
            ],
        },
        {
            code: 'export { TestNotes } from "@destack/machine/test";',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [
                {
                    message:
                        "'@destack/check' is invalid: imports '@destack/machine/test' outside its tests",
                },
            ],
        },
    ],
});

tester.run("no-index-logic", rules["no-index-logic"], {
    valid: [
        {
            code: 'export * from "./note.ts";\nexport { title } from "./title.ts";',
            filename: PACKAGE_INDEX,
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: "export const title = 1;",
            filename: PACKAGE_INDEX,
            settings: SETTINGS,
            errors: [{ messageId: "logic" }],
        },
    ],
});

/** A comment with its text and starting line. */
function at(line: number, value: string) {
    return { value, loc: { start: { line } } };
}

test("find rule-configuring comments", () => {
    // read directives in either tool's form, allowing a named next-line suppression with its reason
    expect([
        directiveLine([at(1, " a note about eslint"), at(2, " eslint-disable-next-line")]),
        directiveLine([at(3, " oxlint-disable no-console")]),
        directiveLine([at(4, "eslint curly: off")]),
        directiveLine([at(5, " plain comment")]),
        directiveLine([at(6, " oxlint-disable-next-line typescript/no-explicit-any -- trusted")]),
        directiveLine([at(7, " oxlint-disable-next-line typescript/no-explicit-any")]),
        directiveLine([at(8, " eslint-disable-next-line curly -- reason")]),
    ]).toEqual([2, 3, 4, undefined, undefined, 7, 8]);
});

/** A component source path, which parses JSX. */
const COMPONENT = new URL("../../src/note/note.tsx", import.meta.url).pathname;

tester.run("style-attribute", rules["style-attribute"], {
    valid: [
        {
            code: 'const styles = style.create({ wide: { width: "100%" } });\nconst element = <Button xstyle={styles.wide} style="color: red" />;',
            filename: COMPONENT,
        },
        { code: "const element = <div style={properties.style} />;", filename: COMPONENT },
    ],
    invalid: [
        {
            code: 'const styles = style.create({ wide: { width: "100%" } });\nconst element = <Button style={styles.wide} />;',
            filename: COMPONENT,
            errors: [{ messageId: "style" }],
        },
        {
            code: "const element = <Button style={[styles.wide, properties.xstyle]} />;",
            filename: COMPONENT,
            errors: [{ messageId: "style" }],
        },
    ],
});

tester.run("format-declaration", rules["format-declaration"], {
    valid: [
        'export const MANIFEST_FORMAT = new Format("@destack/package", "manifest", { current: 1, oldest: 1 });',
        'export const LAYER_INDEX_FORMAT = new Format("@destack/package", "layer-index", { current: 1, oldest: 1 });',
    ],
    invalid: [
        {
            code: 'export const CONNECTION_FORMAT = new Format("@destack/object", "store", { current: 1, oldest: 1 });',
            errors: [{ messageId: "declaration" }],
        },
        {
            code: 'const STORE_FORMAT = new Format("@destack/object", "store", { current: 1, oldest: 1 });',
            errors: [{ messageId: "declaration" }],
        },
        {
            code: 'export const formats = [new Format("@destack/object", "store", { current: 1, oldest: 1 })];',
            errors: [{ messageId: "declaration" }],
        },
    ],
});

tester.run("no-class-name", rules["no-class-name"], {
    valid: [{ code: 'const element = <div class="note" />;', filename: COMPONENT }],
    invalid: [
        {
            code: 'const element = <div className="note" />;',
            filename: COMPONENT,
            errors: [{ messageId: "className" }],
        },
    ],
});

tester.run("style-focus", rules["style-focus"], {
    valid: [
        'const styles = style.create({ field: { outlineStyle: { default: "none", ":focus-within": "solid" } } });',
        'const styles = style.create({ item: { outlineStyle: "none" } });',
    ],
    invalid: [
        {
            code: 'const styles = style.create({ link: { outlineStyle: { default: "none", ":focus-visible": "solid" } } });',
            errors: [{ messageId: "focus" }],
        },
    ],
});

tester.run("no-content-properties", rules["no-content-properties"], {
    valid: [
        ...[
            "export interface CardProperties { readonly children?: JSX.Element; readonly size: string }",
            "export interface ListProperties { readonly fallback?: JSX.Element }",
            "export interface GridProperties { readonly cell: (item: Item) => JSX.Element }",
            "interface RowProperties { readonly end?: JSX.Element }",
            "function Step(properties: { readonly icon: JSX.Element }) {}",
            "export interface CardControl { readonly reset: JSX.Element }",
        ].map((code) => ({ code, filename: PART })),
        {
            code: "export interface CardProperties { readonly title?: JSX.Element }",
            filename: "/workspace/@acme/notes/src/card.tsx",
        },
    ],
    invalid: [
        "export interface CardProperties { readonly title?: JSX.Element }",
        "export type CardAttributes = { readonly end?: JSX.Element | undefined };",
        "export function Card(properties: { readonly title: JSX.Element }) {}",
    ].map((code) => ({ code, filename: PART, errors: [{ messageId: "content" }] })),
});

tester.run("require-render-element", rules["require-render-element"], {
    valid: [
        ...[
            '<div data-slot="card" {...style.attrs(styles.card)} />',
            '<div data-slot="card" {...style.attributes([styles.card, properties.xstyle])} />',
            "<div {...rest} {...style.attributes([styles.card, properties.xstyle])} />",
            '<svg data-slot="icon" {...rest} {...style.attributes([styles.icon, properties.xstyle])} />',
            'renderElement("div", "card", properties, styles.card)',
        ].map((code) => ({ code, filename: PART })),
        {
            code: '<div data-slot="card" {...rest} {...style.attributes([properties.xstyle])} />',
            filename: "/workspace/@acme/notes/src/card.tsx",
        },
    ],
    invalid: [
        '<div data-slot="card" {...rest} {...style.attributes([styles.card, properties.xstyle])} />',
        '<li data-slot="item" {...mergeProperties(press, rest)} {...style.attributes([item.xstyle], item.style)} />',
    ].map((code) => ({ code, filename: PART, errors: [{ messageId: "part" }] })),
});

/** The lint settings listing the theme, which owns motion, and the kit, which takes it. */
const MOTION_SETTINGS = {
    destack: {
        ...SETTINGS.destack,
        packages: [
            { directory: "@destack/theme", name: "@destack/theme" },
            { directory: "@destack/ui", name: "@destack/ui" },
        ],
    },
};

/** A module of the theme. */
const THEME = "/workspace/@destack/theme/src/motion/motion.ts";

tester.run("style-motion", rules["style-motion"], {
    valid: [
        {
            code: 'const styles = style.create({ link: { transitionProperty: "opacity", transitionDuration: motion.durationShort, transitionTimingFunction: motion.easingStandard } });',
            filename: PART,
            settings: MOTION_SETTINGS,
        },
        {
            code: 'const styles = style.create({ link: { transitionDuration: "0s" } });',
            filename: PART,
            settings: MOTION_SETTINGS,
        },
        {
            code: 'const styles = style.create({ link: { transitionProperty: "none" } });',
            filename: PART,
            settings: MOTION_SETTINGS,
        },
        {
            code: 'const styles = style.create({ spin: { animationName: turn, animationDuration: `calc(2 * ${motion.durationLong})`, animationTimingFunction: "linear" } });',
            filename: PART,
            settings: MOTION_SETTINGS,
        },
        {
            code: "const styles = style.create({ pill: { transitionProperty: transitionProperty.indicator, transitionDuration: motion.durationShort, transitionTimingFunction: motion.easingStandard } });",
            filename: PART,
            settings: MOTION_SETTINGS,
        },
        {
            code: 'const styles = style.create({ link: { transitionProperty: "width", transitionDuration: "1s", transitionTimingFunction: "ease" } });',
            filename: THEME,
            settings: MOTION_SETTINGS,
        },
    ],
    invalid: [
        {
            code: 'const styles = style.create({ link: { transitionProperty: "opacity", transitionDuration: motion.durationShort } });',
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [{ messageId: "curve" }],
        },
        {
            code: 'const styles = style.create({ link: { "::after": { animationName: spin, animationDuration: motion.durationLong } } });',
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [{ messageId: "curve" }],
        },
        {
            code: 'const styles = style.create({ link: (x) => ({ transitionProperty: "opacity", transitionDuration: x }) });',
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [{ messageId: "curve" }],
        },
        {
            code: 'const styles = style.create({ link: { transitionProperty: "opacity", transitionDuration: "1.6s", transitionTimingFunction: "ease-out" } });',
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [
                { messageId: "timing", data: { name: "transitionDuration" } },
                { messageId: "timing", data: { name: "transitionTimingFunction" } },
            ],
        },
        {
            code: 'const styles = style.create({ link: { transitionDuration: { default: motion.durationShort, [media.motionReduce]: "150ms" } } });',
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [{ messageId: "timing", data: { name: "transitionDuration" } }],
        },
        {
            code: "const styles = style.create({ link: { transitionDuration: `max(${motion.durationShort}, 150ms)` } });",
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [{ messageId: "timing", data: { name: "transitionDuration" } }],
        },
        {
            code: 'const styles = style.create({ field: { transitionProperty: "border-color, flex-basis", transitionDuration: motion.durationShort, transitionTimingFunction: motion.easingStandard } });',
            filename: PART,
            settings: MOTION_SETTINGS,
            errors: [{ messageId: "layout", data: { property: "flex-basis" } }],
        },
    ],
});

tester.run("style-hover", rules["style-hover"], {
    valid: [
        'const styles = style.create({ link: { color: { default: "inherit", ":hover": { default: null, [media.hover]: "red" } } } });',
    ],
    invalid: [
        {
            code: 'const styles = style.create({ link: { color: { default: "inherit", ":hover": color.primary } } });',
            errors: [{ messageId: "hover" }],
        },
    ],
});

tester.run("style-tokens", rules["style-tokens"], {
    valid: [
        "const styles = style.create({ note: { color: color.primary, width: `calc(2 * ${space[4]})` } });",
    ],
    invalid: [
        {
            code: 'const styles = style.create({ note: { width: "var(--note-width)" } });',
            errors: [{ messageId: "variable" }],
        },
        {
            code: 'const styles = style.create({ note: { color: "#ff0000", backgroundColor: "oklch(0.7 0.1 30)" } });',
            errors: [{ messageId: "color" }, { messageId: "color" }],
        },
    ],
});

tester.run("style-shorthand", rules["style-shorthand"], {
    valid: [
        'const styles = style.create({ note: { margin: "auto", padding: "calc(1px + 2px)", translate: "0 4px" } });',
    ],
    invalid: [
        {
            code: 'const styles = style.create({ note: { margin: "0 auto" } });',
            errors: [{ messageId: "shorthand" }],
        },
    ],
});

tester.run("style-xstyle-last", rules["style-xstyle-last"], {
    valid: [
        "const attributes = style.attributes([styles.note, properties.xstyle], properties.style);",
    ],
    invalid: [
        {
            code: "const attributes = style.attributes([properties.xstyle, styles.note]);",
            errors: [{ messageId: "last" }],
        },
    ],
});

tester.run("telemetry-name", rules["telemetry-name"], {
    valid: [
        {
            code: 'scope.log.info("destack.sync.rebased", { "destack.sync.tables": 2 });',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'scope.span("destack.sync.rebase", { "db.operation.name": "SELECT" }, () => 1);',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'scope.span("dns.lookup", { "dns.question.name": host }, () => 1);',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'scope.metric.counter("destack.cache.requests", { unit: "{request}", attributes: { "destack.cache.result": ["hit", "miss"] } });',
            filename: SOURCE,
            settings: SETTINGS,
        },
        {
            code: 'scope.span("quiet", { blocks: 1 }, () => 1);',
            filename: TEST,
            settings: SETTINGS,
        },
    ],
    invalid: [
        {
            code: 'scope.log.info("rebased", {});',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "logPrefix" }],
        },
        {
            code: 'scope.log.warn("destack.sync.rebased", { count: 2 });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "attribute" }],
        },
        {
            code: 'scope.span("target", {}, () => 1);',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "signal" }],
        },
        {
            code: 'scope.metric.counter("saves", { attributes: {} });',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "signal" }],
        },
        {
            code: 'meter.createCounter("destack.cache.requests");',
            filename: SOURCE,
            settings: SETTINGS,
            errors: [{ messageId: "rawInstrument" }],
        },
    ],
});
