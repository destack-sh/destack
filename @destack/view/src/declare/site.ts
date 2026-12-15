import { LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { PackagePath } from "@destack/package/file";
import { schema } from "@destack/schema";
import { ViewError } from "../error/error.ts";
import type { Site } from "./view.ts";

/** The file in a render directory listing the catalogs to render with, written by the build. */
export const CATALOG_LIST = "catalogs.json";

/** The file in a render directory listing the site's routes, written by the view's server. */
export const ROUTE_LIST = "routes.json";

/** One route of a site: its URL in one locale, and the file it renders to. */
const siteRoute = schema.object({
    /** Its URL on the site's origin. */
    url: schema.string(),
    /** The path of the file it renders to below the view's pages directory. */
    path: PackagePath,
    /** What it holds: a page of HTML, the not-found page, or an endpoint's file. */
    kind: schema.enum(["page", "missing", "endpoint"]),
    /** The locale it renders in: the source one at the path, any other below `/<locale>`. */
    locale: LocaleTag,
});

/** Where a path of a site leads: to the file at a path, or to the path it moved to. */
export type SiteResolution<File> =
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

/** One route of a site: its URL in one locale, and the file it renders to. */
export const SiteRoute = Object.assign(siteRoute, {
    /** Plan a site's routes per locale, refusing uncanonical paths and duplicate files. */
    plan(origin: string, site: Site, locales: readonly LocaleTag[]): SiteRoute[] {
        // list the pages and the not-found page in the source locale and each other one
        const base = new URL(origin);
        const pages = [
            ...site.paths.map((path) => ({ path, kind: "page" as const })),
            ...(site.notFound === undefined
                ? []
                : [{ path: site.notFound, kind: "missing" as const }]),
        ];
        const tags = [SOURCE_LOCALE, ...locales.filter((each) => each !== SOURCE_LOCALE)];
        const planned = [
            ...tags.flatMap((locale) => pages.map((page) => ({ ...page, locale }))),
            ...Object.keys(site.endpoints ?? {}).map((path) => ({
                path,
                kind: "endpoint" as const,
                locale: SOURCE_LOCALE,
            })),
        ];

        // require a canonical path on the site's origin for each
        const routes = planned.map(({ path, kind, locale }) => {
            // refuse a path that is not canonical on the site's origin
            const url = new URL(path, base);
            if (url.origin !== base.origin || url.pathname !== path || url.search || url.hash) {
                throw ViewError.of(
                    "ROUTE_INVALID",
                    `path '${path}' is invalid: must be a canonical URL path`,
                );
            }

            // place a route of another locale below its tag
            const prefix = locale === SOURCE_LOCALE ? "" : `/${locale}`;
            const prefixed = new URL(`${prefix}${path}`, base);

            return {
                url: prefixed.href,
                path: routeFile(prefixed.pathname, kind, locale),
                kind,
                locale,
            };
        });

        // refuse two routes rendering one file
        if (new Set(routes.map((route) => route.path)).size !== routes.length) {
            throw ViewError.of(
                "PAGE_INVALID",
                "site is invalid: two of its routes render one file",
            );
        }

        return routes;
    },

    /** Resolve a path over a site's rendered files as Cloudflare's auto-trailing-slash does. */
    resolve<File>(
        pathname: string,
        find: (path: string) => File | undefined,
    ): SiteResolution<File> | undefined {
        // send a page's file to its canonical path
        if (pathname.endsWith("/index.html") && find(pathname) !== undefined) {
            return { kind: "redirect", path: pathname.slice(0, -"index.html".length) };
        } else if (pathname.endsWith(".html") && find(pathname) !== undefined) {
            return { kind: "redirect", path: pathname.slice(0, -".html".length) };
        }

        // serve a directory's index, else send a page's directory path to its name
        const trimmed = pathname.replace(/\/$/u, "");
        const indexPath = `${trimmed}/index.html`;
        const index = find(indexPath);
        if (pathname.endsWith("/")) {
            if (index !== undefined) {
                return { kind: "file", path: indexPath, file: index };
            } else if (trimmed !== "" && find(`${trimmed}.html`) !== undefined) {
                return { kind: "redirect", path: trimmed };
            }

            return undefined;
        }

        // serve an asset or a page by its name, else send a directory's name to its path
        const asset = find(pathname);
        const page = find(`${pathname}.html`);
        if (asset !== undefined) {
            return { kind: "file", path: pathname, file: asset };
        } else if (page !== undefined) {
            return { kind: "file", path: `${pathname}.html`, file: page };
        } else if (index !== undefined) {
            return { kind: "redirect", path: `${pathname}/` };
        }

        return undefined;
    },
});
/** One route of a site. */
export type SiteRoute = schema.Infer<typeof siteRoute>;

/** Name a route's file below the view's pages directory, in its locale. */
function routeFile(route: string, kind: SiteRoute["kind"], locale: LocaleTag): string {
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
