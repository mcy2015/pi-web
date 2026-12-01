import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { FileExplorer } = await jiti.import("./FileExplorer.tsx");
const { WorkspaceExplorer } = await jiti.import("./WorkspaceExplorer.tsx");

const h = React.createElement;

/** What FilesPage passes its tree (the open-file handler included). */
const pageProps = {
  cwd: "/repo",
  onOpenFile() {},
  refreshKey: 0,
  changesCollapsed: false,
  onChangesCountChange() {},
  fileSearchOpen: false,
  onFileSearchOpenChange() {},
  showHidden: false,
};

function render(component) {
  return renderToStaticMarkup(h(I18nProvider, null, h(component, pageProps)));
}

// Effects do not run under renderToStaticMarkup, so the roots fetch never
// settles and the state stays what it is at the first paint: no extra roots.
test("without extra workspace roots the explorer is the plain FileExplorer, markup and all", () => {
  const html = render(WorkspaceExplorer);
  assert.equal(html, render(FileExplorer));
  assert.equal(html.match(/class="file-tree"/g)?.length, 1);
});
