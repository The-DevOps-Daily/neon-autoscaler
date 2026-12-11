import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

// .state/project.json holds the test project's ids and connection strings (gitignored).
const FILE = ".state/project.json";
export const loadState = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null);
export function saveState(s) {
  mkdirSync(".state", { recursive: true });
  writeFileSync(FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
}
