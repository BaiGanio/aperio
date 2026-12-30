import { runNode } from "../../../scripts/run-boxed.js";
import { LIVE_TESTS, liveBox } from "./live-box.mjs";

const [name = "bills", ...flags] = process.argv.slice(2);
const script = LIVE_TESTS[name];

if (!script) {
  console.error(`Unknown live test "${name}". Choose: ${Object.keys(LIVE_TESTS).join(", ")}`);
  process.exit(1);
}
if (process.platform !== "darwin") {
  console.error("Refused: the test box exists only on macOS, and live tests run only inside it.");
  process.exit(1);
}

const { status, error } = runNode({ nodeArgs: [script, ...flags], boxed: true, ...liveBox() });
if (error) console.error(error.message);
process.exit(status ?? 1);
