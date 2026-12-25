// Settings › MCP's form: a listed server's source tags, the edit pane's kept rows, a
// description-only save without a Test, a removed row with one, the edit's Undo, an add
// through the form, and the kept rows' buttons inside a phone's viewport.
//
// Nothing here touches the keychain: the fixture holds literal and `${VAR}` values only,
// the Keychain source is read as an option and never picked, and the Tests the pane
// runs connect to 127.0.0.1:9, which refuses at once.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Both switched off, so no session's host connects to them; Edit and the form
// work the same on a switched-off entry.
const SERVERS = {
  docs: {
    url: "http://127.0.0.1:9/mcp",
    headers: { "X-Api-Key": "lit-value-1", "X-Env": "${MY_VAR}" },
    description: "before-edit",
    timeout: 90,
    enabled: false,
  },
  local: { command: "node", args: ["server.js"], env: { TOKEN: "abc" }, enabled: false },
};

export function createMcpFormFixtures({ agentDir }) {
  const file = join(agentDir, "mcp.json");
  writeFileSync(file, `${JSON.stringify({ mcpServers: SERVERS }, null, 2)}\n`);
  return { file };
}

const flat = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const listingRow = (settings, name) => settings.locator(`.config-sidebar-item[aria-label^="${name}:"]`);
const detailTitle = (settings) => settings.locator(".config-detail-title").last();
const paneTitle = async (settings) => flat(await detailTitle(settings).innerText().catch(() => ""));
const detailHeader = (settings) => settings.locator(".config-detail-header");
/** The value cell after the detail grid's label with exactly this text. */
const valueCell = (settings, label) => settings.locator(".config-detail-grid-label", { hasText: new RegExp(`^${label}$`) })
  .locator("xpath=following-sibling::div[1]");
const keptInputs = (settings) => settings.locator("fieldset input[readonly]");
/** The row a kept row's name box sits in: the nearest ancestor that holds a button. */
const rowOf = (input) => input.locator("xpath=ancestor::div[.//button][1]");
const editedNotice = (settings) => settings.locator('[role="status"].config-notice').filter({ hasText: /^Saved changes to docs in / });
const isTest = (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/mcp/test";

async function poll(read, timeout, what) {
  const deadline = Date.now() + timeout;
  while (!(await read())) {
    if (Date.now() > deadline) assert.fail(`${what} did not happen within ${timeout} ms`);
    await delay(200);
  }
}

function watch(page, errors) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (event) => { if (event.type() === "error") errors.push(event.text()); });
  page.on("response", (response) => {
    if (response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
  });
}

async function openSettings(page, base) {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  const settingsButton = page.getByRole("button", { name: "Settings", exact: true });
  const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
  // Neither is up at domcontentloaded: wait for whichever this layout shows. On a phone the
  // bottom bar sits off-screen (visible, but left of the viewport) until the sidebar is shown.
  await Promise.race([
    settingsButton.waitFor({ state: "visible", timeout: 60_000 }),
    showSidebar.waitFor({ state: "visible", timeout: 60_000 }),
  ]).catch(() => {});
  const inView = async (locator) => {
    const box = await locator.boundingBox();
    return Boolean(box) && box.x >= 0 && box.x + box.width <= page.viewportSize().width;
  };
  if (!(await inView(settingsButton))) await showSidebar.click();
  await settingsButton.click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.waitFor();
  await settings.getByRole("button", { name: "MCP", exact: true }).click();
  await listingRow(settings, "docs").waitFor();
  return settings;
}

/** A row is clicked even when it is already the selected one: on a phone the detail is in the
 *  DOM but inert until its row is clicked, and on a desktop the click closes an open pane. */
async function openDetail(settings, name) {
  await listingRow(settings, name).click();
  await detailTitle(settings).filter({ hasText: new RegExp(`^${name}$`) }).waitFor();
}

async function openEditor(settings, name) {
  if ((await paneTitle(settings)) !== `Edit ${name}`) {
    await openDetail(settings, name);
    await detailHeader(settings).getByRole("button", { name: "Edit", exact: true }).click();
  }
  await detailTitle(settings).filter({ hasText: new RegExp(`^Edit ${name}$`) }).waitFor();
}

/** The kept row whose read-only name box holds this value, resolved when called. */
async function keptRow(settings, value) {
  const index = await keptInputs(settings).evaluateAll((els, v) => els.findIndex((el) => el.value === v), value);
  assert.ok(index >= 0, `no kept row named ${value}`);
  return rowOf(keptInputs(settings).nth(index));
}

/** The pane's buttons are disabled while a change is on its way (a Test included). */
async function waitEnabled(locator) {
  await poll(async () => locator.isEnabled(), 60_000, `${flat(await locator.textContent())} enabled`);
}

export async function checkMcpForm({ browser, base, artifacts, fixture }) {
  const servers = () => JSON.parse(readFileSync(fixture.file, "utf8")).mcpServers;
  const shot = (page, name) => page.screenshot({ path: join(artifacts, `mcp-form-${name}.png`) });

  // ---------------------------------------------------------------- desktop
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  await desktop.tracing.start({ screenshots: true, snapshots: true });
  const page = await desktop.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  watch(page, errors);
  let tests = 0;
  page.on("request", (request) => { if (isTest(request)) tests += 1; });
  try {
    const settings = await openSettings(page, base);

    // 1. The detail says where each header comes from. A global entry's `${MY_VAR}` reads
    //    as "From MY_VAR", or as the warning when Pi Web's own environment does not set it.
    await openDetail(settings, "docs");
    const headers = valueCell(settings, "Headers");
    await headers.waitFor();
    await shot(page, "1-detail");
    const tags = flat(await headers.innerText());
    assert.ok(tags.includes("X-Api-Key") && tags.includes("In plain text, in mcp.json"), `the literal header's tag: ${tags}`);
    assert.ok(tags.includes("X-Env") && /From MY_VAR|MY_VAR is not set in Pi Web's environment/.test(tags), `the variable header's tag: ${tags}`);
    assert.equal(await detailHeader(settings).getByRole("button", { name: "Edit", exact: true }).isVisible(), true, "Edit beside Test");

    // 2. The editor opens on the stored server: every stored value a kept row.
    await openEditor(settings, "docs");
    await shot(page, "2-editor");
    assert.equal(await paneTitle(settings), "Edit docs");
    const kept = await keptInputs(settings).evaluateAll((els) => els.map((el) => el.value));
    assert.deepEqual(kept, ["X-Api-Key", "X-Env"], "one kept row per stored header");
    for (const name of kept) {
      const buttons = (await (await keptRow(settings, name)).getByRole("button").allTextContents()).map(flat);
      assert.deepEqual(buttons, ["Replace…", "Remove"], `${name}'s row offers Replace… and Remove`);
    }
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    await detailTitle(settings).filter({ hasText: /^docs$/ }).waitFor();

    // 3. A description alone is saved without a Test, and nothing else in the entry moves.
    await openEditor(settings, "docs");
    await settings.getByLabel("Description", { exact: true }).fill("after-edit");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await detailTitle(settings).filter({ hasText: /^docs$/ }).waitFor();
    await editedNotice(settings).waitFor();
    await shot(page, "3-description-saved");
    const saved = servers().docs;
    assert.equal(saved.description, "after-edit");
    assert.equal(saved.timeout, 90, "a key the form did not send stays");
    assert.deepEqual(Object.keys(saved.headers).sort(), ["X-Api-Key", "X-Env"]);
    assert.equal(saved.enabled, false);
    assert.equal(tests, 0, "a description alone is not tested");

    // 4. The edit's Undo puts the previous entry back.
    await editedNotice(settings).getByRole("button", { name: "Undo", exact: true }).click();
    await poll(async () => servers().docs.description === "before-edit", 10_000, "the edit's Undo");
    assert.deepEqual(servers().docs.headers, SERVERS.docs.headers, "Undo restores the removed-by-edit state");

    // 5. A removed row is a change to what a connection sends: saved, then tested once.
    await openEditor(settings, "docs");
    const envRow = await keptRow(settings, "X-Env");
    await envRow.getByRole("button", { name: "Remove", exact: true }).click();
    await envRow.getByRole("button", { name: "Keep", exact: true }).waitFor();
    await shot(page, "5-row-removed");
    const firstTest = page.waitForResponse((response) => isTest(response.request()), { timeout: 60_000 });
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await detailTitle(settings).filter({ hasText: /^docs$/ }).waitFor();
    await firstTest;
    await poll(() => servers().docs && Object.keys(servers().docs.headers).length === 1, 10_000, "the saved entry");
    assert.deepEqual(Object.keys(servers().docs.headers), ["X-Api-Key"]);
    assert.equal(tests, 1, "one Test after the removed row");

    // 6. An add through the form: a new row defaults to Literal, the Keychain option is
    //    readable on every platform and enabled only where a login keychain is.
    const add = settings.getByRole("button", { name: "Add MCP", exact: true });
    await waitEnabled(add);
    await add.click();
    await settings.getByRole("button", { name: "Form", exact: true }).click();
    await settings.getByLabel("Name", { exact: true }).fill("added");
    await settings.getByRole("button", { name: "Remote (HTTP)", exact: true }).click();
    await settings.getByLabel("URL", { exact: true }).fill("http://127.0.0.1:9/mcp");
    await settings.getByRole("button", { name: "Add header", exact: true }).click();
    // The OAuth client secret is a row with a Source of its own (and no name box), so every
    // box below is taken from the header's row, not from the fieldset's last match.
    const traceRow = rowOf(settings.locator("fieldset input[aria-label='Name']").last());
    await traceRow.locator("input[aria-label='Name']").fill("X-Trace");
    await traceRow.locator("input[aria-label='Value']").fill("trace-value");
    const source = traceRow.locator("select[aria-label='Source']");
    const picked = await source.evaluate((el) => ({ value: el.value, text: el.selectedOptions[0]?.textContent, options: [...el.options].map((o) => `${o.value}:${o.textContent}:${o.disabled ? "disabled" : "enabled"}`) }));
    assert.equal(picked.value, "literal", `a header not named like a secret starts as Literal: ${JSON.stringify(picked)}`);
    const keychain = source.locator("option", { hasText: /^Keychain$/ });
    assert.equal(await keychain.count(), 1, "the Keychain option is listed on every platform");
    // Until GET /api/mcp/form answers, the option is disabled whatever the platform.
    const disabled = process.platform !== "darwin";
    await poll(async () => (await keychain.evaluate((option) => option.disabled)) === disabled, 15_000, `Keychain ${disabled ? "disabled" : "enabled"}`);
    await shot(page, "6-add-form");
    const secondTest = page.waitForResponse((response) => isTest(response.request()), { timeout: 60_000 });
    await settings.getByRole("button", { name: "Add", exact: true }).click();
    await listingRow(settings, "added").waitFor();
    await secondTest;
    await poll(() => servers().added?.headers?.["X-Trace"] === "trace-value", 10_000, "the added entry");
    assert.equal(servers().added.url, "http://127.0.0.1:9/mcp");
    assert.equal(tests, 2, "one Test after the add");
    assert.deepEqual(servers().local, SERVERS.local, "the entry the form never opened is as it was");
  } catch (error) {
    await shot(page, "failure");
    throw error;
  } finally {
    await desktop.tracing.stop();
    await desktop.close();
  }
  assert.deepEqual(errors, [], "browser errors (desktop)");

  // ------------------------------------------------------------------ phone
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US" });
  await phone.tracing.start({ screenshots: true, snapshots: true });
  const small = await phone.newPage();
  small.setDefaultTimeout(30_000);
  const phoneErrors = [];
  watch(small, phoneErrors);
  try {
    const settings = await openSettings(small, base);
    await openEditor(settings, "docs");
    // The desktop run above left the entry with one header; the phone opens what is stored now.
    const stored = Object.keys(servers().docs.headers);
    const kept = await keptInputs(settings).evaluateAll((els) => els.map((el) => el.value));
    assert.deepEqual(kept, stored, "one kept row per stored header");
    for (const name of kept) {
      const boxes = await (await keptRow(settings, name)).getByRole("button").evaluateAll((els) => els.map((el) => {
        const box = el.getBoundingClientRect();
        return [String(el.textContent).replace(/\s+/g, " ").trim(), box.left, box.right];
      }));
      assert.deepEqual(boxes.map(([text]) => text), ["Replace…", "Remove"]);
      for (const [text, left, right] of boxes) {
        assert.ok(left >= 0 && right <= 390, `${name}'s ${text} sits inside a phone's viewport (${Math.round(left)}–${Math.round(right)})`);
      }
    }
    await shot(small, "7-phone-editor");
  } catch (error) {
    await shot(small, "failure-phone");
    throw error;
  } finally {
    await phone.tracing.stop();
    await phone.close();
  }
  assert.deepEqual(phoneErrors, [], "browser errors (phone)");

  console.log("PASS: Settings › MCP form — source tags, edit, description-only save, undo, removed row, add, phone kept rows");
}
