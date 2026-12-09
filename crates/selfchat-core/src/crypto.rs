//! Small symmetric helpers. MLS (OpenMLS) handles message encryption between
//! people; this module covers local secrets such as backup files.

use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use zeroize::Zeroizing;

use crate::error::{Error, Result};

pub const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 24;

pub type Key = Zeroizing<[u8; KEY_LEN]>;

pub fn random_key() -> Key {
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    OsRng.fill_bytes(key.as_mut());
    key
}

/// Encrypts with XChaCha20-Poly1305. Output is `nonce || ciphertext`.
pub fn seal(key: &[u8; KEY_LEN], plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let mut nonce = [0u8; NONCE_LEN];
    OsRng.fill_bytes(&mut nonce);
    let ct = cipher
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: plaintext, aad })
        .map_err(|_| Error::Crypto)?;
    let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}

/// Reverses [`seal`]. Fails if the key is wrong or the data was changed.
pub fn open(key: &[u8; KEY_LEN], sealed: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    if sealed.len() < NONCE_LEN {
        return Err(Error::Crypto);
    }
    let (nonce, ct) = sealed.split_at(NONCE_LEN);
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(XNonce::from_slice(nonce), Payload { msg: ct, aad })
        .map_err(|_| Error::Crypto)
}

const SEALED_TO: &str = "selfchat/sealed-to-identity/v1";

/// Seals `plain` so only the holder of the identity key `to` can open it:
/// an ephemeral X25519 key agrees a secret with the identity key's
/// Montgomery form, and the rest is [`seal`]. Output is
/// `ephemeral public key || nonce || ciphertext`. Used for mail left on
/// mailboxes, so a mailbox can't see who sent it.
pub fn seal_to(to: &ed25519_dalek::VerifyingKey, plain: &[u8]) -> Result<Vec<u8>> {
    let eph = random_key();
    let eph_pub = x25519_dalek::x25519(*eph, x25519_dalek::X25519_BASEPOINT_BYTES);
    let them = to.to_montgomery().to_bytes();
    let key = sealed_key(&x25519_dalek::x25519(*eph, them), &eph_pub, &them);
    let mut out = eph_pub.to_vec();
    out.extend(seal(&key, plain, SEALED_TO.as_bytes())?);
    Ok(out)
}

/// Opens what [`seal_to`] sealed, with the identity key's 32-byte seed.
pub fn open_sealed(identity_seed: &[u8; KEY_LEN], sealed: &[u8]) -> Result<Vec<u8>> {
    if sealed.len() < 32 {
        return Err(Error::Crypto);
    }
    let (eph_pub, rest) = sealed.split_at(32);
    let eph_pub: [u8; 32] = eph_pub.try_into().map_err(|_| Error::Crypto)?;
    let signing = ed25519_dalek::SigningKey::from_bytes(identity_seed);
    let me = signing.verifying_key().to_montgomery().to_bytes();
    let scalar = Zeroizing::new(signing.to_scalar_bytes());
    let key = sealed_key(&x25519_dalek::x25519(*scalar, eph_pub), &eph_pub, &me);
    open(&key, rest, SEALED_TO.as_bytes())
}

fn sealed_key(shared: &[u8; 32], eph_pub: &[u8; 32], to: &[u8; 32]) -> Key {
    let mut material = Zeroizing::new(Vec::with_capacity(96));
    material.extend_from_slice(shared);
    material.extend_from_slice(eph_pub);
    material.extend_from_slice(to);
    Zeroizing::new(blake3::derive_key(SEALED_TO, &material))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_to_an_identity_opens_only_with_it() {
        let alice = selfchat_proto::identity::RecoveryWords::generate();
        let bob = selfchat_proto::identity::RecoveryWords::generate();
        let alice_key = alice.identity().id().verifying_key().unwrap();
        let seed = alice.derive(selfchat_proto::identity::LABEL_IDENTITY);
        let sealed = seal_to(&alice_key, b"for Alice").unwrap();
        assert_eq!(open_sealed(&seed, &sealed).unwrap(), b"for Alice");
        assert!(open_sealed(&bob.derive(selfchat_proto::identity::LABEL_IDENTITY), &sealed).is_err());
        // Each seal looks different, so two deposits can't be matched up.
        assert_ne!(seal_to(&alice_key, b"for Alice").unwrap(), sealed);
    }

    /// Mail sealed before a crypto crate update still opens after it.
    #[test]
    fn sealed_before_an_update_still_opens() {
        let alice = selfchat_proto::identity::RecoveryWords::from_entropy(&[7; 32]);
        let seed = alice.derive(selfchat_proto::identity::LABEL_IDENTITY);
        let sealed = hex::decode(SEALED_BEFORE).unwrap();
        assert_eq!(open_sealed(&seed, &sealed).unwrap(), b"sealed before the update");
    }

    /// Prints a new value for `SEALED_BEFORE`.
    #[test]
    #[ignore]
    fn print_sealed_before() {
        let alice = selfchat_proto::identity::RecoveryWords::from_entropy(&[7; 32]);
        let key = alice.identity().id().verifying_key().unwrap();
        println!("{}", hex::encode(seal_to(&key, b"sealed before the update").unwrap()));
    }

    const SEALED_BEFORE: &str = "eff59fdcc7f95c75020d744fed237502aa7f79cfd8f6d52def62c90847883537de308f8c5a7286f3f2b350c8a0d13579ebcd22dfbdb425059ea859d848c318bd7162c1ac06c97fe596e5c0fc5d43fd7c93231a3ba46ccfc05a34cf7ba550bc1b";

    #[test]
    fn round_trip_and_tamper() {
        let key = random_key();
        let sealed = seal(&key, b"hello", b"aad").unwrap();
        assert_eq!(open(&key, &sealed, b"aad").unwrap(), b"hello");
        assert!(open(&key, &sealed, b"other").is_err());
        let mut bad = sealed.clone();
        *bad.last_mut().unwrap() ^= 1;
        assert!(open(&key, &bad, b"aad").is_err());
        assert!(open(&random_key(), &sealed, b"aad").is_err());
    }
}
