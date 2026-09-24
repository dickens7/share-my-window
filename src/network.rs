use std::net::SocketAddr;

pub const DEFAULT_BIND: &str = "0.0.0.0:18787";

#[derive(Debug)]
pub struct NetworkConfig {
    pub bind: SocketAddr,
    pub public_origin: String,
}

impl NetworkConfig {
    // Pure configuration resolution: tests do not mutate process-wide environment.
    pub fn resolve(
        bind: Option<&str>,
        public_origin: Option<&str>,
        cert: Option<&str>,
        key: Option<&str>,
    ) -> Result<Self, String> {
        let bind: SocketAddr = bind
            .unwrap_or(DEFAULT_BIND)
            .parse()
            .map_err(|_| "SWM_BIND must be an IP address and port, e.g. 0.0.0.0:18787")?;
        if bind.port() == 0 {
            return Err(
                "SWM_BIND must use a nonzero port so invitations advertise a stable endpoint"
                    .into(),
            );
        }
        if cert.is_some() != key.is_some() {
            return Err("SWM_TLS_CERT and SWM_TLS_KEY must be provided together".into());
        }
        if cert.is_some_and(|value| value.trim().is_empty())
            || key.is_some_and(|value| value.trim().is_empty())
        {
            return Err("SWM_TLS_CERT and SWM_TLS_KEY must be nonempty PEM file paths".into());
        }
        if !bind.ip().is_loopback() && cert.is_none() {
            return Err(format!(
                "Listener {bind} requires TLS. Set SWM_TLS_CERT, SWM_TLS_KEY and SWM_PUBLIC_ORIGIN=https://<LAN-IP-or-name>:{}. For local HTTP testing only, set SWM_BIND=127.0.0.1:18787. See docs/RUNBOOK.md.",
                bind.port()
            ));
        }
        let public_origin = match public_origin {
            Some(value) if !value.trim().is_empty() => value.to_owned(),
            Some(_) => return Err("SWM_PUBLIC_ORIGIN must not be empty".into()),
            None if bind.ip().is_unspecified() => {
                return Err(format!(
                    "SWM_PUBLIC_ORIGIN is required for wildcard listener {bind}; use https://<LAN-IP-or-name>:{} rather than 0.0.0.0 or [::]",
                    bind.port()
                ));
            }
            None => format!("{}://{bind}", if cert.is_some() { "https" } else { "http" }),
        };
        // Reuse the same strict origin validation used by the request handler.
        let checked =
            share_my_window::Config::new(&public_origin, "x".repeat(32)).map_err(str::to_owned)?;
        if cert.is_some() && !checked.public_origin.starts_with("https://") {
            return Err("TLS requires an https SWM_PUBLIC_ORIGIN".into());
        }
        Ok(Self {
            bind,
            public_origin: checked.public_origin,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_all_ipv4_interfaces_on_a_high_port() {
        let cfg = NetworkConfig::resolve(
            None,
            Some("https://share.example.lan:18787"),
            Some("cert.pem"),
            Some("key.pem"),
        )
        .unwrap();
        assert_eq!(cfg.bind.to_string(), "0.0.0.0:18787");
        assert_eq!(cfg.public_origin, "https://share.example.lan:18787");
    }
    #[test]
    fn wildcard_requires_a_real_public_origin() {
        for bind in ["0.0.0.0:18787", "[::]:18787"] {
            assert!(
                NetworkConfig::resolve(Some(bind), None, Some("c"), Some("k"))
                    .unwrap_err()
                    .contains("SWM_PUBLIC_ORIGIN is required")
            );
            for origin in [
                "https://0.0.0.0:18787",
                "https://[::]:18787",
                "https://0:18787",
                "",
            ] {
                assert!(
                    NetworkConfig::resolve(Some(bind), Some(origin), Some("c"), Some("k")).is_err()
                );
            }
        }
    }
    #[test]
    fn default_never_silently_exposes_plaintext_signaling() {
        let error = NetworkConfig::resolve(None, None, None, None).unwrap_err();
        assert!(error.contains("0.0.0.0:18787 requires TLS"));
        assert!(error.contains("SWM_BIND=127.0.0.1:18787"));
    }
    #[test]
    fn custom_ports_loopback_and_proxy_origins_are_preserved() {
        let cfg = NetworkConfig::resolve(Some("127.0.0.1:23456"), None, None, None).unwrap();
        assert_eq!(cfg.public_origin, "http://127.0.0.1:23456");
        let cfg = NetworkConfig::resolve(Some("[::1]:23456"), None, None, None).unwrap();
        assert_eq!(cfg.public_origin, "http://[::1]:23456");
        let cfg = NetworkConfig::resolve(
            Some("127.0.0.1:18787"),
            Some("https://share.example.lan"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(cfg.public_origin, "https://share.example.lan");
    }
    #[test]
    fn incomplete_tls_and_invalid_addresses_fail_before_listening() {
        for (cert, key) in [(Some("c"), None), (None, Some("k")), (Some(""), Some("k"))] {
            assert!(NetworkConfig::resolve(None, None, cert, key).is_err());
        }
        for bind in ["invalid", "0.0.0.0:70000", "127.0.0.1:0"] {
            assert!(NetworkConfig::resolve(Some(bind), None, None, None).is_err());
        }
        assert!(
            NetworkConfig::resolve(None, Some("http://127.0.0.1:18787"), Some("c"), Some("k"))
                .is_err()
        );
    }
}
