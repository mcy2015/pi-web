import { toSlashPath } from "../paths";

// The @ index (app/api/file-index/route.ts) lists a project's extra workspace
// roots (lib/harness/workspace-roots.ts) beside the cwd, each under a prefix,
// so a mention or a search hit names one folder and `@prefix/` drills into it
// like `@src/` does. This module only merges: the route decides which roots
// are allowed and how a folder is listed, nothing here touches the
// filesystem or the settings file, and the merge is one pass over lists.

/** A folder's listing: paths relative to the folder, "/"-separated. */
export interface FileListing {
  files: string[];
  /** True when even the listing's own hard cap was exceeded. */
  hardTruncated: boolean;
}

/**
 * Files kept per extra root, in listing order. The cwd keeps the route's own
 * hard caps because it is what the index is for; an extra root is a side
 * folder, and the response's MAX_FILES applies to the merged list as before.
 */
export const MAX_EXTRA_ROOT_FILES = 5000;

/** The last non-empty segment of a path, either separator; the folder's name. */
export function dirName(root: string): string {
  return root.split(/[\\/]+/).filter(Boolean).pop() ?? root;
}

/**
 * Merges the cwd's listing with each allowed extra root's, the cwd first and
 * the roots in the order given. An extra root's files get the prefix
 * `<name>/` — its last directory name — unless that name is already taken:
 * by the cwd itself, by a root listed earlier, or by a top-level entry of the
 * cwd's listing (a `shared/` folder here and a `/elsewhere/shared` root would
 * otherwise answer to the same path). A taken name falls back to the root's
 * absolute path in slash form, which nothing else can collide with.
 * A root `isRootAllowed` refuses is skipped without being listed.
 */
export async function mergeRootListings(
  cwd: string,
  extraRoots: readonly string[],
  listFn: (root: string) => FileListing | Promise<FileListing>,
  isRootAllowed: (root: string) => boolean,
): Promise<FileListing> {
  const main = await listFn(cwd);
  const roots = extraRoots.filter(isRootAllowed);
  if (roots.length === 0) return main;

  const takenNames = new Set<string>([dirName(cwd)]);
  for (const file of main.files) {
    const slash = file.indexOf("/");
    if (slash > 0) takenNames.add(file.slice(0, slash));
  }
  const listings = await Promise.all(
    roots.map(async (root) => ({ root, listing: await listFn(root) })),
  );

  const files = [...main.files];
  let hardTruncated = main.hardTruncated;
  for (const { root, listing } of listings) {
    const name = dirName(root);
    const prefix = takenNames.has(name) ? toSlashPath(root) : name;
    takenNames.add(name);
    let kept = 0;
    for (const file of listing.files) {
      if (kept >= MAX_EXTRA_ROOT_FILES) {
        hardTruncated = true;
        break;
      }
      files.push(`${prefix}/${file}`);
      kept += 1;
    }
    if (listing.hardTruncated) hardTruncated = true;
  }
  return { files, hardTruncated };
}
