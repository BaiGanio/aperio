#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { isMainModule } from "../lib/helpers/mainModule.js";

const REPO_API = "https://api.github.com/repos/ggml-org/llama.cpp/releases";
const RELEASE_FILE = new URL("../lib/helpers/llamacpp/engine-release.json", import.meta.url);
const REQUEST_TIMEOUT_MS = 30_000;

export function engineReleaseFrom(stable, nightly, files) {
  const packages = Object.fromEntries(Object.entries(files).map(([system, { file }]) => {
    const name = `llama-${nightly.tag_name}-${file}`;
    const asset = nightly.assets.find(candidate => candidate.name === name);
    const sha = asset?.digest?.match(/^sha256:([0-9a-f]{64})$/)?.[1];
    if (!sha) throw new Error(`${nightly.tag_name} has no ${name} with a sha256`);
    return [system, { file, bytes: asset.size, sha }];
  }));
  const release = stable.tag_name.replace(/^v/, "");
  if (!/^\d+(\.\d+)+$/.test(release)) throw new Error(`strange release name: ${release.slice(0, 40)}`);
  return { release, build: nightly.tag_name, packages };
}

export function isNewer(next, current) {
  return Number(next.build.slice(1)) > Number(current.build.slice(1));
}

async function get(url) {
  const headers = process.env.GITHUB_TOKEN && url.startsWith(REPO_API) ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

async function newestStable(files) {
  const stable = await (await get(`${REPO_API}/latest`)).json();
  const pointer = stable.assets.find(({ name }) => name === "nightly-tag.txt");
  if (!pointer) throw new Error(`${stable.tag_name} does not name its build`);
  const build = (await (await get(pointer.browser_download_url)).text()).trim();
  if (!/^b\d+$/.test(build)) throw new Error(`${stable.tag_name} names a strange build: ${build.slice(0, 40)}`);
  return engineReleaseFrom(stable, await (await get(`${REPO_API}/tags/${build}`)).json(), files);
}

async function main() {
  const current = JSON.parse(readFileSync(RELEASE_FILE, "utf8"));
  const next = await newestStable(current.packages);
  const changed = isNewer(next, current);
  if (changed) writeFileSync(RELEASE_FILE, `${JSON.stringify(next, null, 2)}\n`);
  console.log(changed ? `engine ${current.release} (${current.build}) → ${next.release} (${next.build})` : `engine ${current.release} (${current.build}) is the newest stable release`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\nrelease=${next.release}\nbuild=${next.build}\n`);
}

if (isMainModule(import.meta.url)) await main();
