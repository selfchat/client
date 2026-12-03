/**
 * The commands Create a community › Your own server shows.
 *
 * Every community server comes from selfchat/community-server: the Docker image
 * `ghcr.io/selfchat/community`. Always "latest", never a fixed version, so
 * the commands stay right without a new app.
 * `community-setup-commands.test.ts` checks nothing points anywhere else.
 */

/** The Docker image, built from selfchat/community-server. */
export const COMMUNITY_IMAGE = "ghcr.io/selfchat/community:latest";

/** The container's name in every command, so the owner link command finds it. */
export const CONTAINER = "selfchat-community";

export type CommunitySetupWay = "compose" | "docker";

export const COMMUNITY_SETUP_WAYS: CommunitySetupWay[] = ["compose", "docker"];

/** The command (or file) that starts a community server. */
export function communitySetupCommand(way: CommunitySetupWay): string {
  switch (way) {
    case "compose":
      return [
        "services:",
        "  selfchat-community:",
        `    image: ${COMMUNITY_IMAGE}`,
        `    container_name: ${CONTAINER}`,
        "    restart: unless-stopped",
        "    network_mode: host",
        "    volumes:",
        "      - selfchat-community-data:/var/lib/selfchat-community",
        "volumes:",
        "  selfchat-community-data:",
      ].join("\n");
    case "docker":
      // One line, so it pastes the same into any shell.
      return [
        `docker run -d --name ${CONTAINER} --restart unless-stopped --network host`,
        "-v selfchat-community-data:/var/lib/selfchat-community",
        COMMUNITY_IMAGE,
      ].join(" ");
  }
}

/** Shows a new owner link on the server: works for both ways, by the container's name. */
export const OWNER_LINK_COMMAND = `docker exec ${CONTAINER} selfchat-community owner-link`;
