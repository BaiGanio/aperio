import { mustRefuse } from "./box-guard.js";

if (mustRefuse()) {
  console.error("Refused: this file runs only inside the test box. Start it with its npm command. For one test file: npm run test:file -- <test file>");
  process.exit(1);
}
