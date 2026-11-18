import { isTauri } from "@tauri-apps/api/core";
import type {
  AppState,
  ChatSummary,
  CheckItem,
  Contact,
  Message,
  NewAccount,
  Profile,
  Settings,
} from "./bindings";
import { mockApi } from "./mock";
import { tauriApi } from "./tauri";

export type {
  AppState,
  ChatSummary,
  CheckItem,
  CheckState,
  Contact,
  Message,
  MessageStatus,
  NewAccount,
  Profile,
  Settings,
  Theme,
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
  friendLink(): Promise<string>;
  addFriend(link: string): Promise<ChatSummary>;
  listContacts(): Promise<Contact[]>;
  listChats(): Promise<ChatSummary[]>;
  listMessages(chatId: string, before: number | null, limit: number): Promise<Message[]>;
  sendMessage(chatId: string, body: string): Promise<Message>;
  markRead(chatId: string): Promise<void>;
  connectionCheck(): Promise<CheckItem[]>;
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

export const api: CoreApi = isTauri() ? tauriApi : mockApi;
