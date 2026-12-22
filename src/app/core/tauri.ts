import { Channel, invoke } from "@tauri-apps/api/core";
import { toBase64 } from "../lib/base64";
import { isAndroid } from "../lib/platform";
import { schemeUrl } from "../lib/scheme-url";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands, type CommandError, type CoreEvent, type Result } from "./bindings";
import type { CoreApi } from "./api";
import { CoreError } from "./errors";
import { nativeCapture, nativeSources } from "./native-capture";

async function un<T>(p: Promise<Result<T, CommandError>>): Promise<T> {
  const r = await p;
  if (r.status === "ok") return r.data;
  throw new CoreError(r.error.message);
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export const tauriApi: CoreApi = {
  kind: "tauri",
  getState: () => un(commands.getState()),
  createAccount: (name, color) => un(commands.createAccount(name, color)),
  restoreAccount: (words, name, color, backupPath) =>
    un(commands.restoreAccount(words, name, color, backupPath)),
  recoveryWords: () => un(commands.recoveryWords()),
  confirmRecoverySaved: () => un(commands.confirmRecoverySaved()),
  updateProfile: (name, color) => un(commands.updateProfile(name, color)),
  updateSettings: (s) => un(commands.updateSettings(s)),
  friendLink: () => un(commands.friendLink()),
  resetFriendLink: () => un(commands.resetFriendLink()),
  addFriend: (link) => un(commands.addFriend(link)),
  listContacts: () => un(commands.listContacts()),
  listChats: () => un(commands.listChats()),
  listMessages: (chatId, before, limit) => un(commands.listMessages(chatId, before, limit)),
  sendMessage: (chatId, body, options) => un(commands.sendMessage(chatId, body, options ?? { replyTo: null, mentions: [], files: [] })),
  editMessage: (id, body, mentions) => un(commands.editMessage(id, body, mentions)),
  pinMessage: async (id, on) => {
    await un(commands.pinMessage(id, on));
  },
  pinnedMessages: (chatId) => un(commands.pinnedMessages(chatId)),
  react: async (id, emoji, on) => {
    await un(commands.react(id, emoji, on));
  },
  forwardMessage: (id, to) => un(commands.forwardMessage(id, to)),
  messageInfo: (id) => un(commands.messageInfo(id)),
  linkPreview: (url) => un(commands.linkPreview(url)),
  downloadLinkVideo: (url) => un(commands.downloadLinkVideo(url)),
  setEmbed: async (id, embed) => {
    await un(commands.setEmbed(id, embed));
  },
  attachmentUrl: (messageId, attachmentId) => {
    const path = `${encodeURIComponent(messageId)}/${encodeURIComponent(attachmentId)}`;
    return schemeUrl("attachment", path);
  },
  async saveAttachmentAs(messageId, attachmentId, name) {
    const path = await un(commands.pickSavePath({ kind: "attachment", name }));
    if (!path) return false;
    await un(commands.saveAttachment(messageId, attachmentId, path));
    return true;
  },
  downloadAttachment: async (id) => {
    await un(commands.downloadAttachment(id));
  },
  stageFiles: (paths) => un(commands.stageFiles(paths)),
  backupStorages: () => un(commands.backupStorages()),
  backUpNow: async (storage) => {
    await un(commands.backUpNow(storage));
  },
  testBackupStorage: async (location, keys) => {
    await un(commands.testBackupStorage(location, keys));
  },
  addBackupStorage: (location, keys, schedule, keep) => un(commands.addBackupStorage(location, keys, schedule, keep)),
  setBackupSchedule: async (id, schedule, keep) => {
    await un(commands.setBackupSchedule(id, schedule, keep));
  },
  setBackupKeys: async (id, keys) => {
    await un(commands.setBackupKeys(id, keys));
  },
  removeBackupStorage: async (id) => {
    await un(commands.removeBackupStorage(id));
  },
  startBackupSignIn: (kind, client, storage) => un(commands.startBackupSignIn(kind, client, storage)),
  openSignInPage: (url) => openUrl(url),
  finishBackupSignIn: async (signIn) => {
    await un(commands.finishBackupSignIn(signIn));
  },
  cancelBackupSignIn: async (signIn) => {
    await un(commands.cancelBackupSignIn(signIn));
  },
  addSignedInStorage: (signIn, schedule, keep) => un(commands.addSignedInStorage(signIn, schedule, keep)),
  disconnectBackupStorage: async (id) => {
    await un(commands.disconnectBackupStorage(id));
  },
  findSignedInBackups: (words, signIn) => un(commands.findSignedInBackups(words, signIn)),
  restoreFromSignedIn: (words, signIn, backup) => un(commands.restoreFromSignedIn(words, signIn, backup)),
  findStorageBackups: (words, location, keys) => un(commands.findStorageBackups(words, location, keys)),
  restoreFromStorage: (words, location, keys, backup) => un(commands.restoreFromStorage(words, location, keys, backup)),
  restoreFromMailbox: (words) => un(commands.restoreFromMailbox(words)),
  setCommunityEmbed: async (communityId, messageId, embed) => {
    await un(commands.setCommunityEmbed(communityId, messageId, embed));
  },
  copyRecoveryWords: async () => {
    await un(commands.copyRecoveryWords());
  },
  givesAwayWords: (text) => un(commands.givesAwayWords(text)),
  replaceRecoveryWords: (keep) => un(commands.replaceRecoveryWords(keep)),
  friendRecovery: () => un(commands.friendRecovery()),
  setFriendRecovery: (friends, needed) => un(commands.setFriendRecovery(friends, needed)),
  turnOffFriendRecovery: () => un(commands.turnOffFriendRecovery()),
  heldShares: () => un(commands.heldShares()),
  checkHelpLink: (link) => un(commands.checkHelpLink(link)),
  helpFriend: (link, account) => un(commands.helpFriend(link, account)).then(() => {}),
  startHelp: () => un(commands.startHelp()),
  helpStatus: () => commands.helpStatus(),
  helpWords: () => commands.helpWords(),
  stopHelp: () => commands.stopHelp(),
  localFileUrl: (token) =>
    schemeUrl("localfile", token),
  storageInfo: () => un(commands.storageInfo()),
  clearReceivedFiles: () => un(commands.clearReceivedFiles()),
  removeFiles: (ids) => un(commands.removeFiles(ids)),
  fileCleanup: () => un(commands.fileCleanup()),
  setFileCleanup: (days, min) => un(commands.setFileCleanup(days, min)),
  removeFromThisDevice: () => un(commands.removeFromThisDevice()).then(() => {}),
  gifStatus: () => un(commands.gifStatus()),
  setOwnGifRelay: async (address) => {
    await un(commands.setOwnGifRelay(address));
  },
  gifRelayVersion: () => un(commands.gifRelayVersion()),
  gifKeyServices: () => un(commands.gifKeyServices()),
  setGifKey: async (service, key) => {
    await un(commands.setGifKey(service, key));
  },
  removeGifKey: async (service) => {
    await un(commands.removeGifKey(service));
  },
  gifFavorites: () => un(commands.gifFavorites()),
  addGifFavorite: async (gif, data) => {
    await un(commands.addGifFavorite(gif, data));
  },
  removeGifFavorite: async (id) => {
    await un(commands.removeGifFavorite(id));
  },
  gifFavoriteData: (id) => un(commands.gifFavoriteData(id)),
  shareMailboxGifs: (id, on) => un(commands.shareMailboxGifs(id, on)).then(() => {}),
  mailboxCopies: (id) => un(commands.mailboxCopies(id)),
  setMailboxCopies: (id, on) => un(commands.setMailboxCopies(id, on)).then(() => {}),
  gifSearch: (query, page) => un(commands.gifSearch(query, page)),
  gifData: (id, preview) => un(commands.gifData(id, preview)),
  gifUrl: (kind, id) => {
    const path = `${kind}/${encodeURIComponent(id)}`;
    // WebView2 serves custom schemes as http://<scheme>.localhost.
    return schemeUrl("gif", path);
  },
  async pickFiles() {
    return un(commands.pickOpenPaths(false));
  },
  onFileDrop(cb) {
    const unlisten = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") cb({ type: "over" });
      else if (p.type === "leave") cb({ type: "leave" });
      else if (p.type === "drop") cb({ type: "drop", paths: p.paths });
    });
    return () => {
      void unlisten.then((f) => f());
    };
  },
  removeFriend: (identity) => un(commands.removeFriend(identity)),
  befriend: (identity) => un(commands.befriend(identity)),
  meetMember: (identity, name, friend) => un(commands.meetMember(identity, name, friend)),
  block: async (identity) => {
    await un(commands.block(identity));
  },
  unblock: async (identity) => {
    await un(commands.unblock(identity));
  },
  blockedPeople: () => un(commands.blockedPeople()),
  ignorePerson: async (identity, on) => {
    await un(commands.ignorePerson(identity, on));
  },
  ignoredPeople: () => un(commands.ignoredPeople()),
  approveRequest: (identity) => un(commands.approveRequest(identity)),
  friendCode: (fresh) => un(commands.friendCode(fresh)),
  startAtLogin: () => un(commands.startAtLogin()),
  setStartAtLogin: (on) => un(commands.setStartAtLogin(on)),
  findFriendCode: (code) => un(commands.findFriendCode(code)),
  useFriendCode: async (code) => {
    await un(commands.useFriendCode(code));
  },
  declineRequest: async (identity) => {
    await un(commands.declineRequest(identity));
  },
  declineAllRequests: async () => {
    await un(commands.declineAllRequests());
  },
  acceptInvite: (chatId) => un(commands.acceptInvite(chatId)),
  declineInvite: async (chatId, block) => {
    await un(commands.declineInvite(chatId, block));
  },
  resendMessage: async (id) => {
    await un(commands.resendMessage(id));
  },
  setGroupGrant: (chatId, grant) => un(commands.setGroupGrant(chatId, grant)),
  markRead: async (chatId) => {
    await un(commands.markRead(chatId));
  },
  markUnread: async (chatId, messageId) => {
    await un(commands.markUnread(chatId, messageId));
  },
  closeChat: async (chatId, closed) => {
    await un(commands.closeChat(chatId, closed));
  },
  mailboxOffers: () => un(commands.mailboxOffers()),
  answerMailboxOffer: async (offerId, accept) => {
    await un(commands.answerMailboxOffer(offerId, accept));
  },
  stopFriendHoldingMine: async (identity) => {
    await un(commands.stopFriendHoldingMine(identity));
  },
  syncMailboxOffers: async () => {
    await un(commands.syncMailboxOffers());
  },
  clearHeldFor: async (identity) => {
    await un(commands.clearHeldFor(identity));
  },
  heldFor: () => un(commands.heldFor()),
  searchMessages: (query, filter) => un(commands.searchMessages(query, filter)),
  deleteMessage: async (messageId, forEveryone) => {
    await un(commands.deleteMessage(messageId, forEveryone));
  },
  muteChat: async (chatId, until) => {
    await un(commands.muteChat(chatId, until));
  },
  requestAttention: async () => {
    await un(commands.requestAttention());
  },
  showWindow: async () => {
    await un(commands.showWindow());
  },
  setUnreadBadge: async (count) => {
    await un(commands.setUnreadBadge(count));
  },
  clearChat: async (chatId, before) => {
    await un(commands.clearChat(chatId, before));
  },
  createGroupChat: (title, members) => un(commands.createGroupChat(title, members)),
  addToGroup: (chatId, identity) => un(commands.addToGroup(chatId, identity)),
  removeFromGroup: (chatId, identity) => un(commands.removeFromGroup(chatId, identity)),
  transferGroup: (chatId, identity) => un(commands.transferGroup(chatId, identity)),
  deleteGroup: async (chatId) => {
    await un(commands.deleteGroup(chatId));
  },
  leaveGroup: async (chatId) => {
    await un(commands.leaveGroup(chatId));
  },
  forgetGroup: async (chatId) => {
    await un(commands.forgetGroup(chatId));
  },
  renameGroup: (chatId, title) => un(commands.renameGroup(chatId, title)),
  networkStatus: () => un(commands.networkStatus()),
  listMailboxes: () => un(commands.listMailboxes()),
  listCommunities: () => un(commands.listCommunities()),
  requestCommunities: () => un(commands.requestCommunities()).then(() => {}),
  networkChanged: () => un(commands.networkChanged()).then(() => {}),
  getCommunity: (id) => un(commands.getCommunity(id)),
  previewCommunityInvite: (link) => un(commands.previewCommunityInvite(link)),
  joinCommunity: (link) => un(commands.joinCommunity(link)),
  createCommunity: (ownerLink, name) => un(commands.createCommunity(ownerLink, name)),
  leaveCommunity: async (id) => {
    await un(commands.leaveCommunity(id));
  },
  communityMessages: (communityId, channelId, before) => un(commands.communityMessages(communityId, channelId, before)),
  searchCommunity: (communityId, words, filter, olderThan) => un(commands.searchCommunity(communityId, words, filter, olderThan)),
  addCommunityEmoji: async (communityId, name, picture) => {
    await un(commands.addCommunityEmoji(communityId, name, picture));
  },
  renameCommunityEmoji: async (communityId, emojiId, name) => {
    await un(commands.renameCommunityEmoji(communityId, emojiId, name));
  },
  removeCommunityEmoji: async (communityId, emojiId) => {
    await un(commands.removeCommunityEmoji(communityId, emojiId));
  },
  sendCommunityMessage: (communityId, channelId, text, nonce, replyTo, files, mentions) =>
    un(commands.sendCommunityMessage(communityId, channelId, text, nonce, replyTo, files, mentions)),
  pinCommunityMessage: async (communityId, messageId, on) => {
    await un(commands.pinCommunityMessage(communityId, messageId, on));
  },
  communityPins: (communityId, channelId) => un(commands.communityPins(communityId, channelId)),
  editCommunityMessage: async (communityId, messageId, text) => {
    await un(commands.editCommunityMessage(communityId, messageId, text));
  },
  resendCommunityMessage: (channelId, nonce) => un(commands.resendCommunityMessage(channelId, nonce)),
  deleteWaitingMessage: async (communityId, channelId, nonce) => {
    await un(commands.deleteWaitingMessage(communityId, channelId, nonce));
  },
  deleteCommunityMessage: async (communityId, messageId) => {
    await un(commands.deleteCommunityMessage(communityId, messageId));
  },
  reactCommunityMessage: async (communityId, messageId, emoji, on) => {
    await un(commands.reactCommunityMessage(communityId, messageId, emoji, on));
  },
  communityTyping: async (communityId, channelId) => {
    await un(commands.communityTyping(communityId, channelId));
  },
  createCommunityChannel: (communityId, name, voice, categoryId, roles) => un(commands.createCommunityChannel(communityId, name, voice, categoryId, roles)),
  joinVoiceChannel: (communityId, channelId, name) => un(commands.joinVoiceChannel(communityId, channelId, name)),
  createCommunityCategory: (communityId, name) => un(commands.createCommunityCategory(communityId, name)),
  setCommunityLayout: async (communityId, loose, categories) => {
    await un(commands.setCommunityLayout(communityId, loose, categories));
  },
  createCommunityInvite: (communityId, maxUses, expiresAt) => un(commands.createCommunityInvite(communityId, maxUses, expiresAt)),
  communityInvites: (communityId) => un(commands.communityInvites(communityId)),
  communityServerStatus: (communityId) => un(commands.communityServerStatus(communityId)),
  setCommunityPicture: async (communityId, kind, picture) => {
    await un(commands.setCommunityPicture(communityId, kind, picture));
  },
  removeCommunityPicture: async (communityId, kind) => {
    await un(commands.removeCommunityPicture(communityId, kind));
  },
  deleteCommunity: async (communityId) => {
    await un(commands.deleteCommunity(communityId));
  },
  communityBans: (communityId) => un(commands.communityBans(communityId)),
  liftCommunityBan: async (communityId, identity) => {
    await un(commands.liftCommunityBan(communityId, identity));
  },
  communityModeratorLog: (communityId, before) => un(commands.communityModeratorLog(communityId, before)),
  updateCommunityChannel: async (communityId, channelId, name, topic, voiceLimit) => {
    await un(commands.updateCommunityChannel(communityId, channelId, name, topic, voiceLimit));
  },
  deleteCommunityChannel: async (communityId, channelId) => {
    await un(commands.deleteCommunityChannel(communityId, channelId));
  },
  renameCommunityCategory: async (communityId, categoryId, name) => {
    await un(commands.renameCommunityCategory(communityId, categoryId, name));
  },
  setCommunityChannelLimit: async (communityId, channelId, value, voice) => {
    await un(commands.setCommunityChannelLimit(communityId, channelId, value, voice));
  },
  deleteCommunityCategory: async (communityId, categoryId, channels) => {
    await un(commands.deleteCommunityCategory(communityId, categoryId, channels));
  },
  updateCommunity: async (communityId, name, description) => {
    await un(commands.updateCommunity(communityId, name, description));
  },
  removeCommunityMember: async (communityId, identity, ban) => {
    await un(commands.removeCommunityMember(communityId, identity, ban));
  },
  revokeCommunityInvite: async (communityId, code) => {
    await un(commands.revokeCommunityInvite(communityId, code));
  },
  createCommunityRole: (communityId, name, color, permissions) => un(commands.createCommunityRole(communityId, name, color, permissions)),
  updateCommunityRole: async (communityId, role, name, color, listed, permissions) => {
    await un(commands.updateCommunityRole(communityId, role, name, color, listed, permissions));
  },
  deleteCommunityRole: async (communityId, role) => {
    await un(commands.deleteCommunityRole(communityId, role));
  },
  setCommunityRoleOrder: async (communityId, roles) => {
    await un(commands.setCommunityRoleOrder(communityId, roles));
  },
  setCommunityMemberRoles: async (communityId, identity, roles) => {
    await un(commands.setCommunityMemberRoles(communityId, identity, roles));
  },
  setCommunityOverride: async (communityId, place, who, allow, deny) => {
    await un(commands.setCommunityOverride(communityId, place, who, allow, deny));
  },
  followCommunityCategory: async (communityId, channel, on) => {
    await un(commands.followCommunityCategory(communityId, channel, on));
  },
  reportCommunity: async (communityId, message, identity, reason) => {
    await un(commands.reportCommunity(communityId, message, identity, reason));
  },
  communityReports: (communityId) => un(commands.communityReports(communityId)),
  closeCommunityReport: async (communityId, report) => {
    await un(commands.closeCommunityReport(communityId, report));
  },
  muteInVoice: async (communityId, identity, muted) => {
    await un(commands.muteInVoice(communityId, identity, muted));
  },
  moveInVoice: async (communityId, identity, channelId) => {
    await un(commands.moveInVoice(communityId, identity, channelId));
  },
  disconnectFromVoice: async (communityId, identity) => {
    await un(commands.disconnectFromVoice(communityId, identity));
  },
  pairMailboxServer: (link) => un(commands.pairMailboxServer(link)),
  selfchatMailboxAvailable: () => un(commands.selfchatMailboxAvailable()),
  joinSelfchatMailbox: () => un(commands.joinSelfchatMailbox()),
  removeMailbox: (id) => un(commands.removeMailbox(id)),
  startMailboxSetup: () => un(commands.startMailboxSetup()),
  cancelMailboxSetup: async () => {
    await un(commands.cancelMailboxSetup());
  },
  mailboxSetupState: () => un(commands.mailboxSetupState()),
  mailboxDetails: (id) => un(commands.mailboxDetails(id)),
  renameMailbox: (id, name) => un(commands.renameMailbox(id, name)),
  forgetMailboxDevice: async (node, device) => {
    await un(commands.forgetMailboxDevice(node, device));
  },
  setStatus: (status, until) => un(commands.setStatus(status, until)),
  systemIdleSeconds: () => commands.systemIdleSeconds(),
  screenLocked: () => commands.screenLocked(),
  setIdle: async (idle) => {
    await un(commands.setIdle(idle));
  },
  setOverlay: async (view) => {
    await commands.setOverlay(view);
  },
  setGame: async (game, hideFromFriends, hiddenIn) => {
    await un(commands.setGame(game, hideFromFriends, hiddenIn));
  },
  connectionCheck: () => un(commands.connectionCheck()),
  startDeviceCode: (code) => un(commands.startDeviceCode(code ?? null)),
  deviceCodeStatus: () => un(commands.deviceCodeStatus()),
  cancelDeviceCode: async () => {
    await un(commands.cancelDeviceCode());
  },
  addDevice: (code) => un(commands.addDevice(code)),
  offerDeviceCode: () => un(commands.offerDeviceCode()),
  deviceOfferStatus: () => un(commands.deviceOfferStatus()),
  cancelDeviceOffer: async () => {
    await un(commands.cancelDeviceOffer());
  },
  listDevices: () => un(commands.listDevices()),
  removeDevice: (id) => un(commands.removeDevice(id)),
  confirmDevice: (id) => un(commands.confirmDevice(id)),
  renameDevice: (id, name) => un(commands.renameDevice(id, name)),
  filesLeft: () => un(commands.filesLeft()),
  setMailbox: (on) => un(commands.setMailbox(on)),
  setAvatar: (avatar) => un(commands.setAvatar(avatar)),
  appLock: () => un(commands.appLock()),
  setAppLockPin: (pin, current) => un(commands.setAppLockPin(pin, current ?? null)),
  setAppLockOptions: (afterMin, hello, onNetworkChange) => un(commands.setAppLockOptions(afterMin, hello, onNetworkChange)),
  checkAppLockPin: (pin) => un(commands.checkAppLockPin(pin)),
  systemUnlock: () => commands.systemUnlock(),
  systemUnlockVerify: () => commands.systemUnlockVerify(),
  setBanner: (banner) => un(commands.setBanner(banner)),
  wallpapers: () => un(commands.wallpapers()),
  setWallpaper: async (place, wallpaper) => {
    await un(commands.setWallpaper(place, wallpaper));
  },
  setNameColor: (color) => un(commands.setNameColor(color)),
  setAbout: (about) => un(commands.setAbout(about)),
  setCustomStatus: (status) => un(commands.setCustomStatus(status)),
  setTyping: async (chatId, typing) => {
    await un(commands.setTyping(chatId, typing));
  },
  typingIn: (chatId) => un(commands.typingIn(chatId)),
  startCall: (chatId) => un(commands.startCall(chatId)),
  joinCall: (chatId) => un(commands.joinCall(chatId)),
  answerCall: async () => {
    await un(commands.answerCall());
  },
  declineCall: async () => {
    await un(commands.declineCall());
  },
  hangUp: async () => {
    await un(commands.hangUp());
  },
  setMicrophone: async (on) => {
    await un(commands.setMicrophone(on));
  },
  setDeafened: async (on) => {
    await un(commands.setDeafened(on));
  },
  setGameActivity: async (channel, game) => {
    await un(commands.setGameActivity(channel, game));
  },
  setCallVideo: async (video, on) => {
    await un(commands.setCallVideo(video, on));
  },
  // Raw bytes both ways: these two aren't typed commands (src-tauri/src/video.rs).
  // Android's web view can't hand raw bytes to the app (src-tauri/src/video.rs).
  sendVideoFrame: (bytes) => invoke<{ keyframe: boolean; skipped: boolean }>("send_video", isAndroid ? { frame: toBase64(bytes) } : bytes),
  setVideoDecodes: async (codecs) => {
    await un(commands.setVideoDecodes(codecs));
  },
  askForKeyframe: async (identity, video) => {
    await un(commands.askForKeyframe(identity, video));
  },
  watchVideo: async (onFrame) => {
    let on = true;
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (m) => on && onFrame(new Uint8Array(m));
    await invoke("watch_video", { channel });
    return () => {
      on = false;
    };
  },
  currentCall: () => commands.currentCall(),
  callSwitches: () => commands.callSwitches(),
  chatPath: (chatId) => un(commands.chatPath(chatId)),
  callDevices: () => un(commands.callDevices()),
  setCallDevice: (kind, id) => un(commands.setCallDevice(kind, id)),
  setCallVolume: async (kind, percent) => {
    await un(commands.setCallVolume(kind, percent));
  },
  callStats: () => commands.callStats(),
  callLevels: () => commands.callLevels(),
  setTalking: async (held) => {
    await un(commands.setTalking(held));
  },
  setTalkKeyAnywhere: async (key) => {
    await un(commands.setTalkKeyAnywhere(key));
  },
  onTalkKey(cb) {
    const unlisten = listen<boolean>("talk-key", (e) => cb(e.payload));
    return () => {
      void unlisten.then((f) => f());
    };
  },
  // Links wait in the app until taken: take any there now (the one that
  // started selfchat), then each time another is opened.
  onLinksOpened(cb) {
    const take = () =>
      void commands.takeOpenedLinks().then((links) => {
        if (links.length) cb(links);
      });
    const unlisten = listen("link-opened", take);
    take();
    return () => {
      void unlisten.then((f) => f());
    };
  },
  voiceSettings: () => un(commands.voiceSettings()),
  // Listed and captured natively where the app can (Windows); elsewhere
  // null, and the system's own picker asks what to share.
  captureSources: () => nativeSources(),
  captureSource: (id, maxHeight, maxFps) => nativeCapture(id, maxHeight, maxFps),
  videoSettings: () => un(commands.videoSettings()),
  setVideoSettings: async (settings) => {
    await un(commands.setVideoSettings(settings));
  },
  setVoiceSettings: async (settings) => {
    await un(commands.setVoiceSettings(settings));
  },
  personVolumes: async () => (await un(commands.personVolumes())) as Record<string, number>,
  setPersonVolume: async (identity, percent) => {
    await un(commands.setPersonVolume(identity, percent));
  },
  startMicTest: async (hear) => {
    await un(commands.startMicTest(hear));
  },
  setMicTestHear: async (hear) => {
    await un(commands.setMicTestHear(hear));
  },
  micTestLevels: () => commands.micTestLevels(),
  stopMicTest: async () => {
    await commands.stopMicTest();
  },

  onEvent(cb) {
    const unlisten = listen<CoreEvent>("core", (e) => cb(e.payload));
    return () => {
      void unlisten.then((f) => f());
    };
  },

  async saveRecoveryWordsAs() {
    const path = await un(commands.pickSavePath({ kind: "recoveryWords" }));
    if (!path) return false;
    await un(commands.saveRecoveryWords(path));
    return true;
  },

  async exportBackupAs() {
    const path = await un(commands.pickSavePath({ kind: "backup", today: today() }));
    if (!path) return false;
    await un(commands.exportBackup(path));
    return true;
  },

  async pickBackupFile() {
    const [path] = await un(commands.pickOpenPaths(true));
    return path ?? null;
  },
};
