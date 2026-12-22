import { isTauri } from "@tauri-apps/api/core";
import type {
  AppLock,
  ChatPath,
  CallDevices,
  CallStats,
  CallLevels,
  CallDeviceKind,
  CallInfo,
  GameActivity,
  OverlayView,
  CallSwitches,
  VoiceSettings,
  VideoSettings,
  CallVideo,
  TalkKey,
  MicTestLevels,
  HeldFor,
  MailboxOfferInfo,
  FoundFriend,
  FriendCode,
  PinnedMessage,
  OutgoingFile,
  MessageInfo,
  MailboxRestore,
  AppState,
  ChatSummary,
  CheckItem,
  Contact,
  CoreEvent,
  CustomStatus,
  DeviceInfo,
  EmbedInfo,
  FriendLinks,
  GroupGrant,
  LinkPreview,
  DeviceCodeStatus,
  DeviceOfferStatus,
  SendOptions,
  Message,
  NetworkStatus,
  NewAccount,
  MailboxDetails,
  MailboxSetup,
  MailboxSetupState,
  Mailbox,
  PlacedWallpaper,
  Profile,
  Settings,
  StagedFile,
  StorageInfo,
  FileCleanup,
  GifPage,
  GifInfo,
  GifKeyService,
  GifStatus,
  UserStatus,
  FriendRecovery,
  RecoveryFriend,
  HelpCheck,
  HelpStatus,
  BackupSchedule,
  BackupSignIn,
  BackupStorage,
  BackupStorageKind,
  FoundBackup,
  S3Keys,
  S3Location,
  SignInClient,
  CommunityView,
  CommunityInvitePreview,
  CommunityInviteView,
  Ban,
  ModeratorLogPage,
  PictureKind,
  VersionStatus,
  CommunityMessagePage,
  CommunitySearchPage,
  OverrideTarget,
  Permission,
  Report,
  SearchFilter,
  Wallpaper,
} from "./bindings";
import { mockApi } from "./mock";
import { tauriApi } from "./tauri";

export type {
  ChatPath,
  CallDevice,
  CallStats,
  CallLevels,
  CallQuality,
  CallDevices,
  CallDeviceKind,
  CallInfo,
  CallSwitches,
  CallOutcome,
  CallPerson,
  CallRecord,
  CallState,
  ConnectionStats,
  GroupCallInfo,
  VoiceSettings,
  VideoSettings,
  CallVideo,
  Processing,
  NoiseStrength,
  InputMode,
  MicTestLevels,
  CustomStatus,
  HeldFor,
  HoldSettings,
  MailboxOfferInfo,
  FoundFriend,
  FriendCode,
  PinnedMessage,
  MessageInfo,
  MessageReceipt,
  MailboxRestore,
  AppState,
  ChatSummary,
  CheckItem,
  CheckState,
  Contact,
  CoreEvent,
  AttachmentInfo,
  DeviceInfo,
  EmbedInfo,
  GroupGrant,
  GroupRights,
  LinkPreview,
  DeviceCodeStatus,
  DeviceOfferStatus,
  Message,
  OutgoingFile,
  ReactionInfo,
  ReplyPreview,
  SendOptions,
  MessageStatus,
  NetworkStatus,
  NewAccount,
  MailboxConnection,
  MailboxDetails,
  MailboxDevice,
  MailboxHolds,
  MailboxSetup,
  MailboxSetupState,
  Mailbox,
  Presence,
  PlacedWallpaper,
  Profile,
  Settings,
  StagedFile,
  StorageChat,
  StorageInfo,
  FileCleanup,
  GifPage,
  GifSearch,
  GifStatus,
  GifInfo,
  GifRelayChoice,
  Theme,
  UserStatus,
  FriendRecovery,
  RecoveryFriend,
  HelpCheck,
  HelpStatus,
  BackupSchedule,
  BackupSignIn,
  BackupStorage,
  BackupStorageKind,
  FoundBackup,
  S3Keys,
  S3Location,
  SignInClient,
  StorageSignIn,
  S3Provider,
  SearchFilter,
  SearchHas,
  Wallpaper,
} from "./bindings";

export { CoreError, errorMessage } from "./errors";

/**
 * Everything the UI can ask selfchat-core. In the desktop app this is typed
 * Tauri commands; in a plain browser it is an in-memory preview.
 */
export interface CoreApi {
  readonly kind: "tauri" | "preview";
  getState(): Promise<AppState>;
  createAccount(name: string, color: string): Promise<NewAccount>;
  restoreAccount(words: string, name: string, color: string, backupPath: string | null): Promise<Profile>;
  recoveryWords(): Promise<string[]>;
  confirmRecoverySaved(): Promise<Profile>;
  updateProfile(name: string, color: string): Promise<Profile>;
  updateSettings(settings: Settings): Promise<Settings>;
  friendLink(): Promise<FriendLinks>;
  /** "Reset my link": older links and QR codes stop working for new requests. */
  resetFriendLink(): Promise<FriendLinks>;
  addFriend(link: string): Promise<ChatSummary>;
  listContacts(): Promise<Contact[]>;
  listChats(): Promise<ChatSummary[]>;
  listMessages(chatId: string, before: number | null, limit: number): Promise<Message[]>;
  sendMessage(chatId: string, body: string, options?: SendOptions): Promise<Message>;
  /** Changes the text of one of your messages. */
  editMessage(messageId: string, body: string, mentions: string[]): Promise<Message>;
  /** Adds (on) or removes your reaction. */
  react(messageId: string, emoji: string, on: boolean): Promise<void>;
  /** Pins (`on`) or unpins a message for everyone in the chat. */
  pinMessage(messageId: string, on: boolean): Promise<void>;
  /** A chat's pinned messages, newest pin first. */
  pinnedMessages(chatId: string): Promise<PinnedMessage[]>;
  forwardMessage(messageId: string, toChat: string): Promise<Message>;
  /** Who one of your messages has reached and who has read it, person by person. */
  messageInfo(messageId: string): Promise<MessageInfo>;
  /** A preview of a link, fetched by this device. Null if there's nothing to show. */
  linkPreview(url: string): Promise<LinkPreview | null>;
  /** Downloads a video link to send as a file; its path, or null when it isn't a video file. */
  downloadLinkVideo(url: string): Promise<string | null>;
  setEmbed(messageId: string, embed: EmbedInfo): Promise<void>;
  /** The same for a message of yours in a community. Its server must know previews. */
  setCommunityEmbed(communityId: string, messageId: string, embed: EmbedInfo): Promise<void>;
  /** Where the UI can load a file in a message. */
  attachmentUrl(messageId: string, attachmentId: string): string;
  /** Asks where to save, then writes the file. False if cancelled. */
  saveAttachmentAs(messageId: string, attachmentId: string, name: string): Promise<boolean>;
  downloadAttachment(attachmentId: string): Promise<void>;
  /** Lets the user pick files to send. Paths; empty if cancelled. */
  pickFiles(): Promise<string[]>;
  /** Your backup storage: mailboxes, then storage you added, and how each is doing. */
  backupStorages(): Promise<BackupStorage[]>;
  /** "Back up now", for one storage or (null) all of them. */
  backUpNow(storage: string | null): Promise<void>;
  /** "Test connection": lists, writes, reads and deletes a small file there. */
  testBackupStorage(location: S3Location, keys: S3Keys): Promise<void>;
  /** Adds S3-compatible storage once the connection works; its keys stay on this device. */
  addBackupStorage(location: S3Location, keys: S3Keys, schedule: BackupSchedule, keep: number): Promise<string>;
  /** When to back up to a storage, and how many backups to keep (null for a mailbox). */
  setBackupSchedule(id: string, schedule: BackupSchedule, keep: number | null): Promise<void>;
  /** Keys for a storage on this device, once they work. */
  setBackupKeys(id: string, keys: S3Keys): Promise<void>;
  /** Takes storage off your devices; the backups in it stay. */
  removeBackupStorage(id: string): Promise<void>;
  /**
   * Starts signing in to Google Drive or OneDrive with your own app, for
   * `storage`, or (null) to add or restore. Open the page, then finish. The
   * client and the sign-in stay in this device's key store.
   */
  startBackupSignIn(kind: BackupStorageKind, client: SignInClient, storage: string | null): Promise<BackupSignIn>;
  /** Opens a sign-in page in the browser. */
  openSignInPage(url: string): Promise<void>;
  /** Waits for you to sign in in the browser. */
  finishBackupSignIn(signIn: string): Promise<void>;
  /** Stops waiting for a sign-in, or forgets one that wasn't used. */
  cancelBackupSignIn(signIn: string): Promise<void>;
  /** Adds the storage a sign-in was for. */
  addSignedInStorage(signIn: string, schedule: BackupSchedule, keep: number): Promise<string>;
  /** Takes the sign-in off this device; the backups stay. */
  disconnectBackupStorage(id: string): Promise<void>;
  /** On a new device: the backups for these words in storage, newest first. */
  findStorageBackups(words: string, location: S3Location, keys: S3Keys): Promise<FoundBackup[]>;
  /** On a new device: restores from one of them and sets the storage up here. */
  restoreFromStorage(words: string, location: S3Location, keys: S3Keys, backup: string): Promise<Profile>;
  /** The same two, for storage you signed in to. */
  findSignedInBackups(words: string, signIn: string): Promise<FoundBackup[]>;
  restoreFromSignedIn(words: string, signIn: string, backup: string): Promise<Profile>;
  /** Restores with only the recovery words, from your mailbox. */
  /** Restores from the newest backup on your mailbox servers; says when it was made. */
  restoreFromMailbox(words: string): Promise<MailboxRestore>;
  /** Makes new recovery words and moves your account to them. Returns the new words, to save. */
  /** New recovery words. `keep` is your other devices you still trust; the rest are removed first. */
  replaceRecoveryWords(keep: string[]): Promise<string[]>;
  /** Who holds a share of your recovery words. */
  friendRecovery(): Promise<FriendRecovery>;
  /** Gives each friend a share of your recovery words; any `needed` of them can help you back in. */
  setFriendRecovery(friends: string[], needed: number): Promise<FriendRecovery>;
  /** Asks every friend holding a share to delete it. */
  turnOffFriendRecovery(): Promise<FriendRecovery>;
  /** Friends whose share you hold. */
  heldShares(): Promise<RecoveryFriend[]>;
  /** Reads a friend's help link: the code to compare, and whose share you hold. */
  checkHelpLink(link: string): Promise<HelpCheck>;
  /** Sends the share you hold for `account` to the new device behind `link`. */
  helpFriend(link: string, account: string): Promise<void>;
  /** On a new device: starts asking friends for help, or shows how it's going. */
  startHelp(): Promise<HelpStatus>;
  helpStatus(): Promise<HelpStatus | null>;
  /** The recovery words friends' help rebuilt, once enough helped. */
  helpWords(): Promise<string[] | null>;
  stopHelp(): Promise<void>;
  /** Registers picked or dropped files so they can be previewed before sending. */
  stageFiles(paths: string[]): Promise<StagedFile[]>;
  /** Where the UI can load a staged file. */
  localFileUrl(token: string): string;
  /** Space files take on this device. */
  storageInfo(): Promise<StorageInfo>;
  /** Deletes files others sent you; returns the bytes freed. */
  clearReceivedFiles(): Promise<number>;
  /** Deletes these files from this device (yours and pinned ones stay); returns the bytes freed. */
  removeFiles(attachmentIds: string[]): Promise<number>;
  /** How old received files are cleaned up on this device. */
  fileCleanup(): Promise<FileCleanup>;
  /** Sets the clean-up (0 days for never) and runs it now. */
  setFileCleanup(olderThanDays: number, minBytes: number): Promise<FileCleanup>;
  /** Removes selfchat from this device (your other devices keep the account), then restarts at the start screen. */
  removeFromThisDevice(): Promise<void>;
  /** How GIF search works right now: your mailbox server, a friend's, a GIF relay, directly, or not yet. */
  gifStatus(): Promise<GifStatus>;
  /** Checks your own GIF relay answers, then searches GIFs through it. */
  setOwnGifRelay(address: string): Promise<void>;
  /** Which version your own GIF relay runs; null when you haven't set one. */
  gifRelayVersion(): Promise<VersionStatus | null>;
  /** Which services this device has your own GIF key for. */
  gifKeyServices(): Promise<GifKeyService[]>;
  /** Checks a GIF key with its service and keeps it on this device. */
  setGifKey(service: GifKeyService, key: string): Promise<void>;
  removeGifKey(service: GifKeyService): Promise<void>;
  /** Your favourite GIFs, newest first. */
  gifFavorites(): Promise<GifInfo[]>;
  /** Stars a GIF: `data` is the whole GIF as a data URL. */
  addGifFavorite(gif: GifInfo, data: string): Promise<void>;
  removeGifFavorite(id: string): Promise<void>;
  /** A favourite GIF as a data URL. */
  gifFavoriteData(id: string): Promise<string>;
  /** Lets the friends one of your mailboxes holds mail for search GIFs through it, or stops it. */
  shareMailboxGifs(id: string, on: boolean): Promise<void>;
  /** Whether one of your mailbox servers copies your other servers (and they it). */
  mailboxCopies(id: string): Promise<boolean>;
  /** Turns copying between one mailbox server and your others on or off. */
  setMailboxCopies(id: string, on: boolean): Promise<void>;
  /** GIFs matching the words, or trending ones when empty; `page` from the last answer's `next`. */
  gifSearch(query: string, page: number): Promise<GifPage>;
  /** A GIF from the last searches as a data URL: the small preview, or the whole GIF to send. */
  gifData(id: string, preview: boolean): Promise<string>;
  /** Where the picker's <img> loads a GIF from: a favourite, a search result's preview, or the whole GIF. No copy of it is kept in the page. */
  gifUrl(kind: "fav" | "preview" | "full", id: string): string;
  /** Files dropped on the window: called with "over" while dragging, then the paths. Returns an unsubscribe. */
  onFileDrop(cb: (e: { type: "over" | "leave" } | { type: "drop"; paths: string[] }) => void): () => void;
  /** Changes what a member of a group may do (the owner only). */
  setGroupGrant(chatId: string, grant: GroupGrant): Promise<ChatSummary>;
  /** Takes someone off your friends list; chats stay. */
  removeFriend(identity: string): Promise<Contact[]>;
  /** Adds someone you know from a group as a friend; opens a chat with them. */
  befriend(identity: string): Promise<ChatSummary>;
  /** Opens a direct chat with someone from a community you share: as a friend, or only to write to them. */
  meetMember(identity: string, name: string, friend: boolean): Promise<ChatSummary>;
  /** Blocks someone: nothing more from them, nothing to them. */
  block(identity: string): Promise<void>;
  unblock(identity: string): Promise<void>;
  /** The people you've blocked. */
  blockedPeople(): Promise<Contact[]>;
  /** Ignores someone (`on`): their messages fold away and don't notify. */
  ignorePerson(identity: string, on: boolean): Promise<void>;
  ignoredPeople(): Promise<Contact[]>;
  /** Your friend code (8 letters and numbers); `fresh` asks for a new one. */
  friendCode(fresh: boolean): Promise<FriendCode>;
  /** Whose friend code this is (their name, to check, and link, to add). */
  findFriendCode(code: string): Promise<FoundFriend>;
  /** After adding someone with their friend code: marks it used, so nobody else can use it. */
  useFriendCode(code: string): Promise<void>;
  /** Whether selfchat starts, in the tray, when you sign in to your computer. */
  startAtLogin(): Promise<boolean>;
  setStartAtLogin(on: boolean): Promise<boolean>;
  /** Approves a friend request: they become your friend. */
  approveRequest(identity: string): Promise<ChatSummary>;
  /** Declines a friend request; the chat goes away and they aren't told. */
  declineRequest(identity: string): Promise<void>;
  /** Declines every friend request and group invite waiting. */
  declineAllRequests(): Promise<void>;
  /** Joins a group someone who isn't your friend added you to. */
  acceptInvite(chatId: string): Promise<ChatSummary>;
  /** Declines a group invite: you leave it quietly, and with `block`, block who sent it. */
  declineInvite(chatId: string, block: boolean): Promise<void>;
  /** Sends a message that wasn't sent again. */
  resendMessage(messageId: string): Promise<void>;
  markRead(chatId: string): Promise<void>;
  /** Marks a chat unread from a message on (or its newest from someone else), on this device. */
  markUnread(chatId: string, messageId: string | null): Promise<void>;
  /** Offers to and from friends to hold mail, newest first. */
  mailboxOffers(): Promise<MailboxOfferInfo[]>;
  /** Accepts or declines a friend's offer to hold your mail. */
  answerMailboxOffer(offerId: string, accept: boolean): Promise<void>;
  /** Stops letting a friend hold your mail. */
  stopFriendHoldingMine(identity: string): Promise<void>;
  /** Applies "Hold messages for my friends" after its settings change. */
  syncMailboxOffers(): Promise<void>;
  /** Deletes what your mailboxes hold for a friend. */
  clearHeldFor(identity: string): Promise<void>;
  /** What your mailboxes hold, and for whom. */
  heldFor(): Promise<HeldFor[]>;
  /** Finds messages on this device, newest first: every word must start a word in the text or a file's name, and the message must match the filter. */
  searchMessages(query: string, filter: SearchFilter): Promise<Message[]>;
  /** Deletes a message from your devices, or for everyone (your own, or as a group's moderator). */
  deleteMessage(messageId: string, forEveryone: boolean): Promise<void>;
  /** Mutes a chat until `until` (ms), or unmutes it (null). */
  muteChat(chatId: string, until: number | null): Promise<void>;
  /** Flashes the taskbar button (bounces the Dock icon) for a new message. */
  requestAttention(): Promise<void>;
  /** Brings the window to the front, also from the tray. */
  showWindow(): Promise<void>;
  /** Shows the unread count on the tray icon and the taskbar or dock. */
  setUnreadBadge(count: number): Promise<void>;
  /** Closes a chat (off the list until something new comes), or opens it again. */
  closeChat(chatId: string, closed: boolean): Promise<void>;
  /** Deletes a chat's messages and files from this device, or only those sent before `before` (ms). */
  clearChat(chatId: string, before: number | null): Promise<void>;
  createGroupChat(title: string, members: string[]): Promise<ChatSummary>;
  addToGroup(chatId: string, identity: string): Promise<ChatSummary>;
  removeFromGroup(chatId: string, identity: string): Promise<ChatSummary>;
  /** Hands a group to another member, who becomes its owner. Only the owner can. */
  transferGroup(chatId: string, identity: string): Promise<ChatSummary>;
  /** Deletes a group for everyone in it (the owner, or someone they allow). */
  deleteGroup(chatId: string): Promise<void>;
  /** Leaves a group on all your devices. */
  leaveGroup(chatId: string): Promise<void>;
  /** Removes a group you're no longer in from your list. */
  forgetGroup(chatId: string): Promise<void>;
  renameGroup(chatId: string, title: string): Promise<ChatSummary>;
  networkStatus(): Promise<NetworkStatus>;
  listMailboxes(): Promise<Mailbox[]>;
  /** The communities you're in, each read from its community server (offline when it can't be reached). */
  listCommunities(): Promise<CommunityView[]>;
  requestCommunities(): Promise<void>;
  /** The device moved to another network or woke up: check connections now. */
  networkChanged(): Promise<void>;
  getCommunity(communityId: string): Promise<CommunityView>;
  /** What an invite link leads to, before joining. */
  previewCommunityInvite(link: string): Promise<CommunityInvitePreview>;
  joinCommunity(link: string): Promise<CommunityView>;
  /** Creates a community with the owner link a community server showed, and makes you its owner. */
  createCommunity(ownerLink: string, name: string): Promise<CommunityView>;
  leaveCommunity(communityId: string): Promise<void>;
  /** A page of a channel's messages, oldest first, older than `before` (a message id). */
  communityMessages(communityId: string, channelId: string, before: string | null): Promise<CommunityMessagePage>;
  /** Searches a community's messages on its server (one channel's with `filter.chatId`), newest first; older than `olderThan` for the next page. */
  searchCommunity(communityId: string, words: string, filter: SearchFilter, olderThan: string | null): Promise<CommunitySearchPage>;
  /** Adds an emoji of the community's own from a picture you chose (PNG, GIF or WebP, 256 KB at most). */
  addCommunityEmoji(communityId: string, name: string, picture: OutgoingFile): Promise<void>;
  renameCommunityEmoji(communityId: string, emojiId: string, name: string): Promise<void>;
  removeCommunityEmoji(communityId: string, emojiId: string): Promise<void>;
  /**
   * Sends to a channel, uploading its files first. `nonce` is your own id
   * for it, so sending again never posts it twice; `mentions` are identities.
   */
  sendCommunityMessage(
    communityId: string,
    channelId: string,
    text: string,
    nonce: string,
    replyTo: string | null,
    files: OutgoingFile[],
    mentions: string[],
  ): Promise<Message>;
  /** Pins or unpins a message in a channel (owners and moderators). */
  pinCommunityMessage(communityId: string, messageId: string, on: boolean): Promise<void>;
  /** A channel's pinned messages, newest pin first. */
  communityPins(communityId: string, channelId: string): Promise<PinnedMessage[]>;
  editCommunityMessage(communityId: string, messageId: string, text: string): Promise<void>;
  /** Sends a channel message its server refused again. */
  resendCommunityMessage(channelId: string, nonce: string): Promise<Message>;
  /** Deletes a channel message that hasn't reached its server. */
  deleteWaitingMessage(communityId: string, channelId: string, nonce: string): Promise<void>;
  deleteCommunityMessage(communityId: string, messageId: string): Promise<void>;
  reactCommunityMessage(communityId: string, messageId: string, emoji: string, on: boolean): Promise<void>;
  /** "I'm typing in this channel"; send again every few seconds. */
  communityTyping(communityId: string, channelId: string): Promise<void>;
  /** Adds a channel or voice channel; returns its id. */
  createCommunityChannel(communityId: string, name: string, voice: boolean, categoryId: string | null, roles: string[] | null): Promise<string>;
  /** Joins a voice channel in a community, as your call (leaving any voice channel you're in). */
  joinVoiceChannel(communityId: string, channelId: string, name: string): Promise<CallInfo>;
  /** Adds a category after the others; returns its id. */
  createCommunityCategory(communityId: string, name: string): Promise<string>;
  /** Puts the channels and categories in this order: every one exactly once. */
  setCommunityLayout(communityId: string, loose: string[], categories: [string, string[]][]): Promise<void>;
  createCommunityInvite(communityId: string, maxUses: number | null, expiresAt: number | null): Promise<CommunityInviteView>;
  /** Renames a channel, changes its topic ("" clears it) or a voice channel's limit (0 for none); null leaves it as it is. */
  updateCommunityChannel(communityId: string, channelId: string, name: string | null, topic: string | null, voiceLimit: number | null): Promise<void>;
  /** Deletes a channel and its messages. */
  deleteCommunityChannel(communityId: string, channelId: string): Promise<void>;
  renameCommunityCategory(communityId: string, categoryId: string, name: string): Promise<void>;
  /** Deletes a category; its channels move above the categories. */
  deleteCommunityCategory(communityId: string, categoryId: string, channels: string[] | null): Promise<void>;
  setCommunityChannelLimit(communityId: string, channelId: string, value: number, voice: boolean): Promise<void>;
  /** Changes the community's name or description (the owner only); null leaves it as it is. */
  updateCommunity(communityId: string, name: string | null, description: string | null): Promise<void>;
  /** Removes someone from a community; with `ban`, they can't join again. */
  removeCommunityMember(communityId: string, identity: string, ban: boolean): Promise<void>;
  /** The community's invites that still work: all of them for owners and moderators, your own for others. */
  communityInvites(communityId: string): Promise<CommunityInviteView[]>;
  /** Which version the community's server runs, and whether a newer one is out. */
  communityServerStatus(communityId: string): Promise<VersionStatus>;
  /** Gives a community a picture or banner; members see it at once. */
  setCommunityPicture(communityId: string, kind: PictureKind, picture: OutgoingFile): Promise<void>;
  removeCommunityPicture(communityId: string, kind: PictureKind): Promise<void>;
  /** Deletes a community for everyone in it, for good; the owner only. */
  deleteCommunity(communityId: string): Promise<void>;
  /** Who's banned, the newest ban first, for people who may ban. */
  communityBans(communityId: string): Promise<Ban[]>;
  /** Lifts a ban: they can join again with an invite. */
  liftCommunityBan(communityId: string, identity: string): Promise<void>;
  /** What moderators did, newest first; `before` is the last entry's id for the next page. */
  communityModeratorLog(communityId: string, before: number | null): Promise<ModeratorLogPage>;
  /** Turns an invite off: its link stops working at once. */
  revokeCommunityInvite(communityId: string, code: string): Promise<void>;
  /** Makes a role just above everyone, returning its id. */
  createCommunityRole(communityId: string, name: string, color: string | null, permissions: Permission[]): Promise<string>;
  /** Changes a role below your own; null leaves a field, and a colour of "" takes it away. */
  updateCommunityRole(
    communityId: string,
    role: string,
    name: string | null,
    color: string | null,
    listed: boolean | null,
    permissions: Permission[] | null,
  ): Promise<void>;
  deleteCommunityRole(communityId: string, role: string): Promise<void>;
  /** Puts the roles in this order, highest first, without everyone. */
  setCommunityRoleOrder(communityId: string, roles: string[]): Promise<void>;
  /** Gives someone exactly these roles, besides everyone. */
  setCommunityMemberRoles(communityId: string, identity: string, roles: string[]): Promise<void>;
  /** What a role or member may do differently in a channel or category; empty lists remove it. */
  setCommunityOverride(communityId: string, place: string, who: OverrideTarget, allow: Permission[], deny: Permission[]): Promise<void>;
  /** Makes a channel follow its category's permissions again, or keep its own. */
  followCommunityCategory(communityId: string, channel: string, on: boolean): Promise<void>;
  /** Reports a message or a person to the community's moderators. */
  reportCommunity(communityId: string, message: string | null, identity: string | null, reason: string): Promise<void>;
  /** Open reports, newest first, for people who may manage messages. */
  communityReports(communityId: string): Promise<Report[]>;
  closeCommunityReport(communityId: string, report: string): Promise<void>;
  /** Turns someone's microphone off in voice channels, or lets them turn it on again. */
  muteInVoice(communityId: string, identity: string, muted: boolean): Promise<void>;
  /** Moves someone to another voice channel. */
  moveInVoice(communityId: string, identity: string, channelId: string): Promise<void>;
  /** Takes someone out of their voice channel. */
  disconnectFromVoice(communityId: string, identity: string): Promise<void>;
  /** Pairs with a node using the link `selfchat-server pair` shows. */
  pairMailboxServer(link: string): Promise<Mailbox[]>;
  /** Whether selfchat's own mailbox server can be offered: this version knows it. */
  selfchatMailboxAvailable(): Promise<boolean>;
  joinSelfchatMailbox(): Promise<Mailbox[]>;
  removeMailbox(id: string): Promise<Mailbox[]>;
  /** Starts setting up a server with a command to paste: the token for it (the same one until it's used or cancelled). */
  startMailboxSetup(): Promise<MailboxSetup>;
  /** Stops waiting for a server to set up; one started with the token is refused. */
  cancelMailboxSetup(): Promise<void>;
  /** How setting up a server is going. */
  mailboxSetupState(): Promise<MailboxSetupState>;
  /** One of your mailboxes: what it is, how it's reached and what it holds. */
  mailboxDetails(id: string): Promise<MailboxDetails>;
  /** Names one of your mailboxes (null clears it); every device of yours sees it. */
  renameMailbox(id: string, name: string | null): Promise<Mailbox[]>;
  /** Tells one of your mailboxes to forget one of your devices. */
  forgetMailboxDevice(node: string, device: string): Promise<void>;
  /** Sets your status; `until` is milliseconds since the epoch, or null for until you change it. */
  setStatus(status: UserStatus, until: number | null): Promise<Settings>;
  setIdle(idle: boolean): Promise<void>;
  /** The game running on this computer, for friends and communities, and who doesn't see it. */
  /** What to show over the game you're playing, or nothing (Windows). */
  setOverlay(view: OverlayView | null): Promise<void>;
  setGame(game: GameActivity | null, hideFromFriends: boolean, hiddenIn: string[]): Promise<void>;
  /** Seconds since any keyboard or mouse input on the computer, or null if unknown. */
  systemIdleSeconds(): Promise<number | null>;
  /** Whether the computer is locked (Windows; false elsewhere). */
  screenLocked(): Promise<boolean>;
  connectionCheck(): Promise<CheckItem[]>;
  /**
   * New device: shows a code and waits for another device to send the account.
   * With `code` (scanned or typed from the other device), waits under that one.
   */
  startDeviceCode(code?: string): Promise<DeviceCodeStatus>;
  deviceCodeStatus(): Promise<DeviceCodeStatus>;
  cancelDeviceCode(): Promise<void>;
  /** Device with the account: sends it to the new device showing `code`. Returns its name. */
  addDevice(code: string): Promise<string>;
  /** Device with the account: makes a code to show (as a QR code) and waits for a new device to scan it. */
  offerDeviceCode(): Promise<DeviceOfferStatus>;
  deviceOfferStatus(): Promise<DeviceOfferStatus>;
  /** Stops showing the code. */
  cancelDeviceOffer(): Promise<void>;
  listDevices(): Promise<DeviceInfo[]>;
  removeDevice(id: string): Promise<DeviceInfo[]>;
  /** "It was me", for a new device that signed in: none of your devices asks again. */
  confirmDevice(id: string): Promise<DeviceInfo[]>;
  /** Renames one of your devices, on all of them. Empty gives this device back the system's name. */
  renameDevice(id: string, name: string): Promise<DeviceInfo[]>;
  /** How many files in messages are still on their way to this device. */
  filesLeft(): Promise<number>;
  /** Turns the built-in mailbox on or off. */
  setMailbox(on: boolean): Promise<Settings>;
  /** Sets or removes your profile picture (a small data URL). */
  setAvatar(avatar: string | null): Promise<Profile>;
  /** The app lock on this device. */
  appLock(): Promise<AppLock>;
  /** Sets a PIN and turns the app lock on, or turns it off (null). */
  /** While a PIN is set, `current` must be it. */
  setAppLockPin(pin: string | null, current?: string): Promise<AppLock>;
  setAppLockOptions(afterMin: number, hello: boolean, onNetworkChange: boolean): Promise<AppLock>;
  checkAppLockPin(pin: string): Promise<boolean>;
  /** What this computer's own unlock is called ("Windows Hello", "Touch ID", ...), or null when it has none the app lock can use. */
  systemUnlock(): Promise<string | null>;
  /** Asks the computer's own unlock. True when it's you. */
  systemUnlockVerify(): Promise<boolean>;
  /** Sets or removes your profile banner: `color:#rrggbb`, `gradient:#a,#b,angle` or a picture. */
  setBanner(banner: string | null): Promise<Profile>;
  /** The wallpapers you've set, for chats and the home screen ("home"). */
  wallpapers(): Promise<PlacedWallpaper[]>;
  setWallpaper(place: string, wallpaper: Wallpaper | null): Promise<void>;
  /** Your name colour, `#rrggbb`, or null for the usual text colour. */
  setNameColor(color: string | null): Promise<Profile>;
  /** Sets your "About me" ("" clears it). */
  setAbout(about: string): Promise<Profile>;
  /** Sets your custom status, or clears it (null). */
  setCustomStatus(status: CustomStatus | null): Promise<Profile>;
  /** Tells the chat you're typing, or stopped. */
  setTyping(chatId: string, typing: boolean): Promise<void>;
  /** Names of the friends typing in a chat right now. */
  typingIn(chatId: string): Promise<string[]>;
  /** Calls a chat: the friend in a direct chat, or everyone in a group. Rings all their devices. Fails when none rang. */
  startCall(chatId: string): Promise<CallInfo>;
  /** Joins the group call going on in a group (whether or not you were rung). Fails when it's over or full. */
  joinCall(chatId: string): Promise<CallInfo>;
  /** Answers the call ringing this device. */
  answerCall(): Promise<void>;
  /** Declines the call ringing this device. */
  declineCall(): Promise<void>;
  /** Ends the call, stops your call ringing, or declines one ringing you. */
  hangUp(): Promise<void>;
  /** Turns your microphone on or off for the call. */
  setMicrophone(on: boolean): Promise<void>;
  /** Stops you hearing the call, and turns your microphone off; or undoes it. */
  setDeafened(on: boolean): Promise<void>;
  /** Turns your camera, or sharing your screen, on or off in the call. */
  setGameActivity(channel: string, game: GameActivity | null): Promise<void>;
  setCallVideo(video: CallVideo, on: boolean): Promise<void>;
  /** One encoded frame of yours for the call (see lib/video-frame.ts): whether to make a keyframe next, and whether it was skipped. */
  sendVideoFrame(bytes: Uint8Array): Promise<{ keyframe: boolean; skipped: boolean }>;
  /** The codec families this device can decode, to tell the others in calls. */
  setVideoDecodes(codecs: string[]): Promise<void>;
  /** Asks someone in the call for a keyframe of their camera or screen, when theirs can't be decoded without one. */
  askForKeyframe(identity: string, video: CallVideo): Promise<void>;
  /** Frames from the call, each with who sent it, until the returned function is called. */
  watchVideo(onFrame: (bytes: Uint8Array) => void): Promise<() => void>;
  /** The call on this device right now, if any. */
  currentCall(): Promise<CallInfo | null>;
  /** Your microphone and sound: the call's, or what the next call starts with. Set them with `setMicrophone` and `setDeafened`, in a call or not. */
  callSwitches(): Promise<CallSwitches>;
  /** How messages reach the others in a chat right now: directly or through a relay. Null when no connection is open. */
  chatPath(chatId: string): Promise<ChatPath | null>;
  /** The microphones and speakers there are, and which ones calls use. */
  callDevices(): Promise<CallDevices>;
  /** Picks the microphone or speaker calls use (null: the system's). A call that's on switches straight away. */
  setCallDevice(kind: CallDeviceKind, id: string | null): Promise<CallDevices>;
  /** How loud your microphone is sent, or calls play, in percent (100 as it comes, up to 200). */
  setCallVolume(kind: CallDeviceKind, percent: number): Promise<void>;
  /** The numbers behind the call that's on, for Call details. Null before it starts. */
  callStats(): Promise<CallStats | null>;
  /** Who's talking in the call right now. */
  callLevels(): Promise<CallLevels | null>;
  /** Holds your push to talk key, or lets it go. */
  setTalking(held: boolean): Promise<void>;
  /** Makes your push to talk key work while selfchat isn't in front (null stops it). Computers only. */
  setTalkKeyAnywhere(key: TalkKey | null): Promise<void>;
  /** Your push to talk key held (true) or let go while it works anywhere. Returns a function that stops listening. */
  onTalkKey(cb: (held: boolean) => void): () => void;
  /** selfchat links opened from outside the app (a browser, another app), including the one that started it. Returns a function that stops listening. */
  onLinksOpened(cb: (links: string[]) => void): () => void;
  /** How you talk on calls on this computer, and what's done to your microphone's sound. */
  voiceSettings(): Promise<VoiceSettings>;
  /** Changes how you talk. A call that's on follows at once. */
  setVoiceSettings(settings: VoiceSettings): Promise<void>;
  /**
   * The screens and app windows you could share, with thumbnails, for
   * selfchat's own picker. `null` where selfchat can't list them yet: the
   * system's own picker asks instead.
   */
  captureSources(): Promise<CaptureSource[] | null>;
  /** One of `captureSources` as a live video stream, at up to `maxHeight` lines (0: as it is) and `maxFps`. */
  captureSource(id: string, maxHeight: number, maxFps: number): Promise<MediaStream>;
  /** Your camera for video calls on this device, and how much video to send. */
  videoSettings(): Promise<VideoSettings>;
  setVideoSettings(settings: VideoSettings): Promise<void>;
  /** How loud you play people you changed in group calls, by identity, in percent. */
  personVolumes(): Promise<Record<string, number>>;
  /** Sets how loud one person plays in group calls, in percent (up to 200). */
  setPersonVolume(identity: string, percent: number): Promise<void>;
  /** Starts testing the microphone, playing you back with `hear`. Not during a call. */
  startMicTest(hear: boolean): Promise<void>;
  /** Plays your voice back during a microphone test, or stops. */
  setMicTestHear(hear: boolean): Promise<void>;
  /** The microphone test's level; null when none is running. A test nobody asks about stops by itself. */
  micTestLevels(): Promise<MicTestLevels | null>;
  stopMicTest(): Promise<void>;
  /** Calls `cb` whenever the core says something changed. Returns an unsubscribe. */
  onEvent(cb: (event: CoreEvent) => void): () => void;
  /**
   * Puts your recovery words on the clipboard, out of its history where the
   * system has one, and takes them off again after a minute.
   */
  copyRecoveryWords(): Promise<void>;
  /** Whether this text has most of your recovery words in it. Checked on this device. */
  givesAwayWords(text: string): Promise<boolean>;
  /** Asks where to save, then writes the words. False if cancelled. */
  saveRecoveryWordsAs(): Promise<boolean>;
  /** Asks where to save, then writes an encrypted backup. False if cancelled. */
  exportBackupAs(): Promise<boolean>;
  /** Lets the user pick a backup file. Null if cancelled. */
  pickBackupFile(): Promise<string | null>;
}

export const AVATAR_COLORS = [
  "#c8f542",
  "#42d6f5",
  "#f5a742",
  "#b98cff",
  "#ff7aa8",
  "#5cf2a6",
  "#f5e642",
  "#7aa2ff",
] as const;

/** A colour from the palette at random, so new profiles don't all look the same. */
export function randomAvatarColor(): string {
  return AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]!;
}

/** The real core in the desktop app; sample data in the browser, and in `pnpm demo`. */
/** A screen or an app's window you could share. */
export type CaptureSource = {
  id: string;
  /** A whole screen, one app's window, or a video device such as a capture card. */
  kind: "screen" | "window" | "device";
  /** The screen's name ("Screen 1"), the window's title, or the device's name. */
  name: string;
  /** The app a window belongs to. */
  app: string | null;
  width: number;
  height: number;
  /** The main screen. */
  primary: boolean;
  /** A small picture of it now, as a data URL. Devices have none until shared. */
  thumbnail: string | null;
  /** The app's icon, as a data URL, for a window. */
  icon: string | null;
};

export const api: CoreApi = isTauri() && import.meta.env.VITE_SELFCHAT_DEMO !== "1" ? tauriApi : mockApi;
