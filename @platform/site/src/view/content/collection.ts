import type { ElementContent, Root } from "hast";
import type { ImageMetadata } from "@destack/view/media";
import {
    type ContentAsset,
    headingsFor,
    type MarkdownContext,
    parseFrontmatter,
    renderMarkdown,
    requireString,
} from "./markdown/markdown.ts";

/** A post's directory: a two-digit order and its public name. */
const POST_DIRECTORY_PATTERN = /^\d{2}-([a-z0-9]+(?:-[a-z0-9]+)*)$/u;

/** The directory of the posts, below the package. */
const POSTS = "/content/blog";

/** The directory of the policies, below the package. */
const POLICIES = "/content/legal";

/** The file that tells an agent how to set up Destack, below the package. */
const SETUP = "/content/setup.md";

/** The Markdown sources of every collection, by path below the package. */
const SOURCES: Readonly<Record<string, string>> = import.meta.glob("/content/**/*.md", {
    query: "?raw",
    import: "default",
    eager: true,
});

/** The assets the sources embed, by path: raster images as images, others as URLs. */
const ASSETS: Readonly<Record<string, ImageMetadata | string>> = import.meta.glob(
    "/content/**/*.{png,jpg,jpeg,webp,avif,gif,svg,mp4,webm,ogv}",
    { import: "default", eager: true },
);

/** A page's rendered body. */
export type RenderedContent = {
    /** The body's tree, as remark and rehype built it from its Markdown. */
    tree: Root;
};

/** One rendered post heading. */
export type TableOfContentsEntry = ReturnType<typeof headingsFor>[number];

/** One blog post. */
export type Post = {
    /** The post author. */
    author: string;
    /** The publication date. */
    date: string;
    /** The authored Markdown route. */
    markdownRoute: string;
    /** The canonical browser route. */
    route: string;
    /** The canonical post slug. */
    slug: string;
    /** The post subtitle. */
    subtitle: string;
    /** The rendered heading tree. */
    tableOfContents: readonly TableOfContentsEntry[];
    /** The plain text route. */
    textRoute: string;
    /** The post title. */
    title: string;
};

/** One of the site's policies, such as the privacy policy. */
export type Policy = {
    /** The line below the title. */
    description: string;
    /** The authored Markdown route. */
    markdownRoute: string;
    /** The canonical browser route. */
    route: string;
    /** The policy's slug, such as privacy. */
    slug: string;
    /** The rendered heading tree. */
    tableOfContents: readonly TableOfContentsEntry[];
    /** The plain text route. */
    textRoute: string;
    /** The title. */
    title: string;
};

/** A page's portable sources: its Markdown and its plain text, by route. */
export type PageSource = {
    /** The Markdown route. */
    markdownRoute: string;
    /** The plain text route. */
    textRoute: string;
    /** The Markdown. */
    markdown: string;
};

/** A page while its collection is assembled: its tree, sources and headings. */
type RenderedPage = {
    /** The canonical route. */
    route: string;
    /** The title. */
    title: string;
    /** The body's tree, its assets as placeholders. */
    tree: Root;
    /** The Markdown it renders. */
    markdown: string;
    /** The Markdown route. */
    markdownRoute: string;
    /** The plain text route. */
    textRoute: string;
    /** The assets its body embeds. */
    assets: ContentAsset[];
    /** The headings. */
    headings: ReturnType<typeof headingsFor>;
};

/** A blog post while its collection is assembled. */
type PostPage = RenderedPage & Post;

/** The files of every collection, which links and assets resolve against. */
const files = new Set([...Object.keys(SOURCES), ...Object.keys(ASSETS)]);

/** The blog posts, rendered once as the module loads on the server. */
const postPages: PostPage[] = renderArticles(readPostSources());

/** The policies, rendered once as the module loads on the server. */
const policyPages = renderArticles(readPolicySources());

/** The blog posts, newest first. */
export const posts: readonly Post[] = postPages.map((page) => ({
    author: page.author,
    date: page.date,
    markdownRoute: page.markdownRoute,
    route: page.route,
    slug: page.slug,
    subtitle: page.subtitle,
    tableOfContents: page.tableOfContents,
    textRoute: page.textRoute,
    title: page.title,
}));

/** The blog posts' rendered bodies, by slug. */
export const postContent: ReadonlyMap<string, RenderedContent> = new Map(
    postPages.map((page) => [page.slug, { tree: publish(page) }]),
);

/** The policies, in path order. */
export const policies: readonly Policy[] = policyPages.map((page) => ({
    description: page.description,
    markdownRoute: page.markdownRoute,
    route: page.route,
    slug: page.slug,
    tableOfContents: page.tableOfContents,
    textRoute: page.textRoute,
    title: page.title,
}));

/** The policies' rendered bodies, by slug. */
export const policyContent: ReadonlyMap<string, RenderedContent> = new Map(
    policyPages.map((page) => [page.slug, { tree: publish(page) }]),
);

/** The Markdown that tells an agent how to set up Destack. */
export const setup = present(SOURCES[SETUP], SETUP);

/** The Markdown and text sources of every page. */
export const pageSources: readonly PageSource[] = [...postPages, ...policyPages].map((page) => ({
    markdownRoute: page.markdownRoute,
    textRoute: page.textRoute,
    markdown: page.markdown,
}));

/** Require a value the collection assembled. */
function present<Value>(value: Value | undefined, route: string): Value {
    if (value === undefined) {
        throw new Error(`page '${route}' is invalid: incomplete`);
    }

    return value;
}

/** Give a page's tree its assets: each image's files and each other asset's URL. */
function publish(page: RenderedPage): Root {
    // attach each image figure's image, and each animation's poster frame
    const tree = structuredClone(page.tree);
    const images = new Map(
        page.assets.flatMap((asset) => {
            const loaded = ASSETS[asset.path];

            return typeof loaded === "object" ? [[asset.placeholder, loaded] as const] : [];
        }),
    );
    attachImages(tree, images);

    // replace every placeholder with its asset's URL
    const urls = new Map(
        page.assets.map((asset) => {
            const loaded = present(ASSETS[asset.path], asset.path);

            return [asset.placeholder, typeof loaded === "object" ? loaded.src : loaded] as const;
        }),
    );
    replacePlaceholders(tree, urls);

    return tree;
}

/** Replace the asset placeholders in a tree's text and properties with their URLs. */
function replacePlaceholders(node: Root | ElementContent, urls: ReadonlyMap<string, string>): void {
    // replace them in an element's text properties and in text
    const replace = (text: string) =>
        [...urls].reduce((each, [placeholder, url]) => each.replaceAll(placeholder, url), text);
    if (node.type === "element") {
        for (const [key, value] of Object.entries(node.properties)) {
            if (typeof value === "string") {
                node.properties[key] = replace(value);
            }
        }
    } else if (node.type === "text") {
        node.value = replace(node.value);
    }

    // descend into the children
    for (const child of "children" in node ? node.children : []) {
        if (child.type !== "doctype") {
            replacePlaceholders(child, urls);
        }
    }
}

/** Give each image figure its image and each animation its poster frame. */
function attachImages(
    node: Root | ElementContent,
    images: ReadonlyMap<string, ImageMetadata>,
): void {
    // attach an image figure's image, or an animation's poster frame
    if (node.type === "element") {
        const kind = node.properties["dataKind"];
        const key = kind === "image" ? "dataSrc" : kind === "animation" ? "dataPoster" : undefined;
        const image = key === undefined ? undefined : images.get(String(node.properties[key]));
        if (image !== undefined) {
            node.properties["dataImage"] = JSON.stringify(image);
        }
    }

    // descend into the children
    for (const child of "children" in node ? node.children : []) {
        if (child.type !== "doctype") {
            attachImages(child, images);
        }
    }
}

/** Read the blog's posts, newest first. */
function readPostSources() {
    // read each post directory's index in path order
    const entries = Object.keys(SOURCES)
        .filter((path) => path.startsWith(`${POSTS}/`) && path.endsWith("/index.md"))
        .toSorted();
    const seen = new Set<string>();

    return entries
        .map((file) => {
            // read the slug after the number of the post's directory, refusing a repeated one
            const name = file.slice(POSTS.length + 1, -"/index.md".length);
            const slug = POST_DIRECTORY_PATTERN.exec(name)?.[1];
            if (slug === undefined) {
                throw new Error(`blog path '${file}' is invalid: must start with a number`);
            }
            if (seen.has(slug)) {
                throw new Error(`blog slug '${slug}' already exists`);
            }
            seen.add(slug);

            // require the post metadata
            const { markdown, metadata } = parseFrontmatter(present(SOURCES[file], file), file);
            requireString(metadata, "title", file);
            requireString(metadata, "subtitle", file);
            requireString(metadata, "date", file);
            requireString(metadata, "author", file);

            return {
                author: metadata.author,
                date: metadata.date,
                file,
                headings: headingsFor(markdown),
                markdown,
                markdownRoute: `/blog/${slug}.md`,
                route: `/blog/${slug}/`,
                slug,
                subtitle: metadata.subtitle,
                textRoute: `/blog/${slug}.txt`,
                title: metadata.title,
            };
        })
        .toSorted(
            (left, right) =>
                right.date.localeCompare(left.date) || left.title.localeCompare(right.title),
        );
}

/** Read the policies, one Markdown file each, in path order. */
function readPolicySources() {
    // read each policy in path order
    const entries = Object.keys(SOURCES)
        .filter((path) => path.startsWith(`${POLICIES}/`))
        .toSorted();

    return entries.map((file) => {
        // require the policy's metadata, its slug the file's name
        const slug = file.slice(POLICIES.length + 1, -".md".length);
        const { markdown, metadata } = parseFrontmatter(present(SOURCES[file], file), file);
        requireString(metadata, "title", file);
        requireString(metadata, "description", file);

        return {
            description: metadata.description,
            file,
            headings: headingsFor(markdown),
            markdown,
            markdownRoute: `/legal/${slug}.md`,
            route: `/legal/${slug}/`,
            slug,
            textRoute: `/legal/${slug}.txt`,
            title: metadata.title,
        };
    });
}

/** Render a collection's articles against all its articles' routes and headings. */
function renderArticles<
    Source extends {
        readonly file: string;
        readonly route: string;
        readonly slug: string;
        readonly markdown: string;
        readonly headings: ReturnType<typeof headingsFor>;
    },
>(sources: readonly Source[]) {
    const sourceRoutes = routesOf(sources);

    return sources.map((source) => {
        const context: MarkdownContext = {
            assets: [],
            collectionDirectory: directoryOf(source.file),
            files,
            markdownDirectory: directoryOf(source.file),
            ownHeadings: new Set(source.headings.map((heading) => heading.id)),
            route: source.route,
            slug: source.slug,
            sourceRoutes,
        };

        return {
            ...source,
            assets: context.assets,
            tree: renderMarkdown(source.markdown, context),
            tableOfContents: source.headings,
        };
    });
}

/** Index sources' routes and heading identifiers by their file. */
function routesOf(
    sources: readonly { file: string; route: string; headings: ReturnType<typeof headingsFor> }[],
): Map<string, { route: string; headings: Set<string> }> {
    return new Map(
        sources.map((source) => [
            source.file,
            {
                route: source.route,
                headings: new Set(source.headings.map((heading) => heading.id)),
            },
        ]),
    );
}

/** Read a file's directory below the package. */
function directoryOf(file: string): string {
    return file.slice(0, file.lastIndexOf("/"));
}
