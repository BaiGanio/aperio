import "#require-box";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeImageHandler, preprocessImageHandler, readImageHandler } from "../../../../mcp/tools/image.js";
import { getUserPaths, setAllowlist } from "../../../../lib/routes/paths.js";

const disk = realpathSync(mkdtempSync(join(tmpdir(), "aperio-image-")));
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
const JPEG_HEADER = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]);
const MINIMAL_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
let savedPaths;

function writeTmp(name, buf) {
  const p = join(disk, name);
  writeFileSync(p, buf);
  return p;
}

before(async () => {
  savedPaths = getUserPaths();
  await setAllowlist([disk], "image-files-test");
});

after(async () => {
  await setAllowlist(savedPaths, "image-files-test");
  rmSync(disk, { recursive: true, force: true });
});

describe("readImageHandler (file path)", () => {
  test("returns image content for a valid PNG file", async () => {
    const p = writeTmp("sample.png", PNG_HEADER);
    const result = await readImageHandler({ path: p });
    assert.equal(result.content[0].type, "image");
    assert.equal(result.content[0].mimeType, "image/png");
    assert.ok(result.content[0].data.length > 0);
  });

  test("returns image content for a valid JPEG file", async () => {
    const p = writeTmp("sample.jpg", JPEG_HEADER);
    const result = await readImageHandler({ path: p });
    assert.equal(result.content[0].type, "image");
    assert.equal(result.content[0].mimeType, "image/jpeg");
  });

  test("prepends prompt text when prompt is provided", async () => {
    const p = writeTmp("prompt.png", PNG_HEADER);
    const result = await readImageHandler({ path: p, prompt: "What is in this image?" });
    assert.equal(result.content[0].type, "text");
    assert.ok(result.content[0].text.includes("What is in this image?"));
    assert.equal(result.content[1].type, "image");
  });

  test("respects forced mime_type override", async () => {
    const p = writeTmp("override.png", PNG_HEADER);
    const result = await readImageHandler({ path: p, mime_type: "image/webp" });
    assert.equal(result.content[0].mimeType, "image/webp");
  });

  test("returns error when file does not exist", async () => {
    const result = await readImageHandler({ path: join(disk, "ghost.png") });
    assert.ok(result.content[0].text.includes("❌ File not found"));
  });

  test("returns error for unsupported extension", async () => {
    const p = writeTmp("icon.bmp", Buffer.from([0x42, 0x4D]));
    const result = await readImageHandler({ path: p });
    assert.ok(result.content[0].text.includes("❌ Unsupported image format"));
    assert.ok(result.content[0].text.includes(".bmp"));
  });

  test("returns error when file exceeds 20MB", async () => {
    const result = await readImageHandler({ path: writeTmp("big.png", Buffer.alloc(21 * 1024 * 1024)) });
    assert.match(result.content[0].text, /❌ Image too large.*Max 20MB/);
  });
});

const FAKE_SECRET = "KEY=fake-secret-value-123";
const HANDLERS = { readImageHandler, preprocessImageHandler, describeImageHandler };

describe("a file that is not a real image is never opened as one", () => {
  const trapSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xi="http://www.w3.org/2001/XInclude" width="600" height="80"><text y="50"><xi:include href=".env" parse="text"/></text></svg>`;
  const linkTo = (target, name) => { const path = join(disk, name); rmSync(path, { force: true }); symlinkSync(target, path); return path; };

  for (const [name, handler] of Object.entries(HANDLERS)) {
    async function refuses(input) {
      const { content } = await handler(input);
      assert.deepEqual(content.map(({ type }) => type), ["text"]);
      assert.match(content[0].text, /^❌/);
      const all = JSON.stringify(content);
      assert.ok(!all.includes(FAKE_SECRET) && !all.includes(Buffer.from(FAKE_SECRET).toString("base64")));
    }

    test(`${name}: a link to .env, and .env as text in a .png`, async () => {
      const env = writeTmp(".env", FAKE_SECRET);
      await refuses({ path: linkTo(env, "logo.png") });
      await refuses({ path: writeTmp("copy.png", FAKE_SECRET) });
    });

    test(`${name}: a link to a key file that starts like an image`, async () => {
      const key = writeTmp("server.key", Buffer.concat([PNG_HEADER, Buffer.from(FAKE_SECRET)]));
      await refuses({ path: linkTo(key, "key.png") });
    });

    test(`${name}: an SVG that pulls in .env`, async () => {
      writeTmp(".env", FAKE_SECRET);
      await refuses({ path: writeTmp("trap.png", trapSvg) });
      await refuses({ data: Buffer.from(trapSvg).toString("base64") });
    });
  }

  test("preprocess_image still opens a real image by its path", async () => {
    const path = writeTmp("real.png", Buffer.from(MINIMAL_PNG_B64, "base64"));
    const { content } = await preprocessImageHandler({ path, size: 224 });
    assert.deepEqual(content.map(({ type }) => type), ["text", "image"]);
  });
});
