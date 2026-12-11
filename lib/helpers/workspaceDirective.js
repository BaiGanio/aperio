export function buildWorkspaceDirective(scratchDir, allowedPaths, projectRoot = process.cwd()) {
  const pathList = allowedPaths.map(p => `- \`${p}\``).join("\n");
  return (
    `## File system context\n` +
    `**Allowed folders** (read and write freely within these):\n${pathList}\n\n` +
    `When the user names a folder, project or repo, find the allowed folder whose last part has that name ` +
    `(ignore upper and lower case) and use its full path exactly as listed. An allowed folder is NOT inside ` +
    `the Aperio folder unless its listed path says so. If no allowed folder has that name, look inside the ` +
    `allowed folders, or tell the user to add the folder in Settings → Allowed folders.\n\n` +
    `**Aperio folder (project root):** \`${projectRoot}\`\n` +
    `When the user refers to Aperio's own files (e.g. "the README", "the config"), use absolute paths under ` +
    `it. Never guess paths like \`/home/user/...\` or \`~/...\`.\n\n` +
    `**Session scratch workspace:** \`${scratchDir}\`\n` +
    `Write generated artifacts here — generator scripts (e.g. pptx/xlsx builder .js), ` +
    `intermediate files, and final output files (pptx, xlsx, etc.). Create the directory if it ` +
    `does not exist. Do NOT write into \`skills/*/scratch/\`. Scripts run as ES modules ` +
    `(the project is \`type: module\`): use \`import x from 'pkg'\`, not \`require()\`. Files here are retained with the ` +
    `session and cleaned up automatically when it expires. ` +
    `The scratch workspace is only for generated output — it is not the only place you can write.`
  );
}
