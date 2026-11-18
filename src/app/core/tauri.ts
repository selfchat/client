import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { commands, type CommandError, type CoreEvent, type Result } from "./bindings";
import type { CoreApi } from "./api";
import { CoreError } from "./errors";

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
  addFriend: (link) => un(commands.addFriend(link)),
  listContacts: () => un(commands.listContacts()),
  listChats: () => un(commands.listChats()),
  listMessages: (chatId, before, limit) => un(commands.listMessages(chatId, before, limit)),
  sendMessage: (chatId, body) => un(commands.sendMessage(chatId, body)),
  markRead: async (chatId) => {
    await un(commands.markRead(chatId));
  },
  createGroupChat: (title, members) => un(commands.createGroupChat(title, members)),
  addToGroup: (chatId, identity) => un(commands.addToGroup(chatId, identity)),
  removeFromGroup: (chatId, identity) => un(commands.removeFromGroup(chatId, identity)),
  renameGroup: (chatId, title) => un(commands.renameGroup(chatId, title)),
  networkStatus: () => un(commands.networkStatus()),
  listPersonalNodes: () => un(commands.listPersonalNodes()),
  pairPersonalNode: (link) => un(commands.pairPersonalNode(link)),
  removePersonalNode: (id) => un(commands.removePersonalNode(id)),
  setStatus: (status, until) => un(commands.setStatus(status, until)),
  setIdle: async (idle) => {
    await un(commands.setIdle(idle));
  },
  connectionCheck: () => un(commands.connectionCheck()),
  startLink: () => un(commands.startLink()),
  linkStatus: () => un(commands.linkStatus()),
  cancelLink: async () => {
    await un(commands.cancelLink());
  },
  linkDevice: (code) => un(commands.linkDevice(code)),
  listDevices: () => un(commands.listDevices()),
  removeDevice: (id) => un(commands.removeDevice(id)),
  setMailbox: (on) => un(commands.setMailbox(on)),
  setAvatar: (avatar) => un(commands.setAvatar(avatar)),
  setTyping: async (chatId, typing) => {
    await un(commands.setTyping(chatId, typing));
  },
  typingIn: (chatId) => un(commands.typingIn(chatId)),

  onEvent(cb) {
    const unlisten = listen<CoreEvent>("core", (e) => cb(e.payload));
    return () => {
      void unlisten.then((f) => f());
    };
  },

  async saveRecoveryWordsAs() {
    const path = await save({
      title: "Save your recovery words",
      defaultPath: "selfchat-recovery-words.txt",
      filters: [{ name: "Text", extensions: ["txt"] }],
    });
    if (!path) return false;
    await un(commands.saveRecoveryWords(path));
    return true;
  },

  async exportBackupAs() {
    const path = await save({
      title: "Save a backup",
      defaultPath: `selfchat-backup-${today()}.selfchat`,
      filters: [{ name: "selfchat backup", extensions: ["selfchat"] }],
    });
    if (!path) return false;
    await un(commands.exportBackup(path));
    return true;
  },

  async pickBackupFile() {
    const path = await open({
      title: "Choose a backup file",
      multiple: false,
      directory: false,
      filters: [{ name: "selfchat backup", extensions: ["selfchat"] }],
    });
    return typeof path === "string" ? path : null;
  },
};
