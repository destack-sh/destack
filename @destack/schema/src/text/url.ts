import * as schema from "../validate/index.ts";

/** The schemes a web address takes: http and https, which run no script when opened. */
const WEB_SCHEMES = /^https?$/u;

/** The start of a web address, so its JSON Schema keeps the schemes as a pattern. */
const WEB_START = /^https?:\/\//u;

/** A web address, as the URL standard parses it, over http or https. */
export const Url = schema
    .url({ protocol: WEB_SCHEMES })
    .regex(WEB_START)
    .meta({ id: "schema.url", title: "Address" });
/** A web address. */
export type Url = schema.Infer<typeof Url>;
