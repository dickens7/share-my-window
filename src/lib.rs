use axum::{
    Json, Router,
    body::Bytes,
    extract::{
        DefaultBodyLimit, Path, Request, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::sync::{Mutex, Semaphore, mpsc};

const MAX_ROOMS: usize = 32;
const MAX_MESSAGE: usize = 65_536;
const MAX_CLIPBOARD_DIB: usize = 64 * 1024 * 1024 + 40;

pub fn random_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("OS randomness unavailable");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn matches_secret(a: &str, b: &str) -> bool {
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

#[derive(Clone)]
pub struct Config {
    pub public_origin: String,
    pub authority: String,
    pub admin_token: String,
    pub extension_id: Option<String>,
    pub ttl: Duration,
}
impl Config {
    pub fn new(origin: &str, admin: String) -> Result<Self, &'static str> {
        let url = url::Url::parse(origin).map_err(|_| "Invalid public origin")?;
        if !["http", "https"].contains(&url.scheme())
            || url.host_str().is_none()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(
                "Public origin must be an HTTP(S) origin without a path, credentials or query",
            );
        }
        if matches!(url.host_str(), Some("0.0.0.0" | "[::]")) {
            return Err("Public origin must use a real address, not wildcard 0.0.0.0 or [::]");
        }
        if admin.len() < 32
            || admin.len() > 512
            || !admin.is_ascii()
            || admin.bytes().any(|b| b.is_ascii_whitespace())
        {
            return Err("Owner token must contain 32-512 ASCII non-whitespace characters");
        }
        Ok(Self {
            public_origin: url.origin().ascii_serialization(),
            authority: url[url::Position::BeforeHost..url::Position::AfterPort].to_string(),
            admin_token: admin,
            extension_id: None,
            ttl: Duration::ZERO,
        })
    }
    fn extension_origin(&self, origin: &str) -> bool {
        let Some(id) = origin.strip_prefix("chrome-extension://") else {
            return false;
        };
        id.len() == 32
            && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
            && self
                .extension_id
                .as_ref()
                .is_none_or(|expected| id == expected)
    }
    fn origin_allowed(&self, origin: &str) -> bool {
        origin == self.public_origin || self.extension_origin(origin)
    }
}

struct Room {
    host_token: String,
    viewer_token: String,
    expires: Option<Instant>,
    host: Option<mpsc::Sender<Value>>,
    viewer: Option<mpsc::Sender<Value>>,
    approved: bool,
}
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    rooms: Arc<Mutex<HashMap<String, Room>>>,
    slots: Arc<Semaphore>,
}
impl AppState {
    pub fn new(config: Config) -> Self {
        Self {
            config: Arc::new(config),
            rooms: Arc::new(Mutex::new(HashMap::new())),
            slots: Arc::new(Semaphore::new(96)),
        }
    }
    async fn close_room(&self, id: &str, reason: &str) {
        if let Some(room) = self.rooms.lock().await.remove(id) {
            let event = json!({"type":"closed", "reason":reason});
            for peer in [room.host, room.viewer].into_iter().flatten() {
                let _ = peer.try_send(event.clone());
            }
        }
    }
    async fn disconnect_peer(&self, id: &str, role: Role, own: &mpsc::Sender<Value>, reason: &str) {
        let host_should_close = {
            let mut rooms = self.rooms.lock().await;
            let Some(room) = rooms.get_mut(id) else {
                return;
            };
            match role {
                Role::Host => room
                    .host
                    .as_ref()
                    .is_some_and(|peer| peer.same_channel(own)),
                Role::Viewer => {
                    if room
                        .viewer
                        .as_ref()
                        .is_some_and(|peer| peer.same_channel(own))
                    {
                        room.viewer = None;
                        room.approved = false;
                        if let Some(host) = &room.host {
                            let _ = host.try_send(json!({"type":"viewer_left","reason":reason}));
                        }
                    }
                    false
                }
            }
        };
        if host_should_close {
            self.close_room(id, reason).await;
        }
    }
    pub async fn expire_rooms(&self) {
        let ids: Vec<_> = self
            .rooms
            .lock()
            .await
            .iter()
            .filter(|(_, r)| r.expires.is_some_and(|at| at <= Instant::now()))
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            self.close_room(&id, "expired").await;
        }
    }
}

pub fn app(state: AppState) -> Router {
    Router::new()
        .route(
            "/test-page",
            get(|| async {
                asset(
                    "text/html; charset=utf-8",
                    include_str!("../web/test-page.html"),
                )
            }),
        )
        .route(
            "/test-page.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/test-page.js"),
                )
            }),
        )
        .route(
            "/protocol.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../extension/core.js"),
                )
            }),
        )
        .route(
            "/health",
            get(|| async { Json(json!({"ok":true,"version":env!("CARGO_PKG_VERSION")})) }),
        )
        .route(
            "/api/rooms",
            post(create_room).options(|| async { StatusCode::NO_CONTENT }),
        )
        .route(
            "/api/rooms/{id}",
            delete(delete_room).options(|| async { StatusCode::NO_CONTENT }),
        )
        .route(
            "/api/rooms/{id}/clipboard",
            post(write_clipboard)
                .options(|| async { StatusCode::NO_CONTENT })
                .layer(DefaultBodyLimit::max(MAX_CLIPBOARD_DIB)),
        )
        .route(
            "/direct-input.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/direct-input.js"),
                )
            }),
        )
        .route("/ws", get(upgrade))
        .route(
            "/",
            get(|| async {
                asset(
                    "text/html; charset=utf-8",
                    include_str!("../web/index.html"),
                )
            }),
        )
        .route(
            "/viewer.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/viewer.js"),
                )
            }),
        )
        .route(
            "/viewer-core.js",
            get(|| async {
                asset(
                    "text/javascript; charset=utf-8",
                    include_str!("../web/viewer-core.js"),
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async { asset("text/css; charset=utf-8", include_str!("../web/style.css")) }),
        )
        .layer(DefaultBodyLimit::max(1024))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security_headers,
        ))
        .with_state(state)
}
fn asset(content_type: &'static str, body: &'static str) -> Response {
    ([("content-type", content_type)], body).into_response()
}
async fn security_headers(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let host_ok = request
        .headers()
        .get("host")
        .and_then(|h| h.to_str().ok())
        .is_some_and(|h| h.eq_ignore_ascii_case(&state.config.authority));
    let origin = request.headers().get("origin").cloned();
    if !host_ok
        || origin
            .as_ref()
            .is_some_and(|o| !o.to_str().is_ok_and(|s| state.config.origin_allowed(s)))
    {
        return (StatusCode::FORBIDDEN, "Origin/Host not allowed").into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    for (key, value) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        (
            "permissions-policy",
            "camera=(), microphone=(), geolocation=()",
        ),
        (
            "content-security-policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        ),
    ] {
        headers.insert(key, HeaderValue::from_static(value));
    }
    if let Some(origin) = origin {
        headers.insert("access-control-allow-origin", origin);
        headers.insert("vary", HeaderValue::from_static("Origin"));
        headers.insert(
            "access-control-allow-methods",
            HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
        );
        headers.insert(
            "access-control-allow-headers",
            HeaderValue::from_static("authorization, content-type"),
        );
        headers.insert(
            "access-control-allow-private-network",
            HeaderValue::from_static("true"),
        );
    }
    response
}
fn bearer(headers: &HeaderMap) -> &str {
    headers
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "))
        .unwrap_or("")
}
async fn create_room(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !matches_secret(bearer(&headers), &state.config.admin_token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    state.expire_rooms().await;
    let mut rooms = state.rooms.lock().await;
    if rooms.len() >= MAX_ROOMS {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    let id = random_token();
    let host_token = random_token();
    let viewer_token = random_token();
    let expires_at = if state.config.ttl.is_zero() {
        0
    } else {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            + state.config.ttl.as_millis()
    };
    rooms.insert(
        id.clone(),
        Room {
            host_token: host_token.clone(),
            viewer_token: viewer_token.clone(),
            expires: (!state.config.ttl.is_zero()).then(|| Instant::now() + state.config.ttl),
            host: None,
            viewer: None,
            approved: false,
        },
    );
    (
        StatusCode::CREATED,
        Json(
            json!({"room":id, "hostToken":host_token, "viewerToken":viewer_token,
        "expiresAt":expires_at, "publicOrigin":state.config.public_origin, "inputProtocol":2,
        "sessionProtocol":1}),
        ),
    )
        .into_response()
}
async fn delete_room(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> StatusCode {
    let allowed = state
        .rooms
        .lock()
        .await
        .get(&id)
        .is_some_and(|r| matches_secret(bearer(&headers), &r.host_token));
    if !allowed {
        return StatusCode::UNAUTHORIZED;
    }
    state.close_room(&id, "owner-ended").await;
    StatusCode::NO_CONTENT
}

async fn write_clipboard(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> StatusCode {
    if headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        != Some("application/x-windows-dib")
    {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE;
    }
    let allowed = state.rooms.lock().await.get(&id).is_some_and(|room| {
        room.approved
            && room.host.is_some()
            && room.viewer.is_some()
            && matches_secret(bearer(&headers), &room.host_token)
    });
    if !allowed {
        return StatusCode::UNAUTHORIZED;
    }
    #[cfg(windows)]
    {
        let data = body.to_vec();
        return match tokio::task::spawn_blocking(move || native_clipboard::write_dib(&data)).await {
            Ok(Ok(())) => StatusCode::NO_CONTENT,
            Ok(Err(_)) => StatusCode::UNPROCESSABLE_ENTITY,
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
    }
    #[cfg(not(windows))]
    {
        let _ = body;
        StatusCode::NOT_IMPLEMENTED
    }
}

#[cfg(windows)]
mod native_clipboard {
    use std::{ffi::c_void, ptr, thread, time::Duration};

    const CF_DIB: u32 = 8;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const MAX_PIXELS: usize = 16 * 1024 * 1024;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, memory: *mut c_void) -> *mut c_void;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(memory: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(memory: *mut c_void) -> i32;
        fn GlobalFree(memory: *mut c_void) -> *mut c_void;
    }

    fn u16_at(data: &[u8], offset: usize) -> Option<u16> {
        Some(u16::from_le_bytes(
            data.get(offset..offset + 2)?.try_into().ok()?,
        ))
    }
    fn u32_at(data: &[u8], offset: usize) -> Option<u32> {
        Some(u32::from_le_bytes(
            data.get(offset..offset + 4)?.try_into().ok()?,
        ))
    }
    fn i32_at(data: &[u8], offset: usize) -> Option<i32> {
        Some(i32::from_le_bytes(
            data.get(offset..offset + 4)?.try_into().ok()?,
        ))
    }
    fn validate(data: &[u8]) -> Result<(), &'static str> {
        if data.len() < 40 || u32_at(data, 0) != Some(40) {
            return Err("invalid DIB header");
        }
        let width = i32_at(data, 4).ok_or("missing width")?;
        let height = i32_at(data, 8).ok_or("missing height")?;
        if width <= 0
            || height <= 0
            || u16_at(data, 12) != Some(1)
            || u16_at(data, 14) != Some(32)
            || u32_at(data, 16) != Some(0)
        {
            return Err("unsupported DIB layout");
        }
        let pixels = usize::try_from(width)
            .ok()
            .and_then(|w| usize::try_from(height).ok().and_then(|h| w.checked_mul(h)))
            .filter(|count| *count <= MAX_PIXELS)
            .ok_or("DIB too large")?;
        let image_bytes = pixels.checked_mul(4).ok_or("DIB too large")?;
        if data.len() != 40 + image_bytes || u32_at(data, 20) != Some(image_bytes as u32) {
            return Err("invalid DIB length");
        }
        Ok(())
    }

    pub fn write_dib(data: &[u8]) -> Result<(), &'static str> {
        validate(data)?;
        let memory = unsafe { GlobalAlloc(GMEM_MOVEABLE, data.len()) };
        if memory.is_null() {
            return Err("GlobalAlloc failed");
        }
        let target = unsafe { GlobalLock(memory) };
        if target.is_null() {
            unsafe { GlobalFree(memory) };
            return Err("GlobalLock failed");
        }
        unsafe {
            ptr::copy_nonoverlapping(data.as_ptr(), target.cast::<u8>(), data.len());
            GlobalUnlock(memory);
        }

        let mut opened = false;
        for _ in 0..20 {
            if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                opened = true;
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        if !opened {
            unsafe { GlobalFree(memory) };
            return Err("OpenClipboard failed");
        }
        if unsafe { EmptyClipboard() } == 0 {
            unsafe {
                CloseClipboard();
                GlobalFree(memory);
            }
            return Err("EmptyClipboard failed");
        }
        let accepted = unsafe { SetClipboardData(CF_DIB, memory) };
        unsafe { CloseClipboard() };
        if accepted.is_null() {
            unsafe { GlobalFree(memory) };
            return Err("SetClipboardData failed");
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Host,
    Viewer,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Client {
    Join {
        room: String,
        role: Role,
        token: String,
        #[serde(default)]
        name: String,
    },
    Approve {},
    Reject {},
    End {},
    Ping {},
    Signal {
        kind: String,
        value: Value,
    },
}
async fn upgrade(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let Ok(permit) = state.slots.clone().try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let origin = headers
        .get("origin")
        .and_then(|h| h.to_str().ok())
        .map(str::to_owned);
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            serve_socket(socket, state, origin).await;
        })
        .into_response()
}
async fn send_error(socket: &mut WebSocket, code: &str) {
    let _ = socket
        .send(Message::Text(
            json!({"type":"error","code":code}).to_string().into(),
        ))
        .await;
    let _ = socket.close().await;
}
async fn serve_socket(mut socket: WebSocket, state: AppState, origin: Option<String>) {
    let Ok(Some(Ok(Message::Text(first)))) =
        tokio::time::timeout(Duration::from_secs(5), socket.recv()).await
    else {
        return;
    };
    let Ok(Client::Join {
        room: id,
        role,
        token,
        name,
    }) = serde_json::from_str(&first)
    else {
        send_error(&mut socket, "join-required").await;
        return;
    };
    // Native clients may omit Origin. Browser clients must use the appropriate trusted origin.
    if origin.as_deref().is_some_and(|o| match role {
        Role::Host => !state.config.extension_origin(o),
        Role::Viewer => o != state.config.public_origin,
    }) {
        send_error(&mut socket, "role-origin-mismatch").await;
        return;
    }
    if id.len() != 64
        || token.len() != 64
        || name.chars().count() > 64
        || name.chars().any(char::is_control)
    {
        send_error(&mut socket, "invalid-join").await;
        return;
    }
    let (tx, mut rx) = mpsc::channel::<Value>(64);
    let join_result = {
        let mut rooms = state.rooms.lock().await;
        if let Some(room) = rooms
            .get_mut(&id)
            .filter(|r| r.expires.is_none_or(|at| at > Instant::now()))
        {
            match role {
                Role::Host if matches_secret(&token, &room.host_token) && room.host.is_none() => {
                    room.host = Some(tx.clone());
                    Ok(())
                }
                Role::Viewer
                    if matches_secret(&token, &room.viewer_token) && room.host.is_some() =>
                {
                    if let Some(previous) = room.viewer.replace(tx.clone()) {
                        let _ = previous.try_send(json!({"type":"closed","reason":"replaced"}));
                    }
                    room.approved = false;
                    let name = if name.trim().is_empty() {
                        "Guest"
                    } else {
                        name.trim()
                    };
                    room.host
                        .as_ref()
                        .unwrap()
                        .try_send(json!({"type":"pending","name":name}))
                        .map_err(|_| "owner-unavailable")
                }
                _ => Err("unauthorized-or-used"),
            }
        } else {
            Err("unauthorized-or-expired")
        }
    };
    if let Err(error) = join_result {
        send_error(&mut socket, error).await;
        return;
    }
    if socket
        .send(Message::Text(
            json!({"type":"joined","role":if role == Role::Host {"host"} else {"viewer"}})
                .to_string()
                .into(),
        ))
        .await
        .is_err()
    {
        state
            .disconnect_peer(&id, role, &tx, "peer-disconnected")
            .await;
        return;
    }
    let (mut sink, mut stream) = socket.split();
    let mut budget_start = Instant::now();
    let mut messages = 0u32;
    loop {
        tokio::select! {
            outgoing = rx.recv() => {
                let Some(event) = outgoing else { break; };
                let closing = event["type"] == "closed";
                if sink.send(Message::Text(event.to_string().into())).await.is_err() || closing { break; }
            }
            incoming = tokio::time::timeout(Duration::from_secs(45), stream.next()) => {
                let Ok(Some(Ok(message))) = incoming else { break; };
                let text = match message {
                    Message::Text(text) => text,
                    Message::Ping(data) => { if sink.send(Message::Pong(data)).await.is_err() { break; } continue; },
                    Message::Pong(_) => continue,
                    _ => break,
                };
                if budget_start.elapsed() >= Duration::from_secs(1) { budget_start = Instant::now(); messages = 0; }
                messages += 1;
                if messages > 100 { break; }
                let (result, ending) = match serde_json::from_str::<Client>(&text) {
                    Ok(command) => {
                        let ending = matches!(command, Client::End {});
                        (dispatch(&state, &id, role, &tx, command).await, ending)
                    }
                    Err(_) => (Err("invalid-message"), false),
                };
                if let Err(code) = result {
                    let _ = sink.send(Message::Text(json!({"type":"error","code":code}).to_string().into())).await;
                    break;
                }
                if ending {
                    break;
                }
            }
        }
    }
    state
        .disconnect_peer(&id, role, &tx, "peer-disconnected")
        .await;
    let _ = sink.close().await;
}
fn signal_valid(role: Role, kind: &str, value: &Value) -> bool {
    match kind {
        "offer" | "answer" => {
            let expected = if role == Role::Host {
                "offer"
            } else {
                "answer"
            };
            kind == expected
                && value["type"] == expected
                && value.as_object().is_some_and(|o| o.len() == 2)
                && value["sdp"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() <= 49_152)
        }
        "ice" => {
            value.is_null()
                || value.as_object().is_some_and(|o| {
                    o.keys().all(|k| {
                        ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"]
                            .contains(&k.as_str())
                    }) && value["candidate"].as_str().is_some_and(|s| s.len() <= 4096)
                        && value.to_string().len() < 8192
                })
        }
        _ => false,
    }
}
async fn dispatch(
    state: &AppState,
    id: &str,
    role: Role,
    own: &mpsc::Sender<Value>,
    command: Client,
) -> Result<(), &'static str> {
    if role == Role::Host
        && (matches!(command, Client::End {}) || matches!(command, Client::Reject {}))
    {
        state
            .close_room(
                id,
                if matches!(command, Client::Reject {}) {
                    "rejected"
                } else {
                    "ended"
                },
            )
            .await;
        return Ok(());
    }
    if role == Role::Viewer && matches!(command, Client::End {}) {
        state.disconnect_peer(id, role, own, "viewer-ended").await;
        return Ok(());
    }
    let mut rooms = state.rooms.lock().await;
    let room = rooms
        .get_mut(id)
        .filter(|r| r.expires.is_none_or(|at| at > Instant::now()))
        .ok_or("expired")?;
    match command {
        Client::Ping {} => own
            .try_send(json!({"type":"pong"}))
            .map_err(|_| "slow-client"),
        Client::Approve {} if role == Role::Host && room.viewer.is_some() && !room.approved => {
            room.approved = true;
            for peer in [&room.host, &room.viewer].into_iter().flatten() {
                peer.try_send(json!({"type":"approved"}))
                    .map_err(|_| "slow-client")?;
            }
            Ok(())
        }
        Client::Approve {} if role == Role::Host && room.viewer.is_some() && room.approved => {
            // Viewer replacement and the host's automatic approval can cross in
            // flight. Treat a duplicate approval as idempotent so that a stale
            // handshake cannot tear down the long-lived host connection.
            Ok(())
        }
        Client::Signal { kind, value }
            if role == Role::Host && !room.approved && signal_valid(role, &kind, &value) =>
        {
            // A viewer can be replaced while the old PeerConnection still has
            // a final ICE callback queued. Ignore that stale host signal rather
            // than tearing down the long-lived share room.
            Ok(())
        }
        Client::Signal { kind, value } if room.approved && signal_valid(role, &kind, &value) => {
            let peer = if role == Role::Host {
                &room.viewer
            } else {
                &room.host
            };
            peer.as_ref()
                .ok_or("peer-unavailable")?
                .try_send(json!({"type":"signal","kind":kind,"value":value}))
                .map_err(|_| "slow-client")
        }
        _ => Err("forbidden-message"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    fn config() -> Config {
        Config::new("http://127.0.0.1:8787", "a".repeat(64)).unwrap()
    }
    fn req(path: &str, token: Option<&str>) -> axum::http::Request<Body> {
        let mut request = axum::http::Request::builder()
            .method("POST")
            .uri(path)
            .header("Host", "127.0.0.1:8787");
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        request.body(Body::empty()).unwrap()
    }
    #[test]
    fn configuration_rejects_unsafe_origins() {
        for bad in [
            "http://0.0.0.0:18787",
            "http://[::]:18787",
            "https://0:18787",
            "file:///x",
            "https://host/path",
            "https://u:p@host",
            "https://host/?key=x",
        ] {
            assert!(Config::new(bad, "a".repeat(64)).is_err(), "{bad}");
        }
        assert!(Config::new("http://192.168.1.5:18787", "a".repeat(64)).is_ok());
        assert!(Config::new("http://share.example.lan:18787", "a".repeat(64)).is_ok());
        assert!(Config::new("https://share.example.test", "a".repeat(64)).is_ok());
        assert!(Config::new("http://[::1]:8787", "a".repeat(64)).is_ok());
    }
    #[test]
    fn tokens_are_random_and_role_separated() {
        let a = random_token();
        let b = random_token();
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert!(matches_secret(&a, &a));
        assert!(!matches_secret(&a, &b));
    }
    #[test]
    fn signaling_is_strict_and_role_scoped() {
        let offer = json!({"type":"offer","sdp":"v=0"});
        assert!(signal_valid(Role::Host, "offer", &offer));
        assert!(!signal_valid(Role::Viewer, "offer", &offer));
        assert!(!signal_valid(Role::Host, "Runtime.evaluate", &json!({})));
        assert!(serde_json::from_value::<Client>(json!({"type":"approve","extra":true})).is_err());
    }
    #[tokio::test]
    async fn create_requires_secret_and_emits_no_store() {
        let router = app(AppState::new(config()));
        assert_eq!(
            router
                .clone()
                .oneshot(req("/api/rooms", None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let response = router
            .oneshot(req("/api/rooms", Some(&"a".repeat(64))))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let value: Value =
            serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_ne!(value["hostToken"], value["viewerToken"]);
        assert_eq!(
            value["expiresAt"], 0,
            "sharing ends when the owner stops, not after fifteen minutes"
        );
    }
    #[tokio::test]
    async fn hostile_origin_and_rebinding_host_are_rejected() {
        let router = app(AppState::new(config()));
        let mut request = req("/api/rooms", Some(&"a".repeat(64)));
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static("https://evil.test"));
        assert_eq!(
            router.clone().oneshot(request).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let mut request = req("/api/rooms", Some(&"a".repeat(64)));
        request
            .headers_mut()
            .insert("host", HeaderValue::from_static("evil.test"));
        assert_eq!(
            router.oneshot(request).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }
    #[tokio::test]
    async fn expired_rooms_are_removed() {
        let mut cfg = config();
        cfg.ttl = Duration::from_nanos(1);
        let state = AppState::new(cfg);
        let _ = app(state.clone())
            .oneshot(req("/api/rooms", Some(&"a".repeat(64))))
            .await
            .unwrap();
        state.expire_rooms().await;
        assert!(state.rooms.lock().await.is_empty());
    }
    #[tokio::test]
    async fn approval_is_required_and_viewers_cannot_grant_it() {
        let state = AppState::new(config());
        let (host, _) = mpsc::channel(16);
        let (viewer, _viewer_rx) = mpsc::channel(16);
        state.rooms.lock().await.insert(
            "test".into(),
            Room {
                host_token: random_token(),
                viewer_token: random_token(),
                expires: Some(Instant::now() + Duration::from_secs(60)),
                host: Some(host.clone()),
                viewer: Some(viewer.clone()),
                approved: false,
            },
        );
        assert!(
            dispatch(&state, "test", Role::Viewer, &viewer, Client::Approve {})
                .await
                .is_err()
        );
        assert!(
            dispatch(
                &state,
                "test",
                Role::Viewer,
                &viewer,
                Client::Signal {
                    kind: "ice".into(),
                    value: Value::Null
                }
            )
            .await
            .is_err()
        );
    }
}
