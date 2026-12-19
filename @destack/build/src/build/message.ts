import { DeclarationDescription, graph } from "@destack/package";
import { deserialize, serialize } from "node:v8";
import { DependencyName, DependencyRelease, PackageName } from "@destack/package";
import { Runtime } from "@destack/package/runtime";
import { Digest, schema, Version } from "@destack/schema";
import { Failure } from "@destack/error";
import { BuildError } from "../error/index.ts";
import { ModuleOptions } from "./build.ts";
import { BuildEngine } from "./engine.ts";
import { DeclarationExport } from "../declaration/evaluation.ts";

/** Completed compiler work. */
export const BuildResult = schema.discriminatedUnion("kind", [
    schema.object({
        kind: schema.literal("build"),
        /** The declarations the build compiled on. */
        declarations: schema.array(DeclarationExport),
        /** The build's source maps by generated path, absent when none were emitted. */
        maps: schema.record(schema.string(), schema.string()).exactOptional(),
    }),
    schema.object({
        kind: schema.literal("declarations"),
        /** The declarations the package's export entries evaluate to. */
        declarations: schema.array(DeclarationDescription),
    }),
    schema.object({
        kind: schema.literal("index"),
    }),
    schema.object({
        /** The server stopped. */
        kind: schema.literal("stop"),
    }),
    schema.object({
        kind: schema.literal("evaluate"),
        /** The package's own files the evaluation loaded. */
        modules: schema.array(schema.string().min(1)),
        /** The declarations the package evaluated to. */
        declarations: schema.array(DeclarationExport),
        /** Whether its build renders pages, which run its dependencies' code. */
        isRendering: schema.boolean(),
    }),
    schema.object({
        kind: schema.literal("serve"),
        /** The Unix socket the package's server listens on. */
        socket: schema.string().min(1),
        /** The package's own files its declarations' evaluation loaded. */
        modules: schema.array(schema.string().min(1)),
        /** The declarations the package evaluated to. */
        declarations: schema.array(DeclarationExport),
    }),
]);
/** Completed compiler work. */
export type BuildResult = schema.Infer<typeof BuildResult>;

/** A compiler result transferred directly to its caller. */
export const BuildResponse = schema.union([
    schema.object({
        kind: schema.literal("result"),
        /** The requested compilation, declarations or index. */
        result: BuildResult,
        /** The OTLP/JSON traces export of the spans the compiler ended while it worked. */
        traces: schema.unknown(),
        /** No compilation failure. */
        error: schema.never().exactOptional(),
    }),
    schema.object({
        kind: schema.literal("result"),
        /** The OTLP/JSON traces export of the spans the compiler ended while it worked. */
        traces: schema.unknown(),
        /** The compilation failure, keeping its call error. */
        error: schema.object({
            failure: Failure,
            /** Whether the failure is for callers or for the host alone, as its family declares. */
            audience: schema.enum(["caller", "host"]),
            cause: schema.unknown().exactOptional(),
            stack: schema.string().exactOptional(),
        }),
    }),
]);
/** A compiler result transferred directly to its caller. */
export type BuildResponse = schema.Infer<typeof BuildResponse>;

/** The most bytes of one compiler message, bounding what package code makes the host allocate. */
const MAX_MESSAGE_BYTES = 256 * 1024 * 1024;

/** The bytes of a message's length header, a little-endian 32-bit integer. */
const HEADER_BYTES = 4;

/** The options of a build of one source package. */
export const RequestedBuild = schema.object({
    /** The source package directory. */
    directory: schema.string(),
    /** The module outputs to compile, by name. */
    outputs: schema.record(schema.string(), ModuleOptions).readonly(),
    /** Exact dependency releases selected by the package resolver. */
    dependencies: schema.record(schema.string(), DependencyRelease).readonly(),
    /** Whether the build develops the package, with scenario pages, or releases it. */
    mode: schema.enum(["release", "development"]),
    /** Whether the compiler emits source maps to attach to the stored build. */
    isMapped: schema.boolean().exactOptional(),
    /** Whether the compiler keeps warm file-watching bundles across rebuilds. */
    isWarm: schema.boolean().exactOptional(),
    /** The versions the build releases its source packages at, by package name. */
    versions: schema.record(PackageName, Version).readonly().exactOptional(),
    /** The workspace members among the dependencies, free to import internal exports. */
    members: schema.array(PackageName).readonly().exactOptional(),
    /** Relative scenario file paths to include in the scenario page, all scenarios when absent. */
    scenarios: schema.array(schema.string()).readonly().exactOptional(),
    /** The directory the host materialized each dependency's build in, by dependency name. */
    tree: schema.record(DependencyName, schema.string()).readonly(),
    /** The engine the build runs on. */
    engine: BuildEngine,
});

/** The options of a build of one source package. */
export type RequestedBuild = schema.Infer<typeof RequestedBuild>;

/** The source a declarations or index request reads: its directory, runtime, tree and versions. */
const RequestedSource = schema.object({
    directory: RequestedBuild.shape.directory,
    runtime: Runtime,
    tree: RequestedBuild.shape.tree,
    engine: RequestedBuild.shape.engine,
    versions: RequestedBuild.shape.versions,
    members: RequestedBuild.shape.members,
});

/** The declarations, members and relationships a build recorded, which its index reads. */
export const IndexedDeclarations = schema.object({
    /** The declarations and the members they derive. */
    declarations: schema.array(graph.Declaration),
    /** The relationships between them. */
    relationships: schema.array(graph.Edge),
});
/** The declarations, members and relationships a build recorded. */
export type IndexedDeclarations = schema.Infer<typeof IndexedDeclarations>;

/** Work accepted by the isolated compiler. */
export const BuildRequest = schema.discriminatedUnion("kind", [
    schema.object({
        kind: schema.literal("compile"),
        /** The directory the build writes into. */
        destination: schema.string(),
        /** The build's options. */
        options: RequestedBuild,
        /** The declarations the build compiles on, evaluated before. */
        declarations: schema.array(DeclarationExport),
    }),
    schema.object({
        kind: schema.literal("declarations"),
        /** The evaluated source. */
        options: RequestedSource,
    }),
    schema.object({
        kind: schema.literal("index"),
        /** The file path the index writes its graph JSON into. */
        destination: schema.string(),
        /** The indexed source. */
        options: RequestedSource,
        /** The declarations, members and relationships the indexed build recorded. */
        declared: IndexedDeclarations,
    }),
    schema.object({
        kind: schema.literal("serve"),
        /** The served package's build options. */
        options: RequestedBuild,
    }),
    schema.object({
        /** Stop the server the compiler runs. */
        kind: schema.literal("stop"),
    }),
    schema.object({
        kind: schema.literal("evaluate"),
        /** The evaluated package's build options. */
        options: RequestedBuild,
    }),
]);
/** Work accepted by the isolated compiler. */
export type BuildRequest = schema.Infer<typeof BuildRequest>;

/** A transform's cache access the compiler asks its host for while it builds. */
export const CacheRequest = schema.discriminatedUnion("kind", [
    schema.object({
        /** Read the bytes stored under a key. */
        kind: schema.literal("read"),
        /** The request's number, which the answer repeats. */
        id: schema.number().int(),
        /** The key. */
        key: Digest,
    }),
    schema.object({
        /** Store bytes under a key. */
        kind: schema.literal("write"),
        /** The request's number, which the answer repeats. */
        id: schema.number().int(),
        /** The key. */
        key: Digest,
        /** The bytes. */
        bytes: schema.instanceof(Uint8Array<ArrayBuffer>),
    }),
]);
/** A transform's cache access the compiler asks its host for while it builds. */
export type CacheRequest = schema.Infer<typeof CacheRequest>;

/** The host's answer to a cache request. */
export const CacheResponse = schema.object({
    kind: schema.literal("cached"),
    /** The number of the request it answers. */
    id: schema.number().int(),
    /** The bytes a read found, null on a miss and for a write. */
    bytes: schema.instanceof(Uint8Array<ArrayBuffer>).nullable(),
});
/** The host's answer to a cache request. */
export type CacheResponse = schema.Infer<typeof CacheResponse>;

/** What the host sends the compiler: work, or the answer to a cache request. */
/** A host's request with the trace context of the span it runs in (W3C Trace Context). */
export const TracedRequest = schema.object({
    kind: schema.literal("request"),
    /** The trace context fields of the host's span, such as `traceparent`. */
    trace: schema.record(schema.string(), schema.string()),
    /** The work. */
    request: BuildRequest,
});

/** What the host sends the compiler: traced work, or the answer to a cache request. */
export const HostMessage = schema.union([TracedRequest, CacheResponse]);
/** What the host sends the compiler: work, or the answer to a cache request. */
export type HostMessage = schema.Infer<typeof HostMessage>;

/** The compiler's start: it loaded and reads requests. */
export const CompilerStart = schema.object({ kind: schema.literal("start") });
/** The compiler's start: it loaded and reads requests. */
export type CompilerStart = schema.Infer<typeof CompilerStart>;

/** What the compiler sends its host: its start, a result, or a cache request. */
export const CompilerMessage = schema.union([CompilerStart, BuildResponse, CacheRequest]);
/** What the compiler sends its host: its start, a result, or a cache request. */
export type CompilerMessage = schema.Infer<typeof CompilerMessage>;

/** Where compiler messages are written, such as a stream's writer or a process's output. */
export interface MessageOutput {
    /** Write a chunk, settling once the output took it. */
    readonly write: (chunk: Uint8Array) => Promise<void> | void;
}

/** Parse a compiler message by its kind without trying unrelated union branches. */
export function parseCompilerMessage(value: unknown): CompilerMessage {
    if (typeof value === "object" && value !== null && "kind" in value) {
        const { kind } = value;
        if (kind === "read" || kind === "write") {
            return CacheRequest.parse(value);
        } else if (kind === "result") {
            return BuildResponse.parse(value);
        } else if (kind === "start") {
            return CompilerStart.parse(value);
        }
    }

    return CompilerMessage.parse(value);
}

/** Parse a host message by its kind without trying unrelated union branches. */
export function parseHostMessage(value: unknown): HostMessage {
    if (typeof value === "object" && value !== null && "kind" in value) {
        const { kind } = value;
        if (kind === "cached") {
            return CacheResponse.parse(value);
        } else if (kind === "request") {
            return TracedRequest.parse(value);
        }
    }

    return HostMessage.parse(value);
}

/** Validate a framed message's byte length against the host's bound. */
function requireMessageSize(size: number): void {
    if (!size) {
        throw BuildError.of("COMPILER_BROKEN", "empty compiler message");
    } else if (size > MAX_MESSAGE_BYTES) {
        throw BuildError.of(
            "COMPILER_BROKEN",
            `compiler message of ${size} bytes exceeds ${MAX_MESSAGE_BYTES}`,
        );
    }
}

/** Read length-prefixed messages from writeMessage without copying contiguous chunks. */
export async function* readMessages<Message>(
    stream: AsyncIterable<Uint8Array>,
    read: (value: unknown) => Message,
): AsyncGenerator<Message> {
    // reuse one header buffer and allocate a payload buffer only when a message spans chunks
    const header = Buffer.allocUnsafe(HEADER_BYTES);
    let buffer: Buffer = header;
    let offset = 0;
    let isHeader = true;

    // read each header and payload, slicing contiguous frames directly out of the stream chunk
    for await (const chunk of stream) {
        let position = 0;
        let view: DataView | undefined;
        while (position < chunk.length) {
            const remaining = chunk.length - position;

            // read a contiguous header directly from the chunk
            if (isHeader && offset === 0 && remaining >= HEADER_BYTES) {
                view ??= new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
                const size = view.getUint32(position, true);
                position += HEADER_BYTES;
                requireMessageSize(size);

                // decode a contiguous payload directly without allocating or copying
                if (chunk.length - position >= size) {
                    const frame = chunk.subarray(position, position + size);
                    position += size;
                    yield read(deserialize(frame));
                }
                // allocate once for a payload split across stream chunks
                else {
                    buffer = Buffer.allocUnsafe(size);
                    isHeader = false;
                }
                continue;
            }

            // copy the next slice into the current header or split-payload buffer
            const length = Math.min(buffer.length - offset, remaining);
            buffer.set(chunk.subarray(position, position + length), offset);
            offset += length;
            position += length;
            if (offset !== buffer.length) {
                continue;
            }

            // allocate the payload described by the completed header
            if (isHeader) {
                const size = buffer.readUInt32LE();
                requireMessageSize(size);
                buffer = Buffer.allocUnsafe(size);
                isHeader = false;
            }
            // release the complete payload before reading the next header
            else {
                yield read(deserialize(buffer));
                buffer = header;
                isHeader = true;
            }
            offset = 0;
        }
    }

    // reject a truncated stream
    if (offset || !isHeader) {
        throw BuildError.of("COMPILER_BROKEN", "incomplete compiler message");
    }
}

/** Write a compiler message, preserving byte arrays and regular expressions. */
export async function writeMessage(
    output: MessageOutput,
    value: HostMessage | CompilerMessage,
): Promise<void> {
    // write the length header and the payload as one chunk, which concurrent writes cannot split
    const payload = serialize(value);
    const message = new Uint8Array(HEADER_BYTES + payload.length);
    new DataView(message.buffer).setUint32(0, payload.length, true);
    message.set(payload, HEADER_BYTES);
    await output.write(message);
}
