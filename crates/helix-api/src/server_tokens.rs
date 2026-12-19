use crate::{ApiError, ApiState, auth, broker_value};
use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State, rejection::JsonRejection},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use helix_auth::{OpaqueToken, TokenDomain};
use helix_privd::{BrokerRequest, ServerFileRequest};
use helix_state::{ApiTokenRecord, MAX_API_TOKEN_EXPIRY_DAYS, NewApiToken};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::Arc};

const PERMISSIONS: &[&str] = &[
    "create",
    "benchmark",
    "view",
    "logs",
    "files.read",
    "files.write",
    "start",
    "stop",
    "restart",
    "kill",
    "console",
    "settings",
    "update",
    "backups.read",
    "backups.write",
    "network",
    "remove",
    ALL,
];

/// Provisioning and simulated load always require separate opt-ins.
/// Existing full-access tokens retain their original scope.
const ALL: &str = "all";

fn grants(permissions: &[String], permission: &str) -> bool {
    permissions
        .iter()
        .any(|p| p == permission || (p == ALL && !matches!(permission, "create" | "benchmark")))
}

/// Capabilities the creator must already hold before handing a permission to a token.
async fn require_delegable(
    state: &ApiState,
    headers: &HeaderMap,
    permissions: &[String],
) -> Result<(), ApiError> {
    let has = |wanted: &str| {
        permissions
            .iter()
            .any(|p| p == wanted || p.starts_with(&format!("{wanted}.")))
    };
    if has("backups") || has(ALL) {
        auth::require_capability(state, headers, "games.backups.manage").await?;
    }
    if has("network") || has(ALL) {
        auth::require_capability(state, headers, "network.firewall.write").await?;
    }
    Ok(())
}

pub(crate) fn routes() -> Router<ApiState> {
    Router::new()
        .route("/auth/server-tokens", get(list).post(create))
        .route("/auth/server-tokens/{id}", delete(revoke))
        .route("/auth/server-tokens/{id}/rotate", post(rotate))
        .route("/auth/server-tokens/{id}/reveal", post(reveal))
        .route("/automation/jobs", get(jobs))
        .route(
            "/automation/jobs/{job_id}/wait",
            get(job_wait).layer(tower::limit::ConcurrencyLimitLayer::new(4)),
        )
        .route(
            "/automation/server",
            post(execute).layer(tower::limit::ConcurrencyLimitLayer::new(2)),
        )
        .layer(DefaultBodyLimit::max(helix_privd::MAX_REQUEST_BYTES))
}

fn now() -> i64 {
    helix_core::unix_timestamp_ms()
        .try_into()
        .unwrap_or(i64::MAX)
}

fn metadata(t: ApiTokenRecord) -> Value {
    let viewable = t.viewable && t.authorized && t.revoked_at.is_none() && t.expires_at > now();
    json!({"id":t.id,"name":t.name,"servers":t.servers,"permissions":t.permissions,"created_at":t.created_at,"expires_at":public_expiry(t.expires_at),"revoked_at":t.revoked_at,"last_used_at":t.last_used_at,"authorized":t.authorized,"viewable":viewable})
}

/// Stores an encrypted copy of a freshly issued token. Failure only means it is shown once.
async fn remember_token(state: &ApiState, id: String, token: String) -> bool {
    let Some(vault) = state.token_vault.clone() else {
        return false;
    };
    let db = Arc::clone(&state.databases);
    tokio::task::spawn_blocking(move || vault.remember(db.state(), &id, &token))
        .await
        .ok()
        .and_then(Result::ok)
        .is_some()
}

fn public_expiry(expires_at: i64) -> Option<i64> {
    (expires_at != i64::MAX).then_some(expires_at)
}

fn response(value: Value) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(value)).into_response()
}

async fn list(State(state): State<ApiState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let owner = auth::require_capability(&state, &headers, "system.settings.write").await?;
    let db = Arc::clone(&state.databases);
    let tokens = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().list_api_tokens(&owner.user_id)
    })
    .await?;
    Ok(response(
        json!({"tokens":tokens.into_iter().map(metadata).collect::<Vec<_>>(),"permissions":PERMISSIONS}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateToken {
    name: String,
    servers: Vec<String>,
    permissions: Vec<String>,
    expires_in_days: TokenExpiry,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(untagged)]
enum TokenExpiry {
    Days(u16),
    Never(()),
}

async fn create(
    State(state): State<ApiState>,
    headers: HeaderMap,
    body: Result<Json<CreateToken>, JsonRejection>,
) -> Result<Response, ApiError> {
    auth::validate_post_headers(&headers)?;
    let owner = auth::require_capability(&state, &headers, "system.settings.write").await?;
    auth::require_capability(&state, &headers, "games.manage").await?;
    auth::require_capability(&state, &headers, "games.view").await?;
    let Json(mut body) = body.map_err(auth::map_json_rejection)?;
    require_delegable(&state, &headers, &body.permissions).await?;
    if body.name.trim().is_empty()
        || body.name.len() > 80
        || body.name.chars().any(char::is_control)
        || (body.servers.is_empty() && !grants(&body.permissions, "create"))
        || body.servers.len() > 64
        || (body.servers.len() == 64 && grants(&body.permissions, "create"))
        || body.permissions.is_empty()
        || body.permissions.len() > PERMISSIONS.len()
        || matches!(body.expires_in_days, TokenExpiry::Days(days) if !(1..=MAX_API_TOKEN_EXPIRY_DAYS).contains(&i64::from(days)))
        || body
            .permissions
            .iter()
            .any(|p| !PERMISSIONS.contains(&p.as_str()))
        || body.servers.iter().any(|s| {
            s.is_empty()
                || s.len() > 128
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
        })
    {
        return Err(ApiError::InvalidTokenRequest);
    }
    body.servers.sort();
    body.servers.dedup();
    body.permissions.sort();
    body.permissions.dedup();
    // Resolve every ID through the existing manager before issuing a credential.
    for instance_id in &body.servers {
        broker_value(
            &state,
            BrokerRequest::ServerCapabilities {
                instance_id: instance_id.clone(),
            },
        )
        .await?;
    }
    let token = OpaqueToken::generate().map_err(|_| ApiError::ServiceUnavailable)?;
    let verifier = *token.verification_hash(TokenDomain::ServerApi).as_bytes();
    let expires_at = match body.expires_in_days {
        TokenExpiry::Never(()) => i64::MAX,
        TokenExpiry::Days(days) => now().saturating_add(i64::from(days) * 86_400_000),
    };
    let db = Arc::clone(&state.databases);
    let id = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().create_api_token(NewApiToken {
            user_id: owner.user_id,
            auth_version: owner.auth_version,
            verifier,
            name: body.name,
            servers: body.servers,
            permissions: body.permissions,
            now: now(),
            expires_at,
        })
    })
    .await?;
    let secret = token.encode().expose_secret().to_owned();
    let viewable = remember_token(&state, id.clone(), secret.clone()).await;
    Ok(response(
        json!({"id":id,"token":secret,"expires_at":public_expiry(expires_at),"viewable":viewable}),
    ))
}

async fn revoke(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    auth::validate_post_headers(&headers)?;
    let owner = auth::require_capability(&state, &headers, "system.settings.write").await?;
    let db = Arc::clone(&state.databases);
    let changed = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().revoke_api_token(&owner.user_id, &id, now())
    })
    .await?;
    if !changed {
        return Err(ApiError::NotFound);
    }
    Ok(response(json!({"revoked":true})))
}

async fn rotate(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    auth::validate_post_headers(&headers)?;
    let owner = auth::require_capability(&state, &headers, "system.settings.write").await?;
    auth::require_capability(&state, &headers, "games.manage").await?;
    auth::require_capability(&state, &headers, "games.view").await?;
    let db = Arc::clone(&state.databases);
    let owner_id = owner.user_id.clone();
    let lookup_id = id.clone();
    let permissions = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state()
            .active_owned_api_token(&owner_id, &lookup_id, now())
            .map(|entry| entry.map(|t| t.permissions))
    })
    .await?
    .ok_or(ApiError::NotFound)?;
    require_delegable(&state, &headers, &permissions).await?;
    let token = OpaqueToken::generate().map_err(|_| ApiError::ServiceUnavailable)?;
    let verifier = *token.verification_hash(TokenDomain::ServerApi).as_bytes();
    let db = Arc::clone(&state.databases);
    let rotated_id = id.clone();
    let changed = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state()
            .rotate_api_token(&owner.user_id, &rotated_id, &verifier, now())
    })
    .await?;
    if !changed {
        return Err(ApiError::NotFound);
    }
    let secret = token.encode().expose_secret().to_owned();
    let viewable = remember_token(&state, id, secret.clone()).await;
    Ok(response(json!({"token":secret,"viewable":viewable})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevealToken {
    current_password: auth::SecretString,
}

/// Shows a stored token again after the owner re-enters their dashboard password.
async fn reveal(
    State(state): State<ApiState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<RevealToken>, JsonRejection>,
) -> Result<Response, ApiError> {
    auth::validate_post_headers(&headers)?;
    let Json(body) = body.map_err(auth::map_json_rejection)?;
    let owner = auth::authorize_terminal_for_capability(
        &state,
        peer.ip(),
        &headers,
        body.current_password,
        "system.settings.write",
    )
    .await?;
    let vault = state.token_vault.clone().ok_or(ApiError::NotFound)?;
    let db = Arc::clone(&state.databases);
    let token = auth::run_blocking_state(&state.blocking_tasks, move || {
        let state = db.state();
        if state
            .active_owned_api_token(&owner.user_id, &id, now())?
            .is_none()
        {
            return Ok(None);
        }
        let Some(secret_id) = state.api_token_secret_id(&id)? else {
            return Ok(None);
        };
        let Ok(token) = vault.reveal(state, &secret_id) else {
            return Ok(None);
        };
        let Ok(stored) = OpaqueToken::from_encoded(&token) else {
            return Ok(None);
        };
        let verifier = stored.verification_hash(TokenDomain::ServerApi);
        if !state.api_token_is_current(&id, verifier.as_bytes(), now())? {
            return Ok(None);
        }
        state.audit_api_token_revealed(&owner.user_id, &id, now())?;
        Ok(Some(token))
    })
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(response(json!({"token":token})))
}

fn bearer(headers: &HeaderMap) -> Result<OpaqueToken, ApiError> {
    // Never fall back to a browser session or accept ambiguous credentials.
    if headers.contains_key(header::COOKIE) || headers.contains_key(header::ORIGIN) {
        return Err(ApiError::AuthorizationDenied);
    }
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let value = values
        .next()
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::AuthenticationRequired)?;
    if values.next().is_some() {
        return Err(ApiError::AuthenticationRequired);
    }
    let (scheme, encoded) = value
        .split_once(' ')
        .ok_or(ApiError::AuthenticationRequired)?;
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return Err(ApiError::AuthenticationRequired);
    }
    OpaqueToken::from_encoded(encoded).map_err(|_| ApiError::AuthenticationRequired)
}

/// Source, target, and the permission needed on the target for a server-to-server transfer.
fn transfer_servers(request: &BrokerRequest) -> Option<(&str, &str, &'static str)> {
    match request {
        BrokerRequest::ServerTransferPreflight {
            instance_id,
            target_id,
            ..
        } => Some((instance_id, target_id, "view")),
        BrokerRequest::TransferServerContent { instance_id, spec } => {
            Some((instance_id, &spec.target_id, "files.write"))
        }
        _ => None,
    }
}

fn scope(request: &BrokerRequest) -> Option<(&str, &'static str)> {
    use BrokerRequest::*;
    Some(match request {
        ValheimManage {
            instance_id,
            request,
        } => (
            instance_id,
            match request {
                helix_privd::valheim_config::ValheimRequest::Status
                | helix_privd::valheim_config::ValheimRequest::SaveSettings { .. } => "settings",
                _ => "update",
            },
        ),
        ServerCapabilities { instance_id }
        | ServerDetail { instance_id }
        | ServerTickMetrics { instance_id } => (instance_id, "view"),
        ServerPlayerLoad { instance_id, .. } => (instance_id, "benchmark"),
        ServerLogs { instance_id, .. }
        | ServerLogHistory { instance_id, .. }
        | PlayerAnalytics { instance_id, .. } => (instance_id, "logs"),
        ServerFiles {
            instance_id,
            request,
        } => (
            instance_id,
            match request {
                ServerFileRequest::List { .. }
                | ServerFileRequest::Stat { .. }
                | ServerFileRequest::Read { .. }
                | ServerFileRequest::Download { .. }
                | ServerFileRequest::PendingList { .. } => "files.read",
                _ => "files.write",
            },
        ),
        ServerAction {
            instance_id,
            action,
        } => (
            instance_id,
            match action {
                helix_privd::ServerAction::Start => "start",
                helix_privd::ServerAction::Stop => "stop",
                helix_privd::ServerAction::Restart => "restart",
                helix_privd::ServerAction::Kill => "kill",
                helix_privd::ServerAction::Update => "update",
                helix_privd::ServerAction::Backup => "backups.write",
            },
        ),
        ServerConsole { instance_id, .. } => (instance_id, "console"),
        ServerSettings { instance_id } => (instance_id, "settings"),
        UpdateServerSettings { instance_id, .. }
        | SetNativeMemory { instance_id, .. }
        | SetNativeCpu { instance_id, .. }
        | SetNativeExtraPorts { instance_id, .. }
        | SetNativeStartOnBoot { instance_id, .. }
        | SetNativeBrowserListing { instance_id, .. }
        | SetServerAddress { instance_id, .. }
        | SetCustomJvmFlags { instance_id, .. }
        | AddServerPort { instance_id, .. }
        | RemoveServerPort { instance_id, .. } => (instance_id, "settings"),
        ChangeNativeRuntime { instance_id, .. } => (instance_id, "update"),
        ServerMarketplaceSearch { instance_id, .. }
        | ServerMarketplaceProject { instance_id, .. } => (instance_id, "view"),
        InstallServerMarketplaceContent { instance_id, .. } => (instance_id, "files.write"),
        SetServerNetworkExposure { instance_id, .. } => (instance_id, "network"),
        TrashNativeServer { instance_id, .. } => (instance_id, "remove"),
        ListBackups { instance_id } | ServerBackupDownload { instance_id, .. } => {
            (instance_id, "backups.read")
        }
        RestoreBackup { instance_id, .. }
        | VerifyBackup { instance_id, .. }
        | TrashBackup { instance_id, .. }
        | RestoreTrashedBackup { instance_id, .. }
        | SetBackupPolicy { instance_id, .. }
        | PruneBackups { instance_id }
        | PurgeBackupTrash { instance_id, .. }
        | PurgeBackupTrashOlderThan { instance_id, .. } => (instance_id, "backups.write"),
        // A deploy stops and starts the server to install files already staged
        // with files.write.
        DeployPendingChanges { instance_id, .. } => (instance_id, "restart"),
        _ => return None,
    })
}

// Pending creation jobs have no server ID. The marker is outside the server
// identifier alphabet, so it cannot be granted through the token editor.
const CREATING: &str = "@create";

fn owns_job(token: &ApiTokenRecord, server: &str) -> bool {
    if matches!(server, CREATING | "@failed") {
        grants(&token.permissions, "create")
    } else {
        token.servers.iter().any(|s| s == server)
    }
}

fn owned_upload(id: &str, owner: &str, suffix: &str) -> bool {
    id.strip_suffix(suffix)
        .and_then(|s| s.split_once('.'))
        .is_some_and(|(prefix, value)| {
            prefix == owner && uuid::Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value)
        })
}

// Only these typed broker requests may run without an existing server ID.
// Never accept a filesystem source, a Storage destination or a user-selected
// upload owner. A token can only supply artifacts it uploaded itself.
fn creation_request(
    request: &mut BrokerRequest,
    token: &ApiTokenRecord,
) -> Option<(&'static str, bool)> {
    use helix_privd::{
        BrokerRequest::*, FileUploadPurpose, FileUploadTarget, ServerNetworkExposure,
    };
    let mut temporary = false;
    let exposure = match request {
        CreateMinecraft { spec } => {
            if spec
                .custom_jar
                .as_ref()
                .is_some_and(|jar| !owned_upload(&jar.source_path, &token.id, ".jar"))
            {
                return None;
            }
            temporary = spec.benchmark_minutes.is_some();
            spec.network_exposure
        }
        CreateMinecraftModpack { spec } => {
            if spec
                .client_import
                .as_ref()
                .is_some_and(|pack| !owned_upload(&pack.source_path, &token.id, ".zip"))
            {
                return None;
            }
            temporary = spec.benchmark_minutes.is_some();
            spec.network_exposure
        }
        CreateVRising { spec } => spec.network_exposure,
        CreateValheim { spec } => spec.network_exposure,
        CreateTerraria { spec } => spec.network_exposure,
        CreatePalworld { spec } => spec.network_exposure,
        CreateGame { game, spec } if game.uses_shared_spec() => spec.network_exposure,
        ListMinecraftVersions { .. }
        | MinecraftModpackProject { .. }
        | MinecraftModpackSearch { .. } => return Some(("@catalog", true)),
        BeginFileUpload { target, .. } => {
            match target {
                FileUploadTarget::ClientPack { owner } => owner.clone_from(&token.id),
                FileUploadTarget::CustomJar => {
                    *target = FileUploadTarget::TokenJar {
                        owner: token.id.clone(),
                    }
                }
                _ => return None,
            }
            return Some(("@upload", true));
        }
        WriteFileUploadChunk {
            upload_id, purpose, ..
        }
        | FinishFileUpload { upload_id, purpose }
        | AbortFileUpload { upload_id, purpose }
            if *purpose != FileUploadPurpose::Storage && owned_upload(upload_id, &token.id, "") =>
        {
            return Some(("@upload", true));
        }
        _ => return None,
    };
    Some((
        CREATING,
        token.servers.len() < 64
            && (!temporary || grants(&token.permissions, "benchmark"))
            && (exposure != ServerNetworkExposure::Public || grants(&token.permissions, "network")),
    ))
}

async fn attach_creation(
    state: &ApiState,
    token: &ApiTokenRecord,
    job_id: &str,
    status: &Value,
) -> Result<(), ApiError> {
    if status["id"].as_str() != Some(job_id) {
        return Ok(());
    }
    if status["status"] == "failed" {
        let db = Arc::clone(&state.databases);
        let id = token.id.clone();
        let job = job_id.to_owned();
        return auth::run_blocking_state(&state.blocking_tasks, move || {
            db.state().mark_api_token_creation_failed(&id, &job)
        })
        .await;
    }
    if status["status"] != "complete"
        || !status["kind"]
            .as_str()
            .is_some_and(|kind| kind.ends_with("_create"))
    {
        return Ok(());
    }
    let Some(server) = status["result"]["instance_id"].as_str() else {
        return Ok(());
    };
    let db = Arc::clone(&state.databases);
    let token_id = token.id.clone();
    let job = job_id.to_owned();
    let server = server.to_owned();
    auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state()
            .attach_created_server(&token_id, &job, &server, now())
    })
    .await?;
    Ok(())
}

async fn authenticate_token(
    state: &ApiState,
    headers: &HeaderMap,
) -> Result<(ApiTokenRecord, [u8; 32]), ApiError> {
    let verifier = *bearer(headers)?
        .verification_hash(TokenDomain::ServerApi)
        .as_bytes();
    let db = Arc::clone(&state.databases);
    let token = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().authenticate_api_token(&verifier, now())
    })
    .await?
    .ok_or(ApiError::AuthenticationRequired)?;
    if !state.attempt_limiter.allow_api_token(&token.id) {
        return Err(ApiError::TokenRateLimited);
    }
    Ok((token, verifier))
}

async fn jobs(State(state): State<ApiState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let (token, _) = authenticate_token(&state, &headers).await?;
    let db = Arc::clone(&state.databases);
    let jobs = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().api_token_jobs(&token.id)
    })
    .await?;
    Ok(response(
        json!({"jobs":jobs.into_iter().map(|(id,server)| json!({"job_id":id,"server_id":server})).collect::<Vec<_>>()}),
    ))
}

async fn token_job_server(
    state: &ApiState,
    token: &ApiTokenRecord,
    job_id: &str,
) -> Result<Option<String>, ApiError> {
    let db = Arc::clone(&state.databases);
    let id = token.id.clone();
    let job = job_id.to_owned();
    auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().api_token_job_server(&id, &job)
    })
    .await
}

/// The longest a `job_wait` call holds the request; it must stay inside the
/// gateway's 15-second read timeout. Call it again to keep waiting.
const MAX_JOB_WAIT_SECONDS: u64 = 12;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JobWaitQuery {
    timeout_seconds: Option<u64>,
}

/// Returns a job's status once it finishes, or after the timeout with
/// `finished: false`, so automation does not have to poll every second.
async fn job_wait(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
    Query(query): Query<JobWaitQuery>,
) -> Result<Response, ApiError> {
    let (token, verifier) = authenticate_token(&state, &headers).await?;
    let server = token_job_server(&state, &token, &job_id)
        .await?
        .filter(|server| owns_job(&token, server))
        .ok_or(ApiError::AuthorizationDenied)?;
    let wait = query
        .timeout_seconds
        .unwrap_or(MAX_JOB_WAIT_SECONDS)
        .min(MAX_JOB_WAIT_SECONDS);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(wait);
    loop {
        let mut status = broker_value(
            &state,
            BrokerRequest::JobStatus {
                job_id: job_id.clone(),
            },
        )
        .await?;
        let finished = matches!(
            status.get("status").and_then(Value::as_str),
            Some("complete" | "failed")
        );
        if finished || tokio::time::Instant::now() >= deadline {
            let db = Arc::clone(&state.databases);
            let id = token.id.clone();
            let current = auth::run_blocking_state(&state.blocking_tasks, move || {
                db.state().api_token_is_current(&id, &verifier, now())
            })
            .await?;
            if !current {
                return Err(ApiError::AuthenticationRequired);
            }
            if server == CREATING {
                attach_creation(&state, &token, &job_id, &status).await?;
            }
            status["finished"] = json!(finished);
            return Ok(response(status));
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}

async fn execute(
    State(state): State<ApiState>,
    headers: HeaderMap,
    body: Result<Json<BrokerRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let permit = Arc::clone(&state.server_token_workers)
        .try_acquire_owned()
        .map_err(|_| ApiError::ApplicationCapacityExhausted)?;
    let (token, verifier) = authenticate_token(&state, &headers).await?;
    let Json(mut request) = body.map_err(auth::map_json_rejection)?;
    if let Some((source, target, target_permission)) = transfer_servers(&request) {
        // A transfer touches two servers: the token must list both, read the source,
        // and write the target.
        let allowed = token.servers.iter().any(|s| s == source)
            && token.servers.iter().any(|s| s == target)
            && grants(&token.permissions, "files.read")
            && grants(&token.permissions, target_permission);
        let db = Arc::clone(&state.databases);
        let audit_token = token.clone();
        let audit_server = target.to_owned();
        auth::run_blocking_state(&state.blocking_tasks, move || {
            db.state().audit_api_token(
                &audit_token,
                "transfer",
                &audit_server,
                if allowed { "success" } else { "denied" },
                now(),
            )
        })
        .await?;
        if !allowed {
            return Err(ApiError::AuthorizationDenied);
        }
        let target = target.to_owned();
        let guard = state.blocking_tasks.start();
        return tokio::spawn(async move {
            let _guard = guard;
            let _permit = permit;
            complete_request(state, token, verifier, request, target).await
        })
        .await
        .map_err(|_| ApiError::ServiceUnavailable)?;
    }
    let owned_job_server;
    let creation = creation_request(&mut request, &token);
    let (server, permission) = if let Some((target, _)) = creation {
        (target, "create")
    } else if let BrokerRequest::JobStatus { job_id } = &request {
        owned_job_server = match token_job_server(&state, &token, job_id).await? {
            Some(server) => server,
            None => return denied_operation(&state, token).await,
        };
        (owned_job_server.as_str(), "jobs")
    } else {
        match scope(&request) {
            Some(scope) => scope,
            None => return denied_operation(&state, token).await,
        }
    };
    // Serialize the short capacity check through job registration. Release
    // before installation runs, preserving unrelated uploads and job polling.
    let mut dispatch = None;
    let allowed = if let Some((target, safe)) = creation {
        if !safe || !grants(&token.permissions, "create") {
            false
        } else if target == CREATING {
            dispatch = Some(Arc::clone(&state.token_create_dispatch).lock_owned().await);
            let db = Arc::clone(&state.databases);
            let id = token.id.clone();
            auth::run_blocking_state(&state.blocking_tasks, move || {
                Ok(db.state().api_token_is_current(&id, &verifier, now())?
                    && db.state().api_token_creation_available(&id, now())?)
            })
            .await?
        } else {
            true
        }
    } else if permission == "jobs" {
        owns_job(&token, server)
    } else {
        if server.is_empty()
            || server.len() > 128
            || !server
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
        {
            return denied_operation(&state, token).await;
        }
        token.servers.iter().any(|s| s == server) && grants(&token.permissions, permission)
    };
    let db = Arc::clone(&state.databases);
    let audit_token = token.clone();
    let audit_server = server.to_owned();
    auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state().audit_api_token(
            &audit_token,
            permission,
            &audit_server,
            if allowed { "success" } else { "denied" },
            now(),
        )
    })
    .await?;
    if !allowed {
        return Err(ApiError::AuthorizationDenied);
    }
    let server = server.to_owned();
    // Once authorized, finish audit/job registration even if the client disconnects.
    let guard = state.blocking_tasks.start();
    tokio::spawn(async move {
        let _guard = guard;
        let _permit = permit;
        let _dispatch = dispatch;
        complete_request(state, token, verifier, request, server).await
    })
    .await
    .map_err(|_| ApiError::ServiceUnavailable)?
}

async fn denied_operation(state: &ApiState, token: ApiTokenRecord) -> Result<Response, ApiError> {
    let db = Arc::clone(&state.databases);
    auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state()
            .audit_api_token(&token, "unsupported", "unscoped", "denied", now())
    })
    .await?;
    Err(ApiError::AuthorizationDenied)
}

async fn complete_request(
    state: ApiState,
    token: ApiTokenRecord,
    verifier: [u8; 32],
    request: BrokerRequest,
    server: String,
) -> Result<Response, ApiError> {
    let polling = match &request {
        BrokerRequest::JobStatus { job_id } => Some(job_id.clone()),
        _ => None,
    };
    let creating = server == CREATING;
    let request = if creating && polling.is_none() {
        // Only the dashboard can supply the receipt retention set. The
        // creation dispatch lock remains held until registration completes.
        let db = Arc::clone(&state.databases);
        let pending = auth::run_blocking_state(&state.blocking_tasks, move || {
            db.state().unclaimed_creation_jobs()
        })
        .await?;
        BrokerRequest::TokenCreate {
            request: serde_json::to_value(request).map_err(|_| ApiError::ServiceUnavailable)?,
            pending,
        }
    } else {
        request
    };
    let result = broker_value(&state, request).await;
    let db = Arc::clone(&state.databases);
    let audit_token = token.clone();
    let accepted_job = match (&result, &polling) {
        (Ok(value), None) => value
            .get("job_id")
            .and_then(Value::as_str)
            .map(str::to_owned),
        _ => None,
    };
    let outcome = if result.is_ok() { "success" } else { "error" };
    let current = auth::run_blocking_state(&state.blocking_tasks, move || {
        db.state()
            .audit_api_token(&audit_token, "result", &server, outcome, now())?;
        // Keep accepted jobs recoverable by a rotated credential, even when
        // the original bearer is no longer allowed to see their results.
        if let Some(job) = accepted_job {
            db.state()
                .track_api_token_job(&audit_token.id, &job, &server, now())?;
        }
        db.state()
            .api_token_is_current(&audit_token.id, &verifier, now())
    })
    .await?;
    if !current {
        return Err(ApiError::AuthenticationRequired);
    }
    let value = result?;
    if let Some(job_id) = polling.filter(|_| creating) {
        attach_creation(&state, &token, &job_id, &value).await?;
    }
    Ok(response(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use helix_privd::ServerAction;
    #[test]
    fn host_and_global_controls_are_not_delegated() {
        for request in [
            BrokerRequest::HostInventory {},
            BrokerRequest::ListServers {},
            BrokerRequest::TokenCreate {
                request: json!({"operation":"list_servers"}),
                pending: vec![],
            },
            BrokerRequest::CheckHelixUpdate {},
            BrokerRequest::JobStatus {
                job_id: "other-job".into(),
            },
        ] {
            assert!(scope(&request).is_none());
        }
    }
    fn provisioning_token() -> ApiTokenRecord {
        ApiTokenRecord {
            id: uuid::Uuid::new_v4().to_string(),
            user_id: "owner".into(),
            name: "test".into(),
            servers: vec![],
            permissions: vec!["create".into()],
            created_at: 0,
            expires_at: i64::MAX,
            revoked_at: None,
            last_used_at: None,
            authorized: true,
            viewable: false,
        }
    }

    #[test]
    fn tokens_cannot_supply_a_receipt_retention_set() {
        let mut request = BrokerRequest::TokenCreate {
            request: json!({"operation":"create_minecraft"}),
            pending: Vec::new(),
        };
        assert!(creation_request(&mut request, &provisioning_token()).is_none());
        assert!(scope(&request).is_none());
    }

    #[test]
    fn stored_secret_is_only_viewable_for_an_active_token() {
        let mut token = provisioning_token();
        assert_eq!(metadata(token.clone())["viewable"], false);
        token.viewable = true;
        assert_eq!(metadata(token.clone())["viewable"], true);
        token.authorized = false;
        assert_eq!(metadata(token.clone())["viewable"], false);
        token.authorized = true;
        token.revoked_at = Some(now());
        assert_eq!(metadata(token.clone())["viewable"], false);
        token.revoked_at = None;
        token.expires_at = now();
        assert_eq!(metadata(token)["viewable"], false);
    }

    #[test]
    fn provisioning_does_not_delegate_paths_other_uploads_or_load_tests() {
        let mut token = provisioning_token();
        let id = format!("{}.{}", token.id, uuid::Uuid::new_v4());
        let mut path = json!({"operation":"create_minecraft","spec":{
            "name":"demo","software":"custom","version":"1.21.1","memory_mb":1024,"max_players":1,
            "start_on_boot":false,"eula_accepted":true,"network_exposure":"loopback","online_mode":false,
            "custom_jar":{"java_version":21,"source_path":"/host/local.jar"}}});
        let inspect = |v: &Value, t: &ApiTokenRecord| {
            creation_request(&mut serde_json::from_value(v.clone()).unwrap(), t)
        };
        assert_eq!(inspect(&path, &token), None);
        path["spec"]["custom_jar"]["source_path"] = json!(format!("{id}.jar"));
        assert_eq!(inspect(&path, &token), Some((CREATING, true)));
        path["spec"]["benchmark_minutes"] = json!(15);
        assert_eq!(inspect(&path, &token), Some((CREATING, false)));
        token.permissions.push("all".into());
        assert_eq!(inspect(&path, &token), Some((CREATING, false)));
        token.permissions.push("benchmark".into());
        assert_eq!(inspect(&path, &token), Some((CREATING, true)));
        for bad in [
            format!("{}.{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4()),
            format!("{id}/../x"),
            format!("{id}.zip"),
        ] {
            assert_eq!(
                inspect(
                    &json!({"operation":"finish_file_upload","purpose":"client_pack","upload_id":bad}),
                    &token
                ),
                None
            );
        }
        assert_eq!(
            inspect(
                &json!({"operation":"finish_file_upload","purpose":"storage","upload_id":id}),
                &token
            ),
            None
        );
        assert_eq!(
            inspect(
                &json!({"operation":"finish_file_upload","purpose":"client_pack","upload_id":id}),
                &token
            ),
            Some(("@upload", true))
        );
        let mut begin:BrokerRequest=serde_json::from_value(json!({"operation":"begin_file_upload","target":{"kind":"client_pack","owner":"forged"},"name":"test.zip","expected_size":100})).unwrap();
        assert_eq!(
            creation_request(&mut begin, &token),
            Some(("@upload", true))
        );
        assert_eq!(
            serde_json::to_value(&begin).unwrap()["target"]["owner"],
            token.id
        );
        for game in helix_privd::GameKind::SHARED {
            let managed = json!({"operation":"create_game","game":game,"spec":{"name":"demo","memory_mb":4096,"max_players":2,"start_on_boot":false}});
            assert_eq!(inspect(&managed, &token), Some((CREATING, true)));
        }
        token.servers = vec!["helix:id".into(); 64];
        assert_eq!(inspect(&path, &token), Some((CREATING, false)));
    }

    #[test]
    fn lifecycle_permissions_are_independent() {
        for (action, permission) in [
            (ServerAction::Start, "start"),
            (ServerAction::Stop, "stop"),
            (ServerAction::Kill, "kill"),
            (ServerAction::Restart, "restart"),
        ] {
            let request = BrokerRequest::ServerAction {
                instance_id: "helix:one".into(),
                action,
            };
            assert_eq!(scope(&request), Some(("helix:one", permission)));
        }
    }
    #[test]
    fn all_covers_every_server_permission_but_nothing_on_the_host() {
        let all = vec![ALL.to_owned()];
        for permission in PERMISSIONS {
            assert_eq!(
                grants(&all, permission),
                !matches!(*permission, "create" | "benchmark"),
                "{permission}"
            );
        }
        assert!(grants(&all, "a-permission-added-later"));
        assert!(!grants(&["view".to_owned()], "files.write"));
        for request in [
            BrokerRequest::HostInventory {},
            BrokerRequest::ListServers {},
            BrokerRequest::CheckHelixUpdate {},
        ] {
            assert!(scope(&request).is_none(), "host controls stay out of reach");
        }
    }

    #[test]
    fn plugin_installs_and_server_removal_are_reachable_with_their_own_permissions() {
        let install: BrokerRequest = serde_json::from_value(json!({
            "operation": "install_server_marketplace_content",
            "instance_id": "helix:one", "project_id": "abc", "version_id": null
        }))
        .expect("install request");
        assert_eq!(scope(&install), Some(("helix:one", "files.write")));
        let remove = BrokerRequest::TrashNativeServer {
            instance_id: "helix:one".into(),
            confirmation_name: "One".into(),
        };
        assert_eq!(scope(&remove), Some(("helix:one", "remove")));
    }

    #[test]
    fn transfers_need_both_servers_on_the_token() {
        let request: BrokerRequest = serde_json::from_value(json!({
            "operation": "transfer_server_content",
            "instance_id": "helix:test",
            "spec": {"target_id": "helix:prod", "parts": ["plugins"], "confirmation_name": "Prod"}
        }))
        .expect("transfer request");
        assert_eq!(
            transfer_servers(&request),
            Some(("helix:test", "helix:prod", "files.write"))
        );
        // Transfers never fall through to the single-server scope table.
        assert!(scope(&request).is_none());
    }

    #[test]
    fn ambiguous_and_browser_credentials_are_rejected() {
        let token = OpaqueToken::generate().unwrap().encode();
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {}", token.expose_secret()).parse().unwrap(),
        );
        assert!(bearer(&headers).is_ok());
        headers.insert(header::COOKIE, "theme=dark".parse().unwrap());
        assert!(bearer(&headers).is_err());
        headers.remove(header::COOKIE);
        headers.append(header::AUTHORIZATION, "Bearer invalid".parse().unwrap());
        assert!(bearer(&headers).is_err());
    }

    #[test]
    fn never_expiring_token_metadata_has_no_expiry_date() {
        assert_eq!(public_expiry(i64::MAX), None);
        assert_eq!(public_expiry(123), Some(123));
        let body: CreateToken = serde_json::from_value(json!({
            "name":"test", "servers":["helix:one"], "permissions":["view"],
            "expires_in_days":null
        }))
        .unwrap();
        assert!(matches!(body.expires_in_days, TokenExpiry::Never(())));
        let body: CreateToken = serde_json::from_value(json!({
            "name":"test", "servers":["helix:one"], "permissions":["view"],
            "expires_in_days":365
        }))
        .unwrap();
        assert!(matches!(body.expires_in_days, TokenExpiry::Days(365)));
        assert!(
            serde_json::from_value::<CreateToken>(json!({
                "name":"test", "servers":["helix:one"], "permissions":["view"]
            }))
            .is_err()
        );
    }
}
