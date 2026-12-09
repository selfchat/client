//! MLS (RFC 9420) through OpenMLS.
//!
//! A DM is a group of two people and every device is a member, so one
//! message reaches all of a person's devices. A device's MLS signature key
//! is its device key, and its MLS credential is its [`DeviceCert`], which the
//! identity key signs. Every member a group admits is checked: the
//! certificate must verify and must name the leaf's signature key.
//!
//! OpenMLS keeps its state in a [`MemoryStorage`]; we snapshot it into the
//! SQLCipher database after every change, so it is encrypted at rest.

use openmls::prelude::tls_codec::{Deserialize as TlsDeserialize, Serialize as TlsSerialize};
use openmls::prelude::{
    BasicCredential, Ciphersuite, Credential, CredentialWithKey, GroupId, KeyPackage, KeyPackageIn, LeafNodeParameters, MlsGroup,
    MlsGroupCreateConfig, MlsGroupJoinConfig, MlsMessageBodyIn, MlsMessageIn, OpenMlsProvider,
    ProcessedMessageContent, ProtocolVersion, SenderRatchetConfiguration, SignatureScheme, StagedWelcome,
};
use openmls_basic_credential::SignatureKeyPair;
use openmls_memory_storage::MemoryStorage;
use openmls_rust_crypto::RustCrypto;
use selfchat_proto::identity::{DeviceCert, DeviceKey};

use crate::error::{Error, Result};

const CIPHERSUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
/// Late messages from up to this many epochs back still decrypt.
const MAX_PAST_EPOCHS: usize = 16;

fn mls<E: std::fmt::Display>(e: E) -> Error {
    Error::Mls(e.to_string())
}

/// Writes the storage map as: count, then (key length, key, value length,
/// value) per entry, all lengths big-endian u32.
fn save_storage(storage: &MemoryStorage) -> Vec<u8> {
    let values = storage.values.read().expect("storage lock");
    let mut out = Vec::new();
    out.extend_from_slice(&(values.len() as u32).to_be_bytes());
    for (k, v) in values.iter() {
        out.extend_from_slice(&(k.len() as u32).to_be_bytes());
        out.extend_from_slice(k);
        out.extend_from_slice(&(v.len() as u32).to_be_bytes());
        out.extend_from_slice(v);
    }
    out
}

fn load_storage(mut bytes: &[u8]) -> Result<MemoryStorage> {
    fn take<'a>(b: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
        if b.len() < n {
            return Err(Error::Mls("saved encryption state is damaged".into()));
        }
        let (head, rest) = b.split_at(n);
        *b = rest;
        Ok(head)
    }
    fn len(b: &mut &[u8]) -> Result<usize> {
        Ok(u32::from_be_bytes(take(b, 4)?.try_into().expect("4 bytes")) as usize)
    }
    let storage = MemoryStorage::default();
    {
        let mut values = storage.values.write().expect("storage lock");
        for _ in 0..len(&mut bytes)? {
            let k = len(&mut bytes)?;
            let key = take(&mut bytes, k)?.to_vec();
            let v = len(&mut bytes)?;
            values.insert(key, take(&mut bytes, v)?.to_vec());
        }
    }
    Ok(storage)
}

pub struct Provider {
    crypto: RustCrypto,
    storage: MemoryStorage,
}

impl OpenMlsProvider for Provider {
    type CryptoProvider = RustCrypto;
    type RandProvider = RustCrypto;
    type StorageProvider = MemoryStorage;

    fn storage(&self) -> &Self::StorageProvider {
        &self.storage
    }
    fn crypto(&self) -> &Self::CryptoProvider {
        &self.crypto
    }
    fn rand(&self) -> &Self::RandProvider {
        &self.crypto
    }
}

/// What processing an incoming MLS message produced.
pub enum Processed {
    /// Decrypted application data from `sender`.
    App { sender: DeviceCert, data: Vec<u8> },
    /// A commit was applied: the devices it added and removed. `removed_me`
    /// is true if it removed this device.
    Commit { sender: DeviceCert, removed_me: bool, added: Vec<DeviceCert>, removed: Vec<DeviceCert> },
    /// The message belongs to an epoch this device hasn't reached yet; keep
    /// it and try again after the next commit.
    Later,
    /// Nothing to do (a proposal, or a message for an epoch long gone).
    Ignored,
}

pub struct Mls {
    provider: Provider,
    signer: SignatureKeyPair,
    credential: CredentialWithKey,
}

/// Reads and verifies the certificate in a member's credential, checking it
/// names `signature_key`.
pub fn cert_for(credential: &Credential, signature_key: &[u8]) -> Result<DeviceCert> {
    let cert: DeviceCert = serde_json::from_slice(credential.serialized_content()).map_err(|_| Error::UntrustedMember)?;
    let device = cert.device_id().ok_or(Error::UntrustedMember)?;
    if !cert.verify() || device.0.as_slice() != signature_key {
        return Err(Error::UntrustedMember);
    }
    Ok(cert)
}

fn create_config() -> MlsGroupCreateConfig {
    MlsGroupCreateConfig::builder()
        .ciphersuite(CIPHERSUITE)
        .use_ratchet_tree_extension(true)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .sender_ratchet_configuration(SenderRatchetConfiguration::new(200, 5000))
        .build()
}

fn join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .use_ratchet_tree_extension(true)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .sender_ratchet_configuration(SenderRatchetConfiguration::new(200, 5000))
        .build()
}

impl Mls {
    pub fn new(device: &DeviceKey, cert: &DeviceCert, snapshot: Option<&[u8]>) -> Result<Self> {
        let storage = match snapshot {
            Some(bytes) => load_storage(bytes)?,
            None => MemoryStorage::default(),
        };
        let public = device.public().0.to_vec();
        let signer = SignatureKeyPair::from_raw(SignatureScheme::ED25519, device.to_bytes().to_vec(), public.clone());
        let credential = CredentialWithKey {
            credential: BasicCredential::new(serde_json::to_vec(cert)?).into(),
            signature_key: public.into(),
        };
        Ok(Self {
            provider: Provider { crypto: RustCrypto::default(), storage },
            signer,
            credential,
        })
    }

    /// The whole OpenMLS state, for saving.
    pub fn snapshot(&self) -> Vec<u8> {
        save_storage(&self.provider.storage)
    }

    fn load(&self, group_id: &[u8]) -> Result<MlsGroup> {
        MlsGroup::load(self.provider.storage(), &GroupId::from_slice(group_id))
            .map_err(mls)?
            .ok_or(Error::UnknownChat)
    }

    /// A fresh key package someone can use to add this device to a group.
    pub fn key_package(&self) -> Result<Vec<u8>> {
        Ok(self.key_package_with_ref()?.0)
    }

    /// A fresh key package and its reference, to forget it by if it's
    /// never used ([`Self::forget_key_package`]).
    pub fn key_package_with_ref(&self) -> Result<(Vec<u8>, Vec<u8>)> {
        let bundle = KeyPackage::builder()
            .build(CIPHERSUITE, &self.provider, &self.signer, self.credential.clone())
            .map_err(mls)?;
        let reference = bundle.key_package().hash_ref(self.provider.crypto()).map_err(mls)?;
        Ok((bundle.key_package().tls_serialize_detached().map_err(mls)?, reference.tls_serialize_detached().map_err(mls)?))
    }

    /// Deletes a key package this device made, with its private keys. One
    /// that was used is already gone; that's fine.
    pub fn forget_key_package(&self, reference: &[u8]) -> Result<()> {
        use openmls_traits::storage::StorageProvider as _;
        let reference = openmls::prelude::KeyPackageRef::tls_deserialize_exact(reference).map_err(mls)?;
        self.provider.storage().delete_key_package(&reference).map_err(mls)
    }

    /// Checks a key package from the network and returns its device cert.
    pub fn validate_key_package(&self, bytes: &[u8]) -> Result<(KeyPackage, DeviceCert)> {
        let kp = KeyPackageIn::tls_deserialize_exact(bytes)
            .map_err(mls)?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(mls)?;
        let cert = cert_for(kp.leaf_node().credential(), kp.leaf_node().signature_key().as_slice())?;
        Ok((kp, cert))
    }

    pub fn create_group(&self, group_id: &[u8]) -> Result<()> {
        MlsGroup::new_with_group_id(
            &self.provider,
            &self.signer,
            &create_config(),
            GroupId::from_slice(group_id),
            self.credential.clone(),
        )
        .map_err(mls)?;
        Ok(())
    }

    /// Adds devices. Returns the commit (for existing members) and the
    /// Welcome (for the new ones).
    pub fn add_members(&self, group_id: &[u8], key_packages: &[KeyPackage]) -> Result<(Vec<u8>, Vec<u8>)> {
        let mut group = self.load(group_id)?;
        let (commit, welcome, _info) = group
            .add_members(&self.provider, &self.signer, key_packages)
            .map_err(mls)?;
        group.merge_pending_commit(&self.provider).map_err(mls)?;
        Ok((commit.to_bytes().map_err(mls)?, welcome.to_bytes().map_err(mls)?))
    }

    /// Removes every device of `identity`. Returns the commit, or None if
    /// they had no devices in the group.
    pub fn remove_identity(&self, group_id: &[u8], identity: &str) -> Result<Option<Vec<u8>>> {
        self.remove_where(group_id, |c| c.identity == identity)
    }

    /// Removes one device. Returns the commit, or None if it wasn't in the
    /// group.
    pub fn remove_device(&self, group_id: &[u8], device: &str) -> Result<Option<Vec<u8>>> {
        self.remove_where(group_id, |c| c.device == device)
    }

    fn remove_where(&self, group_id: &[u8], pick: impl Fn(&DeviceCert) -> bool) -> Result<Option<Vec<u8>>> {
        let mut group = self.load(group_id)?;
        let leaves: Vec<_> = group
            .members()
            .filter(|m| cert_for(&m.credential, &m.signature_key).is_ok_and(|c| pick(&c)))
            .map(|m| m.index)
            .collect();
        if leaves.is_empty() {
            return Ok(None);
        }
        let (commit, _welcome, _info) = group
            .remove_members(&self.provider, &self.signer, &leaves)
            .map_err(mls)?;
        group.merge_pending_commit(&self.provider).map_err(mls)?;
        Ok(Some(commit.to_bytes().map_err(mls)?))
    }

    /// Puts this device's current certificate on its place in a group:
    /// after you replaced your recovery words, the certificate names your
    /// new key (the device key stays the same). Returns the commit.
    pub fn update_credential(&self, group_id: &[u8]) -> Result<Vec<u8>> {
        let mut group = self.load(group_id)?;
        let params = LeafNodeParameters::builder().with_credential_with_key(self.credential.clone()).build();
        let bundle = group.self_update(&self.provider, &self.signer, params).map_err(mls)?;
        group.merge_pending_commit(&self.provider).map_err(mls)?;
        bundle.commit().to_bytes().map_err(mls)
    }

    /// Joins a group from a Welcome. Returns the group id.
    pub fn join(&self, welcome: &[u8]) -> Result<Vec<u8>> {
        let msg = MlsMessageIn::tls_deserialize_exact(welcome).map_err(mls)?;
        let MlsMessageBodyIn::Welcome(welcome) = msg.extract() else {
            return Err(Error::Mls("expected a Welcome".into()));
        };
        let staged = StagedWelcome::new_from_welcome(&self.provider, &join_config(), welcome, None).map_err(mls)?;
        // A Welcome for a group this device is already in would overwrite
        // its state (and a refused one would then delete it): never.
        let id = staged.group_context().group_id().clone();
        if MlsGroup::load(self.provider.storage(), &id).map_err(mls)?.is_some() {
            return Err(Error::Protocol("That group is already here.".into()));
        }
        let group = staged.into_group(&self.provider).map_err(mls)?;
        let group_id = group.group_id().as_slice().to_vec();
        if group.members().any(|m| cert_for(&m.credential, &m.signature_key).is_err()) {
            let mut group = group;
            let _ = group.delete(self.provider.storage());
            return Err(Error::UntrustedMember);
        }
        Ok(group_id)
    }

    /// Forgets a group this device joined but won't keep (a Welcome that
    /// turned out not to be acceptable).
    pub fn discard(&self, group_id: &[u8]) -> Result<()> {
        let mut group = self.load(group_id)?;
        group.delete(self.provider.storage()).map_err(mls)
    }

    pub fn encrypt(&self, group_id: &[u8], data: &[u8]) -> Result<Vec<u8>> {
        let mut group = self.load(group_id)?;
        let msg = group.create_message(&self.provider, &self.signer, data).map_err(mls)?;
        msg.to_bytes().map_err(mls)
    }

    pub fn process(&self, group_id: &[u8], bytes: &[u8]) -> Result<Processed> {
        self.process_checked(group_id, bytes, &|_, _, _, _| true)
    }

    /// Like [`Self::process`], but a commit is only applied if `allow`
    /// says its sender may add and remove those devices: `allow(sender,
    /// identities in the group now, devices added, devices removed)`.
    /// A commit that isn't allowed is ignored.
    #[allow(clippy::type_complexity)]
    pub fn process_checked(
        &self,
        group_id: &[u8],
        bytes: &[u8],
        allow: &dyn Fn(&DeviceCert, &[String], &[DeviceCert], &[DeviceCert]) -> bool,
    ) -> Result<Processed> {
        let mut group = self.load(group_id)?;
        let msg = MlsMessageIn::tls_deserialize_exact(bytes)
            .map_err(mls)?
            .try_into_protocol_message()
            .map_err(mls)?;
        if msg.epoch() > group.epoch() {
            return Ok(Processed::Later);
        }
        let processed = match group.process_message(&self.provider, msg) {
            Ok(p) => p,
            // Old epochs past what we keep, or a replay: nothing to do.
            Err(e) => {
                tracing::debug!(error = %e, "dropped an MLS message");
                return Ok(Processed::Ignored);
            }
        };
        let sender_key = match processed.sender() {
            openmls::prelude::Sender::Member(idx) => group.members().find(|m| m.index == *idx).map(|m| m.signature_key),
            _ => None,
        };
        let sender = match sender_key {
            Some(key) => cert_for(processed.credential(), &key)?,
            None => return Ok(Processed::Ignored),
        };
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(app) => Ok(Processed::App { sender, data: app.into_bytes() }),
            ProcessedMessageContent::StagedCommitMessage(staged) => {
                let mut added = Vec::new();
                for add in staged.add_proposals() {
                    let leaf = add.add_proposal().key_package().leaf_node();
                    added.push(cert_for(leaf.credential(), leaf.signature_key().as_slice())?);
                }
                let certs: Vec<(openmls::prelude::LeafNodeIndex, DeviceCert)> = group
                    .members()
                    .filter_map(|m| cert_for(&m.credential, &m.signature_key).ok().map(|c| (m.index, c)))
                    .collect();
                let roster: Vec<String> = certs.iter().map(|(_, c)| c.identity.clone()).collect();
                let removed: Vec<DeviceCert> = staged
                    .remove_proposals()
                    .filter_map(|r| {
                        let idx = r.remove_proposal().removed();
                        certs.iter().find(|(i, _)| *i == idx).map(|(_, c)| c.clone())
                    })
                    .collect();
                if !allow(&sender, &roster, &added, &removed) {
                    tracing::warn!(sender = %sender.identity, "ignored a group change the sender wasn't allowed to make");
                    return Ok(Processed::Ignored);
                }
                let removed_me = staged.self_removed();
                group.merge_staged_commit(&self.provider, *staged).map_err(mls)?;
                Ok(Processed::Commit { sender, removed_me, added, removed })
            }
            _ => Ok(Processed::Ignored),
        }
    }

    /// Certificates of every device in the group, this one included.
    pub fn members(&self, group_id: &[u8]) -> Result<Vec<DeviceCert>> {
        let group = self.load(group_id)?;
        Ok(group
            .members()
            .filter_map(|m| cert_for(&m.credential, &m.signature_key).ok())
            .collect())
    }

    pub fn is_active(&self, group_id: &[u8]) -> bool {
        self.load(group_id).is_ok_and(|g| g.is_active())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use selfchat_proto::identity::RecoveryWords;

    fn device() -> Mls {
        let words = RecoveryWords::generate();
        let key = DeviceKey::generate();
        let cert = words.identity().certify(&key, 1);
        Mls::new(&key, &cert, None).unwrap()
    }

    #[test]
    fn two_devices_talk_and_state_survives_a_restart() {
        let alice = device();
        let bob = device();
        alice.create_group(b"g1").unwrap();
        let (kp, cert) = alice.validate_key_package(&bob.key_package().unwrap()).unwrap();
        assert!(cert.verify());
        let (_commit, welcome) = alice.add_members(b"g1", &[kp]).unwrap();
        assert_eq!(bob.join(&welcome).unwrap(), b"g1");

        // Bob's state round-trips through a snapshot.
        let bob = Mls {
            provider: Provider {
                crypto: RustCrypto::default(),
                storage: load_storage(&bob.snapshot()).unwrap(),
            },
            signer: bob.signer,
            credential: bob.credential,
        };

        let ct = alice.encrypt(b"g1", b"hello bob").unwrap();
        match bob.process(b"g1", &ct).unwrap() {
            Processed::App { data, sender } => {
                assert_eq!(data, b"hello bob");
                assert_eq!(sender.device_id().unwrap().0.as_slice(), alice.credential.signature_key.as_slice());
            }
            _ => panic!("expected an application message"),
        }
        let ct = bob.encrypt(b"g1", b"hi alice").unwrap();
        assert!(matches!(alice.process(b"g1", &ct).unwrap(), Processed::App { .. }));
        assert_eq!(alice.members(b"g1").unwrap().len(), 2);
    }

    #[test]
    fn a_welcome_cant_replace_a_group_already_here() {
        let (a, b, mallory) = (device(), device(), device());
        a.create_group(b"g").unwrap();
        let kb = a.validate_key_package(&b.key_package().unwrap()).unwrap().0;
        let (_, wb) = a.add_members(b"g", &[kb]).unwrap();
        b.join(&wb).unwrap();
        // Someone else makes a group with the same id and invites B.
        mallory.create_group(b"g").unwrap();
        let kb2 = mallory.validate_key_package(&b.key_package().unwrap()).unwrap().0;
        let (_, wm) = mallory.add_members(b"g", &[kb2]).unwrap();
        assert!(b.join(&wm).is_err());
        // B's real group is untouched.
        let ct = a.encrypt(b"g", b"still here").unwrap();
        assert!(matches!(b.process(b"g", &ct).unwrap(), Processed::App { .. }));
    }

    #[test]
    fn third_member_and_removal() {
        let (a, b, c) = (device(), device(), device());
        a.create_group(b"g").unwrap();
        let kb = a.validate_key_package(&b.key_package().unwrap()).unwrap().0;
        let (_, wb) = a.add_members(b"g", &[kb]).unwrap();
        b.join(&wb).unwrap();
        let (kc, cc) = a.validate_key_package(&c.key_package().unwrap()).unwrap();
        let (commit, wc) = a.add_members(b"g", &[kc]).unwrap();
        c.join(&wc).unwrap();
        // A message in the new epoch reaches B only after B applies the commit.
        let ct = a.encrypt(b"g", b"all three").unwrap();
        assert!(matches!(b.process(b"g", &ct).unwrap(), Processed::Later));
        assert!(matches!(b.process(b"g", &commit).unwrap(), Processed::Commit { removed_me: false, .. }));
        assert!(matches!(b.process(b"g", &ct).unwrap(), Processed::App { .. }));
        assert!(matches!(c.process(b"g", &ct).unwrap(), Processed::App { .. }));

        let removal = a.remove_identity(b"g", &cc.identity).unwrap().unwrap();
        assert!(matches!(c.process(b"g", &removal).unwrap(), Processed::Commit { removed_me: true, .. }));
        assert!(matches!(b.process(b"g", &removal).unwrap(), Processed::Commit { removed_me: false, .. }));
        assert_eq!(b.members(b"g").unwrap().len(), 2);
    }

    /// Devices whose keys never change, so state saved by one version of
    /// OpenMLS can be loaded by the next.
    fn fixed_device(n: u8) -> Mls {
        let words = RecoveryWords::from_entropy(&[n; 32]);
        let key = DeviceKey::from_bytes(&[n.wrapping_add(100); 32]);
        let cert = words.identity().certify(&key, 1_700_000_000);
        Mls::new(&key, &cert, None).unwrap()
    }

    fn fixed_device_from(n: u8, snapshot: &[u8]) -> Mls {
        let words = RecoveryWords::from_entropy(&[n; 32]);
        let key = DeviceKey::from_bytes(&[n.wrapping_add(100); 32]);
        let cert = words.identity().certify(&key, 1_700_000_000);
        Mls::new(&key, &cert, Some(snapshot)).unwrap()
    }

    const SAVED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/mls-saved");

    /// Writes the saved state `state_saved_before_an_update_still_works`
    /// loads. Run it only on the OpenMLS version whose state you want to
    /// keep (it was made on OpenMLS 0.9):
    /// `cargo test -p selfchat-core --lib mls::tests::save_state_for_later -- --ignored`
    #[test]
    #[ignore]
    fn save_state_for_later() {
        let (alice, bob, carol) = (fixed_device(1), fixed_device(2), fixed_device(3));
        alice.create_group(b"saved").unwrap();
        let kb = alice.validate_key_package(&bob.key_package().unwrap()).unwrap().0;
        let (_, welcome) = alice.add_members(b"saved", &[kb]).unwrap();
        bob.join(&welcome).unwrap();
        // A few messages each way, so both sides have moved their ratchets on.
        for i in 0..3 {
            let ct = alice.encrypt(b"saved", format!("hello {i}").as_bytes()).unwrap();
            bob.process(b"saved", &ct).unwrap();
            let ct = bob.encrypt(b"saved", format!("hi {i}").as_bytes()).unwrap();
            alice.process(b"saved", &ct).unwrap();
        }
        // One message Bob hasn't read yet, and a key package Carol published.
        let waiting = alice.encrypt(b"saved", b"sent before the update").unwrap();
        let carol_kp = carol.key_package().unwrap();
        std::fs::create_dir_all(SAVED).unwrap();
        for (name, bytes) in [
            ("alice.bin", alice.snapshot()),
            ("bob.bin", bob.snapshot()),
            ("carol.bin", carol.snapshot()),
            ("carol-key-package.bin", carol_kp),
            ("waiting.bin", waiting),
        ] {
            std::fs::write(format!("{SAVED}/{name}"), bytes).unwrap();
        }
    }

    /// State saved by an older OpenMLS (see `save_state_for_later`) loads,
    /// reads what was waiting, keeps talking, and admits someone from a key
    /// package published before the update.
    #[test]
    fn state_saved_before_an_update_still_works() {
        let read = |name: &str| std::fs::read(format!("{SAVED}/{name}")).unwrap();
        let alice = fixed_device_from(1, &read("alice.bin"));
        let bob = fixed_device_from(2, &read("bob.bin"));
        let carol = fixed_device_from(3, &read("carol.bin"));

        match bob.process(b"saved", &read("waiting.bin")).unwrap() {
            Processed::App { data, .. } => assert_eq!(data, b"sent before the update"),
            _ => panic!("expected the waiting message"),
        }
        let ct = bob.encrypt(b"saved", b"after the update").unwrap();
        assert!(matches!(alice.process(b"saved", &ct).unwrap(), Processed::App { data, .. } if data == b"after the update"));

        let (kc, _) = alice.validate_key_package(&read("carol-key-package.bin")).unwrap();
        let (commit, welcome) = alice.add_members(b"saved", &[kc]).unwrap();
        assert!(matches!(bob.process(b"saved", &commit).unwrap(), Processed::Commit { .. }));
        assert_eq!(carol.join(&welcome).unwrap(), b"saved");
        let ct = carol.encrypt(b"saved", b"hello both").unwrap();
        assert!(matches!(alice.process(b"saved", &ct).unwrap(), Processed::App { .. }));
        assert!(matches!(bob.process(b"saved", &ct).unwrap(), Processed::App { .. }));
        assert_eq!(bob.members(b"saved").unwrap().len(), 3);
    }
}
