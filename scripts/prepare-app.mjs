import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const outputDirectory = path.join(projectRoot, "dist");

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(path.join(outputDirectory, "assets"), { recursive: true });

await Promise.all([
  cp(
    path.join(projectRoot, "index.html"),
    path.join(outputDirectory, "index.html")
  ),
  cp(
    path.join(projectRoot, "assets", "proxus-icon.png"),
    path.join(outputDirectory, "assets", "proxus-icon.png")
  )
]);
