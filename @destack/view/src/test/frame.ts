import { principal } from "@destack/access";
import type { ObjectReplica } from "@destack/object/client";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { ViewMount, type ViewHost } from "../page/context.ts";
import { ViewContext } from "../declare/context.ts";

/** Refuse what the test mount does not reach. */
function unreached(): never {
    throw new TypeError("the test mount reaches nothing");
}

/** Take the mount of a page a shell at Home opens, on one of its panels or on its routes. */
export function framedMount(panel: string | null): ViewMount {
    return testMount({
        kind: "frame",
        origin: "https://home.example.test",
        category: "main",
        panel,
    });
}

/** Build the mount of a test page with some replicas by scope. */
export function testMount(
    host: ViewHost | null,
    clients: ReadonlyMap<string, ObjectReplica> = new Map(),
): ViewMount {
    return ViewMount.of({
        context: ViewContext.parse({
            installation: { id: "installation-01996ab0-0000-7000-8000-00000000f009", name: "home" },
            space: "space-01996ab0-0000-7000-8000-00000000f002",
            account: "account-01996ab0-0000-7000-8000-00000000f008",
            address: "@example",
            view: "main",
            build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            link: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            base: "",
            root: "",
            universe: "https://universe.destack.app",
            pages: "https://destack.app",
            catalogs: [],
            locale: "en",
            timeZone: "UTC",
            user: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000001",
            ),
        }),
        clients: () => clients,
        signal: new AbortController().signal,
        open: unreached,
        host,
    });
}
