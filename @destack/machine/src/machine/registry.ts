import type { ObjectType } from "@destack/object";
import { RegistryError } from "@destack/registry/error";
import type { Identifier } from "@destack/schema";
import type { Machine } from "./machine.ts";
import { Account } from "@destack/account/object";

/** Find the home of the account claiming an object, such as a package, as a machine. */
export async function findOwnerHome(
    machine: Pick<Machine, "directory">,
    type: ObjectType,
    id: string,
): Promise<Identifier<"space">> {
    // find the claiming account, refusing an unclaimed object
    const account = await machine.directory.owner(type, id);
    if (account === undefined) {
        throw RegistryError.of(
            "PUBLISHER_NOT_FOUND",
            `publisher of ${type.name} '${id}' not found`,
        );
    }

    return Account.home(account);
}
