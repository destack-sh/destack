import { defineHandler } from "@destack/object";
import { AccountError } from "../error/error.ts";
import { machine } from "./machine.ts";

/** Record what a machine reports, and that it leaves. */
export default defineHandler(machine, {
    leave: (call) => call.update({ lastSeenAt: call.now }),
    report: (call) => {
        // refuse a host for a managed machine, and require one of a self-hosted machine
        const { input } = call;
        const isSelf = call.target.kind === "self";
        if (input.host !== null && !isSelf) {
            throw AccountError.of(
                "HOST_REPORT_INVALID",
                "host report is invalid: a managed machine reports no host",
            );
        } else if (input.host === null && isSelf) {
            throw AccountError.of(
                "HOST_REQUIRED",
                "host is required: a self-hosted machine reports its host",
            );
        }

        return call.update({
            version: input.version,
            runtimes: input.runtimes,
            osVersion: input.osVersion,
            update: input.update,
            ...(input.host === null ? {} : input.host),
        });
    },
});
