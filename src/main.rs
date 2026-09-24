use share_my_window::{AppState, Config, app, random_token};
use std::{env, error::Error, time::Duration};

mod network;
use network::NetworkConfig;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let cert = env::var("SWM_TLS_CERT").ok();
    let key = env::var("SWM_TLS_KEY").ok();
    let network = NetworkConfig::resolve(
        env::var("SWM_BIND").ok().as_deref(),
        env::var("SWM_PUBLIC_ORIGIN").ok().as_deref(),
        cert.as_deref(),
        key.as_deref(),
    )?;
    let bind = network.bind;
    let public_origin = network.public_origin;
    let generated = env::var("SWM_ADMIN_TOKEN").is_err();
    let admin = env::var("SWM_ADMIN_TOKEN").unwrap_or_else(|_| random_token());
    let mut config = Config::new(&public_origin, admin.clone())?;
    config.extension_id = env::var("SWM_EXTENSION_ID").ok();
    if let Some(id) = &config.extension_id {
        if id.len() != 32 || !id.bytes().all(|b| (b'a'..=b'p').contains(&b)) {
            return Err("SWM_EXTENSION_ID must be a 32-character Chrome extension ID".into());
        }
    }
    if let Ok(ttl) = env::var("SWM_SESSION_SECONDS") {
        let seconds: u64 = ttl.parse()?;
        if seconds != 0 && !(60..=604800).contains(&seconds) {
            return Err(
                "SWM_SESSION_SECONDS must be 0 (until stopped) or between 60 and 604800".into(),
            );
        }
        config.ttl = Duration::from_secs(seconds);
    }
    let state = AppState::new(config);
    let cleanup = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            cleanup.expire_rooms().await;
        }
    });
    println!(
        "Share My Window {} - {}",
        env!("CARGO_PKG_VERSION"),
        state.config.public_origin
    );
    println!("Configured listener: {bind}");
    println!("Public address source: {}", network.origin_source);
    if cert.is_none() {
        eprintln!(
            "WARNING: HTTP listener; signaling and access tokens are not encrypted on this connection. Use a trusted LAN or configure optional TLS/a trusted HTTPS reverse proxy."
        );
    }
    println!("Local console is trusted. Do not share the owner token with viewers.");
    if generated {
        println!("Owner setup token: {admin}");
    } else {
        println!("Owner setup token loaded from SWM_ADMIN_TOKEN (not printed).");
    }
    let router = app(state);
    if let (Some(cert), Some(key)) = (cert, key) {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let tls = axum_server::tls_rustls::RustlsConfig::from_pem_file(cert, key).await?;
        axum_server::bind_rustls(bind, tls)
            .serve(router.into_make_service())
            .await?;
    } else {
        let listener = tokio::net::TcpListener::bind(bind).await?;
        axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = tokio::signal::ctrl_c().await;
            })
            .await?;
    }
    Ok(())
}
