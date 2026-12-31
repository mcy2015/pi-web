import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, jsx: { runtime: "automatic" } });
const { ModelSelector, filterModelOptions, groupModelOptions, projectDefaultRowAction, chooseProjectDefault } = await jiti.import("./ModelSelector.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(props) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(ModelSelector, {
        onChange() {},
        ...props,
      }),
    ),
  );
}

test("filters model options by model name, id, provider, and provider/id", () => {
  const options = [
    { provider: "anthropic", providerName: "Anthropic", modelId: "claude-opus-5", name: "Claude Opus 5" },
    { provider: "openai", providerName: "OpenAI", modelId: "gpt-6-luna", name: "GPT-6 Luna" },
    { provider: "acme", providerName: "Acme Gateway", modelId: "custom-one", name: "Custom One" },
  ];

  assert.deepEqual(filterModelOptions(options, "opus"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "gpt-6"), [options[1]]);
  assert.deepEqual(filterModelOptions(options, "acme/custom"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, "gateway"), [options[2]]);
  // Several words narrow one provider's models, in any order.
  assert.deepEqual(filterModelOptions(options, "gateway custom"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, "one  Acme"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, "anthropic gpt"), []);
  assert.deepEqual(filterModelOptions(options, "   "), options);
  assert.deepEqual(filterModelOptions(options, "nonexistent"), []);
});

test("groups models by provider and labels each group with the provider's display name", () => {
  const options = [
    { provider: "aiflashapi", providerName: "AI Flash API", modelId: "one", name: "One" },
    { provider: "aiflashapi", modelId: "two", name: "Two" },
    { provider: "commandcode", modelId: "three", name: "Three" },
  ];

  const groups = groupModelOptions(options);
  assert.deepEqual(groups.map((group) => group.provider), ["aiflashapi", "commandcode"]);
  assert.deepEqual(groups.map((group) => group.providerName), ["AI Flash API", "commandcode"]);
  assert.deepEqual(groups[0].options.map((option) => option.modelId), ["one", "two"]);
});

test("names a current model outside the scope from the loaded full list", () => {
  const html = render({
    options: [{ provider: "anthropic", modelId: "claude-opus-5", name: "Claude Opus 5" }],
    allOptions: [{ provider: "openai", modelId: "gpt-6-luna", name: "GPT-6 Luna" }],
    value: { provider: "openai", modelId: "gpt-6-luna" },
    onShowAll() {},
  });

  assert.match(html, /GPT-6 Luna/);
});

// fork: project-defaults — the row above "Default". The panel opens on a click, which static
// markup cannot give it; the row's decision and its pick are pure, so they are tested here.
const scope = [
  { provider: "anthropic", providerName: "Anthropic", modelId: "claude-opus-5", name: "Claude Opus 5" },
  { provider: "openai", providerName: "OpenAI", modelId: "gpt-6-luna", name: "GPT-6 Luna" },
];
const shown = { provider: "anthropic", modelId: "claude-opus-5" };
const ownDefault = (model = shown) => ({ model, thinkingLevel: "high", unavailable: false });

test("the project-default row offers the shown model to save, or to clear once it is the project's default", () => {
  const callbacks = { onSetProjectDefault() {}, onClearProjectDefault() {} };
  // No project default yet: the row saves the shown model, named as the scope lists it.
  assert.deepEqual(
    projectDefaultRowAction({ ...callbacks, value: shown, options: scope, projectDefault: null, showAll: false }),
    { kind: "set", option: scope[0] },
  );
  // The shown model is the project's default: the row clears it.
  assert.deepEqual(
    projectDefaultRowAction({ ...callbacks, value: shown, options: scope, projectDefault: ownDefault(), showAll: false }),
    { kind: "clear" },
  );
  // Another model is the project's default: the shown one is still offered to save.
  assert.deepEqual(
    projectDefaultRowAction({ ...callbacks, value: shown, options: scope, projectDefault: ownDefault({ provider: "openai", modelId: "gpt-6-luna" }), showAll: false }),
    { kind: "set", option: scope[0] },
  );
  // A project default nothing offers here is not in effect: the shown model is offered to save.
  assert.deepEqual(
    projectDefaultRowAction({ ...callbacks, value: shown, options: scope, projectDefault: { ...ownDefault(), unavailable: true }, showAll: false }),
    { kind: "set", option: scope[0] },
  );
});

test("the project-default row has nothing to offer under \"all\", for a model the scope does not list, or without what it needs", () => {
  const callbacks = { onSetProjectDefault() {}, onClearProjectDefault() {} };
  for (const selector of [
    // PUT /api/harness/project-defaults refuses a model outside the folder's scope.
    { ...callbacks, value: shown, options: scope, projectDefault: null, showAll: true },
    { ...callbacks, value: { provider: "openai", modelId: "gpt-6-luna" }, options: scope.filter((option) => option.provider !== "openai"), projectDefault: null, showAll: false },
    { ...callbacks, value: null, options: scope, projectDefault: null, showAll: false },
    { ...callbacks, value: undefined, options: scope, projectDefault: null, showAll: false },
    // An older server reports no project defaults.
    { ...callbacks, value: shown, options: scope, projectDefault: undefined, showAll: false },
    // Without the new props (a subagent profile form) nothing renders.
    { value: shown, options: scope, projectDefault: null, showAll: false },
    // Nor does an offer without its callback: no dead row.
    { onClearProjectDefault() {}, value: shown, options: scope, projectDefault: null, showAll: false },
    { onSetProjectDefault() {}, value: shown, options: scope, projectDefault: ownDefault(), showAll: false },
  ]) {
    assert.equal(projectDefaultRowAction(selector), null);
  }
});

test("a picked project-default row closes the menu and saves the shown model, or clears the project's default", () => {
  const picked = (selector) => {
    const calls = [];
    chooseProjectDefault({
      ...selector,
      setOpen: (open) => calls.push(["setOpen", open]),
      setFilter: (filter) => calls.push(["setFilter", filter]),
      onSetProjectDefault: (model) => calls.push(["set", model]),
      onClearProjectDefault: () => calls.push(["clear"]),
    });
    return calls;
  };

  // Save: the shown model, and the menu closes as a star does.
  assert.deepEqual(
    picked({ value: shown, options: scope, projectDefault: null, showAll: false }),
    [["setOpen", false], ["setFilter", ""], ["set", { provider: "anthropic", modelId: "claude-opus-5" }]],
  );
  // Clear: the shown model already is the project's default.
  assert.deepEqual(
    picked({ value: shown, options: scope, projectDefault: ownDefault(), showAll: false }),
    [["setOpen", false], ["setFilter", ""], ["clear"]],
  );
  // No row: nothing happens, and the menu stays open.
  assert.deepEqual(
    picked({ value: shown, options: scope, projectDefault: null, showAll: true }),
    [],
  );
});

test("the project-default copy names the model, and every string keeps English's placeholders", async () => {
  const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
  const { translateMessage } = await jiti.import("@/lib/i18n/format.ts");
  const t = (key, params) => translateMessage("en", key, { en: enLocale.messages }, params);
  assert.equal(t("harness.projectDefaults.setRow", { model: "Claude Opus 5" }), "Set as this project's default: Claude Opus 5");
  assert.equal(t("harness.projectDefaults.clearRow"), "Clear this project's default");

  // The notices the hook sends: each param lands in its text, which a mistyped placeholder would leave as `{name}`.
  const notices = [
    ["savedModel", { model: "anthropic/claude-opus-5" }],
    ["clearedModel"],
    ["saveFailed", { error: "Model not available: x/y" }],
    ["clearFailed", { error: "HTTP 503" }],
    ["unavailable", { model: "x/y" }],
    ["globalSavedShadowed", { model: "a/b", project: "x/y" }],
  ];
  for (const [name, params] of notices) {
    const text = t(`harness.projectDefaults.${name}`, params);
    for (const [param, value] of Object.entries(params ?? {})) {
      assert.ok(text.includes(value), `${name} carries {${param}}`);
    }
    assert.doesNotMatch(text, /\{\w+\}/, `${name} has no unfilled placeholder`);
  }
  // The built-in locales carry the keys with the same placeholders (registry.test.mjs checks parity).
  const { getSupportedLocales, getLocalePlugin } = await jiti.import("@/lib/i18n/registry");
  for (const id of getSupportedLocales()) {
    assert.equal(typeof getLocalePlugin(id).messages["harness.projectDefaults.setRow"], "string", id);
  }
});
