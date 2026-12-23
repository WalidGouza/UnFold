import { expect, test } from "vitest";
import { type Item, build, groups, revise, withoutPaths } from "./handoff";

const item = (id: string, group: (typeof groups)[number], text = id): Item => ({ id, group, label: text, block: `- ${text}`, on: true });

test("M8: paths inside the project become relative, and other absolute paths are left out", () => {
  const root = "D:\\Work\\Tea Shop (v2)";
  const clean = (text: string) => withoutPaths(text, root);
  expect(clean("See d:/work/tea shop (v2)/src/a.ts")).toBe("See ./src/a.ts");
  expect(clean("See D:\\Work\\Tea Shop (v2)\\src\\a.ts now")).toBe("See ./src/a.ts now");
  expect(clean("In D:\\Work\\Tea Shop (v2).")).not.toContain("Work");
  for (const text of ["C:\\Users\\Ann Lee\\notes.txt", "\\\\server\\share\\x", "file:///C:/Users/Ann/x", "/home/ann/x", "D:\\Work\\Tea Shop (v2)-old\\x"])
    expect(clean(`Look at ${text} now`)).not.toMatch(/Ann|ann|server|Work/);
  expect(clean("https://example.com/a and/or 12:30")).toBe("https://example.com/a and/or 12:30");
});

test("M8: a choice changes only its own part of an edited handoff", () => {
  const [purpose, one, two, git] = [item("Tea", "Purpose"), item("SQLite", "Decisions"), item("SQL", "Decisions"), item("main", "Git state")];
  const start = build("Shop", [purpose, one, two, git]);
  const edited = start.replace("Nothing in it", "My own words. Nothing in it") + "\nMy last line\n";
  // A longer block that starts the same isn't mistaken for it.
  const less = revise(edited, [purpose, one, two, git], [purpose, one, git])!;
  expect(less).toBe(edited.replace("\n\n- SQL\n", "\n"));
  const none = revise(less, [purpose, one, git], [purpose, git])!;
  expect(none).not.toContain("## Decisions");
  // Back in its own place, not at the end.
  const again = revise(none, [purpose, git], [purpose, one, git])!;
  expect(again).toMatch(/## Purpose\n\n- Tea\n\n## Decisions\n\n- SQLite\n\n## Git state/);
  expect(again).toContain("My last line");
  // An untouched text ends up as if it had been built that way.
  expect(revise(start, [purpose, one, two, git], [one])).toBe(build("Shop", [one]));
  expect(revise(build("Shop", [git]), [git], [purpose, git])).toBe(build("Shop", [purpose, git]));
  // What was edited can't be found, so it can't be removed by itself.
  expect(revise(start.replace("- Tea", "- Green tea"), [purpose, one, two, git], [one, two, git])).toBeNull();
});
