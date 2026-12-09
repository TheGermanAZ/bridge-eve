import { defineSandbox } from "eve/sandbox";
import { JustBashSandbox } from "eve/sandbox/just-bash";

/**
 * A pure-JavaScript shell with a virtual filesystem: no container, no network. `python3`
 * (stdlib-only CPython on WebAssembly) and `js-exec` (QuickJS) are enabled for calculations.
 */
export const environment = JustBashSandbox.environment({ python: true, javascript: true });

export default defineSandbox(() => environment.open());
