import { defineKind, type graph } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { PackageVersion, DeclarationName } from "@destack/package";
import {
    canonicalize,
    fromJsonSchema,
    nth,
    Edition,
    present,
    schema,
    toJsonSchema,
    Version,
} from "@destack/schema";
import { type JsonObject, JsonValue } from "@destack/schema";
import { Expression, Condition } from "@destack/db";
import { argument, type Localization, Message, t } from "@destack/locale";
import { Action, ActionInput, type ActionType, Choice, ChoiceDefinition } from "@destack/object";
import type { SettingDefault, SettingDefinition } from "../declare/setting.ts";
import type { SettingValue } from "../object/setting.ts";
import type { DeviceValue, SettingResolution, SettingSource } from "./resolution.ts";
import { SettingPlacement, type SettingSelection } from "./placement.ts";
import type { SettingMode } from "./mode.ts";
import { SettingError } from "../error/error.ts";

/** The declaration default ranks below every placed value. */
const DEFAULT_TIER = 0;
/** Recommendations of enclosing scopes follow the declaration default. */
const ENCLOSING_TIER = 1;
/** Values set in the selected scope follow every recommendation. */
const SET_TIER = 2;
/** Values the device stores follow every value set in the selected scope. */
const DEVICE_TIER = 3;

/** An enclosing recommendation one scope nearer follows a farther one, for any installation. */
const DEPTH_WEIGHT = 2;
/** A recommendation for the selected installation follows a broader one. */
const ENCLOSING_INSTALLATION_WEIGHT = 1;

/** A set value for the consuming package follows one applying to every package. */
const PACKAGE_WEIGHT = 1;
/** A set value for the space follows only the package override. */
const SPACE_WEIGHT = 2;
/** A set value for the installation follows one for its space. */
const INSTALLATION_WEIGHT = 4;

/** The scope a setting belongs to and the overrides it permits. */
export const SettingScope = schema.discriminatedUnion("scope", [
    schema.object({
        /** A value of each user. */
        scope: schema.literal("user"),
        /** The overrides the setting permits. */
        overrides: schema.array(schema.enum(["package", "space", "installation"])),
    }),
    schema.object({
        /** A value of each space. */
        scope: schema.literal("space"),
        /** The overrides the setting permits. */
        overrides: schema.array(schema.literal("installation")),
    }),
    schema.object({
        /** A value each device stores for itself, as a local object. */
        scope: schema.literal("device"),
        /** The overrides the setting permits: none. */
        overrides: schema.tuple([]),
    }),
]);
/** The scope a setting belongs to and the overrides it permits. */
export type SettingScope = schema.Infer<typeof SettingScope>;

/**
 * The serializable fields of a setting declaration.
 *
 * It leaves out the place, which pages read from the declaration they are built with.
 */
export const SettingMetadata = schema.object({
    /** The package-local name. */
    name: DeclarationName,
    /** The label settings views show. */
    title: Message,
    /** One sentence on what it changes, where the title needs it. */
    description: Message.exactOptional(),
    /** The name of its group. */
    group: DeclarationName,
    /** The choice definitions of an enum value, by value. */
    choices: schema.record(schema.string(), ChoiceDefinition).exactOptional(),
    /** The title of the null value. */
    none: Message.exactOptional(),
    /** Whether settings views hide it, as remembered view state. */
    isHidden: schema.literal(true).exactOptional(),
    /** When a consumer applies a changed value. */
    apply: schema.enum(["immediate", "restart"]),
    /** The migration guidance of a deprecated setting. */
    deprecated: schema.string().min(1).exactOptional(),
    /** How placed values combine. */
    merge: schema.enum(["value", "key"]).exactOptional(),
});

/** The serializable fields of a setting description beside its scope. */
const fields = SettingMetadata.extend({
    /** The declaring package. */
    package: PackageVersion,
    /** The value's JSON Schema. */
    schema: schema.jsonObject(),
    /** The default value, absent for a required setting. */
    default: schema.json().exactOptional(),
    /** Whether each scope must place a value, as the setting has no default. */
    required: schema.literal(true).exactOptional(),
    /** The conversions of earlier values, by the edition each leads to. */
    convert: schema.record(schema.string().regex(/^[1-9]\d*$/u), Expression.schema).exactOptional(),
});

/** A setting declaration as manifests describe it. */
export const SettingDescription = schema.discriminatedUnion("scope", [
    SettingScope.options[0].extend(fields.shape),
    SettingScope.options[1].extend(fields.shape),
    SettingScope.options[2].extend(fields.shape),
]);
/** A setting declaration as manifests describe it. */
export type SettingDescription = schema.Infer<typeof SettingDescription>;

/** The setting declaration kind, which setting defines. */
export const SETTING_KIND = defineKind({ name: "setting", description: SettingDescription });

/** A value written in a scope, from a write or a stack's declaration. */
export type SettingWrite = Omit<SettingPlacement, "scope"> & {
    /** How the value applies. */
    readonly mode: SettingMode;
    /** The value. */
    readonly value: JsonValue;
    /** The edition of the setting the value was written against. */
    readonly edition: number;
};

/** An override narrowing where a placed value applies. */
type SettingOverride = Exclude<keyof SettingPlacement, "scope">;

/** Every override of a placed value, null where it applies everywhere. */
type SettingOverrides = {
    readonly [Override in SettingOverride]: NonNullable<SettingPlacement[Override]> | null;
};

/** A typed setting declaration, typed by whether it has a default. */
export class Setting<
    Value extends schema.Schema = schema.Schema,
    Default extends SettingDefault<Value> = SettingDefault<Value>,
> {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, schema, default, scopes and conversions. */
    readonly definition: SettingDefinition<Value, Default>;
    /** The action changing its value, built on first use as it describes the schema. */
    #action: Action<{ value: Value }> | undefined;

    /** Create a setting from a checked declaration. */
    constructor(owner: PackageVersion, definition: SettingDefinition<Value, Default>) {
        // set the package and the definition
        this.package = owner;
        this.definition = definition;
    }

    /** The action changing its value, which the owner of the value handles. */
    get action(): Action<{ value: Value }> {
        // title it by the setting
        if (this.#action === undefined) {
            const { name, title: setting, schema: value } = this.definition;
            const title = t.context("action")`Change ${argument("setting")}`;
            const action = {
                name: `${name}.set`,
                title: { ...title, values: { setting } },
                icon: "sliders-horizontal",
            } as const;
            const input = ActionInput.of("value", value);
            this.#action = new Action(this.package, action, undefined, [input]);
        }

        return this.#action;
    }

    /** The type of value its action takes. */
    get type(): ActionType {
        return nth(this.action.inputs, 0).type;
    }

    /** Read the choices of the value in a locale. */
    choices(localization: Localization): Choice[] | undefined {
        // title the null value, then each enum value
        const choices: Readonly<Partial<Record<string, ChoiceDefinition>>> | undefined =
            this.definition.choices;
        const { none } = this.definition;
        if (choices === undefined) {
            return undefined;
        }
        const absent =
            none === undefined ? [] : [{ value: null, title: localization.render(none) }];
        const listed = this.values.map((value) =>
            Choice.of(
                {
                    value,
                    ...present(
                        choices[value],
                        `the choice '${value}' of '${this.definition.name}'`,
                    ),
                },
                localization,
            ),
        );

        return [...absent, ...listed];
    }

    /** The enum values of the value schema, in order. */
    get values(): readonly string[] {
        return Setting.#enumerated(JsonValue.object(toJsonSchema(this.definition.schema)));
    }

    /** Read the enum values of a description and its variants and items, in order. */
    static #enumerated(described: JsonObject): string[] {
        // read its own enum, then each variant's, then its items'
        const own =
            described["enum"] === undefined
                ? []
                : schema.array(schema.string()).parse(described["enum"]);
        const variants =
            described["anyOf"] === undefined
                ? []
                : schema.array(schema.jsonObject()).parse(described["anyOf"]);
        const items =
            described["items"] === undefined ? [] : [schema.jsonObject().parse(described["items"])];

        return [...own, ...[...variants, ...items].flatMap((each) => Setting.#enumerated(each))];
    }

    /** Rebuild a setting from its description, its schema from its JSON Schema. */
    static of(description: SettingDescription): Setting {
        // require exactly one of a default and a requirement
        const {
            package: owner,
            schema: valueSchema,
            default: given,
            required,
            ...definition
        } = description;
        if ((given === undefined) !== (required === true)) {
            throw new TypeError(`setting '${definition.name}' needs either a default or required`);
        }
        const defaulted = given === undefined ? { required: true as const } : { default: given };

        return new Setting(owner, {
            ...definition,
            ...defaulted,
            schema: fromJsonSchema(valueSchema),
        });
    }

    /** List the settings among a build's declarations, in their order. */
    static list(
        declarations: readonly Pick<graph.Declaration, "kind" | "kindPackageId" | "description">[],
    ): Setting[] {
        return SETTING_KIND.select(declarations).map((entry) => Setting.of(entry.description));
    }

    /** Take the settings of each package's newest release. */
    static newest(settings: readonly Setting[]): Setting[] {
        // find each package's newest release
        const newest = new Map<string, string>();
        for (const setting of settings) {
            const { id, version } = setting.package;
            const known = newest.get(id);
            if (known === undefined || Version.compare(version, known) > 0) {
                newest.set(id, version);
            }
        }

        // list the newest release's settings once each, in the order given
        const kept = new Map<string, Setting>();
        for (const setting of settings) {
            const key = DeclarationReference.key(setting.reference);
            if (newest.get(setting.package.id) === setting.package.version && !kept.has(key)) {
                kept.set(key, setting);
            }
        }

        return [...kept.values()];
    }

    /** Find a declared setting and refuse an undeclared one. */
    static find(settings: readonly Setting[], reference: DeclarationReference): Setting {
        // look the setting up by its key
        const key = DeclarationReference.key(reference);
        const setting = settings.find((each) => DeclarationReference.key(each.reference) === key);
        if (setting === undefined) {
            throw SettingError.of("SETTING_NOT_FOUND", `setting '${key}' not found`);
        }

        return setting;
    }

    /** The identity its values refer to. */
    get reference(): DeclarationReference {
        return { packageId: this.package.id, name: this.definition.name };
    }

    /** The package-local name. */
    get name(): string {
        return this.definition.name;
    }

    /** Read the setting's value among an installation's resolved settings. */
    read(settings: JsonObject): schema.Infer<Value> {
        // require the value its machine resolved
        const key = DeclarationReference.key(this.reference);
        if (!Object.hasOwn(settings, key)) {
            throw SettingError.of(
                "SETTING_NOT_FOUND",
                `setting '${key}' on the installation's machine not found`,
            );
        }

        return this.definition.schema.parse(settings[key]);
    }

    /** Write a value of the setting at a place, in this edition of the setting. */
    write(
        value: schema.Infer<Value>,
        place: Omit<SettingPlacement, "scope">,
    ): DeclarationReference & Omit<SettingWrite, SettingOverride> & SettingOverrides {
        return {
            ...this.reference,
            package: place.package ?? null,
            space: place.space ?? null,
            installation: place.installation ?? null,
            mode: "set",
            value: JsonValue.of(this.requireValue(value)),
            edition: this.edition,
        };
    }

    /** Write the device's value of the setting, in this edition of the setting. */
    deviceWrite(
        value: schema.Infer<Value>,
    ): DeclarationReference & Pick<SettingWrite, "value" | "edition"> {
        return {
            ...this.reference,
            value: JsonValue.of(this.requireValue(value)),
            edition: this.edition,
        };
    }

    /** Serialise the setting as its reference. */
    toJSON(): DeclarationReference {
        return this.reference;
    }

    /** Match the values a resolution reads. */
    condition(selection: SettingSelection): Condition {
        const policy = { mode: { ne: "set" } };

        return {
            AND: [
                { packageId: this.reference.packageId },
                { name: this.reference.name },
                selection.scope === null ? policy : { OR: [{ scope: selection.scope }, policy] },
            ],
        };
    }

    /** Resolve the effective value for a selection, skipping invalid stored values as sources. */
    resolve(
        selection: SettingSelection,
        values: readonly SettingValue[],
        chain: readonly string[],
        device: readonly DeviceValue[] = [],
    ): SettingResolution<schema.Infer<Value>> {
        // rank the default and each applicable placed and device value of a selection of the setting's scope
        this.#requireSelectable(selection);
        const { ordinary, enforced, invalid } = this.#candidates(values, selection, chain, device);

        // refuse a setting without a default that no scope placed, or placed only invalid values
        const key = DeclarationReference.key(this.reference);
        if (ordinary.length === 0 && enforced.length === 0 && invalid.length === 0) {
            throw SettingError.of(
                "SETTING_BLOCKED",
                `cannot read setting '${key}': missing default and value`,
            );
        } else if (ordinary.length === 0 && enforced.length === 0) {
            throw SettingError.of(
                "SETTING_BLOCKED",
                `cannot read setting '${key}': missing default and valid value`,
            );
        }

        // combine each key from its own nearest placement for a setting merging keys, or take one value
        return this.definition.merge === "key"
            ? this.#mergeKeys(selection, ordinary, enforced, invalid)
            : this.#decide(selection, ordinary, enforced, invalid);
    }

    /** Report whether a setting without a default has no value placed for a selection. */
    isUnset(
        selection: SettingSelection,
        values: readonly SettingValue[],
        chain: readonly string[],
    ): boolean {
        // count every placed value as set, an invalid one too, which resolving refuses loudly
        if ("default" in this.definition) {
            return false;
        }
        const { ordinary, enforced, invalid } = this.#candidates(values, selection, chain, []);

        return ordinary.length === 0 && enforced.length === 0 && invalid.length === 0;
    }

    /** Report whether devices store values of this setting. */
    isDeviceStored(): boolean {
        return this.definition.scope === "device";
    }

    /** Require a selection of the setting's scope, or an anonymous one of a user setting. */
    #requireSelectable(selection: SettingSelection): void {
        const isSelectable =
            selection.scope === null
                ? this.definition.scope === "user"
                : schema.identifier(this.definition.scope).safeParse(selection.scope).success;
        if (!isSelectable) {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                "setting scope is invalid: must match the selected scope",
            );
        }
    }

    /** Rank the default and each applicable placed and device value, invalid ones apart. */
    #candidates(
        values: readonly SettingValue[],
        selection: SettingSelection,
        chain: readonly string[],
        device: readonly DeviceValue[],
    ): {
        readonly ordinary: Candidate[];
        readonly enforced: Candidate[];
        readonly invalid: SettingSource[];
    } {
        // collect the default of a setting with one, and each applicable value apart from invalid ones
        const { definition } = this;
        const ordinary: Candidate[] =
            "default" in definition
                ? [
                      {
                          rank: [DEFAULT_TIER, 0],
                          source: { kind: "default", package: this.package },
                          value: definition.default,
                          mode: "set",
                      },
                  ]
                : [];
        const enforced: Candidate[] = [];
        const invalid: SettingSource[] = [];
        const candidates = [
            ...values.map((value) => this.#candidate(value, selection, chain)),
            ...device.map((value) => this.#deviceCandidate(value)),
        ].filter((candidate) => candidate !== undefined);
        for (const candidate of candidates) {
            // an invalid value, set apart
            if (candidate.source.kind === "invalid") {
                invalid.push(candidate.source);
            }
            // a requirement or an ordinary value
            else {
                (candidate.mode === "require" ? enforced : ordinary).push(candidate);
            }
        }

        // order candidates independently of arrival order
        ordinary.sort((left, right) => compareRanks(left, right) || compareSources(left, right));
        enforced.sort(compareSources);
        invalid.sort((left, right) => compareCanonical(left, right));

        return { ordinary, enforced, invalid };
    }

    /** Decide one value: agreeing requirements, or else the highest-ranked candidates. */
    #decide(
        selection: SettingSelection,
        ordinary: readonly Candidate[],
        enforced: readonly Candidate[],
        invalid: readonly SettingSource[],
    ): SettingResolution<schema.Infer<Value>> {
        // reject equally ranked candidates other than agreeing recommendations
        for (let index = 1; index < ordinary.length; index++) {
            const previous = nth(ordinary, index - 1);
            const current = nth(ordinary, index);
            const isShared =
                previous.mode === "recommend" &&
                current.mode === "recommend" &&
                equalValue(previous.value, current.value);
            if (compareRanks(previous, current) === 0 && !isShared) {
                throw SettingError.of(
                    "VALUES_INVALID",
                    "setting values are invalid: several have the same precedence",
                );
            }
        }

        // reject disagreeing requirements
        const [requirement] = enforced;
        if (
            requirement !== undefined &&
            enforced.some((candidate) => !equalValue(candidate.value, requirement.value))
        ) {
            throw SettingError.of(
                "VALUES_INVALID",
                "setting values are invalid: their required values conflict",
            );
        }

        // take the requirements, or else the highest ranked candidates
        const winner = requirement ?? nth(ordinary, -1);
        const winners =
            enforced.length > 0
                ? enforced
                : ordinary.filter((candidate) => compareRanks(candidate, winner) === 0);
        const overridden =
            enforced.length > 0
                ? ordinary
                : ordinary.filter((candidate) => compareRanks(candidate, winner) < 0);

        return {
            setting: this.reference,
            selection,
            value: this.definition.schema.parse(winner.value),
            sources: [...winners.map((candidate) => candidate.source), ...invalid],
            overridden: overridden.map((candidate) => candidate.source),
            enforcement: enforced.length > 0 ? "required" : "ordinary",
        };
    }

    /** Resolve each key of a record value from the highest-ranked candidate that sets it. */
    #mergeKeys(
        selection: SettingSelection,
        ordinary: readonly Candidate[],
        enforced: readonly Candidate[],
        invalid: readonly SettingSource[],
    ): SettingResolution<schema.Infer<Value>> {
        // decide each key from the candidates setting it
        const value: Record<string, JsonValue> = {};
        const keys: NonNullable<SettingResolution["keys"]> = {};
        for (const [key, candidates] of keyCandidates(ordinary, enforced)) {
            const decided = decideKey(key, candidates);
            value[key] = decided.value;
            keys[key] = decided.key;
        }

        // report the default and the candidates deciding a key as sources, the rest as overridden
        const decided = new Set(Object.values(keys).map((key) => key.source));
        const candidates = [...ordinary, ...enforced];
        const isSource = (candidate: Candidate) =>
            candidate.source.kind === "default" || decided.has(candidate.source);

        return {
            setting: this.reference,
            selection,
            value: this.definition.schema.parse(value),
            sources: [
                ...candidates.filter(isSource).map((candidate) => candidate.source),
                ...invalid,
            ],
            overridden: candidates
                .filter((candidate) => !isSource(candidate))
                .map((candidate) => candidate.source),
            enforcement: enforced.length > 0 ? "required" : "ordinary",
            keys,
        };
    }

    /** Require a value the setting's schema accepts. */
    requireValue(value: unknown): schema.Infer<Value> {
        const parsed = this.definition.schema.safeParse(value);
        if (!parsed.success) {
            throw SettingError.of(
                "VALUE_INVALID",
                `setting '${this.definition.name}' value is invalid: '${schema.describeIssues(parsed.error.issues)}'`,
            );
        }

        return parsed.data;
    }

    /** Require a value written in a scope to convert to a valid value of this edition. */
    requireWrite(write: SettingWrite, scope: string): void {
        // require an edition up to this one and a value it converts to
        const converted = this.#convert(write.value, write.edition);
        if (!converted.isConverted) {
            throw SettingError.of(
                "VALUE_INVALID",
                `setting value is invalid: its edition '${write.edition}' must be up to the declaration's edition '${this.edition}'`,
            );
        }
        this.requireValue(converted.value);

        // require the placement of the setting's declared scope, or of an enclosing one
        const position = schema.identifier(this.definition.scope).safeParse(scope).success
            ? "declared"
            : "enclosing";
        this.requirePlacement(write, position);
    }

    /** Require a value to have the mode and overrides its scope permits. */
    requirePlacement(
        value: Omit<SettingPlacement, "scope"> & { readonly mode: SettingMode },
        position: "declared" | "enclosing",
    ): void {
        // require set values in the setting's declared scope
        if (position === "declared" && value.mode !== "set") {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                "setting value is invalid: a value in its declared scope must be set",
            );
        }
        // require recommendations or requirements from enclosing scopes
        else if (position === "enclosing" && value.mode === "set") {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                "setting value is invalid: a value outside its declared scope must be a recommendation or a requirement",
            );
        }

        // refuse an installation together with its space
        if (value.installation !== undefined && value.space !== undefined) {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                "setting value is invalid: must have either an installation or its space",
            );
        }

        // permit the declared overrides in the declared scope, and an installation from enclosing scopes
        const permitted: readonly string[] =
            position === "declared" ? this.definition.overrides : ["installation"];
        const overrides = (
            [
                ["package", value.package],
                ["space", value.space],
                ["installation", value.installation],
            ] as const
        )
            .filter(([, placed]) => placed !== undefined)
            .map(([override]) => override);
        if (overrides.some((override) => !permitted.includes(override))) {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                "setting value is invalid: its setting override must be supported",
            );
        }
    }

    /** Rank a value of this setting that applies to a selection, or none for another value. */
    #candidate(
        value: SettingValue,
        selection: SettingSelection,
        chain: readonly string[],
    ): Candidate | undefined {
        // skip the values of other settings
        if (value.packageId !== this.reference.packageId || value.name !== this.reference.name) {
            return undefined;
        }

        // rank the value, skipping one that does not apply
        const placement = SettingPlacement.of(value);
        const rank = this.#rank(value, placement, selection, chain);
        if (rank === undefined) {
            return undefined;
        }

        // convert the stored value to this release, marking it invalid when the declaration rejects it
        const source = {
            kind: "value" as const,
            id: value.id,
            revision: value.revision,
            ...placement,
        };

        return this.#converted(value, rank, source, value.mode);
    }

    /** Rank a device's value of this setting above every placed one. */
    #deviceCandidate(value: DeviceValue): Candidate | undefined {
        // skip the values of other settings, and refuse one the setting bars from devices
        if (value.packageId !== this.reference.packageId || value.name !== this.reference.name) {
            return undefined;
        } else if (!this.isDeviceStored()) {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                `setting '${DeclarationReference.key(this.reference)}' is invalid: devices cannot store its values`,
            );
        }

        // convert the device's value to this release, marking it invalid when the declaration rejects it
        const source = { kind: "device" as const, id: value.id, revision: value.revision };

        return this.#converted(value, [DEVICE_TIER, 0], source, "set");
    }

    /** Convert a stored value to this release as a candidate. */
    #converted(
        value: Pick<SettingValue, "value" | "edition">,
        rank: Rank,
        source: Extract<SettingSource, { readonly kind: "value" | "device" }>,
        mode: SettingMode,
    ): Candidate {
        const converted = this.#convert(value.value, value.edition);
        const parsed = converted.isConverted ? this.#parse(converted.value) : undefined;

        return parsed === undefined
            ? { rank, source: { kind: "invalid", source }, value: value.value, mode }
            : { rank, source, value: parsed, mode };
    }

    /** Parse a stored value without its unknown merged keys, undefined for an invalid one. */
    #parse(value: unknown): schema.Infer<Value> | undefined {
        // read the value, and the keys a merged one has
        const parsed = this.definition.schema.safeParse(value);
        const record = schema.record(schema.string(), schema.unknown()).safeParse(value);
        if (parsed.success || this.definition.merge !== "key" || !record.success) {
            return parsed.data;
        }

        // parse the value again without the top keys refused
        const refused = new Set(
            parsed.error.issues.flatMap((issue) =>
                issue.code === "invalid_key" && issue.path.length === 1
                    ? [String(issue.path[0])]
                    : issue.code === "unrecognized_keys" && issue.path.length === 0
                      ? issue.keys
                      : [],
            ),
        );
        const known = Object.entries(record.data).filter(([key]) => !refused.has(key));

        return this.definition.schema.safeParse(Object.fromEntries(known)).data;
    }

    /** The setting's edition: the one its last conversion leads to. */
    get edition(): number {
        return Edition.of(this.definition.convert ?? {});
    }

    /** Rank a value of this setting for a selection. */
    #rank(
        value: SettingValue,
        placement: SettingPlacement,
        selection: SettingSelection,
        chain: readonly string[],
    ): Rank | undefined {
        // rank a value set in the selected scope by the overrides matching the selection
        if (value.scope === selection.scope) {
            this.requirePlacement({ ...placement, mode: value.mode }, "declared");
            const weight = setWeight(placement, selection);

            return weight === undefined ? undefined : [SET_TIER, weight];
        }
        // refuse a value set in another scope, such as another user's
        else if (value.mode === "set") {
            throw SettingError.of(
                "PLACEMENT_INVALID",
                "setting value is invalid: the resolution got a value set in another scope",
            );
        }
        // rank a recommendation or requirement of an enclosing scope by its depth and its installation
        else {
            this.requirePlacement({ ...placement, mode: value.mode }, "enclosing");
            const depth = chain.indexOf(value.scope);
            if (depth === -1) {
                throw SettingError.of(
                    "PLACEMENT_INVALID",
                    "setting value is invalid: the resolution got a value from outside the selection's scope chain",
                );
            }
            const nearness = (chain.length - depth) * DEPTH_WEIGHT;

            return placement.installation === undefined
                ? [ENCLOSING_TIER, nearness]
                : placement.installation === selection.installation
                  ? [ENCLOSING_TIER, nearness + ENCLOSING_INSTALLATION_WEIGHT]
                  : undefined;
        }
    }

    /** Convert a value of an earlier edition to this one, refusing a value of a later edition. */
    #convert(
        value: JsonValue,
        edition: number,
    ): { readonly isConverted: true; readonly value: unknown } | { readonly isConverted: false } {
        // refuse a value newer than the declaration
        const current = this.edition;
        if (edition > current) {
            return { isConverted: false };
        }

        // compute the value through each later edition
        const convert = this.definition.convert ?? {};
        const converted = Edition.between(convert, edition, current).reduce(
            (earlier: JsonValue, [, expression]) =>
                Expression.evaluate(expression, { value: earlier }),
            value,
        );

        return { isConverted: true, value: converted };
    }
}

/** A candidate's precedence: its tier, and its weight within the tier. */
type Rank = readonly [tier: number, weight: number];

/** A value competing for a resolution at a rank. */
interface Candidate {
    /** The precedence among ordinary candidates. */
    readonly rank: Rank;
    /** The value or the default supplying it. */
    readonly source: SettingSource;
    /** The candidate value, converted to this release. */
    readonly value: unknown;
    /** How the value applies. */
    readonly mode: SettingMode;
}

/** Match a value set in the selected scope and weigh its overrides, or none when one differs. */
function setWeight(placement: SettingPlacement, selection: SettingSelection): number | undefined {
    // weigh each override the selection matches
    const matches = [
        { override: placement.package, selected: selection.package, weight: PACKAGE_WEIGHT },
        {
            override: placement.installation,
            selected: selection.installation,
            weight: INSTALLATION_WEIGHT,
        },
        { override: placement.space, selected: selection.space, weight: SPACE_WEIGHT },
    ].filter((match) => match.override !== undefined);

    return matches.every((match) => match.override === match.selected)
        ? matches.reduce((weight, match) => weight + match.weight, 0)
        : undefined;
}

/** The candidates setting one key of a merged setting. */
interface KeyCandidates {
    /** The ordinary candidates, in ascending rank. */
    readonly ordinary: Candidate[];
    /** The requirements. */
    readonly enforced: Candidate[];
}

/** Collect the candidates setting each key of a merged setting's record values. */
function keyCandidates(
    ordinary: readonly Candidate[],
    enforced: readonly Candidate[],
): Map<string, KeyCandidates> {
    const setting = new Map<string, KeyCandidates>();
    for (const [candidates, kind] of [
        [ordinary, "ordinary"],
        [enforced, "enforced"],
    ] as const) {
        for (const candidate of candidates) {
            for (const key of Object.keys(recordOf(candidate.value))) {
                const entry = setting.get(key) ?? { ordinary: [], enforced: [] };
                entry[kind].push(candidate);
                setting.set(key, entry);
            }
        }
    }

    return setting;
}

/** Decide one key: an agreeing requirement, or else the highest-ranked ordinary candidate. */
function decideKey(
    key: string,
    candidates: KeyCandidates,
): { readonly value: JsonValue; readonly key: NonNullable<SettingResolution["keys"]>[string] } {
    // refuse disagreeing requirements
    const entryOf = (candidate: Candidate) => recordOf(candidate.value)[key] ?? null;
    const [requirement] = candidates.enforced;
    if (
        requirement !== undefined &&
        candidates.enforced.some(
            (candidate) => !equalValue(entryOf(candidate), entryOf(requirement)),
        )
    ) {
        throw SettingError.of(
            "VALUES_INVALID",
            `setting '${key}' is invalid: its required values conflict`,
        );
    }

    // take the requirement or the highest ranked candidate, refusing a tie of different values
    const winner = requirement ?? nth(candidates.ordinary, -1);
    const tied = candidates.ordinary.filter(
        (candidate) => candidate !== winner && compareRanks(candidate, winner) === 0,
    );
    if (
        requirement === undefined &&
        tied.some((candidate) => !equalValue(entryOf(candidate), entryOf(winner)))
    ) {
        throw SettingError.of(
            "VALUES_INVALID",
            `setting '${key}' is invalid: several values have the same precedence`,
        );
    }

    return {
        value: entryOf(winner),
        key: {
            source: winner.source,
            overridden: [...candidates.ordinary, ...candidates.enforced]
                .filter((candidate) => candidate !== winner)
                .map((candidate) => candidate.source),
            enforcement: requirement === undefined ? "ordinary" : "required",
        },
    };
}

/** Order candidates by their ranks. */
function compareRanks(left: Candidate, right: Candidate): number {
    return left.rank[0] - right.rank[0] || left.rank[1] - right.rank[1];
}

/** Order candidates by their sources. */
function compareSources(left: Candidate, right: Candidate): number {
    return compareCanonical(left.source, right.source);
}

/** Order JSON values by their canonical form. */
function compareCanonical(left: unknown, right: unknown): number {
    const first = canonicalize(left);
    const second = canonicalize(right);

    return first < second ? -1 : first > second ? 1 : 0;
}

/** Compare JSON values independently of key order. */
function equalValue(left: unknown, right: unknown): boolean {
    return canonicalize(left) === canonicalize(right);
}

/** Read a merged setting's value as its record of keys. */
function recordOf(value: unknown): JsonObject {
    return schema.jsonObject().parse(value);
}
