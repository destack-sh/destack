/** The formats a compression stream writes and reads, as `CompressionStream` names them. */
export type CompressionFormat = "gzip" | "deflate" | "deflate-raw" | "zstd";

/** A stream pair that compresses or decompresses the bytes written to it. */
export type CompressionPair = ReadableWritablePair<
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>
>;

/** The compression streams an environment runs, as `CompressionStream` does. */
export interface Compression {
    /** Compress the bytes written in a format. */
    readonly compress: (format: CompressionFormat) => CompressionPair;
    /** Decompress the bytes written in a format. */
    readonly decompress: (format: CompressionFormat) => CompressionPair;
}

/** Compression sources. */
export const Compression = {
    /** The platform's compression streams, which run on a native pool. */
    system: {
        compress: (format) => new CompressionStream(platformFormat(format)),
        decompress: (format) => new DecompressionStream(platformFormat(format)),
    } satisfies Compression,
};

/** Read a format as the platform's types name it. */
function platformFormat(
    format: CompressionFormat,
): ConstructorParameters<typeof CompressionStream>[0] {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- Bun's streams take zstd, which the web's types lack
    return format as ConstructorParameters<typeof CompressionStream>[0];
}
