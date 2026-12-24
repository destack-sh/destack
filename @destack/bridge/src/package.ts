import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { BridgeError } from "./error/error.ts";
import { source, sourceRecord } from "./object/index.ts";

/** The capability through which sources reach the providers of what people follow. */
const FOLLOW_CAPABILITY = "follow";

/** The handle spaces serve sources through. */
export default definePackage({
    title: t.context("title")`Bridges`,
    description: t`Follow calendars, contacts and other records of external providers.`,
    icon: "app/connection",
    color: "cyan",
    objects: [source, sourceRecord],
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
