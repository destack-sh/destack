import type { FileSystem } from "@destack/environment";
import { basename } from "node:path";
import { createFontStack } from "@capsizecss/core";
import { fromBuffer } from "@capsizecss/unpack";
import type { Plugin } from "@destack/package/build";

/** The local fallback fonts' metrics, as @capsizecss/metrics 4.3.0 lists them. */
const LOCAL_FONTS = {
    Arial: {
        familyName: "Arial",
        ascent: 1854,
        descent: -434,
        lineGap: 67,
        unitsPerEm: 2048,
        xWidthAvg: 913,
    },
    "Times New Roman": {
        familyName: "Times New Roman",
        ascent: 1825,
        descent: -443,
        lineGap: 87,
        unitsPerEm: 2048,
        xWidthAvg: 832,
    },
} as const;

/** The query an import adds to read a font file with its metrics. */
const FONT_QUERY = "?font";

/** A local font's overrides adjusting it to a font's metrics. */
export interface FallbackMetrics {
    /** The size adjustment. */
    readonly size: string;
    /** The ascent override. */
    readonly ascent: string;
    /** The descent override. */
    readonly descent: string;
    /** The line gap override. */
    readonly lineGap: string;
}

/** A font file a build read. */
export interface FontFile {
    /** The file's address. */
    readonly url: string;
    /** The family the file declares. */
    readonly family: string;
    /** The overrides of each local fallback. */
    readonly fallbacks: Readonly<Record<keyof typeof LOCAL_FONTS, FallbackMetrics>>;
}

/** Read a font file's family and the overrides adjusting each local fallback to its metrics. */
export async function readFont(bytes: Uint8Array): Promise<Omit<FontFile, "url">> {
    // read the font's metrics
    const metrics = await fromBuffer(Buffer.from(bytes));

    // compute each local fallback's overrides through a font stack of the font and the local font
    const fallbackOf = (local: (typeof LOCAL_FONTS)[keyof typeof LOCAL_FONTS]): FallbackMetrics => {
        // stack the font over the local font, which yields the local font's adjusted face
        const [face] = createFontStack([metrics, local], {
            fontFaceFormat: "styleObject",
        }).fontFaces;
        if (face === undefined) {
            throw new TypeError(
                `fallback face adjusting '${local.familyName}' to '${metrics.familyName}' not found`,
            );
        }
        const rule = face["@font-face"];

        return {
            size: rule.sizeAdjust ?? "100%",
            ascent: String(rule.ascentOverride ?? "normal"),
            descent: String(rule.descentOverride ?? "normal"),
            lineGap: String(rule.lineGapOverride ?? "normal"),
        };
    };
    const fallbacks = {
        Arial: fallbackOf(LOCAL_FONTS.Arial),
        "Times New Roman": fallbackOf(LOCAL_FONTS["Times New Roman"]),
    };

    return { family: metrics.familyName, fallbacks };
}

/** Turn `?font` imports into font files, read through a file system. */
export function fontPlugin(files: FileSystem): Plugin {
    // remember whether the plugin builds or serves
    let isBuild = true;

    return {
        name: "destack-font",
        enforce: "pre",
        configResolved(configuration) {
            isBuild = configuration.command === "build";
        },
        async load(id) {
            // leave modules without the font query
            if (!id.endsWith(FONT_QUERY)) {
                return null;
            }

            // read the file and its metrics, emitting it as a hashed asset when building
            const path = id.slice(0, -FONT_QUERY.length);
            const bytes = await files.readFile(path);
            const font = await readFont(bytes);
            const url = isBuild
                ? `import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: "asset", name: basename(path), source: bytes })}`
                : JSON.stringify(`/@fs${path}`);

            return `export default { ...${JSON.stringify(font)}, url: ${url} };\n`;
        },
    };
}
