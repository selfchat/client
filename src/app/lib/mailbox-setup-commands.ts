/**
 * The commands and links Settings › Mailbox › Add a mailbox server shows.
 *
 * Every mailbox server comes from selfchat/mailbox-server-releases: the Docker
 * image `ghcr.io/selfchat/server`, and the installer and setup guide on
 * its latest release. Always "latest", never a fixed version, so the
 * commands stay right without a new app. `mailbox-setup-commands.test.ts`
 * checks nothing points anywhere else.
 */

/** The Docker image, built and published by selfchat/mailbox-server-releases. */
export const SERVER_IMAGE = "ghcr.io/selfchat/server:latest";

/** The newest server release: its notes are the setup guide. */
export const SETUP_GUIDE_URL = "https://github.com/selfchat/mailbox-server-releases/releases/latest";

/** The installer for a Raspberry Pi or Linux, from the newest server release. */
export const INSTALL_SCRIPT_URL = "https://github.com/selfchat/mailbox-server-releases/releases/latest/download/install.sh";

export type SetupWay = "docker" | "compose" | "linux";

/** The command to paste on the server, holding the setup token. */
export function setupCommand(way: SetupWay, token: string): string {
  switch (way) {
    case "docker":
      // One line, so it pastes the same into any shell.
      return [
        "docker run -d --name selfchat-mailbox --restart unless-stopped",
        `-e SELFCHAT_SETUP=${token}`,
        "-v selfchat-data:/var/lib/selfchat -v selfchat-key:/etc/selfchat -v selfchat-backups:/var/lib/selfchat-backups",
        SERVER_IMAGE,
      ].join(" ");
    case "compose":
      return [
        "services:",
        "  selfchat:",
        `    image: ${SERVER_IMAGE}`,
        "    container_name: selfchat-mailbox",
        "    restart: unless-stopped",
        "    environment:",
        `      SELFCHAT_SETUP: ${token}`,
        "    volumes:",
        "      - selfchat-data:/var/lib/selfchat",
        "      - selfchat-key:/etc/selfchat",
        "      - selfchat-backups:/var/lib/selfchat-backups",
        "volumes:",
        "  selfchat-data:",
        "  selfchat-key:",
        "  selfchat-backups:",
      ].join("\n");
    case "linux":
      return `curl -fsSL ${INSTALL_SCRIPT_URL} | SELFCHAT_SETUP=${token} sh`;
  }
}

export const SETUP_WAYS: SetupWay[] = ["docker", "compose", "linux"];

/** Every link shown next to the commands. */
export const SETUP_LINKS = [SETUP_GUIDE_URL, INSTALL_SCRIPT_URL];
