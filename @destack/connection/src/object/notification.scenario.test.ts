import { Account } from "@destack/account/object";
import { testBuild } from "@destack/object/test";
import { testHost } from "@destack/test/host";
import { notice, notification } from "@destack/notification/object";
import { TestNotification } from "@destack/notification/test";
import { TestPackage, TestSpace, CONNECTION, VAULT } from "@destack/machine/test";
import { mailConnector } from "@destack/email/transport";
import { TestMailTransport } from "@destack/email/test";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import connectionPackage from "../package.ts";
import { connection, Connection } from "./connection.ts";
import { integration } from "./integration.ts";
import { accountExpired } from "./notification.ts";

/** The provider of the account. */
const PROVIDER = "https://provider.test";

/** The redirect URI of the integration. */
const REDIRECT = "https://app.test/connect";

/** The lifetime of a token in minutes. */
const LIFETIME = 60;

test("tell once of an expired account", async () => {
    // serve a provider without identities that grants, fails or refuses tokens
    const mails = new TestMailTransport();
    const connections = {
        ...CONNECTION,
        build: await testBuild(connectionPackage, testHost().crypto, {
            declared: [
                {
                    kind: "notification",
                    kindPackageId: notification.package.id,
                    name: accountExpired.name,
                    description: accountExpired.describe(),
                },
            ],
        }),
    };
    const packages = [connections, ...(await TestNotification.packages(testHost().crypto))];
    const company = await TestSpace.open({
        ...TestPackage.options([VAULT, ...packages]),
        connectors: [mailConnector("test", mails)],
    });
    const { simulation } = company;
    const provider = { answer: "grant" };
    simulation.network.server("provider").http({
        hostname: "provider.test",
        port: 443,
        fetch: () => {
            if (provider.answer === "fail") {
                return new Response(null, { status: 503 });
            } else if (provider.answer === "refuse") {
                return Response.json({ error: "invalid_grant" }, { status: 400 });
            }

            return Response.json({
                access_token: "access",
                refresh_token: "refresh",
                token_type: "Bearer",
                expires_in: LIFETIME * 60,
            });
        },
    });

    // install connections with their notification in ada's home
    const ada = await company.universe.signIn("ada@example.org");
    const personal = Account.personal(ada.id);
    const home = await company.home(personal, ada);
    for (const installed of packages) {
        await home.install(installed.build);
    }
    const scope = Account.home(personal);
    const own = home.person(ada).client(connectionPackage);
    const registered = await own.integration.create({
        scope,
        title: "Example",
        issuer: { kind: "server", url: PROVIDER },
        endpoints: {
            authorization: `${PROVIDER}/authorize`,
            token: `${PROVIDER}/token`,
            isIssuerReturned: false,
        },
        clientId: "client-1",
        authentication: "none",
        redirectUris: [REDIRECT],
        resources: [PROVIDER],
    });

    // connect an account, and sign in to it
    const { id } = await own.connection.create({
        scope,
        name: "ada@provider.test",
        definitionPackageId: connection.package.id,
        definitionVersion: connection.package.version,
        definitionName: "account",
        spec: { resource: PROVIDER, scopes: [], protocol: { kind: "authorization-code" } },
        integration: integration.reference(scope, registered.id),
    });
    const signIn = async () => {
        provider.answer = "grant";
        const { url } = await own.connection.authorize({ scope, id, redirectUri: REDIRECT });
        const state = present(new URL(url).searchParams.get("state"), "the state");
        await own.connection.complete({ scope, id, parameters: { code: "code-1", state } });
        await home.settle();
    };
    const wait = async (minutes: number) => {
        await simulation.jump(simulation.clock.now() + minutes * 60_000);
        await simulation.idle();
        await home.settle();
    };

    // read the account's state, its notices with their actors, and the emails so far
    const read = async () => {
        const row = await own.connection.get({ scope, id });
        const notices = await home.database.select().from(notice.table);

        return {
            reason: Connection.authorization(row)?.reason,
            isExpired: row.expiredAt !== null,
            notices: notices.map(({ change, title, actorId }) => [change.title, title, actorId]),
            emails: mails.sent.map(({ to, subject }) => [to, subject]),
        };
    };

    // fail the refresh, then refuse it
    await signIn();
    const working = await read();
    provider.answer = "fail";
    await wait(LIFETIME);
    const failing = await read();
    provider.answer = "refuse";
    await wait(LIFETIME);
    const refused = await read();
    await wait(24 * 60);
    const later = await read();

    // sign in again
    await signIn();
    const again = await read();
    const told = [["Example", "Sign in again", null]];
    const emails = [["ada@example.org", "Example · Sign in again"]];
    expect({ working, failing, refused, later, again }).toEqual({
        working: { reason: "Synced", isExpired: false, notices: [], emails: [] },
        failing: { reason: "Failing", isExpired: false, notices: [], emails: [] },
        refused: { reason: "Expired", isExpired: true, notices: told, emails: [] },
        later: { reason: "Expired", isExpired: true, notices: told, emails },
        again: { reason: "Synced", isExpired: false, notices: [], emails },
    });
});
