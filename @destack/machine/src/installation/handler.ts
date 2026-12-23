import { present } from "@destack/schema";
import { SessionRequest } from "@destack/object";
import type { MountFetch } from "@destack/object/server";
import { Subject } from "@destack/sync";
import { InstallationError } from "@destack/installation/error";

/** Answer an installation's handler session through its isolate, one request a POST. */
export const handlerMount: MountFetch = async (request, admitted, _context, store) => {
    // find the calling installation's isolate
    const caller = present(admitted, "the installation the handler mount admits");
    const isolate = store.isolates.find((each) => Subject.same(each.subject, caller.subject));
    if (isolate === undefined) {
        throw InstallationError.of(
            "HANDLERS_DENIED",
            "session is forbidden: only installations with handlers in this store can open sessions",
        );
    }

    // answer the session's request
    const asked = SessionRequest.parse(await request.json());

    return Response.json(await isolate.answer(asked));
};
