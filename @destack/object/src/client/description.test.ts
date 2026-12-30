import { Failure } from "@destack/error";
import { Digest, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { PACKAGE_KIND } from "../declare/description.ts";
import { ObjectStoreDescription } from "./description.ts";

/** The digest of the build, and of the store. */
const DIGEST = Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");

test("read declarations again after a failure", async () => {
    // serve a package whose build cannot be read at first
    const implementation = {
        packageId: schema
            .identifier("package")
            .parse("package-01996ab0-0000-7000-8000-0000000000e1"),
        scope: "space-01996ab0-0000-7000-8000-00000000f002",
        installation: null,
        build: DIGEST,
        types: [],
    };
    let reads = 0;
    const description = await ObjectStoreDescription.read(
        {
            describe: async () => ({ digest: DIGEST, packages: [implementation] }),
            types: async () => [],
            declarations: async () => {
                reads += 1;
                if (reads === 1) {
                    throw Failure.error(
                        Failure.http("SERVICE_UNAVAILABLE", "the build is unavailable"),
                    );
                }

                return [];
            },
        },
        implementation.scope,
    );

    // read it twice at once, then twice more, one after the other
    const read = async () =>
        await description.declarations(implementation, PACKAGE_KIND).then(
            (declared) => declared.length,
            (error: unknown) => Failure.of(error).code,
        );
    const together = await Promise.all([read(), read()]);
    const later = [await read(), await read()];

    // expect one read for each answer
    expect({ together, later, reads }).toEqual({
        together: ["SERVICE_UNAVAILABLE", "SERVICE_UNAVAILABLE"],
        later: [0, 0],
        reads: 2,
    });
});
