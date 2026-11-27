//! Who may do what in a group chat.
//!
//! The person who starts a group owns it and may do everything: add and
//! remove people, rename it, and give others permission to do those
//! things, and delete the group for everyone. Everyone else may only talk
//! (and leave) unless the owner allowed more. The owner can hand the group
//! to another member, and is then a member like the rest.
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
        Self {
            identity: g.identity,
            add_people: g.add_people,
            remove_people: g.remove_people,
            edit_group: g.edit_group,
            delete_group: g.delete_group,
        }
    }
}

impl From<GroupGrant> for Grant {
    fn from(g: GroupGrant) -> Self {
        Self {
            identity: g.identity,
            add_people: g.add_people,
            remove_people: g.remove_people,
            edit_group: g.edit_group,
            delete_group: g.delete_group,
        }
    }
}

/// What `identity` may do in a chat.
pub(crate) fn rights(s: &Session, chat_id: &str, identity: &str) -> Result<GroupRights> {
    let all = GroupRights { add_people: true, remove_people: true, edit_group: true, delete_group: true, manage: true };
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
            Ok(GroupRights {
                add_people: g.add_people,
                remove_people: g.remove_people,
                edit_group: g.edit_group,
                delete_group: g.delete_group,
                manage: false,
            })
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
                return Err(Error::Protocol("Their permissions can't be changed.".into()));
            }
            let mut grants = s.store.chat_grants(chat_id)?;
            grants.retain(|g| g.identity != grant.identity);
            if grant.add_people || grant.remove_people || grant.edit_group || grant.delete_group {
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

    /// Hands the group to another member, who becomes its owner with every
    /// right the owner has. You become a member, and may then leave. Only
    /// the owner can. Everyone's app follows it because it comes from the
    /// current owner; older apps keep the old owner until they update.
    pub fn transfer_group(&self, chat_id: &str, to: &str) -> Result<ChatSummary> {
        let summary = self.with(|s| {
            Self::require_group(s, chat_id)?;
            let me = s.me();
            if s.store.chat_creator(chat_id)?.as_deref() != Some(me.as_str()) {
                return Err(Error::Protocol("Only the group's owner can hand it to someone else.".into()));
            }
            if to == me || !s.store.chat_members(chat_id)?.iter().any(|m| m == to) {
                return Err(Error::Protocol("They aren't in this group.".into()));
            }
            s.store.set_chat_owner(chat_id, to)?;
            // The owner may do everything already.
            let mut grants = s.store.chat_grants(chat_id)?;
            grants.retain(|g| g.identity != to);
            s.store.set_chat_grants(chat_id, &grants)?;
            let info = self.chat_info(s, chat_id)?;
            self.send_app(s, chat_id, &AppMessage::Chat { info }, None)?;
            self.summary(s, chat_id)
        })?;
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(summary)
    }

    /// Deletes a group for everyone in it: the owner, or someone they
    /// allowed to. It goes from all your devices with everything in it. The
    /// others keep it, ended, with a note saying who deleted it, until they
    /// remove it. Members on older apps keep it until they update.
    pub fn delete_group(&self, chat_id: &str) -> Result<()> {
        let files = self.with(|s| {
            Self::require_group(s, chat_id)?;
            self.require(s, chat_id, |r| r.delete_group, "Only the group's owner, or people they allow, can delete it.")?;
            self.send_app(s, chat_id, &AppMessage::GroupDeleted { at: crate::now_ms() }, None)?;
            self.drop_group(s, chat_id)
        })?;
        self.remove_blobs(&files);
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// Leaves a group, on all your devices: it's removed from them, and the
    /// others see you've gone. The owner can't leave; they delete it instead.
    pub fn leave_group(&self, chat_id: &str) -> Result<()> {
        let files = self.with(|s| {
            Self::require_group(s, chat_id)?;
            if s.store.chat_creator(chat_id)?.as_deref() == Some(s.me().as_str()) {
                return Err(Error::Protocol(
                    "You own this group, so you can't leave it. Transfer ownership to someone else first, or delete it.".into(),
                ));
            }
            self.send_app(s, chat_id, &AppMessage::Left { at: crate::now_ms() }, None)?;
            self.drop_group(s, chat_id)
        })?;
        self.remove_blobs(&files);
        self.emit(CoreEvent::Chats);
        self.wake();
        Ok(())
    }

    /// Removes a group you're no longer in (you were removed, or it ended)
    /// from this device's list, with everything in it.
    pub fn forget_group(&self, chat_id: &str) -> Result<()> {
        let files = self.with(|s| {
            Self::require_group(s, chat_id)?;
            if s.store.chat_left_at(chat_id)?.is_none() {
                return Err(Error::Protocol("You're still in this group. Leave it first.".into()));
            }
            self.drop_group(s, chat_id)
        })?;
        self.remove_blobs(&files);
        self.emit(CoreEvent::Chats);
        Ok(())
    }

    fn require_group(s: &Session, chat_id: &str) -> Result<()> {
        match s.store.chats()?.into_iter().find(|c| c.id == chat_id) {
            Some(c) if c.kind == "group" => Ok(()),
            _ => Err(Error::UnknownChat),
        }
    }

    /// Takes a group off this device: its messages and files, its
    /// encryption, and its place in the list. Like a declined invite, it
    /// then stays away, and nothing more from it is read. Returns the files
    /// to remove.
    pub(crate) fn drop_group(&self, s: &Session, chat_id: &str) -> Result<Vec<String>> {
        let now = crate::now_ms();
        s.store.set_chat_invite(chat_id, None)?;
        s.store.set_invite_declined(chat_id, Some(now))?;
        s.store.set_chat_left(chat_id, Some(now))?;
        for group_id in s.store.deactivate_groups(chat_id)? {
            if let Ok(gid) = crate::messaging::gid_bytes(&group_id) {
                // A group this device never joined has nothing to discard.
                let _ = s.mls.discard(&gid);
            }
        }
        s.save_mls()?;
        s.store.clear_chat(chat_id, i64::MAX)
    }

    /// A group message saying the group was deleted or that someone left.
    pub(crate) fn handle_group_end(&self, s: &Session, chat_id: &str, sender: &str, msg: &AppMessage) -> Result<Vec<String>> {
        if Self::require_group(s, chat_id).is_err() {
            return Ok(Vec::new());
        }
        match msg {
            AppMessage::GroupDeleted { .. } => {
                if !rights(s, chat_id, sender)?.delete_group {
                    return Ok(Vec::new());
                }
                if sender == s.me() {
                    // You deleted it from another of your devices.
                    return self.drop_group(s, chat_id);
                }
                // Someone else did: it ends here too, but stays in the list
                // with its messages and who deleted it, as when you're
                // removed, until you remove it.
                if s.store.chat_left_at(chat_id)?.is_none() {
                    s.store.set_chat_left(chat_id, Some(crate::now_ms()))?;
                }
                s.store.set_chat_deleted_by(chat_id, Some(sender))?;
                for group_id in s.store.deactivate_groups(chat_id)? {
                    if let Ok(gid) = crate::messaging::gid_bytes(&group_id) {
                        let _ = s.mls.discard(&gid);
                    }
                }
                s.save_mls()?;
                Ok(Vec::new())
            }
            AppMessage::Left { .. } if sender == s.me() => {
                // You left from another of your devices.
                self.drop_group(s, chat_id)
            }
            AppMessage::Left { .. } => {
                if s.store.chat_creator(chat_id)?.as_deref() == Some(sender) {
                    return Ok(Vec::new());
                }
                s.store.remove_chat_member(chat_id, sender)?;
                let mut grants = s.store.chat_grants(chat_id)?;
                grants.retain(|g| g.identity != sender);
                s.store.set_chat_grants(chat_id, &grants)?;
                s.store.remove_pending(chat_id, sender)?;
                // Someone allowed to remove people takes their devices out of
                // the group's encryption too, so nothing new reaches them.
                if rights(s, chat_id, &s.me())?.remove_people {
                    if let Some(g) = s.store.active_group(chat_id)? {
                        let everyone = self.other_devices(s, &g.group_id)?;
                        if let Some(commit) = s.mls.remove_identity(&crate::messaging::gid_bytes(&g.group_id)?, sender)? {
                            s.save_mls()?;
                            self.enqueue_mls(s, &g.group_id, &commit, &everyone, None)?;
                        }
                    }
                }
                Ok(Vec::new())
            }
            _ => Ok(Vec::new()),
        }
    }

    pub(crate) fn require(&self, s: &Session, chat_id: &str, what: fn(&GroupRights) -> bool, message: &str) -> Result<()> {
        if what(&rights(s, chat_id, &s.me())?) {
            Ok(())
        } else {
            Err(Error::Protocol(message.into()))
        }
    }
}
