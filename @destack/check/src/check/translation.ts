import type { FileSystem } from "@destack/environment";
import { CatalogSource, Message, MESSAGE_CONTEXTS, type MessageContext } from "@destack/locale";
import { schema } from "@destack/schema";
import { join, relative, resolve, sep } from "node:path";
import type { Diagnostic } from "../diagnostic/index.ts";
import { MESSAGE_SEPARATOR } from "../lint/no-missing-translations.ts";
import { type LintSettings, packageOf } from "../lint/package.ts";
import { isTestFile } from "../lint/word.ts";
import type { Toolchain } from "../toolchain/index.ts";
import { formatSource } from "./format.ts";

/** The directory of a package's catalogs. */
const CATALOG_DIRECTORY = "locale";

/** The languages every package with messages ships catalogs for, as the platform's packages do. */
const CATALOG_LANGUAGES = ["de", "es", "fr", "it", "nl", "pt"] as const;

/** The file declaring a package, which holds its identifier. */
const PACKAGE_FILE = "destack.json";

/** The directory of a package's sources. */
const SOURCE_DIRECTORY = "src";

/** A catalog file. */
const CATALOG_FILE = /\.json$/u;

/** A variable of a message. */
const VARIABLE = /\$[a-zA-Z0-9]+/gu;

/** The code of a message without a translation, which the rule reports each message under. */
const MISSING = "destack(no-missing-translations)";

/** The code of a translation of no message. */
const UNUSED = "destack(no-unused-translations)";

/** The code of a translation whose source, context, note or locations differ from its message's. */
const STALE = "destack(no-stale-translations)";

/** The files of a check whose messages the catalogs translate. */
export interface TranslationOptions {
    /** The directory the findings' files are relative to. */
    readonly directory: string;
    /** The directory the settings' packages are relative to. */
    readonly root: string;
    /** The packages. */
    readonly settings: LintSettings;
    /** The checked files and directories. */
    readonly selection: readonly string[];
    /** The files with the catalogs. */
    readonly files: FileSystem;
    /** Whether to write the catalogs from the code, marking unused translations stale. */
    readonly isFix: boolean;
    /** The toolchain whose formatter writes the catalogs. */
    readonly toolchain: Toolchain;
}

/** A message a check found in a package's sources. */
interface Phrase {
    /** The finding at it. */
    readonly diagnostic: Diagnostic;
    /** The directory of its package. */
    readonly owner: string;
    /** The identifier catalogs translate it under. */
    readonly id: string;
    /** Its source text. */
    readonly source: string;
    /** Its context, absent for a sentence or a phrase. */
    readonly context: MessageContext | undefined;
    /** The note its writer leaves its translators, absent without one. */
    readonly note: string | undefined;
    /** The file using it, relative to its package. */
    readonly location: string;
}

/** Keep the messages a catalog lacks, and add the translations of no message. */
export async function applyTranslations(
    diagnostics: readonly Diagnostic[],
    options: TranslationOptions,
): Promise<Diagnostic[]> {
    // group the messages by their package's directory
    const { directory, root, settings, files } = options;
    const others = diagnostics.filter((diagnostic) => diagnostic.code !== MISSING);
    const messages = diagnostics
        .filter((diagnostic) => diagnostic.code === MISSING)
        .map((diagnostic): Phrase => {
            // find the package the message is of
            const file = resolve(directory, diagnostic.filename);
            const owner = packageOf(file, { destack: settings })?.directory ?? ".";
            const location = relative(join(root, owner), file);

            // split its context and note from its source
            const [context = "", note = "", ...rest] = diagnostic.message.split(MESSAGE_SEPARATOR);
            const source = rest.join(MESSAGE_SEPARATOR);
            const id = Message.identify(source, context);

            return {
                diagnostic,
                owner,
                source,
                context: MESSAGE_CONTEXTS.find((each) => each === context),
                note: note === "" ? undefined : note,
                id,
                location,
            };
        });
    const owners = Map.groupBy(messages, ({ owner }) => owner);

    // find the packages with a source the linter could not parse, whose messages stay unknown
    const unparsed = new Set(
        diagnostics
            .filter((diagnostic) => diagnostic.code === undefined)
            .map((diagnostic) => {
                const file = resolve(directory, diagnostic.filename);

                return packageOf(file, { destack: settings })?.directory ?? ".";
            }),
    );

    // compare the messages of each package with its catalogs, leaving a test's own packages alone
    const findings: Diagnostic[] = [];
    const directories = settings.packages.map((each) => each.directory);
    for (const owner of directories.filter((path) => !isTestFile(`/${path}/`))) {
        const own = owners.get(owner) ?? [];
        const isSelectedWhole = isSelected(join(root, owner, SOURCE_DIRECTORY), options);
        const isWhole = isSelectedWhole && !unparsed.has(owner);
        if (own.length > 0 || isSelectedWhole) {
            // refuse a package with messages but no catalogs, or write them on a fix
            const read = await readCatalogs(join(root, owner), files);
            const [first] = own;
            if (read.size === 0 && first !== undefined && !options.isFix) {
                findings.push({
                    ...first.diagnostic,
                    message: "write the package's catalogs: run destack fix",
                });
                continue;
            }
            const catalogs =
                read.size === 0 && first !== undefined
                    ? await createCatalogs(join(root, owner), files)
                    : read;

            // require each message in each language, with the code's source, context and note
            findings.push(...own.flatMap((phrase) => missing(phrase, catalogs)));

            // know the used messages and their locations only once every source was read
            const used = isWhole ? new Set(own.map(({ id }) => id)) : undefined;
            const locations = isWhole ? locationsOf(own) : undefined;

            // rewrite each catalog from the code, else refuse what differs from it
            if (options.isFix) {
                await rewrite(own, used, locations, catalogs, options);
            } else {
                const distinct = [...new Map(own.map((phrase) => [phrase.id, phrase])).values()];
                findings.push(
                    ...distinct.flatMap((phrase) => stale(phrase, locations, catalogs, directory)),
                );
                findings.push(...(used === undefined ? [] : unused(used, catalogs, directory)));
                findings.push(...(await unwritten(catalogs, files, directory)));
            }
        }
    }

    return [...others, ...findings];
}

/** Refuse a message a language lacks, or a catalog translates with other variables. */
function missing(
    { diagnostic, id, source, context }: Phrase,
    catalogs: ReadonlyMap<string, CatalogSource>,
): Diagnostic[] {
    // find the languages without its translation, and the catalogs translating it with other variables
    const languages = [...catalogs.values()]
        .filter((catalog) => isLanguage(catalog) && catalog.messages[id]?.translation === undefined)
        .map(({ locale }) => locale);
    const variables = variablesOf(source);
    const others = [...catalogs.values()]
        .filter(({ messages }) => variablesOf(messages[id]?.translation ?? source) !== variables)
        .map(({ locale }) => locale);
    const place = context === undefined ? "" : ` in '${context}'`;
    const phrase = `'${oneLine(source)}'${place} ('${id}')`;

    return [
        ...(languages.length === 0 ? [] : [`translate ${phrase} into ${languages.join(", ")}`]),
        ...(others.length === 0
            ? []
            : [`translate ${phrase} with '${variables}' in ${others.join(", ")}`]),
    ].map((message) => ({ ...diagnostic, message }));
}

/** Refuse a translation whose source, context or note differs from its message's. */
function stale(
    phrase: Phrase,
    locations: ReadonlyMap<string, readonly string[]> | undefined,
    catalogs: ReadonlyMap<string, CatalogSource>,
    directory: string,
): Diagnostic[] {
    return [...catalogs].flatMap(([path, catalog]): Diagnostic[] => {
        // take a translation that differs from the message
        const translation = catalog.messages[phrase.id];
        if (translation === undefined || isCurrent(translation, phrase, locations)) {
            return [];
        }

        return [
            {
                code: STALE,
                message: `'${phrase.id}' ('${oneLine(phrase.source)}') differs from its message's source, context, note or locations: run destack fix`,
                severity: "error",
                filename: relative(directory, path),
                labels: [],
            },
        ];
    });
}

/** Write each catalog's messages as the code has them, marking each unused translation stale. */
async function rewrite(
    phrases: readonly Phrase[],
    used: ReadonlySet<string> | undefined,
    locations: ReadonlyMap<string, readonly string[]> | undefined,
    catalogs: ReadonlyMap<string, CatalogSource>,
    { files, toolchain }: TranslationOptions,
): Promise<void> {
    for (const [path, catalog] of catalogs) {
        // take each message from the code, keeping its translation,
        //  and add the missing ones untranslated to a language, which its regions fall back to
        const messages = { ...catalog.messages };
        for (const phrase of phrases) {
            const entry = messages[phrase.id];
            const known = locations?.get(phrase.id) ?? entry?.locations;
            if (known !== undefined && (entry !== undefined || isLanguage(catalog))) {
                messages[phrase.id] = {
                    source: phrase.source,
                    ...(phrase.context === undefined ? {} : { context: phrase.context }),
                    ...(phrase.note === undefined ? {} : { note: phrase.note }),
                    locations: [...known],
                    ...(entry?.translation === undefined ? {} : { translation: entry.translation }),
                };
            }
        }

        // mark the translations of no message stale, once every source was read,
        //  and drop the unused entries without a translation, which lose nothing
        const kept = Object.entries(messages).flatMap(([id, entry]): [string, typeof entry][] => {
            if (used === undefined || used.has(id)) {
                return [[id, entry]];
            } else if (entry.translation === undefined) {
                return [];
            }

            return [[id, { ...entry, locations: [] }]];
        });
        const written = { ...catalog, messages: Object.fromEntries(kept) };

        // write it as the formatter lays out package files, where that changes the file
        const json = `${JSON.stringify(CatalogSource.json(written))}\n`;
        const text = await formatSource(path, json, toolchain);
        if (text !== (await files.readTextFile(path))) {
            await files.writeTextFile(path, text);
        }
    }
}

/** Report whether a translation has its message's source, context, note and locations. */
function isCurrent(
    translation: CatalogSource["messages"][string],
    { id, source, context, note }: Phrase,
    locations: ReadonlyMap<string, readonly string[]> | undefined,
): boolean {
    const known = locations?.get(id);

    return (
        translation.source === source &&
        translation.context === context &&
        translation.note === note &&
        (known === undefined || known.join("\n") === translation.locations.join("\n"))
    );
}

/** List the files using each message, sorted, by the message's identifier. */
function locationsOf(phrases: readonly Phrase[]): Map<string, readonly string[]> {
    const grouped = Map.groupBy(phrases, ({ id }) => id);

    return new Map(
        [...grouped].map(([id, each]) => [
            id,
            [...new Set(each.map(({ location }) => location))].toSorted(),
        ]),
    );
}

/** Refuse the entries of no message, a stale translation until a person moves or removes it. */
function unused(
    used: ReadonlySet<string>,
    catalogs: ReadonlyMap<string, CatalogSource>,
    directory: string,
): Diagnostic[] {
    return [...catalogs].flatMap(([path, catalog]) =>
        Object.entries(catalog.messages)
            .filter(([id]) => !used.has(id))
            .map(([id, { source, translation }]): Diagnostic => ({
                code: UNUSED,
                message:
                    translation === undefined
                        ? `'${id}' ('${oneLine(source)}') translates no message: run destack fix`
                        : `'${id}' ('${oneLine(source)}') translates no message: move its translation to the message that replaced it, or remove it`,
                severity: "error",
                filename: relative(directory, path),
                labels: [],
            })),
    );
}

/** Refuse a catalog with a text of several lines in one string, which diffs show as one line. */
async function unwritten(
    catalogs: ReadonlyMap<string, CatalogSource>,
    files: FileSystem,
    directory: string,
): Promise<Diagnostic[]> {
    const findings = await Promise.all(
        [...catalogs].map(async ([path, catalog]): Promise<Diagnostic[]> => {
            const stored = JSON.stringify(JSON.parse(await files.readTextFile(path)));
            const written = JSON.stringify(CatalogSource.json(catalog));

            return stored === written
                ? []
                : [
                      {
                          code: STALE,
                          message: "write each text of several lines as its lines: run destack fix",
                          severity: "error",
                          filename: relative(directory, path),
                          labels: [],
                      },
                  ];
        }),
    );

    return findings.flat();
}

/** List the variables of a message, in order of their names. */
function variablesOf(text: string): string {
    return [...new Set(text.match(VARIABLE))].toSorted().join(", ");
}

/** Write a message with variants on one line. */
function oneLine(text: string): string {
    return text.replaceAll("\n", " ");
}

/** Report whether a catalog is of a language, which its regions' catalogs fall back to. */
function isLanguage({ locale }: CatalogSource): boolean {
    return new Intl.Locale(locale).region === undefined;
}

/** Report whether a check's selection has a path. */
function isSelected(path: string, { directory, selection }: TranslationOptions): boolean {
    return selection
        .map((entry) => resolve(directory, entry))
        .some((entry) => path === entry || path.startsWith(`${entry}${sep}`));
}

/** Write an empty catalog for each language of a package, by file. */
async function createCatalogs(
    directory: string,
    files: FileSystem,
): Promise<ReadonlyMap<string, CatalogSource>> {
    // read the package's identifier
    const declared = schema
        .looseObject({ id: schema.string() })
        .parse(JSON.parse(await files.readTextFile(join(directory, PACKAGE_FILE))));

    // write an empty catalog for each language
    const catalogs = join(directory, CATALOG_DIRECTORY);
    await files.mkdir(catalogs, { recursive: true });
    const pairs = await Promise.all(
        CATALOG_LANGUAGES.map(async (locale): Promise<[string, CatalogSource]> => {
            // write the language's catalog without messages
            const path = join(catalogs, `${locale}.json`);
            const catalog = CatalogSource.parse({ package: declared.id, locale, messages: {} });
            await files.writeTextFile(path, `${JSON.stringify(CatalogSource.json(catalog))}\n`);

            return [path, catalog];
        }),
    );

    return new Map(pairs);
}

/** Read the catalogs of a package's own messages by file, none for a package without them. */
async function readCatalogs(
    directory: string,
    files: FileSystem,
): Promise<ReadonlyMap<string, CatalogSource>> {
    // take a package without catalogs as it is
    const catalogs = join(directory, CATALOG_DIRECTORY);
    if (!(await files.exists(catalogs))) {
        return new Map();
    }

    // read each catalog, in order of the files' names
    const entries = await files.readDirectory(catalogs);
    const names = entries.map(({ name }) => name).filter((name) => CATALOG_FILE.test(name));
    const paths = names.toSorted().map((name) => join(catalogs, name));
    const pairs = await Promise.all(
        paths.map(async (path): Promise<[string, CatalogSource]> => [
            path,
            CatalogSource.parse(JSON.parse(await files.readTextFile(path))),
        ]),
    );

    return new Map(pairs);
}
