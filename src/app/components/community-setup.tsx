/**
 * Create a community, or join one: the "+" in the communities column, the
 * Communities page, File in the Mac menu bar and the launcher.
 *
 * Creating: pick where the community runs. Your own server shows how to
 * start a community server with Docker and get its owner link; a friend's
 * server goes straight to pasting the owner link they send. Joining: paste
 * an invite link.
 *
 * The app reads the links to show what they are as they're pasted, and
 * shows where an invite leads before you join.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, ChevronRight, Clock, Eye, Laptop, LogIn, Plus, Server, Users } from "@selfchat/ui/icons";
import { Button, Dialog, Field, Input, Spinner, cn, collapse, slide, spring } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import type { CommunityInvitePreview, CommunityView } from "../core/bindings";
import { useCommunities } from "../core/communities";
import { communityLinkKind, parseOwnerLink, shortServerKey } from "../lib/community-links";
import { COMMUNITY_SETUP_WAYS, OWNER_LINK_COMMAND, communitySetupCommand, type CommunitySetupWay } from "../lib/community-setup-commands";
import { CopyBlock } from "./mailbox-setup";
import { DocsLink } from "./docs-link";
import { useUi } from "../core/ui-store";
import { openedLinkKind } from "../lib/opened-links";

export type CommunityStep = "choose" | "create" | "server" | "owner" | "join";

const TITLES: Record<CommunityStep, [string, string]> = {
  choose: ["Create or join a community", "A place for a group of people, with channels to talk in, members and roles."],
  create: ["Create a community", "A community lives on a community server. Pick where yours runs."],
  server: ["Set up a community server", "Run this on the computer that will hold your community. It needs Docker."],
  owner: ["Become the owner", "Paste the owner link from the community server."],
  join: ["Join a community", "Paste the invite link someone sent you."],
};

const WAY_LABELS: Record<CommunitySetupWay, string> = { compose: "Docker Compose", docker: "Docker" };

/** A command inside a sentence, kept on one line. */
function Cmd({ children }: { children: React.ReactNode }) {
  return <code className="font-mono text-[12px] whitespace-nowrap text-fg">{children}</code>;
}

const WAY_HINTS: Record<CommunitySetupWay, React.ReactNode> = {
  compose: (
    <>
      Save this as <Cmd>docker-compose.yml</Cmd> on the server, then run <Cmd>docker compose up -d</Cmd>.
    </>
  ),
  docker: "Run this on the server. It starts the community server and keeps it running after restarts.",
};

export function CreateCommunityDialog({ open, start, onClose }: { open: boolean; start: CommunityStep; onClose: () => void }) {
  const [step, setStep] = useState<CommunityStep>(start);
  // Where Back goes from the owner link: setting up a server, or a friend's.
  const [ownerFrom, setOwnerFrom] = useState<CommunityStep>("create");
  const [ownerLink, setOwnerLink] = useState("");
  const [invite, setInvite] = useState("");
  useEffect(() => {
    if (open) {
      setStep(start);
      setOwnerLink("");
      setInvite("");
    }
  }, [open, start]);
  // A link opened from outside the app (see opened-links.tsx) fills its step.
  const linkOpened = useUi((s) => s.linkOpened);
  useEffect(() => {
    if (!open || !linkOpened) return;
    useUi.getState().setLinkOpened(null);
    if (openedLinkKind(linkOpened) === "owner") {
      setOwnerFrom("choose");
      setOwnerLink(linkOpened);
      setStep("owner");
    } else {
      setInvite(linkOpened);
      setStep("join");
    }
  }, [open, linkOpened]);
  const toOwner = (from: CommunityStep, link = "") => {
    setOwnerFrom(from);
    setOwnerLink(link);
    setStep("owner");
  };
  const navigate = useNavigate();
  const added = useCommunities((s) => s.added);
  // Created or joined: show it.
  const done = async (view: CommunityView) => {
    const c = await added(view);
    onClose();
    void navigate({ to: "/communities/$communityId", params: { communityId: c.id } });
  };
  const [title, description] = TITLES[step];
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} className="max-w-2xl">
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={step} {...slide}>
          {step === "choose" && (
            <div className="flex flex-col gap-2">
              <CommunityChoice icon={<Plus />} title="Create a community" detail="Start your own, for a club, a team or your friends." onClick={() => setStep("create")} />
              <CommunityChoice icon={<LogIn />} title="Join a community" detail="Use an invite link from someone who's in it." onClick={() => setStep("join")} />
            </div>
          )}
          {step === "create" && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <CommunityChoice icon={<Server />} title="Your own server" detail="A home server, a NAS or a rented server, with Docker." onClick={() => setStep("server")} />
                <CommunityChoice
                  icon={<Users />}
                  title="A friend's server"
                  detail="They run the community server and send you its owner link."
                  onClick={() => toOwner("create")}
                />
                <CommunityChoice icon={<Laptop />} title="This computer" detail="Coming later. The community is open while this computer is on." disabled />
              </div>
              <PrivacyNote />
              <Footer onBack={() => setStep("choose")} />
            </div>
          )}
          {step === "server" && <ServerSetup onBack={() => setStep("create")} onNext={() => toOwner("server")} />}
          {step === "owner" && (
            <OwnerStep
              link={ownerLink}
              setLink={setOwnerLink}
              onBack={() => setStep(ownerFrom)}
              onDone={done}
              onInviteLink={(link) => {
                setInvite(link);
                setStep("join");
              }}
            />
          )}
          {step === "join" && (
            <JoinStep invite={invite} setInvite={setInvite} onBack={() => setStep("choose")} onDone={done} onOwnerLink={(link) => toOwner("join", link)} />
          )}
        </motion.div>
      </AnimatePresence>
    </Dialog>
  );
}

/** How to start a community server, and get the owner link from it. */
function ServerSetup({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const [way, setWay] = useState<CommunitySetupWay>("compose");
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="How to set it up" className="flex w-fit flex-wrap gap-1 rounded-xl bg-surface-2 p-1">
        {COMMUNITY_SETUP_WAYS.map((w) => (
          <button
            key={w}
            role="tab"
            type="button"
            aria-selected={way === w}
            onClick={() => setWay(w)}
            className={cn("relative isolate rounded-lg px-3 py-1.5 text-[13px]", way === w ? "text-fg" : "text-muted hover:text-fg")}
          >
            {way === w && <motion.span layoutId="community-setup-way" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-surface shadow-sm" />}
            {WAY_LABELS[w]}
          </button>
        ))}
      </div>
      <SetupStep n={1} text={WAY_HINTS[way]}>
        <CopyBlock text={communitySetupCommand(way)} />
      </SetupStep>
      <SetupStep n={2} text="Then run this for your owner link. Whoever opens it first becomes the owner; it works once, for an hour.">
        <CopyBlock text={OWNER_LINK_COMMAND} />
      </SetupStep>
      <p className="text-[12.5px] text-faint">
        It needs no domain or open port: the app reaches your server by its key, even behind a home router.
      </p>
      <DocsLink path="communities/run-a-community-server">Step-by-step guide</DocsLink>
      <ComingNote>The community server isn't published yet, so these commands work from its first release.</ComingNote>
      <Footer onBack={onBack}>
        <Button variant="primary" onClick={onNext}>
          Next <ArrowRight />
        </Button>
      </Footer>
    </div>
  );
}

function SetupStep({ n, text, children }: { n: number; text: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span aria-hidden className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-volt-soft text-[12px] font-medium text-volt-text">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="text-[13px] text-muted">
          <span className="sr-only">Step {n}: </span>
          {text}
        </p>
        {children}
      </div>
    </div>
  );
}

/** Paste the owner link: the app shows which server it's for. */
function OwnerStep({
  link,
  setLink,
  onBack,
  onDone,
  onInviteLink,
}: {
  link: string;
  setLink: (v: string) => void;
  onBack: () => void;
  onDone: (view: CommunityView) => Promise<void>;
  onInviteLink: (link: string) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const kind = communityLinkKind(link);
  const owner = parseOwnerLink(link);
  const error =
    kind === "empty" || kind === "invite" || owner
      ? undefined
      : kind === "owner"
          ? "This owner link is cut short or damaged. Copy it again from the server."
          : "That isn't an owner link. It starts with selfchat://community-owner/.";
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!owner || !name.trim() || busy) return;
        setBusy(true);
        setFailed(null);
        api
          .createCommunity(link.trim(), name.trim())
          .then(onDone)
          .catch((err) => setFailed(errorMessage(err)))
          .finally(() => setBusy(false));
      }}
    >
      <Field label="Owner link" hint={kind === "empty" ? "The community server shows it on its first start, and when you ask for a new one." : undefined} error={error}>
        <Input
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="selfchat://community-owner/…"
          aria-label="Owner link"
          className="font-mono text-[13px]"
          data-autofocus
        />
      </Field>
      <AnimatePresence initial={false}>
        {owner && (
          <motion.div key="server" {...collapse} className="overflow-hidden">
            <ServerRow server={owner.server} />
          </motion.div>
        )}
        {kind === "invite" && (
          <motion.div key="invite" {...collapse} className="overflow-hidden">
            <LinkSwitch text="That's an invite link: it joins a community that already exists." action="Join with it" onClick={() => onInviteLink(link.trim())} />
          </motion.div>
        )}
      </AnimatePresence>
      <Field label="Community name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Book club" maxLength={60} aria-label="Community name" />
      </Field>
      <PrivacyNote />
      <Failed text={failed} />
      <Footer onBack={onBack}>
        <Button type="submit" variant="primary" disabled={!owner || !name.trim() || busy}>
          {busy && <Spinner />}
          Create community
        </Button>
      </Footer>
    </form>
  );
}

/** The community server a link points to, by its key. */
function ServerRow({ server }: { server: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-surface-2 text-muted">
        <Server className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">
          Community server <span className="font-mono text-[12.5px] text-muted" data-tooltip={server} aria-label={`key ${server}`}>{shortServerKey(server)}</span>
        </span>
        <span className="block text-[12.5px] text-faint">Your app reaches it by this key, with no domain needed.</span>
      </span>
    </div>
  );
}

function JoinStep({
  invite,
  setInvite,
  onBack,
  onDone,
  onOwnerLink,
}: {
  invite: string;
  setInvite: (v: string) => void;
  onBack: () => void;
  onDone: (view: CommunityView) => Promise<void>;
  onOwnerLink: (link: string) => void;
}) {
  const kind = communityLinkKind(invite);
  const [preview, setPreview] = useState<CommunityInvitePreview | null>(null);
  const [looking, setLooking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Where the invite leads, asked of its community server once it's pasted.
  useEffect(() => {
    setPreview(null);
    setFailed(null);
    if (kind !== "invite") return;
    let cancelled = false;
    setLooking(true);
    const t = setTimeout(() => {
      api
        .previewCommunityInvite(invite.trim())
        .then((p) => !cancelled && setPreview(p))
        .catch((err) => !cancelled && setFailed(errorMessage(err)))
        .finally(() => !cancelled && setLooking(false));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
      setLooking(false);
    };
  }, [invite, kind]);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!preview || busy) return;
        setBusy(true);
        setFailed(null);
        api
          .joinCommunity(invite.trim())
          .then(onDone)
          .catch((err) => setFailed(errorMessage(err)))
          .finally(() => setBusy(false));
      }}
    >
      <Field
        label="Invite link"
        hint={kind === "empty" || kind === "invite" ? "Before you join, you'll see the community's name, its members and the server it's stored on." : undefined}
        error={kind === "other" ? "That isn't an invite link. It starts with selfchat://community/." : undefined}
      >
        <Input
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
          placeholder="selfchat://community/…"
          aria-label="Invite link"
          className="font-mono text-[13px]"
          data-autofocus
        />
      </Field>
      <AnimatePresence initial={false}>
        {kind === "owner" && (
          <motion.div key="owner" {...collapse} className="overflow-hidden">
            <LinkSwitch text="That's an owner link: it creates a new community on its server." action="Create a community with it" onClick={() => onOwnerLink(invite.trim())} />
          </motion.div>
        )}
        {looking && (
          <motion.div key="looking" {...collapse} className="overflow-hidden">
            <div className="flex items-center gap-2 px-1 text-[13px] text-muted">
              <Spinner /> Looking up the community…
            </div>
          </motion.div>
        )}
        {preview && (
          <motion.div key="preview" {...collapse} className="overflow-hidden">
            <InvitePreview preview={preview} />
          </motion.div>
        )}
      </AnimatePresence>
      <PrivacyNote />
      <Failed text={failed} />
      <Footer onBack={onBack}>
        <Button type="submit" variant="primary" disabled={!preview || busy}>
          {busy && <Spinner />}
          {preview?.joined ? "Open community" : "Join community"}
        </Button>
      </Footer>
    </form>
  );
}

/** Where an invite leads: the community, how many are in it, and its server. */
function InvitePreview({ preview }: { preview: CommunityInvitePreview }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="rounded-xl border border-line bg-surface px-3.5 py-3">
        <span className="block font-display text-[15px] font-semibold">{preview.name}</span>
        {preview.description && <span className="mt-0.5 block text-[13px] text-muted">{preview.description}</span>}
        <span className="mt-1 block text-[12.5px] text-faint">
          {preview.members === 1 ? "1 member" : `${preview.members} members`}
          {preview.joined && " · You're in it already"}
        </span>
      </div>
      <ServerRow server={preview.server} />
    </div>
  );
}

/** Why creating or joining didn't work, in the server's words. */
function Failed({ text }: { text: string | null }) {
  return (
    <AnimatePresence initial={false}>
      {text && (
        <motion.p key="failed" {...collapse} role="alert" className="overflow-hidden text-[13px] text-danger">
          {text}
        </motion.p>
      )}
    </AnimatePresence>
  );
}

/** The other kind of link was pasted: say so, and offer to use it for what it's for. */
function LinkSwitch({ text, action, onClick }: { text: string; action: string; onClick: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
      <span className="min-w-0 flex-1 text-[13px] text-muted">{text}</span>
      <Button size="sm" type="button" onClick={onClick}>
        {action}
      </Button>
    </div>
  );
}

/** Said wherever you create or join: channels aren't end-to-end encrypted. */
export function PrivacyNote() {
  return (
    <p className="flex items-start gap-2 text-[12.5px] text-faint">
      <Eye className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      Whoever runs a community's server can read its channels. Your direct chats and groups stay end-to-end encrypted.
    </p>
  );
}

function ComingNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-surface px-3.5 py-3 text-[13px] text-muted">
      <Clock className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
      {children}
    </p>
  );
}

function Footer({ onBack, children }: { onBack: () => void; children?: React.ReactNode }) {
  return (
    <div className="mt-1 flex justify-between">
      <Button type="button" variant="ghost" onClick={onBack}>
        <ArrowLeft /> Back
      </Button>
      {children}
    </div>
  );
}

/** One choice in the community dialog: an icon, a title and a line about it. */
function CommunityChoice({
  icon,
  title,
  detail,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "group flex w-full items-center gap-3.5 rounded-xl border border-line bg-surface px-3.5 py-3 text-left transition-colors",
        disabled ? "cursor-not-allowed opacity-60" : "hover:border-line-strong hover:bg-hover",
      )}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-surface-2 text-volt-text [&_svg]:size-[18px]">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block text-[12.5px] text-faint">{detail}</span>
      </span>
      {!disabled && <ChevronRight className="size-4 shrink-0 text-faint group-hover:text-fg" />}
    </button>
  );
}
