import { LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { PackagePath } from "@destack/package/file";
import { schema } from "@destack/schema";
import { ViewError } from "../error/error.ts";

/** A static view's routes: the paths of its pages, its not-found page and its endpoints. */
export interface RouteTable {
    /** The paths prerendered below the view's base. */
    readonly paths: readonly string[];
    /** The path rendering the not-found page, none when absent. */
    readonly notFound?: string;
    /** The paths of its endpoints. */
    readonly endpoints: readonly string[];
}

/** One route of a static site: its URL, its file and what it answers. */
export const SiteRoute = schema.object({
    /** The route's URL on the site's origin. */
    url: schema.string(),
    /** The file it publishes below the view's pages directory. */
    path: PackagePath,
    /** What it answers: a page of HTML, the not-found page, or an endpoint's file. */
    kind: schema.enum(["page", "missing", "endpoint"]),
    /** The locale it renders in: the source one at the path, any other below `/<locale>`. */
    locale: LocaleTag,
});
/** One route of a static site. */
export type SiteRoute = schema.Infer<typeof SiteRoute>;

/** How a site answers a path: with the file at a path, or by sending the visitor where it moved. */
export type SiteAnswer<File> =
    | {
          /** The path serves a file. */
          readonly kind: "file";
          /** The file's path below the site. */
          readonly path: string;
          /** The file. */
          readonly file: File;
      }
    | {
          /** The path moved. */
          readonly kind: "redirect";
          /** The path it moved to. */
          readonly path: string;
      };

/** A static site by its files, answering paths as Cloudflare's auto-trailing-slash does. */
export class Site<File> {
    /** Find the site's file at a path below it, none when absent. */
    readonly find: (path: string) => File | undefined;

    /** Answer paths over the files a site finds. */
    constructor(find: (path: string) => File | undefined) {
        this.find = find;
    }

    /** Plan each route's request and file per locale, refusing uncanonical or duplicate paths. */
    static routes(origin: string, table: RouteTable, locales: readonly LocaleTag[]): SiteRoute[] {
        // list the pages and the not-found page in the source locale and each other one
        const site = new URL(origin);
        const pages = [
            ...table.paths.map((path) => ({ path, kind: "page" as const })),
            ...(table.notFound === undefined
                ? []
                : [{ path: table.notFound, kind: "missing" as const }]),
        ];
        const localized = [SOURCE_LOCALE, ...locales.filter((each) => each !== SOURCE_LOCALE)];
        const planned = [
            ...localized.flatMap((locale) => pages.map((page) => ({ ...page, locale }))),
            ...table.endpoints.map((path) => ({
                path,
                kind: "endpoint" as const,
                locale: SOURCE_LOCALE,
            })),
        ];

        // require a canonical path on the site's origin for each
        const routes = planned.map(({ path, kind, locale }) => {
            // refuse a path that is not canonical on the site's origin
            const url = new URL(path, site);
            if (url.origin !== site.origin || url.pathname !== path || url.search || url.hash) {
                throw ViewError.of(
                    "ROUTE_INVALID",
                    `path '${path}' is invalid: must be a canonical URL path`,
                );
            }

            // place a route of another locale below its tag
            const prefix = locale === SOURCE_LOCALE ? "" : `/${locale}`;
            const prefixed = new URL(`${prefix}${path}`, site);

            return {
                url: prefixed.href,
                path: Site.#file(prefixed.pathname, kind, locale),
                kind,
                locale,
            };
        });

        // refuse two routes writing one file
        if (new Set(routes.map((route) => route.path)).size !== routes.length) {
            throw ViewError.of(
                "PAGE_INVALID",
                "prerender route set is invalid: the routes produce duplicate files",
            );
        }

        return routes;
    }

    /** Resolve a path: the file serving it, or the path it moved to. */
    resolve(pathname: string): SiteAnswer<File> | undefined {
        // send a page's file to its canonical path
        if (pathname.endsWith("/index.html") && this.find(pathname) !== undefined) {
            return { kind: "redirect", path: pathname.slice(0, -"index.html".length) };
        } else if (pathname.endsWith(".html") && this.find(pathname) !== undefined) {
            return { kind: "redirect", path: pathname.slice(0, -".html".length) };
        }

        // serve a directory's index, else send a page's directory path to its name
        const trimmed = pathname.replace(/\/$/u, "");
        const indexPath = `${trimmed}/index.html`;
        const index = this.find(indexPath);
        if (pathname.endsWith("/")) {
            if (index !== undefined) {
                return { kind: "file", path: indexPath, file: index };
            } else if (trimmed !== "" && this.find(`${trimmed}.html`) !== undefined) {
                return { kind: "redirect", path: trimmed };
            }

            return undefined;
        }

        // serve an asset or a page by its name, else send a directory's name to its path
        const asset = this.find(pathname);
        const page = this.find(`${pathname}.html`);
        if (asset !== undefined) {
            return { kind: "file", path: pathname, file: asset };
        } else if (page !== undefined) {
            return { kind: "file", path: `${pathname}.html`, file: page };
        } else if (index !== undefined) {
            return { kind: "redirect", path: `${pathname}/` };
        }

        return undefined;
    }

    /** Name a route's file below the view's pages directory, in its locale. */
    static #file(route: string, kind: SiteRoute["kind"], locale: LocaleTag): string {
        // name the not-found page, below its locale's tag for another locale
        if (kind === "missing") {
            return locale === SOURCE_LOCALE ? "404.html" : `${locale}/404.html`;
        }
        // name an endpoint's file by its path
        else if (kind === "endpoint") {
            return PackagePath.parse(decodeURIComponent(route).replace(/^\//u, ""));
        }
        // name a page's index
        else {
            const directory = decodeURIComponent(route).replace(/^\/|\/$/gu, "");

            return PackagePath.parse(`${directory}/index.html`.replace(/^\//u, ""));
        }
    }
}
