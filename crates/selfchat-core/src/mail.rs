//! Mail left on a mailbox server for a device that's off.
//!
//! A mailbox can't read what it holds, and anyone can leave mail there, so
//! the certificate inside a request proves nothing on its own: certificates
//! are public. Mail is therefore signed by the device that sent it, over
//! the whole request and the person it's for. The receiving app checks the
//! signature against the certificate before acting on anything.
//!
//! The signature travels as one extra field, `mailSig`, on the request's
//! JSON, so apps from before this still read the request (and ignore the
//! field). It's made over the request as JSON without that field, written
//! out by `serde_json` the same way on both sides.
//!
//! Only MLS messages may arrive unsigned (from apps before this): the
//! encryption checks who sent those itself.

use selfchat_proto::dm::{self, Request};
use selfchat_proto::identity::DeviceKey;
use serde_json::Value;

use crate::{Error, Result};

const LABEL: &str = "selfchat/mail/v1";
const SIG_FIELD: &str = "mailSig";

fn signed_bytes(to: &str, request: &[u8]) -> Vec<u8> {
    let mut out = format!("{LABEL}\n{to}\n").into_bytes();
    out.extend_from_slice(request);
    out
}

/// `req` as JSON for a mailbox, signed by `device` for the person `to`
/// (their identity id).
pub(crate) fn sign(device: &DeviceKey, to: &str, req: &Request) -> Result<Vec<u8>> {
    let mut value = serde_json::to_value(req)?;
    let plain = serde_json::to_vec(&value)?;
    let sig = device.sign(&signed_bytes(to, &plain));
    value
        .as_object_mut()
        .ok_or_else(|| Error::Protocol("A request isn't an object.".into()))?
        .insert(SIG_FIELD.into(), Value::String(dm::encode_bytes(&sig.to_bytes())));
    Ok(serde_json::to_vec(&value)?)
}

/// Mail as collected from a mailbox.
#[derive(Debug)]
pub(crate) struct Opened {
    pub request: Request,
    /// Signed by the device its certificate names, for one of `me`.
    pub signed: bool,
}

/// Reads mail collected from a mailbox. `me` is who it may be for: your
/// identity, and the one you replaced if mail may still be sealed to it.
/// None if it can't be read, or carries a signature that doesn't check out.
pub(crate) fn open(bytes: &[u8], me: &[String]) -> Option<Opened> {
    let mut value: Value = serde_json::from_slice(bytes).ok()?;
    let sig = value.as_object_mut()?.remove(SIG_FIELD);
    let plain = serde_json::to_vec(&value).ok()?;
    let request: Request = serde_json::from_value(value).ok()?;
    let Some(sig) = sig else {
        return Some(Opened { request, signed: false });
    };
    let sig = dm::decode_bytes(sig.as_str()?).ok()?;
    let sig = ed25519_dalek::Signature::from_slice(&sig).ok()?;
    let key = request.from().device_id()?.verifying_key()?;
    let ok = me.iter().any(|to| key.verify_strict(&signed_bytes(to, &plain), &sig).is_ok());
    ok.then_some(Opened { request, signed: true })
}

#[cfg(test)]
mod tests {
    use super::*;
    use selfchat_proto::identity::RecoveryWords;

    fn ping(words: &RecoveryWords, device: &DeviceKey) -> Request {
        Request::Typing { from: words.identity().certify(device, 1), chat: "c".into(), typing: true }
    }

    #[test]
    fn signed_mail_opens_only_for_its_person_and_unchanged() {
        let words = RecoveryWords::generate();
        let device = DeviceKey::generate();
        let req = ping(&words, &device);
        let bytes = sign(&device, "alice", &req).unwrap();

        let opened = open(&bytes, &["alice".into()]).unwrap();
        assert!(opened.signed);
        assert_eq!(opened.request, req);
        // Older apps read it as a plain request.
        assert_eq!(serde_json::from_slice::<Request>(&bytes).unwrap(), req);

        // For someone else: refused.
        assert!(open(&bytes, &["bob".into()]).is_none());
        // Changed on the way: refused.
        let changed = String::from_utf8(bytes).unwrap().replace("\"typing\":true", "\"typing\":false");
        assert!(open(changed.as_bytes(), &["alice".into()]).is_none());
    }

    #[test]
    fn someone_elses_certificate_with_their_own_signature_is_refused() {
        // Mallory copies Alice's public certificate and signs with her own key.
        let alice = RecoveryWords::generate();
        let alice_device = DeviceKey::generate();
        let mallory_device = DeviceKey::generate();
        let forged = ping(&alice, &alice_device);
        let bytes = sign(&mallory_device, "bob", &forged).unwrap();
        assert!(open(&bytes, &["bob".into()]).is_none());
    }

    #[test]
    fn unsigned_mail_opens_as_unsigned() {
        let words = RecoveryWords::generate();
        let req = ping(&words, &DeviceKey::generate());
        let opened = open(&serde_json::to_vec(&req).unwrap(), &["alice".into()]).unwrap();
        assert!(!opened.signed);
    }
}
