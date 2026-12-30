import accountPackage from "@destack/account/package";
import bridgePackage from "@destack/bridge/package";
import connectionPackage from "@destack/connection/package";
import financePackage from "@destack/finance/package";
import forgePackage from "@destack/forge/package";
import { database } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import messagePackage from "@destack/message/package";
import notificationPackage from "@destack/notification/package";
import { ObjectType, type Package } from "@destack/object";
import objectPackage from "@destack/object/package";
import observabilityPackage from "@destack/observability/package";
import registryPackage from "@destack/registry/package";
import relayPackage from "@destack/relay/package";
import settingPackage from "@destack/setting/package";
import { expect, test } from "@destack/test";
import updatePackage from "@destack/update/package";
import vaultPackage from "@destack/vault/package";
import workflowPackage from "@destack/workflow/package";

/** The packages a machine ships. */
const PACKAGES: readonly Package[] = [
    accountPackage,
    bridgePackage,
    connectionPackage,
    financePackage,
    forgePackage,
    installationPackage,
    messagePackage,
    notificationPackage,
    objectPackage,
    observabilityPackage,
    registryPackage,
    relayPackage,
    settingPackage,
    updatePackage,
    vaultPackage,
    workflowPackage,
];

test("list elevated methods by scope", () => {
    // read every method whose permission requires a recent sign-in
    const declared = PACKAGES.flatMap(({ objects }) => Object.values(objects));
    const objects: readonly ObjectType[] = [
        ...declared.filter((each) => each instanceof ObjectType),
        database,
    ];
    const methods = objects.flatMap((object) => {
        const { elevated = {}, scopes = [] } = object.policy.definition;
        const scope = scopes.map(({ type }) => type).join(" or ") || "universe";

        return Object.entries(object.methods).flatMap(([name, { permission, mutates }]) =>
            permission !== undefined && permission in elevated
                ? [[scope, `${object.name}.${name}`, mutates ? "mutation" : "query"].join(" ")]
                : [],
        );
    });

    expect(methods).toEqual([
        "universe user.delete mutation",
        "universe user.restore mutation",
        "universe user.purge mutation",
        "universe user.suspend mutation",
        "universe user.resume mutation",
        "user factor.delete mutation",
        "user or account client.issue mutation",
        "universe organization.delete mutation",
        "universe organization.restore mutation",
        "universe organization.purge mutation",
        "user or organization account.delete mutation",
        "user or organization account.restore mutation",
        "user or organization account.purge mutation",
        "account space.delete mutation",
        "space installation.purge mutation",
        "space transfer.create mutation",
        "space backup.import mutation",
        "space backup.delete mutation",
        "space backup.export query",
        "space backup.restore mutation",
        "space backup.expire mutation",
        "space database.purge mutation",
        "space database.detach mutation",
        "space database.attach mutation",
    ]);
});
