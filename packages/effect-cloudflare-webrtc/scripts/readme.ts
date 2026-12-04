// Writes the README.md of the package from the README of the repository,
// before `pnpm pack` and `pnpm publish` (the `prepack` script). The npm page
// shows this file, so each relative link becomes a link to GitHub.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryDir = resolve(packageDir, "../..");
const branch = "main";

function fail(message: string): never {
  console.error(`readme: ${message}`);
  process.exit(1);
}

function repositoryUrl(packageJson: unknown): string {
  if (typeof packageJson !== "object" || packageJson === null) {
    fail("package.json is not an object.");
  }
  if (!("repository" in packageJson)) fail("package.json has no repository.");
  const { repository } = packageJson;
  if (typeof repository !== "object" || repository === null) {
    fail("The repository of package.json is not an object.");
  }
  if (!("url" in repository) || typeof repository.url !== "string") {
    fail("The repository of package.json has no url.");
  }
  const match = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(
    repository.url
  );
  if (match === null) fail(`${repository.url} is not a GitHub repository.`);
  return `https://github.com/${match[1]}`;
}

const base = repositoryUrl(
  JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8"))
);

// A link to a file or a folder of the repository, relative to its root.
function githubLink(target: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) {
    return target;
  }
  const hashIndex = target.indexOf("#");
  const path = hashIndex === -1 ? target : target.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : target.slice(hashIndex);
  const file = resolve(repositoryDir, path);
  if (!existsSync(file))
    fail(`The README links to ${target}, which does not exist.`);
  const kind = statSync(file).isDirectory() ? "tree" : "blob";
  const repositoryPath = relative(repositoryDir, file)
    .split("\\")
    .join(posix.sep);
  return `${base}/${kind}/${branch}/${repositoryPath}${hash}`;
}

let inCode = false;
const lines = readFileSync(resolve(repositoryDir, "README.md"), "utf8")
  .split("\n")
  .map((line) => {
    if (line.trimStart().startsWith("```")) inCode = !inCode;
    if (inCode) return line;
    return line.replace(
      /\]\(([^)\s]+)\)/g,
      (_link, target: string) => `](${githubLink(target)})`
    );
  });

const header =
  "<!-- Made from the README of the repository by scripts/readme.ts. Edit that file. -->\n\n";
writeFileSync(resolve(packageDir, "README.md"), header + lines.join("\n"));
console.log("readme: wrote README.md from the README of the repository.");
