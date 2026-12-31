import { Failure } from "@destack/error";
import { Digest, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { PACKAGE_KIND } from "../declare/description.ts";
import { ObjectDescription } from "../object/description.ts";
import { ObjectType } from "../object/object.ts";
import type { ObjectTypeRequest } from "../replica/replica.ts";
import { note, notebook } from "../test/note.ts";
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

test("read types in one request", async () => {
    // serve two types whose first request fails
    const served: readonly ObjectType[] = [note, notebook];
    const known = ObjectType.dependencies(served).filter((type) => !served.includes(type));
    const requests: ObjectTypeRequest[] = [];
    const description = await ObjectStoreDescription.read(
        {
            describe: async () => ({ digest: DIGEST, packages: [] }),
            types: async (_scope, request = {}) => {
                const { types = [] } = request;
                requests.push(request);
                if (requests.length === 1) {
                    throw Failure.error(
                        Failure.http("SERVICE_UNAVAILABLE", "the store is unavailable"),
                    );
                }

                return served
                    .filter((type) => types.some((each) => type.isTypeOf(each)))
                    .map((type) => ObjectDescription.of(type));
            },
            declarations: async () => [],
        },
        "space-01996ab0-0000-7000-8000-00000000f002",
        known,
    );
    const first = [...description.pool.objects.keys()];

    // read both at once, again after the failure, and once more
    const read = async () =>
        await Promise.all(served.map(async (type) => await description.type(type.typeReference)))
            .then((types) => types.map((type) => type.name))
            .catch((error: unknown) => Failure.of(error).code);
    const reads = [await read(), await read(), await read()];

    // expect one request for both types at each attempt
    const request = { types: served.map((type) => type.typeReference), known: first };
    expect({ reads, requests }).toEqual({
        reads: ["SERVICE_UNAVAILABLE", ["note", "notebook"], ["note", "notebook"]],
        requests: [request, request],
    });
});
