import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(root, "audience-dist");
mkdirSync(output, { recursive: true });

for (const [source, destination] of [
  ["src/audience-dashboard/index.html", "index.html"],
  ["src/audience-dashboard/dashboard.css", "dashboard.css"],
  ["src/scripts/audience-dashboard.js", "audience-dashboard.js"]
]) {
  copyFileSync(resolve(root, source), resolve(output, destination));
}
