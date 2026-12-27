import type { Table } from "@destack/db";
import { type ObjectType, type Package, tablesOf } from "@destack/object";
import settingPackage from "@destack/setting/package";
import workflowPackage from "@destack/workflow/package";
import {
    account,
    agent,
    assignment,
    client,
    group,
    hostname,
    key,
    machine,
    placement,
    space,
    spaceSession,
    user,
} from "@destack/account/object";
import registryPackage from "@destack/registry/package";
import { PROVISIONED } from "./kernel.ts";
import objectPackage from "@destack/object/package";
import installationPackage from "../package.ts";

/** The account package's rows every space's database replicates. */
export const spaceReplicated: readonly Table[] = [
    user.table,
    group.table,
    agent.table,
    client.table,
    key.table,
    account.table,
    machine.table,
    hostname.table,
    space.table,
    spaceSession.table,
    placement.table,
    assignment.table,
];

/** List a space database's tables: object, stack, settings and its host's own. */
export function spaceTables(host: {
    /** The packages the host serves in addition to the platform's. */
    readonly packages?: readonly Pick<Package, "objects" | "tables">[];
    /** The types the host follows in addition to the space's own. */
    readonly follows?: readonly ObjectType[];
    /** The host's own tables. */
    readonly tables?: readonly Table[];
}): { readonly tables: readonly Table[]; readonly replicated?: readonly Table[] } {
    return tablesOf({
        packages: [
            objectPackage,
            installationPackage,
            settingPackage,
            workflowPackage,
            { objects: PROVISIONED, tables: [] },
            registryPackage,
            ...(host.packages ?? []),
        ],
        follows: host.follows ?? [],
        tables: host.tables ?? [],
    });
}
