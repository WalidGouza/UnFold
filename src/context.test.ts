import { expect, test } from "vitest";
import type { Checkpoint } from "./api";
import { MAX_TEXT, aboutStep, leaveOut, startsFirst } from "./context";

test("A02: the least important text makes room, and a repeat goes once", () => {
  const { reasons, used } = leaveOut([
    { key: "note", text: "é".repeat(MAX_TEXT - 10) },
    { key: "fact", text: "Sells tea" },
    { key: "decision", text: " sells  TEA\n" },
    { key: "file", text: "Too long to fit" },
    { key: "commit", text: "x" },
  ]);
  expect([...reasons]).toEqual([["decision", "repeated"], ["file", "room"]]);
  expect(used).toBe(MAX_TEXT);
});

test("the start of every file comes before the rest", () => {
  const part = (path: string, place: string) => ({ path, place, text: "" });
  const parts = [part("a", "1"), part("a", "2"), part("b", "1")];
  expect(startsFirst(parts).map(({ path, place }) => path + place)).toEqual(["a1", "b1", "a2"]);
});

test("only a commit since the checkpoint, with the step's words, is worth a look", () => {
  const checkpoint = { createdAt: new Date(2026, 11, 20).getTime(), nextStep: "Fix login validation" } as Checkpoint;
  const commit = (id: string, date: string, subject: string) => ({ id, date, subject });
  const found = aboutStep(checkpoint, [
    commit("a", "2026-12-21", "Add validation to the login form"),
    commit("b", "2026-12-19", "Fix login validation"),
    commit("c", "2026-12-21", "Restyle the login page"),
  ]);
  expect(found.map(({ id }) => id)).toEqual(["a"]);
  expect(aboutStep({ ...checkpoint, nextStep: "" }, found)).toEqual([]);
  expect(aboutStep(undefined, found)).toEqual([]);
});
