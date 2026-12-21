import { bucket } from "../object/bucket.ts";
import { database, databaseState } from "../object/database.ts";
import { dependency } from "../object/dependency.ts";
import { gitStorage } from "../object/git.ts";
import { mail } from "../object/mail.ts";
import accountPackage from "@destack/account/package";
import registryPackage from "@destack/registry/package";

/** The resource types and state types the stack provisions beside its package's objects. */
export const PROVISIONED = { database, databaseState, bucket, dependency, mail, git: gitStorage };

/** The types the kernel declares beside its packages', which packages implement or provision. */
export const KERNEL_TYPES = [
    ...Object.values(PROVISIONED),
    ...Object.values(registryPackage.objects),
];

/** The types every space knows beside those it serves: the account's and the kernel's. */
export const KNOWN_TYPES = [...Object.values(accountPackage.objects), ...KERNEL_TYPES];
