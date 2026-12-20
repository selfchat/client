/** Which version one of your servers runs, and whether a newer one is out. */
import { DocsLink } from "./docs-link";
import type { VersionStatus } from "../core/bindings";

/** `name` goes before the version, like "selfchat-server"; `update` says who updates it, and `guide` is the part of the guides on how. */
export function ServerVersion({ status: s, name, update, guide }: { status: VersionStatus; name?: string; update: string; guide: string }) {
  if (!s.version) return <>The server didn't say.</>;
  const version = <span className="font-mono text-fg">{name ? `${name} ${s.version}` : s.version}</span>;
  if (!s.outdated) {
    return (
      <span className="flex flex-wrap items-center gap-x-2">
        {version}
        {s.latest ? "Up to date" : "Couldn't check for a newer version."}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {version}
      <span className="rounded-full bg-warning/15 px-2 py-px text-[11.5px] font-medium text-warning">Update available</span>
      <span className="basis-full">
        Version {s.latest} is out, with the newest fixes. {update}
        <DocsLink path={guide} className="ml-1.5">
          How to update
        </DocsLink>
      </span>
    </span>
  );
}
