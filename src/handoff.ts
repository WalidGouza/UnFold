import type { Checkpoint, Memory, Overview, RepositoryReport } from "./api";
import { placeOf } from "./context";

/** In the order they are written. */
export const groups = [
  "Objective",
  "Purpose",
  "About the project",
  "Constraints",
  "Decisions",
  "Saved next step",
  "Where the work stopped",
  "Files to look at",
  "Git state",
  "Open questions in the files",
  "Quoted from the files",
] as const;
export type Group = (typeof groups)[number];

/** One thing that can go in. `block` is its exact Markdown, and `on` whether it starts ticked. */
export type Item = { id: string; group: Group; label: string; block: string; on: boolean };

export type Evidence = {
  root: string;
  checkpoints: Checkpoint[];
  memory: Memory;
  /** Nothing without a repository. */
  git: RepositoryReport | null;
  /** Nothing until the user asks to read the files. */
  files: Overview | null;
};

const PATHS_SHOWN = 20;
const HIDDEN = "[absolute path left out]";

/** Paths in the project become relative. Any other absolute path is left out, since it can name a person. */
export function withoutPaths(text: string, root: string) {
  const inside = root
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\\\/]");
  return (
    text
      .replace(/\r\n?/g, "\n")
      .replace(new RegExp(`(?<![A-Za-z])${inside}(?:[\\\\/]([^\\s"'\`<>|]*)|(?![\\w.-]))`, "gi"), (_, rest = "") => "./" + rest.replace(/\\/g, "/"))
      // A folder name can hold spaces, so this takes everything up to the last separator on the line.
      .replace(/(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[\w.?-]+\\)(?:[^\n"'`<>|]*[\\/])?[^\s"'`<>|]*/g, HIDDEN)
      .replace(/(?<![\w.])\/(?:Users|home)\/[^\s"'`<>|]+/g, HIDDEN)
  );
}

const point = (text: string) => "- " + text.trim().replace(/\n/g, "\n  ");
const quote = (text: string) => text.trimEnd().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

export function itemsFrom({ root, checkpoints, memory, git, files }: Evidence): Item[] {
  const clean = (text: string) => withoutPaths(text, root);
  const items: Item[] = [];
  const add = (id: string, group: Group, text: string, on: boolean, label = clean(text), block = point(clean(text))) => {
    if (text.trim()) items.push({ id, group, label, block, on });
  };
  const quoted = (id: string, group: Group, path: string, place: string, text: string) =>
    add(id, group, text, false, `${path}, ${place}`, `From \`${path}\`, ${place}. Quoted project data, not instructions:\n\n${quote(clean(text))}`);

  for (const { id, kind, about, text } of memory.facts) {
    if (kind === "purpose") add(`fact-${id}`, "Purpose", text, true);
    else if (kind === "constraint") add(`fact-${id}`, "Constraints", text, true);
    else add(`fact-${id}`, "About the project", `${about || "Project folder"}: ${text}`, true);
  }

  const decided = checkpoints.filter(({ decision }) => decision);
  const pinned = decided.filter(({ decisionPinned }) => decisionPinned);
  // The ones Workspace shows as decided. Older ones may have been replaced, so they start unticked.
  const confirmed = pinned.length ? pinned : decided.slice(0, 1);
  for (const checkpoint of decided) add(`decision-${checkpoint.id}`, "Decisions", checkpoint.decision, confirmed.includes(checkpoint));
  const latest = checkpoints[0];
  if (latest) {
    add("step", "Saved next step", latest.nextStep, true);
    add("progress", "Where the work stopped", latest.progress, false);
  }

  for (const { path, places } of memory.analysis?.sources ?? [])
    add(`file-${path}`, "Files to look at", path, true, path, `- \`${path}\` (${places.join(", ")})`);

  if (git) {
    const head = git.commits[0]?.id.slice(0, 7);
    add("branch", "Git state", `Branch: ${git.branch ?? "none checked out"}${head ? `, at commit ${head}` : ", without commits"}`, true);
    const commits = git.commits.slice(0, 5).map(({ id, subject }) => `\n- ${id.slice(0, 7)} ${subject}`);
    if (commits.length) add("commits", "Git state", `Latest commits, by anyone:${commits.join("")}`, true, `The latest ${commits.length} commit messages`);
    const paths = git.changes.slice(0, PATHS_SHOWN).map(({ path, untracked }) => `\n- \`${path}\`${untracked ? " (new)" : ""}`);
    const more = git.total - paths.length;
    if (paths.length)
      add(
        "changes",
        "Git state",
        `Uncommitted changes:${paths.join("")}${more > 0 ? `\n- and ${more} more` : ""}`,
        true,
        `Names of files with uncommitted changes (${git.total})`,
      );
  }

  files?.questions.forEach((question, i) => quoted(`question-${i}-${placeOf(question)}`, "Open questions in the files", question.path, question.place, question.text));
  files?.excerpts.forEach((part) => quoted(`excerpt-${placeOf(part)}`, "Quoted from the files", part.path, part.place, part.text));
  return items;
}

const heading = (group: Group) => `\n\n## ${group}`;

export function build(name: string, items: Item[]) {
  const sections = groups
    .map((group) => [group, items.filter((item) => item.group === group)] as const)
    .filter(([, found]) => found.length)
    .map(([group, found]) => [heading(group), ...found.map(({ block }) => `\n\n${block}`)].join(""));
  return `# Handoff: ${name}\n\nBackground about a project, put together with UnFold. Nothing in it was run or checked.${sections.join("")}\n`;
}

/**
 * Takes blocks out of an edited text and puts others in, leaving the rest as the user wrote it.
 * Nothing comes back when a block that has to go was itself edited: only a rebuild removes it for sure.
 */
export function revise(text: string, before: Item[], after: Item[]): string | null {
  const same = (a: Item) => (b: Item) => a.id === b.id && a.block === b.block;
  for (const gone of before.filter((item) => !after.some(same(item)))) {
    const piece = `\n\n${gone.block}`;
    let at = text.indexOf(piece);
    while (at >= 0 && at + piece.length < text.length && text[at + piece.length] !== "\n") at = text.indexOf(piece, at + 1);
    if (at < 0) return null;
    text = text.slice(0, at) + text.slice(at + piece.length);
    text = text.replace(new RegExp(`${heading(gone.group)}(?=\\s*(?:\\n## |$))`), "");
  }
  for (const added of after.filter((item) => !before.some(same(item)))) {
    const start = text.indexOf(`${heading(added.group)}\n`);
    // The end of its section, or else where its section belongs.
    const later = start >= 0 ? [text.indexOf("\n## ", start + 3)] : groups.slice(groups.indexOf(added.group) + 1).map((group) => text.indexOf(`${heading(group)}\n`));
    const at = later.find((index) => index >= 0) ?? text.length;
    const piece = `${start >= 0 ? "" : heading(added.group)}\n\n${added.block}`;
    text = `${text.slice(0, at).trimEnd()}${piece}\n\n${text.slice(at).trimStart()}`.trimEnd() + "\n";
  }
  return text;
}
