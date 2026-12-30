import { mustRefuse } from "./box-guard.js";

if (mustRefuse()) {
  console.error("Refused: this test runs only inside the test box. Use: npm run test:file -- <test file>");
  process.exit(1);
}
