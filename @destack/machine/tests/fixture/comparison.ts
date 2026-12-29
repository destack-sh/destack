import { SnapshotManifest, SnapshotPage } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { ContentStore } from "@destack/resource";
import { canonicalize, type Digest, type JsonObject, nth, schema } from "@destack/schema";

/** The identifiers in a text, apart from those of people and accounts, which stay. */
export const UUID =
    /(?<!(?:user|account|organization)-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu;

/** Read the rows of each table of a space's snapshot in the order of their keys, as JSON. */
export async function textsOf(
    store: Pick<ContentStore, "read">,
    database: Digest,
    environment: Pick<Environment, "compression" | "crypto">,
): Promise<Map<string, string[]>> {
    const { tables } = await SnapshotManifest.read(store, database);
    const rows = new Map<string, string[]>();
    for (const [name, { pages }] of Object.entries(tables)) {
        const read = await Promise.all(
            pages.map((page) => SnapshotPage.encoded(store, page, environment)),
        );
        rows.set(
            name,
            read.flat().map((row) => JSON.stringify(row)),
        );
    }

    return rows;
}

/** Read the rows of a table by identifier, or by their text without one. */
function rowsById(rows: readonly string[]): Map<string, JsonObject> {
    return new Map(
        rows.map((text) => {
            const row = schema.jsonObject().parse(JSON.parse(text));

            return [typeof row["id"] === "string" ? row["id"] : text, row] as const;
        }),
    );
}

/** Compare two spaces' rows by table, pairing each identifier of one with that in its place. */
export function differencesOf(
    source: ReadonlyMap<string, readonly string[]>,
    target: ReadonlyMap<string, readonly string[]>,
) {
    // pair the rows that are equal apart from unknown identifiers, until no pair is new
    const pairs = new Map<string, string>();
    const differences: string[] = [];
    const names = [...new Set([...source.keys(), ...target.keys()])];
    let known = -1;
    while (known < pairs.size) {
        known = pairs.size;
        const paired = new Set(pairs.values());
        for (const name of names) {
            const before = Map.groupBy(source.get(name) ?? [], (row) =>
                row.replaceAll(UUID, (uuid) => pairs.get(uuid) ?? "?"),
            );
            const after = Map.groupBy(target.get(name) ?? [], (row) =>
                row.replaceAll(UUID, (uuid) => (paired.has(uuid) ? uuid : "?")),
            );
            for (const [text, rows] of before) {
                const others = after.get(text) ?? [];
                if (rows.length !== 1 || others.length !== 1) {
                    continue;
                }
                const uuids = nth(others, 0).match(UUID) ?? [];
                for (const [index, uuid] of (nth(rows, 0).match(UUID) ?? []).entries()) {
                    const other = nth(uuids, index);
                    if ((pairs.get(uuid) ?? other) !== other) {
                        differences.push(`${name}: '${uuid}' has two identifiers`);
                    }
                    pairs.set(uuid, other);
                }
            }
        }
    }
    if (new Set(pairs.values()).size !== pairs.size) {
        differences.push("two identifiers became one");
    }

    // compare the rows by identifier, with those of the target
    for (const name of names) {
        const before = rowsById(
            (source.get(name) ?? []).map((row) =>
                row.replaceAll(UUID, (uuid) => pairs.get(uuid) ?? uuid),
            ),
        );
        const after = rowsById(target.get(name) ?? []);
        const lost = [...before.keys()].filter((id) => !after.has(id));
        const added = [...after.keys()].filter((id) => !before.has(id));
        const changed = [...before].flatMap(([id, row]) => {
            const other = after.get(id);

            return other === undefined
                ? []
                : Object.keys({ ...row, ...other }).filter(
                      (property) =>
                          canonicalize(row[property] ?? null) !==
                          canonicalize(other[property] ?? null),
                  );
        });
        if (lost.length + added.length + changed.length > 0) {
            const fields = [...new Set(changed)].toSorted().join(", ");
            differences.push(
                `${name}: ${String(lost.length)} lost, ${String(added.length)} new, changed '${fields}'`,
            );
        }
    }

    return { differences, pairs };
}
