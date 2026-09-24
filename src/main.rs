use share_my_window::{AppState, Config, app, random_token};
use std::{env, error::Error, net::SocketAddr, time::Duration};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let bind: SocketAddr = env::var("SWM_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8787".into())
        .parse()?;
    let cert = env::var("SWM_TLS_CERT").ok();
    let key = env::var("SWM_TLS_KEY").ok();
    if cert.is_some() != key.is_some() {
        return Err("SWM_TLS_CERT and SWM_TLS_KEY must be provided together".into());
    }
    if !bind.ip().is_loopback() && cert.is_none() {
        return Err("Non-loopback listeners require TLS; do not expose plaintext signaling".into());
    }
    let default_origin = format!(
        "{}://{}",
        if cert.is_some() { "https" } else { "http" },
        bind
    );
    let public_origin = env::var("SWM_PUBLIC_ORIGIN").unwrap_or(default_origin);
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
        if !(60..=3600).contains(&seconds) {
            return Err("SWM_SESSION_SECONDS must be between 60 and 3600".into());
        }
        config.ttl = Duration::from_secs(seconds);
    }
    if cert.is_some() && !config.public_origin.starts_with("https://") {
        return Err("TLS requires an https SWM_PUBLIC_ORIGIN".into());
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
    println!("Share My Window 0.1.0 - {}", state.config.public_origin);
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
