#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const distEntry = resolve(here, "../dist/cli.js");
const srcEntry = resolve(here, "../src/cli.ts");

if (typeof Bun !== "undefined" && existsSync(srcEntry)) {
  const { main } = await import(srcEntry);
  await main(process.argv.slice(2));
} else if (existsSync(distEntry)) {
  const { main } = await import(distEntry);
  await main(process.argv.slice(2));
} else if (existsSync(srcEntry)) {
  // Node >= 22.18 supports running TypeScript directly via type stripping
  const { main } = await import(srcEntry);
  await main(process.argv.slice(2));
} else {
  console.error("wtsweep: could not locate dist/cli.js or src/cli.ts");
  process.exit(1);
}
