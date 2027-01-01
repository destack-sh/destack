import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";

/** The view package's failures, each reason with the call error code it answers. */
export const ViewError = defineErrorFamily({
    reasons: {
        // invalid
        DATE_INVALID: {},
        DIAGNOSTICS_INVALID: {},
        FONT_FORMAT_INVALID: {},
        IMAGE_INVALID: {},
        ISLAND_INVALID: {},
        ISLAND_PROPERTIES_INVALID: {},
        MULTIPLE_THEMES_INVALID: {},
        OBJECT_INVALID: {},
        MUTATION_INVALID: {},
        PAGE_INVALID: {},
        PANEL_INVALID: {},
        PRERENDER_INVALID: {},
        RESPONSE_INVALID: {},
        ROUTE_INVALID: {},
        SITE_RULE_INVALID: {},
        SECURITY_LIFETIME_INVALID: {},
        SERVER_FUNCTION_INVALID: {},
        SETTING_SCOPE_INVALID: {},
        SOURCE_INVALID: {},
        TYPE_INVALID: {},
        VIEW_INVALID: {},
        CATALOG_NOT_FOUND: {},
        OBJECT_NOT_FOUND: {},
        ROUTE_NOT_FOUND: {},
        VIEW_NOT_FOUND: {},

        // required
        BROWSER_REQUIRED: {},
        FEED_REQUIRED: {},
        FONT_FILE_REQUIRED: {},
        PAGE_HEAD_REQUIRED: {},
        RENDER_REQUIRED: {},
        RUNTIME_REQUIRED: {},
        SHELL_REQUIRED: {},

        // denied
        ACTION_DENIED: {},
        NOTIFICATION_DENIED: {},
        SCREEN_DENIED: { description: t`The screen was not shared.` },

        // unauthenticated
        SCOPE_UNAUTHENTICATED: {},

        // blocked
        PACKAGE_BLOCKED: {},
        SCOPE_BLOCKED: {},

        // unsupported
        FRAME_FORMAT_UNSUPPORTED: {},
        GEOLOCATION_UNSUPPORTED: {},
        SCREEN_UNSUPPORTED: { description: t`This device takes no pictures of the screen.` },
        SCREEN_AREA_UNSUPPORTED: { description: t`Share this tab to take a part of it.` },
        SHARE_UNSUPPORTED: {},

        // unavailable
        CATALOG_UNAVAILABLE: {},
        GEOLOCATION_UNAVAILABLE: {},
        HOME_UNAVAILABLE: {},
        QUERY_UNAVAILABLE: {},
        RENDER_UNAVAILABLE: {},
        SIGN_IN_UNAVAILABLE: { description: t`This app could not sign you in.` },
        VIEW_UNAVAILABLE: {},

        // conflict
        BUILD_CONFLICT: {},
        FRAME_FORMAT_CONFLICT: {},

        // unreachable
        CATALOG_UNREACHABLE: {},
        MODULE_UNREACHABLE: {},
        FAVICON_UNREACHABLE: {},
        PRERENDER_UNREACHABLE: {},

        // broken
        CATALOG_BROKEN: {},
        LOCATION_BROKEN: {},
        MODULE_BROKEN: {},
        PAGE_CONTEXT_BROKEN: {},
    },
});

/** A stable cause of view failures. */
export type ViewReason = ReasonOf<typeof ViewError>;
