import { Account } from "@destack/account/object";
import { CONNECTION, TestSpace } from "@destack/machine/test";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { integration } from "../object/index.ts";
import connectionPackage from "../package.ts";

/** The authorization server the integration is registered at. */
const ISSUER = "https://auth.example.org";

test("find the public integration of a handle's account", async () => {
    // register a client at the home of the account 'example'
    const company = await TestSpace.open();
    const publisher = schema.identifier("account").parse(company.accountReference.id);
    const office = await company.home(publisher, company.owner);
    await office.install(CONNECTION.build);
    const { id } = await office
        .person(company.owner)
        .client(connectionPackage)
        .integration.create({
            scope: office.scope,
            issuer: { kind: "server", url: ISSUER },
            endpoints: {
                authorization: `${ISSUER}/authorize`,
                token: `${ISSUER}/token`,
                isIssuerReturned: false,
            },
            clientId: "client-1",
            authentication: "none",
            redirectUris: ["https://app.test/connect"],
            isPublic: true,
        });

    // look for it from ada's home, then at another server and for a handle that nobody has
    const ada = await company.universe.signIn("ada@example.org");
    const personal = Account.personal(ada.id);
    const home = await company.home(personal, ada);
    await home.install(CONNECTION.build);
    const own = home.person(ada).client(connectionPackage);
    const resolve = async (handle: string, issuer: string) =>
        await own.integration.resolve({ scope: Account.home(personal), handle, issuer });
    expect([
        await resolve("example", ISSUER),
        await resolve("example", "https://auth.example.com"),
        await resolve("nobody-has-this", ISSUER),
    ]).toEqual([integration.reference(office.scope, id), null, null]);
});
