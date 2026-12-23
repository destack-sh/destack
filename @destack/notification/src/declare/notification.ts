import type { ObjectType } from "@destack/object";
import accountPackage from "@destack/account/package";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { ModuleMetadata } from "@destack/package";
import { subscription } from "../object/subscription.ts";
import { NotificationActionDescription } from "../notification/content.ts";
import {
    NotificationMetadata,
    NotificationRule,
    NotificationState,
    NotificationType,
    type NotificationDefinition,
} from "../notification/notification.ts";

/** Declare a notification. */
export function defineNotification<
    Object extends ObjectType,
    Rows extends ObjectType = ObjectType,
    Parent extends ObjectType = ObjectType,
>(
    definition: NotificationDefinition<Object, Rows, Parent>,
    module?: ModuleMetadata,
): NotificationType {
    // stamp the declaring package
    const owner = ModuleMetadata.require(module, "defineNotification").package;

    // validate the metadata
    const { actions = [], on, while: state, collapse, content, summary, ...metadata } = definition;
    const { name } = NotificationMetadata.parse(metadata);
    const followed =
        owner.id === subscription.package.id
            ? [owner.id, objectPackage.id, accountPackage.id, installationPackage.id]
            : [owner.id];

    // require a rule or a state, and describe it
    if ((on === undefined) === (state === undefined)) {
        throw new TypeError(`notification '${name}' needs a rule or a state, one of them`);
    }
    const told = {
        ...(on === undefined ? {} : { on: NotificationRule.describe(name, on, followed) }),
        ...(state === undefined
            ? {}
            : { while: NotificationState.describe(name, state, followed) }),
    };

    // describe each action's button and call, requiring a mutating method of the declaring package
    const described = actions.map(({ action, text }) => {
        const { call } = action;
        // refuse an action the open view handles, which calls nothing
        if (call === undefined) {
            throw new TypeError(`action '${action.name}' of '${name}' does not call a method`);
        }
        // refuse another package's type
        else if (!followed.includes(call.object.package.id)) {
            throw new TypeError(
                `action '${action.name}' of '${name}' calls ${call.object.name} of another package`,
            );
        }
        // refuse a method changing nothing
        else if (!call.object.method(call.method).mutates) {
            throw new TypeError(
                `action '${action.name}' of '${name}' calls '${call.object.name}.${call.method}', which changes nothing`,
            );
        }

        return NotificationActionDescription.parse({
            name: action.name,
            title: action.title,
            ...(action.isDestructive ? { isDestructive: true } : {}),
            ...(text === undefined ? {} : { text }),
            call: call.describe(),
        });
    });

    return new NotificationType({
        ...metadata,
        content,
        summary,
        package: owner,
        actions: described,
        ...(collapse === undefined ? {} : { collapse }),
        ...told,
    });
}
