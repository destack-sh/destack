# @destack/universe

Run a universe: the account, object, setting and universe packages over one store at one origin.

## Overview

`@destack/universe` is a universe's server: its packages, its routes, and the workflow applying its definition.

1. **Definitions**: declare a universe's regions and platform organization as a `UniverseDefinition`.
2. **Servers**: start a `Universe` with its `UniverseOptions`, and answer requests at its origin.
3. **Testing**: run a universe over a test database with `TestUniverse`.

For example, this is how you start a universe, answer a request, and wait for its background work.

```ts
import { Universe, type UniverseOptions } from "@destack/universe";

/** Answer one request at a universe's origin, then wait until its controllers idle. */
export async function answer(options: UniverseOptions, request: Request): Promise<Response> {
    // migrate the database and start the packages
    await using universe = await Universe.start(options);

    // answer the request, then wait for idle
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

The `apply` workflow applies a definition at start.

| Field                                          | What it is                                                                                         |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `regions`                                      | each region's `code`, `name`, `relay` URL and `countries`                                          |
| `platform.name`, `handle`                      | the organization's display name and the handle of its account                                      |
| `platform.regionId`                            | the region the organization stores its data in                                                     |
| `platform.operator`                            | the email of the operator, invited as the organization's owner                                     |
| `platform.reserved`, `transfers`, `publishers` | the handles it reserves, transfers to accounts, and publishes under                                |
| `platform.clients`                             | the CI workflows publishing its releases, by OIDC issuer and subject                               |
| `platform.domains`                             | the domains the organization holds                                                                 |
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

| Option         | What it is                                                                     |
| -------------- | ------------------------------------------------------------------------------ |
| `definition`   | the `UniverseDefinition`                                                       |
| `origin`       | the universe's address: its origin, and the domains of its names               |
| `database`     | the universe's database                                                        |
| `keyring`      | the universe's root keys, which store its identity keys and derive its secrets |
| `callKey`      | the key the call journals fingerprint sensitive inputs under                   |
| `mail`         | the transport mailing sign-in codes                                            |
| `providers`    | the applications at the providers people sign in through                       |
| `events`       | the bucket with the segments of the universe's call events                     |
| `blobs`        | the storage of the universe's blobs                                            |
| `ipAddress`    | the proxy and address headers the host's ingress sets                          |
| `environment`  | the clock and network the universe runs on                                     |
| `alarm`        | the wake-up of a host that evicts the universe between requests                |
| `report`       | reports a failure the universe answers to no one                               |
| `distribution` | the releases the universe's distribution has, opened before any forge's        |
| `layer`        | the builds of the distribution's releases                                      |

### Testing

`TestUniverse.open(options)` starts a universe with mail and storage in memory, and signs people up to call packages as them.

```ts
import accountPackage from "@destack/account/package";
import { TestUniverse } from "@destack/universe/test";
import { expect, test } from "@destack/test";

test("list a new account's groups", async () => {
    // start a universe, and sign a person up
    await using universe = await TestUniverse.open();
    const ada = await universe.signIn("ada@example.test");

    // find the account's groups as that person
    const groups = await ada.client(accountPackage).group.findMany({ scope: ada.account });

    expect(Array.isArray(groups)).toBe(true);
});
```

`TestUniverse.world` lets a later test restore the same universe.

| Verb                                    | What it does                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| `TestUniverse.signIn(email)`            | signs a person up or in with a mailed code, on a new client                    |
| `TestUniverse.operator()`               | signs the operator in as an owner of the platform organization                 |
| `TestUniverse.elevate(person)`          | steps a person up with their authenticator by RFC 9470                         |
| `TestUniverse.machine(code)`            | opens a region's managed machine, following the directory                      |
| `TestUniverse.enroll(…)`, `.declare(…)` | enrolls a person's machine, or declares an account's dedicated managed machine |
| `TestUniverse.grant(…)`, `.quota(…)`    | grants an account a feature, or sets a metered quota for finance's replica     |
| `TestUniverse.upgrade(…)`               | moves a space to another stack                                                 |
| `TestUniverse.given(example, person)`   | makes an example's calls in the person's account                               |
| `TestUniverse.world()`                  | reads the universe's keys and sign-ins, to restore it later                    |
