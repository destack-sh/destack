import { t } from "@destack/locale";
import { defineMount, definePackage } from "@destack/object";
import { BridgeError } from "./error/error.ts";
import { source, record } from "./object/index.ts";

/** The capability to reach providers. */
const FOLLOW_CAPABILITY = "follow";

/** The handle of the bridge service in a space. */
export default definePackage({
    title: t.context("title")`Bridges`,
    description: t`Follow calendars, contacts and other records of external providers.`,
    icon: "app/connection",
    color: "cyan",
    objects: [source, record],
    mounts: [defineMount({ name: "webhooks", path: "/webhooks" })],
    capabilities: [
        {
            name: FOLLOW_CAPABILITY,
            reason: t`Read the calendars and lists you follow`,
            on: "install",
            sandbox: { network: { connect: ["*"] } },
        },
    ],
    errors: BridgeError,
});
