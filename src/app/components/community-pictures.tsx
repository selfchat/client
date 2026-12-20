/** A community's picture and banner: how they show, and changing them in Community settings › Overview. */
import { Row, settingsList } from "./settings-ui";
import { useRef, useState, type CSSProperties } from "react";
import { Trash2, Upload } from "@selfchat/ui/icons";
import { Avatar, Button, Spinner } from "@selfchat/ui";
import { useCommunities, type Community } from "../core/communities";
import { errorMessage } from "../core/api";
import type { PictureKind } from "../core/bindings";
import { makeAvatar } from "../lib/avatar-image";
import { bannerStyle, makeBanner } from "../lib/banner";

/** The background for a community's banner; without one, a soft gradient of its colour. */
export function communityBannerStyle(c: Pick<Community, "banner" | "color">): CSSProperties {
  if (!c.banner) return bannerStyle(null, c.color);
  return { backgroundImage: `url("${c.banner}")`, backgroundSize: "cover", backgroundPosition: "center" };
}

const WORDS: Record<PictureKind, { title: string; detail: string }> = {
  picture: { title: "Picture", detail: "A square picture fits best beside the community's name." },
  banner: { title: "Banner", detail: "A picture three times as wide as it is tall fits best above the channels." },
};

/** The picture and banner, with Upload and Remove. */
export function CommunityPictures({ community: c }: { community: Community }) {
  return (
    <div className={settingsList}>
      <PictureRow community={c} kind="picture" />
      <PictureRow community={c} kind="banner" />
    </div>
  );
}

function PictureRow({ community: c, kind }: { community: Community; kind: PictureKind }) {
  const setPicture = useCommunities((s) => s.setPicture);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { title, detail } = WORDS[kind];
  const has = !!c[kind];
  const what = title.toLowerCase();
  const change = async (file: File | null) => {
    setBusy(true);
    setError(null);
    try {
      await setPicture(c.id, kind, file && (kind === "banner" ? await makeBanner(file) : await makeAvatar(file)));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <Row title={title} picture={
        <span className="flex w-24 shrink-0 justify-center">
          {kind === "picture" ? (
            <Avatar name={c.name} color={c.color} size="lg" src={c.picture} />
          ) : (
            <span aria-hidden className="h-8 w-24 rounded-lg" style={communityBannerStyle(c)} />
          )}
        </span>
    } detail={<>{detail}{error && <span role="alert" className="block text-danger">{error}</span>}</>}>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && void change(e.target.files[0])} />
      <span className="flex shrink-0 gap-2">
        {has && (
          <Button type="button" size="icon-sm" variant="ghost" disabled={busy} aria-label={`Remove the ${what}`} data-tooltip="Remove" onClick={() => void change(null)}>
            <Trash2 />
          </Button>
        )}
        <Button type="button" size="sm" disabled={busy} aria-label={`${has ? "Change" : "Upload"} the ${what}`} onClick={() => input.current?.click()}>
          {busy ? <Spinner /> : <Upload />}
          {has ? "Change" : "Upload"}
        </Button>
      </span>
    </Row>
  );
}
