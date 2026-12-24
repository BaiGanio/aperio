import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const python = process.env.APERIO_TEST_PYTHON || "python3";
const run = (code) => spawnSync(python, ["-B", "-c", code], { cwd: root, encoding: "utf8" });
const missing = (code) => run(code).status !== 0;

test("text from a skill run cannot open a script in the review page", { skip: missing("pass") && "no Python" }, () => {
  const out = run(`
import json, sys
sys.path.insert(0, "skills/skill-creator/eval-viewer")
from generate_review import generate_html
attack = "</script><script>alert(1)</script>"
html = generate_html([{"id": "a", "outputs": attack}], attack)
line = next(l for l in html.splitlines() if "const EMBEDDED_DATA = " in l)
data = json.loads(line.split("const EMBEDDED_DATA = ", 1)[1].rstrip().rstrip(";"))
print(json.dumps({"leaks": attack in html, "kept": data["skill_name"] == attack}))
`);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { leaks: false, kept: true });
});

for (const skill of ["docx", "xlsx"]) {
  test(`the ${skill} checker does not read other files named inside a document`, { skip: missing("import lxml.etree, defusedxml") && "no lxml" }, () => {
    const out = run(`
import pathlib, sys, tempfile
sys.path.insert(0, "skills/${skill}/scripts/office")
import validators, lxml.etree
folder = pathlib.Path(tempfile.mkdtemp())
(folder / "secret.txt").write_text("SECRET")
(folder / "doc.xml").write_text('<!DOCTYPE d [<!ENTITY x SYSTEM "' + (folder / "secret.txt").as_uri() + '">]><d>&x;</d>')
root = lxml.etree.parse(str(folder / "doc.xml")).getroot()
print("SECRET" in "".join(t for t in root.itertext() if isinstance(t, str)))
`);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout.trim(), "False");
  });
}
