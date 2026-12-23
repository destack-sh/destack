import { schema } from "@destack/schema";

/** A page's bearer session at its origin, null for a cookie. */
export const PageSession = Object.assign(schema.string().min(1).nullable(), {
    /** Add a page's session to a request, if any. */
    authorize(session: PageSession, request: Request): Request {
        // leave the cookie to the browser
        if (session === null) {
            return request;
        }

        // send the session as bearer
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${session}`);

        return new Request(request, { headers });
    },
});
/** A page's bearer session at its origin, null for a cookie. */
export type PageSession = schema.Infer<typeof PageSession>;
