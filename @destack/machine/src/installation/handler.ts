import { present } from "@destack/schema";
import { StoreRequest } from "@destack/object";
import type { MountFetch } from "@destack/object/server";

/** Answer a handler of the calling installation in its session, one request a POST. */
export const handlerMount: MountFetch = async (request, admitted, _context, store) => {
    const caller = present(admitted, "the installation the handler mount admits");
    const asked = StoreRequest.parse(await request.json());

    return Response.json(await store.handlerHost.answer(caller.subject, asked));
};
