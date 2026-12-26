import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import {
    ACTION_KIND,
    HANDLER_KIND,
    OBJECT_KIND,
    ObjectDescription,
    ObjectTypePool,
    PACKAGE_KIND,
} from "@destack/object";
import { NOTIFICATION_KIND } from "@destack/notification/declare";
import { graph, type Kind, PackageVersion } from "@destack/package";
import { ConnectionKind } from "@destack/connection/declare";
import { GitStorageKind } from "@destack/git";
import { MailKind } from "@destack/email/declare";
import { SECRET_KIND } from "@destack/installation/declare";
import { VaultKind } from "@destack/vault/declare";
import { WEBHOOK_KIND } from "@destack/workflow";
import { schema } from "@destack/schema";
import { SETTING_GROUP_KIND, SETTING_KIND } from "@destack/setting";
import { METER_KIND } from "@destack/telemetry/meter";
import { THEME_KIND } from "@destack/theme/declare";
import { VIEW_KIND } from "@destack/view/declare";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { ENGINE_TYPES } from "../space/storage.ts";

/** The directory of the declarations of each release people still run, a line per package. */
const RELEASES = new URL("../../tests/fixture/release/", import.meta.url);

/** The kinds whose declarations a machine reads from the builds of earlier releases. */
const KINDS: readonly Kind[] = [
    ACTION_KIND,
    ConnectionKind,
    GitStorageKind,
    HANDLER_KIND,
    METER_KIND,
    MailKind,
    NOTIFICATION_KIND,
    OBJECT_KIND,
    PACKAGE_KIND,
    SECRET_KIND,
    SETTING_GROUP_KIND,
    SETTING_KIND,
    THEME_KIND,
    VIEW_KIND,
    VaultKind,
    WEBHOOK_KIND,
];

/** The names of the kinds in a release's file that a machine does not read. */
const UNREAD_KINDS: ReadonlySet<string> = new Set([
    "audit-action",
    "feature",
    "method",
    "sku",
    "workflow",
    "workload",
]);

/** A package's line in a release's file. */
const ReleaseLine = schema.object({
    package: PackageVersion,
    declarations: schema.array(graph.Declaration),
});

test("read the declarations of earlier releases", async () => {
    // read each release's lines
    const { files } = testHost();
    const entries = await files.readDirectory(fileURLToPath(RELEASES));
    const releases = entries.filter(({ name }) => name.endsWith(".ndjson.gz"));
    expect(releases).not.toEqual([]);
    for (const { name: release } of releases) {
        const path = fileURLToPath(new URL(release, RELEASES));
        const bytes = gunzipSync(await files.readFile(path));
        const lines = new TextDecoder()
            .decode(bytes)
            .trimEnd()
            .split("\n")
            .map((line) => ReleaseLine.parse(JSON.parse(line)));

        // identify the declarations as their build's reader does
        const declarations = lines.flatMap((line) =>
            line.declarations.map((each) => ({
                ...each,
                description: PackageVersion.identify(each.description, line.package, line.package),
            })),
        );
        for (const kind of KINDS) {
            kind.select(declarations);
        }

        // refuse a kind this engine no longer reads
        const unknown = declarations.filter(
            (each) => !KINDS.some((kind) => kind.has(each)) && !UNREAD_KINDS.has(each.kind),
        );
        expect(unknown.map(({ kind, name }) => [kind, name])).toEqual([]);

        // declare the object types beside the engine's
        const pool = ObjectTypePool.of(ENGINE_TYPES);
        const described = OBJECT_KIND.select(declarations)
            .map(({ description }) => description)
            .filter((each) => !pool.objects.has(ObjectDescription.key(each)));
        const declared = pool.declare(described);
        expect(declared.map(({ name }) => name)).toEqual(described.map(({ name }) => name));

        // call the engine's methods at editions the release serves, as it refuses a later one
        const earlier = new Map(
            ObjectTypePool.of([])
                .declare(OBJECT_KIND.select(declarations).map(({ description }) => description))
                .map((type) => [type.key, type]),
        );
        const raised = ENGINE_TYPES.flatMap((type) => {
            const before = earlier.get(type.key);
            const methods = Object.keys(before?.methods ?? {}).filter((name) =>
                Object.hasOwn(type.methods, name),
            );

            return methods
                .filter((name) => type.inputEdition(name) > (before?.inputEdition(name) ?? 0))
                .map((name) => `${type.name}.${name}`);
        });
        expect([earlier.size > 0, raised]).toEqual([true, []]);
    }
});
