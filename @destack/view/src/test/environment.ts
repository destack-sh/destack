/** Render tests into the DOM that each test's window installs. */
export default {
    name: "dom",
    viteEnvironment: "client",
    setup() {
        return { teardown() {} };
    },
};
