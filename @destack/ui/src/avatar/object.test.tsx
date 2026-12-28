import { Contact } from "@destack/access";
import { account } from "@destack/account/object";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { ObjectAvatar, ObjectTitle, SubjectAvatar, SubjectTitle } from "./object.tsx";

test("draw a dashed outline for no object", () => {
    const { container } = render(() => <ObjectAvatar reference={null} />);

    expect(container.querySelector("svg")?.getAttribute("data-slot")).toBe("icon");
});

test("show a contact by its name and address", () => {
    const reference = Contact.subject(Contact.email("mira@studio-nord.example"));
    const { container } = render(() => (
        <>
            <ObjectAvatar reference={reference} name="Mira Sander" />
            <ObjectTitle reference={reference} name="Mira Sander" />
            <ObjectAvatar reference={reference} />
            <ObjectTitle reference={reference} />
        </>
    ));

    expect(Array.from(container.children, (each) => each.textContent)).toEqual([
        "MS",
        "Mira Sandermira@studio-nord.example",
        "M",
        "mira@studio-nord.example",
    ]);
});

test("hide an avatar without a role from assistive technology", () => {
    // draw one without a role and one with
    const reference = Contact.subject(Contact.email("mira@studio-nord.example"));
    const { container } = render(() => (
        <>
            <ObjectAvatar reference={reference} name="Mira Sander" />
            <ObjectAvatar reference={reference} name="Mira Sander" role="img" />
        </>
    ));

    expect(
        Array.from(container.children, (each) =>
            ["aria-hidden", "role", "aria-label"].map((name) => each.getAttribute(name)),
        ),
    ).toEqual([
        ["true", "img", null],
        [null, "img", "Mira Sander"],
    ]);
});

test("show everyone in an account and a contact", () => {
    // show the members of an unknown account and a contact
    const members = { ...account.reference("universe", "account-1"), relation: "member" };
    const contact = Contact.subject(Contact.email("mira@studio-nord.example"));
    const { container } = render(() => (
        <>
            <SubjectAvatar subject={members} size="sm" />
            <SubjectAvatar subject={contact} size="sm" />
            <SubjectTitle subject={contact} />
        </>
    ));

    expect([container.textContent, container.querySelectorAll("svg").length]).toEqual([
        "Mmira@studio-nord.example",
        1,
    ]);
});
