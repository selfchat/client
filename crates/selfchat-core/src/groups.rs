//! Who may do what in a group chat.
//!
//! The person who starts a group owns it and may do everything: add and
//! remove people, rename it, and give others permission to do those
//! things. Everyone else may only talk unless the owner allowed more.
//!
//! There's no server to enforce this, so every member's app checks every
//! change it receives (renames and member lists in chat updates, and the
//! people an MLS commit adds or removes) and ignores changes the sender
//! wasn't allowed to make. Adding a device of someone already in the group
//! is always fine: that's how people's new devices join.

use selfchat_proto::dm::{AppMessage, Grant};

use crate::{ChatSummary, Core, CoreEvent, Error, GroupGrant, GroupRights, Result, Session};

impl From<Grant> for GroupGrant {
    fn from(g: Grant) -> Self {
        Self { identity: g.identity, add_people: g.add_people, remove_people: g.remove_people, edit_group: g.edit_group }
    }
}

impl From<GroupGrant> for Grant {
    fn from(g: GroupGrant) -> Self {
        Self { identity: g.identity, add_people: g.add_people, remove_people: g.remove_people, edit_group: g.edit_group }
    }
}

/// What `identity` may do in a chat.
pub(crate) fn rights(s: &Session, chat_id: &str, identity: &str) -> Result<GroupRights> {
    let all = GroupRights { add_people: true, remove_people: true, edit_group: true, manage: true };
    let is_group = s.store.chats()?.iter().any(|c| c.id == chat_id && c.kind == "group");
    if !is_group {
        return Ok(all);
    }
    match s.store.chat_creator(chat_id)? {
        // Groups from before owners: everyone may do everything, as before.
        None => Ok(all),
        Some(owner) if owner == identity => Ok(all),
        Some(_) => {
            let g = s.store.chat_grants(chat_id)?.into_iter().find(|g| g.identity == identity).unwrap_or_default();
            Ok(GroupRights { add_people: g.add_people, remove_people: g.remove_people, edit_group: g.edit_group, manage: false })
        }
    }
}

/// Whether an MLS commit from `sender` may add `added` and remove `removed`
/// (identities), given who's in the group now (`roster`).
pub(crate) fn commit_allowed(
    s: &Session,
    chat_id: &str,
    sender: &str,
    roster: &[String],
    added: &[String],
    removed: &[String],
) -> Result<bool> {
    let r = rights(s, chat_id, sender)?;
    let owner = s.store.chat_creator(chat_id)?;
    // New devices of people already here (or of the sender) are fine.
    let adds_people = added.iter().any(|a| a != sender && !roster.contains(a));
    // Removing your own devices, or leaving, is fine.
    let removes_people = removed.iter().any(|r| r != sender);
    if adds_people && !r.add_people {
        return Ok(false);
    }
    if removes_people && (!r.remove_people || removed.iter().any(|r| Some(r) == owner.as_ref() && r != sender)) {
        return Ok(false);
    }
    Ok(true)
}

impl Core {
    /// Changes what one member may do. Only the owner can.
    pub fn set_group_grant(&self, chat_id: &str, grant: GroupGrant) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            if !rights(s, chat_id, &s.me())?.manage {
                return Err(Error::Protocol("Only the group's owner can change what people may do.".into()));
            }
            if !s.store.chat_members(chat_id)?.contains(&grant.identity) || Some(&grant.identity) == s.store.chat_creator(chat_id)?.as_ref() {
                return Err(Error::Protocol("They aren't someone whose permissions can change.".into()));
            }
            let mut grants = s.store.chat_grants(chat_id)?;
            grants.retain(|g| g.identity != grant.identity);
            if grant.add_people || grant.remove_people || grant.edit_group {
                grants.push(grant.into());
            }
            s.store.set_chat_grants(chat_id, &grants)?;
            let info = self.chat_info(s, chat_id)?;
            self.send_app(s, chat_id, &AppMessage::Chat { info }, None)?;
            self.summary(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    pub(crate) fn require(&self, s: &Session, chat_id: &str, what: fn(&GroupRights) -> bool, message: &str) -> Result<()> {
        if what(&rights(s, chat_id, &s.me())?) {
            Ok(())
        } else {
            Err(Error::Protocol(message.into()))
        }
    }
}
