import type { McpConfigFieldRef, McpSecretSource, McpServerInfo } from "./api-types";
import { resolvedConfigValues } from "./mcp-config-values";
import { isRecord } from "./is-record";

// Where the value of an env var, header or `oauth.clientSecret` of an
// `mcp.json` entry comes from, read from the text alone (ADR 0006's rule for
// the listing: GET resolves nothing): the login keychain through a `security`
// reference Pi Web wrote itself (which it may rotate or forget), the user's
// own keychain command (shown, never rewritten), an environment variable, a
// shell command, or the file itself. Plan:
// docs/plans/pi-web-mcp-form-secrets.plan.zh-CN.md, §5.
//
// Pure and client-safe, with no runtime import of a Node module: the edit form
// previews with the same functions the listing uses. Nothing here runs a
// command or reads a keychain; the templates below are what gets written into
// `mcp.json`, and pi's own `!command` resolution is what runs them.

/** A keychain item whose service starts with this is Pi Web's to rotate or forget. */
export const KEYCHAIN_SERVICE_PREFIX = "pi-web.mcp.";
/** Absolute, since the PATH of a launchd-started Pi Web cannot be relied on. */
export const SECURITY_TOOL = "/usr/bin/security";
export const KEYCHAIN_AUTH_SCHEMES = ["Bearer", "Basic", "Token"] as const;
export type KeychainAuthScheme = (typeof KEYCHAIN_AUTH_SCHEMES)[number];
/** What a service or account name may consist of; the templates below quote it, so they share this one source. */
const IDENTITY_CHARACTERS = "[A-Za-z0-9._-]+";
/**
 * A service or account name may contain only these characters. An HTTP
 * header name may legally contain others, but a name outside this set is
 * refused the keychain rather than quoted into a shell command.
 */
export const KEYCHAIN_IDENTITY = new RegExp(`^${IDENTITY_CHARACTERS}$`);
export const SECRET_TEXT_MAX = 4096;
export type SecretTextProblem = "empty" | "too-long" | "not-printable-ascii" | "edge-whitespace";

export function isKeychainIdentity(value: string): boolean {
  return KEYCHAIN_IDENTITY.test(value);
}

/** The bare prefix is nobody's: Pi Web always writes `pi-web.mcp.<server>.<suffix>`. */
export function isManagedKeychainService(service: string): boolean {
  return service.startsWith(KEYCHAIN_SERVICE_PREFIX) && service !== KEYCHAIN_SERVICE_PREFIX;
}

/** `pi-web.mcp.<server>.<suffix>`; undefined when either part fails KEYCHAIN_IDENTITY. */
export function keychainServiceName(server: string, suffix: string): string | undefined {
  if (!isKeychainIdentity(server) || !isKeychainIdentity(suffix)) return undefined;
  return `${KEYCHAIN_SERVICE_PREFIX}${server}.${suffix}`;
}

/** `env.API_KEY` / `headers.Authorization` / `oauth.clientSecret` as written (no identity check). */
export function configFieldPath(field: McpConfigFieldRef): string {
  if (field.kind === "oauth-client-secret") return "oauth.clientSecret";
  return `${field.kind === "env" ? "env" : "headers"}.${field.name ?? ""}`;
}

/** `env.API_KEY` / `headers.Authorization` / `oauth.clientSecret`; undefined when the name fails KEYCHAIN_IDENTITY. */
export function keychainAccountName(field: McpConfigFieldRef): string | undefined {
  if (field.kind !== "oauth-client-secret" && field.name === undefined) return undefined;
  const path = configFieldPath(field);
  return isKeychainIdentity(path) ? path : undefined;
}

/** The `security` invocation both templates share: the secret alone on stdout, exit 44 when the item is missing. */
function findCommand(service: string, account: string): string {
  return `${SECURITY_TOOL} find-generic-password -a '${account}' -s '${service}' -w`;
}

/**
 * The value written into `mcp.json` for a keychain-sourced field: without a
 * scheme, T1, `!<find>`; with one, T2, whose assignment takes the exit status
 * of the command substitution (POSIX 2.9.1), so `&&` leaves no output and a
 * non-zero exit when the item cannot be read and pi reports a failed command
 * instead of sending `Bearer ` as a token.
 */
export function buildKeychainReference(field: { service: string; account: string; scheme?: KeychainAuthScheme }): string {
  const { service, account, scheme } = field;
  if (!isKeychainIdentity(service) || !isKeychainIdentity(account)) {
    throw new RangeError(
      `a keychain service and account may contain only ${KEYCHAIN_IDENTITY}: service ${JSON.stringify(service)}, account ${JSON.stringify(account)}`,
    );
  }
  const find = findCommand(service, account);
  if (scheme === undefined) return `!${find}`;
  return `!v="$(${find})" && printf '%s %s' '${scheme}' "$v"`;
}

export interface ManagedKeychainReference {
  managed: true;
  service: string;
  account: string;
  scheme?: KeychainAuthScheme;
}
export interface CustomKeychainReference {
  managed: false;
  service?: string;
  account?: string;
}

const SCHEME_SOURCE = KEYCHAIN_AUTH_SCHEMES.join("|");
// The two templates as patterns, built from the same character class `KEYCHAIN_IDENTITY` tests, so
// what `buildKeychainReference()` writes is exactly what these read back (`.source` keeps the anchors).
const MANAGED_SECRET_ONLY = new RegExp(
  `^!${SECURITY_TOOL} find-generic-password -a '(${IDENTITY_CHARACTERS})' -s '(${IDENTITY_CHARACTERS})' -w$`,
);
const MANAGED_WITH_SCHEME = new RegExp(
  String.raw`^!v="\$\(${SECURITY_TOOL} find-generic-password -a '(${IDENTITY_CHARACTERS})' -s '(${IDENTITY_CHARACTERS})' -w\)" && printf '%s %s' '(${SCHEME_SOURCE})' "\$v"$`,
);

/**
 * `-s` / `-a` wherever a custom `security` command mentions them: the flag
 * starting a word (after whitespace or a `(`), then its value single-quoted,
 * double-quoted or bare. A quoted value is taken whole, so a flag inside it
 * is the value's, not a second option; the outer quotes of a `"$(…)"
 * surround it and hide nothing from this scan. Known limits, accepted
 * since this is for display only: `-l 'my -s label'` reads as a second `-s`;
 * `-a $(whoami)` is cut at the `)` to `"$(whoami"`; `-s=svc` is not recognised.
 */
const CUSTOM_OPTION = /(?:^|[\s(])-([sa])(?:\s+(?:'([^']*)'|"([^"]*)"|([^\s'")]+)))?/g;

/** The service and account of a custom command, each only when it names the option exactly once with a readable value. */
function customIdentities(value: string): Pick<CustomKeychainReference, "service" | "account"> {
  const options: Record<"s" | "a", string[]> = { s: [], a: [] };
  for (const [, flag, single, double, bare] of value.matchAll(CUSTOM_OPTION)) {
    options[flag === "s" ? "s" : "a"].push(single ?? double ?? bare ?? "");
  }
  const named = (found: string[]) => (found.length === 1 && found[0] ? found[0] : undefined);
  const service = named(options.s);
  const account = named(options.a);
  return { ...(service ? { service } : {}), ...(account ? { account } : {}) };
}

/**
 * What a value that mentions the keychain is: a reference Pi Web wrote
 * (`managed`, exactly T1 or T2 with a `pi-web.mcp.` service), or the user's
 * own command (`custom`), with the service and account it names when each can
 * be read off it. undefined when the value does not read the keychain.
 */
export function parseKeychainReference(value: string): ManagedKeychainReference | CustomKeychainReference | undefined {
  const withScheme = MANAGED_WITH_SCHEME.exec(value);
  if (withScheme && isManagedKeychainService(withScheme[2])) {
    return { managed: true, service: withScheme[2], account: withScheme[1], scheme: withScheme[3] as KeychainAuthScheme };
  }
  const alone = MANAGED_SECRET_ONLY.exec(value);
  if (alone && isManagedKeychainService(alone[2])) {
    return { managed: true, service: alone[2], account: alone[1] };
  }
  if (!value.includes("find-generic-password")) return undefined;
  return { managed: false, ...customIdentities(value) };
}

/**
 * Classification order: managed keychain → "keychain"; custom → "keychain-custom"; starts with "!" → "command"; `variableNames(value).length > 0` → "env"; else "literal". `variableNames` is what the value's parser (`getConfigValueEnvVarNames()` or `templateVariableNames()`) made of `value`.
 */
export function secretSourceOf(field: McpConfigFieldRef, value: string, variableNames: string[]): McpSecretSource {
  const named = field.name === undefined ? {} : { name: field.name };
  const keychain = parseKeychainReference(value);
  if (keychain?.managed) {
    const { service, account, scheme } = keychain;
    return { kind: field.kind, ...named, source: "keychain", service, account, ...(scheme ? { scheme } : {}) };
  }
  if (keychain) {
    const { service, account } = keychain;
    return { kind: field.kind, ...named, source: "keychain-custom", ...(service ? { service } : {}), ...(account ? { account } : {}) };
  }
  if (value.startsWith("!")) return { kind: field.kind, ...named, source: "command" };
  if (variableNames.length > 0) return { kind: field.kind, ...named, source: "env" };
  return { kind: field.kind, ...named, source: "literal" };
}

/**
 * Adds what the edit form shows of an entry: `secretSources` (always when the
 * entry has any env, header or `oauth.clientSecret` string value),
 * `hostUnsetVariables` never (that needs the host's environment:
 * `annotateHostUnsetVariables()`), `timeout` (a finite number only),
 * `protocol` and `type` (non-empty strings) as written, and `oauthNames`
 * (the keys of a non-empty `oauth` object; the values are never sent). Absent
 * means absent: no key is ever set to undefined, so the listing stays
 * byte-for-byte what it was for an entry with none of these. Nothing for a
 * non-object.
 */
export function describeFormFieldsInto(info: McpServerInfo, config: unknown, variableNames: (text: string) => string[]): void {
  if (!isRecord(config)) return;
  const values = resolvedConfigValues(config);
  if (values.length > 0) {
    info.secretSources = values.map(({ value, ...field }) => secretSourceOf(field, value, variableNames(value)));
  }
  if (typeof config.timeout === "number" && Number.isFinite(config.timeout)) info.timeout = config.timeout;
  if (typeof config.protocol === "string" && config.protocol) info.protocol = config.protocol;
  if (typeof config.type === "string" && config.type) info.type = config.type;
  if (isRecord(config.oauth) && Object.keys(config.oauth).length > 0) info.oauthNames = Object.keys(config.oauth);
}

/** The SDK's rule: an empty string is unset. */
export function hostVariableSet(environment: NodeJS.ProcessEnv | undefined, name: string): boolean {
  return Boolean(environment?.[name]);
}

/**
 * For every `scope === "global"` entry with `variableReferences`, sets
 * `hostUnsetVariables` (sorted, deduplicated) to the variables unset in
 * `environment`; only when non-empty. Project and override rows are left
 * alone: a repository must not learn what the host has.
 */
export function annotateHostUnsetVariables(servers: McpServerInfo[], environment: NodeJS.ProcessEnv | undefined): void {
  for (const server of servers) {
    if (server.scope !== "global") continue;
    const unset = new Set<string>();
    for (const reference of server.variableReferences) {
      for (const name of reference.variables) {
        if (!hostVariableSet(environment, name)) unset.add(name);
      }
    }
    if (unset.size > 0) server.hostUnsetVariables = [...unset].sort();
  }
}

/**
 * undefined when acceptable. Rules: length 1..SECRET_TEXT_MAX on the raw
 * text; every char in [\x20-\x7E]; `secret === secret.trim()` (pi trims the
 * command output; `security` prints non-ASCII as hex).
 */
export function validateSecretText(secret: string): SecretTextProblem | undefined {
  if (secret.length === 0) return "empty";
  if (secret.length > SECRET_TEXT_MAX) return "too-long";
  if (!/^[\x20-\x7E]+$/.test(secret)) return "not-printable-ascii";
  if (secret !== secret.trim()) return "edge-whitespace";
  return undefined;
}
