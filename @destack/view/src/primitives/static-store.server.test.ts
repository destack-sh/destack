import { expect, test } from "@destack/test";
import {
    createDerivedStaticStore,
    createHydratableStaticStore,
    createStaticStore,
} from "./static-store.ts";

test("render server values", () => {
    const [store] = createStaticStore({ foo: "server" });
    const [hydratable] = createHydratableStaticStore({ foo: "server" }, () => ({ foo: "client" }));
    const derived = createDerivedStaticStore(() => ({ foo: "server" }));

    expect([{ ...store }, { ...hydratable }, { ...derived }]).toEqual([
        { foo: "server" },
        { foo: "server" },
        { foo: "server" },
    ]);
});
