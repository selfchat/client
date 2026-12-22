//! Types the UI sees. Generated into TypeScript by tauri-specta, so field
//! names here are the names in `src/app/core/bindings.ts`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub identity_id: String,
    pub name: String,
    pub color: String,
    pub recovery_saved: bool,
    pub created_at: i64,
    /// Your profile picture, a `data:image/...` URL.
    #[serde(default)]
    pub avatar: Option<String>,
    /// "About me": a few lines friends see on your profile.
    #[serde(default)]
    pub about: Option<String>,
    /// Your custom status ("On holiday until Monday"), until it ends.
    #[serde(default)]
    pub status: Option<crate::CustomStatus>,
    /// Your profile banner: `color:#rrggbb`, `gradient:#a,#b,angle` or a
    /// picture as a `data:image/...` URL (selfchat-proto `dm::Banner`).
    #[serde(default)]
    pub banner: Option<String>,
    /// Your name colour, `#rrggbb`: friends see your username in it. The
    /// app makes it readable on each theme.
    #[serde(default)]
    pub name_color: Option<String>,
}

/// A custom status: "🏖️ On holiday until Monday", until it ends. Sent to
/// friends as selfchat-proto's `dm::CustomStatus`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CustomStatus {
    pub text: String,
    pub emoji: Option<String>,
    /// When it ends (ms since the epoch); None: until you change it.
    pub until: Option<i64>,
}

impl From<selfchat_proto::dm::CustomStatus> for CustomStatus {
    fn from(s: selfchat_proto::dm::CustomStatus) -> Self {
        Self { text: s.text, emoji: s.emoji, until: s.until }
    }
}

impl From<CustomStatus> for selfchat_proto::dm::CustomStatus {
    fn from(s: CustomStatus) -> Self {
        Self { text: s.text, emoji: s.emoji, until: s.until }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    pub profile: Option<Profile>,
    pub settings: Settings,
    /// How you show to friends, with all your devices together.
    pub presence: Presence,
    /// Only a phone or tablet of yours gives you that status.
    pub on_phone: bool,
}

/// Your friend link in two forms.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FriendLinks {
    /// Just your identity key: short enough to read.
    pub short: String,
    /// The same, plus hints so a friend's first message arrives in about a
    /// second. For copying and the QR code.
    pub full: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NewAccount {
    pub profile: Profile,
    pub words: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub identity_id: String,
    pub name: String,
    pub color: String,
    /// Their profile picture, a `data:image/...` URL.
    pub avatar: Option<String>,
    /// Their "About me".
    pub about: Option<String>,
    /// Their custom status, while it lasts.
    pub status: Option<crate::CustomStatus>,
    /// Their profile banner, as on [`Profile::banner`].
    pub banner: Option<String>,
    /// Their name colour, as on [`Profile::name_color`].
    pub name_color: Option<String>,
    /// Compare with the friend in person to check the keys are real.
    pub safety_code: String,
    /// Their status, as far as this device has heard.
    pub presence: Presence,
    /// They're on a phone or tablet, and not at a computer.
    pub on_phone: bool,
    /// The game they're playing, if they show it.
    pub game: Option<GameActivity>,
    pub added_at: i64,
    /// On your friends list. People you only know from a group aren't.
    pub friend: bool,
    /// You blocked them.
    pub blocked: bool,
    /// You ignored them: their messages fold away and don't notify.
    pub ignored: bool,
    /// When they replaced their recovery words (ms), if they did: their
    /// identity key and safety code changed then.
    pub key_changed_at: Option<i64>,
    /// When a second, different change of their recovery words was seen
    /// (ms): someone else may have their old words and be pretending.
    pub other_key_change_at: Option<i64>,
    /// Friends of yours who vouched for them, when they sent you a friend
    /// request: who you both know.
    pub friends_in_common: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ChatKind {
    Direct,
    Group,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ChatSummary {
    pub id: String,
    pub kind: ChatKind,
    pub title: String,
    pub members: Vec<Contact>,
    pub last_message: Option<Message>,
    pub unread: u32,
    /// Messages from others sent after this (ms) are unread. The chat opens
    /// at the first of them, below a "New messages" divider.
    pub read_up_to: i64,
    /// End-to-end encryption is set up with at least one other device.
    pub ready: bool,
    /// You were removed from this group, or it was deleted.
    pub left: bool,
    /// Groups: who deleted it, when someone else did. It stays in your
    /// list, with its messages, until you remove it.
    pub deleted_by: Option<String>,
    /// Groups: who owns it (may do everything). None for chats with one
    /// person, and groups from before owners.
    pub owner: Option<String>,
    /// Groups: what members other than the owner may do.
    pub grants: Vec<GroupGrant>,
    /// What you may do here.
    pub rights: GroupRights,
    /// A direct chat someone who isn't your friend started: a friend request,
    /// waiting for you to approve or decline it.
    pub request: bool,
    /// A group someone who isn't your friend added you to: who that was,
    /// until you accept or decline. Nothing from it shows until you accept.
    pub invited_by: Option<String>,
    /// You closed it and nothing new has come since: off the chat list, but
    /// it opens again from your friends or the switcher.
    pub closed: bool,
    /// Muted until then (ms): no notification or chime, except when you're
    /// @-mentioned. [`MUTED_FOREVER`] until you unmute it.
    pub muted_until: Option<i64>,
    /// Groups: a call is going on, and who's in it.
    pub group_call: Option<GroupCallInfo>,
}

/// `muted_until` for "until I unmute it" (the year 9999, still exact in JavaScript).
pub const MUTED_FOREVER: i64 = 253_402_300_799_000;

/// What one member of a group may do besides talking.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GroupGrant {
    pub identity: String,
    pub add_people: bool,
    pub remove_people: bool,
    /// Change the group's name.
    pub edit_group: bool,
    /// Delete the group for everyone.
    #[serde(default)]
    pub delete_group: bool,
}

/// What you may do in a chat.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GroupRights {
    pub add_people: bool,
    pub remove_people: bool,
    pub edit_group: bool,
    /// Delete the group for everyone.
    #[serde(default)]
    pub delete_group: bool,
    /// Change what others may do (the owner).
    pub manage: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MessageStatus {
    /// In the outbox, or on the friend's mailbox server.
    Waiting,
    /// Left on the friend's mailbox server; their device collects it when
    /// it comes online.
    Stored,
    Delivered,
    Read,
    Failed,
}

impl MessageStatus {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Stored => "stored",
            Self::Delivered => "delivered",
            Self::Read => "read",
            Self::Failed => "failed",
        }
    }

    pub(crate) fn parse(s: &str) -> Self {
        match s {
            "delivered" => Self::Delivered,
            "stored" => Self::Stored,
            "read" => Self::Read,
            "failed" => Self::Failed,
            _ => Self::Waiting,
        }
    }
}

/// Who one of your messages has reached and who has read it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MessageInfo {
    pub message_id: String,
    /// The message's own ticks.
    pub status: MessageStatus,
    /// Each person it was sent to. Empty for messages sent before this was
    /// kept, which only have `status`.
    pub people: Vec<MessageReceipt>,
    /// Sent from this device. Delivery times come back to the device a
    /// message was sent from, which then tells your other devices: on those,
    /// a missing time may only mean they haven't heard yet.
    pub sent_here: bool,
}

/// Where one of your messages is for one person. Times in milliseconds.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MessageReceipt {
    pub identity: String,
    /// When it reached their mailbox server, if it went there first.
    pub stored_at: Option<i64>,
    /// When one of their devices had it.
    pub delivered_at: Option<i64>,
    /// When they read it.
    pub read_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub chat_id: String,
    pub author_id: String,
    pub mine: bool,
    pub body: String,
    pub sent_at: i64,
    pub status: MessageStatus,
    /// The message this one replies to.
    pub reply_to: Option<ReplyPreview>,
    /// Identities @-mentioned in `body`.
    pub mentions: Vec<String>,
    pub attachments: Vec<AttachmentInfo>,
    pub embed: Option<EmbedInfo>,
    pub forwarded: bool,
    /// When the author last changed it.
    pub edited_at: Option<i64>,
    pub reactions: Vec<ReactionInfo>,
    /// Pinned in its chat.
    pub pinned: bool,
    /// Deleted for everyone: show "This message was deleted".
    pub deleted: bool,
    /// A call that ended: show it as a call, with `body` as its summary.
    pub call: Option<CallRecord>,
    /// How its pictures and files show, by your privacy settings for who
    /// sent it.
    pub media: MediaRule,
}

/// How a call went, kept with its message in the chat.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallOutcome {
    /// Nobody answered, or the caller hung up first.
    Missed,
    /// The person called declined.
    Declined,
    /// They talked.
    Answered,
}

/// A call that ended. The message's author is the person who called.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallRecord {
    pub outcome: CallOutcome,
    /// How long they talked, in milliseconds.
    pub duration_ms: u32,
    /// A call in a group ("Group call, 12:03").
    #[serde(default)]
    pub group: bool,
}

/// The numbers behind a call, for Call details. Worked out once a second.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallStats {
    /// Connected directly, not through a relay.
    pub direct: Option<bool>,
    /// The other device's address (direct), or the relay's name.
    pub remote: Option<String>,
    /// For a call with one connection: the relay, address kind and networks
    /// of its path, as in [`ConnectionStats`].
    pub relay: Option<String>,
    pub ip_version: Option<IpVersion>,
    pub local_network: Option<NetworkKind>,
    pub remote_network: Option<NetworkKind>,
    /// For a call with one connection: why it goes through a relay, when it does.
    pub relay_reason: Option<RelayReason>,
    pub rtt_ms: Option<u32>,
    /// Largest packet the path carries, in bytes.
    pub mtu: Option<u32>,
    /// How much may be in flight at once, in kilobytes.
    pub congestion_window_kb: Option<u32>,
    /// Network packets lost (all of the call's traffic, not just audio).
    pub network_lost: u32,
    /// Everything the call sends and receives, in kilobits a second.
    pub send_kbps: f32,
    pub receive_kbps: f32,
    /// Audio packets sent and received.
    pub audio_sent: u32,
    pub audio_received: u32,
    /// Audio packets that never arrived, and that arrived too late to play.
    pub audio_lost: u32,
    pub audio_late: u32,
    /// Lost and late together, as a share of what was sent to us, 0 to 100.
    pub loss_percent: f32,
    /// How unevenly packets arrive (RFC 3550 interarrival jitter).
    pub jitter_ms: f32,
    /// Audio waiting in the jitter buffer, and in the speakers' queue.
    pub buffer_ms: u32,
    pub speaker_buffer_ms: u32,
    /// Frames Opus filled in for lost or late packets.
    pub concealed: u32,
    /// Loudness over the last second, in dB below full scale. `None` while
    /// your microphone is off.
    pub microphone_db: Option<f32>,
    pub speaker_db: Option<f32>,
    /// The codec and its settings, like "Opus 32 kbps, 48 kHz mono, 20 ms".
    pub codec: String,
    /// The voice's bitrate now, in kilobits a second. It follows `quality`.
    pub bitrate_kbps: u32,
    /// How well the connection is doing. In a group call, the weakest
    /// connection's.
    pub quality: Option<CallQuality>,
    /// Each connection to another device in the call: one in a direct call,
    /// up to four in a group call. The numbers above are for the call as a
    /// whole (for one connection, that connection's).
    pub connections: Vec<ConnectionStats>,
}

/// The numbers behind one connection of a call, for Call details.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStats {
    /// Whose device it is.
    pub identity: String,
    pub direct: Option<bool>,
    pub remote: Option<String>,
    pub rtt_ms: Option<u32>,
    pub mtu: Option<u32>,
    pub congestion_window_kb: Option<u32>,
    pub network_lost: u32,
    pub send_kbps: f32,
    pub receive_kbps: f32,
    pub audio_received: u32,
    pub audio_lost: u32,
    pub audio_late: u32,
    pub loss_percent: f32,
    pub jitter_ms: f32,
    pub buffer_ms: u32,
    pub concealed: u32,
    /// How loud this person is, over the last second, in dB. `None` before
    /// any audio arrives.
    pub speaker_db: Option<f32>,
    pub quality: Option<CallQuality>,
    /// The relay the connection goes through, by name, when it's relayed.
    pub relay: Option<String>,
    /// Which kind of address the connection uses, when it's direct.
    pub ip_version: Option<IpVersion>,
    /// What kind of network this device's end is on, when it's direct.
    pub local_network: Option<NetworkKind>,
    /// What kind of network their end is on, when it's direct.
    pub remote_network: Option<NetworkKind>,
    /// Why it goes through a relay, when it does.
    pub relay_reason: Option<RelayReason>,
}

/// Why a call's connection goes through a relay, from what each side knows
/// about its own network.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RelayReason {
    /// Your network blocks UDP, which direct connections need.
    YourNetworkBlocksUdp,
    /// Their network blocks UDP.
    TheirNetworkBlocksUdp,
    /// Both routers are strict (give each connection a different outside
    /// address), so hole punching can't find a direct path.
    BothStrictNat,
    /// Your router is strict: a direct path may not be found.
    YourStrictNat,
    /// Their router is strict.
    TheirStrictNat,
    /// Both networks allow direct connections: still trying.
    StillTrying,
    /// Their app doesn't say (it's older), or this device hasn't checked
    /// its own network yet.
    Unknown,
}

/// The kind of internet address a connection uses.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum IpVersion {
    V4,
    V6,
}

/// What kind of network an address belongs to.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum NetworkKind {
    /// The same computer.
    ThisDevice,
    /// A home or office network.
    Local,
    /// An address shared by a carrier, or given by a private network.
    Shared,
    /// The open internet.
    Internet,
}

/// How well a call's connection is doing, from its latency, jitter and
/// packet loss. The voice's bitrate follows it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallQuality {
    Poor,
    Fair,
    Good,
    Excellent,
}

/// Who's talking in a call right now, for the green ring around a picture.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallLevels {
    /// You're talking (and your microphone is on).
    pub me: bool,
    /// The friend is talking (in a group call, anyone else is).
    pub them: bool,
    /// Who else is talking, by identity. For the green ring on each voice
    /// tile of a group call.
    pub talking: Vec<String>,
    /// How loud your microphone is right now, in dB (about -90 for
    /// silence, 0 for as loud as it goes), whether or not it's muted.
    pub microphone_db: f32,
    /// With voice activity, how loud you need to be for your voice to be
    /// sent, in dB. Moves by itself when the sensitivity is automatic.
    pub threshold_db: f32,
}

/// How strongly background noise is taken out of your microphone.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum NoiseStrength {
    Low,
    #[default]
    Moderate,
    High,
    VeryHigh,
    /// **Voice only**: the strongest suppression, then a small network
    /// trained on speech that keeps voices and takes out the rest, like
    /// typing and clicks.
    Voice,
}

/// What selfchat does to your microphone's sound before sending it. With
/// everything off, the sound goes as the microphone gives it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct Processing {
    pub noise_suppression: bool,
    pub noise_strength: NoiseStrength,
    /// Takes what your speaker plays out of your microphone.
    pub echo_cancellation: bool,
    /// Brings a quiet voice up to a normal level.
    pub automatic_gain: bool,
}

impl Default for Processing {
    fn default() -> Self {
        Self { noise_suppression: true, noise_strength: NoiseStrength::default(), echo_cancellation: true, automatic_gain: true }
    }
}

/// When your voice is sent on a call.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum InputMode {
    /// While you're talking: louder than the sensitivity.
    #[default]
    VoiceActivity,
    /// While you hold your push to talk key.
    PushToTalk,
}

/// How you talk on calls, on this device.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceSettings {
    pub input_mode: InputMode,
    /// Voice activity works out how loud you need to be by itself.
    pub automatic_sensitivity: bool,
    /// How loud you need to be when it isn't automatic, in dB below full
    /// scale (-90 to 0).
    pub sensitivity_db: i8,
    pub processing: Processing,
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self { input_mode: InputMode::default(), automatic_sensitivity: true, sensitivity_db: -45, processing: Processing::default() }
    }
}

/// Your camera for video calls, on this device. By default: the system's
/// camera, at the best it and the connection allow, encoded on the graphics
/// card where it can be.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct VideoSettings {
    /// The camera's id as the app's web view knows it; none follows the
    /// system's.
    pub camera: Option<String>,
    /// Its name when it was chosen, to find it again if the id changes.
    pub camera_name: Option<String>,
    /// The most lines of picture to send: 360, 720, 1080, 1440 or 2160,
    /// or 0 for automatic: the best the camera and the connection allow.
    pub max_height: u16,
    /// The most frames a second to send: 15, 24, 30 or 60, or 0 for
    /// automatic.
    pub max_fps: u8,
    /// Encode and decode your camera and shared screen on the graphics card
    /// (NVENC, Quick Sync, AMF, VideoToolbox, MediaCodec) when it can.
    /// Off: in software only.
    pub hardware_acceleration: bool,
    /// The codec to send in: "av1", "hevc", "vp9", "h264" or "vp8". None
    /// is automatic: the best one the other side can play. A codec the
    /// other side can't play falls back to automatic.
    pub codec: Option<String>,
}

impl Default for VideoSettings {
    fn default() -> Self {
        Self { camera: None, camera_name: None, max_height: 0, max_fps: 0, hardware_acceleration: true, codec: None }
    }
}

impl VideoSettings {
    /// With the limits snapped to the choices there are, so a saved file
    /// from elsewhere can't ask for something odd.
    pub fn cleaned(mut self) -> Self {
        self.max_height = [0u16, 360, 720, 1080, 1440, 2160].into_iter().min_by_key(|h| h.abs_diff(self.max_height)).unwrap_or(0);
        self.max_fps = [0u8, 15, 24, 30, 60].into_iter().min_by_key(|f| f.abs_diff(self.max_fps)).unwrap_or(0);
        self.camera = self.camera.filter(|c| !c.is_empty() && c.len() <= 512);
        self.camera_name = self.camera_name.filter(|_| self.camera.is_some()).map(|n| n.chars().take(200).collect());
        self.codec = self.codec.filter(|c| ["av1", "hevc", "vp9", "h264", "vp8"].contains(&c.as_str()));
        self
    }
}

/// A microphone test's level, for the meter.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MicTestLevels {
    /// How loud your microphone is, in dB, after processing.
    pub microphone_db: f32,
    /// With voice activity, how loud you need to be to be heard.
    pub threshold_db: f32,
    /// Your voice would be sent right now.
    pub sending: bool,
}

/// Where a call is.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallState {
    /// Your call is ringing their devices, or their call is ringing yours.
    Ringing,
    /// Answered; the audio is starting.
    Connecting,
    /// You're talking.
    Active,
}

/// Why a call ended when it wasn't a plain hang-up or ringing out.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallTrouble {
    /// The person you called declined.
    Declined,
    /// Their devices are all on another call.
    Busy,
    /// The connection was lost during the call.
    Dropped,
}

/// Your microphone and sound for calls. They carry from one call to the
/// next, and can be set between calls, so muted stays muted.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallSwitches {
    /// Your microphone reaches the call.
    pub microphone: bool,
    /// You hear nothing from the call, and your microphone is off.
    pub deafened: bool,
}

pub use selfchat_proto::community_screen::GameActivity;

/// The call on this device right now.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallInfo {
    pub id: String,
    /// The direct chat it belongs to.
    pub chat_id: String,
    /// The friend on the other end.
    pub friend_id: String,
    pub friend_name: String,
    /// You called them.
    pub outgoing: bool,
    pub state: CallState,
    /// When it was answered (ms since the epoch), for the timer.
    pub answered_at: Option<i64>,
    /// Your microphone reaches the call.
    pub microphone: bool,
    /// You hear nothing from the call, and your microphone is off.
    #[serde(default)]
    pub deafened: bool,
    /// Devices are connected directly, not through a relay. `None` until known.
    pub direct: Option<bool>,
    /// Round-trip time, once known.
    pub rtt_ms: Option<u32>,
    /// Something wrong with this device's audio, in plain words.
    pub problem: Option<String>,
    /// How well the connection is doing, once known.
    pub quality: Option<CallQuality>,
    /// The connection to everyone was lost and the call is trying to get it
    /// back. It ends as dropped if that doesn't work.
    pub reconnecting: bool,
    /// A call in a group. Then `chat_id` is the group, `friend_name` its
    /// name and `friend_id` whoever rang (you, for a call you made).
    pub group: bool,
    /// Everyone else in the call right now, once it's on.
    pub people: Vec<CallPerson>,
    /// Your camera is on in this call.
    #[serde(default)]
    pub camera: bool,
    /// You're sharing your screen in this call.
    #[serde(default)]
    pub screen: bool,
    /// In a voice channel: a moderator turned your microphone off, and only
    /// a moderator can turn it on again.
    #[serde(default)]
    pub muted_by_moderator: bool,
    /// Present only after the community server acknowledges screen sharing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub games: Option<std::collections::HashMap<String, GameActivity>>,
    /// Cameras work here: in every call, and in a voice channel once its
    /// community server (0.7 or later) says it passes them on.
    #[serde(default)]
    pub cameras: bool,
    /// The sound of what people share comes through here: in every call,
    /// and in a voice channel whose server passes on screens.
    #[serde(default)]
    pub sounds: bool,
}

/// What a moderator did to you in a voice channel, for a notice. `by` is
/// the moderator's identity.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VoiceNotice {
    /// Moved you to another voice channel.
    Moved { channel: String, by: String },
    /// Took you out of the voice channel.
    Removed { by: String },
    /// Turned your microphone off.
    MicOff { by: String },
    /// Let you turn your microphone on again.
    MicOn { by: String },
}

/// Your camera or your shared screen in a call.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CallVideo {
    Camera,
    Screen,
}

impl From<CallVideo> for selfchat_proto::call::VideoTrack {
    fn from(v: CallVideo) -> Self {
        match v {
            CallVideo::Camera => Self::Camera,
            CallVideo::Screen => Self::Screen,
        }
    }
}

/// Someone else in a call, as far as this device can tell.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CallPerson {
    pub identity: String,
    /// Their microphone is off.
    pub muted: bool,
    /// They turned their sound off.
    pub deafened: bool,
    /// How well the connection to them is doing, once known.
    pub quality: Option<CallQuality>,
    /// The connection to them was lost and is being got back.
    pub reconnecting: bool,
    /// Their camera is on: their video shows instead of their picture.
    #[serde(default)]
    pub camera: bool,
    /// They're sharing their screen.
    #[serde(default)]
    pub screen: bool,
    /// The video codec families their device can decode ("av1", "hevc",
    /// "vp9", "h264", "vp8"). Empty until they say, or from apps before
    /// 0.27: send them H.264 or VP8.
    #[serde(default)]
    pub video_codecs: Vec<String>,
}

/// What happened to one of your video frames.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct VideoSent {
    /// Make the next frame a keyframe: someone new needs one, or frames
    /// were skipped.
    pub keyframe: bool,
    /// A connection couldn't keep up, so this frame was skipped for it:
    /// send less.
    pub skipped: bool,
}

/// A codec family's name, as [`CallPerson::video_codecs`] says it.
pub fn codec_name(c: selfchat_proto::call::VideoCodec) -> &'static str {
    use selfchat_proto::call::VideoCodec::*;
    match c {
        H264 => "h264",
        Vp8 => "vp8",
        Vp9 => "vp9",
        Av1 => "av1",
        Hevc => "hevc",
    }
}

/// The codec family with that name, if any.
pub fn codec_named(name: &str) -> Option<selfchat_proto::call::VideoCodec> {
    selfchat_proto::call::VideoCodec::BEST_FIRST.into_iter().find(|c| codec_name(*c) == name)
}

/// A group call going on in a group, from the group's own messages: who's
/// in it, so anyone in the group can join.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GroupCallInfo {
    pub call: String,
    /// When the call started (ms since the epoch), for the timer.
    pub started_at: i64,
    /// Identities of the people in it.
    pub people: Vec<String>,
    /// It has the most people it can: joining says "This call is full".
    pub full: bool,
}

/// Your 6-digit friend code, while it works.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FriendCode {
    /// 8 letters and numbers in two groups, like `7KQ2-M9XD`.
    pub code: String,
    /// When it stops working (ms since the epoch).
    pub expires_at: i64,
    /// Someone added you with it, so it doesn't work any more.
    pub used: bool,
}

/// Whose friend code it is: their name, to check, and their link, to add.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FoundFriend {
    pub name: String,
    pub link: String,
    /// The code they found it with, to mark used once they're added.
    pub code: String,
    /// The first group of your safety code with them, to check together
    /// that this is really them.
    pub safety: String,
}

/// A pinned message, with who pinned it and when.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PinnedMessage {
    pub message: Message,
    pub pinned_by: String,
    pub pinned_at: i64,
}

/// The message a reply points to, as shown above the reply.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ReplyPreview {
    pub id: String,
    /// None when the original isn't on this device.
    pub author_id: Option<String>,
    /// The start of its text, or a file's name.
    pub snippet: String,
}

/// What a message search narrows to, besides its words. With no words, at
/// least one of `from`, `has`, `mentions`, `before` or `after` must be set.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct SearchFilter {
    /// Only in this chat (or channel).
    pub chat_id: Option<String>,
    /// Only sent by this identity.
    pub from: Option<String>,
    /// Only messages with this kind of content.
    pub has: Option<SearchHas>,
    /// Only messages that @mention this identity.
    pub mentions: Option<String>,
    /// Only sent before this time (ms).
    pub before: Option<i64>,
    /// Only sent at or after this time (ms).
    pub after: Option<i64>,
}

/// A kind of content a message search can ask for.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SearchHas {
    File,
    Image,
    Video,
    Link,
}

/// A file sent with a message.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// On this device and ready to show.
    pub ready: bool,
    /// Being fetched from the sender.
    pub fetching: bool,
    /// How much has arrived, 0 to 1.
    pub progress: f32,
    /// A small preview: a blurred placeholder, or a video's first frame.
    pub thumb: Option<String>,
}

/// Space files take on this device.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub sent_bytes: u64,
    pub received_bytes: u64,
    /// Biggest first.
    pub chats: Vec<StorageChat>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StorageChat {
    pub chat_id: String,
    pub title: String,
    pub bytes: u64,
    pub files: u32,
}

/// A link preview under a message.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct EmbedInfo {
    pub url: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site: Option<String>,
    pub image: Option<String>,
    pub is_image: bool,
    /// e.g. `youtube:dQw4w9WgXcQ`.
    pub video: Option<String>,
}

impl From<selfchat_proto::dm::Embed> for EmbedInfo {
    fn from(e: selfchat_proto::dm::Embed) -> Self {
        Self {
            url: e.url,
            title: e.title,
            description: e.description,
            site: e.site,
            image: e.image,
            is_image: e.is_image,
            video: e.video,
        }
    }
}

impl From<EmbedInfo> for selfchat_proto::dm::Embed {
    fn from(e: EmbedInfo) -> Self {
        Self {
            url: e.url,
            title: e.title,
            description: e.description,
            site: e.site,
            image: e.image,
            is_image: e.is_image,
            video: e.video,
        }
    }
}

/// One emoji's reactions on a message.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ReactionInfo {
    pub emoji: String,
    pub count: u32,
    /// You reacted with it.
    pub mine: bool,
    /// Who reacted, oldest first.
    pub people: Vec<String>,
}

/// Options for sending a message.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct SendOptions {
    pub reply_to: Option<String>,
    pub mentions: Vec<String>,
    pub files: Vec<OutgoingFile>,
}

/// A file to send: a path on this device, or bytes (pasted pictures).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct OutgoingFile {
    pub path: Option<String>,
    /// Base64, when there's no path.
    pub data: Option<String>,
    pub name: Option<String>,
    pub mime: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// A small preview (`data:image/...`, up to 24 KB).
    #[serde(default)]
    pub thumb: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    Graphite,
    Paper,
    System,
}

/// Where Direct messages and your communities are, on a computer.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum AppLayout {
    /// Tabs at the top, in the title bar; the communities' column only in
    /// Communities.
    #[default]
    Tabs,
    /// One column down the side of every screen: Direct messages, then
    /// your communities.
    Side,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: Theme,
    /// Tabs at the top, or a column down the side.
    pub layout: AppLayout,
    /// The built-in mailbox is on. Saved as `personalNode` before 0.3.
    #[serde(alias = "personalNode")]
    pub builtin_mailbox: bool,
    /// "Stay awake while plugged in".
    pub stay_awake: bool,
    /// Auto-download limit for videos and files, in MB.
    pub auto_download_mb: u32,
    /// Longest side for photos unless "Send original" is chosen.
    pub photo_max_px: u32,
    /// The status you picked.
    pub status: UserStatus,
    /// When `status` goes back to Online, milliseconds since the epoch.
    /// None: until you change it.
    pub status_until: Option<i64>,
    /// A sound when a message arrives while you're in the app.
    pub sound_messages: bool,
    /// A soft sound when you send a message.
    pub sound_sent: bool,
    /// Volume for the app's sounds, 0 to 100.
    pub sound_volume: u8,
    /// Sounds turned off by name, beyond the two switches above (e.g.
    /// `"mention"`, `"callEnded"`). On this device.
    pub sounds_off: Vec<String>,
    /// Volume for ringing, 0 to 100, apart from the other sounds.
    pub ring_volume: u8,
    /// A call still rings on Do not disturb.
    pub ring_on_dnd: bool,
    /// How GIFs are searched: through a mailbox server, directly, or a
    /// mailbox server first. Directly, the GIF service sees this device's
    /// address. On this device.
    pub gifs_search: GifSearch,
    /// Which GIF relay searches GIFs when no mailbox server can:
    /// selfchat's, your own, or none. On this device.
    pub gif_relay: GifRelayChoice,
    /// Your own GIF relay's address, for [`GifRelayChoice::Own`].
    pub gif_relay_address: Option<String>,
    /// Once this was a switch, "Search GIFs directly", used when no mailbox
    /// server offered GIFs. Read once, by [`Settings::migrated`], and never
    /// written back.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(skip))]
    gifs_direct: Option<bool>,
    /// Whether a mailbox you haven't chosen a backup schedule for is backed
    /// up to every day. Set before there was a schedule per backup storage.
    pub auto_backup: bool,
    /// Closing the window keeps selfchat running in the tray, so messages
    /// and your mailbox keep working.
    pub close_to_tray: bool,
    /// When selfchat starts with the computer, open in the tray without a window.
    pub start_minimized: bool,
    /// The one-time "selfchat is still running in the tray" note has shown.
    pub tray_hint_shown: bool,
    /// Show as Away after this many minutes without using the computer; 0
    /// for never. You're also Away while the computer is locked.
    pub away_after_min: u32,
    /// Holding messages for friends on your mailboxes.
    pub hold: HoldSettings,
    /// Who can reach you without being your friend. Follows you to all
    /// your devices.
    pub privacy: PrivacySettings,
    /// "My messages colour": a `#rrggbb` your own messages are tinted with,
    /// on this device. None: no tint.
    pub my_messages_color: Option<String>,
    /// On a phone: keep a connection open in the background, so messages
    /// arrive and notify while the app is closed. On by default; needs no
    /// one else's servers. Skipped when a push service wakes the phone.
    pub background_connection: bool,
    /// On an Android phone: also let Google's push service wake the phone.
    /// Off by default; Google then sees that this phone gets a message
    /// (never who from or what).
    pub push_via_google: bool,
    /// The column of communities: your order, and folders. Follows you to
    /// all your devices; the communities never see it.
    pub community_rail: Vec<RailEntry>,
    /// You keep your recovery words in a password manager, so that's one of
    /// your ways back in.
    pub words_in_password_manager: bool,
    /// When you made your account you chose friends as your way back in:
    /// ask who, once you have enough of them.
    pub ask_friends_later: bool,
    /// When you last put off setting up a way back in (ms).
    pub recovery_reminded_at: Option<i64>,
}

/// What's behind a chat's messages, or your home screen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Wallpaper {
    /// A colour, a gradient or a picture, in the same forms as a banner.
    pub background: String,
    /// How much it's dimmed, 0 to 100, on top of what keeps text readable.
    pub dim: u8,
    /// How much a picture is blurred, in pixels.
    pub blur: u8,
}

/// A wallpaper and where it shows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PlacedWallpaper {
    /// A chat's id, or "home" for the home screen.
    pub place: String,
    pub wallpaper: Wallpaper,
}

/// One place in the column of communities.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RailEntry {
    /// A community, by its key.
    Community { id: String },
    /// A folder of communities, in order.
    #[serde(rename_all = "camelCase")]
    Folder {
        id: String,
        name: String,
        /// One of the role colours' names (volt, aqua, sky, lilac, rose, amber).
        color: String,
        communities: Vec<String>,
    },
}

impl Settings {
    /// Settings saved by an older version, brought up to date. The old
    /// "Search GIFs directly" switch becomes a GIF search choice: on is
    /// "Mailbox server first, then directly", off is "Through a mailbox
    /// server". Called wherever settings are read from or written to disk.
    pub fn migrated(mut self) -> Self {
        if let Some(direct) = self.gifs_direct.take() {
            self.gifs_search = if direct { GifSearch::MailboxFirst } else { GifSearch::Mailbox };
        }
        self
    }

    /// The GIF relay to search through, if any: selfchat's, or your own
    /// when you gave its address.
    pub fn gif_relay_address(&self) -> Option<String> {
        match self.gif_relay {
            GifRelayChoice::Selfchat => selfchat_gif_relay(),
            GifRelayChoice::Own => self.gif_relay_address.as_deref().map(str::trim).filter(|a| !a.is_empty()).map(str::to_owned),
            GifRelayChoice::None => None,
        }
    }
}

/// selfchat's own GIF relay: its address (`selfchat-gif-relay address`).
/// None until it's running, and then "selfchat's GIF relay" can't be
/// chosen.
pub const SELFCHAT_GIF_RELAY: Option<&str> = None;

/// selfchat's own mailbox server: the lasting link
/// `selfchat-server address` prints. None until it's running, and then
/// "selfchat's mailbox server" isn't offered anywhere.
pub const SELFCHAT_MAILBOX: Option<&str> = None;

/// [`SELFCHAT_GIF_RELAY`], or in a debug build the one in
/// `SELFCHAT_TEST_GIF_RELAY`, to try it before there is one.
pub fn selfchat_gif_relay() -> Option<String> {
    test_address("SELFCHAT_TEST_GIF_RELAY").or_else(|| SELFCHAT_GIF_RELAY.map(str::to_owned))
}

/// [`SELFCHAT_MAILBOX`], or in a debug build the one in
/// `SELFCHAT_TEST_MAILBOX`.
pub fn selfchat_mailbox() -> Option<String> {
    test_address("SELFCHAT_TEST_MAILBOX").or_else(|| SELFCHAT_MAILBOX.map(str::to_owned))
}

/// The id of selfchat's mailbox server, as in [`Mailbox::id`].
pub fn selfchat_mailbox_id() -> Option<String> {
    selfchat_proto::pairing::PairingLink::decode(&selfchat_mailbox()?).ok()?.node
}

/// Never read in a release build.
fn test_address(var: &str) -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var(var).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

/// Which GIF relay searches GIFs when no mailbox server can (Settings ›
/// Files).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum GifRelayChoice {
    /// selfchat's GIF relay.
    #[default]
    Selfchat,
    /// One you run, by its address.
    Own,
    /// No GIF relay.
    None,
}

/// How GIFs are searched (Settings › Files).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum GifSearch {
    /// Through a mailbox server (yours, or a friend's that shares GIF
    /// search), or else a GIF relay, so the GIF service never sees you.
    /// Never directly.
    #[default]
    Mailbox,
    /// Through a mailbox server or GIF relay when one can, directly when
    /// none can.
    MailboxFirst,
    /// Directly from this device, even when a mailbox server could.
    Direct,
}

/// One way of searching GIFs, to try.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GifStep {
    /// A mailbox server.
    Server,
    /// A GIF relay.
    Relay,
    /// Directly from this device.
    Direct,
}

impl GifSearch {
    /// The ways to try, in order, for this choice: a mailbox server, then a
    /// GIF relay, then your own key. "Directly" never asks a server, and
    /// "Through a server" never goes direct.
    pub fn steps(self) -> &'static [GifStep] {
        match self {
            GifSearch::Mailbox => &[GifStep::Server, GifStep::Relay],
            GifSearch::MailboxFirst => &[GifStep::Server, GifStep::Relay, GifStep::Direct],
            GifSearch::Direct => &[GifStep::Direct],
        }
    }
}

/// Who can reach you without being your friend.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct PrivacySettings {
    /// Who can send you a friend request, by your link, your code or from
    /// a group.
    pub friend_requests: RequestsFrom,
    /// Someone who isn't your friend can write to you straight away; off,
    /// their first messages wait as a friend request.
    pub messages_from_anyone: bool,
    /// Someone who isn't your friend can invite you to a group (you still
    /// join or decline); off, only friends can.
    pub invites_from_anyone: bool,
    /// People in your groups see your picture, About me and status too;
    /// off, only friends do (others see your name and colour).
    pub profile_to_groups: bool,
    /// Show the pictures of people who aren't your friends; off, their
    /// initials.
    pub pictures_from_anyone: bool,
    /// Show the first message of a friend request in the list; off, only
    /// the name until you open it.
    pub request_previews: bool,
    /// "Slow down bots": a stranger's first request must carry a proof of
    /// work for you. Off until most apps send one.
    pub require_first_contact_work: bool,
    /// Who can send you a friend request, as switches. Unset (settings from
    /// before 0.6): read from [`Self::friend_requests`].
    #[serde(default)]
    pub requests: Option<RequestSwitches>,
    /// Direct messages from people who aren't your friends. Unset: read
    /// from [`Self::messages_from_anyone`].
    #[serde(default)]
    pub messages: Option<MessagesFrom>,
    /// Who sees your picture, About me and status. Unset: read from
    /// [`Self::profile_to_groups`].
    #[serde(default)]
    pub profile_to: Option<ProfileTo>,
    /// Pictures and files your friends send.
    pub media_from_friends: MediaRule,
    /// Pictures and files from people who aren't your friends.
    pub media_from_others: MediaRule,
    /// Pictures and files from people who aren't your friends, in a
    /// community's channels.
    pub media_from_communities: MediaRule,
    /// Communities whose people can't send you a friend request, even with
    /// "People in your groups and communities" on.
    #[serde(default)]
    pub requests_not_from: Vec<String>,
    /// Direct messages from people in one community, by its id: overrides
    /// [`Self::messages`] for them.
    #[serde(default)]
    pub community_messages: std::collections::BTreeMap<String, MessagesFrom>,
    /// Who sees when you're online.
    pub online_to: OnlineTo,
    /// "Show in communities": their members see when you're online. Until
    /// it's chosen, only when everyone does.
    #[serde(default)]
    pub online_in_communities: Option<bool>,
    /// Communities with a choice of their own, by id: overrides
    /// [`Self::online_in_communities`].
    #[serde(default)]
    pub community_online: std::collections::BTreeMap<String, bool>,
    /// Show when you're typing. Off, you don't see when others are typing
    /// either.
    pub show_typing: bool,
    /// Show IP addresses as dots on screen (Call details, the connection
    /// check), so a screenshot or screen share doesn't give them away. On
    /// by default, and for settings from before it existed.
    pub hide_addresses: bool,
}

impl Default for PrivacySettings {
    fn default() -> Self {
        Self {
            friend_requests: RequestsFrom::Everyone,
            messages_from_anyone: false,
            invites_from_anyone: true,
            profile_to_groups: true,
            pictures_from_anyone: true,
            request_previews: true,
            require_first_contact_work: false,
            requests: Some(RequestSwitches { link: true, friends_of_friends: true, groups: true }),
            messages: Some(MessagesFrom::Request),
            profile_to: Some(ProfileTo::SmallGroups),
            media_from_friends: MediaRule::Show,
            media_from_others: MediaRule::Blur,
            media_from_communities: MediaRule::Blur,
            requests_not_from: Vec::new(),
            community_messages: std::collections::BTreeMap::new(),
            online_to: OnlineTo::Everyone,
            online_in_communities: None,
            community_online: std::collections::BTreeMap::new(),
            show_typing: true,
            hide_addresses: true,
        }
    }
}

impl PrivacySettings {
    /// Who can send you a friend request now.
    pub fn requests_now(&self) -> RequestSwitches {
        self.requests.unwrap_or(match self.friend_requests {
            RequestsFrom::Everyone => RequestSwitches { link: true, friends_of_friends: true, groups: true },
            RequestsFrom::GroupMembers => RequestSwitches { link: false, friends_of_friends: false, groups: true },
            RequestsFrom::Nobody => RequestSwitches { link: false, friends_of_friends: false, groups: false },
        })
    }

    /// Whether a community's members may see when you're online.
    pub fn online_in(&self, community: &str) -> bool {
        self.online_to != OnlineTo::Nobody
            && self
                .community_online
                .get(community)
                .copied()
                .or(self.online_in_communities)
                .unwrap_or(self.online_to == OnlineTo::Everyone)
    }

    pub fn messages_now(&self) -> MessagesFrom {
        self.messages.unwrap_or(if self.messages_from_anyone { MessagesFrom::Anyone } else { MessagesFrom::Request })
    }

    pub fn profile_now(&self) -> ProfileTo {
        self.profile_to.unwrap_or(if self.profile_to_groups { ProfileTo::Groups } else { ProfileTo::Friends })
    }

    /// Fills the new choices from the old fields, and the old fields from
    /// the new choices, so devices on older versions keep reading them.
    pub fn normalized(mut self) -> Self {
        let r = self.requests_now();
        let m = self.messages_now();
        let p = self.profile_now();
        self.requests = Some(r);
        self.messages = Some(m);
        self.profile_to = Some(p);
        self.friend_requests = if r.link || r.friends_of_friends {
            RequestsFrom::Everyone
        } else if r.groups {
            RequestsFrom::GroupMembers
        } else {
            RequestsFrom::Nobody
        };
        self.messages_from_anyone = m == MessagesFrom::Anyone;
        self.profile_to_groups = p != ProfileTo::Friends;
        self
    }
}

/// Who can send you a friend request. Any that's on lets them; with all
/// off, your link and code stop working for new people, and you can still
/// add others yourself.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RequestSwitches {
    /// Anyone with your link or code.
    pub link: bool,
    /// Someone who shares a friend with you: their request says who you
    /// both know.
    pub friends_of_friends: bool,
    /// People in your groups and communities (except the communities in
    /// [`PrivacySettings::requests_not_from`]).
    pub groups: bool,
}

/// Direct messages from people who aren't your friends.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MessagesFrom {
    /// Their messages don't reach you; a request shows only their name.
    Off,
    /// Their messages wait in Requests, quietly.
    Request,
    /// People from a shared group or community can write to you straight
    /// away.
    Anyone,
}

/// Who sees your picture, About me and status. Everyone else sees your
/// name and colour.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ProfileTo {
    /// Friends and everyone in your groups and communities.
    Groups,
    /// Friends, and groups and communities of up to [`SMALL_GROUP`] people.
    SmallGroups,
    /// Friends only.
    Friends,
}

/// Groups and communities up to this size count as small, for
/// [`ProfileTo::SmallGroups`].
pub const SMALL_GROUP: usize = 200;

/// How pictures and files from someone show.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MediaRule {
    /// Pictures show, and files download as usual.
    Show,
    /// Pictures are blurred until you click them; files wait until you
    /// download them.
    Blur,
    /// Nothing downloads until you choose to.
    DontDownload,
}

/// Who sees when you're online.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum OnlineTo {
    /// Friends and people in your groups.
    Everyone,
    /// Friends only.
    Friends,
    /// Nobody: you show as offline, and Away doesn't apply.
    Nobody,
}

/// Who can send you a friend request.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RequestsFrom {
    /// Anyone with your link or code, and people in your groups.
    Everyone,
    /// Only people you're in a group with.
    GroupMembers,
    /// Nobody: only you can add friends.
    Nobody,
}

/// "Hold messages for my friends" and its details. Limits left unset are
/// unlimited.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct HoldSettings {
    pub on: bool,
    /// All friends, or only `chosen`.
    pub everyone: bool,
    pub chosen: Vec<String>,
    /// Space for each person, in MB.
    pub per_person_mb: Option<u32>,
    /// Space for everyone together, in MB.
    pub total_mb: Option<u32>,
    /// Keep mail this many days; None keeps it until it's collected.
    pub keep_days: Option<u32>,
    /// When full: delete the oldest mail (true) or refuse new mail.
    pub delete_oldest: bool,
    /// Which of your mailboxes hold friends' mail, in the order friends
    /// should try them (mailbox ids). None: all of them.
    pub mailboxes: Option<Vec<String>>,
}

impl HoldSettings {
    /// The mailboxes, out of `all`, that hold friends' mail, in order.
    pub fn holding_on<'a>(&self, all: &'a [String]) -> Vec<&'a String> {
        match &self.mailboxes {
            None => all.iter().collect(),
            Some(list) => list.iter().filter_map(|id| all.iter().find(|a| *a == id)).collect(),
        }
    }
}

impl Default for HoldSettings {
    fn default() -> Self {
        Self {
            on: false,
            everyone: true,
            chosen: Vec::new(),
            per_person_mb: Some(1024),
            total_mb: Some(10 * 1024),
            keep_days: Some(30),
            delete_oldest: false,
            mailboxes: None,
        }
    }
}

/// The status you choose in the status menu.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum UserStatus {
    #[default]
    Online,
    Away,
    /// No notifications; friends see you're busy.
    DoNotDisturb,
    /// You look offline but still get messages.
    Invisible,
}

/// What you see next to a friend's name.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Presence {
    Online,
    Away,
    Busy,
    #[default]
    Offline,
    /// Not heard from yet since this app started (or since they were
    /// added); becomes Offline once their devices have been tried.
    Checking,
}

/// Whether this kind of device can run a built-in mailbox: computers can,
/// phones and tablets can't (it would only hold mail while the app is open).
pub const BUILTIN_MAILBOX_HERE: bool = !cfg!(any(target_os = "android", target_os = "ios"));

impl Default for Settings {
    fn default() -> Self {
        Self {
            // Light or dark with the computer, until you pick one.
            theme: Theme::System,
            layout: AppLayout::Tabs,
            // On by default on computers: mail for your phone and for
            // friends waits there while it's on, with nothing to set up.
            // Phones have none (it would only work while the app is open).
            builtin_mailbox: BUILTIN_MAILBOX_HERE,
            stay_awake: true,
            auto_download_mb: 50,
            photo_max_px: 2560,
            status: UserStatus::Online,
            status_until: None,
            sound_messages: true,
            sound_sent: false,
            sound_volume: 100,
            // The quiet note in the chat you're reading is off until you want it.
            sounds_off: vec!["reading".into()],
            ring_volume: 100,
            ring_on_dnd: false,
            gifs_search: GifSearch::default(),
            gif_relay: GifRelayChoice::default(),
            gif_relay_address: None,
            gifs_direct: None,
            auto_backup: true,
            close_to_tray: true,
            start_minimized: true,
            tray_hint_shown: false,
            away_after_min: 10,
            hold: HoldSettings::default(),
            privacy: PrivacySettings::default(),
            my_messages_color: None,
            background_connection: true,
            push_via_google: false,
            community_rail: Vec::new(),
            words_in_password_manager: false,
            ask_friends_later: false,
            recovery_reminded_at: None,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Ok,
    Warning,
    Problem,
    /// Not built yet in this version of the app.
    NotYet,
}

/// One line on the connection check screen.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CheckItem {
    pub id: String,
    pub label: String,
    pub state: CheckState,
    pub detail: String,
    /// Button text for a one-click fix, if there is one.
    pub fix: Option<String>,
    /// The settings page the fix opens, such as `"node"` (Mailbox).
    #[serde(default)]
    pub fix_page: Option<String>,
    /// Which part of the check it's in: `"device"`, `"friends"` or
    /// `"mailboxes"`.
    #[serde(default)]
    pub group: String,
}

/// Pushed to the UI when something changes, so it can refresh.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CoreEvent {
    /// Another trusted device removed this one from the account.
    SignedOut,
    /// The chat list changed (new chat, title, members, last message).
    Chats,
    /// Messages in one chat changed (new message, delivered, read).
    #[serde(rename_all = "camelCase")]
    Messages { chat_id: String },
    /// Network status changed.
    Network,
    /// Backup storage, or how backing up to it is going, changed.
    Backups,
    /// A new message from someone else, for a notification.
    #[serde(rename_all = "camelCase")]
    Incoming {
        chat_id: String,
        chat_title: String,
        author: String,
        body: String,
        mentions_me: bool,
        muted: bool,
        /// It's a call you missed, so the app plays the missed-call sound.
        missed_call: bool,
    },
    /// Your profile changed on another of your devices.
    Profile,
    /// One of your messages couldn't be sent.
    #[serde(rename_all = "camelCase")]
    SendFailed { chat_id: String },
    /// Someone started or stopped typing in a chat.
    #[serde(rename_all = "camelCase")]
    Typing { chat_id: String },
    /// Something changed in a community on a community server: read it
    /// again. `channel` names the channel whose messages changed, if any.
    #[serde(rename_all = "camelCase")]
    Community { community_id: String, channel: Option<String> },
    /// A new message from someone else in a community's channel (comes with
    /// a `Community` event for the same channel). `author` is their
    /// identity; `text` is the start of the message (or its file's name).
    #[serde(rename_all = "camelCase")]
    CommunityMessage { community_id: String, channel: String, message_id: String, author: String, text: String, mentions_me: bool },
    /// Someone is typing in a community's channel. Live only: it stops
    /// showing after a few seconds without another.
    #[serde(rename_all = "camelCase")]
    CommunityTyping { community_id: String, channel: String, identity: String },
    /// Who's talking in a community's voice channel now, by identity;
    /// empty once nobody is. Comes whether or not you're in it, and repeats
    /// while someone talks: it stops showing after a few seconds without
    /// another.
    #[serde(rename_all = "camelCase")]
    CommunityTalking { community_id: String, channel: String, talking: Vec<String> },
    /// Your devices changed (one linked, removed or seen).
    Devices,
    /// A device signed in to your account without you adding it from this
    /// one: ask whether it was you.
    #[serde(rename_all = "camelCase")]
    NewDevice { device: String },
    /// The call on this device started, changed or ended.
    Call,
    /// A moderator moved you, took you out of a voice channel, or turned
    /// your microphone off or on.
    VoiceNotice { community: String, notice: VoiceNotice },
    /// A call ended in a way worth a sound of its own. Comes just before the
    /// `Call` event that says it ended.
    #[serde(rename_all = "camelCase")]
    CallTrouble { call_id: String, trouble: CallTrouble },
    /// Friend recovery changed: who holds a share of yours, or whose you hold.
    Recovery,
    /// Your favourite GIFs changed on another of your devices, or one of
    /// them arrived here.
    GifFavorites,
    /// How many files are still on their way to this device changed.
    FilesLeft,
}

/// How messages reach the others in a chat right now.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ChatPath {
    /// Straight between your devices, not through a relay.
    pub direct: bool,
    /// Through a relay, but only just connected: a direct way is usually
    /// found within seconds, so the app says it's still connecting.
    pub settling: bool,
    /// Round-trip time, once known.
    pub rtt_ms: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    /// The network layer is running.
    pub started: bool,
    /// Connected to a relay or reachable directly.
    pub online: bool,
    /// The relay this device uses as its home, if any.
    pub relay: Option<String>,
    /// This device's address is published to the Mainline DHT.
    pub published: bool,
    /// Requests waiting in the outbox.
    pub outbox: u32,
    /// This device is on a Tailscale network, so your other devices on it
    /// connect directly.
    #[serde(default)]
    pub tailscale: bool,
    /// Changes when this device's network addresses change (another Wi-Fi,
    /// a VPN, another place), for the app lock. Empty until known. Not the
    /// addresses themselves.
    #[serde(default)]
    pub network_id: String,
    /// UDP gets out of this network, so direct connections can work. `None`
    /// until the first network report.
    #[serde(default)]
    pub udp: Option<bool>,
    /// The router gives each server a different outside address (a
    /// "symmetric" or carrier-grade NAT), so direct connections often fail
    /// and calls go through a relay. `None` until known.
    #[serde(default)]
    pub strict_nat: Option<bool>,
    /// Round trip to the home relay, in milliseconds.
    #[serde(default)]
    pub relay_ms: Option<u32>,
    /// The home relay is one your mailbox server runs.
    #[serde(default)]
    pub own_relay: bool,
    /// A captive portal (a hotel or café sign-in page) is in the way.
    #[serde(default)]
    pub captive_portal: bool,
}

/// A page of GIFs from GIF search; ask for page `next` for more.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GifPage {
    pub gifs: Vec<GifInfo>,
    pub next: Option<u32>,
}

/// How GIF search works right now, for the GIF button and Settings.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GifStatus {
    /// `"own"` (your mailbox server), `"friend"` (a friend's), `"relay"`
    /// (selfchat's GIF relay), `"ownRelay"` (your own GIF relay),
    /// `"direct"`, or `"none"`.
    pub route: String,
    /// The friend whose mailbox server it goes through.
    pub friend: Option<String>,
    /// You can search directly (you added a GIF key).
    pub direct_available: bool,
    /// This version knows selfchat's GIF relay.
    pub selfchat_relay: bool,
}

/// Which GIF service your own GIF key is for.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum GifKeyService {
    Klipy,
    Giphy,
}

/// A GIF found by GIF search. Sizes in pixels.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GifInfo {
    pub id: String,
    /// What it shows, for screen readers and the file name.
    pub title: String,
    pub width: u32,
    pub height: u32,
}

/// One of your mailbox servers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Mailbox {
    /// The node's iroh id, base64url.
    pub id: String,
    /// The name you gave it, as it last told us.
    pub name: Option<String>,
    /// The built-in mailbox on this device.
    pub builtin: bool,
    /// The built-in mailbox on another device of yours: that device's name.
    pub builtin_on: Option<String>,
    /// selfchat's own mailbox server ([`SELFCHAT_MAILBOX`]).
    pub selfchat: bool,
    /// What it can do (`"name"`, `"setup"`, …), once known.
    pub features: Vec<String>,
    pub added_at: i64,
    /// When this device last reached it, if ever.
    pub last_seen: Option<i64>,
    /// Reached in the last few minutes.
    pub online: bool,
}

/// Setting up a server with a command to paste: what to put in it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxSetup {
    /// The setup token, for `SELFCHAT_SETUP`.
    pub token: String,
    /// When it stops working (ms since the epoch).
    pub expires: i64,
}

/// How setting up a server is going.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxSetupState {
    /// Waiting for a server to connect with this.
    pub waiting: Option<MailboxSetup>,
    /// The server that just connected and paired.
    pub paired: Option<String>,
    /// Why the last try failed.
    pub error: Option<String>,
}

/// Which version one of your servers runs, and whether a newer one is out.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct VersionStatus {
    /// What the server said it runs; None if it didn't say.
    pub version: Option<String>,
    /// Its newest release; None if it couldn't be found out.
    pub latest: Option<String>,
    /// A newer release is out than the server runs.
    pub outdated: bool,
}

/// Everything the details page shows about one of your mailboxes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxDetails {
    pub node: Mailbox,
    /// The selfchat-server version it runs, and whether a newer one is out.
    pub version: VersionStatus,
    /// When it started (ms since the epoch); from 0.12.
    pub started_at: Option<i64>,
    pub connection: Option<MailboxConnection>,
    pub holds: Option<MailboxHolds>,
    /// Why it couldn't be reached just now.
    pub error: Option<String>,
}

/// How this device reaches a mailbox right now.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxConnection {
    /// Straight to it (true) or through a relay.
    pub direct: bool,
    /// Round trip, in milliseconds.
    pub rtt_ms: Option<u32>,
    /// The address or relay used.
    pub via: Option<String>,
}

/// What a mailbox holds.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxHolds {
    pub devices: Vec<MailboxDevice>,
    pub mail_waiting: u64,
    pub mail_bytes: u64,
    pub files: u64,
    pub file_bytes: u64,
    pub backups: u64,
    pub backup_bytes: u64,
    pub disk_used: u64,
    pub disk_free: Option<u64>,
}

/// One of your devices, as a mailbox knows it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MailboxDevice {
    pub id: String,
    /// Its name on your account, or "A device you removed".
    pub name: String,
    pub this_device: bool,
    /// Last time it contacted the mailbox (ms since the epoch).
    pub last_seen: i64,
    /// Messages waiting for it.
    pub waiting: u64,
}

/// One of the devices on your account.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    /// The device's id, base64url.
    pub id: String,
    pub name: String,
    /// The device you're using.
    pub this_device: bool,
    /// When it signed in.
    pub added_at: i64,
    pub last_seen: Option<i64>,
    pub online: bool,
    /// How it signed in, when that's known.
    pub signed_in: Option<SignInWay>,
    /// It signed in without you adding it here, and is waiting for you to
    /// say whether it was you.
    pub is_new: bool,
    /// What it runs on: "android", "windows", "macos", "linux" or "ios".
    /// None until it says.
    pub platform: Option<String>,
    /// Its version of selfchat, like "0.29.3". None until it says.
    pub version: Option<String>,
}

/// How a device signed in to its account.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SignInWay {
    /// The account was made on it.
    Created,
    /// With the recovery words.
    Words,
    /// With friends' help.
    Friends,
    /// Added from another of your devices.
    Linked,
}

impl SignInWay {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Words => "words",
            Self::Friends => "friends",
            Self::Linked => "linked",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        [Self::Created, Self::Words, Self::Friends, Self::Linked].into_iter().find(|w| w.as_str() == s)
    }
}

#[cfg(test)]
mod gif_search_tests {
    use super::*;

    #[test]
    fn each_choice_tries_exactly_the_ways_it_names() {
        // "Directly" never asks a mailbox server, even when one could.
        assert_eq!(GifSearch::Direct.steps(), &[GifStep::Direct]);
        // "Through a server": a mailbox server, then a GIF relay, never direct.
        assert_eq!(GifSearch::Mailbox.steps(), &[GifStep::Server, GifStep::Relay]);
        // "Server first, then directly" tries them in that order.
        assert_eq!(GifSearch::MailboxFirst.steps(), &[GifStep::Server, GifStep::Relay, GifStep::Direct]);
    }

    #[test]
    fn the_gif_relay_is_selfchats_your_own_or_none() {
        let mut s = Settings::default();
        assert_eq!(s.gif_relay, GifRelayChoice::Selfchat);
        assert_eq!(s.gif_relay_address(), SELFCHAT_GIF_RELAY.map(str::to_owned));
        s.gif_relay = GifRelayChoice::Own;
        assert_eq!(s.gif_relay_address(), None, "no address given yet");
        s.gif_relay_address = Some("  abc  ".into());
        assert_eq!(s.gif_relay_address().as_deref(), Some("abc"));
        s.gif_relay = GifRelayChoice::None;
        assert_eq!(s.gif_relay_address(), None);
        // Settings saved before there was a choice get selfchat's.
        let old: Settings = serde_json::from_str(r#"{"gifsSearch":"mailbox"}"#).unwrap();
        assert_eq!(old.gif_relay, GifRelayChoice::Selfchat);
        assert_eq!(serde_json::to_string(&GifRelayChoice::Own).unwrap(), r#""own""#);
    }

    #[test]
    fn new_installs_search_through_a_mailbox_server() {
        assert_eq!(Settings::default().gifs_search, GifSearch::Mailbox);
    }

    #[test]
    fn the_choice_is_saved_under_plain_names() {
        for (choice, name) in [(GifSearch::Mailbox, "mailbox"), (GifSearch::MailboxFirst, "mailboxFirst"), (GifSearch::Direct, "direct")] {
            assert_eq!(serde_json::to_string(&choice).unwrap(), format!("\"{name}\""));
        }
    }

    #[test]
    fn the_old_switch_migrates() {
        let on: Settings = serde_json::from_str(r#"{"gifsDirect":true}"#).unwrap();
        assert_eq!(on.migrated().gifs_search, GifSearch::MailboxFirst);
        let off: Settings = serde_json::from_str(r#"{"gifsDirect":false}"#).unwrap();
        assert_eq!(off.migrated().gifs_search, GifSearch::Mailbox);
        // A choice already made is left alone.
        let chosen: Settings = serde_json::from_str(r#"{"gifsSearch":"direct"}"#).unwrap();
        assert_eq!(chosen.migrated().gifs_search, GifSearch::Direct);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_limits_snap_to_the_choices_there_are() {
        let odd = VideoSettings { camera: Some(String::new()), camera_name: Some("Old".into()), max_height: 2000, max_fps: 50, ..Default::default() }.cleaned();
        assert_eq!((odd.max_height, odd.max_fps), (2160, 60));
        assert_eq!(VideoSettings { max_height: 100, max_fps: 5, ..Default::default() }.cleaned().max_height, 0, "near nothing is automatic");
        assert_eq!((odd.camera, odd.camera_name), (None, None), "no camera, no name");
        let fine = VideoSettings { camera: Some("abc".into()), camera_name: Some("Desk camera".into()), max_height: 360, max_fps: 24, hardware_acceleration: false, codec: Some("av1".into()) };
        assert_eq!(fine.clone().cleaned(), fine);
        let old: VideoSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(old, VideoSettings::default(), "settings from before video read as the defaults");
        let before: VideoSettings = serde_json::from_str(r#"{"maxHeight":720,"maxFps":30}"#).unwrap();
        assert!(before.hardware_acceleration, "settings saved before the switch keep the graphics card on");
        assert_eq!(before.codec, None, "and pick the codec automatically");
        let odd_codec = VideoSettings { codec: Some("mpeg2".into()), ..Default::default() }.cleaned();
        assert_eq!(odd_codec.codec, None, "an unknown codec is automatic");
    }

    #[test]
    fn addresses_are_hidden_by_default_and_for_older_settings() {
        assert!(PrivacySettings::default().hide_addresses);
        // Settings saved before the switch existed.
        let old: PrivacySettings = serde_json::from_str(r#"{"showTyping":false}"#).unwrap();
        assert!(old.hide_addresses);
        assert!(!old.show_typing);
    }
}
