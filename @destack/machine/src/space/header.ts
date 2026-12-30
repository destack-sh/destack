import { ChunkReader, type Compression, Pipe } from "@destack/environment";
import {
    ExportInstallation,
    BackupOmission,
    PersonCount,
    TypeCount,
} from "@destack/installation/object";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { PackageError } from "@destack/package/error";
import { Format, schema } from "@destack/schema";
import { MachineError } from "../error/index.ts";

/** The format of a space's file, raised when its entries change. */
export const ARCHIVE_FORMAT = new Format("@destack/machine", "archive", { current: 2, oldest: 2 });

/** The path of the first entry, which describes the file. */
export const HEADER_PATH = "space.json";

/** The first bytes of every gzip stream, as RFC 1952 has them. */
const GZIP_START = new Uint8Array([0x1f, 0x8b]);

/** The longest entry read whole: 64 MiB, the pages of 40 million rows at 1.6 MB a million. */
const TEXT_BYTES = 64 * 1024 * 1024;

/** What the first entry says. */
const exportHeader = schema.object({
    /** The file's format. */
    format: ARCHIVE_FORMAT.field(),
    /** The space. */
    space: schema.identifier("space"),
    /** The scopes above the space, its account first. */
    ancestors: schema.array(schema.string()),
    /** The title of the backup, null for none. */
    title: schema.string().nullable(),
    /** When the backup was made, in Unix milliseconds. */
    createdAt: schema.number().int(),
    /** The bytes of the backup, before the file compresses them. */
    size: schema.number().int().nonnegative(),
    /** The objects of each type, without those in the trash. */
    contents: schema.array(TypeCount),
    /** The apps, without those in the trash. */
    installations: schema.array(ExportInstallation),
    /** Those whom fields of the objects name, beside the space and its apps. */
    people: schema.array(PersonCount),
    /** What the file lacks. */
    omitted: schema.array(BackupOmission),
});
/** What the first entry says. */
export type ExportHeader = schema.Infer<typeof exportHeader>;
/** What the first entry says. */
export const ExportHeader = Object.assign(exportHeader, {
    /** Read a file to its end, refusing a damaged one, and return its header. */
    async of(file: AsyncIterable<Uint8Array>, compression: Compression): Promise<ExportHeader> {
        // read the header first
        await using entries = Tarball.read(decompress(file, compression));
        const header = await ExportHeader.read(entries);

        // read the others, which checks the whole file
        try {
            while ((await entries.next()).done !== true) {
                // skip what the entry has
            }
        } catch (cause) {
            throw damageOf(cause);
        }

        return header;
    },

    /** Read the first entry of a file, refusing a newer format before its shape. */
    async read(entries: AsyncIterator<TarballEntry>): Promise<ExportHeader> {
        // read the entry, refusing a file of another kind
        let read: unknown;
        try {
            const first = await entries.next();
            read =
                first.done !== true && first.value.path === HEADER_PATH
                    ? JSON.parse(await textOf(first.value))
                    : undefined;
        } catch (cause) {
            throw PackageError.is(cause, "FILE_INVALID") || cause instanceof SyntaxError
                ? foreign({ cause })
                : cause;
        }
        const { data: tagged } = schema.looseObject({ format: schema.string() }).safeParse(read);
        if (tagged === undefined) {
            throw foreign();
        }

        // refuse another format, and an older or a newer one of a space
        const age = ARCHIVE_FORMAT.compare(tagged.format);
        if (age === undefined) {
            throw foreign();
        } else if (age !== "readable") {
            throw MachineError.of(
                "ARCHIVE_UNSUPPORTED",
                `file format '${tagged.format}' is not supported`,
                { data: { age } },
            );
        }

        return exportHeader.parse(read);
    },
});

/** Decompress a file, refusing one that ends early or differs from its checksum. */
export async function* decompress(
    file: AsyncIterable<Uint8Array>,
    compression: Compression,
): AsyncGenerator<Uint8Array> {
    // refuse a file of another kind by its first bytes
    await using reader = new ChunkReader(file, () => foreign());
    const start = await reader.read(GZIP_START.byteLength);
    if (!start.every((byte, index) => byte === GZIP_START[index])) {
        throw foreign();
    }

    // read the rest, remembering why its source fails
    let failure: { readonly cause: unknown } | undefined;
    const read = async function* () {
        yield start;
        try {
            yield* reader.rest();
        } catch (cause) {
            failure = { cause };
            throw cause;
        }
    };

    // tell damage from a failure of the source
    try {
        yield* Pipe.through(read(), compression.decompress("gzip"));
    } catch (cause) {
        throw failure === undefined ? damaged({ cause }) : failure.cause;
    }
}

/** Read an entry as text, refusing one longer than any space's. */
export async function textOf(entry: TarballEntry): Promise<string> {
    if (entry.size > TEXT_BYTES) {
        throw invalid(`file is invalid: '${entry.path}' has ${String(entry.size)} bytes`);
    }

    return await TarballEntry.text(entry);
}

/** Explain a failure while a file is read: damage where its entries do not end as they should. */
export function damageOf(cause: unknown): unknown {
    return PackageError.is(cause, "FILE_INVALID") ? damaged({ cause }) : cause;
}

/** Refuse a file that no space wrote. */
function foreign(options?: ErrorOptions) {
    return MachineError.of("ARCHIVE_INVALID", "file is invalid: not a space's", options);
}

/** Refuse a file with missing or other bytes. */
function damaged(options?: ErrorOptions) {
    return invalid("file is invalid: incomplete or damaged", options);
}

/** Refuse a file with other content than a space writes. */
export function invalid(message: string, options?: ErrorOptions) {
    return MachineError.of("FILE_INVALID", message, options);
}
