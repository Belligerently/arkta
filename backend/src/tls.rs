// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

//! Where trusted certificates come from. Certificates are always verified.
//!
//! - macOS (and other desktops): the OS verifier (`rustls-platform-verifier`),
//!   which honours the user's Keychain trust settings.
//! - Android: the backend runs as its own process with no Java VM, so the
//!   platform verifier (which calls into Java) can't run. Instead it trusts the
//!   system CA store Android itself uses for apps: the updatable Conscrypt
//!   store (`/apex/com.android.conscrypt/cacerts`, Android 14+) and
//!   `/system/etc/security/cacerts`. User-installed CAs are not trusted, which
//!   matches Android's default for apps. `tokio-xmpp` reads the same folders
//!   through `rustls-native-certs` (`SSL_CERT_DIR`, set by [`init`]).

#[cfg(target_os = "android")]
const ANDROID_CA_DIRS: [&str; 2] = ["/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts"];

/// Point `rustls-native-certs` at Android's CA folders. Call first thing in
/// `main`, before any other thread exists. No-op elsewhere.
pub fn init() {
    #[cfg(target_os = "android")]
    {
        let dirs: Vec<&str> = ANDROID_CA_DIRS.iter().copied().filter(|d| std::path::Path::new(d).is_dir()).collect();
        // SAFETY: called at the very start of `main`, before the runtime
        // spawns worker threads that could read the environment concurrently.
        unsafe {
            std::env::set_var("SSL_CERT_DIR", dirs.join(":"));
            std::env::remove_var("SSL_CERT_FILE");
        }
    }
}

/// The system's trusted roots, loaded once (Android only).
#[cfg(target_os = "android")]
fn android_roots() -> &'static [tokio_rustls::rustls::pki_types::CertificateDer<'static>] {
    use std::sync::OnceLock;
    static ROOTS: OnceLock<Vec<tokio_rustls::rustls::pki_types::CertificateDer<'static>>> = OnceLock::new();
    ROOTS.get_or_init(|| tokio_xmpp_native_certs().certs)
}

#[cfg(target_os = "android")]
fn tokio_xmpp_native_certs() -> rustls_native_certs::CertificateResult {
    rustls_native_certs::load_native_certs()
}

/// A reqwest client builder that verifies certificates against the right store.
pub fn http_builder() -> reqwest::ClientBuilder {
    let b = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let b = b.tls_certs_only(android_roots().iter().filter_map(|c| reqwest::Certificate::from_der(c.as_ref()).ok()));
    b
}

/// A rustls client config for the Spacebar gateway (wss).
pub fn client_config() -> Result<tokio_rustls::rustls::ClientConfig, ()> {
    #[cfg(not(target_os = "android"))]
    {
        use rustls_platform_verifier::ConfigVerifierExt;
        tokio_rustls::rustls::ClientConfig::with_platform_verifier().map_err(|_| ())
    }
    #[cfg(target_os = "android")]
    {
        let mut roots = tokio_rustls::rustls::RootCertStore::empty();
        let (added, _) = roots.add_parsable_certificates(android_roots().iter().cloned());
        if added == 0 {
            return Err(());
        }
        // The provider `main` installed (aws-lc-rs), with rustls' safe protocol defaults.
        let provider = tokio_rustls::rustls::crypto::CryptoProvider::get_default().cloned().ok_or(())?;
        Ok(tokio_rustls::rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|_| ())?
            .with_root_certificates(roots)
            .with_no_client_auth())
    }
}
