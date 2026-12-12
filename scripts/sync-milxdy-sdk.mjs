import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const source = process.argv.find(arg => arg.startsWith("--milxdy-repo="))?.slice("--milxdy-repo=".length);
if (!source) throw new Error("Provide --milxdy-repo=<checkout>");
const declarations = await readFile(resolve(source, "sdk/types/index.d.ts"));
const mirror = "sdk/milxdy-app-sdk.d.ts";
if (process.argv.includes("--check")) {
  if (!declarations.equals(await readFile(mirror))) throw new Error("SDK declarations have drifted");
} else {
  await writeFile(mirror, declarations);
}
