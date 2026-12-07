import { expect, test } from "@destack/test";
import { type Caller } from "../context/index.ts";
import { principal } from "../declare/index.ts";
import { schema } from "@destack/schema";
import { Exchange } from "./exchange.ts";

/** A person the installation acts for. */
const person = principal.user.reference("universe", "user-ada");
/** The installation acting for the person. */
const installation = principal.installation.reference("space-home", "installation-notes");
/** An anonymous visitor the installation serves. */
const anyone = principal.anonymous.reference("universe", "visitor-1");
/** The session the person signed in with. */
const session = schema.identifier("session").parse("session-019a0000-0000-7000-8000-000000000002");
/** The grant the installation acts under. */
const grant = {
    id: schema.identifier("grant").parse("grant-019a0000-0000-7000-8000-000000000001"),
    scope: person.id,
    permissions: [],
};

test("ask the egress to act", () => {
    // read the contexts of a person's call, a delegated call, an installation's call and none
    const contexts = {
        person: Exchange.of(called({ subject: person })),
        session: Exchange.of(called({ subject: person }), { id: session }),
        token: Exchange.of(called({ subject: person }), { id: "token-1" }),
        delegated: Exchange.of(
            called({ subject: person, actors: [installation], grants: [grant] }),
        ),
        installation: Exchange.of(called({ subject: installation })),
        anyone: Exchange.of(called({ subject: anyone })),
        outside: Exchange.of(undefined),
    };

    // write the header and read it back as the egress does
    const asked = Exchange.ask(contexts.delegated);
    const read = Exchange.asking(new Request("https://egress.test", { headers: asked }));

    expect({ contexts, asked, read, none: Exchange.ask(contexts.installation) }).toEqual({
        contexts: {
            person: { subject: person, grants: [] },
            session: { subject: person, grants: [], credential: session },
            token: { subject: person, grants: [] },
            delegated: { subject: person, grants: [grant.id] },
            installation: undefined,
            anyone: { subject: anyone, grants: [] },
            outside: undefined,
        },
        asked: { [Exchange.header]: JSON.stringify({ subject: person, grants: [grant.id] }) },
        read: { subject: person, grants: [grant.id] },
        none: {},
    });
    expect(malformed).toThrow(
        `header '${Exchange.header}' is invalid: must be a token exchange header`,
    );
});

test("ask the egress to open a socket as a subject", () => {
    // offer the exchange beside a bearer token, as a socket's opening sends no other header
    const delegated = { subject: person, grants: [grant.id] };
    const headers = new Headers({
        "sec-websocket-protocol": `destack.bearer.dG9rZW4, ${Exchange.protocol(delegated)}`,
    });
    const read = Exchange.asking(new Request("wss://egress.test", { headers }));

    // take the exchange off, keeping the bearer token for the egress to verify
    Exchange.remove(headers);

    expect({ read, offered: headers.get("sec-websocket-protocol") }).toEqual({
        read: delegated,
        offered: "destack.bearer.dG9rZW4",
    });
});

/** Build a served caller without groups or contacts. */
function called(
    caller: Pick<Caller, "subject"> & Partial<Pick<Caller, "actors" | "grants">>,
): Caller {
    return { actors: [], groups: [], contacts: [], grants: [], ...caller };
}

/** Read a header that is not JSON. */
function malformed() {
    return Exchange.asking(
        new Request("https://egress.test", { headers: { [Exchange.header]: "ada" } }),
    );
}
