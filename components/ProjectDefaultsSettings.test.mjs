import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, jsx: { runtime: "automatic" } });
const {
  ProjectDefaultsSettings,
  projectLabel,
  modelValue,
  parseModelValue,
  modelOptionGroups,
  modelAvailability,
  modelSelectOptions,
  projectDefaultStatus,
  levelOptions,
  appendPendingRow,
  canAddProject,
  canChooseLevel,
  rowsFromList,
  rowFromSave,
  replaceRow,
} = await jiti.import("./ProjectDefaultsSettings.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render() {
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(ProjectDefaultsSettings)));
}

const LIST = [
  { id: "claude-opus-5", name: "Claude Opus 5", provider: "anthropic", providerName: "Anthropic" },
  { id: "claude-haiku-5", name: "Claude Haiku 5", provider: "anthropic", providerName: "Anthropic" },
  { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "openai", providerName: "" },
  { id: "openai/gpt-5", name: "GPT-5", provider: "gateway", providerName: "Acme Gateway" },
];

function listed(overrides = {}) {
  return {
    key: "/srv/pi-web",
    root: "/srv/pi-web",
    model: { provider: "anthropic", modelId: "claude-opus-5" },
    rootExists: true,
    projectFile: "synced",
    ...overrides,
  };
}

test("the status line shows the first thing that applies, in order", () => {
  const model = { provider: "anthropic", modelId: "claude-opus-5" };
  const gone = { ...listed(), model, rootExists: false, projectFile: "missing" };
  assert.equal(projectDefaultStatus(gone, LIST), "rootMissing", "a folder that is gone comes first");

  const unavailable = { ...listed(), model: { provider: "x", modelId: "y" }, projectFile: "missing" };
  assert.equal(projectDefaultStatus(unavailable, LIST), "unavailableShort", "before the project file's state");
  assert.equal(projectDefaultStatus({ ...unavailable, rootExists: false }, LIST), "rootMissing", "but after the folder");

  const unsynced = { ...listed(), model, sync: { ok: false, error: "EACCES" }, projectFile: "differs" };
  assert.equal(projectDefaultStatus(unsynced, LIST), "fileUnsynced", "the last save's failure before the file's state");

  assert.equal(projectDefaultStatus({ ...listed(), projectFile: "differs" }, LIST), "fileDiffers");
  assert.equal(projectDefaultStatus({ ...listed(), projectFile: "unreadable" }, LIST), "fileDiffers", "an unreadable file reads as a drifted one");
  assert.equal(projectDefaultStatus({ ...listed(), projectFile: "missing" }, LIST), "fileMissing");
  assert.equal(projectDefaultStatus({ ...listed(), projectFile: "missing", exclude: { ok: true, note: "subfolder" } }, LIST), "fileMissing", "before the git note");

  assert.equal(projectDefaultStatus({ ...listed(), exclude: { ok: true, note: "subfolder" } }, LIST), "subfolderNote");
  assert.equal(projectDefaultStatus(listed(), LIST), null, "a synced row has nothing to say");
  assert.equal(projectDefaultStatus(listed(), null), null, "nor one whose model list is not loaded");
  assert.equal(projectDefaultStatus({ ...listed(), pending: true, projectFile: undefined }, LIST), null, "nor a pending row");
});

test("the model select groups by provider, names the group after the display name, and keeps a saved model the list lacks", () => {
  const groups = modelOptionGroups(LIST);
  assert.deepEqual(groups.map((group) => [group.provider, group.label, group.options.map((option) => option.label)]), [
    ["anthropic", "Anthropic", ["Claude Opus 5", "Claude Haiku 5"]],
    ["openai", "openai", ["GPT-6 Luna"]],
    ["gateway", "Acme Gateway", ["GPT-5"]],
  ]);

  // A value survives an id with `/` or `:` in it.
  const value = groups[2].options[0].value;
  assert.deepEqual(parseModelValue(value), { provider: "gateway", modelId: "openai/gpt-5" });
  assert.equal(parseModelValue("not json"), null);
  assert.equal(parseModelValue('["a"]'), null);

  const offered = { provider: "anthropic", modelId: "claude-opus-5" };
  const gone = { provider: "x", modelId: "y" };
  assert.equal(modelAvailability(LIST, offered), true);
  assert.equal(modelAvailability(LIST, gone), false);
  assert.equal(modelAvailability(null, offered), null, "unknown until the list loaded");
  assert.equal(modelAvailability(LIST, undefined), null);

  const { fallback: none } = modelSelectOptions(LIST, offered, "Not available");
  assert.equal(none, null, "an offered model is one of the options");
  const { groups: kept, fallback } = modelSelectOptions(LIST, gone, "Not available in this project");
  assert.equal(kept.length, 3, "the groups are still offered");
  assert.deepEqual(fallback, { value: modelValue(gone), label: "y — Not available in this project" });
  const { fallback: waiting } = modelSelectOptions(null, gone, "Not available in this project");
  assert.deepEqual(waiting, { value: modelValue(gone), label: "y" }, "unmarked while the list is unknown");
});

test("the level select offers Automatic first, then the model's levels, keeping a saved level the list lacks", () => {
  assert.deepEqual(levelOptions(["low", "high"], undefined), ["low", "high"]);
  assert.deepEqual(levelOptions(["low", "high"], "high"), ["low", "high"]);
  assert.deepEqual(levelOptions(["low"], "high"), ["low", "high"]);
  assert.deepEqual(levelOptions(undefined, "high"), ["high"]);
  assert.deepEqual(levelOptions(undefined, undefined), []);
});

test("a project's label is its last path segment, on either separator", () => {
  assert.equal(projectLabel("/srv/pi-web"), "pi-web");
  assert.equal(projectLabel("C:\\srv\\pi-web"), "pi-web");
  assert.equal(projectLabel("/"), "/");
});

test("a path typed in the box becomes a pending row that saves nothing until a model is chosen in it", () => {
  assert.equal(canAddProject(""), false);
  assert.equal(canAddProject("   "), false);
  assert.equal(canAddProject(" ~/pi-web "), true);

  const rows = appendPendingRow([], "  ~/pi-web ");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { key: "pending:~/pi-web", root: "~/pi-web", pending: true, rootExists: true });
  assert.equal(canChooseLevel(rows[0]), false, "no model yet: no level to save");
  assert.equal(projectDefaultStatus(rows[0], LIST), null, "nothing to report before anything is saved");
  assert.equal(appendPendingRow(rows, "~/pi-web").length, 1, "the same path twice makes one row");
  assert.equal(appendPendingRow(rows, "/srv/other").length, 2);
  assert.equal(appendPendingRow(rows, "   ").length, 1, "an empty box adds nothing");

  // Choosing a model in the row is the PUT { cwd, model }; its answer replaces the pending
  // row, under the server's key and normalized root.
  const answer = {
    key: "/users/me/pi-web",
    entry: { root: "/users/me/pi-web", model: { provider: "anthropic", modelId: "claude-opus-5" }, thinkingLevel: "high" },
    sync: { ok: true, replaced: ["defaultModel"] },
    exclude: { ok: true, note: "subfolder" },
  };
  const saved = replaceRow(rows, "pending:~/pi-web", rowFromSave(answer.key, answer));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].pending, undefined);
  assert.equal(saved[0].root, "/users/me/pi-web");
  assert.equal(saved[0].projectFile, "synced");
  assert.deepEqual(saved[0].replaced, ["defaultModel"]);
  assert.equal(canChooseLevel(saved[0]), true);
  assert.equal(projectDefaultStatus(saved[0], LIST), "subfolderNote");
  assert.equal(projectDefaultStatus({ ...saved[0], sync: { ok: false, error: "disk full" } }, LIST), "fileUnsynced");

  // A failed copy leaves the row unsynced; a clean save has no replaced notice.
  const failed = rowFromSave("k", { ...answer, sync: { ok: false, error: "EACCES" } });
  assert.equal(failed.projectFile, "differs");
  assert.equal(failed.replaced, undefined);

  // A path typed another way that is an existing row's project merges into that row.
  const existing = rowsFromList([listed(), listed({ key: "b", root: "/srv/b", model: { provider: "openai", modelId: "gpt-6-luna" } })]);
  assert.equal(existing.length, 2);
  const merged = replaceRow([...existing, rows[0]], "pending:~/pi-web", rowFromSave("/srv/pi-web", answer));
  assert.equal(merged.length, 2, "the pending row and the row it duplicates become one");
  assert.equal(merged[0].key, "/srv/pi-web");
  assert.equal(merged[0].root, answer.entry.root);
  assert.equal(merged[1].key, "b");
});

test("the list keeps entries with a model and drops ones without", () => {
  assert.deepEqual(rowsFromList(null), []);
  assert.deepEqual(rowsFromList([listed({ thinkingLevel: "high" }), listed({ key: "x", model: undefined }), null, listed({ model: { provider: "", modelId: "m" } })]), [
    { ...listed(), thinkingLevel: "high" },
  ]);
});

test("the section names itself, offers the add box, and adds nothing from an empty box", () => {
  const html = render();
  assert.match(html, /id="settings-project-defaults-heading"[^>]*>Project default models</);
  assert.match(html, /The model and reasoning level new sessions start with in each project\./);
  assert.match(html, /placeholder="\/absolute\/path\/to\/project, or ~\/project"/);
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled=""[^>]*>Add project</);
});

test("every Settings string keeps English's placeholders in the built-in locales", async () => {
  const { readFile } = await import("node:fs/promises");
  const fragment = JSON.parse(await readFile(new URL("../lib/harness/i18n-project-defaults.json", import.meta.url), "utf8"));
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();
  const { getSupportedLocales, getLocalePlugin } = await jiti.import("@/lib/i18n/registry");
  for (const key of Object.keys(fragment)) {
    if (!/^harness\.projectDefaults\.(title|description|empty|placeholder|add|chooseModel|levelAuto|remove|saving|loadFailed|modelsLoadFailed|rootMissing|fileUnsynced|fileDiffers|fileMissing|subfolderNote|replaced|unavailableShort|removeFailed|rowSaveFailed)$/.test(key)) continue;
    for (const id of getSupportedLocales()) {
      const text = getLocalePlugin(id).messages[key];
      assert.equal(typeof text, "string", `${key} is in ${id}`);
      assert.deepEqual(placeholders(text), placeholders(fragment[key].en), `${key} in ${id}`);
    }
  }
});
