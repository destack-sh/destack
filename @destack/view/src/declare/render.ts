import { ExchangeSubject } from "@destack/access/token";
import { schema } from "@destack/schema";
import { ViewContext } from "./context.ts";

/**
 * The longest a page's server render runs before it fails, in milliseconds.
 *
 * A render reads in-process replicas of the visitor's scopes, which open and sync in milliseconds.
 * 5 s is three orders above that and half of Bun's 10 s idle timeout, so the failure is ours.
 */
export const RENDER_DEADLINE = 5000;

/** What a page's head links: its entry, stylesheets, preloads, telemetry endpoint and context. */
export const PageHead = schema.object({
    /** The module the page loads. */
    script: schema.string().min(1),
    /** The stylesheets the page links, in order. */
    stylesheets: schema.array(schema.string()).readonly(),
    /** The modules the page preloads beside its entry. */
    preloads: schema.array(schema.string()).readonly(),
    /** The path the origin serving the page takes its telemetry at, absent where it takes none. */
    telemetry: schema.string().exactOptional(),
    /** What the host gives a client view, absent on a static page. */
    context: ViewContext.exactOptional(),
});
/** What a page's head links. */
export type PageHead = schema.Infer<typeof PageHead>;

/** What a host asks its view workload for: a view's page at its address, as the view renders. */
export const RenderRequest = schema.discriminatedUnion("mode", [
    schema.object({
        /** A client view's page, rendered as its visitor. */
        mode: schema.literal("client"),
        /** The view's name in its package. */
        view: schema.string().min(1),
        /** The page's address, which the view's router reads. */
        url: schema.url(),
        /** What the page's head links beside its context. */
        head: PageHead.omit({ context: true }),
        /** What the host gives the view. */
        context: ViewContext,
        /** Whom the render reads as: a person under their grant in their session, or anyone. */
        visitor: ExchangeSubject,
    }),
    schema.object({
        /** A static view's page, rendered as its build prerenders it. */
        mode: schema.literal("static"),
        /** The view's name in its package. */
        view: schema.string().min(1),
        /** The page's address, whose path the view's site answers. */
        url: schema.url(),
        /** What the page's head links. */
        head: PageHead.omit({ context: true }),
    }),
]);
/** What a host asks its view workload for. */
export type RenderRequest = schema.Infer<typeof RenderRequest>;
