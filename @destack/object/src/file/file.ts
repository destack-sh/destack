import { ObjectStorePath } from "../declare/store.ts";
import { FileResponse, VERSION_PARAMETER } from "@destack/package/file";
import {
    canonicalize,
    Digest,
    type DigestCrypto,
    JsonValue,
    present,
    schema,
} from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { BlobUpload, TABLE } from "@destack/db";
import type { BlobStore, Transaction } from "@destack/db/database";
import { Pipe } from "@destack/environment";
import { ObjectError } from "../error/index.ts";
import type { ObjectStore } from "../server/store.ts";
import type { HmacKey } from "../webhook/hmac.ts";
import { ImageSize } from "./image.ts";
import { BYTES, type Localization } from "@destack/locale";

/** The bytes of each part of a file but the last: 8 MiB, 6 seconds at 10 Mbit/s. */
export const PART_BYTES = 8 * 1024 * 1024;

/** The media types a browser shows in a page of its own, which run no scripts. */
const SHOWN =
    /^(?:image\/(?:png|jpeg|gif|webp|avif)|video\/.+|audio\/.+|application\/pdf|text\/plain)$/u;

/** The start of every image media type (RFC 2046 4.2). */
const IMAGE_TYPE = "image/";

/** The longest file name, as file systems store it. */
const MAX_NAME_LENGTH = 255;

/** The longest extension that says a file's format, as `.webmanifest` would not. */
const EXTENSION_LENGTH = 5;

/** The longest media type, as RFC 6838 limits its two names. */
const MAX_TYPE_LENGTH = 255;

/** A name other than . and .., without slashes, control characters and lone surrogates, in RE2. */
const NAME =
    /^(?:[^/\\\p{Cc}\p{Cs}.][^/\\\p{Cc}\p{Cs}]*|\.[^/\\\p{Cc}\p{Cs}.][^/\\\p{Cc}\p{Cs}]*|\.\.[^/\\\p{Cc}\p{Cs}]+)$/u;

/** A media type with its parameters, in printable characters (RFC 9110 8.3.1). */
const MEDIA_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(?:\s*;[\x20-\x7e]*)?$/u;

/** The range of every media type. */
export const ANY_MEDIA_TYPE = "*/*";

/** A media type, or a range of every subtype. */
const MEDIA_RANGE = /^[a-z0-9.+-]+\/(?:\*|[a-z0-9.+-]+)$/u;

/** What a file's signature is over, beside its values. */
const FILE_LABEL = "@destack/object/file";

/** What a part's signature is over, beside its values and its caller. */
const PART_LABEL = "@destack/object/part";

/** The store whose rows have files, with the key it signs them with. */
export interface ObjectFileStore extends Pick<ObjectStore, "objects" | "blobs" | "principal"> {
    /** Read the key the store signs files with. */
    readonly fileKey: () => Promise<HmacKey>;
}

/** A file a field has: its parts in order, and what its reader learns without reading them. */
const objectFile = schema
    .object({
        /** The blobs of its parts, each `PART_BYTES` long but the last. */
        parts: schema.array(Digest),
        /** Its size in bytes. */
        size: schema.number().int().nonnegative(),
        /** Its name, such as `lisbon.jpg`. */
        name: schema.string().max(MAX_NAME_LENGTH).regex(NAME),
        /** Its media type, such as `image/jpeg`. */
        type: schema.string().max(MAX_TYPE_LENGTH).regex(MEDIA_TYPE),
        /** Its size in pixels, null for another file than an image. */
        image: ImageSize.nullable(),
        /** The signature of the store whose bytes it has, over everything else. */
        signature: schema.base64(),
    })
    .meta({ id: "object.file", title: "File", atomic: true });
/** A file a field has: its parts in order, and what its reader learns without reading them. */
export type ObjectFile = schema.Infer<typeof objectFile>;
/** A file a field has: its parts in order, and what its reader learns without reading them. */
export const ObjectFile = Object.assign(objectFile, {
    /** Read the extension of a file's name without its dot, empty for a name without one. */
    extension(name: string): string {
        const dot = name.lastIndexOf(".");
        const extension = dot > 0 ? name.slice(dot + 1) : "";

        return extension.length > EXTENSION_LENGTH ? "" : extension;
    },

    /** Decide whether a file is an image. */
    isImage(file: ObjectFile): boolean {
        return file.type.startsWith(IMAGE_TYPE);
    },

    /** Write a file on one line: its name, type, an image's dimensions and its size. */
    line(file: ObjectFile, localization: Localization): string {
        const dimensions = file.image === null ? [] : [`${file.image.width}×${file.image.height}`];
        const size = localization.number(file.size, BYTES);

        return [file.name, file.type, ...dimensions, size].join(" · ");
    },

    /** Write the address of an object's file, or of a version, at the URL of its store. */
    address(url: string, object: ObjectReference, field: string, file?: ObjectFile): string {
        // address the field
        const steps = [object.scope, object.type, object.id, field].map(encodeURIComponent);
        const address = new URL(addressOf(url, `/${steps.join("/")}`));

        // mark the version by its signature, so a replaced file loads anew
        if (file !== undefined) {
            address.searchParams.set(VERSION_PARAMETER, file.signature);
        }

        return address.href;
    },

    /** Describe a file for HTTP, unchanging at an address with its version. */
    headers(file: ObjectFile, isVersioned: boolean): Headers {
        // show it where it runs nothing, and download it elsewhere
        const disposition = SHOWN.test(file.type) ? "inline" : "attachment";
        const caching = isVersioned ? "immutable" : "revalidate";

        return new Headers({
            "cache-control": FileResponse.cacheControl(caching, "private"),
            "content-disposition": `${disposition}; filename*=UTF-8''${encodeName(file.name)}`,
            "content-length": String(file.size),
            "content-security-policy": "default-src 'none'; sandbox",
            "content-type": file.type,
            etag: `"${file.signature}"`,
            "x-content-type-options": "nosniff",
        });
    },

    /** Sign a file with a store's key. */
    async sign(file: Omit<ObjectFile, "signature">, key: HmacKey): Promise<ObjectFile> {
        const signature = await key.sign(contentOf(FILE_LABEL, file));

        return { ...file, signature: signature.toBase64() };
    },

    /** Report whether a store's key signed a file as it is. */
    verify({ signature, ...file }: ObjectFile, key: HmacKey): Promise<boolean> {
        return key.verify(Uint8Array.fromBase64(signature), contentOf(FILE_LABEL, file));
    },

    /** Read a range of a file's bytes, its parts joined in order. */
    async *read(
        file: ObjectFile,
        blobs: Pick<BlobStore, "slice">,
        { offset, length }: { readonly offset: number; readonly length: number } = {
            offset: 0,
            length: file.size,
        },
    ): AsyncGenerator<Uint8Array, void> {
        // read what the range has of each part
        const end = Math.min(offset + length, file.size);
        for (let start = offset; start < end;) {
            const place = Math.floor(start / PART_BYTES);
            const part = present(file.parts[place], "the part of a file's range");
            const within = start - place * PART_BYTES;
            const count = Math.min(PART_BYTES - within, end - start);
            yield* blobs.slice(part, within, count);
            start += count;
        }
    },

    /** Write a file of a store's own from its bytes, with one part in memory. */
    async write(
        body: AsyncIterable<Uint8Array>,
        { name, type }: Pick<ObjectFile, "name" | "type">,
        store: Pick<ObjectFileStore, "blobs" | "fileKey">,
    ): Promise<ObjectFile> {
        // store each part, then sign them as one file
        const parts: Digest[] = [];
        let size = 0;
        for await (const part of Pipe.cut(body, PART_BYTES)) {
            parts.push(await store.blobs.write(new Blob([part]).stream()));
            size += part.byteLength;
        }

        return ObjectFile.sign({ parts, size, name, type, image: null }, await store.fileKey());
    },

    /** Make a file of a text, with the blobs to put before a row refers to the file. */
    async text(
        text: string,
        { name, type }: Pick<ObjectFile, "name" | "type">,
        store: Pick<ObjectFileStore, "fileKey">,
        crypto: DigestCrypto,
    ): Promise<{ readonly file: ObjectFile; readonly uploads: readonly BlobUpload[] }> {
        // cut the text into parts
        const bytes = new TextEncoder().encode(text);
        const uploads: BlobUpload[] = [];
        for (let start = 0; start < bytes.byteLength; start += PART_BYTES) {
            uploads.push(await BlobUpload.bytes(bytes.slice(start, start + PART_BYTES), crypto));
        }

        // sign the parts as one file
        const parts = uploads.map(({ digest }) => digest);
        const values = { parts, size: bytes.byteLength, name, type, image: null };

        return { file: await ObjectFile.sign(values, await store.fileKey()), uploads };
    },

    /** Enlist a store's written files in their transaction's commit, which requires them. */
    enlist(transaction: Transaction, store: ObjectFileStore): void {
        transaction.enlist(`destack.object.file:${store.principal.id}`, {
            prepare: () => ObjectFile.written(transaction, store),
            confirm: async () => {},
            cancel: async () => {},
        });
    },

    /** Require each file a transaction writes, with its bytes, before it commits. */
    async written(transaction: Transaction, store: ObjectFileStore): Promise<void> {
        // find the file of each field whose row had another, none for most writes
        const typed = new Map(store.objects.map((type) => [type.table[TABLE].sqlName, type]));
        const written = transaction.changes.changes.flatMap(({ table, before, after }) =>
            Object.entries(typed.get(table[TABLE].sqlName)?.fields ?? {}).flatMap(
                ([name, field]) => {
                    // leave the file the row had
                    const had = field.file(before?.[name]);
                    const found = field.file(after?.[name]);
                    const isSame =
                        had !== undefined && JsonValue.equals(had.file, found?.file ?? null);

                    return found === undefined || isSame ? [] : [{ ...found, name }];
                },
            ),
        );
        if (written.length === 0) {
            return;
        }

        // require the store made each, within its field's limits
        const key = await store.fileKey();
        for (const { file, limits, name } of written) {
            await ObjectFile.require(file, limits, name, key);
        }

        // keep their bytes for the rows to reference, refusing a file whose own a collection deleted
        const stored = await store.blobs.lease(written.flatMap(({ file }) => file.parts));
        const gone = written.find(({ file }) => file.parts.some((part) => !stored.has(part)));
        if (gone !== undefined) {
            throw ObjectError.of(
                "FILE_INVALID",
                `file '${gone.file.name}' is invalid: its bytes are gone, so send it again`,
            );
        }
    },

    /** Refuse a file a store did not sign, or outside its field's limits. */
    async require(
        file: ObjectFile,
        limits: ObjectFileLimits,
        field: string,
        key: HmacKey,
    ): Promise<void> {
        // refuse one the store did not sign as it is
        if (!(await ObjectFile.verify(file, key))) {
            throw ObjectError.of(
                "FILE_INVALID",
                `file '${file.name}' is invalid: unknown to the store`,
            );
        }
        // refuse another media type
        else if (!isAccepted(file.type, limits)) {
            throw ObjectError.of(
                "FILE_INVALID",
                `file '${file.name}' is invalid: wrong file type ${file.type} for '${field}'`,
            );
        }
        // refuse a larger one
        else if (limits.size !== undefined && file.size > limits.size) {
            throw ObjectError.of(
                "FILE_INVALID",
                `file '${file.name}' is invalid: '${field}' takes at most ${limits.size} bytes`,
            );
        }
    },
});

/** A part a caller sent, signed by its store, which makes a file with the others. */
const objectFilePart = schema.object({
    /** The digest of its blob. */
    digest: Digest,
    /** Its size in bytes. */
    size: schema.number().int().positive().max(PART_BYTES),
    /** When the store forgets it unless a file has it, in UTC milliseconds. */
    expiresAt: schema.number().int(),
    /** The store's signature over the rest and who sent the part. */
    signature: schema.base64(),
});
/** A part a caller sent, signed by its store, which makes a file with the others. */
export type ObjectFilePart = schema.Infer<typeof objectFilePart>;
/** A part a caller sent, signed by its store, which makes a file with the others. */
export const ObjectFilePart = Object.assign(objectFilePart, {
    /** Write the address a part is sent to at the URL its store is mounted at. */
    address(url: string, digest: Digest): string {
        return addressOf(url, `/${digest}`);
    },

    /** Sign a part for the caller who sent it, with a store's key. */
    async sign(
        part: Omit<ObjectFilePart, "signature">,
        caller: string,
        key: HmacKey,
    ): Promise<ObjectFilePart> {
        const signature = await key.sign(contentOf(PART_LABEL, { ...part, caller }));

        return { ...part, signature: signature.toBase64() };
    },

    /** Report whether a store's key signed a part for a caller. */
    verify({ signature, ...part }: ObjectFilePart, caller: string, key: HmacKey): Promise<boolean> {
        const content = contentOf(PART_LABEL, { ...part, caller });

        return key.verify(Uint8Array.fromBase64(signature), content);
    },
});

/** What a caller says of a file whose parts it sent. */
const objectFileInput = schema.object({
    /** Its parts, in order. */
    parts: schema.array(ObjectFilePart),
    /** Its name. */
    name: ObjectFile.shape.name,
    /** Its media type. */
    type: ObjectFile.shape.type,
});
/** What a caller says of a file whose parts it sent. */
export const ObjectFileInput = Object.assign(objectFileInput, {
    /** Write the address that makes a file of its parts, at the URL its store is mounted at. */
    address(url: string): string {
        return addressOf(url, "");
    },
});
/** What a caller says of a file whose parts it sent. */
export type ObjectFileInput = schema.Infer<typeof ObjectFileInput>;

/** The media types and sizes a file field takes. */
export const ObjectFileLimits = schema.object({
    /** The media types, such as `image/*` or `application/pdf`, every type when absent. */
    accept: schema.array(schema.string().regex(MEDIA_RANGE)).min(1).exactOptional(),
    /** The most bytes of a file, the space's own limit alone when absent. */
    size: schema.number().int().positive().exactOptional(),
});
/** The media types and sizes a file field takes. */
export type ObjectFileLimits = schema.Infer<typeof ObjectFileLimits>;

/** Write the address of a path below the files of the store mounted at a URL. */
function addressOf(url: string, path: string): string {
    const address = new URL(url);
    address.pathname = `${address.pathname.replace(/\/$/u, "")}${ObjectStorePath.file}${path}`;

    return address.href;
}

/** Write what a signature is over: what it is for, and a value's canonical form. */
function contentOf(label: string, value: JsonValue): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(`${label}\n${canonicalize(value)}`);
}

/** Report whether a type is one of those a file field or an action accepts. */
export function isAccepted(
    type: string,
    { accept }: { readonly accept?: readonly string[] },
): boolean {
    // match any media type, every subtype of a range, or a type alone
    const [essence = ""] = type.toLowerCase().split(";");

    return (
        accept === undefined ||
        accept.some((range) => {
            if (range === ANY_MEDIA_TYPE) {
                return essence.includes("/");
            }

            return range.endsWith("/*")
                ? essence.startsWith(range.slice(0, -1))
                : essence.trim() === range;
        })
    );
}

/** Encode a file name for a header, with the marks a URI leaves and RFC 8187 does not. */
function encodeName(name: string): string {
    return encodeURIComponent(name).replace(
        /['()*]/gu,
        (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`,
    );
}
