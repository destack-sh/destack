import { type Environment, type HostCapability, Pipe } from "@destack/environment";
import { describeObjectConnection } from "@destack/object/inspect";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { BuildLayer } from "@destack/package/manifest";
import { type JsonValue, mapValues, present } from "@destack/schema";
import { describeSession } from "@destack/tunnel/inspect";
import type { TargetFile } from "@tufjs/models";
import { join } from "node:path";
import { Readable } from "node:stream";
import { CHECKOUT } from "../distribution/checkout.ts";
import { run } from "../distribution/command.ts";
import { print } from "../distribution/output.ts";
import { RepositoryConfiguration } from "../repository/configuration.ts";
import { DESCRIPTION_PATH } from "../repository/layout.ts";
import { RepositoryRenewal } from "../repository/renewal.ts";

/** The packages that describe a release, each with its file and the test that reads it. */
const DESCRIPTIONS = {
    declarations: {
        directory: "@destack/machine",
        extension: "ndjson.gz",
        test: "src/machine/release.test.ts",
    },
    connection: {
        directory: "@destack/object",
        extension: "json.gz",
        test: "src/replica/release.test.ts",
    },
    session: {
        directory: "@destack/tunnel",
        extension: "json.gz",
        test: "src/session/protocol.test.ts",
    },
} as const;

/** What a release reads and writes: its declarations, store connection and tunnel session. */
export class ReleaseDescription {
    /** The version of the release. */
    readonly version: string;

    /** Describe a release by its version. */
    constructor(version: string) {
        this.version = version;
    }

    /** The files of the descriptions in a checkout. */
    get paths(): Readonly<Record<keyof typeof DESCRIPTIONS, string>> {
        return mapValues(
            DESCRIPTIONS,
            ({ directory, extension }) =>
                `${directory}/tests/fixture/release/${this.version}.${extension}`,
        );
    }

    /** Archive the descriptions of this engine and of the first-party releases in a directory. */
    async archive(
        releases: string,
        environment: Environment<"files">,
    ): Promise<Uint8Array<ArrayBuffer>> {
        return await Tarball.gzip(this.#entries(releases, environment), environment.compression);
    }

    /** Describe this engine and the first-party releases, each file at its path in a checkout. */
    async *#entries(
        releases: string,
        environment: Environment<"files">,
    ): AsyncGenerator<TarballEntry> {
        // read each package's declarations as its build stores them
        const layer = await BuildLayer.open(releases, environment);
        const lines: string[] = [];
        for (const digest of layer.builds()) {
            const build = await present(layer.build(digest), `the build '${digest}'`);
            const { manifest } = build;
            const declarations = await build.read<JsonValue[]>(manifest.lists.declarations);
            if (declarations.length > 0) {
                lines.push(`${JSON.stringify({ package: manifest.package, declarations })}\n`);
            }
        }

        // compress each file as the checkout has it
        const { declarations, connection, session } = this.paths;
        const files = [
            [declarations, lines.join("")],
            [connection, JSON.stringify(describeObjectConnection())],
            [session, JSON.stringify(describeSession())],
        ] as const;
        for (const [path, text] of files) {
            const compressor = environment.compression.compress("gzip");
            const zipped = Pipe.through(new Blob([text]).stream(), compressor);
            yield TarballEntry.of(path, await new Response(zipped).bytes());
        }
    }

    /** Write the descriptions in an archive into a checkout. */
    async write(
        archive: Uint8Array<ArrayBuffer>,
        checkout: string,
        { compression, files }: Environment<"files">,
    ): Promise<void> {
        // read the files of this release and no other
        const missing = new Set(Object.values(this.paths));
        const stream = Pipe.through(new Blob([archive]).stream(), compression.decompress("gzip"));
        const entries: [string, Uint8Array][] = [];
        for await (const entry of Tarball.read(stream)) {
            if (!missing.delete(entry.path)) {
                throw new Error(`file '${entry.path}' does not describe release '${this.version}'`);
            }
            entries.push([entry.path, await TarballEntry.bytes(entry)]);
        }

        // write them once all are there
        const [absent] = missing;
        if (absent !== undefined) {
            throw new Error(`release '${this.version}' has no description '${absent}'`);
        }
        for (const [path, bytes] of entries) {
            await files.writeFile(join(checkout, path), bytes);
        }
    }

    /** Write the published descriptions into a checkout. */
    async pull(
        target: TargetFile | undefined,
        configuration: RepositoryConfiguration,
        checkout: string,
        environment: Environment<"files">,
    ): Promise<void> {
        // download and verify them
        if (target !== undefined) {
            const response = await configuration.download(target, environment);
            const archive = await response.bytes();
            await target.verify(Readable.from([archive]));
            await this.write(archive, checkout, environment);
        }
        // TODO #Cleanup: require the target once release 2026.12.188 is published
        else {
            for (const path of Object.values(this.paths)) {
                if (!(await environment.files.exists(join(checkout, path)))) {
                    throw new Error(`release '${this.version}' has no description '${path}'`);
                }
            }
        }
    }

    /** Compare this engine with every release that the checkout describes. */
    static async compare(environment: Environment<HostCapability>): Promise<void> {
        for (const { directory, test } of Object.values(DESCRIPTIONS)) {
            const target = ["--database", "sqlite"];
            await run("just", ["test", directory, test, ...target], environment, CHECKOUT);
        }
    }
}

/** Write the descriptions of the published release into the checkout, for its tests. */
export async function describeRelease(environment: Environment<HostCapability>): Promise<void> {
    // read the published release
    const configuration = new RepositoryConfiguration(environment);
    const published = present(
        await RepositoryRenewal.read(configuration.url, configuration.root(), environment),
        "a published release",
    );

    // write them and list their files
    const description = new ReleaseDescription(published.version);
    const target = published.target(DESCRIPTION_PATH);
    await description.pull(target, configuration, CHECKOUT, environment);
    print(Object.values(description.paths).join("\n"), environment);
}
