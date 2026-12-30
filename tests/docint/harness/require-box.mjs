import { isInsideBox } from "../../../scripts/box-guard.js";

if (!isInsideBox()) {
  console.error("Refused: this live test runs only inside the test box. Use: npm run test:docint:live");
  process.exit(1);
}
