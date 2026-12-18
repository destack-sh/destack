import { t } from "@destack/locale";
import { principal } from "@destack/access";
import { defineMount, definePackage } from "@destack/object";
import { computer } from "./computer/device/object/index.ts";
import { checkout, DEVELOPMENT_PATH } from "./computer/checkout/index.ts";
import { MachineError } from "./error/error.ts";

/** The handle of the machine on a computer: its record and its checkouts. */
export default definePackage({
    title: t.context("title")`Machine`,
    description: t`Run a machine: serve the spaces placed on it with their modules (buckets, vaults, connections, messages, observability, audit), route their installations' calls and store their builds.`,
    icon: "app/machine",
    color: "gray",
    objects: [computer, checkout],
    // answer the machines serving a followed installation's space from its development server
    mounts: [
        defineMount({ name: "development", path: DEVELOPMENT_PATH, callers: [principal.machine] }),
    ],
    errors: MachineError,
});
