import "@destack/view/styles";
import "@destack/ui/prose.css";
import "./site.css";
import { type JSX, Outlet } from "@destack/view";

import { Layout } from "./layout/layout";
import { site } from "./view";

/** Render the page the address shows inside the site's layout. */
export default function App(): JSX.Element {
    return (
        <Layout>
            <Outlet view={site} />
        </Layout>
    );
}
