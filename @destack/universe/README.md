# @destack/universe

Run a universe: the account, object, setting and universe packages over one store at one origin.

## Overview

`@destack/universe` is a universe's server: the account, object, setting and universe packages over one database.
You start a universe, serve requests at its origin, and apply its definition.

1. **Definitions**: declare a universe's regions and platform organization as a `UniverseDefinition`.
2. **Servers**: start a `Universe` with its `UniverseOptions`, and serve requests (including `/mcp` and `/mcp/readonly`) at its origin.

For example, this is how you start a universe, serve a request, and wait for its background work.

```ts
import { Universe, type UniverseOptions } from "@destack/universe";

/** Serve one request at a universe's origin, then wait until its controllers idle. */
export async function serve(options: UniverseOptions, request: Request): Promise<Response> {
    // migrate the database and start the packages
    await using universe = await Universe.start(options);

    // serve the request, then wait for idle
    const response = await universe.fetch(request);
    await universe.idle();

    return response;
}
```

## Reference

### Definitions

A universe declares its `regions` and its `platform`, each region with a relay and countries.

```ts
import type { UniverseDefinition } from "@destack/universe";

/** Declare a universe with one European region. */
export function europeOnly(platform: UniverseDefinition["platform"]): UniverseDefinition {
    return {
        regions: [
            {
                code: "eu",
                name: "Europe",
                relay: "https://relay.eu.example.com",
                countries: ["AT", "DE"],
            },
        ],
        platform,
    };
}
```

A definition has these fields, which the `apply` workflow applies at start.

| Field                                          | What it is                                                                                         |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `regions`                                      | each region's `code`, `name`, `relay` URL and `countries`                                          |
| `platform.name`, `handle`                      | the organization's display name and the handle of its account                                      |
| `platform.regionId`                            | the region the organization stores its data in                                                     |
| `platform.operator`                            | the email of the operator, invited as the organization's owner                                     |
| `platform.reserved`, `transfers`, `publishers` | the handles it reserves, transfers to accounts, and publishes under                                |
| `platform.clients`                             | the CI workflows publishing its releases, by OIDC issuer and subject                               |
| `platform.domains`                             | the domains the organization owns                                                                  |
| `platform.homes`, `stacks`                     | the stack of the platform's home in each region, and the stacks new homes and spaces are born with |
| `platform.hostnames`                           | the hostnames the organization's account serves its homes' routes on                               |
| `platform.machines`                            | the managed machines serving the regions                                                           |

### Servers

`Universe.start(options)` migrates the database, starts the packages, and applies the definition.

```ts
import type { Universe } from "@destack/universe";

/** Wait until every controller is idle. */
export async function settle(universe: Universe) {
    await universe.idle();
}
```

`Universe.idle(deadline)` also stops waiting at a time on the universe's clock.
`Universe.fetch(request)` routes `/oauth` to the issuer, app links to their installation, repository links to their registry, and the rest to mounts.

```ts excerpt src/universe/universe.ts
/** What a host runs a universe with. */
export interface UniverseOptions {
    /** The universe's definition. */
    readonly definition: UniverseDefinition;
    /** The universe's address, below whose origin each package serves at its mount. */
    readonly origin: UniverseOrigin;
    /** The migrated account database. */
    readonly database: DatabaseConnection;
    /** The universe's root keys, which store its identity keys and derive its secrets. */
    readonly keyring: Keyring;
    /** The key the journals fingerprint sensitive inputs under. */
    readonly callKey: CallKey;
    /** Mail a sign-in code. */
    readonly mailCode: (code: SignInCode) => Promise<void>;
    /** The applications at the providers people sign in through, none where the host has none. */
    readonly providers: BetterAuthAuthenticatorOptions["providers"];
    /** The storage of the universe's blobs, which its rows and call events reference. */
    readonly blobs: BlobStorage;
    /** The proxy and address headers the host's ingress sets. */
    readonly ipAddress: BetterAuthAuthenticatorOptions["ipAddress"];
    /** The clock the universe runs at, and the network it sends to other origins through. */
    readonly environment: Environment;
    /** The wake-up of a host that evicts the universe between requests. */
    readonly alarm?: Alarm;
    /** Report a failure that no caller receives. */
    readonly report: (error: unknown) => void;
    /** The releases the universe's distribution has, which it opens before any forge's. */
    readonly distribution: readonly PackageRelease[];
    /** The builds of the distribution's releases. */
    readonly layer: BuildLayer;
}
```

## Examples

### Test with a universe

`TestUniverse.open(options)` starts a universe with mail and storage in memory, and signs people up.

```ts
import { Account, Placement } from "@destack/account/object";
import { TestUniverse } from "@destack/universe/test";
import { expect, test } from "@destack/test";

test("place a person's home", async () => {
    // start a universe and its machine, and sign a person up
    await using universe = await TestUniverse.open();
    const ada = await universe.signIn("ada@example.test");
    const machine = await universe.machine();
    await universe.simulation.idle();

    // read where the person's home is placed
    const home = Account.home(ada.account);
    const [placed] = await Placement.find(machine.directory.snapshot, [home]);

    expect(placed).toEqual({ space: home, scope: ada.account, machine: machine.id, epoch: 1 });
});
```

`TestUniverse.world` reads what a later test needs to restore the same universe.

```ts excerpt src/test/universe.ts
export class TestUniverse implements AsyncDisposable {
    /** Start a universe over a database of the project's target, mail and storage in memory. */
    static async open(options: TestUniverseOptions = {}): Promise<TestUniverse>;
    /** Sign a person up or in with a mailed code, like a native client, on a new client. */
    async signIn(email: string): Promise<TestPerson>;
    /** Sign the operator in as an owner of the platform organization, accepting its invitation. */
    async operator(): Promise<TestPerson>;
    /** Step a person up with their authenticator in a browser on a new client, by RFC 9470. */
    async elevate(person: TestPerson): Promise<TestPerson>;
    /** Open a region's managed machine following the directory, from a world when restored. */
    async machine(
        code: RegionCode = TEST_REGION,
        restored: Pick<Parameters<typeof TestMachine.open>[0], "storage" | "world"> = {},
    ): Promise<TestMachine>;
    /** Enroll a machine of an account as a person, self-hosted by default, relayed at an origin. */
    async enroll(
        person: TestPerson,
        accountId: Identifier<"account">,
        origin: string,
        declared: MachineDeclaration = SELF_MACHINE,
    ): Promise<TestMachine>;
    /** Declare an account's managed machine at its origin, like the platform. */
    async declare(
        accountId: Identifier<"account">,
        origin: string,
        declared: CloudDeclaration = { region: TEST_REGION, ...TEST_LOCATION },
    ): Promise<TestMachine>;
    /** Grant an account a feature by an active subscription in the universe's replica. */
    async grant(accountId: Identifier<"account">, granted: FeatureGrant): Promise<void>;
    /** Set where an account's metered usage of a feature stands in finance's replica. */
    async quota(
        account: AccountReference,
        terms: Pick<Quota, "packageId" | "feature" | "limit" | "state">,
    ): Promise<void>;
    /** Read the universe's keys and its people's sign-ins, to restore the universe later. */
    async world(): Promise<UniverseWorld>;
}
```
