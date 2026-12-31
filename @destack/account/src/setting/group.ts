import { t } from "@destack/locale";
import { role, tag } from "@destack/object";
import { defineSettingGroup } from "@destack/setting/declare";
import { account } from "../object/account.ts";
import { agent } from "../object/agent.ts";
import { group } from "../object/group.ts";
import { space } from "../object/space.ts";
import { user } from "../object/user.ts";

/** The person's language and time zone, below their picture and name. */
export const profileGroup = defineSettingGroup({
    name: "profile",
    title: t.context("title")`Profile`,
    page: "profile",
    of: user,
    fields: ["locale", "timeZone"],
});

/** The space's picture and title. */
export const spaceGroup = defineSettingGroup({
    name: "space",
    title: t.context("title")`General`,
    page: "space",
    of: space,
    fields: [],
});

/** Who has a role on the space. */
export const membersGroup = defineSettingGroup({
    name: "members",
    title: t.context("title")`Members`,
    page: "space",
    members: true,
});

/** The roles of a space. */
export const rolesGroup = defineSettingGroup({
    name: "roles",
    title: t.context("title")`Roles`,
    page: "space",
    of: space,
    objects: role,
});

/** The tags of a space. */
export const tagsGroup = defineSettingGroup({
    name: "tags",
    title: t.context("title")`Tags`,
    page: "tags",
    of: space,
    objects: tag,
});

/** The groups of an account. */
export const groupsGroup = defineSettingGroup({
    name: "groups",
    title: t.context("title")`Groups`,
    page: "groups",
    of: account,
    objects: group,
});

/** The agents of an account. */
export const agentsGroup = defineSettingGroup({
    name: "agents",
    title: t.context("title")`Agents`,
    page: "agents",
    of: account,
    objects: agent,
});

/** The device sign-in settings. */
export const signInGroup = defineSettingGroup({
    name: "signIn",
    title: t.context("title")`Sign-in`,
});

/** The space name settings. */
export const spacesGroup = defineSettingGroup({
    name: "spaces",
    title: t.context("title")`Spaces`,
});
