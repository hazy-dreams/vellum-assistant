import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "bun:test";

/** Relative links in tracked Markdown must point at a file that exists. */

const REPO_ROOT = join(import.meta.dir, "../../..");

function relativeLinks(markdown: string): string[] {
  const prose = markdown
    .replace(/^ *(```|~~~)[\s\S]*?^ *\1/gm, "")
    .replace(/`[^`\n]*`(?!\])/g, "");
  return [...prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
    .map((match) => match[1]!)
    .filter((link) => !/^(?:[a-z][a-z+.-]*:|#|\/|url$)/i.test(link));
}

function brokenLinks(path: string, markdown: string): string[] {
  return relativeLinks(markdown).filter((link) => {
    const target = decodeURIComponent(link.split("#")[0]!);
    return !existsSync(join(REPO_ROOT, dirname(path), target));
  });
}

describe("doc links guard", () => {
  test("a broken link is reported and code is ignored", () => {
    const sample = "[a](README.md) [b](gone.md#x) `[c](url)`";
    expect(brokenLinks("sample.md", sample)).toEqual(["gone.md#x"]);
  });

  test("every relative link resolves", () => {
    const files = execFileSync("git", ["ls-files", "*.md"], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    })
      .split("\n")
      .filter((path) => path && existsSync(join(REPO_ROOT, path)));
    expect(files.length).toBeGreaterThan(0);

    const broken = files.flatMap((path) =>
      brokenLinks(path, readFileSync(join(REPO_ROOT, path), "utf-8")).map(
        (link) => `${path}: ${link}`,
      ),
    );
    expect(broken).toEqual([]);
  });
});
