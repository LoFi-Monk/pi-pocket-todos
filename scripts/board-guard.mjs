// ADR 0033 in code: the board's record lives in its own git, not the code
// repo's. ADR 0056 says why a check, not a .gitignore line: the .gitignore
// half hides board/, but a line can be deleted and `git add -f` walks past
// it, so this check reads what is really staged.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * True for a path under the board folder; Windows compares case-insensitively.
 * @param {string} filePath
 */
export function isBoardPath(filePath) {
    return String(filePath ?? "")
        .replace(/\\/g, "/")
        .toLowerCase()
        .startsWith("board/");
}

/**
 * The refusal line for 1 staged path, or undefined when the path may land.
 * @param {string} filePath
 */
export function boardRefusal(filePath) {
    if (!isBoardPath(filePath)) return undefined;
    return `${filePath}: the board's record has its own git; commit it there`;
}

/**
 * The staged added or modified paths: a delete is never listed, so it passes.
 * `-z` reads NUL-separated, unquoted paths: git quotes a non-ASCII, quoted or
 * multi-line path by default, and a quoted path would hide the board folder.
 */
function stagedPaths(cwd = process.cwd()) {
    const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], {
        cwd,
        encoding: "utf8",
    });
    return out.split("\0").filter((line) => line.length > 0);
}

/** Every refusal for the staged paths in a repo; empty means the commit may land. */
function boardRefusals(cwd = process.cwd()) {
    return stagedPaths(cwd)
        .map(boardRefusal)
        .filter((line) => line !== undefined);
}

function main() {
    let refusals;
    try {
        refusals = boardRefusals();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`board guard: ${message}\n`);
        process.exit(1);
    }
    if (refusals.length > 0) {
        for (const line of refusals) process.stderr.write(`board guard: ${line}\n`);
        process.exit(1);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
