"use client";

import type { McpConfigFieldRef, McpServerInfo } from "@/lib/api-types";
import type { MessageKey } from "@/lib/i18n/types";
import { useI18n } from "@/hooks/useI18n";
import { revealHiddenCharacters } from "@/lib/mcp-server-display";

// What the server detail says about where each env var, header and
// `oauth.clientSecret` value comes from (plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §7): a source tag after
// every name, the one-line fact that replaces the shell-command warning for a
// global entry whose commands all read the login keychain, and the sentence
// that names the items a failed connection could not read. All of it is read
// from the listing's `secretSources`, `variableReferences` and
// `hostUnsetVariables`; nothing is resolved here. Fork-local: `McpConfig`
// mounts these where the chips layout the detail used for names and the
// command-fields row stand.

/** The message of one source tag; `params` carry the names the message shows, never a value. */
export interface McpValueSourceTag {
  key: MessageKey;
  params?: Record<string, string>;
}

/** Whether a `secretSources` item is the one of `{kind, name}`: a header name compares case-insensitively, as HTTP does; `oauth.clientSecret` has no name. */
function isFieldSource(source: McpConfigFieldRef, kind: McpConfigFieldRef["kind"], name: string | undefined): boolean {
  if (source.kind !== kind) return false;
  if (kind === "oauth-client-secret") return true;
  if (source.name === undefined || name === undefined) return source.name === name;
  return kind === "header" ? source.name.toLowerCase() === name.toLowerCase() : source.name === name;
}

/** The `secretSources` item of a field, or undefined when the listing has none for it. */
function secretSourceOf(server: Pick<McpServerInfo, "secretSources">, kind: McpConfigFieldRef["kind"], name?: string) {
  return server.secretSources?.find((source) => isFieldSource(source, kind, name));
}

/** The first variable a field references (`${NAME}` or `$NAME`), or undefined. */
function firstVariableOf(server: Pick<McpServerInfo, "variableReferences">, kind: McpConfigFieldRef["kind"], name: string): string | undefined {
  return server.variableReferences.find((reference) => isFieldSource(reference, kind, name))?.variables[0];
}

/**
 * The tag after a value's name in the detail: where its value comes from,
 * from the listing alone. A variable the Pi Web host does not set is a
 * warning, for a global entry only (the listing says nothing of the host's
 * environment to a project). undefined when the listing names no source for
 * the field: an entry that is not an object, or an older server.
 */
export function mcpValueSourceTag(
  server: Pick<McpServerInfo, "scope" | "secretSources" | "variableReferences" | "hostUnsetVariables">,
  kind: McpConfigFieldRef["kind"],
  name: string,
): McpValueSourceTag | undefined {
  const source = secretSourceOf(server, kind, name);
  if (!source) return undefined;
  switch (source.source) {
    case "keychain":
      return {
        key: "mcpForm.tag.keychain",
        params: { service: source.service ?? "", account: source.account ?? "" },
      };
    case "keychain-custom":
      return { key: "mcpForm.tag.keychainCustom" };
    case "env": {
      const variable = firstVariableOf(server, kind, name) ?? "";
      if (server.scope === "global" && server.hostUnsetVariables?.includes(variable)) {
        return { key: "mcpForm.tag.variableUnset", params: { variable } };
      }
      return { key: "mcpForm.tag.env", params: { variable } };
    }
    case "literal":
      return { key: "mcpForm.tag.literal" };
    case "command":
      return { key: "mcpForm.tag.command" };
  }
}

/**
 * `service › account` for each command field of a global entry, when every
 * one of them is a keychain reference Pi Web wrote (which carries both names):
 * the fact that replaces the generic shell-command warning (plan §7, review
 * M5). undefined for a project entry, which keeps the warning, and when any
 * command is something else. Deduplicated, in `commandFields` order.
 */
export function mcpKeychainFact(server: Pick<McpServerInfo, "scope" | "commandFields" | "secretSources">): string[] | undefined {
  if (server.scope !== "global" || server.commandFields.length === 0) return undefined;
  const items: string[] = [];
  for (const field of server.commandFields) {
    const source = secretSourceOf(server, field.kind, field.name);
    if (!source || source.source !== "keychain" || !source.service || !source.account) return undefined;
    const item = `${source.service} › ${source.account}`;
    if (!items.includes(item)) items.push(item);
  }
  return items;
}

/** The keychain items Pi Web wrote that the entry reads, both names present, deduplicated. */
function managedItems(server: Pick<McpServerInfo, "secretSources">): Array<{ service: string; account: string }> {
  const items: Array<{ service: string; account: string }> = [];
  for (const source of server.secretSources ?? []) {
    if (source.source !== "keychain" || !source.service || !source.account) continue;
    if (!items.some((item) => item.service === source.service && item.account === source.account)) {
      items.push({ service: source.service, account: source.account });
    }
  }
  return items;
}

/**
 * The keychain items a connection's error says it could not read: the SDK
 * words a failed `!command` as `Failed to resolve … from shell command: …`
 * (the command text redacted), which for a managed reference means the item
 * is missing or the keychain locked. Empty for any other error, or none: the
 * sentence is added on display only, `lib/mcp-test.ts` is not touched.
 */
export function mcpKeychainUnresolved(
  server: Pick<McpServerInfo, "secretSources">,
  testError: string | undefined,
): Array<{ service: string; account: string }> {
  if (!testError || !testError.includes("Failed to resolve") || !testError.includes("from shell command")) return [];
  return managedItems(server);
}

/** The source tag of one value, or nothing when the listing has none for it. */
export function McpValueSourceTags({ server, kind, name }: {
  server: Pick<McpServerInfo, "scope" | "secretSources" | "variableReferences" | "hostUnsetVariables">;
  kind: McpConfigFieldRef["kind"];
  name: string;
}) {
  const { t } = useI18n();
  const tag = mcpValueSourceTag(server, kind, name);
  if (!tag) return null;
  const tone = tag.key === "mcpForm.tag.variableUnset" ? " is-warning" : " is-dim";
  return <span className={`mcp-config-line${tone}`}>{t(tag.key, tag.params)}</span>;
}

/**
 * Env or header names in the chips layout the detail used for names (a chip
 * each, the values never reach the browser), each followed by its source tag. One row per
 * name, so a tag stays beside its chip when the row wraps.
 */
export function McpNamesWithSources({ server, kind, names }: {
  server: Pick<McpServerInfo, "scope" | "secretSources" | "variableReferences" | "hostUnsetVariables">;
  kind: McpConfigFieldRef["kind"];
  names: readonly string[];
}) {
  return (
    <span className="mcp-config-lines">
      {names.map((name) => (
        <span key={name} className="mcp-config-chips">
          <code className="mcp-config-chip">{revealHiddenCharacters(name)}</code>
          <McpValueSourceTags server={server} kind={kind} name={name} />
        </span>
      ))}
    </span>
  );
}

/** The fact that a global entry reads the login keychain at each connection, in place of the shell-command warning; nothing when `mcpKeychainFact()` has no list. */
export function McpKeychainFactLine({ server }: { server: Pick<McpServerInfo, "scope" | "commandFields" | "secretSources"> }) {
  const { t } = useI18n();
  const items = mcpKeychainFact(server);
  if (!items) return null;
  return <span className="mcp-config-line">{t("mcpForm.detail.keychainFact", { items: items.join(", ") })}</span>;
}

/** One warning line per keychain item the connection's error says it could not read; nothing when the error is not that. */
export function McpKeychainUnresolvedLine({ server, testError }: {
  server: Pick<McpServerInfo, "secretSources">;
  testError: string | undefined;
}) {
  const { t } = useI18n();
  const items = mcpKeychainUnresolved(server, testError);
  if (items.length === 0) return null;
  return (
    <>
      {items.map(({ service, account }) => (
        <span key={`${service}\0${account}`} className="mcp-config-line is-warning">
          {t("mcpForm.detail.keychainUnresolved", { service, account })}
        </span>
      ))}
    </>
  );
}
