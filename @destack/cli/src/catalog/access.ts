import type { PersonCount } from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import { ObjectAppearance } from "@destack/object";
import type { CommandContext } from "../command/context.ts";
import { CommandFailure } from "../command/failure.ts";
import { Cell } from "../terminal/cell.ts";
import type { TableRow } from "../terminal/terminal.ts";

/** The label of the people who get access. */
const ACCESS = t.context("label")`access`;

/** A person who gets access to objects. */
const PERSON = t`${argument("person")}: ${plural(argument("count"), { one: "# object", other: "# objects" })}`;

/** Write the row of the people who get access, none without one. */
export async function accessRows(
    people: readonly PersonCount[],
    context: CommandContext,
): Promise<TableRow[]> {
    // write them by their names
    const { localization } = context.terminal;
    const persons = await Promise.all(
        people.map(async ({ id, count }) =>
            localization.render(PERSON, { person: await nameOf(id, context), count }),
        ),
    );
    const value = Cell.plain(localization.list(persons, { type: "unit" }));

    return persons.length === 0 ? [] : [{ label: localization.render(ACCESS), cells: [value] }];
}

/** Read the name of a person or a group, its identifier where this universe has none. */
async function nameOf(id: string, context: CommandContext): Promise<string> {
    // find who has the identifier
    const entry = (await context.discovery()).owner(id);
    if (entry === undefined) {
        return id;
    }

    // read their name
    const noun = await entry.open(context);
    try {
        const { row } = await noun.get(await noun.client(context), id);

        return ObjectAppearance.title(noun.type, row, context.terminal.localization);
    } catch (error) {
        if (new CommandFailure(error).code !== "NOT_FOUND") {
            throw error;
        }

        return id;
    }
}
