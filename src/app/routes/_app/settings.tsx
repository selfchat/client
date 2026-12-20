import { CommunitySettingsPage } from "../../components/community-settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatSize } from "../../lib/images";
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { createFileRoute, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useNarrow } from "../../lib/narrow";
import {
  Gamepad2,
  Activity,
  ArrowLeft,
  Archive,
  Ban,
  Camera,
  Check,
  ChevronRight,
  Download,
  HardDrive,
  Inbox,
  Info,
  ImagePlus,
  KeyRound,
  Lock,
  LockKeyhole,
  Laptop,
  Mic,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Paperclip,
  Power,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Smile,
  Smartphone,
  Sun,
  UserRound,
  Users,
  Volume2,
  X,
  Upload,
  ChevronLeft,
  ChevronDown,
} from "@selfchat/ui/icons";
import { useCommunities } from "../../core/communities";
import { GamesSettings } from "../../components/games-settings";
import { Avatar, Button, Dialog, Field, Input, Select, Textarea, StatusDot, Switch, cn, collapse, fade, popUp, spring, type DotState, Shimmer } from "@selfchat/ui";
import {
  api,
  errorMessage,
  type CheckState,
  type CustomStatus,
  type Mailbox,
  type MailboxDetails,
  type MailboxHolds,
  type NoiseStrength,
  type Settings,
  type Theme,
  type VoiceSettings,
} from "../../core/api";
import {
  qk,
  useAppState,
  useBlocked,
  useIgnored,
  useConnectionCheck,
  useDevices,
  useCall,
  useNetworkStatus,
  useMailboxDetails,
  useMailboxes,
  useMailboxesConnections,
  useRemoveDevice,
  useRenameDevice,
  useJoinSelfchatMailbox,
  useRemoveMailbox,
  useSelfchatMailboxAvailable,
  useSetAvatar,
  useSetNameColor,
  useSetMailbox,
  useRenameMailbox,
  useRecoveryWords,
  useUpdateProfile,
  useUpdateSettings,
  useWallpaper,
} from "../../core/queries";
import { ServerVersion } from "../../components/server-version";
import { useUi } from "../../core/ui-store";
import { useUpdates } from "../../core/updates";
import { makeAvatar } from "../../lib/avatar-image";
import { decodeSound, playRaw, type SoundName } from "../../core/sounds";
import { MAX_SECONDS, readSoundFile, useCustomSound } from "../../lib/custom-sound";
import { ReplaceWordsDialog, SaveWordsActions, WordsGrid } from "../../components/recovery";
import { usePeopleActions } from "../../components/people";
import { AddServer } from "../../components/mailbox-setup";
import { openedLinkKind } from "../../lib/opened-links";
import { CustomStatusDialog, statusText } from "../../components/custom-status";
import { MyCode } from "../../components/dialogs";
import { InlineEdit } from "../../components/inline-edit";
import { isBuiltIn, mailboxName } from "../../lib/mailboxes";
import { HoldForFriends, useMailboxOffers, offersKey } from "../../components/mailbox-friends";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { TEXT_SIZES, applyTextSize, textSize } from "../../lib/text-size";
import { useGifButton } from "../../components/gif-button";
import { GifSourceChoice, useServerSearches } from "../../components/gif-source";
import { RemoveDeviceDialog } from "../../components/remove-device";
import { SettingsNavGroup, SettingsNavIcon, SettingsNavMark, SettingsWindow, settingsNavItem, useEscapeToClose } from "../../components/settings-window";
import { settingsHeading, settingsList } from "../../components/settings-ui";
import { CallDock } from "../../components/call-dock";
import { AddDevicePanel } from "../../components/add-device";
import { lockNow, systemUnlockDetail } from "../../components/app-lock";
import { DocsLink, ExternalLink } from "../../components/docs-link";
import { SETTINGS_DOCS } from "../../lib/docs";
import { ChooseFriendsDialog, HelpFriendDialog, namesList, useFriendRecovery, useHeldShares } from "../../components/friend-recovery";
import { bannerStyle } from "../../lib/banner";
import { BannerPicker } from "../../components/banner-picker";
import { ColorChoice } from "../../components/color-choice";
import { nameStyle, parseGradient, readable } from "../../lib/readable-colors";
import { INPUT_MODES, useCallAudio, useCallLevels } from "../../components/call";
import { CallVolume, LevelMeter, METER_FLOOR_DB } from "../../components/audio-controls";
import { ShortcutRecorder, processingOff, processingOn, useMicTest } from "../../components/voice-settings";
import { CAN_TALK_ANYWHERE, useCallShortcuts, useVideoSettings, useVoiceSettings } from "../../core/voice";
import { CAN_USE_CAMERA, SelfView, useCamera } from "../../components/camera";
import { FRAME_RATES, RESOLUTIONS, cameraFor } from "../../lib/camera";
import { BEST_FIRST, CAN_DO_VIDEO, capabilities, type Capabilities } from "../../lib/video-codec";
import { looksProcessed, micInUse } from "../../lib/mic-hint";
import { BackupStorageList, useBackupStorages } from "../../components/backup-storage";
import { scheduleSummary } from "../../lib/backup-storage";
import { HIDDEN, shownAddress } from "../../lib/addresses";
import { isAndroid, isMobileDevice } from "../../lib/platform";
import { HOME } from "../../lib/wallpaper";
import { forgetTrustedSites, trustedSites } from "../../lib/trusted-links";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsScreen,
});

type Page = {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Extra words people might search for. */
  keywords: string;
  /** The page, or one of its sub-pages (`/settings#id/sub`). */
  body: (sub?: string) => ReactNode;
  /** Sub-pages shown under it in the sidebar. */
  useSubpages?: () => { id: string; label: string; dot?: DotState }[];
  /** Sub-pages search finds directly, with their own words. */
  subpages?: { id: string; label: string; keywords: string }[];
};

/** Privacy's sub-pages, in sidebar order (`/settings#privacy/requests`). */
const PRIVACY_PAGES = [
  { id: "requests", label: "Friend requests", keywords: "friend requests link code friends of friends groups communities invites bots preview" },
  { id: "messages", label: "Direct messages", keywords: "messages strangers dm write requests off communities" },
  { id: "profile", label: "Who sees your profile", keywords: "profile picture about status colour banner small groups" },
  { id: "pictures", label: "Pictures and files", keywords: "pictures photos images files blur download strangers media communities" },
  { id: "online", label: "Online and typing", keywords: "online status last seen offline typing invisible" },
] as const;

/** Settings pages, in groups. Links elsewhere open one with `/settings#id`. */
const groups: { label: string; pages: Page[] }[] = [
  {
    label: "You",
    pages: [
      { id: "profile", label: "Profile", icon: UserRound, keywords: "username name colour color picture photo avatar identity key", body: () => <ProfileSection /> },
      { id: "recovery", label: "Recovery words", icon: KeyRound, keywords: "words restore account lost phrase friends help recovery", body: () => <RecoverySection /> },
      { id: "devices", label: "Your devices", icon: Laptop, keywords: "phone laptop computer link add sync", body: () => <DevicesSection /> },
    ],
  },
  {
    label: "Privacy and safety",
    pages: [
      {
        id: "privacy",
        label: "Privacy",
        icon: Lock,
        keywords: "friend requests messages invites groups strangers spam who can links websites trusted ip address hide screen share",
        body: (sub) => <PrivacySection sub={sub} />,
        useSubpages: () => PRIVACY_PAGES.map((p) => ({ id: p.id, label: p.label })),
        subpages: PRIVACY_PAGES.map((p) => ({ ...p })),
      },
      { id: "lock", label: "App lock", icon: LockKeyhole, keywords: "pin password windows hello touch id fingerprint lock protect", body: () => <AppLockSection /> },
      { id: "blocked", label: "Blocked and ignored", icon: Ban, keywords: "block unblock ignore spam", body: () => <BlockedSection /> },
    ],
  },
  {
    label: "Messages",
    pages: [
      { id: "sounds", label: "Sounds", icon: Volume2, keywords: "chime volume notification audio ringtone ringing calls mention mute deafen push to talk", body: () => <SoundsSection /> },
      {
        id: "voice",
        label: "Voice and video",
        icon: Mic,
        keywords:
          "microphone speaker headphones volume calls test hear yourself push to talk voice activity sensitivity noise suppression echo cancellation gain shortcuts keys mute turn off sound camera webcam video preview resolution frame rate",
        body: () => <VoiceSection />,
      },
      {
        id: "games",
        label: "Games",
        icon: Gamepad2,
        keywords: "game playing activity detect found running program exe add show hide communities voice channel join link last played in-game overlay corner talking over",
        body: () => (
          <Section id="games" title="Games" description="selfchat finds the game you're playing. Choose which ones show, and where.">
            <GamesSettings />
          </Section>
        ),
      },
      { id: "media", label: "Files", icon: Paperclip, keywords: "photos pictures images download size gif gifs", body: () => <MediaSection /> },
    ],
  },
  {
    label: "Mailbox and backups",
    pages: [
      {
        id: "node",
        label: "Mailbox",
        icon: Inbox,
        keywords: "mailbox server offline docker raspberry pi always on pair setup built-in this device held by friends hold messages for friends copies copying wake phones relay gif",
        body: (sub) => (sub === "friends" ? <MailboxFriendsSection /> : sub ? <MailboxDetailsSection id={sub} /> : <MailboxSection />),
        useSubpages: () => [
          ...(useMailboxes().data ?? []).map((n) => ({ id: n.id, label: mailboxName(n), dot: n.online ? "ok" : "warning" }) as const),
          { id: "friends", label: "Hold messages for friends" },
        ],
      },
      { id: "backups", label: "Backups", icon: Archive, keywords: "backup export save copy restore storage s3 bucket backblaze google drive onedrive microsoft sign in disconnect schedule sync keys", body: () => <BackupsSection /> },
      { id: "connection", label: "Connection check", icon: Activity, keywords: "network internet relay working problem", body: () => <ConnectionSection /> },
    ],
  },
  {
    label: "This device",
    pages: [
      // On a computer: the tray and starting with it. On Android: how
      // messages and calls reach the phone while selfchat is closed. Neither
      // on an iPhone or iPad.
      ...(isMobileDevice && !isAndroid
        ? []
        : [
            {
              id: "background",
              label: "Running in the background",
              icon: Power,
              keywords: isAndroid
                ? "background connection connected closed notifications calls ring battery push google unifiedpush ntfy"
                : "tray start login startup minimised away close quit",
              body: () => <BackgroundSection />,
            } satisfies Page,
          ]),
      { id: "storage", label: "Storage", icon: HardDrive, keywords: "space disk files clear free clean up delete old automatic", body: () => <StorageSection /> },
      { id: "appearance", label: "Appearance", icon: Palette, keywords: "theme dark light graphite paper text size bigger font zoom my messages colour color tint", body: () => <AppearanceSection /> },
      { id: "about", label: "About and updates", icon: Info, keywords: "version update install", body: () => <AboutSection /> },
    ],
  },
];

const pages = groups.flatMap((g) => g.pages);

function SettingsScreen() {
  const hash = useLocation({ select: (l) => l.hash });
  return hash.startsWith("community/") ? <CommunitySettingsPage hash={hash} /> : <PersonalSettings />;
}

function PersonalSettings() {
  const hash = useLocation({ select: (l) => l.hash });
  const navigate = useNavigate();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [pageId, sub] = hash.split(/\/(.*)/s);
  const current = pages.find((p) => p.id === pageId) ?? pages[0];
  const go = (id: string) => void navigate({ to: "/settings", hash: id, replace: true });
  // A phone shows the list of pages until you pick one, then that page.
  const narrow = useNarrow();
  const showList = !narrow || !hash;
  const showPage = !narrow || !!hash;
  const page = useRef<HTMLDivElement>(null);
  const close = () => router.history.push(useUi.getState().beforeSettings ?? "/direct");
  useEscapeToClose(close);
  // A link to a page further down the list shows where you are in it.
  useEffect(() => {
    document.querySelector('nav[aria-label="Settings"] [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [hash]);

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const hits: Page[] = pages.filter((p) => `${p.label} ${p.keywords}`.toLowerCase().includes(q));
    // A sub-page matches on its own ("typing" opens Privacy › Online and typing).
    for (const p of pages) {
      for (const s of p.subpages ?? []) {
        if (`${s.label} ${s.keywords}`.toLowerCase().includes(q)) {
          hits.push({ ...p, id: `${p.id}/${s.id}`, label: `${p.label} › ${s.label}`, keywords: s.keywords, useSubpages: undefined });
        }
      }
    }
    return hits;
  }, [query]);

  const pick = (id: string) => {
    go(id);
    setQuery("");
  };

  return (
    <SettingsWindow
      onClose={close}
      hideNav={!showList}
      hidePage={!showPage}
      scrollRef={page}
      aside={current.id === "profile" && <ProfilePreview />}
      nav={
        <>
          <div className="flex flex-col gap-3 px-3 pt-8 pb-3 max-md:pt-4">
            {/* A phone has no close button next to the list, so going back is here. */}
            {narrow ? (
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={close}>
                  <ArrowLeft />
                </Button>
                <h2 className="font-display text-[17px] font-semibold tracking-tight">Settings</h2>
              </div>
            ) : (
              <h2 className="sr-only">Settings</h2>
            )}
            <YouCard onClick={() => pick("profile")} />
            <label className="relative flex items-center">
              <Search className="pointer-events-none absolute left-3 size-4 text-faint" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && found?.[0]) pick(found[0].id);
                  if (e.key === "Escape") setQuery("");
                }}
                placeholder="Search settings"
                aria-label="Search settings"
                className="h-9 w-full rounded-[10px] border border-line bg-field pr-8 pl-9 text-[13.5px] text-fg outline-none placeholder:text-faint focus:border-volt/70"
              />
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute right-2.5 text-faint hover:text-fg">
                  <X className="size-3.5" />
                </button>
              )}
            </label>
          </div>
          <nav aria-label="Settings" className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
            {found ? (
              found.length ? (
                <NavList pages={found} current={current.id} sub={sub} onPick={pick} />
              ) : (
                <p className="px-3 py-2 text-[13px] text-faint">Nothing matches “{query.trim()}”.</p>
              )
            ) : (
              groups.map((g) => (
                <SettingsNavGroup key={g.label} label={g.label}>
                  <NavList pages={g.pages} current={current.id} sub={sub} onPick={go} />
                </SettingsNavGroup>
              ))
            )}
          </nav>
          <CallDock />
        </>
      }
    >
      {narrow && (
        <Button variant="ghost" size="sm" className="mb-3 -ml-2" onClick={() => void navigate({ to: "/settings", hash: "", replace: true })}>
          <ChevronLeft /> Settings
        </Button>
      )}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={hash || current.id} {...fade} onAnimationStart={() => page.current?.scrollTo(0, 0)} className="flex flex-col">
          {current.body(sub || undefined)}
        </motion.div>
      </AnimatePresence>
    </SettingsWindow>
  );
}

function NavList({ pages, current, sub, onPick }: { pages: Page[]; current: string; sub?: string; onPick: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-0.5">
      {pages.map((p) => (
        <div key={p.id}>
          <a
            href={`#${p.id}`}
            aria-current={current === p.id && !sub ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              onPick(p.id);
            }}
            className={settingsNavItem(current === p.id)}
          >
            {current === p.id && !sub && <SettingsNavMark id="settings-nav" />}
            <SettingsNavIcon icon={p.icon} current={current === p.id} />
            <span className="min-w-0 flex-1 truncate">{p.label}</span>
            <NavHint id={p.id} />
            {p.useSubpages && <SubChevron open={current === p.id} />}
          </a>
          {p.useSubpages && (
            <AnimatePresence initial={false}>
              {current === p.id && <SubNav page={p} sub={sub} onPick={onPick} />}
            </AnimatePresence>
          )}
        </div>
      ))}
    </div>
  );
}

function SubChevron({ open }: { open: boolean }) {
  return (
    <motion.span animate={{ rotate: open ? 90 : 0 }} transition={spring.snappy} className="flex text-faint">
      <ChevronRight className="size-3.5" />
    </motion.span>
  );
}

/** A page's sub-pages, indented under it (Mailbox › each mailbox). */
function SubNav({ page, sub, onPick }: { page: Page; sub?: string; onPick: (id: string) => void }) {
  const items = page.useSubpages!();
  if (items.length === 0) return null;
  return (
    <motion.div {...collapse} className="overflow-hidden">
      <div className="my-0.5 ml-[18px] flex flex-col gap-0.5 border-l border-line pl-2.5">
        {items.map((i) => (
          <a
            key={i.id}
            href={`#${page.id}/${i.id}`}
            aria-current={sub === i.id ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              onPick(`${page.id}/${i.id}`);
            }}
            className={cn(
              "relative isolate flex items-center gap-2 rounded-[9px] px-2.5 py-[5px] text-[13px]",
              sub === i.id ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
            )}
          >
            {sub === i.id && (
              <motion.span layoutId="settings-nav" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-[9px] selected" />
            )}
            {i.dot ? (
              <StatusDot state={i.dot} />
            ) : (
              <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", sub === i.id ? "bg-volt" : "bg-transparent")} />
            )}
            <span className="min-w-0 flex-1 truncate">{i.label}</span>
          </a>
        ))}
      </div>
    </motion.div>
  );
}

/** A small dot next to a page that wants attention. */
function NavHint({ id }: { id: string }) {
  const profile = useAppState().data?.profile;
  const phase = useUpdates((s) => s.phase);
  if (id === "recovery" && profile && !profile.recoverySaved) return <StatusDot state="warning" />;
  if (id === "about" && phase === "ready") return <StatusDot state="ok" />;
  return null;
}

/** You, at the top of the list: a short way to your profile. */
function YouCard({ onClick }: { onClick: () => void }) {
  const profile = useAppState().data?.profile;
  if (!profile) return null;
  return (
    <button type="button" onClick={onClick} className="group flex items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-hover">
      <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-display text-[15px] font-semibold">{profile.name}</span>
        <span className="flex items-center gap-1.5 text-[12.5px] text-faint group-hover:text-muted">
          Edit your profile <Pencil className="size-3" />
        </span>
      </span>
    </button>
  );
}

/** Your profile as friends see it, next to where you change it. */
function ProfilePreview() {
  const profile = useAppState().data?.profile;
  if (!profile) return null;
  const status = statusText(profile.status);
  const name = nameStyle(profile.nameColor ?? null);
  return (
    <div>
      <p className="mb-3 text-[13px] text-faint">How friends see you</p>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="h-24" style={bannerStyle(profile.banner, profile.color)} />
        <div className="px-4 pb-5">
          <span className="-mt-10 mb-2 flex w-fit rounded-[30px] bg-surface p-1">
            <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="xl" />
          </span>
          <p className="truncate font-display text-[17px] font-semibold">
            <span style={name.style} className={name.className}>
              {profile.name}
            </span>
          </p>
          {status && <p className="mt-2 rounded-xl bg-surface-2 px-3 py-2 text-[13px] break-words">{status}</p>}
          {profile.about && (
            <>
              <p className="mt-3 text-[12.5px] font-medium">About me</p>
              <p className="mt-0.5 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-muted">{profile.about}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({
  id,
  title,
  description,
  crumb,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  /** The page this sub-page sits under, shown above the title ("Privacy ›"). */
  crumb?: { label: string; to: string };
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <section id={id} className="scroll-mt-10 max-md:scroll-mt-20">
      <header className="mb-8">
        <div className="min-w-0">
          {crumb && (
            <a
              href={`#${crumb.to}`}
              onClick={(e) => {
                e.preventDefault();
                void navigate({ to: "/settings", hash: crumb.to, replace: true });
              }}
              className="mb-1 inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-fg"
            >
              {crumb.label} <ChevronRight className="size-3" /> <span className="text-faint">{title}</span>
            </a>
          )}
          <h3 className="font-display text-[22px] leading-tight font-semibold tracking-tight">{title}</h3>
          {description && <p className="mt-1.5 max-w-[60ch] text-[13.5px] leading-relaxed text-muted">{description}</p>}
          {SETTINGS_DOCS[id] && <DocsLink path={SETTINGS_DOCS[id]} className="mt-2" />}
        </div>
      </header>
      {/* Direct children are spaced by the gap; buttons keep their own width. */}
      <div className="flex flex-col gap-9 [&>*]:mt-0 [&>button]:self-start">{children}</div>
    </section>
  );
}

/** A group of rows. */
const card = settingsList;
/** A label over a group of cards in one section. */
const groupLabel = cn(settingsHeading, "-mb-6");

function Row({ title, detail, children, className }: { title: ReactNode; detail?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    // The words keep at least 13rem: on a phone a button goes under them
    // rather than squeezing them; a switch still fits beside them.
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line py-3.5 last:border-b-0", className)}>
      <div className="min-w-0 flex-1 basis-52">
        <div className="font-medium">{title}</div>
        {detail && <div className="mt-0.5 text-[13px] leading-relaxed text-faint">{detail}</div>}
      </div>
      {children}
    </div>
  );
}


function useSetting() {
  const settings = useAppState().data?.settings;
  const update = useUpdateSettings();
  return [settings, (patch: Partial<Settings>) => settings && update.mutate({ ...settings, ...patch })] as const;
}

function ProfileSection() {
  const profile = useAppState().data?.profile;
  const setAvatar = useSetAvatar();
  const [picError, setPicError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [banner, setBanner] = useState(false);
  if (!profile) return null;

  return (
    <Section id="profile" title="Profile" description="How friends see you. No email address or phone number needed.">
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="relative h-24" style={bannerStyle(profile.banner, profile.color)}>
          <Button
            size="sm"
            className="absolute top-2.5 right-2.5 border-transparent bg-black/40 text-white hover:bg-black/55"
            onClick={() => setBanner(true)}
          >
            <ImagePlus /> Change banner
          </Button>
        </div>
        <BannerPicker open={banner} onClose={() => setBanner(false)} current={profile.banner} color={profile.color} />
        <div className="flex items-end gap-4 px-5 pb-5">
          <label className="group relative -mt-10 cursor-pointer rounded-[31px] bg-surface p-1" data-tooltip="Change your picture">
            <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="xl" />
            <span className="absolute inset-1 flex items-center justify-center rounded-[27px] bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
              <Camera className="size-5" />
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                setPicError(null);
                try {
                  await setAvatar.mutateAsync(await makeAvatar(file));
                } catch (err) {
                  setPicError(errorMessage(err));
                }
              }}
            />
          </label>
          <div className="min-w-0 flex-1 pb-1">
            <UsernameEditor name={profile.name} color={profile.color} />
            <ProfileStatus status={profile.status ?? null} />
          </div>
          {profile.avatar && (
            <Button size="sm" variant="ghost" className="mb-1" onClick={() => setAvatar.mutate(null)}>
              Remove picture
            </Button>
          )}
        </div>
        {picError && <p className="px-5 pb-4 text-[13px] text-danger">{picError}</p>}
      </div>

      <AboutMe about={profile.about ?? null} />
      <NameColor name={profile.name} color={profile.nameColor ?? null} />
      <ShareProfile />

      <div className={card}>
        <Row
          title={
            <span className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-volt-text" /> Safety code
            </span>
          }
          detail="Each friend has their own. Compare it with them in person or on a call: if it matches, nobody is in the middle."
        >
          <Button size="sm" variant="ghost" onClick={() => setDetails((d) => !d)}>
            {details ? "Hide details" : "Show details"}
          </Button>
        </Row>
        <AnimatePresence initial={false}>
          {details && (
            <motion.div {...collapse} className="overflow-hidden">
              <div className="pb-3.5 text-[12.5px]">
                <div className="text-faint">Identity key: the key that proves messages come from you.</div>
                <code data-selectable className="mt-1 block font-mono break-all text-muted">
                  {profile.identityId}
                </code>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Section>
  );
}

/**
 * A card for picking a colour that opens when you ask: the row shows the
 * colour now (`preview`), and the button beside it opens the palette and
 * picker below. Closed to begin with.
 */
function ColorCard({ title, detail, preview, children }: { title: string; detail: string; preview: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={card}>
      <Row title={title} detail={detail}>
        <div className="flex items-center gap-2">
          {preview}
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            aria-label={open ? `Hide ${title.toLowerCase()} choices` : `Change ${title.toLowerCase()}`}
            data-tooltip={open ? "Hide" : "Change"}
            onClick={() => setOpen((o) => !o)}
          >
            <motion.span animate={{ rotate: open ? 180 : 0 }} transition={spring.snappy} className="flex">
              <ChevronDown className="size-4" />
            </motion.span>
          </Button>
        </div>
      </Row>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="colors" {...collapse} className="overflow-hidden">
            <div className="border-t border-line px-1.5 pt-3 pb-3.5">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** A small swatch of a picked colour (or gradient), as it looks on Graphite. */
function colorSwatch(c: string | null): Record<string, string> {
  const g = parseGradient(c);
  if (g) return { background: `linear-gradient(${g.angle}deg, ${readable(g.from, "graphite")}, ${readable(g.to, "graphite")})` };
  return c ? { background: readable(c, "graphite") } : {};
}

/** Name colour: friends see your username in it, in groups too. */
function NameColor({ name, color }: { name: string; color: string | null }) {
  const set = useSetNameColor();
  return (
    <ColorCard
      title="Name colour"
      detail="Friends see your username in this colour, in groups too. It's adjusted to stay readable on each theme."
      preview={
        <span style={nameStyle(color).style} className={cn("max-w-40 truncate font-medium", nameStyle(color).className)}>
          {name}
        </span>
      }
    >
      <ColorChoice name="name-color" label="Name colour" none="Usual colour" value={color} onChange={(c) => set.mutate(c)} />
      {set.error && <p className="mt-2 text-[12.5px] text-danger">{errorMessage(set.error)}</p>}
    </ColorCard>
  );
}

/** "About me": a few lines friends see on your profile, edited in place. */
function AboutMe({ about }: { about: string | null }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(about ?? "");
  const save = useMutation({
    mutationFn: (text: string) => api.setAbout(text),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.state });
      setEditing(false);
    },
  });
  return (
    <div>
      <h4 className={cn(labelClass, "mb-3")}>About me</h4>
      <div className="rounded-2xl border border-line bg-surface px-4 py-3.5">
        {editing ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(draft);
            }}
          >
            <Textarea
              autoFocus
              aria-label="About me"
              maxLength={190}
              placeholder="A few lines friends see on your profile"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
              className="min-h-20"
            />
            <div className="flex items-center gap-2">
              <span className="flex-1 text-[12px] text-faint tabular-nums">{draft.length} / 190</span>
              {save.error && <span className="text-[13px] text-danger">{errorMessage(save.error)}</span>}
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" variant="primary" disabled={save.isPending || draft.trim() === (about ?? "")}>
                Save
              </Button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraft(about ?? "");
              setEditing(true);
            }}
            className="group flex w-full items-start gap-3 text-left"
          >
            <p className={cn("flex-1 leading-relaxed whitespace-pre-line", about ? "text-fg" : "text-faint")}>
              {about || "Add a few lines about yourself. Friends see them on your profile."}
            </p>
            <Pencil className="mt-1 size-4 shrink-0 text-faint group-hover:text-fg" />
          </button>
        )}
      </div>
    </div>
  );
}

/** Your friend code, link and QR code: the same as in the Add a friend dialog. */
function ShareProfile() {
  return (
    <div>
      <h4 className={cn(labelClass, "mb-3")}>Share your profile</h4>
      <MyCode />
    </div>
  );
}

/** Your custom status on the profile card, with a pencil to change it. */
function ProfileStatus({ status }: { status: CustomStatus | null }) {
  const [editing, setEditing] = useState(false);
  const shown = statusText(status);
  return (
    <>
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="group mt-0.5 flex max-w-full items-center gap-1.5 text-left text-[13px] text-faint hover:text-fg"
      >
        {shown ? <span className="truncate text-muted">{shown}</span> : <><Smile className="size-3.5" /> Set a custom status</>}
        {shown && <Pencil className="size-3 shrink-0 opacity-0 group-hover:opacity-100" />}
      </button>
      <CustomStatusDialog open={editing} current={status} onClose={() => setEditing(false)} />
    </>
  );
}

/** Your username, with a pencil to change it in place. */
function UsernameEditor({ name, color }: { name: string; color: string }) {
  const update = useUpdateProfile();
  return (
    <InlineEdit
      value={name}
      label="username"
      className="text-xl"
      error={update.error ? errorMessage(update.error) : undefined}
      onSave={(next) => update.mutateAsync({ name: next, color })}
    />
  );
}

function RecoverySection() {
  const profile = useAppState().data?.profile;
  const [show, setShow] = useState(false);
  const words = useRecoveryWords(show);
  const open = useUi((s) => s.open);
  const others = (useDevices().data ?? []).filter((d) => !d.thisDevice).length;
  if (!profile) return null;
  const saved = profile.recoverySaved;
  return (
    <Section
      id="recovery"
      title="Recovery words"
      description="24 words that get your account back if you lose every device. Keep them somewhere private."
    >
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border px-5 py-4",
          saved ? "border-line bg-surface" : "border-warning/40 bg-warning/10",
        )}
      >
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl",
            saved ? "bg-success/15 text-success" : "bg-warning/20 text-warning",
          )}
        >
          {saved ? <Check className="size-5" /> : <KeyRound className="size-5" />}
        </span>
        <div className="min-w-0 flex-1 basis-44">
          <p className="font-medium">{saved ? "You've saved your recovery words" : "You haven't saved your recovery words yet"}</p>
          <p className="text-[13px] text-muted">
            {saved
              ? "Keep them safe. Anyone with them can open your account."
              : others > 0
                ? `Your other ${others === 1 ? "device" : `${others} devices`} can bring this one back. The words also cover losing every device.`
                : "Without them or another device, losing this one means losing your account."}
          </p>
        </div>
        {!saved && (
          <Button size="sm" variant="primary" onClick={() => open("recovery")}>
            Save now
          </Button>
        )}
        <Button size="sm" onClick={() => setShow((s) => !s)}>
          {show ? "Hide words" : "Show words"}
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {show && words.data && (
          <motion.div {...collapse} className="overflow-hidden">
            <div className="flex flex-col gap-4">
              <WordsGrid words={words.data} />
              <SaveWordsActions words={words.data} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <FriendRecoveryCards />
      <ReplaceWordsCard />
    </Section>
  );
}

/** Replacing your recovery words if someone else may have seen them. */
function ReplaceWordsCard() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className={groupLabel}>If someone saw your words</p>
      <div className={card}>
        <Row
          title="Replace your recovery words"
          detail="Get 24 new words. Your friends and chats stay, and the old words stop working."
        >
          <Button size="sm" variant="danger" onClick={() => setOpen(true)}>
            Replace words
          </Button>
        </Row>
      </div>
      <ReplaceWordsDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Friend recovery: who keeps a piece of your words, and helping friends. */
function FriendRecoveryCards() {
  const fr = useFriendRecovery().data;
  const held = useHeldShares().data ?? [];
  const qc = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const [helping, setHelping] = useState(false);
  const [busy, setBusy] = useState(false);
  const names = fr?.friends.map((f) => f.name) ?? [];
  return (
    <>
      <p className={groupLabel}>Friend recovery</p>
      <div className={card}>
        <Row
          title="Friends who can help"
          detail={
            fr?.on
              ? `${namesList(names)} each keep a piece of your words. Any ${fr.needed} of them can help you back in.`
              : "Friends you trust each keep a piece of your words. Enough of them together can help you back in."
          }
        >
          <div className="flex gap-2">
            {fr?.on && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={async () => {
                  if (!confirm("Turn off friend recovery? Your friends will be asked to delete the pieces they keep.")) return;
                  setBusy(true);
                  try {
                    await api.turnOffFriendRecovery();
                    await qc.invalidateQueries({ queryKey: ["friend-recovery"] });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Turn off
              </Button>
            )}
            <Button size="sm" onClick={() => setChoosing(true)}>
              {fr?.on ? "Change" : "Choose friends"}
            </Button>
          </div>
        </Row>
        <Row
          title="Help a friend get back in"
          detail={
            held.length
              ? `You keep a piece for ${namesList(held.map((h) => h.name))}. Open the help link they send you.`
              : "When a friend chooses you, you keep a piece of their words here."
          }
        >
          <Button size="sm" disabled={!held.length} onClick={() => setHelping(true)}>
            Open a help link
          </Button>
        </Row>
      </div>
      <ChooseFriendsDialog open={choosing} onClose={() => setChoosing(false)} />
      <HelpFriendDialog open={helping} onClose={() => setHelping(false)} />
    </>
  );
}

function DevicesSection() {
  const devices = useDevices().data ?? [];
  const remove = useRemoveDevice();
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [replacing, setReplacing] = useState(false);
  return (
    <Section
      id="devices"
      title="Your devices"
      description="Use selfchat on all your devices, with the same friends and chats on each."
    >
      <div className={card}>
        {devices.map((d) => (
          <Row
            key={d.id}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <DeviceIcon name={d.name} />
                <DeviceName id={d.id} name={d.name} thisDevice={d.thisDevice} />
                {d.thisDevice && <span className="shrink-0 text-[12px] font-normal text-faint">This device</span>}
              </span>
            }
            detail={
              d.thisDevice
                ? "The device you're using now. Removing selfchat here deletes its copy only."
                : d.online
                  ? "Online"
                  : d.lastSeen
                    ? `Last seen ${new Date(d.lastSeen).toLocaleString()}`
                    : `Added ${new Date(d.addedAt).toLocaleDateString()}`
            }
          >
            {d.thisDevice ? (
              <Button size="sm" variant="danger" onClick={() => setLeaving(true)}>
                Sign out
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={remove.isPending}
                onClick={() => {
                  if (confirm(`Remove ${d.name}? It will stop getting your messages, and only comes back if you add it again.`))
                    remove.mutate(d.id);
                }}
              >
                Remove
              </Button>
            )}
          </Row>
        ))}
      </div>

      <RemoveDeviceDialog open={leaving} onClose={() => setLeaving(false)} />
      {added && (
        <p className="mt-3 flex items-center gap-2 text-[13px] text-muted">
          <StatusDot state="ok" /> Added {added}. Your chats are on it now.
        </p>
      )}

      {adding ? (
        <AddDevicePanel
          onAdded={(name) => {
            setAdded(name);
            setAdding(false);
          }}
          onClose={() => setAdding(false)}
        />
      ) : (
        <Button className="mt-3" onClick={() => { setAdded(null); setAdding(true); }}>
          <Smartphone /> Add a device
        </Button>
      )}
      <div className={`${card} mt-4`}>
        <Row
          title="Lost a device"
          detail="Remove it above to keep it out. Anyone with your recovery words can still add a new device, so replace them too."
        >
          <Button size="sm" variant="ghost" onClick={() => setReplacing(true)}>
            Replace words
          </Button>
        </Row>
      </div>
      <ReplaceWordsDialog open={replacing} onClose={() => setReplacing(false)} />
      <TailscaleNote />
    </Section>
  );
}

/** A device's name, with a pencil to change it on all your devices. */
function DeviceName({ id, name, thisDevice }: { id: string; name: string; thisDevice: boolean }) {
  const rename = useRenameDevice();
  return (
    <InlineEdit
      value={name}
      label="device name"
      placeholder={thisDevice ? "This device's own name" : "Device name"}
      maxLength={64}
      allowEmpty={thisDevice}
      compact
      error={rename.error ? errorMessage(rename.error) : undefined}
      onSave={(next) => rename.mutateAsync({ id, name: next })}
    />
  );
}

function DeviceIcon({ name }: { name: string }) {
  const Icon = /phone|android/i.test(name) ? Smartphone : /mac|laptop/i.test(name) ? Laptop : Monitor;
  return <Icon className="size-4 text-muted" />;
}

function TailscaleNote() {
  const net = useNetworkStatus().data;
  if (!net?.tailscale) return null;
  return (
    <p className="mt-3 flex items-center gap-2 text-[13px] text-muted">
      <StatusDot state="ok" /> Tailscale found. Your devices on it connect to each other directly, wherever they are.
    </p>
  );
}

/** Settings › Mailbox: your mailboxes at a glance, then the common tasks. */
function MailboxSection() {
  const [s] = useSetting();
  const navigate = useNavigate();
  const list = useMailboxes();
  const nodes = list.data;
  const connections = useMailboxesConnections(nodes ?? []);
  const mailbox = useSetMailbox();
  const backups = useBackupStorages().data;
  const [adding, setAdding] = useState(false);
  const selfchats = useSelfchatMailboxAvailable().data ?? false;
  // A pairing link opened from outside the app (see opened-links.tsx): add that server.
  const linkOpened = useUi((u) => u.linkOpened);
  const [pairLink, setPairLink] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!linkOpened || openedLinkKind(linkOpened) !== "pair") return;
    useUi.getState().setLinkOpened(null);
    setPairLink(linkOpened);
    setAdding(true);
  }, [linkOpened]);
  if (!s || !nodes) return null;
  // Computers can run a built-in mailbox; phones and tablets can't.
  const canHaveBuiltIn = !isMobileDevice;

  const open = (sub?: string) => void navigate({ to: "/settings", hash: sub ? `node/${sub}` : "node", replace: true });
  const hasMailbox = s.builtinMailbox || nodes.length > 0;
  const online = nodes.filter((n) => n.online).length;
  // This computer's built-in mailbox has its own row with its switch, on or off.
  const here = nodes.find((n) => n.builtin);
  const others = nodes.filter((n) => !n.builtin);
  const offerSelfchats = selfchats && !nodes.some((n) => n.selfchat);
  const lastBackup = Math.max(0, ...(backups ?? []).map((b) => b.lastBackupAt ?? 0));
  const schedules = [...new Set((backups ?? []).map((b) => scheduleSummary(b.schedule)))];

  return (
    <Section id="node" title="Mailbox" description="Holds your messages while your devices are off, so nothing gets missed.">
      <div>
        <div className="mb-3 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2">
          <h4 className={cn(labelClass, "whitespace-nowrap")}>Your mailboxes</h4>
          {nodes.length > 0 && (
            <span className="text-[12.5px] whitespace-nowrap text-faint">
              {online} of {nodes.length} online
            </span>
          )}
          <AnimatePresence initial={false}>
            {(nodes.length > 0 || canHaveBuiltIn || offerSelfchats) && !adding && (
              <motion.div key="add" {...fade} className="ml-auto">
                <Button size="sm" onClick={() => setAdding(true)}>
                  <Server /> Add a mailbox server
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <AnimatePresence initial={false}>
          {adding && (
            <motion.div key="panel" {...collapse} className="overflow-hidden">
              <div className="pb-3">
                <AddServer
                  key={pairLink}
                  link={pairLink}
                  onClose={() => {
                    setAdding(false);
                    setPairLink(undefined);
                  }}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {others.length > 0 || canHaveBuiltIn || offerSelfchats ? (
          <div className={card}>
            {others.map((n) => {
              const i = nodes.indexOf(n);
              return <MailboxListRow key={n.id} n={n} connection={connections[i]?.data} checking={!!connections[i]?.isLoading} onOpen={() => open(n.id)} />;
            })}
            {offerSelfchats && <SelfchatMailboxRow />}
            {canHaveBuiltIn &&
              (here ? (
                <MailboxListRow
                  n={here}
                  connection={connections[nodes.indexOf(here)]?.data}
                  checking={!!connections[nodes.indexOf(here)]?.isLoading}
                  onOpen={() => open(here.id)}
                  control={<BuiltInSwitch on disabled={mailbox.isPending} onChange={(v) => mailbox.mutate(v)} />}
                />
              ) : (
                <BuiltInOffRow on={s.builtinMailbox} disabled={mailbox.isPending} onChange={(v) => mailbox.mutate(v)} />
              ))}
          </div>
        ) : (
          !adding && (
            <div className="flex flex-col items-center rounded-2xl border border-line bg-surface px-6 py-9 text-center">
              <span className="flex size-11 items-center justify-center rounded-[14px] border border-line text-muted">
                <Inbox className="size-5" />
              </span>
              <div className="mt-3 font-medium">No mailbox yet</div>
              <p className="mt-1 max-w-[44ch] text-[13px] leading-relaxed text-muted">
                Add a mailbox server so messages wait for you while your devices are off. A computer with selfchat can hold them too, while it's on.
              </p>
              <Button variant="primary" className="mt-4" onClick={() => setAdding(true)}>
                <Server /> Add a mailbox server
              </Button>
            </div>
          )
        )}
      </div>

      <HeldByFriends />

      <div>
        <h4 className={cn(labelClass, "mb-3")}>Common tasks</h4>
        <div className={card}>
          <LinkRow
            icon={<Users className="size-4" />}
            title="Hold messages for my friends"
            detail={
              hasMailbox
                ? "Friends without a mailbox of their own can leave messages with you while they're offline."
                : "Turn on the built-in mailbox or add a mailbox server first."
            }
            value={s.hold.on ? "On" : "Off"}
            onClick={() => open("friends")}
          />
          <LinkRow
            icon={<Archive className="size-4" />}
            title="Backups"
            detail={
              !backups?.length
                ? "With a mailbox or other backup storage, a new device can get everything back with your recovery words."
                : lastBackup
                  ? `Last backup ${new Date(lastBackup).toLocaleString()}.`
                  : "Not backed up yet."
            }
            value={schedules.length === 0 ? undefined : schedules.length === 1 ? schedules[0] : "On"}
            onClick={() => void navigate({ to: "/settings", hash: "backups", replace: true })}
          />
        </div>
        {mailbox.error && <p className="mt-2 px-1 text-[13px] text-danger">{errorMessage(mailbox.error)}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Explainer
          icon={<Server className="size-4" />}
          title="A mailbox server"
          body="selfchat-server on a home server, a NAS, a Raspberry Pi or a rented server, set up with one command. It's on all the time, it's only for you, and it can't read your messages."
        />
        <Explainer
          icon={<Users className="size-4" />}
          title="Community servers"
          body="Servers people run for communities, with channels for a group of people. Your direct chats and groups never go through them."
        />
      </div>
    </Section>
  );
}

/** A small icon in front of a row's title. */
function TaskTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="text-muted">{icon}</span> {children}
    </span>
  );
}

/** A row that opens another page: its title, one line, how it's set now, and a chevron. */
function LinkRow({ icon, title, detail, value, onClick }: { icon: ReactNode; title: string; detail: ReactNode; value?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-4 border-b border-line px-2 py-3.5 text-left last:border-b-0 hover:bg-hover">
      <div className="min-w-0 flex-1">
        <div className="font-medium">
          <TaskTitle icon={icon}>{title}</TaskTitle>
        </div>
        <div className="mt-0.5 pl-[26px] text-[13px] leading-relaxed text-faint">{detail}</div>
      </div>
      {value && <span className="text-[13px] text-muted">{value}</span>}
      <ChevronRight className="size-4 shrink-0 text-faint" />
    </button>
  );
}

/** One of your mailboxes in the overview: its name, whether it's online, how it's connected. Opens its page. */
function MailboxListRow({
  n,
  connection,
  checking,
  onOpen,
  control,
}: {
  n: Mailbox;
  connection: MailboxDetails | undefined;
  checking: boolean;
  onOpen: () => void;
  /** A switch at the end of the row (the built-in mailbox's). */
  control?: ReactNode;
}) {
  const how = !n.online ? null : connection?.connection ? (connection.connection.direct ? "Direct" : "Through a relay") : checking ? "Checking…" : null;
  const kind = isBuiltIn(n) ? "Built-in mailbox" : "Mailbox server";
  const canName = !isBuiltIn(n) && !n.selfchat && n.features.includes("name");
  return (
    // The whole row opens the page with the mouse; the name is the button for the keyboard.
    <div onClick={onOpen} className="flex cursor-pointer items-center gap-3 border-b border-line px-2 py-3.5 last:border-b-0 hover:bg-hover">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-line text-muted">
        {isBuiltIn(n) ? <Monitor className="size-4" /> : <Server className="size-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 font-medium">
          <StatusDot state={n.online ? "ok" : "warning"} />
          {canName ? (
            <span onClick={(e) => e.stopPropagation()} className="min-w-0">
              <MailboxNameEditor id={n.id} name={n.name} canName compact placeholder={mailboxName(n)} />
            </span>
          ) : (
            <button type="button" onClick={(e) => (e.stopPropagation(), onOpen())} className={cn("truncate text-left", !n.builtin && !n.name && !n.builtinOn && !n.selfchat && "font-mono text-[13px]")}>
              {mailboxName(n)}
            </button>
          )}
        </div>
        <div className="mt-0.5 truncate pl-[18px] text-[13px] text-faint">
          {kind} · {n.online ? "Online" : `Offline${n.lastSeen ? `, last reached ${new Date(n.lastSeen).toLocaleString()}` : ", not reached yet"}`}
        </div>
      </div>
      {how && (
        <span className="shrink-0 text-[13px] text-muted @max-[440px]:hidden">
          <Shimmer active={how === "Checking…"}>{how}</Shimmer>
        </span>
      )}
      {control && (
        <span onClick={(e) => e.stopPropagation()} className="shrink-0">
          {control}
        </span>
      )}
      <ChevronRight className="size-4 shrink-0 text-faint" />
    </div>
  );
}

/** selfchat's own mailbox server, while you don't use it: what it is, and a button to. */
function SelfchatMailboxRow() {
  const join = useJoinSelfchatMailbox();
  return (
    <div className="flex items-center gap-3 border-b border-line px-2 py-3.5 last:border-b-0">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-line text-muted">
        <Server className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium">selfchat's mailbox server</div>
        <div className="mt-0.5 text-[13px] leading-relaxed text-faint">
          Always on and free, with 500 MB of room. It keeps messages for up to 30 days, and can't read them.
        </div>
        {join.error && <p className="mt-1 text-[13px] text-danger">{errorMessage(join.error)}</p>}
      </div>
      <Button size="sm" disabled={join.isPending} onClick={() => join.mutate()}>
        {join.isPending ? "Joining…" : "Use it"}
      </Button>
    </div>
  );
}

/** The built-in mailbox's one switch, at the end of its row in "Your mailboxes". */
function BuiltInSwitch({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return <Switch label="Built-in mailbox" checked={on} disabled={disabled} onCheckedChange={onChange} />;
}

/** This computer's built-in mailbox while it's off (or starting): what it does, and its switch. */
function BuiltInOffRow({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center gap-3 border-b border-line px-2 py-3.5 last:border-b-0">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-line text-muted">
        <Monitor className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium">This device</div>
        <div className="mt-0.5 text-[13px] leading-relaxed text-faint">
          {on ? "Built-in mailbox · Starting…" : "Built-in mailbox · Off. Turn it on to hold messages on this computer while it's on. It can't read them."}
        </div>
      </div>
      <BuiltInSwitch on={on} disabled={disabled} onChange={onChange} />
    </div>
  );
}

/** Friends' mailboxes that hold your messages, under your own; each can be stopped. */
function HeldByFriends() {
  const qc = useQueryClient();
  const offers = useMailboxOffers().data ?? [];
  const [stopping, setStopping] = useState<{ identity: string; name: string } | null>(null);
  // One row per friend, however many of their mailboxes hold yours.
  const friends = [...new Map(offers.filter((o) => !o.outgoing && o.state === "accepted").map((o) => [o.identity, o.name])).entries()];
  if (friends.length === 0) return null;
  return (
    <div>
      <h4 className={cn(labelClass, "mb-3")}>Held by friends</h4>
      <div className={card}>
        {friends.map(([identity, name]) => (
          <Row key={identity} className="px-2" title={`${name}'s mailbox`} detail="Holds your messages while your devices are off. It can't read them.">
            <Button size="sm" variant="ghost" onClick={() => setStopping({ identity, name })}>
              Stop
            </Button>
          </Row>
        ))}
      </div>
      <ConfirmDialog
        open={!!stopping}
        onClose={() => setStopping(null)}
        title={`Stop ${stopping?.name ?? ""} holding your messages?`}
        description="Your friends stop leaving your messages there, and your devices stop collecting from it."
        action="Stop"
        onConfirm={async () => {
          if (!stopping) return;
          await api.stopFriendHoldingMine(stopping.identity);
          await qc.invalidateQueries({ queryKey: offersKey });
        }}
      />
    </div>
  );
}

/** The top of a mailbox page: a way back, an icon, the title and one sentence. */
function MailboxPageHeader({
  icon,
  title,
  description,
  onBack,
  trail,
  action,
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  onBack: () => void;
  trail: string;
  action?: ReactNode;
}) {
  return (
    <>
      <button type="button" onClick={onBack} className="mb-3 flex items-center gap-1 text-[12.5px] text-faint hover:text-fg">
        Mailbox <ChevronRight className="size-3" /> <span className="text-muted">{trail}</span>
      </button>
      <header className="mb-7 flex items-start gap-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-[14px] border border-line bg-surface text-volt-text">{icon}</span>
        <div className="min-w-0 flex-1">
          {title}
          {description && <div className="mt-1.5 max-w-[56ch] leading-relaxed text-muted">{description}</div>}
          <DocsLink path={SETTINGS_DOCS.node!} className="mt-2" />
        </div>
        {action}
      </header>
    </>
  );
}

const pageTitle = "font-display text-[22px] leading-tight font-semibold tracking-tight";
const labelClass = settingsHeading;

/** Settings › Mailbox › Hold messages for my friends. */
function MailboxFriendsSection() {
  const [s] = useSetting();
  const nodes = useMailboxes().data ?? [];
  const navigate = useNavigate();
  if (!s) return null;
  return (
    <section id="node/friends">
      <MailboxPageHeader
        icon={<Users className="size-5" />}
        title={<h3 className={pageTitle}>Hold messages for my friends</h3>}
        description="Let friends leave messages on your mailboxes while their devices are off. You choose who, and how much."
        trail="Hold messages for my friends"
        onBack={() => void navigate({ to: "/settings", hash: "node", replace: true })}
      />
      <HoldForFriends hasMailbox={s.builtinMailbox || nodes.length > 0} />
    </section>
  );
}

/**
 * GIF search on one of your mailbox servers: whether it can search GIFs,
 * how to turn that on (in plain steps), and sharing it with the friends it
 * holds mail for.
 */
function MailboxGifs({ id, features }: { id: string; features: string[] }) {
  const qc = useQueryClient();
  const has = features.includes("gifs");
  const [shared, setShared] = useState(features.includes("gifsForFriends"));
  const [how, setHow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <h4 className={cn(labelClass, "mb-3")}>GIF search</h4>
      <div className={card}>
        <Row
          title="GIF search"
          detail={
            has
              ? "On. Your GIF searches go through this server, so the GIF service never sees you."
              : "Off. Give this server a GIF key and your GIF searches go through it, privately."
          }
        >
          {!has && (
            <Button size="sm" variant="ghost" onClick={() => setHow((h) => !h)}>
              {how ? "Hide" : "Show me how"}
            </Button>
          )}
        </Row>
        <AnimatePresence initial={false}>
          {!has && how && (
            <motion.div key="how" {...collapse} className="overflow-hidden">
              <ol className="list-decimal space-y-1.5 border-t border-line py-3 pl-9 text-[13px] text-muted">
                <li>
                  Get a free key from KLIPY at <ExternalLink url="https://partner.klipy.com" />, or from GIPHY at{" "}
                  <ExternalLink url="https://developers.giphy.com" />.
                </li>
                <li>
                  On the server, add the line{" "}
                  <code className="rounded bg-surface-2 px-1 font-mono text-[12px] text-fg">SELFCHAT_KLIPY_KEY=your-key</code> (or{" "}
                  <code className="rounded bg-surface-2 px-1 font-mono text-[12px] text-fg">SELFCHAT_GIPHY_KEY=your-key</code>) to{" "}
                  <code className="rounded bg-surface-2 px-1 font-mono text-[12px] text-fg">/etc/selfchat/selfchat.env</code> (on a NAS
                  or with Docker, add it to the container's settings), then restart the server.
                </li>
                <li>That's it: GIFs turn on by themselves within a few minutes.</li>
              </ol>
            </motion.div>
          )}
        </AnimatePresence>
        {has && (
          <Row
            title="Share GIF search with friends"
            detail="Friends this server holds messages for can search GIFs through it too. They use your GIF key, up to 120 GIFs a minute each."
          >
            <Switch
              label="Share GIF search with friends"
              checked={shared}
              onCheckedChange={async (v) => {
                setError(null);
                setShared(v);
                try {
                  await api.shareMailboxGifs(id, v);
                  void qc.invalidateQueries({ queryKey: ["gifStatus"] });
                } catch (e) {
                  setShared(!v);
                  setError(errorMessage(e));
                }
              }}
            />
          </Row>
        )}
      </div>
      {error && <p className="mt-2 px-1 text-[12.5px] text-danger">{error}</p>}
    </div>
  );
}

/** What leaving selfchat's mailbox server does. Its times are the server's (`OpenSignUp` in selfchat/mailbox-server). */
const LEAVE_SELFCHATS =
  "All your devices stop using it. This device collects the messages waiting there, then they're deleted. Files go within 30 days and backups within 90.";

/** Settings › Mailbox › one mailbox: its status, settings, what it holds and which of your devices use it. */
function MailboxDetailsSection({ id }: { id: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const node = (useMailboxes().data ?? []).find((n) => n.id === id);
  const details = useMailboxDetails(id, !!node?.online);
  const hideIps = useAppState().data?.settings.privacy.hideAddresses ?? true;
  const remove = useRemoveMailbox();
  const [forgotten, setForgotten] = useState<string[]>([]);
  const [forgetting, setForgetting] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const back = () => void navigate({ to: "/settings", hash: "node", replace: true });

  if (!node) {
    return (
      <Section id="node" title="Mailbox" description="That mailbox isn't one of yours any more.">
        <Button onClick={back}>Back to Mailbox</Button>
      </Section>
    );
  }
  const d = details.data;
  const h = d?.holds;
  const canName = node.features.includes("name");
  const ownServer = !node.builtin && !node.builtinOn;
  const status = node.builtin
    ? "The built-in mailbox, running inside selfchat on this computer."
    : node.builtinOn
      ? `The built-in mailbox on ${node.builtinOn}. It works while that computer is on.`
      : node.selfchat
        ? "Run by selfchat, on all the time. It can't read what it holds."
        : "A mailbox server, on all the time.";
  return (
    <section id={`node/${id}`}>
      <MailboxPageHeader
        icon={node.builtin ? <Monitor className="size-5" /> : <Server className="size-5" />}
        title={
          node.builtin ? (
            <h3 className={pageTitle}>This device</h3>
          ) : isBuiltIn(node) || node.selfchat ? (
            <h3 className={pageTitle}>{mailboxName(node)}</h3>
          ) : (
            <MailboxNameEditor id={id} name={node.name} canName={canName} />
          )
        }
        description={
          <>
            <span className="flex items-center gap-2">
              <StatusDot state={node.online ? "ok" : "warning"} />
              <span className="font-medium text-fg">{node.online ? "Online" : "Offline"}</span>
              {d?.connection && <span>· {d.connection.direct ? "Direct" : "Through a relay"}</span>}
            </span>
            <span className="mt-1 block">{status}</span>
          </>
        }
        trail={mailboxName(node)}
        onBack={back}
        action={
          node.online && (
            <Button size="icon-sm" variant="ghost" disabled={details.isFetching} onClick={() => void details.refetch()} aria-label="Check again" data-tooltip="Check again">
              <RefreshCw className={cn(details.isFetching && "animate-spin")} />
            </Button>
          )
        }
      />

      <div className="flex flex-col gap-6">
        {!node.online && (
          <div className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-[13px]">
            {node.builtinOn
              ? `It's offline because ${node.builtinOn} is off or can't be reached. It works again when that computer is on.`
              : node.selfchat
                ? "It can't be reached right now. Check this device is connected to the internet. Your devices keep trying."
                : "It's offline. Check that the server is on and connected to the internet. Your devices keep trying."}
          </div>
        )}
        {d?.error && node.online && (
          <div className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-[13px]">Couldn't reach it just now: {d.error}</div>
        )}

        <div>
          <h4 className={cn(labelClass, "mb-3")}>Status</h4>
          <div className={card}>
            <Row
              title={d?.connection ? (d.connection.direct ? "Direct" : "Through a relay") : "Not connected right now"}
              detail={
                d?.connection
                  ? d.connection.direct
                    ? `Straight from this device${d.connection.via ? `, at ${shownAddress(d.connection.via, hideIps)}` : ""}. The fastest way.`
                    : `Through ${shownAddress(d.connection.via, hideIps) ?? "a relay"}. The relay can't read anything, but it's slower than a direct connection.`
                  : "This device connects when it next collects mail."
              }
            >
              {d?.connection?.rttMs != null && <span className="text-[13px] text-muted tabular-nums">{d.connection.rttMs} ms</span>}
            </Row>
            <Row title="Last reached" detail={node.lastSeen ? new Date(node.lastSeen).toLocaleString() : "Never"} />
            {node.online && (
              <>
                <Row title="Running since" detail={d?.startedAt ? new Date(d.startedAt).toLocaleString() : d ? "Its version doesn't say" : "…"} />
                <Row
                  title="Version"
                  detail={
                    !d?.version.version ? (
                      "…"
                    ) : node.builtin || node.selfchat ? (
                      // Not yours to update.
                      `selfchat-server ${d.version.version}`
                    ) : (
                      <ServerVersion status={d.version} name="selfchat-server" update="Update it where it runs." guide="mailboxes/mailbox-server#update-the-server" />
                    )
                  }
                />
              </>
            )}
          </div>
        </div>

        {ownServer && <WhatItDoes node={node} holds={h} />}

        {ownServer && !node.selfchat && <MailboxGifs id={id} features={node.features} />}

        {h && (
          <div>
            <h4 className={cn(labelClass, "mb-3")}>What it holds</h4>
            <div className={card}>
              <Row title="Messages waiting" detail={`${h.mailWaiting} ${h.mailWaiting === 1 ? "message" : "messages"}`}>
                <span className="text-[13px] text-muted">{formatSize(h.mailBytes)}</span>
              </Row>
              <Row title="Files" detail={`${h.files} ${h.files === 1 ? "file" : "files"}`}>
                <span className="text-[13px] text-muted">{formatSize(h.fileBytes)}</span>
              </Row>
              <Row title="Backups" detail={`${h.backups} kept`}>
                <span className="text-[13px] text-muted">{formatSize(h.backupBytes)}</span>
              </Row>
              <Row title={node.selfchat ? "Your room" : "Disk"} detail={h.diskFree != null ? `${formatSize(h.diskFree)} free` : "Free space unknown"}>
                <span className="text-[13px] text-muted">{formatSize(h.diskUsed)} used</span>
              </Row>
            </div>
          </div>
        )}

        {h && h.devices.length > 0 && (
          <div>
            <h4 className={cn(labelClass, "mb-3")}>Your devices on it</h4>
            <div className={card}>
              {h.devices.map((dev) => (
                <Row
                  key={dev.id}
                  title={
                    <span className="flex items-center gap-2">
                      <DeviceIcon name={dev.name} /> {dev.name}
                      {dev.thisDevice && <span className="text-[12px] font-normal text-faint">This device</span>}
                    </span>
                  }
                  detail={`Last collected ${new Date(dev.lastSeen).toLocaleString()}${dev.waiting ? `. ${dev.waiting} waiting for it` : ""}.`}
                >
                  {!dev.thisDevice &&
                    (forgotten.includes(dev.id) ? (
                      <span className="text-[12px] text-faint">Forgotten</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setForgetting({ id: dev.id, name: dev.name })}
                      >
                        Forget
                      </Button>
                    ))}
                </Row>
              ))}
            </div>
          </div>
        )}

        {node.builtinOn && (
          <div className={card}>
            <Row
              title="Turn it off"
              detail={`It's ${node.builtinOn}'s built-in mailbox, so turn it off there with the switch on its This device row in Settings › Mailbox. Then it goes from all your devices.`}
            />
          </div>
        )}

        {ownServer && (
          <div className={card}>
            <Row
              title={node.selfchat ? "Stop using it" : "Remove this mailbox"}
              detail={node.selfchat ? LEAVE_SELFCHATS : "All your devices stop using it. What it holds stays on the server."}
            >
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                disabled={remove.isPending}
                onClick={() => setRemoving(true)}
              >
                {node.selfchat ? "Stop using it" : "Remove"}
              </Button>
            </Row>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!forgetting}
        onClose={() => setForgetting(null)}
        title={`Forget ${forgetting?.name ?? "this device"}?`}
        description="This mailbox stops holding messages and backups for it."
        action="Forget"
        danger
        onConfirm={async () => {
          if (!forgetting) return;
          await api.forgetMailboxDevice(id, forgetting.id);
          setForgotten((f) => [...f, forgetting.id]);
          void qc.invalidateQueries({ queryKey: ["mailbox-details", id] });
        }}
      />
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={node.selfchat ? "Stop using selfchat's mailbox server?" : `Remove ${mailboxName(node)}?`}
        description={node.selfchat ? LEAVE_SELFCHATS : "All your devices stop collecting messages from it. What it holds stays on the server."}
        action={node.selfchat ? "Stop using it" : "Remove"}
        danger
        onConfirm={async () => {
          await remove.mutateAsync(id);
          back();
        }}
      />
    </section>
  );
}

/**
 * What one of your mailbox servers does for you: each job, whether it's on,
 * and in one line how to get it when it isn't. Copying your other servers
 * has its switch here.
 */
function WhatItDoes({ node, holds }: { node: Mailbox; holds: MailboxHolds | null | undefined }) {
  const qc = useQueryClient();
  const nodes = useMailboxes().data ?? [];
  const has = (f: string) => node.features.includes(f);
  const otherServers = nodes.filter((n) => n.id !== node.id && !isBuiltIn(n) && !n.selfchat);
  const copies = useQuery({ queryKey: ["mailbox-copies", node.id], queryFn: () => api.mailboxCopies(node.id), enabled: has("sync") });
  const [error, setError] = useState<string | null>(null);
  const relay = node.features.some((f) => f.startsWith("relay="));
  const on = <span className="text-[13px] text-muted">On</span>;
  return (
    <div>
      <h4 className={cn(labelClass, "mb-3")}>What it does</h4>
      <div className={card}>
        <Row
          title="Holds your messages"
          detail={
            has("limits-from-config")
              ? "Messages wait here while your devices are off. How much it holds and for how long are set in the server's config file."
              : "Messages wait here while your devices are off."
          }
        >
          {on}
        </Row>
        <Row
          title="Wakes your phones"
          detail={
            has("wake")
              ? "Your phones hear about new messages straight away, even with selfchat closed."
              : "Update selfchat-server to wake your phones when a message arrives."
          }
        >
          {has("wake") && on}
        </Row>
        <Row
          title="Keeps your files"
          detail={
            has("blobs")
              ? "Pictures and files you send wait here, so friends and your new devices get them while you're offline."
              : "Update selfchat-server to keep your files."
          }
        >
          {has("blobs") && <span className="text-[13px] text-muted">{holds ? formatSize(holds.fileBytes) : "On"}</span>}
        </Row>
        <Row
          title="Keeps your backups"
          detail={
            has("backups")
              ? "A copy of your chats and friends, locked with your recovery words. Choose how often in Backups."
              : "Update selfchat-server to keep backups."
          }
        >
          {has("backups") && <span className="text-[13px] text-muted">{holds ? `${holds.backups} kept` : "On"}</span>}
        </Row>
        {!node.selfchat && (
          <>
            <Row
              title="Copies your other mailbox servers"
              detail={
                !has("sync")
                  ? "Update selfchat-server so it can copy your other servers."
                  : otherServers.length === 0
                    ? "Add another mailbox server and they copy each other, so losing one loses nothing."
                    : "Your messages, files and backups are on each of your servers, so losing one loses nothing."
              }
            >
              {has("sync") && otherServers.length > 0 && (
                <Switch
                  label="Copies your other mailbox servers"
                  checked={copies.data ?? true}
                  disabled={copies.isLoading}
                  onCheckedChange={async (v) => {
                    setError(null);
                    try {
                      await api.setMailboxCopies(node.id, v);
                      void qc.invalidateQueries({ queryKey: ["mailbox-copies", node.id] });
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  }}
                />
              )}
            </Row>
            <Row
              title="Your relay"
              detail={
                relay
                  ? "When your devices can't connect directly, their traffic goes through this server. It can't read anything."
                  : "Give the server a web address and it can pass traffic between your devices when they can't connect directly."
              }
            >
              {relay ? on : <span className="text-[13px] text-faint">Not set up</span>}
            </Row>
          </>
        )}
      </div>
      {error && <p className="mt-2 px-1 text-[12.5px] text-danger">{error}</p>}
    </div>
  );
}

/** A mailbox's name, with a pencil to change it. Every device of yours sees it. */
function MailboxNameEditor({
  id,
  name,
  canName,
  compact,
  placeholder = "Unnamed mailbox",
}: {
  id: string;
  name: string | null;
  canName: boolean;
  compact?: boolean;
  placeholder?: string;
}) {
  const rename = useRenameMailbox(id);
  return (
    <InlineEdit
      value={name ?? ""}
      label="mailbox name"
      placeholder={placeholder}
      allowEmpty
      disabled={!canName}
      disabledHint="Update selfchat-server to name it"
      className={compact ? undefined : "text-[22px] leading-tight"}
      compact={compact}
      error={rename.error ? errorMessage(rename.error) : undefined}
      onSave={(next) => rename.mutateAsync(next)}
    />
  );
}

function Explainer({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="rounded-xl border border-line p-4">
      <div className="flex items-center gap-2 font-medium">
        <span className="text-muted">{icon}</span> {title}
      </div>
      <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{body}</p>
    </div>
  );
}

const dot: Record<CheckState, DotState> = { ok: "ok", warning: "warning", problem: "problem", notYet: "idle" };

const CHECK_GROUPS = [
  { id: "device", label: "This device" },
  { id: "friends", label: "Reaching friends" },
  { id: "mailboxes", label: "Mailboxes" },
] as const;

function ConnectionSection() {
  const check = useConnectionCheck();
  const navigate = useNavigate();
  const items = check.data ?? [];
  const worst = items.some((i) => i.state === "problem") ? "problem" : items.some((i) => i.state === "warning") ? "warning" : "ok";
  const summary =
    worst === "problem"
      ? "Something needs a look. Each line says what's wrong and what to do."
      : worst === "warning"
        ? "Working, with a few things worth knowing."
        : "Everything's working.";
  return (
    <Section id="connection" title="Connection check" description="What's working right now, and why when it isn't.">
      {check.data && (
        <div className="flex items-center gap-2.5 rounded-xl border border-line bg-surface px-4 py-3 text-[13.5px]">
          <StatusDot state={dot[worst]} />
          <span className="flex-1">{summary}</span>
          <Button size="sm" variant="ghost" onClick={() => check.refetch()} disabled={check.isFetching}>
            <RefreshCw className={cn(check.isFetching && "animate-spin")} /> Check again
          </Button>
        </div>
      )}
      {CHECK_GROUPS.map((g) => {
        const rows = items.filter((i) => (i.group || "device") === g.id);
        if (rows.length === 0) return null;
        return (
          <div key={g.id}>
            <h4 className={cn(labelClass, "mb-3")}>{g.label}</h4>
            <div className={card}>
              {rows.map((item) => (
                <Row
                  key={item.id}
                  title={
                    <span className="flex items-center gap-2.5">
                      <StatusDot state={dot[item.state]} /> {item.label}
                    </span>
                  }
                  detail={<span className="block pl-[18px]">{item.detail}</span>}
                >
                  {item.fix && (
                    <Button size="sm" onClick={() => void navigate({ to: "/settings", hash: item.fixPage ?? "node", replace: true })}>
                      {item.fix}
                    </Button>
                  )}
                </Row>
              ))}
            </div>
          </div>
        );
      })}
    </Section>
  );
}

function AppLockSection() {
  const lock = useQuery({ queryKey: ["app-lock"], queryFn: () => api.appLock() });
  const system = useQuery({ queryKey: ["system-unlock"], queryFn: () => api.systemUnlock() });
  const qc = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const l = lock.data;
  if (!l) return null;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["app-lock"] });
  return (
    <Section id="lock" title="App lock" description="Ask for a PIN when selfchat opens, so people who use this computer can't read your chats.">
      <div className={card}>
        <Row title="App lock" detail={l.on ? "On. selfchat asks for your PIN on this device." : "Off. Anyone using this computer can open selfchat."}>
          <Switch
            label="App lock"
            checked={l.on}
            onCheckedChange={(on) => {
              if (on) setChoosing(true);
              else setTurningOff(true);
            }}
          />
        </Row>
        <AnimatePresence initial={false}>
          {l.on && (
            <motion.div key="more" {...collapse} className="overflow-hidden">
              <Row title="Lock again" detail="After you've been away from selfchat for this long. It always locks when it opens.">
                <Select
                  label="Lock again"
                  value={l.afterMin}
                  onChange={(v) => void api.setAppLockOptions(v, l.hello, l.onNetworkChange).then(refresh)}
                  options={[
                    { value: 0, label: "Never" },
                    { value: 1, label: "After 1 minute" },
                    { value: 5, label: "After 5 minutes" },
                    { value: 15, label: "After 15 minutes" },
                    { value: 60, label: "After an hour" },
                  ]}
                />
              </Row>
              <Row title="Lock when your network changes" detail="Another Wi-Fi, a VPN or another place locks selfchat until you unlock it.">
                <Switch
                  label="Lock when your network changes"
                  checked={l.onNetworkChange}
                  onCheckedChange={(v) => void api.setAppLockOptions(l.afterMin, l.hello, v).then(refresh)}
                />
              </Row>
              {system.data && (
                <Row title={`Use ${system.data}`} detail={systemUnlockDetail(system.data)}>
                  <Switch label={`Use ${system.data}`} checked={l.hello} onCheckedChange={(v) => void api.setAppLockOptions(l.afterMin, v, l.onNetworkChange).then(refresh)} />
                </Row>
              )}
              <Row title="PIN">
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => setChoosing(true)}>
                    Change PIN
                  </Button>
                  <Button size="sm" variant="ghost" onClick={lockNow}>
                    Lock now
                  </Button>
                </div>
              </Row>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <ChoosePin
        open={choosing}
        changing={l.on}
        onClose={() => setChoosing(false)}
        onDone={() => {
          setChoosing(false);
          refresh();
        }}
      />
      <TurnOffLock
        open={turningOff}
        onClose={() => setTurningOff(false)}
        onDone={() => {
          setTurningOff(false);
          refresh();
        }}
      />
    </Section>
  );
}

const pinDigits = (v: string) => v.replace(/\D/g, "").slice(0, 12);

/** Choosing a PIN: typed twice, so a slip doesn't lock you out. Changing
 * one asks for the current PIN first. */
function ChoosePin({ open, changing, onClose, onDone }: { open: boolean; changing: boolean; onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setCurrent("");
      setPin("");
      setAgain("");
      setError(null);
    }
  }, [open]);
  const digits = pinDigits;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={changing ? "Change your PIN" : "Choose a PIN"}
      description="4 to 12 digits. You'll type it when selfchat opens on this device."
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pin !== again) return setError("Those PINs don't match.");
          try {
            await api.setAppLockPin(pin, changing ? current : undefined);
            onDone();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        {changing && (
          <Field label="Current PIN">
            <Input type="password" inputMode="numeric" autoComplete="current-password" value={current} onChange={(e) => setCurrent(digits(e.target.value))} />
          </Field>
        )}
        <Field label={changing ? "New PIN" : "PIN"}>
          <Input type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(digits(e.target.value))} />
        </Field>
        <Field label="Type it again">
          <Input type="password" inputMode="numeric" autoComplete="new-password" value={again} onChange={(e) => setAgain(digits(e.target.value))} />
        </Field>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <Button variant="primary" type="submit" disabled={pin.length < 4 || again.length < 4 || (changing && current.length < 4)}>
          {changing ? "Change PIN" : "Turn on app lock"}
        </Button>
      </form>
    </Dialog>
  );
}

/** Turning the app lock off: only with the current PIN. */
function TurnOffLock({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setCurrent("");
      setError(null);
    }
  }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title="Turn off the app lock" description="Type your PIN. Anyone using this computer can then open selfchat.">
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.setAppLockPin(null, current);
            onDone();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <Field label="Current PIN">
          <Input autoFocus type="password" inputMode="numeric" autoComplete="current-password" value={current} onChange={(e) => setCurrent(pinDigits(e.target.value))} />
        </Field>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" type="submit" disabled={current.length < 4}>
            Turn off
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PrivacySection({ sub }: { sub?: string }) {
  const [s, set] = useSetting();
  const navigate = useNavigate();
  const communities = useCommunities((st) => st.communities);
  if (!s) return null;
  const p = s.privacy;
  const privacy = (patch: Partial<Settings["privacy"]>) => set({ privacy: { ...p, ...patch } });
  const requests = p.requests ?? { link: true, friendsOfFriends: true, groups: true };
  const messages = p.messages ?? (p.messagesFromAnyone ? "anyone" : "request");
  const profile = p.profileTo ?? (p.profileToGroups ? "groups" : "friends");
  const crumb = { label: "Privacy", to: "privacy" };
  const page = PRIVACY_PAGES.find((x) => x.id === sub);
  const notFrom = p.requestsNotFrom ?? [];
  const perCommunity = p.communityMessages ?? {};
  // Only communities you're still in count.
  const ownSetting = communities.filter((c) => perCommunity[c.id]).length;
  const messageChoices = [
    { value: "anyone", label: "On" },
    { value: "request", label: "As a request" },
    { value: "off", label: "Off" },
  ] as const;
  const media = [
    { value: "show", label: "Show" },
    { value: "blur", label: "Blur until clicked" },
    { value: "dontDownload", label: "Don't download" },
  ] as const;

  if (page?.id === "requests") {
    const off = !requests.link && !requests.friendsOfFriends && !requests.groups;
    const setReq = (patch: Partial<typeof requests>) => privacy({ requests: { ...requests, ...patch } });
    return (
      <Section id="privacy" crumb={crumb} title={page.label} description="Choose who can send you a friend request. Any one that's on lets them.">
        <div className={card}>
          <Row title="Anyone with your link or code">
            <Switch label="Anyone with your link or code" checked={requests.link} onCheckedChange={(v) => setReq({ link: v })} />
          </Row>
          <Row title="Friends of friends" detail="Someone who shares a friend with you. Their request says who you both know.">
            <Switch label="Friends of friends" checked={requests.friendsOfFriends} onCheckedChange={(v) => setReq({ friendsOfFriends: v })} />
          </Row>
          <Row title="People in your groups and communities">
            <Switch label="People in your groups and communities" checked={requests.groups} onCheckedChange={(v) => setReq({ groups: v })} />
          </Row>
        </div>
        <AnimatePresence initial={false}>
          {requests.groups && communities.length > 0 && (
            <motion.div key="communities" {...collapse} className="overflow-hidden">
              <div className={card}>
                <p className="pt-3.5 text-[13px] text-muted">People from these communities can send you a request. Turn one off to leave it out.</p>
                {communities.map((c) => {
                  const on = !notFrom.includes(c.id);
                  return (
                    <Row key={c.id} title={c.name}>
                      <Switch
                        label={`Requests from ${c.name}`}
                        checked={on}
                        onCheckedChange={(v) =>
                          privacy({ requestsNotFrom: v ? notFrom.filter((id) => id !== c.id) : [...notFrom, c.id] })
                        }
                      />
                    </Row>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {off && (
            <motion.p {...collapse} className="overflow-hidden text-[13px] text-muted">
              With all three off, your link and code stop working for new people. You can still add others yourself.
            </motion.p>
          )}
        </AnimatePresence>
        <div className={card}>
          <Row title="Request previews" detail="Show the note a request comes with. Off, you see only the name until you open it.">
            <Switch label="Request previews" checked={p.requestPreviews} onCheckedChange={(v) => privacy({ requestPreviews: v })} />
          </Row>
          <Row title="Group invites from anyone" detail="People who aren't your friends can invite you to groups. You still choose to join.">
            <Switch label="Group invites from anyone" checked={p.invitesFromAnyone} onCheckedChange={(v) => privacy({ invitesFromAnyone: v })} />
          </Row>
          <Row
            title="Slow down bots"
            detail="Friend requests must come from an up-to-date selfchat, which costs a bot real work. Turn on once your friends have updated."
          >
            <Switch label="Slow down bots" checked={p.requireFirstContactWork} onCheckedChange={(v) => privacy({ requireFirstContactWork: v })} />
          </Row>
        </div>
      </Section>
    );
  }

  if (page?.id === "messages") {
    return (
      <Section id="privacy" crumb={crumb} title={page.label} description="Choose what happens when someone who isn't your friend writes to you.">
        <div className={card}>
          <Row
            title="Messages from people who aren't your friends"
            detail={
              messages === "anyone"
                ? "People from a shared group or community can write to you straight away."
                : messages === "request"
                  ? "Their messages wait quietly in Requests until you accept."
                  : "Their messages don't reach you. A request shows only their name."
            }
          >
            <Select
              label="Messages from people who aren't your friends"
              value={messages}
              onChange={(v) => privacy({ messages: v })}
              options={messageChoices}
            />
          </Row>
        </div>
        {communities.length > 0 && (
          <div className={card}>
            <p className="pt-3.5 text-[13px] text-muted">
              {ownSetting === 0
                ? "Each community can have its own setting for people you know only from it."
                : `${ownSetting} ${ownSetting === 1 ? "community has" : "communities have"} their own setting.`}
            </p>
            {communities.map((c) => (
              <Row key={c.id} title={c.name}>
                <Select
                  label={`Messages from people in ${c.name}`}
                  value={perCommunity[c.id] ?? "default"}
                  onChange={(v) => {
                    const next = { ...perCommunity };
                    if (v === "default") delete next[c.id];
                    else next[c.id] = v as (typeof messageChoices)[number]["value"];
                    privacy({ communityMessages: next });
                  }}
                  options={[{ value: "default", label: `Default (${messageChoices.find((m) => m.value === messages)?.label})` }, ...messageChoices]}
                />
              </Row>
            ))}
          </div>
        )}
      </Section>
    );
  }

  if (page?.id === "profile") {
    return (
      <Section id="privacy" crumb={crumb} title={page.label} description="Who sees your picture, About me and status. Everyone else sees your name and colour.">
        <div className={card}>
          <Row title="Your profile" detail="Small groups and communities have up to 200 people.">
            <Select
              label="Who sees your profile"
              value={profile}
              onChange={(v) => privacy({ profileTo: v })}
              options={[
                { value: "groups", label: "Friends, your groups and communities" },
                { value: "smallGroups", label: "Friends, small groups and communities" },
                { value: "friends", label: "Friends only" },
              ]}
            />
          </Row>
        </div>
      </Section>
    );
  }

  if (page?.id === "pictures") {
    return (
      <Section id="privacy" crumb={crumb} title={page.label} description="Choose how pictures and files show, by who sent them.">
        <div className={card}>
          <Row title="From friends">
            <Select label="Pictures and files from friends" value={p.mediaFromFriends} onChange={(v) => privacy({ mediaFromFriends: v })} options={media} />
          </Row>
          <Row title="From people who aren't your friends" detail="In groups and requests.">
            <Select
              label="Pictures and files from people who aren't your friends"
              value={p.mediaFromOthers}
              onChange={(v) => privacy({ mediaFromOthers: v })}
              options={media}
            />
          </Row>
          <Row title="From communities" detail="People who aren't your friends, in a community's channels.">
            <Select
              label="Pictures and files from communities"
              value={p.mediaFromCommunities ?? "blur"}
              onChange={(v) => privacy({ mediaFromCommunities: v })}
              options={media}
            />
          </Row>
          <Row title="Profile pictures from anyone" detail="Show the pictures of people who aren't your friends. Off, you see their initials.">
            <Switch label="Profile pictures from anyone" checked={p.picturesFromAnyone} onCheckedChange={(v) => privacy({ picturesFromAnyone: v })} />
          </Row>
        </div>
        <p className="text-[13px] text-muted">
          Nothing gets scanned: your chats are end-to-end encrypted, so this is about who sent something, not what it shows.
        </p>
      </Section>
    );
  }

  if (page?.id === "online") {
    return (
      <Section id="privacy" crumb={crumb} title={page.label} description="Choose who sees when you're online and when you're typing.">
        <div className={card}>
          <Row
            title="Show when I'm online"
            detail={p.onlineTo === "nobody" ? "You show as offline to everyone, and Away doesn't apply." : undefined}
          >
            <Select
              label="Show when I'm online"
              value={p.onlineTo}
              onChange={(v) => privacy({ onlineTo: v })}
              options={[
                { value: "everyone", label: "Everyone" },
                { value: "friends", label: "Friends only" },
                { value: "nobody", label: "Nobody" },
              ]}
            />
          </Row>
          <Row title="Show when I'm typing" detail="Off, you don't see when others are typing either.">
            <Switch label="Show when I'm typing" checked={p.showTyping} onCheckedChange={(v) => privacy({ showTyping: v })} />
          </Row>
        </div>
      </Section>
    );
  }

  // The overview: each page and what it's set to.
  const summary: Record<string, string> = {
    requests: [requests.link && "anyone with your link", requests.friendsOfFriends && "friends of friends", requests.groups && "your groups and communities"]
      .filter(Boolean)
      .join(", ") || "Nobody",
    messages:
      (messages === "anyone" ? "People from your groups and communities can write" : messages === "request" ? "As a request" : "Off") +
      (ownSetting ? ` · ${ownSetting} ${ownSetting === 1 ? "community has" : "communities have"} their own` : ""),
    profile: profile === "groups" ? "Friends, your groups and communities" : profile === "smallGroups" ? "Friends, small groups and communities" : "Friends only",
    pictures: `From others: ${media.find((m) => m.value === p.mediaFromOthers)?.label.toLowerCase()}`,
    online: `Online: ${p.onlineTo === "everyone" ? "everyone" : p.onlineTo === "friends" ? "friends only" : "nobody"} · Typing: ${p.showTyping ? "shown" : "hidden"}`,
  };
  return (
    <Section id="privacy" title="Privacy" description="Choose who can reach you and what they see. Applies on all your devices.">
      <div className={card}>
        {PRIVACY_PAGES.map((x) => (
          <button
            key={x.id}
            type="button"
            onClick={() => void navigate({ to: "/settings", hash: `privacy/${x.id}`, replace: true })}
            className="flex w-full items-center gap-4 border-b border-line py-3.5 text-left last:border-b-0 hover:text-fg"
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{x.label}</span>
              <span className="mt-0.5 block text-[13px] text-faint first-letter:uppercase">{summary[x.id]}</span>
            </span>
            <ChevronRight className="size-4 text-faint" />
          </button>
        ))}
      </div>
      <div className={card}>
        <Row
          title="Hide IP addresses"
          detail={`Call details and your mailbox pages show ${HIDDEN} instead, so a screenshot or screen share doesn't give them away.`}
        >
          <Switch label="Hide IP addresses" checked={p.hideAddresses} onCheckedChange={(v) => privacy({ hideAddresses: v })} />
        </Row>
      </div>
      <TrustedSitesRow />
    </Section>
  );
}

/** The websites whose links open without asking, on this device. */
function TrustedSitesRow() {
  const [sites, setSites] = useState(trustedSites);
  return (
    <div className={card}>
      <Row
        title="Trusted websites"
        detail={
          sites.length
            ? `Links to ${sites.length === 1 ? sites[0] : `${sites.slice(0, 2).join(", ")}${sites.length > 2 ? ` and ${sites.length - 2} more` : ""}`} open without asking. On this device.`
            : "Links to websites ask before they open. On this device."
        }
      >
        {sites.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              forgetTrustedSites();
              setSites([]);
            }}
          >
            Forget trusted websites
          </Button>
        )}
      </Row>
    </div>
  );
}

function BlockedSection() {
  const blocked = useBlocked().data ?? [];
  const ignored = useIgnored().data ?? [];
  const actions = usePeopleActions();
  return (
    <Section id="blocked" title="Blocked and ignored" description="Blocked people can't reach you; ignored people's messages fold away. Nobody is told.">
      <h4 className={groupLabel}>Blocked</h4>
      {blocked.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line px-6 py-10 text-center">
          <Ban className="size-6 text-faint" />
          <p className="font-medium">You haven't blocked anyone</p>
          <p className="max-w-[40ch] text-[13px] text-faint">To block someone, right-click their name or open their chat.</p>
        </div>
      ) : (
        <div className={card}>
          {blocked.map((c) => (
            <div key={c.identityId} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
              <Avatar name={c.name} color={c.color} src={c.avatar} size="sm" />
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              <Button size="sm" variant="ghost" onClick={() => void actions.unblock(c)}>
                Unblock
              </Button>
            </div>
          ))}
        </div>
      )}
      <div>
        <h4 className={cn(labelClass, "mb-3")}>Ignored</h4>
        {ignored.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line px-6 py-6 text-center text-[13px] text-faint">
            Nobody. To ignore someone, open their profile card or right-click their name.
          </p>
        ) : (
          <div className={card}>
            {ignored.map((c) => (
              <div key={c.identityId} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                <Avatar name={c.name} color={c.color} src={c.avatar} size="sm" />
                <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
                <Button size="sm" variant="ghost" onClick={() => void actions.ignore(c, false)}>
                  Stop ignoring
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Section>
  );
}

function BackupsSection() {
  const [note, setNote] = useState<string | null>(null);
  return (
    <Section
      id="backups"
      title="Backups"
      description="A copy of your chats and friends, locked with your recovery words."
    >
      <BackupStorageList />
      <div>
        <h4 className={cn(labelClass, "mb-3")}>Backup file</h4>
        <div className={card}>
          <Row title="A copy you keep yourself" detail={note ?? "Save it wherever you like. Only your recovery words open it."}>
            <Button
              size="sm"
              onClick={async () => {
                setNote(null);
                try {
                  if (await api.exportBackupAs()) setNote("Backup saved.");
                } catch (e) {
                  setNote(errorMessage(e));
                }
              }}
            >
              <Download /> Save a backup file
            </Button>
          </Row>
        </div>
      </div>
    </Section>
  );
}

/** "Windows", "your Mac" or "your computer", for start-up wording. */
function systemName() {
  const ua = navigator.userAgent;
  return ua.includes("Windows") ? "Windows" : ua.includes("Mac") ? "your Mac" : "your computer";
}

/**
 * Running in the background, on a phone: how messages reach it while the
 * app is closed. A connection of its own by default, with no one else's
 * servers; Google's push service only if you turn it on.
 */
function PhoneBackground() {
  const [s, set] = useSetting();
  if (!s) return null;
  const android = /Android/.test(navigator.userAgent);
  return (
    <Section
      id="background"
      title="Running in the background"
      description="Get messages and calls while selfchat is closed."
    >
      <div className={card}>
        <Row
          title="Stay connected in the background"
          detail={
            s.backgroundConnection
              ? "selfchat keeps a connection open, so messages arrive straight away. With a mailbox server, it's one quiet connection to it, which uses less battery."
              : "Messages arrive when you open selfchat, or when a push service wakes it."
          }
        >
          <Switch
            label="Stay connected in the background"
            checked={s.backgroundConnection}
            onCheckedChange={(v) => set({ backgroundConnection: v })}
          />
        </Row>
        {android && (
          <Row
            title="Wake through Google's push service"
            detail="Uses less battery than staying connected. Google then sees that this phone gets a message, never who from or what. Off unless you turn it on."
          >
            <Switch label="Wake through Google's push service" checked={s.pushViaGoogle} onCheckedChange={(v) => set({ pushViaGoogle: v })} />
          </Row>
        )}
      </div>
      <p className="mt-3 text-[13px] text-muted">
        Have a UnifiedPush app, like ntfy? selfchat uses it by itself: your mailbox servers wake the phone through it, with no
        connection kept open.
      </p>
    </Section>
  );
}

function BackgroundSection() {
  const [s, set] = useSetting();
  const qc = useQueryClient();
  const login = useQuery({ queryKey: ["start-at-login"], queryFn: () => api.startAtLogin() });
  const [error, setError] = useState<string | null>(null);
  const nodes = useMailboxes().data ?? [];
  const mailboxOn = s?.builtinMailbox || nodes.length > 0;
  if (!s) return null;
  if (isMobileDevice) return <PhoneBackground />;
  const system = systemName();
  const startsWithSystem = login.data ?? false;
  return (
    <Section
      id="background"
      title="Running in the background"
      description="Keep getting messages with the window closed. To quit, use Quit in the tray icon's menu."
    >
      <div className={card}>
        <Row
          title="Keep running when you close the window"
          detail={
            s.closeToTray
              ? "Closing the window hides selfchat in the tray. It keeps running there."
              : mailboxOn
                ? "Closing the window quits selfchat, and your mailbox stops until you open it again."
                : "Closing the window quits selfchat."
          }
        >
          <Switch label="Keep running when you close the window" checked={s.closeToTray} onCheckedChange={(v) => set({ closeToTray: v })} />
        </Row>
        <Row title={`Start with ${system}`} detail={error ?? `Open selfchat when you sign in to ${system === "Windows" ? "your PC" : system}.`}>
          <Switch
            label={`Start with ${system}`}
            checked={startsWithSystem}
            disabled={login.isLoading}
            onCheckedChange={async (v) => {
              setError(null);
              try {
                qc.setQueryData(["start-at-login"], await api.setStartAtLogin(v));
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          />
        </Row>
        <Row
          title="Start minimised"
          detail={
            startsWithSystem
              ? s.startMinimized
                ? "When selfchat starts by itself, it opens in the tray without a window."
                : "When selfchat starts by itself, its window opens."
              : `Turn on Start with ${system} to use this.`
          }
        >
          <Switch
            label="Start minimised"
            // Only means something when selfchat starts with the computer.
            checked={startsWithSystem && s.startMinimized}
            disabled={!startsWithSystem}
            onCheckedChange={(v) => set({ startMinimized: v })}
          />
        </Row>
        <Row
          title="Show as Away"
          detail={
            s.awayAfterMin === 0
              ? "You stay Online while selfchat runs, unless you pick another status."
              : `Friends see you as Away after ${s.awayAfterMin} minutes without using the computer, and while it's locked. You're Online again as soon as you're back.`
          }
        >
          <Select
            label="Show as Away"
            value={s.awayAfterMin}
            onChange={(v) => set({ awayAfterMin: v })}
            options={[
              { value: 5, label: "After 5 minutes" },
              { value: 10, label: "After 10 minutes" },
              { value: 15, label: "After 15 minutes" },
              { value: 30, label: "After 30 minutes" },
              { value: 0, label: "Never" },
            ]}
          />
        </Row>
      </div>
    </Section>
  );
}

/** One sound (or a pair, like join and leave) with its switch and a preview. */
function SoundRow({ title, detail, names, s, set }: { title: string; detail?: string; names: SoundName[]; s: Settings; set: (p: Partial<Settings>) => void }) {
  const on = !names.some((n) => s.soundsOff.includes(n));
  const volume = (n: SoundName) => (n === "ringback" ? s.ringVolume : s.soundVolume);
  return (
    <Row title={title} detail={detail}>
      {/* Together, so a narrow window moves both under the words. */}
      <div className="flex items-center gap-4">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => names.forEach((n, i) => setTimeout(() => playRaw(n, volume(n)), i * 450))}
          aria-label={`Preview ${title.toLowerCase()}`}
        >
          <Volume2 /> Play
        </Button>
        <Switch
          label={title}
          checked={on}
          onCheckedChange={(v) => {
            const rest = s.soundsOff.filter((n) => !names.includes(n as SoundName));
            set({ soundsOff: v ? rest : [...rest, ...names] });
          }}
        />
      </div>
    </Row>
  );
}

/** Your own sound for new messages, picked from a file, on this device. */
function OwnSoundRow({ volume }: { volume: number }) {
  const { sound, set } = useCustomSound();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Row
      title="Your own sound"
      detail={
        error ? (
          <span className="text-danger">{error}</span>
        ) : sound ? (
          `New messages play ${sound.name} on this device.`
        ) : (
          `Use a sound file of yours for new messages, up to ${MAX_SECONDS} seconds, on this device.`
        )
      }
    >
      <input
        ref={input}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setError(null);
          try {
            const picked = await readSoundFile(file, decodeSound);
            set(picked);
            playRaw("message", volume);
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      />
      {sound && (
        <Button size="sm" variant="ghost" onClick={() => set(null)}>
          Use the chime
        </Button>
      )}
      <Button size="sm" onClick={() => input.current?.click()}>
        <Upload /> {sound ? "Change" : "Choose a sound"}
      </Button>
    </Row>
  );
}

function SoundsSection() {
  const [s, set] = useSetting();
  const navigate = useNavigate();
  if (!s) return null;
  return (
    <Section id="sounds" title="Sounds" description="Choose which sounds play. Do not disturb turns them all off.">
      <h4 className={groupLabel}>Messages</h4>
      <div className={card}>
        <Row title="New message" detail="A soft chime, or your own sound below.">
          <div className="flex items-center gap-4">
            <Button size="sm" variant="ghost" onClick={() => playRaw("message", s.soundVolume)} aria-label="Preview new message">
              <Volume2 /> Play
            </Button>
            <Switch label="New message" checked={s.soundMessages} onCheckedChange={(v) => set({ soundMessages: v })} />
          </div>
        </Row>
        <OwnSoundRow volume={s.soundVolume} />
        <SoundRow s={s} set={set} names={["mention"]} title="Mentions" detail="When someone @-mentions you, also in muted chats." />
        <SoundRow s={s} set={set} names={["reading"]} title="Chat you're reading" detail="One quiet note for a message in the chat you have open." />
        <SoundRow s={s} set={set} names={["notSent"]} title="Not sent" detail="When one of your messages couldn't be sent." />
        <Row title="Message sent" detail="A quiet sound when you send a message.">
          <div className="flex items-center gap-4">
            <Button size="sm" variant="ghost" onClick={() => playRaw("sent", s.soundVolume)} aria-label="Preview message sent">
              <Volume2 /> Play
            </Button>
            <Switch label="Message sent" checked={s.soundSent} onCheckedChange={(v) => set({ soundSent: v })} />
          </div>
        </Row>
        <Row title="Volume">
          <VolumeSlider label="Volume" value={s.soundVolume} onChange={(v) => set({ soundVolume: v })} preview={(v) => playRaw("message", v)} />
        </Row>
      </div>

      <h4 className={groupLabel}>Calls</h4>
      <div className={card}>
        <Row title="Ringtone" detail="What plays when someone calls you.">
          <Button size="sm" variant="ghost" onClick={() => playRaw("ring", s.ringVolume)} aria-label="Preview ringtone">
            <Volume2 /> Play
          </Button>
        </Row>
        <Row title="Ringing volume" detail="Apart from the volume for everything else.">
          <VolumeSlider label="Ringing volume" value={s.ringVolume} onChange={(v) => set({ ringVolume: v })} preview={(v) => playRaw("ring", v)} />
        </Row>
        <Row title="Ring on Do not disturb" detail="Calls still ring when you're on Do not disturb.">
          <Switch label="Ring on Do not disturb" checked={s.ringOnDnd} onCheckedChange={(v) => set({ ringOnDnd: v })} />
        </Row>
        <SoundRow s={s} set={set} names={["ringback"]} title="Calling them" detail="A quiet tone while your call rings." />
        <SoundRow s={s} set={set} names={["callConnected", "callEnded"]} title="Call starts and ends" />
        <SoundRow s={s} set={set} names={["noAnswer", "declined"]} title="No answer or declined" />
        <SoundRow s={s} set={set} names={["dropped", "reconnected"]} title="Connection lost and back" />
        <SoundRow s={s} set={set} names={["missedCall"]} title="Missed call" />
        <SoundRow s={s} set={set} names={["youJoin", "youLeave"]} title="You join or leave" detail="In group calls and voice channels." />
        <SoundRow s={s} set={set} names={["join", "leave"]} title="Others join or leave" />
        <SoundRow s={s} set={set} names={["mute", "unmute"]} title="Mute and unmute" />
        <SoundRow s={s} set={set} names={["deafen", "undeafen"]} title="Sound off and on" />
        <SoundRow s={s} set={set} names={["pttOn", "pttOff"]} title="Push to talk" detail="A tiny tick when you start and stop talking." />
        <SoundRow s={s} set={set} names={["shareStarted", "shareStopped"]} title="Screen sharing" detail="When you or someone else starts or stops sharing a screen." />
      </div>

      <h4 className={groupLabel}>Microphone and speaker</h4>
      <div className={card}>
        <Row title="Microphone and speaker" detail="Pick them, and test your microphone, under Voice and video.">
          <Button size="sm" onClick={() => void navigate({ to: "/settings", hash: "voice", replace: true })}>
            Open
          </Button>
        </Row>
      </div>
    </Section>
  );
}

/** The microphone and speaker calls use, and how loud each is. The same as the arrows by a call's buttons. */
function CallSoundRows() {
  const { devices, choose, setVolume } = useCallAudio();
  const d = devices.data;
  if (devices.error) return <p className="px-1 text-[13px] text-danger">{errorMessage(devices.error)}</p>;
  if (!d) return null;
  const SYSTEM = "system";
  const options = (list: { id: string; name: string }[], system: string | null) => [
    { value: SYSTEM, label: system ? `Same as the system (${system})` : "Same as the system" },
    ...list.map((x) => ({ value: x.id, label: x.name })),
  ];
  return (
    <div className={card}>
      <Row title="Microphone" detail="What you talk into on a call.">
        <Select
          label="Microphone"
          className="max-w-56"
          value={d.microphone ?? SYSTEM}
          onChange={(v) => choose.mutate({ kind: "microphone", id: v === SYSTEM ? null : v })}
          options={options(d.microphones, d.systemMicrophone)}
        />
      </Row>
      <Row title="Speaker" detail="Where you hear a call.">
        <Select
          label="Speaker"
          className="max-w-56"
          value={d.speaker ?? SYSTEM}
          onChange={(v) => choose.mutate({ kind: "speaker", id: v === SYSTEM ? null : v })}
          options={options(d.speakers, d.systemSpeaker)}
        />
      </Row>
      <Row title="Microphone volume" detail="How loud your voice is sent. 100% is as your microphone hears it.">
        <CallVolume bare label="Microphone volume" value={d.microphoneVolume} onChange={(v) => setVolume("microphone", v)} className="w-44" />
      </Row>
      <Row title="Speaker volume" detail="How loud calls play. 100% is as they come.">
        <CallVolume bare label="Speaker volume" value={d.speakerVolume} onChange={(v) => setVolume("speaker", v)} className="w-44" />
      </Row>
    </div>
  );
}

/**
 * Your camera: which one, how much video to send, and a preview. The camera
 * is only on while the preview shows, and stops when you leave the page.
 */
function CameraRows() {
  const { settings: v, change } = useVideoSettings();
  const [preview, setPreview] = useState(false);
  const cam = useCamera(v, preview);
  if (!v) return null;
  if (!CAN_USE_CAMERA) {
    return (
      <>
        <h4 className={groupLabel}>Camera</h4>
        <div className={card}>
          <Row title="Camera" detail="Video isn't available on this device yet." />
        </div>
      </>
    );
  }
  const SYSTEM = "system";
  const chosen = cameraFor(v, cam.cameras);
  const away = !!v.camera && cam.cameras.length > 0 && !chosen;
  return (
    <>
      <h4 className={groupLabel}>Camera</h4>
      <div className={card}>
        <Row
          title="Camera"
          detail={away || cam.fellBack ? "Your chosen camera isn't connected, so the system's is used." : "What others see on a video call."}
        >
          <Select
            label="Camera"
            className="max-w-56"
            value={chosen?.id ?? SYSTEM}
            onChange={(id) => {
              const c = cam.cameras.find((x) => x.id === id);
              change({ camera: c?.id ?? null, cameraName: c?.name ?? null });
            }}
            options={[{ value: SYSTEM, label: "Same as the system" }, ...cam.cameras.map((c) => ({ value: c.id, label: c.name }))]}
          />
        </Row>
        <Row title="Resolution" detail="The sharpest video you send. Automatic sends the best your camera and connection allow.">
          <Select label="Resolution" className="max-w-56" value={v.maxHeight} onChange={(h) => change({ maxHeight: h })} options={RESOLUTIONS} />
        </Row>
        <Row title="Frame rate" detail="The smoothest video you send. Lower uses less data.">
          <Select
            label="Frame rate"
            className="max-w-56"
            value={v.maxFps}
            onChange={(f) => change({ maxFps: f })}
            options={FRAME_RATES.map((f) => ({ value: f, label: f === 0 ? "Automatic" : `${f} frames a second` }))}
          />
        </Row>
        <Row
          title="Preview"
          detail={
            cam.error ? (
              <span className="text-danger">{cam.error}</span>
            ) : preview && cam.opening ? (
              "Waiting for your camera… Your system may ask you to allow it."
            ) : preview && cam.size ? (
              `Your camera sends ${cam.size.width}×${cam.size.height} at ${cam.size.fps} frames a second.`
            ) : (
              "See how you look. Your camera is only on while this shows."
            )
          }
        >
          <Button size="sm" onClick={() => setPreview((p) => !p)}>
            {preview ? "Stop preview" : "Show preview"}
          </Button>
        </Row>
        <AnimatePresence initial={false}>
          {preview && cam.stream && (
            <motion.div key="preview" {...collapse} className="overflow-hidden">
              <div className="mb-3.5 aspect-video overflow-hidden rounded-xl bg-black">
                <SelfView stream={cam.stream} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}

const CODEC_NAMES = { av1: "AV1", hevc: "HEVC", vp9: "VP9", h264: "H.264", vp8: "VP8" } as const;

/**
 * Hardware acceleration: your camera and shared screen (and everyone
 * else's video) on the graphics card, and which codecs it can do there.
 */
const AUTOMATIC = "automatic";

function HardwareRows() {
  const { settings: v, change } = useVideoSettings();
  const [caps, setCaps] = useState<Capabilities | null>(null);
  useEffect(() => {
    if (CAN_DO_VIDEO) void capabilities().then(setCaps);
  }, []);
  if (!v || !caps) return null;
  const names = (l: string[]) => l.map((c) => CODEC_NAMES[c as keyof typeof CODEC_NAMES]).join(", ");
  const hasCard = caps.hardware.length > 0;
  const on = hasCard && v.hardwareAcceleration;
  return (
    <>
      <h4 className={groupLabel}>Video encoding</h4>
      <div className={card}>
        <Row
          title="Hardware acceleration"
          detail={
            !hasCard
              ? caps.software.length > 0
                ? `No graphics card encoder was found, so video is encoded in software (${names(caps.software)}). It uses more of your processor.`
                : "This device can't encode video."
              : on
                ? `Your camera and shared screen are encoded on your graphics card (${names(caps.hardware)}), which uses less of your processor.`
                : `Video is encoded in software (${names(caps.software)}), which uses more of your processor. Turn this on to use your graphics card.`
          }
        >
          <Switch label="Hardware acceleration" checked={on} disabled={!hasCard} onCheckedChange={(x) => change({ hardwareAcceleration: x })} />
        </Row>
        <Row
          title="Codec"
          detail={
            v.codec
              ? "Video is sent in this codec when the other side can play it, and in the best one they can otherwise."
              : "Video is sent in the best codec the other side can play, newest first."
          }
        >
          <Select
            label="Codec"
            className="max-w-56"
            value={v.codec ?? AUTOMATIC}
            onChange={(c) => change({ codec: c === AUTOMATIC ? null : c })}
            options={[
              { value: AUTOMATIC, label: "Automatic" },
              // What this device encodes: on the graphics card when that's on, and in software.
              ...BEST_FIRST.filter((f) => (on && caps.hardware.includes(f)) || caps.software.includes(f) || f === v.codec).map((f) => ({
                value: f,
                label: on && caps.hardware.includes(f) ? `${CODEC_NAMES[f]} (graphics card)` : CODEC_NAMES[f],
              })),
            ]}
          />
        </Row>
      </div>
    </>
  );
}

/** Settings › Voice and video: your devices, a microphone test, how you talk, processing and shortcuts. */
function VoiceSection() {
  const { settings: v, change, error } = useVoiceSettings();
  return (
    <Section id="voice" title="Voice and video" description="Choose your microphone, speaker and camera, how you talk on calls, and call shortcuts.">
      <h4 className={groupLabel}>Microphone and speaker</h4>
      <CallSoundRows />
      <CameraRows />
      {CAN_DO_VIDEO && <HardwareRows />}
      {v && <ProcessedHint voice={v} change={change} />}
      {v && <TalkRows voice={v} change={change} />}
      {v && <ProcessingRows voice={v} change={change} />}
      {error && <p className="px-1 text-[13px] text-danger">{errorMessage(error)}</p>}

      <GroupHeading
        title="Shortcuts"
        note={
          CAN_TALK_ANYWHERE
            ? "They work during a call, while selfchat is the window you're using. Push to talk can work in other apps too."
            : "They work during a call, while selfchat is the window you're using."
        }
      />
      <div className={card}>
        <Row title="Mute microphone" detail="Turns your microphone off, and on again.">
          <ShortcutRecorder name="microphone" label="Mute microphone" />
        </Row>
        <Row title="Turn off sound" detail="Silences the call and your microphone, and turns them on again.">
          <ShortcutRecorder name="sound" label="Turn off sound" />
        </Row>
        <Row title="Push to talk" detail="Hold it to talk, when your voice is sent by push to talk.">
          <ShortcutRecorder name="talk" label="Push to talk" hold />
        </Row>
        {CAN_TALK_ANYWHERE && <TalkAnywhereRow />}
      </div>
    </Section>
  );
}

/** Whether the push to talk key also works while selfchat isn't in front. */
function TalkAnywhereRow() {
  const anywhere = useCallShortcuts((s) => s.anywhere);
  const failed = useCallShortcuts((s) => s.anywhereError);
  const setAnywhere = useCallShortcuts((s) => s.setAnywhere);
  return (
    <Row
      title="Push to talk in other apps"
      detail={
        <>
          During a call, your push to talk key works while you're in another app, and does nothing else there until the call ends.
          {anywhere && failed && (
            <span role="alert" className="mt-1 block text-danger">
              {failed}
            </span>
          )}
        </>
      }
    >
      <Switch label="Push to talk in other apps" checked={anywhere} onCheckedChange={setAnywhere} />
    </Row>
  );
}

/** A label over a group of cards, with a note under it. */
function GroupHeading({ title, note }: { title: string; note: string }) {
  return (
    <div>
      <h4 className={groupLabel}>{title}</h4>
      <p className="text-[13px] text-faint">{note}</p>
    </div>
  );
}

type ChangeVoice = (patch: Partial<VoiceSettings>) => void;

/** The hint for a microphone that's another app's processed output. */
function ProcessedHint({ voice, change }: { voice: VoiceSettings; change: ChangeVoice }) {
  const d = useCallAudio().devices.data;
  const show = !!d && processingOn(voice) && looksProcessed(micInUse(d));
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div key="hint" {...collapse} className="overflow-hidden">
          <div role="status" className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3">
            <p className="min-w-0 flex-1 basis-64 text-[13px] text-muted">
              {micInUse(d)} looks like another app's output. You may want selfchat's processing off, so your sound isn't processed twice.
            </p>
            <Button size="sm" onClick={() => change({ processing: processingOff(voice) })}>
              Turn off processing
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** The microphone test, and when your voice is sent. */
function TalkRows({ voice, change }: { voice: VoiceSettings; change: ChangeVoice }) {
  const test = useMicTest();
  const call = useCall().data ?? null;
  // In a call, its own level; otherwise the test's.
  const callLevels = useCallLevels(call?.state === "active");
  const levels = test.inCall ? callLevels : test.levels;
  const activity = voice.inputMode === "voiceActivity";
  const threshold = voice.automaticSensitivity ? (levels?.thresholdDb ?? null) : voice.sensitivityDb;
  return (
    <>
      <h4 className={groupLabel}>Microphone test</h4>
      <div className={card}>
        <Row
          title="Test your microphone"
          detail={
            test.error ? (
              <span className="text-danger">{test.error}</span>
            ) : test.inCall ? (
              "You're in a call: the meter shows what the call hears."
            ) : (
              "Say something and watch the meter."
            )
          }
        >
          <Button size="sm" disabled={test.inCall} onClick={() => (test.running ? test.stop() : void test.start())}>
            {test.running ? "Stop test" : "Start test"}
          </Button>
        </Row>
        <div className="border-b border-line py-3.5 last:border-b-0">
          <LevelMeter db={levels?.microphoneDb ?? null} thresholdDb={activity && levels ? threshold : null} />
        </div>
        <Row title="Hear yourself" detail="Plays your microphone back while testing. Use headphones, or you may hear an echo.">
          <Switch label="Hear yourself" checked={test.hear} disabled={test.inCall} onCheckedChange={test.setHear} />
        </Row>
      </div>

      <h4 className={groupLabel}>How you talk</h4>
      <div className={card}>
        <Row
          title="Send your voice"
          detail={activity ? "While you're talking." : "While you hold your push to talk key, set under Shortcuts below."}
        >
          <Select label="Send your voice" value={voice.inputMode} onChange={(inputMode) => change({ inputMode })} options={INPUT_MODES} />
        </Row>
        <AnimatePresence initial={false}>
          {activity && (
            <motion.div key="sensitivity" {...collapse} className="overflow-hidden border-t border-line">
              <Row title="Automatic sensitivity" detail="selfchat works out how loud you need to be from the noise around you.">
                <Switch
                  label="Automatic sensitivity"
                  checked={voice.automaticSensitivity}
                  // Taking over starts where the automatic one was.
                  onCheckedChange={(automaticSensitivity) =>
                    change({
                      automaticSensitivity,
                      ...(!automaticSensitivity && levels ? { sensitivityDb: Math.round(Math.max(METER_FLOOR_DB, levels.thresholdDb)) } : {}),
                    })
                  }
                />
              </Row>
              <AnimatePresence initial={false}>
                {!voice.automaticSensitivity && (
                  <motion.div key="manual" {...collapse} className="overflow-hidden border-t border-line">
                    <Row title="Sensitivity" detail="Anything quieter than this isn't sent. The marker on the meter above shows it.">
                      <label className="flex w-44 items-center gap-2">
                        <span className="sr-only">Sensitivity</span>
                        <input
                          type="range"
                          min={METER_FLOOR_DB}
                          max={-10}
                          step={1}
                          value={voice.sensitivityDb}
                          aria-valuetext={`${voice.sensitivityDb} dB`}
                          onChange={(e) => change({ sensitivityDb: Number(e.target.value) })}
                          className="min-w-0 flex-1 accent-[var(--color-volt)]"
                        />
                        <span className="w-12 text-right text-[12px] text-muted tabular-nums">{voice.sensitivityDb} dB</span>
                      </label>
                    </Row>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}

const NOISE_STRENGTHS: { value: NoiseStrength; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "moderate", label: "Medium" },
  { value: "high", label: "High" },
  { value: "veryHigh", label: "Highest" },
];

/** What selfchat does to your microphone's sound, each its own switch. */
function ProcessingRows({ voice, change }: { voice: VoiceSettings; change: ChangeVoice }) {
  const p = voice.processing;
  const set = (patch: Partial<VoiceSettings["processing"]>) => change({ processing: { ...p, ...patch } });
  return (
    <>
      <GroupHeading title="Sound processing" note="With all three off, your voice is sent as your microphone gives it." />
      <div className={card}>
        <Row title="Noise suppression" detail="Takes background noise, like a fan, out of your voice.">
          <Switch label="Noise suppression" checked={p.noiseSuppression} onCheckedChange={(noiseSuppression) => set({ noiseSuppression })} />
        </Row>
        <AnimatePresence initial={false}>
          {p.noiseSuppression && (
            <motion.div key="strength" {...collapse} className="overflow-hidden border-b border-line">
              <Row title="Noise suppression strength" detail="Higher takes out more, and can make your voice sound thinner.">
                <Select label="Noise suppression strength" value={p.noiseStrength} onChange={(noiseStrength) => set({ noiseStrength })} options={NOISE_STRENGTHS} />
              </Row>
            </motion.div>
          )}
        </AnimatePresence>
        <Row title="Echo cancellation" detail="Stops others hearing themselves back through your speakers.">
          <Switch label="Echo cancellation" checked={p.echoCancellation} onCheckedChange={(echoCancellation) => set({ echoCancellation })} />
        </Row>
        <Row title="Automatic gain control" detail="Brings a quiet voice up to a normal level.">
          <Switch label="Automatic gain control" checked={p.automaticGain} onCheckedChange={(automaticGain) => set({ automaticGain })} />
        </Row>
      </div>
    </>
  );
}

/** A volume slider that shows its value while you drag it. */
function VolumeSlider({
  value,
  onChange,
  label,
  preview,
}: {
  value: number;
  onChange: (v: number) => void;
  label: string;
  /** Plays a sound at the new level when you let go. */
  preview: (v: number) => void;
}) {
  const [live, setLive] = useState<number | null>(null);
  const shown = live ?? value;
  return (
    <div className="flex items-center gap-3">
      <div className="relative w-44">
        <AnimatePresence>
          {live !== null && (
            <motion.span
              {...popUp}
              className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-lg border border-line-strong bg-surface-2 px-2 py-0.5 text-[12px] font-medium text-fg tabular-nums shadow-pane"
              style={{ left: `calc(${shown}% + ${8 - shown * 0.16}px)` }}
            >
              {shown}
            </motion.span>
          )}
        </AnimatePresence>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          aria-label={label}
          aria-valuetext={`${shown}%`}
          value={shown}
          onChange={(e) => setLive(Number(e.target.value))}
          onPointerUp={() => {
            if (live !== null) {
              onChange(live);
              preview(live);
            }
            setLive(null);
          }}
          onKeyUp={() => {
            if (live !== null) onChange(live);
            setLive(null);
          }}
          className="w-full accent-[var(--color-volt)]"
        />
      </div>
      <span className="w-10 text-right text-[13px] text-muted tabular-nums">{shown}%</span>
    </div>
  );
}

function StorageSection() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["storage"], queryFn: () => api.storageInfo() });
  const [freed, setFreed] = useState<number | null>(null);
  const d = info.data;
  return (
    <Section id="storage" title="Storage" description="Space used by files on this device.">
      <div className={card}>
        <Row title="Files you sent" detail="Kept so friends can still download them from you.">
          <span className="text-[13px] text-muted">{d ? formatSize(d.sentBytes) : "…"}</span>
        </Row>
        <Row title="Files you received" detail="Clear them to free up space. You can download them again.">
          <span className="text-[13px] text-muted">{d ? formatSize(d.receivedBytes) : "…"}</span>
          <Button
            size="sm"
            disabled={!d || d.receivedBytes === 0}
            onClick={async () => {
              if (!confirm("Remove files friends sent you from this device? You can download them again from the chat.")) return;
              setFreed(await api.clearReceivedFiles());
              void qc.invalidateQueries({ queryKey: ["storage"] });
              void qc.invalidateQueries({ queryKey: ["messages"] });
            }}
          >
            Clear
          </Button>
        </Row>
        <CleanupRows />
        {d?.chats.slice(0, 6).map((c) => (
          <Row key={c.chatId} title={c.title || "Chat"} detail={`${c.files} file${c.files === 1 ? "" : "s"}`}>
            <span className="text-[13px] text-muted">{formatSize(c.bytes)}</span>
          </Row>
        ))}
      </div>
      {freed !== null && <p className="mt-2 text-[13px] text-muted">Freed {formatSize(freed)}.</p>}
    </Section>
  );
}

const CLEANUP_AGES = [
  { value: 0, label: "Never" },
  { value: 7, label: "Older than 1 week" },
  { value: 30, label: "Older than 1 month" },
  { value: 90, label: "Older than 3 months" },
] as const;

const MB = 1024 * 1024;
const CLEANUP_SIZES = [
  { value: 0, label: "Any size" },
  { value: 10 * MB, label: "Over 10 MB" },
  { value: 50 * MB, label: "Over 50 MB" },
  { value: 100 * MB, label: "Over 100 MB" },
] as const;

/** Deleting old received files by itself, once a day. */
function CleanupRows() {
  const qc = useQueryClient();
  const c = useQuery({ queryKey: ["fileCleanup"], queryFn: () => api.fileCleanup() }).data;
  if (!c) return null;
  const save = async (days: number, min: number) => {
    qc.setQueryData(["fileCleanup"], await api.setFileCleanup(days, min));
    void qc.invalidateQueries({ queryKey: ["storage"] });
    void qc.invalidateQueries({ queryKey: ["messages"] });
  };
  const last = c.lastRun ? ` Last time it freed ${formatSize(c.lastFreed)}.` : "";
  return (
    <>
      <Row
        title="Clean up automatically"
        detail={
          c.olderThanDays
            ? `Deletes files others sent you once a day. Files you sent and pinned files stay.${last}`
            : "Delete old files others sent you once a day. Files you sent and pinned files stay."
        }
      >
        <Select
          label="Clean up automatically"
          value={c.olderThanDays}
          onChange={(d) => void save(d, c.minBytes)}
          options={CLEANUP_AGES.map((o) => ({ value: o.value as number, label: o.label }))}
        />
      </Row>
      <AnimatePresence initial={false}>
        {c.olderThanDays > 0 && (
          <motion.div key="size" {...collapse} className="overflow-hidden">
            <Row title="Only files" detail="Keep small files, like voice notes and pictures, and clean up only big ones.">
              <Select
                label="Only files"
                value={c.minBytes}
                onChange={(m) => void save(c.olderThanDays, m)}
                options={CLEANUP_SIZES.map((o) => ({ value: o.value as number, label: o.label }))}
              />
            </Row>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function MediaSection() {
  const [s, set] = useSetting();
  const gifs = useGifButton();
  const server = useServerSearches();
  if (!s) return null;
  return (
    <Section id="media" title="Files" description="Send files up to 100 MB each, end-to-end encrypted.">
      <div className={card}>
        <Row title="Photo size" detail="Photos are shrunk and their location removed. Tick Original quality to send one as it is.">
          <Select
            label="Photo size"
            value={s.photoMaxPx}
            onChange={(v) => set({ photoMaxPx: v })}
            options={[
              { value: 1600, label: "1,600 px" },
              { value: 2560, label: "2,560 px" },
              { value: 4096, label: "4,096 px" },
            ]}
          />
        </Row>
        <Row title="Download files automatically" detail="Bigger files wait until you click Download.">
          <Select
            label="Download files automatically"
            value={s.autoDownloadMb}
            onChange={(v) => set({ autoDownloadMb: v })}
            options={[
              { value: 0, label: "Never" },
              { value: 10, label: "Up to 10 MB" },
              { value: 50, label: "Up to 50 MB" },
              { value: 200, label: "Up to 200 MB" },
            ]}
          />
        </Row>
      </div>

      <div>
        <h4 className={cn(labelClass, "mb-3")}>GIFs</h4>
        <div className={card}>
          <Row title="GIF button" detail="Search and send GIFs from the chat bar. A GIF goes as a file, so it shows for everyone.">
            <Switch checked={gifs.on} onCheckedChange={gifs.set} label="GIF button" />
          </Row>
          {gifs.on && <Row title="Your mailbox server" detail={server.text} />}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {gifs.on && (
          <motion.div key="gif-source" {...collapse} className="overflow-hidden">
            <h4 className={cn(labelClass, "mb-3")}>{server.searches ? "When your server can't" : "How GIFs are searched"}</h4>
            <div className={card}>
              <GifSourceChoice />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Section>
  );
}

/** Each theme's own colours, so its preview shows it whatever theme is on. */
const themePreview = {
  graphite: { ground: "#070808", pane: "#0f1211", canvas: "#161b1a", surface: "#282f2d", line: "#272e2c", fg: "#eef2f0" },
  paper: { ground: "#e2e7e4", pane: "#f6f8f7", canvas: "#ffffff", surface: "#eef2f0", line: "#dce3df", fg: "#0f1211" },
};
function ThemeMini({ t }: { t: (typeof themePreview)["paper"] }) {
  return (
    <div className="flex h-full gap-1 p-1.5" style={{ background: t.ground }}>
      <div className="flex w-1/3 flex-col gap-1 rounded-[5px] p-1.5" style={{ background: t.pane }}>
        {[70, 55, 80].map((w) => (
          <div key={w} className="h-1.5 rounded-full" style={{ width: `${w}%`, background: t.line }} />
        ))}
      </div>
      <div className="flex flex-1 flex-col justify-end gap-1 rounded-[5px] p-1.5" style={{ background: t.canvas }}>
        <div className="h-2 w-3/5 rounded-full" style={{ background: t.surface }} />
        <div className="h-2 w-2/5 self-end rounded-full bg-[#c8f542]" />
        <div className="mt-0.5 h-2.5 rounded-[4px] border" style={{ borderColor: t.line, background: t.surface }} />
      </div>
    </div>
  );
}

function TextSizeRow() {
  const [size, setSize] = useState(textSize);
  return (
    <Row title="Text size" detail="Makes everything in selfchat bigger or smaller, on this device.">
      <Select
        label="Text size"
        value={size}
        onChange={(n) => {
          setSize(n);
          applyTextSize(n, true);
        }}
        options={TEXT_SIZES.map((t) => ({ value: t.value as number, label: t.label }))}
      />
    </Row>
  );
}

function HomeWallpaperRow() {
  const open = useUi((s) => s.open);
  const wallpaper = useWallpaper(HOME);
  return (
    <Row title="Home screen wallpaper" detail="Shown behind your friends. Choose a chat's wallpaper from the chat's own menu.">
      <Button size="sm" onClick={() => open("wallpaper", HOME)}>
        {wallpaper ? "Change" : "Choose"}
      </Button>
    </Row>
  );
}

function AppearanceSection() {
  const [s, set] = useSetting();
  if (!s) return null;
  const options: { id: Theme; label: string; icon: ReactNode; preview: ReactNode }[] = [
    { id: "graphite", label: "Graphite", icon: <Moon />, preview: <ThemeMini t={themePreview.graphite} /> },
    { id: "paper", label: "Paper", icon: <Sun />, preview: <ThemeMini t={themePreview.paper} /> },
    {
      id: "system",
      label: "Match system",
      icon: <Monitor />,
      preview: (
        <div className="relative h-full">
          <ThemeMini t={themePreview.paper} />
          <div className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">
            <ThemeMini t={themePreview.graphite} />
          </div>
        </div>
      ),
    },
  ];
  return (
    <Section id="appearance" title="Appearance" description="Choose how selfchat looks.">
      <div className="@container grid grid-cols-3 gap-3">
        {options.map((o) => {
          const on = s.theme === o.id;
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={on}
              onClick={() => set({ theme: o.id })}
              className={cn(
                "overflow-hidden rounded-2xl border bg-surface text-left",
                on ? "border-volt ring-1 ring-volt" : "border-line hover:border-line-strong",
              )}
            >
              <div className="h-24 border-b border-line">{o.preview}</div>
              <div className="flex items-center gap-2 px-3.5 py-2.5 [&_svg]:size-4">
                <span className={cn("@max-[400px]:hidden", on ? "text-volt-text" : "text-muted")}>{o.icon}</span>
                <span className="min-w-0 flex-1 font-medium">{o.label}</span>
                {on && <Check className="shrink-0 text-volt-text @max-[400px]:hidden" />}
              </div>
            </button>
          );
        })}
      </div>
      <div className={card}>
        <TextSizeRow />
        <HomeWallpaperRow />
      </div>
      <ColorCard
        title="My messages colour"
        detail="Tints your own messages in chats. Only on this device."
        preview={
          s.myMessagesColor ? (
            <span aria-hidden className="size-5 rounded-full border border-line" style={colorSwatch(s.myMessagesColor)} />
          ) : (
            <span className="text-[13px] text-muted">No colour</span>
          )
        }
      >
        <ColorChoice
          name="my-messages-color"
          label="My messages colour"
          none="No colour"
          value={s.myMessagesColor}
          onChange={(c) => set({ myMessagesColor: c })}
        />
      </ColorCard>
    </Section>
  );
}

function AboutSection() {
  const { version, phase, next, progress, error, lastChecked, check, installNow } = useUpdates();
  const checked = lastChecked ? ` Last checked ${new Date(lastChecked).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "";
  const status =
    phase === "checking"
      ? "Checking for updates…"
      : phase === "downloading"
        ? `Downloading selfchat ${next}… ${Math.round(progress * 100)}%`
        : phase === "ready"
          ? `selfchat ${next} is ready. Restart now to install it, or it installs the next time you open selfchat.`
          : phase === "installing"
            ? "Installing and restarting…"
            : phase === "upToDate"
              ? `You have the latest version.${checked}`
              : phase === "error"
                ? `The update didn't finish: ${error}`
                : `selfchat checks when it opens and every 30 minutes, and downloads updates in the background.${checked}`;
  if (isMobileDevice) {
    // No self-updates here: a new version is installed the way this one was.
    return (
      <Section id="about" title="About and updates" description="On this device, selfchat doesn't update itself yet.">
        <div className={card}>
          <Row title={`selfchat ${version ?? ""}`} detail="Install a new version the same way you installed this one." />
        </div>
      </Section>
    );
  }
  return (
    <Section
      id="about"
      title="About and updates"
      description="selfchat updates itself, and checks each update's signature first."
    >
      <div className={card}>
        <Row
          title={`selfchat ${version ?? (api.kind === "preview" ? "browser preview" : "")}`}
          detail={<Shimmer active={phase === "checking" || phase === "downloading"}>{status}</Shimmer>}
        >
          {phase === "ready" ? (
            <Button size="sm" variant="primary" onClick={() => void installNow()}>
              <RefreshCw /> Restart to update
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={api.kind === "preview" || ["checking", "downloading", "installing"].includes(phase)}
              onClick={() => void check(true)}
            >
              <RefreshCw className={cn(phase === "checking" && "animate-spin")} /> Check now
            </Button>
          )}
        </Row>
      </div>
    </Section>
  );
}
