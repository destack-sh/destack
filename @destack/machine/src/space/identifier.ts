import { InstallationId } from "@destack/access";
import { Account } from "@destack/account/object";
import { type Row, Table, TABLE } from "@destack/db";
import { type DatabaseSnapshot, SnapshotPage } from "@destack/db/database";
import { installation, installationRevision } from "@destack/installation/object";
import { revision } from "@destack/object";
import { Digest, type DigestCrypto, type JsonObject, present, schema, Uuid } from "@destack/schema";
import { Scope } from "@destack/sync";
import { InstallationRow } from "./installation.ts";
import type { SpaceSnapshot } from "./snapshot.ts";
import type { Space } from "./space.ts";

/** The characters of an identifier after its type: a hyphen and a UUID. */
const UUID_CHARACTERS = 37;

/** Match an identifier with all words before its UUID, or a digest. */
const IDENTIFIER = /(?:[a-z]+-)+[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{64}/gu;

/** Match an identifier drawn at a creation, which ends with a UUIDv7. */
const CREATED = /-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The tables whose hashed identifiers are of an object of the space, by SQL name. */
const HASHED: ReadonlySet<string> = new Set(
    [installationRevision.table, revision.table].map((table) => table[TABLE].sqlName),
);

/** The pages read at once, each of at most 1024 rows. */
const READ_PAGES = 4;

/** The identifiers that the objects of a snapshot have in the space that restores it. */
export class IdentifierMap {
    /** The present identifiers by those of the snapshot. */
    readonly #present: Map<string, string>;
    /** Whether the snapshot is of another space. */
    readonly isMoved: boolean;

    /** Store the identifiers. */
    private constructor(identifiers: Map<string, string>) {
        this.#present = identifiers;
        this.isMoved = identifiers.size > 0;
    }

    /**
     * Give the objects of a file new identifiers in another space, and none in its own.
     *
     * A personal account is below its person, so a person becomes another one only between two.
     */
    static async of(
        { blobs, database, id: target }: Space,
        { space, ancestors }: Pick<SpaceSnapshot, "space" | "ancestors">,
        rows: DatabaseSnapshot,
    ): Promise<IdentifierMap> {
        // map the space and the scopes above it to those in the same place
        const { environment } = database.state;
        const mapped = new Map<string, string>();
        const [own] = await Scope.read(database.snapshot(), [target]);
        const targets = [target, ...(own?.ancestors ?? [])];
        const sources = ancestors === null ? [] : [space, ...ancestors];
        for (const [index, id] of sources.entries()) {
            const other = targets[index];
            if (
                other === undefined ||
                id === other ||
                IdentifierMap.type(id) !== IdentifierMap.type(other)
            ) {
                continue;
            }
            if (IdentifierMap.type(id) === "account" && !mapped.has(Account.home(id))) {
                mapped.set(Account.home(id), Account.home(other));
            }
            mapped.set(id, other);
        }
        if (!mapped.has(space)) {
            return new IdentifierMap(mapped);
        }

        // shift the identifiers of its objects, and hash those of its installations by name
        const offset = await offsetOf(space, target, environment.crypto);
        const outer = new Set<unknown>([Scope.universe.id, ...(ancestors ?? [])]);
        const mapRow = async (table: string, row: JsonObject): Promise<void> => {
            // skip a row outside of the space
            const { id, scope } = row;
            if (typeof id !== "string" || typeof scope !== "string" || outer.has(scope)) {
                return;
            }

            // map it by its table
            const { crypto } = environment;
            if (CREATED.test(id) || HASHED.has(table)) {
                mapped.set(id, shifted(id, offset));
            } else if (table === installation.table[TABLE].sqlName) {
                const edition = present(rows.editions[table], `the edition of '${table}'`);
                const { name } = InstallationRow.parse(
                    installation.table[TABLE].upgrade(row, edition),
                );
                if (id === (await InstallationId.of({ id: space }, name, crypto))) {
                    mapped.set(id, await InstallationId.of({ id: target }, name, crypto));
                }
            }
        };
        const pages = Object.entries(rows.tables).flatMap(([table, listed]) =>
            listed.map((page) => ({ table, page })),
        );
        for (let start = 0; start < pages.length; start += READ_PAGES) {
            await Promise.all(
                pages.slice(start, start + READ_PAGES).map(async ({ table, page }) => {
                    for (const row of await SnapshotPage.encoded(blobs, page, environment)) {
                        await mapRow(table, row);
                    }
                }),
            );
        }

        return new IdentifierMap(mapped);
    }

    /** Read the type of an identifier. */
    static type(id: string): string {
        return id.slice(0, -UUID_CHARACTERS);
    }

    /** Map an identifier, and each that maps to it, to the one that the space has. */
    set(id: string, other: string): void {
        for (const [before, mapped] of this.#present) {
            if (mapped === id) {
                this.#present.set(before, other);
            }
        }
        this.#present.set(id, other);
    }

    /** Write the present identifiers into a text. */
    replace(text: string): string {
        return text.length < UUID_CHARACTERS
            ? text
            : text.replaceAll(IDENTIFIER, (matched) => {
                  // look for the identifier after any words before it
                  for (let start = 0; start <= matched.length - UUID_CHARACTERS;) {
                      const other = this.#present.get(matched.slice(start));
                      if (other !== undefined) {
                          return `${matched.slice(0, start)}${other}`;
                      }
                      start = matched.indexOf("-", start) + 1 || matched.length;
                  }

                  return matched;
              });
    }

    /** Write the present identifiers into a row, wherever its values contain them. */
    rewrite(table: Table, row: Row): Row {
        // replace them in each value
        let isChanged = false;
        const written = this.#present.size === 0 ? {} : table[TABLE].encode(row);
        for (const [property, value] of Object.entries(written)) {
            const isText = typeof value === "string";
            if (!isText && (typeof value !== "object" || value === null)) {
                continue;
            }
            const text = isText ? value : JSON.stringify(value);
            const replaced = this.replace(text);
            if (replaced !== text) {
                written[property] = isText ? replaced : schema.json().parse(JSON.parse(replaced));
                isChanged = true;
            }
        }

        return isChanged ? Table.decode(table, written) : row;
    }
}

/** Derive what separates the identifiers of a space from those of its copy in another one. */
async function offsetOf(space: string, target: string, crypto: DigestCrypto): Promise<bigint> {
    return BigInt(`0x${await Digest.json({ space, target }, crypto)}`);
}

/** Shift the UUID that an identifier ends with. */
function shifted(id: string, offset: bigint): string {
    const start = id.length - UUID_CHARACTERS + 1;

    return `${id.slice(0, start)}${Uuid.shift(id.slice(start), offset)}`;
}
