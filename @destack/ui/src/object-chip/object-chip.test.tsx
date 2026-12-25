import { Contact } from "@destack/access";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { ObjectChip, ObjectChipAvatar, ObjectChipTitle } from "./object-chip.tsx";

test("show a contact by its name and address", () => {
    const reference = Contact.subject(Contact.email("mira@studio-nord.example"));
    const { container } = render(() => (
        <>
            <ObjectChip reference={reference} name="Mira Sander">
                <ObjectChipAvatar />
                <ObjectChipTitle />
            </ObjectChip>
            <ObjectChip reference={reference}>
                <ObjectChipAvatar />
                <ObjectChipTitle />
            </ObjectChip>
        </>
    ));

    expect(Array.from(container.children, (each) => each.textContent)).toEqual([
        "M",
        "Mira Sander",
        "mira@studio-nord.example",
        "M",
        "mira@studio-nord.example",
    ]);
});
