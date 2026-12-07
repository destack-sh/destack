import { Bundle } from "@destack/build/bundle";
import type { BuildStore } from "@destack/build/store";
import { MediaType, PackageFile } from "@destack/package/file";
import { BuildManifest } from "@destack/package/manifest";
import { type Digest, present } from "@destack/schema";
import { MachineError } from "../error/index.ts";
import { Memo } from "./memo.ts";

/** The platform's key. */
const PLATFORM = "platform";

/** A bundle file a page loads. */
interface BundleFile {
    /** The file. */
    readonly file: PackageFile;
    /** Read its bytes. */
    readonly load: () => Promise<Uint8Array<ArrayBuffer>>;
}

/** A page's head. */
interface BundleHead {
    /** The entry chunk's file. */
    readonly script: string;
    /** The statically imported chunks. */
    readonly preloads: readonly string[];
    /** The stylesheets it links. */
    readonly stylesheets: readonly string[];
}

/** The bundles an origin serves pages from. */
export class OriginBundles {
    /** The machine's builds. */
    readonly #store: BuildStore;
    /** Each image's bundle, and the platform's. */
    readonly #bundles = new Memo<Bundle>();
    /** The heads by image and path. */
    readonly #heads = new Memo<BundleHead>();
    /** The files by image and path. */
    readonly #files = new Memo<BundleFile>();

    /** Serve the bundles of the machine's builds. */
    constructor(store: BuildStore) {
        this.#store = store;
    }

    /** Read the platform's bundle. */
    platform(): Promise<Bundle> {
        return this.#bundles.read(PLATFORM, async () => await Bundle.platform(this.#store));
    }

    /** Read an image's bundle. */
    of(image: Digest): Promise<Bundle> {
        return this.#bundles.read(image, async () => {
            // take the platform's bundle for a builtin or library
            const store = this.#store;
            const platform = await this.platform();
            if (!(await this.#isApp(image))) {
                return platform;
            }

            // read the app's bundle
            const bundle = await Bundle.find([image], [platform.digest], store);
            if (bundle === undefined) {
                throw MachineError.of("VIEW_NOT_FOUND", `bundle of image '${image}' not found`);
            }

            return bundle;
        });
    }

    /** Pull an app's bundle, relinking it when needed. */
    async pull(image: Digest, source: BuildStore): Promise<void> {
        // skip a builtin or a library
        if (!(await this.#isApp(image))) {
            return;
        }

        // skip an app bundled over this platform already
        const store = this.#store;
        const platform = await this.platform();
        if ((await Bundle.find([image], [platform.digest], store)) !== undefined) {
            return;
        }

        // read the published bundle
        const [published] = await Bundle.attached(image, source);
        if (published === undefined) {
            throw MachineError.of(
                "VIEW_NOT_FOUND",
                `bundle of image '${image}' not found: its publisher attached none`,
            );
        }

        // relink it over this platform, then attach it
        const { crypto } = store.environment;
        const isOver = published.below.join() === platform.digest;
        const bundle = isOver ? published : await published.relink([platform], crypto);
        await bundle.attach(store);
    }

    /** Report whether an image is an app with browser code. */
    async #isApp(image: Digest): Promise<boolean> {
        const store = this.#store;

        return Bundle.isApp(await store.get((await store.image(image)).root));
    }

    /** Describe a file a page loads. */
    file(image: Digest, path: string): Promise<BundleFile> {
        return this.#files.read(`${image} ${path}`, async () => {
            // find the file's bundle
            const bundles = [await this.of(image), await this.platform()];
            const bundle = bundles.find((each) => each.file(path) !== undefined);
            if (bundle === undefined) {
                throw MachineError.of("VIEW_NOT_FOUND", `file '${path}' of the pages not found`);
            }

            // describe the file once
            const load = async () => present(bundle.file(path), `file '${path}'`);
            const { crypto } = this.#store.environment;
            const file = await PackageFile.describe(path, MediaType.of(path), await load(), crypto);

            return { file, load };
        });
    }

    /** Read a page's head. */
    head(image: Digest, path: string): Promise<BundleHead> {
        return this.#heads.read(`${image} ${path}`, async () => {
            // read the page's export
            const store = this.#store;
            const bundle = await this.of(image);
            const platform = await this.platform();
            const root = await store.get((await store.image(image)).root);
            const below = bundle === platform ? [] : [platform];
            const head = await bundle.head(
                Bundle.path(BuildManifest.package(root).name, path),
                below,
            );

            return {
                script: `${head.script}.js`,
                preloads: head.preloads.map((digest) => `${digest}.js`),
                stylesheets: head.stylesheets,
            };
        });
    }
}
